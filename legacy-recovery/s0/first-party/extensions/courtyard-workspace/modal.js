// Native top layer handles background inertness and nested dialog focus.
export const cwConfirm = options => openSheet(options, false);
export const cwPrompt = options => openSheet(options, true);

function openSheet({
  title, message = '', defaultValue = '', placeholder = '', maxLength = 400,
  confirmText, cancelText = '取消', danger = false,
} = {}, prompt) {
  const prevFocus = document.activeElement;
  const overlay = document.createElement('dialog');
  overlay.className = 'cw-cmd-overlay cw-confirm-overlay';
  const name = title ?? (prompt ? '请输入' : '请确认');
  overlay.setAttribute('aria-label', name);
  overlay.innerHTML = `<form class="cw-cmd-sheet cw-confirm-sheet">
    <div class="cw-cmd-head"><strong></strong></div>
    <div class="cw-prompt-form"><p class="cw-confirm-body"></p></div>
    <div class="cw-confirm-actions">
      <button type="button" class="cw-button"></button>
      <button type="submit" class="cw-button"></button>
    </div>
  </form>`;
  const form = overlay.querySelector('form');
  form.querySelector('strong').textContent = name;
  const body = form.querySelector('p');
  body.textContent = message;
  body.hidden = !message;
  const [cancel, ok] = form.querySelectorAll('button');
  cancel.textContent = cancelText;
  ok.textContent = confirmText ?? (prompt ? '保存' : '确认');
  ok.classList.add(danger ? 'cw-danger' : 'cw-primary');
  const input = prompt ? document.createElement('input') : null;
  if (input) {
    input.className = 'cw-prompt-input';
    input.setAttribute('aria-label', name);
    input.value = defaultValue ?? '';
    input.placeholder = placeholder;
    if (maxLength > 0) input.maxLength = maxLength;
    body.after(input);
  }
  const first = input || cancel;
  (input || (danger ? cancel : ok)).autofocus = true;
  return new Promise(resolve => {
    const finish = (value = prompt ? null : false) => {
      if (!overlay.open) return;
      overlay.close();
      overlay.remove();
      if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
      resolve(value);
    };
    cancel.onclick = () => finish();
    overlay.oncancel = ev => { ev.preventDefault(); finish(); };
    overlay.onclick = ev => { if (ev.target === overlay) finish(); };
    form.onsubmit = ev => { ev.preventDefault(); finish(input ? input.value : true); };
    overlay.onkeydown = ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape' && !ev.isComposing) {
        ev.preventDefault();
        finish();
      } else if (ev.key === 'Tab' && ev.target === (ev.shiftKey ? first : ok)) {
        ev.preventDefault();
        (ev.shiftKey ? ok : first).focus();
      }
    };
    document.body.append(overlay);
    overlay.showModal();
    input?.select();
  });
}
