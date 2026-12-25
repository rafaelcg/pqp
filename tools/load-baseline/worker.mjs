/**
 * One generator shard: a thread that owns a slice of the sockets. Speaks only
 * the public wire protocol, so it measures any implementation of /ws.
 */
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const WebSocket = createRequire(workerData.serverPackage)("ws");
const now = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAPS = ["voice-roster-delta", "presence-delta", "voice-transport-changed", "mesh-resume", "sfu-region"];
const PING_EVERY_MS = 20_000;
const BUCKETS = 30_001; // 1 ms each, the last one is "30 s or more"

// A reset, not a FIN: no TIME_WAIT, or a few thousand drops exhaust the
// generator's own ports and the run measures that.
const drop = (ws) => (ws?._socket?.resetAndDestroy ? ws._socket.resetAndDestroy() : ws?.terminate());

const clients = new Map();
const histograms = {};
let counters = {};
let elu = performance.eventLoopUtilization();

const count = (key, by = 1) => (counters[key] = (counters[key] ?? 0) + by);
function record(name, ms) {
  const h = (histograms[name] ??= new Int32Array(BUCKETS));
  h[Math.min(BUCKETS - 1, Math.max(0, Math.round(ms)))] += 1;
}

/** Open, authenticate, join the text channel. Resolves true on `ready`. */
function open(client, readyName, timeoutMs = 12_000) {
  return new Promise((resolve) => {
    const started = now();
    const ws = new WebSocket(client.wsUrl);
    client.ws = ws;
    client.ready = false;
    client.pingAt = 0;
    let done = false;
    const finish = (ok, why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!ok) count(`fail:${why}`);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      finish(false, "no-ready-in-time");
      ws.terminate();
    }, timeoutMs);
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: client.token, caps: CAPS })));
    ws.on("message", (data) => {
      const text = data.toString();
      count("frames");
      count("bytes", text.length);
      if (text.startsWith('{"type":"pong"')) {
        if (client.pingAt) record("ping", now() - client.pingAt);
        client.pingAt = 0;
        return;
      }
      const stamp = /lb\|(\d+(?:\.\d+)?)\|/.exec(text);
      if (stamp && text.includes('"message-broadcast"')) {
        record("delivery", now() - Number(stamp[1]));
        count("delivered");
        return;
      }
      const type = /"type":"([^"]+)"/.exec(text)?.[1];
      if (type === "ready") {
        client.ready = true;
        record(readyName, now() - started);
        if (client.channelId) ws.send(JSON.stringify({ type: "join-channel", channelId: client.channelId }));
        finish(true);
      } else if (type === "welcome") {
        client.onWelcome?.(true);
      } else if (type === "voice-join-refused" || type === "voice-room-full" || type === "voice-transport-unsupported") {
        count(`fail:${type}`);
        client.onWelcome?.(false);
      } else if (type === "message-rejected") {
        count("fail:message-rejected:" + (/"reason":"([^"]+)"/.exec(text)?.[1] ?? "?"));
      }
    });
    ws.on("error", (error) => finish(false, error.code ?? error.message));
    ws.on("close", (code) => {
      if (client.ready && !client.closing && client.ws === ws) count(`dropped:${code}`);
      client.ready = false;
      finish(false, `closed-${code}`);
    });
  });
}

