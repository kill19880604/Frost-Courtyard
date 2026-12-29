import { bridge } from './bridge-client.js';

const STATE_LABELS = {
  ok: '正常',
  not_started: '未启动',
  waiting: '等待中',
  unavailable: '不可用',
  failed: '失败',
};

export async function runDiagnostics({ symptom = 'all', jobId = '', taskId = '' } = {}) {
  return bridge('/api/diagnostics/check', {
    symptom,
    ...(jobId ? { jobId } : {}),
    ...(taskId ? { taskId } : {}),
  }, AbortSignal.timeout(12000));
}

export async function dispatchDiagnosticAction(actionId, handlers = {}) {
  if (typeof handlers[actionId] === 'function') {
    return handlers[actionId]();
  }
  if (actionId === 'open_models') {
    document.querySelector('#cw-tasks-nav')?.click();
    requestAnimationFrame(() => {
      document.querySelector('#cw-tasks .cw-task-tab[data-tab="models"]')?.click();
    });
    return;
  }
  if (actionId === 'open_qq') {
    document.querySelector('#cw-qq-nav')?.click();
    return;
  }
  if (actionId === 'open_connections') {
    const drawer = document.querySelector('#sys-settings-button');
    const group = drawer?.closest('details.cw-nav-config');
    if (group && !group.open) group.open = true;
    drawer?.querySelector('.drawer-icon')?.click();
    return;
  }
  if (actionId === 'reconcile_gpu') {
    await bridge('/api/resources/gpu/reconcile', { force: false });
    return;
  }
  if (actionId === 'check_drawing') {
    document.querySelector('#cw-drawing-nav')?.click();
    return;
  }
  if (actionId === 'check_voice') {
    document.querySelector('#cw-voice-toggle, [data-cw-inspector="voice"]')?.click();
    return;
  }
}

export function renderDiagnosticsPanel({ container, result, button, handlers = {}, onError = () => {} }) {
  container.replaceChildren();
  if (!result || !Array.isArray(result.checks)) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.className = 'cw-diag-box';
  container.dataset.overall = result.overall || 'ok';

  const header = document.createElement('div');
  header.className = 'cw-diag-head';
  const title = document.createElement('strong');
  title.textContent = `只读诊断 · ${STATE_LABELS[result.overall] || result.overall}`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'cw-button cw-diag-close';
  closeBtn.textContent = '收起';
  closeBtn.addEventListener('click', () => { container.hidden = true; });
  header.append(title, closeBtn);
  container.append(header);

  const list = document.createElement('ul');
  list.className = 'cw-diag-list';
  for (const check of result.checks) {
    const li = document.createElement('li');
    li.className = 'cw-diag-row';
    li.dataset.state = check.state || 'ok';
    const top = document.createElement('div');
    top.className = 'cw-diag-row-top';
    const badge = document.createElement('span');
    badge.className = 'cw-diag-badge';
    badge.textContent = STATE_LABELS[check.state] || check.state;
    const label = document.createElement('strong');
    label.textContent = check.label || '';
    top.append(badge, label);

    const summary = document.createElement('p');
    summary.className = 'cw-diag-summary';
    summary.textContent = check.summary || '';
    li.append(top, summary);

    if (Array.isArray(check.actions) && check.actions.length) {
      const actions = document.createElement('div');
      actions.className = 'cw-diag-actions';
      for (const act of check.actions) {
        const btn = button
          ? button(act.label, 'arrow-right', async () => {
            btn.disabled = true;
            try { await dispatchDiagnosticAction(act.id, handlers); }
            catch (err) { onError(err.message); }
            finally { btn.disabled = false; }
          }, 'cw-diag-action')
          : (() => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'cw-button cw-diag-action';
            b.textContent = act.label;
            b.addEventListener('click', async () => {
              b.disabled = true;
              try { await dispatchDiagnosticAction(act.id, handlers); }
              catch (err) { onError(err.message); }
              finally { b.disabled = false; }
            });
            return b;
          })();
        actions.append(btn);
      }
      li.append(actions);
    }
    list.append(li);
  }
  container.append(list);
}
