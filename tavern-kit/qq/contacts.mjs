import { bindingId } from './core.mjs';

// Account-scoped, in-memory directory. Reading contacts never enables a reply or creates history.
export function createContactDirectory(bot, { now = Date.now, ttl = 600000, resolveId = bindingId } = {}) {
  let cached, pending;
  return async function contacts(force = false) {
    if (!bot.online || !bot.account) throw Error('请先登录 QQ，再读取好友和群聊。');
    const account = bot.account;
    if (!force && cached?.account === account && now() - cached.updated < ttl) return cached;
    if (pending?.account === account) return pending.task;
    const request = { account };
    request.task = (async () => {
      const results = await Promise.allSettled([bot.call('get_friend_list'), bot.call('get_group_list')]);
      if (!bot.online || bot.account !== account) throw Error('QQ 账号已变化，请重新读取联系人。');
      const entries = new Map(), errors = [];
      for (const [index, kind] of ['private', 'group'].entries()) {
        const result = results[index];
        if (result.status === 'rejected') {
          errors.push(`${kind === 'private' ? '好友' : '群聊'}读取失败：${result.reason.message}`);
          for (const c of cached?.account === account ? cached.contacts : []) if (c.kind === kind) entries.set(c.id, c);
          continue;
        }
        for (const item of result.value) {
          const target = String(kind === 'private' ? item.user_id : item.group_id);
          if (!/^[1-9]\d{4,12}$/.test(target) || target === account && kind === 'private') continue;
          const label = String(kind === 'private' ? item.remark || item.nickname || target : item.group_name || target);
          const id = resolveId(kind, target, account);
          entries.set(id, { id, kind, target, label });
        }
      }
      cached = { account, contacts: [...entries.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')), errors, updated: now() };
      return cached;
    })().finally(() => { if (pending === request) pending = undefined; });
    pending = request;
    return request.task;
  };
}
