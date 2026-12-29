// U4: Targeted read-only failure diagnostics.
// Strictly read-only: NEVER queries paid models, NEVER sends QQ messages, NEVER wakes heavy engines,
// and redacts tokens, private chat excerpts, and absolute personal filesystem paths.

const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._\-]{8,}/gi,
  /\bsk-[A-Za-z0-9_\-]{8,}\b/gi,
  /\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g,
  /(?:token|authorization|api[_-]?key|secret)["']?\s*[:=]\s*["']?[^\s"',;}{]{6,}/gi,
];

const PATH_PATTERNS = [
  /[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\\/\s"']+(?:\\[^\s"']*)*/gi,
  /(?:\/Users\/|\/home\/)[^/\s"']+(?:\/[^\s"']*)*/g,
];

export function sanitizeDiagnosticText(input) {
  let text = String(input || '');
  for (const re of SECRET_PATTERNS) text = text.replace(re, '[已脱敏凭证]');
  for (const re of PATH_PATTERNS) text = text.replace(re, '<本机目录>');
  return text.slice(0, 320);
}

function item(id, label, state, summary, actions = []) {
  return {
    id,
    label,
    // Standardized U4 states: ok | not_started | waiting | unavailable | failed
    state,
    summary: sanitizeDiagnosticText(summary),
    actions: actions.map(({ id: aid, label: alabel }) => ({ id: aid, label: alabel })),
  };
}

export async function runReadOnlyDiagnostics({
  symptom = 'all',
  context = {},
  probes = {},
} = {}) {
  const kind = ['voice', 'drawing', 'qq', 'chat', 'all'].includes(symptom) ? symptom : 'all';
  const checks = [];

  const gpu = probes.getGpuSnapshot ? probes.getGpuSnapshot() : null;

  if (kind === 'voice' || kind === 'all') {
    const voice = probes.probeVoice ? await probes.probeVoice() : { online: false, envExists: false, weightsReady: false, referenceReady: false };
    if (!voice.envExists) {
      checks.push(item('voice-env', '本机语音环境', 'unavailable', '未检测到便携语音运行环境。', [{ id: 'open_models', label: '前往模型与模块' }]));
    } else if (!voice.online) {
      checks.push(item('voice-service', '语音服务进程', 'not_started', '本机语音当前处于休眠未启动状态，合成或点击检查时会自动唤醒。', [{ id: 'check_voice', label: '检查并唤醒语音' }]));
    } else {
      checks.push(item('voice-service', '语音服务进程', 'ok', 'GPT-SoVITS 语音服务在线。'));
    }

    if (!voice.weightsReady) {
      checks.push(item('voice-weights', '语音模型权重', 'unavailable', '缺少必需的 GPT-SoVITS 核心权重文件。', [{ id: 'open_models', label: '前往模型与模块补齐' }]));
    } else if (!voice.referenceReady) {
      checks.push(item('voice-ref', '参考音色与原文', 'unavailable', '尚未配置有效的参考 WAV 音频或对应原文。', [{ id: 'open_models', label: '配置参考音色' }]));
    } else {
      checks.push(item('voice-assets', '音色与权重资产', 'ok', '语音权重与参考音色齐全。'));
    }
  }

  if (kind === 'drawing' || kind === 'all') {
    const drawing = probes.probeDrawing ? await probes.probeDrawing() : { online: false, readyGroups: 0, totalGroups: 0, missingSummary: '' };
    if (!drawing.online) {
      checks.push(item('drawing-service', '本机绘图进程', 'not_started', 'ComfyUI 当前处于休眠未启动状态，开始生图或显式检查时会自动唤醒。', [{ id: 'check_drawing', label: '检查并唤醒绘图' }]));
    } else {
      checks.push(item('drawing-service', '本机绘图进程', 'ok', 'ComfyUI 绘图服务在线。'));
    }
    if (drawing.missingSummary) {
      checks.push(item('drawing-assets', '绘图模型权重', 'unavailable', `缺少绘图资产：${drawing.missingSummary}`, [{ id: 'open_models', label: '前往模型与模块补齐' }]));
    } else if (drawing.totalGroups > 0 && drawing.readyGroups === 0) {
      checks.push(item('drawing-assets', '绘图模型权重', 'unavailable', '尚未就绪任何本机绘图档位。', [{ id: 'open_models', label: '前往模型与模块' }]));
    } else {
      checks.push(item('drawing-assets', '绘图模型权重', 'ok', `已就绪 ${drawing.readyGroups}/${drawing.totalGroups} 组本机绘图档位。`));
    }
  }

  if (kind === 'voice' || kind === 'drawing' || kind === 'all') {
    if (gpu?.reconciling) {
      checks.push(item('gpu-reconcile', '显卡租约状态', 'failed', gpu.reconcilingDetail?.error || '上一轮显卡任务退出状态未确认，已暂停新生成。', [{ id: 'reconcile_gpu', label: '立即核对显卡状态' }]));
    } else if (gpu?.owner || (gpu?.queueLength || 0) > 0) {
      checks.push(item('gpu-wait', '显卡排队与显存交接', 'waiting', `显卡正由其他任务占用（排队 ${gpu.queueLength || 0} 个），当前任务将在释放显存后按序执行。`));
    } else if (gpu?.lastHandoff?.handoff === 'vram_insufficient') {
      checks.push(item('gpu-vram', '显存交接结果', 'failed', '上次切换引擎时显存未在限时内降至安全阈值。', [{ id: 'open_models', label: '释放显存并重试' }]));
    } else {
      checks.push(item('gpu-lease', '显卡租约状态', 'ok', '显卡当前空闲可用。'));
    }
  }

  if (kind === 'qq' || kind === 'voice' || kind === 'all') {
    const qq = probes.probeQQ ? await probes.probeQQ(context) : null;
    if (qq) {
      if (!qq.online) {
        checks.push(item('qq-conn', 'QQ 协议端连接', 'unavailable', '外部 OneBot / QQ 协议端当前离线，请检查登录状态。', [{ id: 'open_qq', label: '前往 QQ 检查连接' }]));
      } else {
        checks.push(item('qq-conn', 'QQ 协议端连接', 'ok', 'QQ 协议端已在线。'));
      }
      if (qq.job) {
        if (qq.job.uncertain) {
          checks.push(item('qq-receipt', 'QQ 送达回执', 'failed', '队首消息段发送结果未知，系统已暂停后续自动发送以防重复。', [{ id: 'confirm_delivery', label: '核对送达状态' }]));
        } else if (qq.job.status === 'failed' || qq.job.status === 'review') {
          checks.push(item('qq-job', 'QQ 任务状态', 'failed', qq.job.error || 'QQ 任务未完成，请核对后决定是否继续或跳过。', [{ id: 'open_qq', label: '打开 QQ 消息管理' }]));
        } else if (qq.job.status === 'queued') {
          checks.push(item('qq-job', 'QQ 队列状态', 'waiting', '任务正在排队等待处理。'));
        }
      }
    }
  }

  if (kind === 'chat' || kind === 'all') {
    const chat = probes.probeChat ? await probes.probeChat() : null;
    if (chat) {
      if (chat.agyTripped) {
        checks.push(item('chat-agy', 'Antigravity 额度护栏', 'unavailable', chat.agySummary || 'AGY 额度熔断已生效。', [{ id: 'open_connections', label: '检查连接与额度' }]));
      }
      if (chat.codexTripped) {
        checks.push(item('chat-codex', 'Codex 额度护栏', 'unavailable', chat.codexSummary || 'Codex 额度熔断已生效。', [{ id: 'open_connections', label: '检查连接与额度' }]));
      }
      if (!chat.agyTripped && !chat.codexTripped) {
        checks.push(item('chat-quota', '对话额度护栏', 'ok', '本地已缓存的额度护栏处于正常放行状态（只读检查，未发起远端计费请求）。'));
      }
    }
  }

  const priority = { failed: 4, unavailable: 3, waiting: 2, not_started: 1, ok: 0 };
  const worst = checks.reduce((acc, row) => (priority[row.state] > priority[acc] ? row.state : acc), 'ok');
  return {
    symptom: kind,
    readOnly: true,
    checkedAt: Date.now(),
    overall: worst,
    checks,
  };
}
