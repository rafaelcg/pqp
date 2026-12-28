/**
 * A TCP proxy in front of Postgres that can be turned into a black hole.
 *
 * What a network partition looks like from the API box, which is what the
 * 2026-09-23 blip was (Vultr managed Postgres unreachable, not refusing):
 *  - bytes on connections that are already open go nowhere, and no error
 *    arrives either, so a query in flight hangs until a client timer fires;
 *  - a new connection attempt gets no answer at all.
 *
 * So while the hole is open this proxy accepts sockets and says nothing, and
 * drops every byte in both directions. When it closes, every connection that
 * lived through the hole is destroyed (their streams have lost bytes and can
 * never be trusted again, the same as a TCP connection that timed out), and
 * new ones are proxied normally.
 *
 * `setDelay(ms)` is the other fault: a database that answers, late. Every
 * chunk is held that long in each direction, in order, on connections old and
 * new, so one query costs at least twice the delay and a transaction pays it
 * per statement. Nothing is lost and nothing is closed.
 */
import net from "node:net";

export function startBlackholeProxy({ listenPort, targetHost, targetPort }) {
  let holeOpen = false;
  let delayMs = 0;
  const live = new Set();
  const tainted = new Set();

  function relay(from, to) {
    // When the last held chunk is due: a chunk that arrives after the delay
    // was lowered must still not overtake one that is waiting.
    let lastDueAt = 0;
    from.on("data", (chunk) => {
      if (holeOpen) return;
      const now = performance.now();
      const dueAt = Math.max(now + delayMs, lastDueAt);
      if (dueAt <= now) {
        to.write(chunk);
        return;
      }
      lastDueAt = dueAt;
      setTimeout(() => {
        if (!holeOpen && !to.destroyed) to.write(chunk);
      }, dueAt - now);
    });
  }

  const server = net.createServer((client) => {
    const entry = { client, upstream: null };
    live.add(entry);
    const cleanup = () => {
      live.delete(entry);
      tainted.delete(entry);
      client.destroy();
      entry.upstream?.destroy();
    };
    client.on("error", cleanup);
    client.on("close", cleanup);
    if (holeOpen) {
      // Accepted, never answered: a SYN into the void, as far as pg can tell.
      tainted.add(entry);
      client.on("data", () => {});
      return;
    }
    const upstream = net.connect(targetPort, targetHost);
    entry.upstream = upstream;
    upstream.on("error", cleanup);
    upstream.on("close", cleanup);
    relay(client, upstream);
    relay(upstream, client);
  });

  return new Promise((resolve) => {
    server.listen(listenPort, "127.0.0.1", () => {
      resolve({
        open() {
          holeOpen = true;
          for (const entry of live) tainted.add(entry);
        },
        close() {
          holeOpen = false;
          for (const entry of tainted) {
            entry.client.destroy();
            entry.upstream?.destroy();
          }
          tainted.clear();
        },
        isOpen: () => holeOpen,
        setDelay(ms) {
          delayMs = ms;
        },
        stop: () =>
          new Promise((done) => {
            for (const entry of live) {
              entry.client.destroy();
              entry.upstream?.destroy();
            }
            server.close(() => done());
          }),
      });
    });
  });
}
