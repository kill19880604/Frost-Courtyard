/**
 * F8: Pluggable speech-input recognizer adapter (Step 1: hold-to-speak -> edit before send;
 * Step 2: optional continuous conversation with barge-in, echo suppression, blur stop & error handling).
 * Never runs persistent background recording.
 */
export function createSpeechRecognizer({ customEndpoint = '' } = {}) {
  const BrowserSR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
  if (customEndpoint) {
    let mediaRecorder = null;
    let stream = null;
    let chunks = [];
    let fetchAbort = null;
    let discarded = false, starting = false;
    return {
      id: 'local-http-stt',
      available: Boolean(navigator.mediaDevices?.getUserMedia),
      async start({ onInterim = () => {}, onFinal = () => {}, onError = () => {}, onEnd = () => {} } = {}) {
        discarded = false;
        fetchAbort = null;
        starting = true;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        } catch (err) {
          const msg = err?.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在系统或应用设置中允许访问。' : `无法打开麦克风：${err?.message || err}`;
          if (!discarded) onError(new Error(msg));
          onEnd();
          return;
        } finally { starting = false; }
        if (discarded) {
          stream?.getTracks().forEach(t => t.stop());
          stream = null;
          onEnd();
          return;
        }
        chunks = [];
        const track = stream.getAudioTracks()[0];
        track?.addEventListener('ended', () => {
          onError(new Error('麦克风设备已断开。'));
          this.stop({ discard: true });
        }, { once: true });
        try { mediaRecorder = new MediaRecorder(stream); }
        catch(err) { stream?.getTracks().forEach(t=>t.stop()); stream = null; onError(err); onEnd(); return; }
        mediaRecorder.ondataavailable = ev => { if (ev.data?.size) chunks.push(ev.data); };
        mediaRecorder.onstop = async () => {
          stream?.getTracks().forEach(t => t.stop());
          stream = null;
          if (discarded) {
            onEnd();
            return;
          }
          const controller = fetchAbort = new AbortController();
          try {
            const blob = new Blob(chunks, { type: mediaRecorder?.mimeType || 'audio/webm' });
            onInterim('正在转写本机语音…');
            const res = await fetch(customEndpoint, {
              method: 'POST',
              body: blob,
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
            });
            if (discarded || controller.signal.aborted) return;
            if (!res.ok) throw new Error(`语音识别服务返回 HTTP ${res.status}`);
            const data = await res.json();
            if (discarded || controller.signal.aborted) return;
            const text = String(data?.text || '').trim();
            if (text) onFinal(text);
          } catch (err) {
            if (!discarded && !controller.signal.aborted) onError(err);
          } finally {
            if (fetchAbort === controller) fetchAbort = null;
            onEnd();
          }
        };
        try { mediaRecorder.start(); }
        catch(err) {stream?.getTracks().forEach(t=>t.stop()); stream = null; onError(err); onEnd();}
      },
      stop({ discard = false } = {}) {
        // A release before the OS permission dialog resolves must never start
        // capturing later after the user has stopped holding the button.
        if (discard || starting) {
          discarded = true;
          fetchAbort?.abort();
          fetchAbort = null;
        }
        try { if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop(); } catch {}
        stream?.getTracks().forEach(t => t.stop());
        stream = null;
      },
    };
  }

  if (BrowserSR) {
    let recognition = null, discarded = false;
    return {
      id: 'web-speech-api',
      available: true,
      start({ lang = 'zh-CN', onInterim = () => {}, onFinal = () => {}, onError = () => {}, onEnd = () => {} } = {}) {
        discarded = false;
        recognition = new BrowserSR();
        recognition.lang = lang;
        recognition.interimResults = true;
        recognition.continuous = false;
        let finalText = '';
        recognition.onresult = event => {
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const transcript = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) finalText += transcript;
            else interim += transcript;
          }
          if (interim) onInterim(interim);
        };
        recognition.onerror = event => {
          if(discarded)return;
          const map = {
            'not-allowed': '麦克风权限被拒绝，请检查隐私权限设置。',
            'service-not-allowed': '系统限制了浏览器内置语音识别，可在语音设置中改用本机 STT 接口。',
            network: '浏览器内置语音识别网络不可用，可在语音设置中填写本机 STT 接口。',
            'audio-capture': '未检测到可用麦克风或设备已拔出。',
            'no-speech': '未检测到人声输入。',
            aborted: '已停止语音输入。',
          };
          onError(new Error(map[event.error] || `语音识别未完成（${event.error}）。`));
        };
        recognition.onend = () => {
          const out = finalText.trim();
          recognition = null;
          if (out && !discarded) onFinal(out);
          onEnd();
        };
        try {
          recognition.start();
        } catch (err) {
          recognition = null;
          onError(err);
          onEnd();
        }
      },
      stop({ discard = false } = {}) {
        if(discard)discarded=true;
        try {
          if (discard && typeof recognition?.abort === 'function') recognition.abort();
          else recognition?.stop();
        } catch {}
      },
    };
  }

  return {
    id: 'unavailable',
    available: false,
    start({ onError = () => {}, onEnd = () => {} } = {}) {
      onError(new Error('当前运行环境未内置浏览器语音识别，且未配置本机 STT 接口（可在语音设置中指定兼容接口）。'));
      onEnd();
    },
    stop() {},
  };
}

