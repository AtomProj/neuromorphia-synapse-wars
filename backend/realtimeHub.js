// ============================================================================
// NEUROMORPHIA: NEURONS — Lightweight Server-Sent Events (SSE) Realtime Hub
// Replaces Firebase onSnapshot on self-hosted Russian VPS (motomov.ru).
// Works transparently behind Nginx/Caddy with zero WebSocket upgrade pitfalls.
// ============================================================================

export function createRealtimeHub() {
  /** @type {Map<string, Set<import('express').Response>>} */
  const channels = new Map();

  function addClient(channel, req, res, initialEvents = []) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Disable Nginx buffering for instant SSE push!
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    res.write(': connected\n\n');
    for (const ev of initialEvents) {
      writeEvent(res, ev.event, ev.data);
    }

    let set = channels.get(channel);
    if (!set) {
      set = new Set();
      channels.set(channel, set);
    }
    set.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 25_000);
    if (typeof keepAlive.unref === 'function') keepAlive.unref();

    function cleanup() {
      clearInterval(keepAlive);
      const cur = channels.get(channel);
      if (cur) {
        cur.delete(res);
        if (cur.size === 0) channels.delete(channel);
      }
    }

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  function writeEvent(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // Closed socket cleaned up by close/error listener
    }
  }

  function publish(channel, event, data) {
    const set = channels.get(channel);
    if (!set || set.size === 0) return;
    for (const res of set) {
      writeEvent(res, event, data);
    }
  }

  function stats() {
    let clients = 0;
    for (const set of channels.values()) clients += set.size;
    return { channels: channels.size, clients };
  }

  return {
    addClient,
    publish,
    stats,
  };
}
