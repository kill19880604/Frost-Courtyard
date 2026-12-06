import { createHash, createPublicKey, verify, constants } from 'node:crypto';
import { CHAT_IMAGE_BYTES, CHAT_IMAGE_COUNT, CHAT_IMAGE_TOTAL, chatImageMime } from '../../SillyTavern/public/scripts/vision-input.js';

export const OFFICIAL = Object.freeze({
  issuer: 'https://auth.openai.com',
  discovery: 'https://auth.openai.com/.well-known/openid-configuration',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  resource: 'https://api.openai.com/v1',
  scopes: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
});
export const challenge = verifier => createHash('sha256').update(verifier).digest('base64url');

export function authorizationUrl({ hostId, state, nonce, verifier, redirectUri, profile }) {
  const url = new URL(OFFICIAL.authorize);
  const fields = { client_id: profile?.client_id || 'dynamic_agent_client',
    ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirectUri,
    scope: OFFICIAL.scopes, resource: OFFICIAL.resource, state, nonce,
    code_challenge_method: 'S256', code_challenge: challenge(verifier) };
  if (!profile?.client_id) fields.agent_name_hint = 'Local Tavern Plan Bridge';
  if (profile?.id_token) fields.id_token_hint = profile.id_token;
  for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value);
  return url.toString();
}

export function validateIdToken(token, { keys, clientId, nonce, subject, now = Date.now()/1000 }) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('ID token 格式无效');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
  const claim = JSON.parse(Buffer.from(parts[1], 'base64url'));
  if (!['RS256', 'PS256', 'ES256'].includes(header.alg)) throw new Error('不支持的 ID token 签名算法');
  const key = keys.find(k => k.kid === header.kid && (!k.alg || k.alg === header.alg) && (!k.use || k.use === 'sig'));
  if (!key || (header.alg === 'ES256' ? key.kty !== 'EC' || key.crv !== 'P-256' : key.kty !== 'RSA')) throw new Error('未找到匹配的签名公钥');
  const publicKey = createPublicKey({ key, format: 'jwk' });
  const options = header.alg === 'ES256' ? { key: publicKey, dsaEncoding: 'ieee-p1363' }
    : header.alg === 'PS256' ? { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 } : publicKey;
  if (!verify('sha256', Buffer.from(parts[0]+'.'+parts[1]), options, Buffer.from(parts[2], 'base64url'))) throw new Error('ID token 签名验证失败');
  const audience = Array.isArray(claim.aud) ? claim.aud : [claim.aud];
  if (claim.iss !== OFFICIAL.issuer || !audience.includes(clientId) || !Number.isFinite(claim.exp) || claim.exp <= now-30 || !claim.sub) throw new Error('ID token 的签发者、接收方、期限或身份不匹配');
  if (audience.length > 1 && claim.azp !== clientId) throw new Error('ID token azp 不匹配');
  if (claim.nbf && claim.nbf > now+30) throw new Error('ID token 尚未生效');
  if (nonce && claim.nonce !== nonce) throw new Error('ID token nonce 不匹配');
  if (subject && claim.sub !== subject) throw new Error('登录身份改变，请使用“添加账号”');
  return claim;
}

