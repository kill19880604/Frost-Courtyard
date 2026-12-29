// Frost owns the command and its UI. The storage port receives an immutable
// origin, never a selector or an instruction to operate on "whatever is open".
export const sameChat = (a, b) => Boolean(a?.ownerId && a?.chatId && b
    && a.kind === b.kind && a.ownerId === b.ownerId && a.chatId === b.chatId);

export function createNewChatCommand({ port, openSheet = openNewChatSheet, notify, getHistoryAction }) {
    let active = false;
    return async function newChat(opener) {
        if (active) return;
        active = true;
        let sheet, unsubscribe;
        // Report problems where the person was working, not inside a closed
        // drawing inspector. A partial outcome never offers a blind retry.
        async function problem(message) {
            if (!sheet?.showProblem && notify) return notify(message, true);
            sheet ??= openSheet(null, opener);
            const inspect = getHistoryAction?.();
            if (await sheet.showProblem(message, Boolean(inspect)) === 'history' && inspect) {
                sheet.close(); sheet = null;
                inspect();
            }
        }
        try {
            const origin = port.snapshot();
            if (origin?.blocked || !sameChat(origin, origin)) {
                await problem(origin?.blocked || '请先打开角色或群组的聊天。');
                return;
            }
            sheet = openSheet(origin, opener);
            let invalidated = false;
            unsubscribe = port.subscribe(() => { invalidated = true; sheet.dismiss(); });
            const decision = await sheet.decision;
            unsubscribe(); unsubscribe = null;
            const live = port.snapshot();
            if (invalidated || !sameChat(origin, live) || live.blocked) {
                await problem(live?.blocked || '聊天已切换，本次新建已取消。');
                return;
            }
            if (decision !== 'keep' && decision !== 'delete') return;
            await port.create(origin, { deletePrevious: decision === 'delete' });
        } catch (error) {
            await problem(error?.message || '未能完成新建，请在聊天记录中核对。');
        } finally {
            unsubscribe?.();
            sheet?.close();
            active = false;
        }
    };
}

function openNewChatSheet(origin, opener = document.activeElement) {
    const dialog = document.createElement('dialog');
    dialog.id = 'cw-new-chat-dialog';
    dialog.className = 'cw-cmd-overlay cw-confirm-overlay';
    dialog.setAttribute('aria-labelledby', 'cw-new-chat-title');
    dialog.setAttribute('aria-describedby', 'cw-new-chat-description');
    dialog.innerHTML = `<form class="cw-cmd-sheet cw-confirm-sheet">
        <div class="cw-cmd-head"><strong id="cw-new-chat-title">新建聊天</strong></div>
        <div class="cw-prompt-form">
          <p class="cw-confirm-body" id="cw-new-chat-description"></p>
          <label class="cw-check cw-confirm-body"><input id="cw-new-chat-delete" type="checkbox"><span class="cw-check-mark" aria-hidden="true"></span><span>同时删除这段旧聊天</span></label>
          <span role="status" hidden class="cw-confirm-body">正在新建聊天…</span>
        </div>
        <div class="cw-confirm-actions">
          <button class="cw-button" type="button" autofocus>取消</button>
          <button class="cw-button cw-primary" type="submit">新建聊天</button>
        </div>
    </form>`;
    // Do not interpolate character names or chat filenames into markup.
    const description = dialog.querySelector('#cw-new-chat-description');
    if (origin) description.textContent = '为「' + origin.label + '」打开新聊天。「' + origin.chatId + '」默认保留在聊天记录里。';
    const check = dialog.querySelector('input'), form = dialog.querySelector('form');
    const [cancel, confirm] = dialog.querySelectorAll('button');
    const status = dialog.querySelector('[role=status]');
    const { promise: decision, resolve } = Promise.withResolvers();
    let submitted = false, acknowledge;
    const dismiss = () => {
        if (acknowledge) acknowledge('return');
        else if (!submitted) resolve(null);
    };
    check.onchange = () => {
        confirm.textContent = check.checked ? '新建并删除旧聊天' : '新建聊天';
        confirm.classList.toggle('cw-primary', !check.checked);
        confirm.classList.toggle('cw-danger', check.checked);
    };
    form.onsubmit = event => {
        event.preventDefault();
        if (submitted) return;
        submitted = true;
        // Keep the native top layer / background inert until the mutation ends.
        cancel.disabled = check.disabled = confirm.disabled = true;
        status.hidden = false;
        form.setAttribute('aria-busy', 'true');
        resolve(check.checked ? 'delete' : 'keep');
    };
    cancel.onclick = dismiss;
    dialog.oncancel = e => { e.preventDefault(); dismiss(); };
    dialog.onclick = e => { if (e.target === dialog) dismiss(); };
    dialog.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); dismiss(); }
        if (e.key === 'Tab') {
            const controls = [check,cancel,confirm].filter(el => el.isConnected && !el.disabled);
            const first = controls[0], last = controls.at(-1);
            if (!first || (e.shiftKey ? e.target === first : e.target === last)) {
                e.preventDefault();
                (e.shiftKey ? last : first)?.focus();
            }
        }
    };
    document.body.append(dialog);
    try { dialog.showModal(); } catch (err) { dialog.remove(); throw err; }
    cancel.focus({ preventScroll: true });
    return { decision, dismiss, showProblem(message, canInspect) {
        const ack = Promise.withResolvers();
        acknowledge = ack.resolve;
        submitted = true;
        dialog.querySelector('strong').textContent = '新建聊天 · 请核对';
        description.setAttribute('role', 'alert');
        description.textContent = message;
        check.closest('label')?.remove();
        status.hidden = true;
        form.removeAttribute('aria-busy');
        cancel.disabled = false; cancel.textContent = '返回聊天';
        if (canInspect) {
            confirm.type = 'button'; confirm.disabled = false;
            confirm.classList.remove('cw-danger'); confirm.classList.add('cw-primary');
            confirm.textContent = '查看聊天记录';
            confirm.onclick = () => acknowledge('history');
        } else confirm.remove();
        cancel.focus({ preventScroll: true });
        return ack.promise;
    }, close() {
        dialog.close();
        dialog.remove();
        if (opener?.isConnected && !opener.disabled) opener.focus({ preventScroll: true });
    } };
}