async function each(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// Staggered keepalive: the same frame the web client sends, timed to the pong.
let pingCursor = 0;
setInterval(() => {
  const all = [...clients.values()].filter((c) => c.ready);
  const due = Math.ceil(all.length / (PING_EVERY_MS / 250));
  for (let i = 0; i < due; i += 1) {
    const client = all[pingCursor++ % all.length];
    if (client.pingAt) {
      if (now() - client.pingAt < 30_000) continue;
      count("fail:ping-unanswered");
    }
    client.pingAt = now();
    client.ws.send('{"type":"ping"}');
  }
}, 250);

const commands = {
  async connect({ list, concurrency }) {
    await each(list, concurrency, async (spec) => {
      const client = { ...spec };
      clients.set(spec.i, client);
      await open(client, "connect");
    });
  },

  /** Send `rate` messages a second, rotating through this shard's sockets. */
  async send({ rate, seconds, channelId }) {
    const senders = [...clients.values()].filter((c) => c.ready);
    const started = now();
    let sent = 0;
    while (now() - started < seconds * 1000) {
      const due = Math.floor(((now() - started) / 1000) * rate);
      for (; sent < due; sent += 1) {
        const client = senders[Math.floor(Math.random() * senders.length)];
        const t = now().toFixed(1);
        client.ws.send(JSON.stringify({ type: "message-create", channelId, body: `lb|${t}|${sent}`, nonce: `${client.i}-${sent}-${t}`.slice(0, 64) }));
        count("sent");
      }
      await sleep(5);
    }
  },

  /** Drop every socket at once, then come back with a deploy's jitter. */
  async reconnect({ minMs, maxMs, messagesUrl }) {
    const list = [...clients.values()];
    for (const client of list) {
      client.closing = true;
      drop(client.ws);
    }
    await Promise.all(list.map(async (client) => {
      await sleep(minMs + Math.random() * (maxMs - minMs));
      client.closing = false;
      const started = now();
      let ok = await open(client, "reready", 30_000);
      for (let attempt = 1; !ok && attempt <= 5; attempt += 1) {
        count("retries");
        await sleep(Math.min(8_000, 500 * 2 ** attempt) * (0.5 + Math.random()));
        ok = await open(client, "reready", 30_000);
      }
      if (!ok) return count("never-came-back");
      record("back", now() - started);
      // The selected channel's latest page, as the web client refetches it.
      await sleep(Math.random() * 2_000);
      const at = now();
      try {
        const res = await fetch(`${client.httpUrl}${messagesUrl.replace(":channel", client.channelId)}`, {
          headers: { Authorization: `Bearer ${client.token}` },
          signal: AbortSignal.timeout(30_000),
        });
        await res.arrayBuffer();
        if (!res.ok) count(`fail:history-${res.status}`);
        record("history", now() - at);
      } catch {
        count("fail:history-error");
      }
    }));
  },

  /** `rate` joins a second, each seat held `holdMs`, then left. Signalling only. */
  async churn({ rate, seconds, holdMs, rooms, ids }) {
    const free = ids.map((i) => clients.get(i)).filter((c) => c?.ready);
    const pending = [];
    const started = now();
    let joins = 0;
    while (now() - started < seconds * 1000) {
      const due = Math.floor(((now() - started) / 1000) * rate);
      for (; joins < due; joins += 1) {
        const client = free.shift();
        if (!client) {
          count("fail:no-free-joiner");
          continue;
        }
        const at = now();
        const room = rooms[Math.floor(Math.random() * rooms.length)];
        pending.push(new Promise((done) => {
          const timer = setTimeout(() => {
            count("fail:no-welcome-in-12s");
            settle(false);
          }, 12_000);
          const settle = async (ok) => {
            client.onWelcome = null;
            clearTimeout(timer);
            if (ok) {
              record("welcome", now() - at);
              count("joined");
              await sleep(holdMs);
            }
            if (client.ready) client.ws.send('{"type":"leave-voice-room"}');
            await sleep(250);
            free.push(client);
            done();
          };
          client.onWelcome = settle;
          count("attempted");
          client.ws.send(JSON.stringify({ type: "join-voice-room", voiceChannelId: room, transports: ["mesh", "livekit"], resume: true }));
        }));
      }
      await sleep(5);
    }
    await Promise.all(pending);
  },

  /** Read and reset this shard's numbers. */
  async collect() {
    const current = performance.eventLoopUtilization();
    const busy = performance.eventLoopUtilization(current, elu).utilization;
    elu = current;
    const out = {
      counters,
      histograms: { ...histograms },
      live: [...clients.values()].filter((c) => c.ready).length,
      busy,
    };
    counters = {};
    for (const key of Object.keys(histograms)) delete histograms[key];
    return out;
  },

  async close() {
    for (const client of clients.values()) {
      client.closing = true;
      drop(client.ws);
    }
    clients.clear();
  },
};

parentPort.on("message", async ({ id, cmd, args }) => {
  try {
    parentPort.postMessage({ id, result: await commands[cmd](args ?? {}) });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.stack ?? error) });
  }
});
