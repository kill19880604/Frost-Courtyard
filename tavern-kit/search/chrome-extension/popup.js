import { referenceSites, referenceAccess } from './site-grants.js';

const site = document.querySelector('#site'), status = document.querySelector('#status');
const buttons = new Map(referenceSites.map(spec => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = spec.label;
  button.onclick = () => grant(spec.origins, spec.label);
  document.querySelector('#reference-access').append(button);
  return [spec.id, button];
}));

async function refresh() {
  const access = await referenceAccess();
  for (const { id, label } of referenceSites) {
    const button = buttons.get(id);
    button.textContent = label + (access[id] ? ' · 已允许' : ' · 允许读取');
    button.disabled = access[id];
  }
}

async function grant(origins, label) {
  try {
    const allowed = await chrome.permissions.request({ origins });
    status.textContent = allowed ? '已允许 ' + label : '尚未获得 ' + label + ' 的读取权限。';
    await refresh();
  } catch (error) { status.textContent = error.message; }
}

chrome.runtime.sendMessage({ type: 'permission-target' }).then(message => {
  document.querySelector('#connection').textContent = message?.connected ? '酒馆已连接' : '等待酒馆连接';
  if (message?.url && !site.value && document.activeElement !== site) site.value = message.url;
}).catch(() => { document.querySelector('#connection').textContent = '酒馆未连接'; });
void refresh();

document.querySelector('#site-form').onsubmit = event => {
  event.preventDefault();
  try {
    const url = new URL(site.value);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error();
    void grant([`${url.origin}/*`], url.hostname);
  } catch { status.textContent = '请填写 HTTPS 网站地址。'; }
};
document.querySelector('#tavern').onclick = async () => {
  const cfg = await fetch(chrome.runtime.getURL('runtime.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
  return chrome.tabs.create({ url: 'http://127.0.0.1:' + (Number.isInteger(cfg.web) ? cfg.web : 8000) + '/' });
};
