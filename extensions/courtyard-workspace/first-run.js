// Frost-owned desktop first-run presenter (v1). No ST imports, data files or APP_READY dependency.
const active = new WeakMap();

export function firstRunName(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    return name && [...name].length <= 64 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) ? name : null;
}

// Component-scoped, shipped atomically with the early view (the workbench does not exist yet).
const markup = `
<style>
dialog#cw-first-run { box-sizing:border-box; color-scheme:light; inset:0; margin:auto; padding:0; min-width:0; width:min(442px,calc(100vw - 28px)); max-width:none; height:fit-content; max-height:calc(100dvh - 24px); overflow:auto; overscroll-behavior:contain; border:1px solid #e8e3ed; border-radius:22px; color:#292b39; background:#faf9fc; box-shadow:0 18px 80px #2926423b; font:15px/1.5 "Microsoft YaHei UI",system-ui,sans-serif; text-shadow:none; text-align:start; }
dialog#cw-first-run::backdrop { background:#e3e4eda8; }
#cw-first-run * { box-sizing:border-box; }
#cw-first-run form { display:grid; gap:14px; margin:0; padding:clamp(18px,4.5vh,32px); }
#cw-first-run .cw-first-brand { display:flex; align-items:center; gap:8px; margin:0; color:#595778; font-weight:700; letter-spacing:.12em; font-size:13px; }
#cw-first-run h1 { font-size:clamp(22px,4vh,28px); color:#2f3044; line-height:1.25; margin:0 0 5px; }
#cw-first-run p { margin:0; }
#cw-first-run .cw-first-note,#cw-first-run-status { color:#555767; font-size:13px; }
#cw-first-run label { display:grid; gap:5px; color:#343546; font-weight:600; }
#cw-first-run input,#cw-first-run select { appearance:auto; box-sizing:border-box; width:100%; min-height:40px; margin:0; padding:7px 10px; color:#292b39; background:#fff; border:1px solid #b7b4c5; border-radius:8px; font:inherit; letter-spacing:normal; text-shadow:none; }
#cw-first-run input[readonly] { background:#efedf4; }
#cw-first-run button { width:auto; min-height:44px; padding:7px 15px; font:inherit; font-weight:600; color:#fff; background:#545474; border:1px solid transparent; border-radius:9px; text-shadow:none; cursor:pointer; }
#cw-first-run button[disabled] { opacity:.7; cursor:wait; }
#cw-first-run :focus-visible { outline:2px solid #5346a1; outline-offset:2px; }
#cw-first-run .cw-first-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; }
#cw-first-run button[data-reload] { color:#49465f; background:transparent; border:1px solid #b7b4c5; }
#cw-first-run [hidden] { display:none; }
#cw-first-run-status:not(:empty) { padding:4px 0; }
#cw-first-run-status[data-error] { color:#8c2e37; }
@media(max-height:480px) { #cw-first-run form { gap:8px; padding:14px 18px; } }
@media(forced-colors:active) { #cw-first-run button { border-color:ButtonText; } }
</style>
<form novalidate>
    <p class="cw-first-brand"><span aria-hidden="true">❄</span> 霜庭酒馆</p>
    <header><h1 id="cw-first-run-title">设定聊天称呼</h1><p class="cw-first-note" id="cw-first-run-hint">角色在聊天里会这样称呼你，以后也可以在「我的设定」里修改。</p></header>
    <label>你的称呼<input id="cw-first-run-name" name="name" type="text" autocomplete="off" required aria-describedby="cw-first-run-hint cw-first-run-status"></label>
    <label>界面语言<select id="cw-first-run-language" name="language"></select></label>
    <p id="cw-first-run-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="cw-first-actions"><button type="button" data-reload hidden>重新载入</button><button type="submit">保存并进入酒馆</button></div>
</form>`;

/** save(name) confirms a durable profile; setLanguage shares the host's existing preference.
 * With an ambiguous prior commit, reload re-reads the authoritative profile instead of releasing stale app state. */
