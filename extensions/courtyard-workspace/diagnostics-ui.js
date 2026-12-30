import { bridge } from './bridge-client.js';
import {renderDiagnosticsPanel as renderShared} from './diagnostics-render.js';

const STATE_LABELS = {
  ok: '正常',
  not_started: '未启动',
  waiting: '等待中',
  unavailable: '不可用',
  failed: '失败',
};

export async function runDiagnostics({ symptom = 'all', jobId = '', taskId = '' } = {}, request=bridge) {
  return request('/api/diagnostics/check', {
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

export function renderDiagnosticsPanel(options){return renderShared({...options,dispatch:dispatchDiagnosticAction});}
