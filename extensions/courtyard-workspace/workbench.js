import { getContext } from '/scripts/extensions.js';
import { bridge, subscribe } from './bridge-client.js';
import { createMemoryEditor, memoryScope } from './memory.js';
import { setupPresets } from './presets.js';
import { setupLibrary } from './library.js';
import { createIcon } from './icons.js';
import { openConversation } from './conversation-navigation.js';
import { enterMotion } from './motion.js';
import { syncRows } from './list-rows.js';
import { onLayerEscape, pageHeading } from './layers.js';
import { setupDrawingWorkbench } from './drawing-workbench.js';
import { setupSpaceCleanup } from './space-cleanup.js';

export function setupWorkbench({ button, closePanel, generate, inspector, saveMediaResult }) {
    const q = selector => document.querySelector(selector), nav = q('#top-settings-holder'), ctx = getContext();
    let active;
    const group = document.createElement('div'); group.className = 'cw-nav-group'; group.setAttribute('aria-label', '创作与管理');
    group.innerHTML = '<span class="cw-nav-group-label">创作与管理</span>';
    nav.querySelector('.cw-nav-group').after(group);
    function close() {
        if (!active) return;
        active.root.hidden = active.root.inert = true; active.nav.setAttribute('aria-current', 'false'); active = null;
        document.body.classList.remove('cw-workbench-open');
    }
    function returnToChat() {
        const opener = active?.opener, fallback = active?.nav;
        close();
        document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
        q('#sheld').inert = false;
        const target = opener?.isConnected && opener.getClientRects().length && !opener.closest('[inert]') ? opener : fallback;
        target?.focus({ preventScroll: true });
    }
    function mount(id, label, icon) {
        const root = document.createElement('section'); root.id = id; root.className = 'cw-workbench-page'; root.hidden = root.inert = true;
        root.setAttribute('aria-label', label);
        root.innerHTML = '<p class="cw-workbench-status" role="status"></p><div class="cw-workbench-body"></div>';
        const { root: heading, back } = pageHeading({ button, label, close: returnToChat });
        heading.classList.add('cw-workbench-heading');
        root.prepend(heading);
        const page = { root, body: root.querySelector('.cw-workbench-body'), tell(text, error = false) { const status = root.querySelector('[role=status]'); status.textContent = text; status.dataset.error = String(error); }, close, load: async () => {} };
        page.nav = button(label, icon, async () => {
            if (active === page) return;
            page.opener = document.activeElement?.closest('.cw-conversation-actions button, .cw-home-tools button') || page.nav;
            if (document.body.classList.contains('courtyard-focus')) q('#cw-focus').click();
            closePanel(undefined, false); close(); document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: id }));
            active = page; root.hidden = root.inert = false; page.nav.setAttribute('aria-current', 'page'); document.body.classList.add('cw-workbench-open'); q('#cw-main-stage').inert = false;
            back.focus({ preventScroll: true });
            try { await page.load(); } catch (error) { page.tell(error.message, true); }
        }, 'cw-nav-entry');
        page.nav.setAttribute('aria-controls', id); page.nav.id = id + '-nav';
        page.nav.setAttribute('aria-label', label); page.nav.title = label;
        group.append(page.nav); q('#cw-main-stage').append(root); return page;
    }
    const drawing = setupDrawingWorkbench({ page: mount('cw-drawing', '绘图', 'image'), button, saveMediaResult });
    const library = mount('cw-library', '素材库', 'images'); library.load = setupLibrary({ page: library, button, generate, openDrawing: drawing.openRecipe });
    const presets = mount('cw-presets', '会话预设', 'sliders'); presets.load = setupPresets({ page: presets, button });
    const tasks = mount('cw-tasks', '任务与运行', 'clock-rotate-left');
    const cleanup = mount('cw-space-cleanup', '空间清理', 'trash');
    cleanup.load = setupSpaceCleanup({ page: cleanup, button });
    tasks.body.innerHTML = '<div class="cw-task-tools"></div><div class="cw-desktop-status cw-task-tools"></div><div class="cw-task-list"></div><details class="cw-performance"><summary>运行与耗时记录</summary><div class="cw-performance-data"></div></details>';
    let taskValues = [], showFinished = false;
    tasks.body.querySelector('.cw-task-tools').append(button('显示／隐藏已完成', 'clock-rotate-left', () => { showFinished = !showFinished; renderTasks(); }), button('刷新运行信息', 'rotate', async () => { try { await tasks.load(); } catch (error) { tasks.tell(error.message, true); } }));
    const stateNames = { queued: '排队中', running: '进行中', cancelling: '正在停止', done: '已完成', failed: '未完成', cancelled: '已取消' };
    const kindNames = { image: '配图', audio: '语音', text: '文字', search: '搜索', send: 'QQ 发送', compact: '压缩', gpu: '本机生成' };
    const time = ms => (Math.max(0, ms) / 1000).toFixed(1) + ' 秒';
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
        const details = document.createElement('details'), summary = document.createElement('summary'), timing = document.createElement('p');
        summary.textContent = '阶段耗时'; details.append(summary, timing);
        let task = initial, last;
        const stop = button('停止此任务', 'square', async () => {
            try { await bridge('/api/tasks/cancel', { id: task.id }); }
            catch (failure) { tasks.tell(failure.message, true); }
        });
        const back = button('返回所属会话', 'arrow-right', async () => {
            try {
                if (task.origin) await openConversation(task);
                else { close(); q('#cw-qq-nav').click(); }
            } catch (failure) { tasks.tell(failure.message, true); }
        });
        element.append(title, status, error, details, stop, back);
        function update(value) {
            const signature = JSON.stringify(value);
            if (signature === last) return;
            last = signature; task = value;
            element.dataset.state = task.status;
            title.textContent = (kindNames[task.kind] || '任务') + ' · ' + task.label;
            phase.nodeValue = (task.channel === 'qq' ? 'QQ 会话' : '网页聊天') + ' · ' + stateNames[task.status] + ' · ' + phaseLabel(task.phase) + (task.position ? ' · 排队第 ' + task.position + ' 位' : '') + ' · ';
            elapsed.textContent = time(task.duration ?? Date.now() - task.created);
            error.hidden = !task.error; error.textContent = task.error || '';
            details.hidden = !task.phases.length && task.firstTokenMs === undefined;
            timing.textContent = [
                task.firstTokenMs !== undefined ? '首段文字 ' + time(task.firstTokenMs) : '',
                ...task.phases.map(p => phaseLabel(p.name) + ' ' + time(p.ms)),
            ].filter(Boolean).join(' · ');
            stop.hidden = !task.cancellable || !['running', 'queued'].includes(task.status);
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
    tasks.load = () => taskRequest ??= loadTasks().finally(() => { taskRequest = null; });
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
        const panel = tasks.body.querySelector('.cw-desktop-status');
        const last = desktop.last;
        panel.replaceChildren(desktop.managed ? desktop.main ? '主窗口 · 关闭后退出酒馆' : '浏览窗口' : '独立服务模式');
        if (desktop.managed && !desktop.main) panel.append(button('回到主窗口', 'arrow-right', () => bridge('/api/desktop', { action: 'focus' }).catch(error => tasks.tell(error.message, true))));
        panel.append(' · QQ ' + desktop.qq);
        if (desktop.qq !== '在线') panel.append(button('检查 QQ', 'arrow-right', () => document.querySelector('#cw-qq-nav')?.click()));
        panel.append(' · 绘图 ' + (desktop.drawingOnline ? '就绪' : '启动中或离线') + ' · 语音 ' + (desktop.voiceOnline ? '就绪' : '启动中或离线'));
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

    // Keep the original drawers and their handlers, grouped under one configuration entry.
    const config = nav.querySelector('.cw-nav-group[aria-label="对话配置"]');
    function navigationGroup(label, icon) {
        const details = document.createElement('details');
        details.className = 'cw-nav-config';
        const summary = document.createElement('summary');
        summary.className = 'cw-nav-entry';
        summary.title = label;
        summary.append(createIcon(icon), Object.assign(document.createElement('span'), { textContent: label }));
        details.append(summary);
        details.addEventListener('toggle', () => {
            if (!details.open && details.querySelector('.openDrawer')) closePanel(undefined, false);
            if (details.open) {
                for (const sibling of nav.querySelectorAll('.cw-nav-config[open]')) {
                    if (sibling !== details) sibling.open = false;
                }
            }
        });
        return details;
    }
    const details = navigationGroup('对话配置', 'sliders');
    details.append(...config.querySelectorAll(':scope > .drawer'));
    config.replaceChildren(details);
    const openNative = id => { details.open = true; q('#' + id + ' .drawer-icon').click(); };
    for (const [label, id, icon] of [['世界书', 'WI-SP-button', 'book-open'], ['我的设定', 'persona-management-button', 'user-round']]) {
        const action = button(label, icon, () => openNative(id)); q('#right-nav-panel .cw-page-actions')?.append(action);
    }
    const startChat = button('与此角色聊天', 'arrow-right', () => q('#cw-chat-home').click(), 'cw-primary');
    q('#right-nav-panel .cw-page-actions')?.append(startChat);
    const updateCharacter = () => { startChat.disabled = getContext().characterId === undefined && !getContext().groupId; };
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, updateCharacter); updateCharacter();
    const extension = q('#extensions-settings-button');
    const preferences = navigationGroup('更多工具', 'puzzle');
    extension.replaceWith(preferences);
    preferences.append(extension);
    for (const icon of nav.querySelectorAll('.cw-nav-config .drawer-icon')) icon.classList.add('cw-nav-subentry');
    const beforeNative = event => { const drawer = event.target.closest('.drawer'); if (drawer?.closest('details')) drawer.closest('details').open = true; };
    nav.addEventListener('click', beforeNative, true);
    onLayerEscape(15, () => {
        const group = document.activeElement?.closest('.cw-nav-config[open]');
        if (!group) return false;
        group.open = false;
        group.querySelector('summary').focus({ preventScroll: true });
        return true;
    });

    const memory = document.createElement('aside'); memory.id = 'cw-memory-panel'; memory.hidden = true; memory.setAttribute('aria-label', '会话记忆');
    memory.innerHTML = '<div class="cw-memory-content"><div class="cw-memory-compaction"></div></div>';
    inspector.register('memory', {
        panel: memory, label: '记忆', title: '会话记忆',
        icon: 'notebook', onOpen: () => loadMemory(),
    });
    const editor = createMemoryEditor({ button, scope: memoryScope, sources: () => getContext().chat.map((m, index) => ({ index, text: m.mes || '' })).filter(m => m.text), locate: (index, quote) => {
        if (quote && !getContext().chat[index]?.mes?.startsWith(quote)) throw Error('原消息已编辑或移除。');
        const message = q('#chat .mes[mesid="' + index + '"]'); if (!message) throw Error('这条原消息当前没有渲染，请从聊天记录中查找。'); message.scrollIntoView({ block: 'center' });
    } });
    memory.querySelector('.cw-memory-content').append(editor.root);
    const compaction = q('#cw-context-manager'); if (compaction) memory.querySelector('.cw-memory-compaction').append(compaction);
    const loadMemory = () => {
        void editor.load().catch(error => {
            if (/Failed to fetch|NetworkError|Load failed|AbortError/i.test(String(error?.message || ''))) {
                document.addEventListener('cw:bridge-connected', () => {
                    if (!memory.hidden && !memory.closest('[inert]')) void editor.load().catch(() => {});
                }, { once: true });
                return;
            }
            window.toastr.error(error.message);
        });
    };
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => { if (!memory.hidden && !memory.closest('[inert]')) loadMemory(); });
    onLayerEscape(20, () => {
        if (!active) return false;
        returnToChat();
        return true;
    });
    function mountHomeTools(root) {
        const homepage = root.querySelector('.cw-home-guide');
        if (!homepage || homepage.querySelector('.cw-home-tools')) return;
        const tools = document.createElement('div');
        tools.className = 'cw-home-tools';
        for (const [label, icon, id] of [
            ['绘图工作台', 'image', 'cw-drawing-nav'], ['查看素材库', 'images', 'cw-library-nav'],
            ['会话预设', 'sliders', 'cw-presets-nav'], ['任务与运行', 'clock-rotate-left', 'cw-tasks-nav'],
        ]) tools.append(button(label, icon, () => q('#' + id).click()));
        homepage.append(tools);
    }
    mountHomeTools(document);
    document.addEventListener('cw:recent-chats-rendered', event => mountHomeTools(event.detail));
    document.addEventListener('cw:preset-applied', () => { document.dispatchEvent(new Event('visibilitychange')); document.dispatchEvent(new CustomEvent('cw:context-status')); });
    return drawing;
}