export function openFirstRun({ initialName = '', locked = false, languages = [], language = '',
    save, setLanguage, reload, doc = document, externalStyles = false, languageLabel = null }) {
    if (active.has(doc)) return active.get(doc);
    if (!doc.body || typeof save !== 'function') throw new Error('First-run view unavailable');
    const dialog = doc.createElement('dialog');
    dialog.id = 'cw-first-run';
    dialog.lang = 'zh-CN';
    dialog.setAttribute('aria-labelledby', 'cw-first-run-title');
    dialog.setAttribute('aria-describedby', 'cw-first-run-hint');
    // This is constant markup. Account names, language labels and errors are assigned as text/properties only.
    dialog.innerHTML = externalStyles ? markup.replace(/<style>[\s\S]*?<\/style>/, '') : markup;
    const form = dialog.querySelector('form');
    const input = form.elements.namedItem('name');
    const select = form.elements.namedItem('language');
    const submit = form.querySelector('[type=submit]');
    const refresh = form.querySelector('[data-reload]');
    const status = form.querySelector('[role=status]');
    if (languageLabel) select.parentElement.firstChild.textContent = languageLabel;
    input.value = initialName;
    if (locked) {
        input.readOnly = true;
        dialog.querySelector('h1').textContent = '沿用现有身份';
        dialog.querySelector('#cw-first-run-hint').textContent = '这个头像已绑定称呼。继续不会改名，也不会重置角色描述或其他设定。';
        submit.textContent = '保留并进入酒馆';
    }
    for (const item of languages) {
        const option = doc.createElement('option');
        option.value = item.id; option.textContent = item.label;
        select.append(option);
    }
    select.value = language;
    select.parentElement.hidden = select.options.length < 2;
    let resolveView;
    const done = new Promise(resolve => { resolveView = resolve; });
    let busy = false, composing = false, imeTurn = false, saved = false, needReload = false;
    const say = (message, error = false) => {
        status.textContent = message;
        status.toggleAttribute('data-error', error);
    };
    const finish = () => {
        active.delete(doc);
        dialog.close(); dialog.remove(); resolveView();
    };
    const navigate = () => {
        // If navigation is blocked, leave a visible retry. The old settings page stays gated.
        try { reload(); } catch { say('无法自动重新载入，请点「重新载入」再试。', true); }
    };
    const suppressImeSubmit = () => {
        imeTurn = true; queueMicrotask(() => { imeTurn = false; });
    };
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; suppressImeSubmit(); });
    input.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229 || composing) {
            // Don't cancel the native candidate selection; reject its implicit form submit instead.
            suppressImeSubmit(); event.stopPropagation();
        }
    });
    dialog.addEventListener('cancel', event => event.preventDefault());
    refresh.addEventListener('click', navigate);
    input.addEventListener('input', () => { if (input.hasAttribute('aria-invalid')) { input.removeAttribute('aria-invalid'); say(''); } });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || composing || imeTurn) return;
        if (saved) { if (needReload) navigate(); else finish(); return; }
        const name = locked ? initialName : firstRunName(input.value);
        if (!name) {
            input.setAttribute('aria-invalid', 'true'); say('请填写 1 至 64 个字符的单行称呼。', true); input.focus(); return;
        }
        const nextLanguage = select.value;
        busy = true; submit.disabled = true; input.readOnly = true; select.disabled = true; refresh.hidden = true;
        say('正在保存称呼…');
        try {
            const result = await save(name, nextLanguage);
            saved = true; needReload = Boolean(result?.reloadRequired);
        } catch (error) {
            busy = false; submit.disabled = false; input.readOnly = locked; select.disabled = false; refresh.hidden = false;
            say((error?.message || '未收到保存确认，可以重试。') + ' 重新载入会放弃未保存的输入。', true);
            submit.textContent = '重试保存'; (locked ? submit : input).focus(); return;
        }
        busy = false; submit.disabled = false;
        if (nextLanguage !== language && select.options.length) {
            try { setLanguage(nextLanguage); needReload = true; }
            catch {
                say('称呼已保存，但界面语言未能保存。可以按原语言进入酒馆。', true);
                submit.textContent = '按原语言进入'; submit.focus(); return;
            }
        }
        if (!needReload) { finish(); return; }
        say('资料已就绪，正在重新载入酒馆。'); submit.textContent = '重新进入酒馆'; navigate();
    });
    doc.body.append(dialog);
    try {
        dialog.showModal();
        (locked ? submit : input).focus();
        if (!locked) input.select();
    } catch (error) { dialog.remove(); throw error; }
    active.set(doc, done);
    return done;
}
