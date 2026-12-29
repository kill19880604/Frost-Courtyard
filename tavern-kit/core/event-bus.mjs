import { randomUUID } from 'node:crypto';
import { createChangeEnvelope } from './contracts.mjs';

// Authoritative SSE topic list shared across backend publishers and frontend bridge-client.js.
export const BRIDGE_SSE_TOPICS = Object.freeze([
  'qq',
  'history',
  'tasks',
  'memory',
  'media',
  'drawing',
  'drawing-compare',
  'agy-quota',
  'codex-quota',
  'model-download',
  'resync',
]);

export function createEventBus({ instanceId = randomUUID(), maxReplay = 128, maxReplayBytes = 512 * 1024, maxClientFrames = 48, maxClientBytes = 256 * 1024 } = {}) {
  const streams = new Map();
  function drop(res) {
    const client = streams.get(res);
    if (!client) return;
    streams.delete(res);
    res.removeListener?.('drain', client.drain);
    res.removeListener?.('close', client.close);
    res.removeListener?.('error', client.close);
    client.frames.length = 0; client.bytes = 0;
  }
  function sendFrame(res, frame, { key = '', heartbeat = false } = {}) {
    const client = streams.get(res);
    if (!client) return;
    if (res.destroyed || res.writableEnded) return drop(res);
    if (!client.blocked) {
      try { client.blocked = res.write(frame) === false; }
      catch { drop(res); }
      return;
    }
    if (heartbeat) return; // Never enqueue a heartbeat behind a blocked socket.
    if (key) {
      const old = client.frames.findIndex(entry => entry.key === key);
      if (old >= 0) { client.bytes -= client.frames[old].bytes; client.frames.splice(old, 1); }
    }
    const bytes = Buffer.byteLength(frame);
    if (client.frames.length + 1 > maxClientFrames || bytes + client.bytes > maxClientBytes) {
      // End this subscriber only. EventSource reconnects using its last delivered ID;
      // replay ring covers missed transitions, and an expired cursor gets a snapshot.
      drop(res);
      try { if (typeof res.destroy === 'function') res.destroy(); else res.end(); } catch {}
      return;
    }
    client.frames.push({ frame, bytes, key }); client.bytes += bytes;
  }
  const ring = [];
  let ringBytes = 0;
  let seq = 0;

  function evictOverflow() {
    while (ring.length > maxReplay || (ringBytes > maxReplayBytes && ring.length > 0)) {
      const removed = ring.shift();
      ringBytes = Math.max(0, ringBytes - (removed?.bytes || 0));
    }
  }

  function publish(topic, payload, { entityId = 'global', revision = 0, requestId } = {}) {
    seq += 1;
    // Freeze payload as serialized JSON immediately so later caller mutations can NEVER rewrite history.
    const serialized = JSON.stringify(payload === undefined ? null : payload);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    const immutablePayload = JSON.parse(serialized);
    const envelope = createChangeEnvelope({
      instanceId,
      seq,
      topic,
      entityId,
      revision,
      requestId,
      payload: immutablePayload,
    });

    if (bytes <= maxReplayBytes) {
      ring.push({
        version: envelope.version,
        instanceId,
        seq,
        topic: envelope.topic,
        entityId: envelope.entityId,
        revision: envelope.revision,
        ...(envelope.requestId ? { requestId: envelope.requestId } : {}),
        serialized,
        bytes,
      });
      ringBytes += bytes;
      evictOverflow();
    } else {
      // Single event exceeds replay byte budget: drop older history so reconnect triggers full snapshot resync.
      ring.length = 0;
      ringBytes = 0;
    }

    // Keep exact legacy SSE payload format for full backward compatibility, adding SSE id for gap detection.
    const frame = `id: ${instanceId}:${seq}\nevent: ${topic}\ndata: ${serialized}\n\n`;
    // Coalesce snapshots only. Never discard a distinct job's terminal event.
    const snapshot = ['qq','agy-quota','codex-quota'].includes(topic);
    const progress = ['drawing','drawing-compare','model-download'].includes(topic)
      && ['queued','running','downloading','sampling'].includes(immutablePayload?.status);
    const key = snapshot ? topic : progress && immutablePayload?.id ? topic + ':' + immutablePayload.id : '';
    for (const res of streams.keys()) sendFrame(res, frame, { key });
    return envelope;
  }

  function replaySince(lastEventId) {
    if (!lastEventId || typeof lastEventId !== 'string') {
      return { resyncRequired: false, reason: 'fresh', instanceId, currentSeq: seq, events: [] };
    }
    const colon = lastEventId.lastIndexOf(':');
    if (colon <= 0) {
      return { resyncRequired: true, reason: 'invalid_id', instanceId, currentSeq: seq, events: [] };
    }
    const prevInstance = lastEventId.slice(0, colon);
    const prevSeq = Number(lastEventId.slice(colon + 1));
    if (prevInstance !== instanceId) {
      return { resyncRequired: true, reason: 'instance_changed', instanceId, currentSeq: seq, events: [] };
    }
    if (!Number.isInteger(prevSeq) || prevSeq < 0 || prevSeq > seq) {
      return { resyncRequired: true, reason: 'seq_out_of_range', instanceId, currentSeq: seq, events: [] };
    }
    if (prevSeq === seq) {
      return { resyncRequired: false, reason: 'up_to_date', instanceId, currentSeq: seq, events: [] };
    }
    if (!ring.length) {
      return { resyncRequired: true, reason: 'buffer_evicted', instanceId, currentSeq: seq, events: [] };
    }
    const oldest = ring[0].seq;
    if (prevSeq < oldest - 1) {
      return { resyncRequired: true, reason: 'gap_evicted', instanceId, currentSeq: seq, events: [] };
    }
    return {
      resyncRequired: false,
      reason: 'replayed',
      instanceId,
      currentSeq: seq,
      events: ring
        .filter(ev => ev.seq > prevSeq)
        .map(ev => createChangeEnvelope({
          instanceId: ev.instanceId,
          seq: ev.seq,
          topic: ev.topic,
          entityId: ev.entityId,
          revision: ev.revision,
          requestId: ev.requestId,
          payload: JSON.parse(ev.serialized),
        })),
    };
  }

  function addStream(res) {
    drop(res);
    const client = { blocked: false, bytes: 0, frames: [], close: () => drop(res) };
    client.drain = () => {
      client.blocked = false;
      while (!client.blocked && streams.has(res) && client.frames.length) {
        const next = client.frames.shift(); client.bytes -= next.bytes;
        sendFrame(res, next.frame);
      }
    };
    streams.set(res, client);
    res.on?.('drain', client.drain);
    res.once?.('close', client.close); res.once?.('error', client.close);
    return client.close;
  }

  function keepalive() {
    for (const res of streams.keys()) sendFrame(res, ': keepalive\n\n', { heartbeat: true });
  }

  function closeAll() {
    for (const res of streams.keys()) {
      drop(res); try { res.end(); } catch {}
    }
    streams.clear();
  }

  return {
    instanceId,
    get seq() { return seq; },
    get size() { return streams.size; },
    get replayBytes() { return ringBytes; },
    get replayCount() { return ring.length; },
    publish,
    replaySince,
    addStream,
    sendFrame,
    keepalive,
    closeAll,
  };
}
