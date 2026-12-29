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

export function createEventBus({ instanceId = randomUUID(), maxReplay = 128, maxReplayBytes = 512 * 1024 } = {}) {
  const streams = new Set();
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
    for (const res of streams) {
      if (res.destroyed || res.writableEnded) {
        streams.delete(res);
        continue;
      }
      try {
        res.write(frame);
      } catch {
        streams.delete(res);
      }
    }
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
    streams.add(res);
    return () => streams.delete(res);
  }

  function keepalive() {
    for (const res of streams) {
      if (res.destroyed || res.writableEnded) {
        streams.delete(res);
        continue;
      }
      try { res.write(': keepalive\n\n'); } catch { streams.delete(res); }
    }
  }

  function closeAll() {
    for (const res of streams) {
      try { res.end(); } catch {}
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
    keepalive,
    closeAll,
  };
}