export function setupSpeechInput({
  container,
  button,
  onStatus,
  isBusy = () => false,
  isPlaybackActive = () => false,
  stopPlayback = () => {},
  getSttEndpoint = () => '',
  createRecognizer = endpoint => createSpeechRecognizer({customEndpoint:endpoint}),
  isEnabled = () => true,
  unavailableReason = '当前运行环境未内置浏览器语音识别，且未配置本机 STT 接口。',
  showCancel = false,
  insertIntoComposer = text => {
    const input = document.querySelector('#send_textarea');
    if (!input) return;
    input.value = input.value ? `${input.value.trimEnd()} ${text}` : text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  },
} = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'cw-speech-input-box';
  wrap.innerHTML = `
    <div class="cw-speech-input-row"></div>
    <label class="cw-voice-check cw-check" title="播报时说话可自动打断，切离窗口自动停麦"><input type="checkbox" class="cw-speech-continuous"><span class="cw-check-mark" aria-hidden="true"></span>连续语音对话</label>
  `;
  container.append(wrap);

  const row = wrap.querySelector('.cw-speech-input-row');
  const continuousToggle = wrap.querySelector('.cw-speech-continuous');
  let recording = false;
  let activeAdapter = null;
  let sessionSeq = 0;
  let restartTimer = 0, disposed = false;

  function stopRecording(reason = '', { discard = false } = {}) {
    clearTimeout(restartTimer);
    restartTimer = 0;
    if (discard) sessionSeq += 1;
    if (!recording && !activeAdapter) return;
    recording = false;
    const adapter = activeAdapter;
    if (discard) activeAdapter = null;
    adapter?.stop({ discard });
    holdBtn.dataset.recording = 'false';
    holdBtn.querySelector('span').textContent = '按住说话';
    if (reason) onStatus?.(reason, false);
  }

  function startRecording() {
    if(disposed||!isEnabled()){continuousToggle.checked=false;onStatus?.(unavailableReason,true);return;}
    if (recording) return;
    if(activeAdapter){onStatus?.('上一段仍在转写，先等待完成或取消。',true);return;}
    if (isBusy()) {
      onStatus?.('模型或语音正在处理中，请稍后再说话。', true);
      return;
    }
    clearTimeout(restartTimer);
    restartTimer = 0;
    // Barge-in / echo suppression: immediately stop active TTS audio before opening mic capture.
    if (isPlaybackActive()) {
      stopPlayback();
    }
    const adapter = createRecognizer(getSttEndpoint());
    if (!adapter?.available) {
      onStatus?.(unavailableReason,true);
      continuousToggle.checked=false;
      return;
    }
    const mySeq = ++sessionSeq;
    recording = true;
    activeAdapter = adapter;
    holdBtn.dataset.recording = 'true';
    holdBtn.querySelector('span').textContent = '正在聆听…';
    onStatus?.('正在聆听，松开后转文字放入输入框供编辑。', false);
    const callbacks={
      continuous:continuousToggle.checked,
      onInterim: text => {
        if (mySeq !== sessionSeq) return;
        onStatus?.(`识别中：${text}`, false);
      },
      onFinal: text => {
        if (mySeq !== sessionSeq || disposed || !isEnabled() || document.hidden || !document.hasFocus()) return;
        if(insertIntoComposer(text)===false)return;

        onStatus?.('已转写至输入框，请编辑确认后发送。', false);
        // Optional continuous conversation auto-restart only when tab is focused, not busy, and playback is quiet.
        if (continuousToggle.checked && document.hasFocus() && !document.hidden && !isBusy() && !isPlaybackActive()) {
          restartTimer = setTimeout(() => {
            restartTimer = 0;
            if (mySeq === sessionSeq && continuousToggle.checked && !recording && document.hasFocus() && !document.hidden && !isBusy() && !isPlaybackActive()) {
              startRecording();
            }
          }, 450);
        }
      },
      onError: err => {
        if (mySeq !== sessionSeq) return;
        continuousToggle.checked = false;
        onStatus?.(err.message, true);
      },
      onEnd: () => {
        if (mySeq !== sessionSeq) return;
        recording = false;
        if (activeAdapter === adapter) activeAdapter = null;
        holdBtn.dataset.recording = 'false';
        holdBtn.querySelector('span').textContent = '按住说话';
      },
    };
    const reject=err=>{callbacks.onError(err instanceof Error?err:Error(String(err)));callbacks.onEnd();};
    try {Promise.resolve(adapter.start(callbacks)).catch(reject);}catch(err){reject(err);}
  }

  const holdBtn = button('按住说话', 'volume-2', null, 'cw-speech-hold');
  holdBtn.addEventListener('pointerdown', ev => {
    if (!ev.isPrimary || ev.button !== 0) return;
    ev.preventDefault();
    startRecording();
  });
  const release = () => { if (recording && !continuousToggle.checked) stopRecording(); };
  window.addEventListener('pointerup', release);
  const cancelPointer=()=>{if(recording||activeAdapter){continuousToggle.checked=false;stopRecording('已取消本次语音输入。',{discard:true});}};
  window.addEventListener('pointercancel',cancelPointer);
  holdBtn.addEventListener('keydown', ev => {
    if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) { ev.preventDefault(); startRecording(); }
  });
  holdBtn.addEventListener('keyup', ev => {
    if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); release(); }
  });

  continuousToggle.addEventListener('change', () => {
    if (continuousToggle.checked) {
      if (!document.hasFocus()||!isEnabled()) { continuousToggle.checked = false; return; }
      startRecording();
    } else {
      stopRecording('已关闭连续语音对话。', { discard: true });
    }
  });

  // Auto-stop microphone when window loses focus or tab hides (F8 safety).
  const onBlur = () => {
    if (recording || activeAdapter || continuousToggle.checked) {
      continuousToggle.checked = false;
      stopRecording('窗口失焦，已自动停止语音输入。', { discard: true });
    }
  };
  const onVisChange = () => {
    if (document.hidden && (recording || activeAdapter || continuousToggle.checked)) {
      continuousToggle.checked = false;
      stopRecording('', { discard: true });
    }
  };
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisChange);

  function refreshAvailability(){const disabled=disposed||!isEnabled();holdBtn.disabled=continuousToggle.disabled=disabled;if(disabled){continuousToggle.checked=false;stopRecording('',{discard:true});}holdBtn.title=disabled?unavailableReason:'';return !disabled;}
  const dispose = () => {
    disposed=true;continuousToggle.checked=false;stopRecording('', { discard: true });
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel',cancelPointer);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisChange);
  };

  row.append(holdBtn);
  if(showCancel){const cancel=button('取消语音输入','x',()=>{continuousToggle.checked=false;stopRecording('已取消，原输入不变。',{discard:true});},'cw-speech-cancel');row.append(cancel);}
  refreshAvailability();
  return { wrap, startRecording, stopRecording, dispose, refreshAvailability, isRecording: () => recording };
}