export function requirePlanGrant(tokens, fallbackScope = '') {
  const scopes = String(tokens.scope ?? fallbackScope).split(/\s+/).filter(Boolean);
  if (!scopes.includes('chatgpt.tokens.use.direct') || !scopes.includes('resource.invoke')) throw new Error('尚未获得 ChatGPT 套餐使用权限，请重新授权并允许使用套餐');
  if (!tokens.access_token || (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer')) throw new Error('授权未返回有效的 Bearer access token');
  return scopes;
}

export function toResponses(body, { replay = new Map() } = {}) {
  if (!body.model || !Array.isArray(body.messages) || !body.messages.length) throw new Error('需要 model 和非空 messages');
  if (body.n && body.n !== 1) throw new Error('首版仅支持 n=1');
  if (body.functions?.length) throw new Error('请使用标准 tools 工具格式。');
  let imageCount = 0, imageBytes = 0;
  const input = body.messages.flatMap(message => {
    let { role, content } = message;
    if (role === 'tool') {
      if (!message.tool_call_id || typeof content !== 'string') throw new Error('工具结果缺少调用编号或正文。');
      return [{ type: 'function_call_output', call_id: message.tool_call_id, output: content }];
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(role)) throw new Error('不支持的消息角色。');
    if (message.function_call) throw new Error('请使用标准 tool_calls 工具格式。');
    const calls = message.tool_calls || [];
    if (content == null && calls.length) content = '';
    const speaker = message.name ? '[' + String(message.name).replace(/[\r\n\[\]]/g, '') + ']\n' : '';
    if (Array.isArray(content) && content.some(part => part?.type === 'image_url')) {
      if (role !== 'user') throw Error('请将图片附在用户消息中。');
      content = content.map(part => {
        if (part?.type === 'text' && typeof part.text === 'string') return { type: 'input_text', text: part.text };
        if (part?.type !== 'image_url') throw Error('图片消息包含不支持的内容。');
        const { url, detail = 'auto' } = part.image_url || {};
        const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
        if (!match || match[2].length % 4) throw Error('图片必须是有效的本机图片附件。');
        const bytes = Buffer.byteLength(match[2], 'base64');
        imageBytes += bytes;
        if (++imageCount > CHAT_IMAGE_COUNT || bytes > CHAT_IMAGE_BYTES || imageBytes > CHAT_IMAGE_TOTAL) throw Error('这一轮的图片超过数量或大小限制。');
        if (chatImageMime(Buffer.from(match[2].slice(0, 16), 'base64')) !== match[1]) throw Error('图片格式与文件内容不匹配。');
        return { type: 'input_image', image_url: url, detail: ['low', 'high', 'original', 'auto'].includes(detail) ? detail : 'auto' };
      });
      if (speaker) content.unshift({ type: 'input_text', text: speaker });
    } else {
      if (Array.isArray(content)) content = content.map(part => {
        if (part?.type !== 'text' || typeof part.text !== 'string') throw Error('消息内容格式无效。');
        return part.text;
      }).join('\n');
      if (typeof content !== 'string') throw Error('消息内容必须是文字或图片。');
      content = speaker + content;
    }
    const items = content || !calls.length ? [{ role: role === 'system' ? 'developer' : role, content }] : [];
    const reasoning = calls.length && replay.get(calls[0].id);
    if (reasoning?.model === body.model) items.push(...reasoning.items);
    for (const call of calls) {
      if (role !== 'assistant' || !call.id || !call.function?.name || typeof call.function.arguments !== 'string') throw Error('工具调用格式无效。');
      items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
    }
    return items;
  });
  // 仅允许官方订阅路由支持的字段；不转发 temperature / top_p / max_tokens 等参数。
  const payload = { model: String(body.model), input, store: false, stream: true };
  if (body.tools?.length) {
    payload.tools = body.tools.map(tool => {
      if (tool.type !== 'function' || !tool.function?.name || tool.function.parameters?.type !== 'object') throw Error('仅支持带参数结构的函数工具。');
      return { type: 'function', ...tool.function };
    });
    payload.tool_choice = body.tool_choice?.type === 'function' ? { type: 'function', name: body.tool_choice.function.name } : body.tool_choice || 'auto';
    payload.parallel_tool_calls = false;
    payload.include = ['reasoning.encrypted_content'];
  }
  const effort = body.reasoning?.effort ?? body.reasoning_effort;
  if (effort && effort !== 'auto') {
    if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)) throw new Error('无效的思考强度，请重新选择');
    payload.reasoning = { effort };
  }
  return payload;
}

export async function* readSSE(stream) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let match;
    while ((match = /\r?\n\r?\n/.exec(pending))) {
      const block = pending.slice(0, match.index);
      pending = pending.slice(match.index + match[0].length);
      const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (data && data !== '[DONE]') yield JSON.parse(data);
    }
  }
  pending += decoder.decode();
  if (pending.trim()) {
    const data = pending.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
    if (data && data !== '[DONE]') yield JSON.parse(data);
  }
}

export async function consumeResponse(stream, onDelta = () => {}) {
  let text = '', terminal, usage;
  for await (const event of readSSE(stream)) {
    if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
      text += event.delta || ''; await onDelta(event.delta || '');
    }
    if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
      const error = event.response?.error || event.error || event;
      throw new Error(String(error.code || event.type) + ': ' + String(error.message || '响应未完成'));
    }
    if (event.type === 'response.completed') {
      if (event.response?.status && event.response.status !== 'completed') throw new Error('响应状态未完成');
      terminal = event; usage = event.response?.usage;
      if (!text) {
        const fallback = (event.response?.output || []).flatMap(o => o.content || []).map(c => c.text || c.refusal || '').join('');
        if (fallback) { text = fallback; await onDelta(fallback); }
      }
    }
  }
  if (!terminal) throw new Error('连接中断：未收到 response.completed，不视为成功');
  const output = terminal.response?.output || [];
  const toolCalls = output.filter(item => item.type === 'function_call').map(item => ({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } }));
  return { text, usage, ...(toolCalls.length ? { toolCalls, responseOutput: output } : {}) };
}
