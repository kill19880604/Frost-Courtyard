import { createHash } from 'node:crypto';
import { CHAT_IMAGE_COUNT } from '../../SillyTavern/public/scripts/vision-input.js';
import { normalizeBindingPolicy } from './policy.mjs';

export const sessionKey = (account, kind, target) => `${account}:${kind}:${target}`;
export const bindingId = (kind, target) => createHash('sha256').update(`${kind}:${target}`).digest('hex').slice(0, 20);

export function messageId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value !== 0 ? String(value) : '';
  const id = typeof value === 'string' ? value.trim() : '';
  return /^(?:0|undefined|null|NaN)$/i.test(id) ? '' : id;
}

export function parseShareCard(segment) {
  if (!segment || !['json', 'xml'].includes(segment.type)) return '';
  const raw = typeof segment.data?.data === 'string' ? segment.data.data : '';
  if (!raw.trim()) return '';
  if (segment.type === 'json') {
    try {
      const parsed = JSON.parse(raw);
      const meta = parsed.meta && typeof parsed.meta === 'object' ? Object.values(parsed.meta).find(v => v && typeof v === 'object') : null;
      const title = String(meta?.title || parsed.prompt || meta?.tag || '').trim();
      const desc = String(meta?.desc || meta?.summary || '').trim();
      const url = String(meta?.qqdocurl || meta?.jumpUrl || meta?.url || meta?.pcJumpUrl || '').trim();
      const parts = [title, desc && desc !== title ? desc : '', url ? `(${url})` : ''].filter(Boolean);
      return parts.length ? `[分享卡片：${parts.join(' · ').slice(0, 400)}]` : '';
    } catch { return ''; }
  }
  const title = /title="([^"]+)"/i.exec(raw)?.[1] || /<title>([^<]+)<\/title>/i.exec(raw)?.[1] || '';
  const summary = /brief="([^"]+)"/i.exec(raw)?.[1] || /<summary>([^<]+)<\/summary>/i.exec(raw)?.[1] || '';
  const url = /url="(https?:\/\/[^"]+)"/i.exec(raw)?.[1] || '';
  const parts = [title.trim(), summary.trim(), url ? `(${url.trim()})` : ''].filter(Boolean);
  return parts.length ? `[分享卡片：${parts.join(' · ').slice(0, 400)}]` : '';
}

export function validateBinding(value) {
  const { kind, target, character } = value;
  if (!['private', 'group'].includes(kind) || !/^[1-9]\d{4,12}$/.test(String(target))) throw Error('请填写有效的好友 QQ 号或群号。');
  if (typeof character !== 'string' || !character.endsWith('.png') || /[\\/]/.test(character)) throw Error('请从酒馆角色列表选择角色。');
  const source = value.source || 'inherit';
  if (!['inherit', 'custom', 'deepseek', 'agy'].includes(source)) throw Error('不支持这个模型连接。');
  const effort = value.effort || 'auto';
  if (!['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)) throw Error('思考强度无效。');
  const defaultContextK = kind === 'group' ? 64 : 256;
  return {
    id: bindingId(kind, String(target)), kind, target: String(target), character,
    label: String(value.label || target).trim().slice(0, 80), enabled: value.enabled === true,
    source, model: String(value.model || '').trim().slice(0, 120), effort,
    imageMode: value.imageMode === 'quality' ? 'quality' : value.imageMode === 'off' ? 'off' : 'preview',
    voiceMode: value.voiceMode === 'quality' ? 'quality' : value.voiceMode === 'off' ? 'off' : 'preview',
    voiceSpeed: Math.max(.5, Math.min(2, Number(value.voiceSpeed) || 1)),
    webSearch: value.webSearch === true,
    split: value.split !== false, segmentLength: Math.min(600, Math.max(80, Number(value.segmentLength) || 280)),
    contextK: Math.round(Math.min(2048, Math.max(8, Number(value.contextK) || defaultContextK))),
    ...(value.policy ? { policy: normalizeBindingPolicy(value.policy) } : {}),
  };
}

export function acceptMessage(event, settings, isEnabled = binding => binding.enabled) {
  if (!settings.enabled || event.post_type !== 'message' || String(event.user_id) === String(event.self_id)) return null;
  const kind = event.message_type;
  if (!['private', 'group'].includes(kind) || !Array.isArray(event.message)) return null;
  const target = String(kind === 'group' ? event.group_id : event.user_id);
  const binding = settings.bindings.find(b => b.kind === kind && b.target === target && isEnabled(b));
  if (!binding) return null;
  if (kind === 'group') {
    const hasAtAll = event.message.some(s => s.type === 'at' && String(s.data?.qq).toLowerCase() === 'all');
    if (hasAtAll) return null;
    const mentionsSelf = event.message.some(s => s.type === 'at' && String(s.data?.qq) === String(event.self_id));
    if (!mentionsSelf) return null;
  }
  const textParts = [];
  for (const segment of event.message) {
    if (segment.type === 'text' && segment.data?.text) textParts.push(String(segment.data.text));
    else if (segment.type === 'json' || segment.type === 'xml') {
      const card = parseShareCard(segment);
      if (card) textParts.push(card);
    }
  }
  const text = textParts.join(' ').replace(/\s+/g, ' ').trim();
  const images = event.message.filter(s => s.type === 'image');
  if (!text && !images.length) return null;
  const key = sessionKey(event.self_id, kind, target);
  const id = messageId(event.message_id);
  // A timestamp and sender distinguish retries from later intentional repetitions.
  if (!id && !(Number(event.time) > 0)) return null;
  const fingerprint = id || createHash('sha256').update(JSON.stringify([event.time, event.user_id, event.message])).digest('hex');
  return { binding: { ...binding }, account: String(event.self_id), target, kind,
    key, eventId: `${key}:${id ? 'id' : 'fallback'}:${fingerprint}`,
    sender: String(event.user_id), nickname: String(event.sender?.card || event.sender?.nickname || event.user_id), text,
    ...(images.length && { imageCount: images.length, images: images.slice(0, CHAT_IMAGE_COUNT).map(({ data }) => ({
      file: typeof data?.file === 'string' && data.file.length <= 4096 ? data.file : '',
      url: typeof data?.url === 'string' && data.url.length <= 8192 ? data.url : '',
    })) }),
  };
}

// Split at sentences/paragraphs; keep fenced code and URLs intact.
export function splitText(text, limit = 180) {
  const blocks = String(text).trim().match(/```[\s\S]*?(?:```|$)|[^\n]+/g) || [];
  const result = [];
  let current = '';
  const flush = () => { if (current.trim()) result.push(current.trim()); current = ''; };
  for (const block of blocks) {
    if (block.startsWith('```')) { flush(); result.push(block); continue; }
    const urls = [];
    const masked = block.replace(/https?:\/\/\S+/g, url => `\uE000${urls.push(url) - 1}\uE001`);
    const units = (masked.match(/[^。！？!?；;]+[。！？!?；;]*|[。！？!?；;]+/g) || [masked])
      .map(unit => unit.replace(/\uE000(\d+)\uE001/g, (_, id) => urls[Number(id)]));
    for (const unit of units) {
      if (current && current.length + unit.length > limit) flush();
      current += unit;
    }
    flush();
  }
  return result;
}
