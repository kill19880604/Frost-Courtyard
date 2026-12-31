// ComfyUI and Voice HTTP unload, VRAM probe, and idle-verification callbacks for ResourceManager (R6 / A1 / D4).
import { execFile as nodeExecFile } from 'node:child_process';
import { freemem } from 'node:os';
import {managedInstallation,requireManagedEngine,assertManagedProtocol} from '../config/managed-execution.mjs';
import {querySystemGpu,gpuQueryArguments,NVIDIA_SYSTEM_EXE} from '../config/gpu-system-tool.mjs';
import {qualificationComfyHeaders,qualificationUsed} from '../config/local-media-qualification.mjs';
import {managedLayout} from '../config/managed-layout.mjs';

function isConnRefused(err) {
  return err?.code === 'ECONNREFUSED'
    || err?.cause?.code === 'ECONNREFUSED'
    || err?.cause?.cause?.code === 'ECONNREFUSED'
    || /ECONNREFUSED/i.test(String(err?.message));
}

function parseNvidiaSmiCsv(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (const line of lines) {
    const parts = line.split(',').map(part => part.trim());
    if (parts.length < 3) continue;
    const freeMiB = Number(parts[1]);
    const totalMiB = Number(parts[2]);
    if (!Number.isFinite(freeMiB) || freeMiB < 0) continue;
    return {
      status: 'ready',
      source: 'nvidia-smi',
      device: parts[0] || 'nvidia:0',
      freeBytes: Math.round(freeMiB * 1024 * 1024),
      totalBytes: Number.isFinite(totalMiB) && totalMiB > 0 ? Math.round(totalMiB * 1024 * 1024) : 0,
    };
  }
  return null;
}

/**
 * On-demand read-only NVIDIA VRAM probe. Never spawns a background polling loop;
 * only invoked when explicitly wired and ComfyUI /system_stats is offline/unavailable.
 */
