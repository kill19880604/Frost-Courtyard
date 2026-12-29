import { bridge, subscribe } from './bridge-client.js';
import { openConversation } from './conversation-navigation.js';
import { syncRows } from './list-rows.js';
import { onLayerEscape, pageHeading } from './layers.js';
import { transitionPage } from './motion.js';
import { getDesktopPrefs, isDesktopHost } from './desktop-shell.js';
import { renderDiagnosticsPanel, runDiagnostics } from './diagnostics-ui.js';

export function setupWorkbench({ button, closePanel, generate, saveMediaResult, navButtons = null }) {
    const q = selector => document.querySelector(selector), nav = q('#top-settings-holder');
    let active;
    let group = null;
    if (!navButtons) {
        group = document.createElement('div'); group.className = 'cw-nav-group'; group.setAttribute('aria-label', '创作与管理');
        group.innerHTML = '<span class="cw-nav-group-label">创作与管理</span>';
        nav.querySelector('.cw-nav-group').after(group);
    }
    const pages = new Map();
    function close(keepBodyClass = false) {
        if (!active) return;
        active.onLeave?.();
        active.root.hidden = active.root.inert = true; active.nav.setAttribute('aria-current', 'false'); active = null;
        if (!keepBodyClass && document.body.classList.contains('cw-workbench-open')) document.body.classList.remove('cw-workbench-open');
    }
    function returnToChat() {
        const opener = active?.opener, fallback = active?.nav;
        transitionPage(q('#sheld'), 'chat');
        close();
        q('#sheld').inert = false;
        document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
        const target = opener?.isConnected && opener.getClientRects().length && !opener.closest('[inert]') ? opener : fallback;
        target?.focus({ preventScroll: true });
    }
    async function openPage(id) {
        const page = pages.get(id);
        if (!page || active === page) return;
        page.opener = document.activeElement?.closest('.cw-conversation-actions button, .cw-home-tools button') || page.nav;
        if (document.body.classList.contains('courtyard-focus')) q('#cw-focus').click();
        // Activate target page BEFORE closing outgoing native drawers so the sidebar never flashes back to Chat.
        transitionPage(page.root, id);
        close(true);
        active = page;
        page.root.hidden = false;
        page.root.inert = false;
        page.nav.setAttribute('aria-current', 'page');
        if (!document.body.classList.contains('cw-workbench-open')) document.body.classList.add('cw-workbench-open');
        const stage = q('#cw-main-stage');
        if (stage.inert) stage.inert = false;
        closePanel(undefined, false);
        document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: id }));
        requestAnimationFrame(() => {
            if (active === page && !page.root.hidden && !page.root.inert && !page.root.contains(document.activeElement)) {
                page.back.focus({ preventScroll: true });
            }
        });
        try { await page.load(); } catch (error) { page.tell(error.message, true); }
    }
    function mount(id, label, icon) {
        const root = document.createElement('section'); root.id = id; root.className = 'cw-workbench-page'; root.hidden = root.inert = true;
        root.setAttribute('aria-label', label);
        root.innerHTML = '<p class="cw-workbench-status" role="status"></p><div class="cw-workbench-body"></div>';
        const { root: heading, back } = pageHeading({ button, label, close: returnToChat });
        heading.classList.add('cw-workbench-heading');
        root.prepend(heading);
        const page = { root, back, body: root.querySelector('.cw-workbench-body'), tell(text, error = false) { const status = root.querySelector('[role=status]'); status.textContent = text; status.dataset.error = String(error); }, close, load: async () => {} };
        const existingNav = navButtons?.[id] || null;
        page.nav = existingNav || button(label, icon, () => void openPage(id), 'cw-nav-entry');
        page.nav.setAttribute('aria-controls', id); page.nav.id = id + '-nav';
        page.nav.setAttribute('aria-label', label); page.nav.title = label;
        if (!existingNav && group) group.append(page.nav);
        q('#cw-main-stage').append(root);
        pages.set(id, page);
        return page;
    }

    const markPanelMount = (name, t0) => {
        if (globalThis.__cwBootMarks?.panels) {
            globalThis.__cwBootMarks.panels[name] = Math.round((performance.now() - t0) * 10) / 10;
        }
    };

    const drawingPage = mount('cw-drawing', '绘图', 'image');
    let drawingApi = null, drawingPromise = null;
    async function ensureDrawing() {
        if (drawingApi) return drawingApi;
        if (drawingPromise) return drawingPromise;
        const t0 = performance.now();
        drawingPromise = import('./drawing-workbench.js').then(({ setupDrawingWorkbench }) => {
            drawingApi = setupDrawingWorkbench({ page: drawingPage, button, saveMediaResult });
            markPanelMount('drawingMountMs', t0);
            return drawingApi;
        }).catch(error => {
            drawingPromise = null;
            throw error;
        });
        return drawingPromise;
    }
    const initialDrawingLoad = async () => {
        await ensureDrawing();
        if (!drawingPage.root.hidden && drawingPage.load !== initialDrawingLoad) return drawingPage.load();
    };
    drawingPage.load = initialDrawingLoad;
    const drawing = {
        async openFromChat(text) {
            const api = await ensureDrawing();
            return api.openFromChat(text);
        },
        async openRecipe(recipe) {
            const api = await ensureDrawing();
            return api.openRecipe(recipe);
        },
    };

    const library = mount('cw-library', '素材库', 'images');
    let libraryLoader = null, libraryPromise = null;
    library.load = async () => {
        if (!libraryLoader) {
            const t0 = performance.now();
            libraryPromise ??= import('./library.js').then(({ setupLibrary }) => {
                libraryLoader = setupLibrary({ page: library, button, generate, openDrawing: recipe => void drawing.openRecipe(recipe) });
                markPanelMount('libraryMountMs', t0);
                return libraryLoader;
            }).catch(error => { libraryPromise = null; throw error; });
            await libraryPromise;
        }
        return libraryLoader();
    };

    const presets = mount('cw-presets', '会话预设', 'sliders');
    let presetsLoader = null, presetsPromise = null;
    presets.load = async () => {
        if (!presetsLoader) {
            const t0 = performance.now();
            presetsPromise ??= import('./presets.js').then(({ setupPresets }) => {
                presetsLoader = setupPresets({ page: presets, button });
                markPanelMount('presetsMountMs', t0);
                return presetsLoader;
            }).catch(error => { presetsPromise = null; throw error; });
            await presetsPromise;
        }
        return presetsLoader();
    };

    const tasks = mount('cw-tasks', '任务与运行', 'clock-rotate-left');

    const cleanup = mount('cw-space-cleanup', '空间清理', 'trash');
    let cleanupLoader = null, cleanupPromise = null;
    cleanup.load = async () => {
        if (!cleanupLoader) {
            cleanupPromise ??= import('./space-cleanup.js').then(({ setupSpaceCleanup }) => {
                cleanupLoader = setupSpaceCleanup({ page: cleanup, button });
                return cleanupLoader;
            }).catch(error => { cleanupPromise = null; throw error; });
            await cleanupPromise;
        }
        return cleanupLoader();
    };

    tasks.body.innerHTML = `<div class="cw-task-tabs" role="tablist" aria-label="任务与模型视图">
      <button type="button" class="cw-button cw-task-tab" role="tab" data-tab="runtime" aria-selected="true">运行任务</button>
      <button type="button" class="cw-button cw-task-tab" role="tab" data-tab="models" aria-selected="false">模型与模块</button>
    </div>
    <div class="cw-task-pane" data-pane="runtime"><div class="cw-task-tools"></div><div class="cw-desktop-status cw-task-tools"></div><div class="cw-task-list"></div><details class="cw-performance"><summary>运行与耗时记录</summary><div class="cw-performance-data"></div></details></div>
    <div class="cw-task-pane" data-pane="models" hidden></div>`;
    let modelManager = null, modelManagerPromise = null;
    async function ensureModelManager() {
        if (modelManager) return modelManager;
        if (modelManagerPromise) return modelManagerPromise;
        const t0 = performance.now();
        modelManagerPromise = import('./model-manager.js').then(({ createModelManager }) => {
            modelManager = createModelManager({ button, tell: tasks.tell });
            tasks.body.querySelector('[data-pane="models"]').append(modelManager.root);
            markPanelMount('modelsMountMs', t0);
            return modelManager;
        }).catch(error => {
            modelManagerPromise = null;
            tasks.tell('模型管理载入失败：' + error.message, true);
            throw error;
        });
        return modelManagerPromise;
    }
    let activeTaskTab = 'runtime';
    function switchTaskTab(tab) {
        activeTaskTab = tab === 'models' ? 'models' : 'runtime';
        for (const btn of tasks.body.querySelectorAll('.cw-task-tab')) {
            btn.setAttribute('aria-selected', String(btn.dataset.tab === activeTaskTab));
        }
        for (const pane of tasks.body.querySelectorAll('.cw-task-pane')) {
            const hide = pane.dataset.pane !== activeTaskTab;
            pane.hidden = hide;
            pane.inert = hide;
        }
        tasks.body.dispatchEvent(new CustomEvent('cw:subtab-changed', { bubbles: true, detail: { tab: activeTaskTab } }));
        if (activeTaskTab === 'models') {
            void ensureModelManager().then(mm => mm.load()).catch(() => {});
        }
    }
    for (const tabBtn of tasks.body.querySelectorAll('.cw-task-tab')) {
        tabBtn.addEventListener('click', () => switchTaskTab(tabBtn.dataset.tab));
    }
    let taskValues = [], showFinished = false;
    tasks.body.querySelector('.cw-task-tools').append(button('显示已完成', 'clock-rotate-left', () => { showFinished = !showFinished; renderTasks(); }), button('刷新状态', 'rotate', async () => { try { await tasks.load(); } catch (error) { tasks.tell(error.message, true); } }));
    const stateNames = { queued: '排队中', running: '进行中', cancelling: '正在停止', done: '已完成', failed: '未完成', cancelled: '已取消' };
    const kindNames = { image: '配图', audio: '语音', text: '文字', search: '搜索', send: 'QQ 发送', compact: '压缩', gpu: '本机生成' };
    const time = ms => (Math.max(0, ms) / 1000).toFixed(1) + ' 秒';
    const duration = ms => ms < 100 ? Math.round(ms) + ' ms' : time(ms);
    const runningStates = new Set(['queued', 'running', 'cancelling']);
    const phaseLabel = phase => phase === '理解意图与生成回复' ? '生成回复' : phase;
    const taskList = tasks.body.querySelector('.cw-task-list');
    function mountTaskRow(initial) {
        const element = document.createElement('article');
        element.className = 'cw-task-row'; element.dataset.taskId = initial.id;
        const title = document.createElement('h3'), status = document.createElement('p');
        const phase = document.createTextNode(''), elapsed = document.createElement('span');
        elapsed.dataset.taskElapsed = initial.id;
        status.append(phase, elapsed);
        const error = document.createElement('p'); error.className = 'cw-task-error';
        const details = document.createElement('details'); details.className = 'cw-task-details';
        const summary = document.createElement('summary');
        const detailMeta = document.createElement('p'); detailMeta.className = 'cw-task-meta';
        const artifactList = document.createElement('ul'); artifactList.className = 'cw-task-artifact-list';
        const stepList = document.createElement('ul'); stepList.className = 'cw-task-step-list';
        const timing = document.createElement('p'); timing.className = 'cw-task-timing';
        summary.textContent = '任务详情与阶段耗时';
        details.append(summary, detailMeta, artifactList, stepList, timing);
        const diagBox = document.createElement('div'); diagBox.hidden = true;
        const actionsRow = document.createElement('div'); actionsRow.className = 'cw-inline-actions';
        let task = initial, last;
        const stop = button('停止此任务', 'square', async () => {
            try { await bridge('/api/tasks/cancel', { id: task.id }); }
            catch (failure) { tasks.tell(failure.message, true); }
        });
        const diagnose = button('诊断原因', 'sliders', async () => {
            diagnose.disabled = true;
            diagnose.setAttribute('aria-busy', 'true');
            try {
                const symptom = task.kind === 'audio' ? 'voice' : task.kind === 'image' ? 'drawing' : task.channel === 'qq' ? 'qq' : 'chat';
                const res = await runDiagnostics({ symptom, taskId: task.id });
                renderDiagnosticsPanel({ container: diagBox, result: res, button, onError: msg => tasks.tell(msg, true) });
            } catch (failure) {
                tasks.tell(failure.message, true);
            } finally {
                diagnose.disabled = false;
                diagnose.removeAttribute('aria-busy');
            }
        }, 'cw-diag-btn');
        const back = button('返回所属会话', 'arrow-right', async () => {
            try {
                if (task.origin) await openConversation(task);
                else { close(); q('#cw-qq-nav').click(); }
            } catch (failure) { tasks.tell(failure.message, true); }
        });
        actionsRow.append(stop, diagnose, back);
        element.append(title, status, error, details, actionsRow, diagBox);
        function update(value) {
            const signature = JSON.stringify(value);
            if (signature === last) return;
            last = signature; task = value;
            element.dataset.state = task.status;
            title.textContent = (kindNames[task.kind] || '任务') + ' · ' + task.label;
            const progressText = task.progress?.total > 0 ? ` · 第 ${task.progress.step}/${task.progress.total} 步` : '';
            const waitText = task.position ? ` · 排队第 ${task.position} 位` : task.waitReason ? ` · ${task.waitReason}` : '';
            phase.nodeValue = (task.channel === 'qq' ? 'QQ 会话' : '酒馆聊天') + ' · ' + stateNames[task.status] + ' · ' + phaseLabel(task.phase) + progressText + waitText + ' · ';
            elapsed.textContent = time(task.duration ?? Date.now() - task.created);
            error.hidden = !task.error; error.textContent = task.error || '';

            const metaParts = [];
            if (task.handoff) {
                const gpu = task.handoff;
                const gib = bytes => (bytes / 1024 ** 3).toFixed(1);
                metaParts.push(`显卡准备 ${duration(gpu.switchMs ?? gpu.waitMs)}，估计可用 ${gib(gpu.freeBytes)} GiB，目标 ${gib(gpu.preferredBytes)} GiB`
                    + (gpu.constrained ? '（显存偏紧）' : ''));
            }
            if (task.progress?.stepMs > 0) metaParts.push('上一步 ' + time(task.progress.stepMs));
            if (task.model?.modelId || task.model?.source) {
                const mDesc = [task.model.source, task.model.modelId, task.model.effort && task.model.effort !== 'auto' ? `思考 ${task.model.effort}` : ''].filter(Boolean).join(' / ');
                metaParts.push('实际模型：' + mDesc + (task.model.switchReason ? `（${task.model.switchReason}）` : ''));
            }
            if (Number.isInteger(task.totalSegments) && task.totalSegments > 0) {
                metaParts.push(`已送达：${task.sentCount ?? 0} / ${task.totalSegments} 段`);
            }
            if (task.parentTaskId) {
                metaParts.push('关联原任务分步重试');
            }
            detailMeta.hidden = !metaParts.length;
            detailMeta.textContent = metaParts.join(' · ');

            const artifacts = Array.isArray(task.artifacts) ? task.artifacts : [];
            artifactList.hidden = !artifacts.length;
            artifactList.replaceChildren(...artifacts.map(art => {
                const li = document.createElement('li');
                li.textContent = `${art.type === 'audio' ? '语音产物' : art.type === 'image' ? '图片产物' : '产物'} · ${art.label || art.url} · ${art.confirmedSent ? '已确认送达' : '已保留本地'}`;
                return li;
            }));

            const steps = Array.isArray(task.steps) ? task.steps : [];
            stepList.hidden = !steps.length;
            stepList.replaceChildren(...steps.map(step => {
                const li = document.createElement('li');
                li.className = 'cw-task-step';
                li.dataset.state = step.status;
                const labelEl = document.createElement('span');
                const attemptText = step.attempt > 1 ? `（第 ${step.attempt} 次）` : '';
                const deliveredText = step.confirmedSent ? ' · 已确认送达' : '';
                labelEl.textContent = `${step.label || step.kind} · ${stateNames[step.status] || step.status}${attemptText}${deliveredText}${step.error ? `：${step.error}` : ''}`;
                li.append(labelEl);
                if (['failed', 'cancelled'].includes(step.status) && step.retryable !== false && !step.confirmedSent) {
                    const retryBtn = button('重试此步骤', 'rotate', async () => {
                        retryBtn.disabled = true;
                        retryBtn.setAttribute('aria-busy', 'true');
                        try {
                            await bridge('/api/tasks/retry-step', { taskId: task.id, stepId: step.id });
                            tasks.tell(`已启动「${step.label || step.kind}」分步重试。`);
                        } catch (failure) {
                            tasks.tell(failure.message, true);
                        } finally {
                            retryBtn.disabled = false;
                            retryBtn.removeAttribute('aria-busy');
                        }
                    });
                    li.append(retryBtn);
                }
                return li;
            }));

            const timingText = [
                task.firstTokenMs !== undefined ? '首段文字 ' + time(task.firstTokenMs) : '',
                ...(task.phases || []).filter(p => p.ms > 0).map(p => phaseLabel(p.name) + ' ' + duration(p.ms)),
            ].filter(Boolean).join(' · ');
            timing.hidden = !timingText;
            timing.textContent = timingText ? '耗时：' + timingText : '';
            if (task.speechMs) {
                const { prepare, load, render, encode } = task.speechMs;
                timing.hidden = false;
                const speech = document.createElement('span');
                speech.style.display = 'block';
                speech.textContent = `语音明细 · 等待依赖 ${duration(prepare)} · 加载权重 ${duration(load)} · 合成 ${duration(render)} · 编码 ${encode} ms`;
                timing.append(speech);
            }

            details.hidden = !metaParts.length && !artifacts.length && !steps.length && timing.hidden;
            stop.hidden = !task.cancellable || !['running', 'queued'].includes(task.status);
            diagnose.hidden = !['failed', 'queued'].includes(task.status) && !task.waitReason;
            back.hidden = !task.origin && task.channel !== 'qq';
            back.querySelector('span').textContent = task.origin ? '返回所属会话' : '查看 QQ 会话';
        }
        return { element, update };
    }
    function renderTasks() {
        const running = taskValues.filter(t => runningStates.has(t.status));
        const badge = tasks.nav.querySelector('span'), label = '任务与运行' + (running.length ? ' · ' + running.length : '');
        if (badge.textContent !== label) badge.textContent = label;
        if (active !== tasks) return;
        const visible = showFinished ? taskValues : running;
        syncRows(taskList, visible, task => task.id, mountTaskRow);
        if (!visible.length) taskList.textContent = showFinished ? '暂无任务记录。' : '暂无运行中的任务。';
    }
    let taskRequest;
    tasks.load = () => {
        if (activeTaskTab === 'models') void ensureModelManager().then(mm => mm.load()).catch(() => {});
        return taskRequest ??= loadTasks().finally(() => { taskRequest = null; });
    };
    async function loadTasks() {
        const result = await bridge('/api/tasks'); taskValues = result.tasks; renderTasks();
        const perf = result.performance;
        tasks.body.querySelector('.cw-performance-data').textContent = '协调服务运行 ' + time(perf.uptimeMs) + ' · 内存 ' + perf.rssMB + ' MB · 事件循环 P95 ' + perf.eventLoopP95Ms + ' ms';
        if (result.startup) {
            const log = document.createElement('p'); log.textContent = '最近启动 ' + new Date(result.startup.at).toLocaleString('zh-CN') + ' · ' + result.startup.entries.map(e => ({ gateway: '套餐连接', sillytavern: '聊天', comfyui: '绘图', voice: '语音', qq: '协调服务' })[e.service] + ' ' + time(e.ms) + ' ' + ({ reused: '复用进程', starting: '启动中', ready: '已就绪' })[e.state]).join(' / ');
            tasks.body.querySelector('.cw-performance-data').append(log);
        }
        const main = new URLSearchParams(location.search).get('cw-main') || '';
        const desktop = await bridge('/api/desktop?main=' + encodeURIComponent(main));
        const prefs = isDesktopHost() ? await getDesktopPrefs() : null;
        const panel = tasks.body.querySelector('.cw-desktop-status');
        const last = desktop.last;
        const mainText = isDesktopHost()
            ? (prefs?.closeToTray !== false ? '桌面应用 · 关闭最小化托盘' : '桌面应用 · 关闭直接退出')
            : (desktop.managed ? desktop.main ? '主窗口 · 关闭直接退出' : '浏览窗口' : '独立服务模式');
        const qqShort = desktop.qq === '在线' ? '在线' : '未连接';
        const statusSummary = document.createElement('span');
        statusSummary.textContent = [
            mainText,
            `QQ ${qqShort}`,
            `绘图 ${desktop.drawingOnline ? '就绪' : '休眠'}`,
            `语音 ${desktop.voiceOnline ? '就绪' : '休眠'}`,
        ].join(' · ');
        panel.replaceChildren(statusSummary);
        if (desktop.managed && !desktop.main && !isDesktopHost()) panel.append(button('回到主窗口', 'arrow-right', () => bridge('/api/desktop', { action: 'focus' }).catch(error => tasks.tell(error.message, true))));
        if (desktop.qq !== '在线') panel.append(button('检查 QQ', 'arrow-right', () => document.querySelector('#cw-qq-nav')?.click()));
        if (last && (last.failed || last.pending)) {
            const info = document.createElement('details'), title = document.createElement('summary');
            title.textContent = '查看上次退出结果';
            info.append(title, (last.failed ? '退出未完成' : '已退出') + ' · 待核对发送 ' + (last.pending ?? '未知') + ' · 草稿 ' + (last.drafts ?? '未知') + ' · ' + time(last.durationMs));
            panel.append(info);
        }
        tasks.tell('已连接本机任务服务。');
    }
    subscribe('tasks', values => { taskValues = values; renderTasks(); });
    const timer = setInterval(() => {
        if (active !== tasks || document.hidden) return;
        const byId = new Map(taskValues.map(task => [task.id, task]));
        for (const el of taskList.querySelectorAll('[data-task-elapsed]')) {
            const task = byId.get(el.dataset.taskElapsed);
            if (task && !task.finished) el.textContent = time(Date.now() - task.created);
        }
    }, 1000);
    window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
    document.addEventListener('cw:bridge-offline', () => { if (active === tasks) tasks.tell('任务连接已断开，正在重新连接。', true); });
    document.addEventListener('cw:bridge-connected', () => { if (active === tasks) void tasks.load().catch(error => tasks.tell(error.message, true)); });
    document.addEventListener('cw:panel-open', event => { if (active && event.detail !== active.root.id) close(); });
    onLayerEscape(20, () => {
        if (!active) return false;
        returnToChat();
        return true;
    });
    return { openPage, drawing, close };
}
