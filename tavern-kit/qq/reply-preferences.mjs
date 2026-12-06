import { sessionKey } from './core.mjs';

const empty = { account: '', revision: 0, accounts: {} };
const validAccount = account => /^[1-9]\d{4,12}$/.test(account);

export function rememberReplyAccount(settings, account) {
  if (!validAccount(account) || settings?.account === account) return settings;
  return { ...(settings ?? empty), account };
}

export function readReplyPreferences(settings, account = settings?.account || '') {
  const preference = settings?.accounts[account];
  return { account, revision: settings?.revision ?? 0, enabled: preference?.enabled === true, sessions: preference?.sessions ?? {} };
}

export function sessionPreference(preferences, binding) {
  return preferences.sessions[sessionKey(preferences.account, binding.kind, binding.target)] === true;
}

export function saveReplyPreference(settings, account, enabled, binding) {
  const previous = readReplyPreferences(settings, account);
  const updated = binding
    ? { enabled: previous.enabled, sessions: { ...previous.sessions, [sessionKey(account, binding.kind, binding.target)]: binding.enabled } }
    : { enabled, sessions: previous.sessions };
  return { account, revision: previous.revision + 1, accounts: { ...settings?.accounts, [account]: updated } };
}