export function createNvidiaSmiProbe({ root,env=process.env,execFile = nodeExecFile, timeoutMs = 2000, cacheTtlMs = 1000, now = Date.now } = {}) {
  let cachedAt = 0;
  let cachedSample = null;
  let inFlight = null;

  return async function probeNvidiaSmiVram(signal) {
    signal?.throwIfAborted?.();
    if (cachedSample && now() - cachedAt < cacheTtlMs) return cachedSample;
    if (inFlight) return inFlight;
    inFlight = new Promise((resolve, reject) => {
      try {
        // Each read pins the admitted entry files and current signed driver; the complete
        // package closure is verified on installation/startup, not rehashed on telemetry polls.
        const approved=requireManagedEngine('gpu-probe',{root,env,expected:[],verifyClosure:false});
        if(approved&&!approved.systemTool)throw Object.assign(Error('设备探测器缺少独立系统工具收据。'),{code:'ENGINE_UNVERIFIED'});
        const callback=(err,stdout) => {
            if (err) {
              if (err?.name === 'AbortError' || signal?.aborted) {
                reject(err);
                return;
              }
              resolve({
                status: 'probe_unavailable',
                source: 'nvidia-smi',
                reason: err.code === 'ENGINE_UNVERIFIED' ? 'engine_unverified' : err.code === 'ENOENT' ? 'nvidia_smi_missing' : 'nvidia_smi_failed',
                freeBytes: null,
                totalBytes: null,
              });
              return;
            }
            const parsed = parseNvidiaSmiCsv(stdout);
            if (!parsed) {
              resolve({
                status: 'probe_unavailable',
                source: 'nvidia-smi',
                reason: 'nvidia_smi_parse_failed',
                freeBytes: null,
                totalBytes: null,
              });
              return;
            }
            cachedSample = parsed;
            cachedAt = now();
            resolve(parsed);
        };
        // Existing injectable callback is for unmanaged tests only; a managed slot always
        // uses the admitted absolute OS driver tool and its held receipt.
        if(!approved&&execFile!==nodeExecFile)execFile(NVIDIA_SYSTEM_EXE,[...gpuQueryArguments('free')],{windowsHide:true,timeout:timeoutMs,signal},callback);
        else querySystemGpu('free',{approval:approved?.systemTool,signal,timeoutMs}).then(stdout=>callback(null,stdout),error=>callback(error));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) reject(err);
        else resolve({ status: 'probe_unavailable', source: 'nvidia-smi', reason: err?.code==='ENGINE_UNVERIFIED'?'engine_unverified':'nvidia_smi_spawn_failed', freeBytes: null, totalBytes: null });
      }
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
}

export function createEngineResourceHandlers({ endpoints, root,env = process.env, fetcher = fetch, probeDeviceVram = null, availableRam = freemem } = {}) {
  const rawFetch=fetcher;
  fetcher=(url,opts)=>{
    if(managedInstallation(root,env)){
      const origin=new URL(url).origin,id=origin===new URL(endpoints.comfyUrl).origin?'comfyui':'voice';
      assertManagedProtocol(id,origin,{root,env});
    }
    return rawFetch(url,{...opts,redirect:'error'});
  };
  // Qualified Python entries require an explicit durable reservation before starting.
  // No reservation in this authenticated slot proves the qualified opposite engine
  // never launched; a used or unknown reservation still requires the owned protocol.
  function neverStartedQualification(kind){
    if(!managedInstallation(root,env))return false;
    const q=managedLayout(root,env)?.localMediaQualification;
    return !!q&&!qualificationUsed(root,q,kind);
  }
  async function tryDeviceFallback(signal, primaryFailure) {
    if (typeof probeDeviceVram !== 'function') return primaryFailure;
    try {
      const fallback = await probeDeviceVram(signal);
      if (fallback && fallback.status === 'ready' && Number.isFinite(fallback.freeBytes)) {
        return { ...fallback, primaryStatus: primaryFailure.status };
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
    }
    return primaryFailure;
  }

  return {
    async unloadComfy(reason) {
      if (env.TAVERN_SHARED_COMFY === '1') return { status: 'skipped_external', reason: 'shared_external' };
      try {
        if(neverStartedQualification('image'))return {status:'not_needed',reason:'qualification-not-reserved'};
        const qRes = await fetcher(endpoints.comfyUrl + '/queue', { signal: AbortSignal.timeout(3000) });
        if (!qRes.ok) return { status: 'failed', error: `ComfyUI 队列查询失败（HTTP ${qRes.status}）` };
        const q = await qRes.json();
        if ((q.queue_running?.length || 0) > 0 || (q.queue_pending?.length || 0) > 0) {
          return { status: 'failed', reason: 'busy', error: 'ComfyUI 仍有正在运行或排队的绘图任务，无法卸载显存。' };
        }
        // ComfyUI unload_models evicts GPU weights. free_memory also resets its execution cache.
        const resetCache = reason !== 'switch' || availableRam() < 8 * 1024 ** 3;
        const r = await fetcher(endpoints.comfyUrl + '/free', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...qualificationComfyHeaders(env) },
          body: JSON.stringify({ unload_models: true, free_memory: resetCache }),
          signal: AbortSignal.timeout(8000),
        });
        return r.ok ? { status: 'unloaded' } : { status: 'failed', error: `ComfyUI 释放显存返回 HTTP ${r.status}` };
      } catch (err) {
        return isConnRefused(err) ? { status: 'not_needed', reason: 'offline' } : { status: 'failed', error: err.message };
      }
    },

    async probeComfyVram(signal, targetEngine) {
      try {
        const probeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500);
        const sRes = await fetcher(endpoints.comfyUrl + '/system_stats', { signal: probeSignal });
        if (!sRes.ok) {
          return tryDeviceFallback(signal, {
            status: 'probe_unavailable',
            source: 'comfyui',
            reason: `http_${sRes.status}`,
            freeBytes: null,
            totalBytes: null,
          });
        }
        const stats = await sRes.json();
        const devices = Array.isArray(stats?.devices) ? stats.devices : [];
        const dev = devices.find(d => d?.type === 'cuda') || devices[0];
        if (!dev || dev.vram_free == null || !Number.isFinite(Number(dev.vram_free))) {
          return tryDeviceFallback(signal, {
            status: 'probe_unavailable',
            source: 'comfyui',
            reason: 'invalid_stats',
            freeBytes: null,
            totalBytes: null,
          });
        }
        // Comfy's reported free bytes include its own allocator's reusable cache.
        // Only Comfy can reuse it. A separate speech process needs device-free bytes.
        const reserved = targetEngine === 'voice' && dev.torch_vram_free > 0 ? Number(dev.torch_vram_free) : 0;
        return {
          status: 'ready',
          source: 'comfyui',
          device: String(dev.name || dev.type || 'cuda:0'),
          freeBytes: Math.max(0, Number(dev.vram_free) - reserved),
          totalBytes: Number.isFinite(Number(dev.vram_total)) ? Number(dev.vram_total) : 0,
        };
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        if (isConnRefused(err)) {
          // Never fabricate MAX_SAFE_INTEGER on ECONNREFUSED: offline ComfyUI does NOT prove free VRAM.
          return tryDeviceFallback(signal, {
            status: 'engine_offline',
            source: 'comfyui',
            reason: 'connection_refused',
            freeBytes: null,
            totalBytes: null,
          });
        }
        return tryDeviceFallback(signal, {
          status: 'probe_unavailable',
          source: 'comfyui',
          reason: err?.name === 'TimeoutError' ? 'timeout' : 'network_error',
          freeBytes: null,
          totalBytes: null,
        });
      }
    },

    async unloadVoice() {
      if (env.TAVERN_SHARED_VOICE === '1') return { status: 'skipped_external', reason: 'shared_external' };
      try {
        if(neverStartedQualification('voice'))return {status:'not_needed',reason:'qualification-not-reserved'};
        const vtok = String(env.TAVERN_VOICE_TOKEN || '').trim();
        const r = await fetcher(endpoints.voiceUrl + '/unload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(vtok ? { 'X-Tavern-Token': vtok } : {}) },
          body: '{}',
          signal: AbortSignal.timeout(5000),
        });
        if (r.status === 409) return { status: 'failed', reason: 'busy', error: '语音服务正在合成，无法卸载显存。' };
        return r.ok ? { status: 'unloaded' } : { status: 'failed', error: `语音显存卸载返回 HTTP ${r.status}` };
      } catch (err) {
        return isConnRefused(err) ? { status: 'not_needed', reason: 'offline' } : { status: 'failed', error: err.message };
      }
    },

    async verifyComfyIdle(meta) {
      try {
        const qRes = await fetcher(endpoints.comfyUrl + '/queue', { signal: AbortSignal.timeout(3000) });
        if (!qRes.ok) return { idle: false, reason: 'http_error', error: `ComfyUI 状态码 ${qRes.status}` };
        const q = await qRes.json();
        const running = q.queue_running || [];
        const pending = q.queue_pending || [];
        if (meta?.promptId) {
          const stillThere = [...running, ...pending].some(row => row?.[1] === meta.promptId);
          if (stillThere) return { idle:false, reason:'prompt_still_running', error:`ComfyUI 任务 ${meta.promptId} 仍在运行中。` };
          if (!Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) return {idle:false, reason:'invalid_queue'};
          if (meta.submission) {
            const h = await fetcher(endpoints.comfyUrl + '/history/' + encodeURIComponent(meta.promptId), { signal:AbortSignal.timeout(3000) });
            if (!h.ok) return {idle:false, reason:'history_unavailable'};
            const item = (await h.json())?.[meta.promptId];
            const done = item && (item.status?.completed === true || ['success','error','interrupted'].includes(item.status?.status_str) || Object.keys(item.outputs || {}).length > 0);
            return done ? {idle:true, reason:'history_terminal'} : {idle:false, reason:'receipt_unconfirmed', error:'尚未取得该作业的终态回执。'};
          }
          return { idle:true, reason:'prompt_finished' };
        }
        return (running.length === 0 && pending.length === 0)
          ? { idle: true, reason: 'queue_empty' }
          : { idle: false, reason: 'queue_busy', error: 'ComfyUI 队列仍有执行中任务。' };
      } catch (err) {
        return isConnRefused(err) && !meta?.submission ? { idle: true, reason: 'process_exited' } : { idle: false, reason: 'probe_failed', error: err.message };
      }
    },

    async verifyVoiceIdle(meta) {
      try {
        const vtok=String(env.TAVERN_VOICE_TOKEN||'').trim();
        const hRes = await fetcher(endpoints.voiceUrl + '/health', { signal: AbortSignal.timeout(3000),...(vtok&&{headers:{'X-Tavern-Token':vtok}}) });
        if (!hRes.ok) return { idle: false, reason: 'http_error', error: `语音服务状态码 ${hRes.status}` };
        const h = await hRes.json();
        if(managedInstallation(root,env)&&(h?.appIdentity!=='frost-native-voice'||h?.protocol!==1||h?.runId!==env.TAVERN_RUN_ID||h?.synthetic!==false))return {idle:false,reason:'voice_identity_unverified',error:'未确认本轮受管原生语音服务。'};
        return h?.busy === false ? { idle:true, reason:'voice_idle' } : { idle:false, reason:'voice_busy_or_unknown', error:'尚未确认语音服务空闲。' };
      } catch (err) {
        return isConnRefused(err) && !meta?.submission ? { idle: true, reason: 'process_exited' } : { idle: false, reason: 'probe_failed', error: err.message };
      }
    },
  };
}
