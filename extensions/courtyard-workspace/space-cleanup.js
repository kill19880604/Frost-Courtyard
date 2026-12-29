import { getContext } from '/scripts/extensions.js';
import { bridge } from './bridge-client.js';

const humanSize = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MiB'
    : bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : bytes + ' B';

export function setupSpaceCleanup({ page, button }) {
    page.body.innerHTML = '<fieldset class="cw-cleanup-filters"><div class="cw-task-tools"><label>类型<select aria-label="清理类型"><option value="">全部类型</option></select></label></div><p class="cw-cleanup-summary" aria-live="polite"></p><div class="cw-cleanup-list"></div></fieldset>';
    const q = selector => page.body.querySelector(selector), fieldset = q('fieldset'), types = q('select'), list = q('.cw-cleanup-list');
    const chosen = new Set();
    let files = [], total = 0, bytes = 0;
    const visible = () => files.filter(row => !types.value || row.category === types.value);
    const scanButton = button('重新扫描', 'rotate', scan);
    const selectAll = button('选择当前列表', '', () => { for (const row of visible()) if (!row.keepReason) chosen.add(row.id); render(); });
    const clear = button('取消选择', '', () => { chosen.clear(); render(); });
    const clean = button('删除所选', 'trash', remove, 'cw-primary');
    q('.cw-task-tools').append(scanButton, selectAll, clear, clean);
    types.addEventListener('change', render);

    function counts() {
        const selectedBytes = files.filter(row => chosen.has(row.id)).reduce((sum, row) => sum + row.bytes, 0);
        q('.cw-cleanup-summary').textContent = total
            ? `扫描到 ${total} 个 · ${humanSize(bytes)}${files.length < total ? ' · 当前列出 ' + files.length + ' 个' : ''} · 已选 ${chosen.size} 个`
            : '当前没有符合条件的文件。';
        clean.disabled = !chosen.size;
        clear.disabled = !chosen.size;
        selectAll.disabled = !visible().some(row => !row.keepReason && !chosen.has(row.id));
        return selectedBytes;
    }
    function render() {
        list.replaceChildren(...visible().map(row => {
            const label = document.createElement('label'), input = document.createElement('input'), mark = document.createElement('span');
            const details = document.createElement('span'), name = document.createElement('strong'), location = document.createElement('small');
            const size = document.createElement('span');
            input.type = 'checkbox';
            input.disabled=Boolean(row.keepReason);
            input.checked = !input.disabled && chosen.has(row.id);
            input.addEventListener('change', () => { if (input.checked) chosen.add(row.id); else chosen.delete(row.id); counts(); });
            mark.className = 'cw-check-mark'; mark.setAttribute('aria-hidden', 'true');
            name.textContent = row.name;
            location.textContent = row.label + ' · ' + row.path + (row.keepReason?' · '+row.keepReason:'');
            size.textContent = humanSize(row.bytes);
            size.title = new Date(row.modified).toLocaleString('zh-CN');
            details.append(name, location);
            label.className = 'cw-check cw-cleanup-row';
            label.append(input, mark, details, size);
            return label;
        }));
        counts();
    }
    async function scan(showStatus = true) {
        fieldset.disabled = true;
        if (showStatus) page.tell('正在检查临时文件和历史日志…');
        try {
            ({ files, total, bytes } = await bridge('/api/cleanup', undefined, AbortSignal.timeout(20000)));
            const old = types.value;
            const categories = new Map(files.map(row => [row.category, row.category === 'staging' ? '中断的文件写入' : row.label]));
            types.replaceChildren(new Option('全部类型', ''), ...[...categories].map(([id, label]) => new Option(label, id)));
            if (categories.has(old)) types.value = old;
            const ids = new Set(files.filter(row=>!row.keepReason).map(row => row.id));
            for (const id of chosen) if (!ids.has(id)) chosen.delete(id);
            render();
            if (showStatus) page.tell('');
        } catch (error) { page.tell(error.message, true); }
        finally { fieldset.disabled = false; }
    }
    async function remove() {
        if (!chosen.size) return;
        const { Popup } = getContext();
        const ids = [...chosen];
        const ok = await Popup.show.confirm('删除所选文件', `删除 ${ids.length} 个文件，共 ${humanSize(counts())}。`, { okButton: '删除', cancelButton: '取消' });
        if (!ok) return;
        fieldset.disabled = true;
        try {
            const result = await bridge('/api/cleanup', { ids }, AbortSignal.timeout(25000));
            chosen.clear();
            await scan(false);
            page.tell('已删除 ' + result.removed + ' 个文件，释放 ' + humanSize(result.bytes) +
                (result.skipped.length ? '。有 ' + result.skipped.length + ' 个文件状态有变化，已跳过。' : '。'));
        } catch (error) { page.tell(error.message, true); }
        finally { fieldset.disabled = false; }
    }
    counts();
    return scan;
}
