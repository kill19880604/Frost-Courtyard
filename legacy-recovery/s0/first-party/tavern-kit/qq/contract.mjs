export function inspectContract(action, value) {
  if (action === 'get_login_info') return !!value && /^[1-9]\d{4,12}$/.test(String(value.user_id)) && typeof value.nickname === 'string';
  if (action === 'get_status') return value?.online === true && value?.good !== false;
  if (action === 'get_friend_list') return Array.isArray(value) && value.every(v => /^[1-9]\d{4,12}$/.test(String(v.user_id)) && typeof v.nickname === 'string');
  if (action === 'get_group_list') return Array.isArray(value) && value.every(v => /^[1-9]\d{4,12}$/.test(String(v.group_id)) && typeof v.group_name === 'string');
  return false;
}
