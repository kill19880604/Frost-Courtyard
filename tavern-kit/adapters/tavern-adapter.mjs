import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { expectSnapshot, parseSnapshotBytes, revisionOf, withSessionLock } from '../core/session-repository.mjs';
import path from 'node:path';
import { read as readCharacterCardPng } from '../characters/card.mjs';
import { compileLegacyPrompt } from '../core/prompt-compiler.mjs';
import { CONTRACT_API_MAJOR, createDescriptor } from '../core/contracts.mjs';

const MAX_BACKUPS_PER_KEY = 25;
let tmpCounter = 0;

function sanitizeFileSegment(name) {
  return String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
}

function getBackupKey(name) {
  const raw = String(name || 'chat');
  const sanitized = sanitizeFileSegment(raw).replace(/[^a-z0-9]/gi, '_').toLowerCase();
  if (/[^\x20-\x7E]/.test(raw)) {
    const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
    return `${sanitized}_${hash}`;
  }
  return sanitized || 'chat';
}

function formatBackupTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function atomicWriteTextSync(target, content) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.${++tmpCounter}.tmp`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function readFirstLineSync(filePath, maxBytes = 16384) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return '';
    const text = buf.toString('utf8', 0, bytesRead);
    const nl = text.indexOf('\n');
    const line = nl >= 0 ? text.slice(0, nl) : text;
    return line.replace(/\r$/, '').replace(/^\uFEFF/, '');
  } finally {
    fs.closeSync(fd);
  }
}

function readTailLinesSync(filePath, maxBytes = 65536) {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return { lines: [], truncated: false };
  const fd = fs.openSync(filePath, 'r');
  try {
    const start = Math.max(0, stat.size - maxBytes);
    const len = stat.size - start;
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    const text = buf.toString('utf8', 0, bytesRead);
    const rawLines = text.split(/\r?\n/);
    // If we started mid-file, discard the first partial line so we only parse complete JSON lines.
    if (start > 0 && rawLines.length > 0) rawLines.shift();
    const lines = rawLines.map(l => l.replace(/^\uFEFF/, '')).filter(l => l.trim().length > 0);
    return { lines, truncated: start > 0 };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Decoupled SillyTavern data adapter (S4 / §5.3 / Fix A + Fix D).
 * Reads and writes real ST characters, settings, and JSONL chat histories directly on disk
 * using SillyTavern's native newline-joined JSONL format (no trailing newline), atomic replace,
 * integrity validation, corrupt-line refusal, per-chat serialization, and backup rotation.
 */
export function createTavernAdapter({ webDataDir, dataDir = '', version = '1.19.0', promptAssembler = null } = {}) {
  const chatLocks = new Map();

  const describe = () => createDescriptor({
    id: 'sillytavern-disk-v1',
    apiMajor: CONTRACT_API_MAJOR,
    version,
    capabilities: ['characters.list', 'characters.read', 'chats.list', 'chats.read', 'chats.append', 'settings.read', 'prompt.assemble'],
    configSchema: 'sillytavern-v1',
  });

  async function health() {
    const ok = Boolean(webDataDir && fs.existsSync(webDataDir));
    return { ok, reason: ok ? 'ready' : 'webDataDir not found' };
  }

  function resolveChatPath(characterFolder, chatFile) {
    const safeFolder = path.basename(String(characterFolder || '').trim());
    const safeFile = path.basename(String(chatFile || '').trim());
    if (!safeFolder || !safeFile || !safeFile.endsWith('.jsonl') || safeFolder === '.' || safeFolder === '..') {
      throw Object.assign(Error('无效的会话路径。'), { code: 'INVALID_CHAT_PATH', statusCode: 400 });
    }
    const chatsRoot = path.resolve(webDataDir, 'chats');
    const dir = path.resolve(chatsRoot, safeFolder);
    const target = path.resolve(dir, safeFile);
    if (!target.startsWith(chatsRoot + path.sep)) {
      throw Object.assign(Error('会话路径超出允许目录范围。'), { code: 'INVALID_CHAT_PATH', statusCode: 400 });
    }
    return { safeFolder, safeFile, dir, target };
  }

  function withChatLock(characterFolder, chatFile, fn) {
    const { target } = resolveChatPath(characterFolder, chatFile);
    const key = target.toLowerCase();
    const prev = chatLocks.get(key) || Promise.resolve();
    const next = prev.then(() => fn());
    const tracked = next.then(() => {}, () => {}).finally(() => {
      if (chatLocks.get(key) === tracked) chatLocks.delete(key);
    });
    chatLocks.set(key, tracked);
    return next;
  }

  function backupChatData(cardName, serialized) {
    try {
      const backupsDir = path.join(webDataDir, 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      const key = getBackupKey(cardName);
      const prefix = `chat_${key}_`;
      const backupFile = path.join(backupsDir, `${prefix}${formatBackupTimestamp()}.jsonl`);
      atomicWriteTextSync(backupFile, serialized);
      const existing = fs.readdirSync(backupsDir)
        .filter(f => f.startsWith(prefix) && f.endsWith('.jsonl'))
        .map(f => ({ f, mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const stale of existing.slice(MAX_BACKUPS_PER_KEY)) {
        try { fs.unlinkSync(path.join(backupsDir, stale.f)); } catch {}
      }
    } catch {}
  }

  function inspectChatFile(characterFolder, chatFile, strictAppend = false) {
    const { safeFolder, safeFile, target } = resolveChatPath(characterFolder, chatFile);
    if (!fs.existsSync(target)) {
      return { exists: false, revision:'missing', target, safeFolder, safeFile, size: 0, lines: [], rows: [], header: null, integrity: '', corruptedLines: [] };
    }
    const bytes=fs.readFileSync(target), size=bytes.length;
    // The exact byte stream that native ST validates must also gate a bridge append.
    // Detailed historical reads may still inspect partial rows for diagnostics.
    let verified;
    if(strictAppend){
      try{verified=parseSnapshotBytes(bytes);}
      catch(error){if(error.code!=='CHAT_CORRUPT')throw error;throw Object.assign(Error(error.message),{code:'CHAT_CORRUPTED',statusCode:409,corruptedLines:[{lineNumber:error.lineNumber||1,reason:'invalid_snapshot'}]});}
    }
    const revision=verified?.revision??revisionOf(bytes),raw=bytes.toString('utf8');
    if(!verified&&!Buffer.from(raw).equals(bytes))throw Object.assign(Error('聊天文件编码无效，保留原文件。'),{code:'CHAT_CORRUPTED',statusCode:409});
    if (raw.trim().length === 0) {
      return { exists: true, revision, target, safeFolder, safeFile, size, lines: [], rows: [], header: null, integrity: '', corruptedLines: [] };
    }
    const normalized = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
    const rawLines = normalized.split(/\r?\n/);
    // Ignore trailing empty line(s) produced by LF / CRLF terminators, but inspect every non-empty line strictly.
    while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }
    const lines = [];
    const rows = [];
    const corruptedLines = [];
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (!line.trim()) continue;
      try {
        const parsed = verified?verified.rows[i]:JSON.parse(line);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          lines.push(line);
          rows.push(parsed);
        } else {
          corruptedLines.push({ lineNumber: i + 1, reason: 'not_object', preview: line.slice(0, 120) });
        }
      } catch (err) {
        corruptedLines.push({ lineNumber: i + 1, reason: 'invalid_json', preview: line.slice(0, 120) });
      }
    }
    const first = rows[0] || null;
    const isHeader = Boolean(first && ('chat_metadata' in first || 'character_name' in first || 'user_name' in first) && typeof first.mes !== 'string');
    const header = isHeader ? first : null;
    const integrity = typeof header?.chat_metadata?.integrity === 'string' ? header.chat_metadata.integrity : '';
    return { exists: true, revision, target, safeFolder, safeFile, size, lines, rows, header, integrity, corruptedLines };
  }

  function readSettings() {
    const file = path.join(webDataDir, 'settings.json');
    if (!fs.existsSync(file)) return {};
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return {}; }
  }

  function readSecrets() {
    const file = path.join(webDataDir, 'secrets.json');
    if (!fs.existsSync(file)) return {};
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return {}; }
  }

  function extractSecretValue(raw) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (Array.isArray(raw)) {
      const active = raw.find(item => item?.active && item?.value) || raw.find(item => item?.value);
      if (active?.value) return String(active.value).trim();
    }
    return '';
  }

  function readProviderTheme() {
    const settings = readSettings();
    const cw = settings.extension_settings?.courtyardWorkspace || {};
    const agyModel = String(cw.agyModel || '').trim();
    const source = String(settings.oai_settings?.chat_completion_source || '').trim();
    const modelId = agyModel
      || (source === 'deepseek'
        ? String(settings.oai_settings?.deepseek_model || 'deepseek-chat').trim()
        : String(settings.oai_settings?.custom_model || '').trim());
    const lowered = `${source} ${modelId}`.toLowerCase();
    let provider = 'gemini';
    if (lowered.includes('claude') || lowered.includes('opus') || lowered.includes('sonnet') || lowered.includes('haiku')) provider = 'claude';
    else if (lowered.includes('deepseek')) provider = 'deepseek';
    else if (lowered.includes('gpt') || lowered.includes('openai') || lowered.includes('codex') || source === 'custom') provider = 'openai';
    return {
      provider,
      source: agyModel ? 'agy' : (source || 'none'),
      modelId,
      agyModel,
    };
  }

  function readActiveChatConfig() {
    const settings = readSettings();
    const secrets = readSecrets();
    const theme = readProviderTheme();
    const cw = settings.extension_settings?.courtyardWorkspace || {};
    const oai = settings.oai_settings || {};
    const agyModel = String(cw.agyModel || '').trim();
    const oaiSource = String(oai.chat_completion_source || '').trim();
    const customModel = String(oai.custom_model || '').trim();
    const customUrl = String(oai.custom_url || '').trim();
    const customKey = extractSecretValue(secrets.api_key_custom);
    const deepseekModel = String(oai.deepseek_model || '').trim();
    const deepseekKey = extractSecretValue(secrets.api_key_deepseek);
    const reasoningByModel = cw.reasoningByModel && typeof cw.reasoningByModel === 'object' ? cw.reasoningByModel : {};

    if (agyModel) {
      const baseId = agyModel.replace(/-(?:low|medium|high|xhigh|max|minimal)$/i, '');
      const effort = String(reasoningByModel[`agy|${baseId}`] || oai.reasoning_effort || 'auto');
      return {
        providerId: 'agy',
        provider: theme.provider,
        source: 'agy',
        modelId: agyModel,
        effort,
        configured: true,
        label: `AGY · ${agyModel}`,
      };
    }

    if (oaiSource === 'deepseek' && (deepseekKey || process.env.TAVERN_DEEPSEEK_BASE_URL)) {
      const modelId = deepseekModel || 'deepseek-chat';
      return {
        providerId: 'deepseek',
        provider: 'deepseek',
        source: 'deepseek',
        modelId,
        effort: String(oai.reasoning_effort || 'auto'),
        configured: true,
        apiKey: deepseekKey,
        label: `DeepSeek · ${modelId}`,
      };
    }

    if (oaiSource === 'custom' && customModel) {
      return {
        providerId: 'codex-gateway',
        provider: theme.provider,
        source: 'custom',
        modelId: customModel,
        effort: String(oai.reasoning_effort || 'auto'),
        customUrl,
        apiKey: customKey,
        configured: true,
        label: `Work/Custom · ${customModel}`,
      };
    }

    return {
      providerId: '',
      provider: theme.provider,
      source: oaiSource || 'none',
      modelId: theme.modelId || '',
      effort: 'auto',
      configured: false,
      label: '未配置聊天模型（仅草稿）',
    };
  }

  function listCharacters() {
    const dir = path.join(webDataDir, 'characters');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter(f => /\.(?:png|webp|json)$/i.test(f))
      .sort()
      .map(file => ({
        id: file,
        name: file.replace(/\.[^.]+$/, ''),
        avatar: file,
      }));
  }

  function findCharacterFile(characterFolderOrFile) {
    const raw = path.basename(String(characterFolderOrFile || '').trim());
    if (!raw) return '';
    const dir = path.join(webDataDir, 'characters');
    if (!fs.existsSync(dir)) return '';
    if (fs.existsSync(path.join(dir, raw))) return raw;
    for (const ext of ['.png', '.webp', '.json']) {
      if (fs.existsSync(path.join(dir, raw + ext))) return raw + ext;
    }
    return '';
  }

  function readCharacterCard(characterFolderOrFile) {
    const file = findCharacterFile(characterFolderOrFile);
    if (!file) return null;
    const full = path.join(webDataDir, 'characters', file);
    try {
      const rawText = file.toLowerCase().endsWith('.json')
        ? fs.readFileSync(full, 'utf8')
        : readCharacterCardPng(fs.readFileSync(full));
      const parsed = JSON.parse(rawText);
      const data = parsed.data || parsed;
      const parts = [];
      if (data.name) parts.push(`【角色名】${data.name}`);
      if (data.system_prompt) parts.push(`【角色系统指令】\n${data.system_prompt}`);
      if (data.description) parts.push(`【角色设定】\n${data.description}`);
      if (data.personality) parts.push(`【性格】\n${data.personality}`);
      if (data.scenario) parts.push(`【场景】\n${data.scenario}`);
      if (data.mes_example) parts.push(`【对话风格示例】\n${String(data.mes_example).slice(0, 1500)}`);
      return {
        id: file,
        avatar: file,
        name: String(data.name || file.replace(/\.[^.]+$/, '')),
        systemPrompt: String(data.system_prompt || ''),
        description: String(data.description || ''),
        personality: String(data.personality || ''),
        scenario: String(data.scenario || ''),
        firstMes: String(data.first_mes || ''),
        promptBlock: parts.join('\n\n').slice(0, 12_000),
      };
    } catch {
      return {
        id: file,
        avatar: file,
        name: file.replace(/\.[^.]+$/, ''),
        systemPrompt: '',
        description: '',
        personality: '',
        scenario: '',
        firstMes: '',
        promptBlock: '',
      };
    }
  }

  function listRecentChats({ limit = 16 } = {}) {
    const chatsDir = path.join(webDataDir, 'chats');
    if (!fs.existsSync(chatsDir)) return [];
    const entries = [];
    for (const folder of fs.readdirSync(chatsDir, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      const folderPath = path.join(chatsDir, folder.name);
      for (const item of fs.readdirSync(folderPath, { withFileTypes: true })) {
        if (!item.isFile() || !item.name.endsWith('.jsonl')) continue;
        const full = path.join(folderPath, item.name);
        try {
          const stat = fs.statSync(full);
          entries.push({ folder: folder.name, file: item.name, full, mtimeMs: stat.mtimeMs, size: stat.size });
        } catch {}
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const chars = new Map(listCharacters().map(c => [c.name, c]));
    return entries.slice(0, Math.max(1, limit)).map(entry => {
      let preview = '';
      let characterName = entry.folder;
      let integrity = '';
      let hasCorruptedTail = false;
      try {
        const firstLine = readFirstLineSync(entry.full);
        if (firstLine) {
          const head = JSON.parse(firstLine);
          if (head?.character_name) characterName = String(head.character_name);
          if (typeof head?.chat_metadata?.integrity === 'string') integrity = head.chat_metadata.integrity;
        }
      } catch {}
      try {
        const tail = readTailLinesSync(entry.full, 24576);
        for (let i = tail.lines.length - 1; i >= 0; i--) {
          try {
            const row = JSON.parse(tail.lines[i]);
            if (row && typeof row.mes === 'string') {
              preview = row.mes;
              break;
            }
          } catch {
            if (i === tail.lines.length - 1) hasCorruptedTail = true;
          }
        }
      } catch {}
      const charInfo = chars.get(entry.folder) || chars.get(characterName);
      return {
        id: `${entry.folder}/${entry.file}`,
        characterFolder: entry.folder,
        characterName,
        chatFile: entry.file,
        chatName: entry.file.replace(/\.jsonl$/i, ''),
        avatar: charInfo?.avatar || '',
        updatedAt: Math.round(entry.mtimeMs),
        size: entry.size,
        integrity,
        hasCorruptedTail,
        preview: String(preview || '').replace(/\s+/g, ' ').slice(0, 140),
      };
    });
  }

  function readChatHistoryDetailed(characterFolder, chatFile, { limit = 64 } = {}) {
    let parsed;
    try {
      parsed = inspectChatFile(characterFolder, chatFile);
    } catch {
      return { messages: [], total: 0, integrity: '', corruptedLines: [], header: null };
    }
    if (!parsed.exists) {
      return { messages: [], total: 0, integrity: '', corruptedLines: [], header: null };
    }
    const messages = [];
    for (const row of parsed.rows) {
      if (row && typeof row.mes === 'string') {
        messages.push({
          index: messages.length,
          role: row.is_user ? 'user' : row.is_system ? 'system' : 'assistant',
          name: String(row.name || ''),
          content: row.mes,
          sendDate: row.send_date || '',
          extra: row.extra || undefined,
        });
      }
    }
    const sliced = limit > 0 ? messages.slice(-limit) : messages;
    return {
      messages: sliced,
      total: messages.length,
      integrity: parsed.integrity,
      revision: parsed.revision,
      corruptedLines: parsed.corruptedLines,
      header: parsed.header,
    };
  }

  function readChatHistory(characterFolder, chatFile, { limit = 64 } = {}) {
    return readChatHistoryDetailed(characterFolder, chatFile, { limit }).messages;
  }

  /**
   * Appends a single message to a SillyTavern JSONL chat file safely:
   * - Validates every existing non-empty line; stops immediately without modifying disk if any line is corrupted.
   * - Validates header chat_metadata.integrity when expectedIntegrity is supplied.
   * - Preserves SillyTavern's native newline-joined JSONL format (no trailing newline), seamlessly handling
   *   empty files, header-only files, native no-trailing-LF files, LF files, and CRLF files.
   * - Writes a backup to <webDataDir>/backups/ matching ST naming and atomically replaces the target file.
   * - Deduplicates crash-retried writes when extra.requestId matches an existing row of the same role.
   */
  function appendChatMessage(
    characterFolder,
    chatFile,
    {
      name = '主人',
      isUser = true,
      isSystem = false,
      mes = '',
      sendDate = new Date().toISOString(),
      extra = {},
      expectedIntegrity = '', expectedRevision,
    } = {},
  ) {
    const {target} = resolveChatPath(characterFolder, chatFile);
    return withSessionLock(target, () => appendLocked(characterFolder, chatFile, {name,isUser,isSystem,mes,sendDate,extra,expectedIntegrity,expectedRevision}));
  }

  function appendLocked(characterFolder, chatFile, {name,isUser,isSystem,mes,sendDate,extra,expectedIntegrity,expectedRevision}) {
    const { safeFolder, dir, target } = resolveChatPath(characterFolder, chatFile);
    fs.mkdirSync(dir, { recursive: true });

    const inspected = inspectChatFile(characterFolder, chatFile, true);
    if (inspected.corruptedLines.length > 0) {
      const firstBad = inspected.corruptedLines[0];
      throw Object.assign(
        Error(`会话文件存在损坏的记录（第 ${firstBad.lineNumber} 行），已停止写入以保护原始聊天记录，请先检查或恢复备份。`),
        { code: 'CHAT_CORRUPTED', statusCode: 409, corruptedLines: inspected.corruptedLines },
      );
    }

    if (expectedIntegrity && inspected.integrity && inspected.integrity !== expectedIntegrity) {
      throw Object.assign(
        Error('会话完整性校验未通过：磁盘上的记录已被其他入口更新，已停止写入以防覆盖。'),
        { code: 'CHAT_INTEGRITY_MISMATCH', statusCode: 409 },
      );
    }

    const requestId = extra && typeof extra === 'object' && typeof extra.requestId === 'string' ? extra.requestId : '';
    if (requestId) {
      const existing = inspected.rows.find(
        row => row?.extra?.requestId === requestId && Boolean(row.is_user) === Boolean(isUser) && Boolean(row.is_system) === Boolean(isSystem),
      );
      if (existing) {
        if(existing.mes!==String(mes??'') || existing.name!==String(name || (isUser?'You':safeFolder)) || JSON.stringify(existing.extra)!==JSON.stringify(extra))throw Object.assign(Error('同一操作编号已用于另一条内容。'),{code:'CHAT_OPERATION_CONFLICT',statusCode:409});
        return existing;
      }
    }

    if(expectedRevision!==inspected.revision)throw Object.assign(Error('请基于读取到的会话版本追加。'),{code:'CHAT_CHANGED',statusCode:409});
    const record = {
      name: String(name || (isUser ? 'You' : safeFolder)),
      is_user: Boolean(isUser),
      is_system: Boolean(isSystem),
      send_date: sendDate,
      mes: String(mes ?? ''),
      extra: extra && typeof extra === 'object' ? extra : {},
    };

    const nextLines = [];
    if (inspected.lines.length === 0) {
      const header = {
        user_name: 'You',
        character_name: safeFolder,
        create_date: sendDate,
        chat_metadata: { integrity: randomUUID() },
      };
      nextLines.push(JSON.stringify(header));
    } else {
      nextLines.push(...inspected.lines);
    }
    nextLines.push(JSON.stringify(record));

    // Match SillyTavern's native trySaveChat format: '\n'-joined with NO trailing newline.
    const serialized = nextLines.join('\n');
    atomicWriteTextSync(target, serialized);
    backupChatData(safeFolder, serialized);
    return record;
  }

  /**
   * F5: Create an isolated chat branch copying messages 0..messageIndex without modifying parent chat.
   * Strips future-containing compaction summaries (`courtyardCompaction`) and generates a fresh integrity token.
   */
  async function createChatBranch({ characterFolder, chatFile, messageIndex, branchName = '', revision, operationId } = {}) {
    const {target} = resolveChatPath(characterFolder, chatFile);
    return withSessionLock(target, () => {
      expectSnapshot(target, revision);
      const inspected = inspectChatFile(characterFolder, chatFile);
      if (!inspected.exists) {
        throw Object.assign(Error('原聊天文件不存在，无法创建分支。'), { code: 'NOT_FOUND', statusCode: 404 });
      }
      if (inspected.corruptedLines.length > 0) {
        throw Object.assign(Error('原聊天记录存在损坏行，请先修复后再创建分支。'), { code: 'CHAT_CORRUPTED', statusCode: 409, corruptedLines: inspected.corruptedLines });
      }
      const headerRow = inspected.header || { user_name: 'You', character_name: inspected.safeFolder, create_date: new Date().toISOString(), chat_metadata: {} };
      const msgRows = inspected.header ? inspected.rows.slice(1) : inspected.rows;
      const idx = Math.floor(Number(messageIndex));
      if (!Number.isFinite(idx) || idx < 0 || idx >= msgRows.length) {
        throw Object.assign(Error(`分叉消息序号无效（0–${Math.max(0, msgRows.length - 1)}）。`), { code: 'INVALID_BRANCH_INDEX', statusCode: 400 });
      }
      const sourceChatId = inspected.safeFile.replace(/\.jsonl$/i, '');
      const cleanLabel = sanitizeFileSegment(branchName).slice(0, 40);
      const token = operationId ? crypto.createHash('sha256').update(String(operationId)).digest('hex').slice(0,24) : null;
      const stamp = formatBackupTimestamp();
      const shortId = randomUUID().slice(0, 6);
      const branchChatId = token ? 'branch-' + token : cleanLabel
        ? `${cleanLabel}-${stamp}-${shortId}`
        : `${sourceChatId}-branch-${stamp}-${shortId}`;
      const branchFile = `${branchChatId}.jsonl`;
      const { target: branchTarget } = resolveChatPath(inspected.safeFolder, branchFile);

      const origin = { parentChatId: sourceChatId, parentChatFile: inspected.safeFile, branchFromIndex: idx };
      if (fs.existsSync(branchTarget)) {
        const saved = inspectChatFile(inspected.safeFolder,branchFile);
        const info = saved.header?.chat_metadata?.courtyardBranch;
        if (!token || saved.corruptedLines.length || info?.parentRevision !== revision || info?.label !== cleanLabel ||
            !Object.entries(origin).every(([k,v])=>info?.[k] === v)) {
          throw Object.assign(Error('分支请求与已有记录冲突。'), { statusCode:409 });
        }
        return { characterFolder: inspected.safeFolder,...origin,branchChatId,branchFile,messageCount:idx+1,integrity:saved.integrity };
      }
      const cleanMeta = { ...(headerRow.chat_metadata || {}) };
      // Never inherit future-containing compaction summaries or stale temporary state into a branch (F5).
      delete cleanMeta.courtyardCompaction;
      delete cleanMeta.pendingQueue;
      cleanMeta.integrity = randomUUID();
      cleanMeta.courtyardBranch = {
        ...origin,
        ...(token ? {parentRevision:revision,label:cleanLabel} : {}),
        createdAt: Date.now(),
      };

      const nextHeader = {
        ...headerRow,
        create_date: new Date().toISOString(),
        chat_metadata: cleanMeta,
      };
      const sliced = msgRows.slice(0, idx + 1);
      const serialized = [JSON.stringify(nextHeader), ...sliced.map(row => JSON.stringify(row))].join('\n');
      atomicWriteTextSync(branchTarget, serialized);
      return {
        characterFolder: inspected.safeFolder,
        parentChatId: sourceChatId,
        parentChatFile: inspected.safeFile,
        branchChatId,
        branchFile,
        branchFromIndex: idx,
        messageCount: sliced.length,
        integrity: cleanMeta.integrity,
      };
    });
  }

  async function assemblePrompt(args = {}) {
    const {characterId}=args;
    const card=characterId ? readCharacterCard(characterId) : null;
    const character=card || (characterId ? {id:characterId,name:String(characterId)} : null);
    if(promptAssembler)return promptAssembler({...args,character});
    return compileLegacyPrompt({...args,character});
  }

  async function dispose() {}

  return {
    describe,
    health,
    withChatLock,
    inspectChatFile,
    readSettings,
    readProviderTheme,
    readActiveChatConfig,
    listCharacters,
    findCharacterFile,
    readCharacterCard,
    listRecentChats,
    readChatHistory,
    readChatHistoryDetailed,
    appendChatMessage,
    createChatBranch,
    assemblePrompt,
    dispose,
  };
}
