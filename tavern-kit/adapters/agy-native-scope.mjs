import {validateScope} from '../core/contracts.mjs';
// Ordinary Web/QQ keys remain unchanged. Owned web groups include the
// selected group and its speaking member, preventing cross-group collisions.
export function nativeAgyKeys(scope,kind='private'){
 const s=validateScope(scope),webGroup=s.channel==='web'&&kind==='group';
 if(webGroup){if(!/^group:[a-zA-Z0-9_-]{1,118}$/.test(s.actorId||''))throw Error('网页 ACP 群范围无效。');
  const tuple=['web-group',s.accountId||'',s.actorId.slice(6),s.conversationId,s.roleId||''];const key=JSON.stringify(tuple);
  return {diskScope:key,sessionKey:'web-group:'+key};
 }
 if(s.channel==='web'&&s.actorId?.startsWith('group:'))throw Error('网页 ACP 群不能进入独聊会话。');
 return {diskScope:JSON.stringify([s.channel,s.accountId||'',s.conversationId]),sessionKey:s.channel+':'+(s.accountId||'web')+':'+s.conversationId};
}
