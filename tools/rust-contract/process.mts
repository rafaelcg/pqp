/** The two servers as child processes, and one plain request to either. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { fileURLToPath } from "node:url";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RUST_BIN = process.env.PQP_SERVER_BIN ?? join(REPO, "rust/target/debug/pqp-server");

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
export async function until(what: string, ms: number, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await sleep(100);
  }
}

export interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

interface Request {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export function send(port: number, one: Request): Promise<Answer> {
  return new Promise((done, fail) => {
    const { method = "GET", path, headers } = one;
    const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => {
        const flat = Object.entries(res.headers).map(([k, v]) => [k, String(v)]);
        done({
          status: res.statusCode ?? 0,
          headers: Object.fromEntries(flat),
          body: Buffer.concat(chunks),
        });
      });
    });
    req.setTimeout(20_000, () => req.destroy(new Error(`timed out: ${path}`)));
    req.on("error", fail);
    // Node leaves the length out for a DELETE, and then the body is not one.
    if (one.body && !headers?.["transfer-encoding"]) req.setHeader("content-length", Buffer.byteLength(one.body));
    req.end(one.body);
  });
}

export interface Api {
  name: string;
  port: number;
  child: ChildProcess;
  lines: string[];
  exited: Promise<number | null>;
}

export const running = new Set<Api>();
process.on("exit", () => {
  for (const api of running) api.child.kill("SIGKILL");
});

/** `env.ts` reads `.env` files; a set variable wins, even an empty one. */
export function blankedDotenv(): Record<string, string> {
  const files = [".env", "server/.env", "client/.env"].map((name) => join(REPO, name));
  const names = files
    .filter((file) => existsSync(file))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/^\s*(?:export\s+)?([A-Z_0-9]+)\s*=/gm)]);
  return Object.fromEntries(names.map((match) => [match[1]!, ""]));
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Starts it and does not wait. Killed with this script, however that ends. */
export async function launch(
  name: string,
  command: string,
  args: string[],
  env: Record<string, string>,
  port?: number,
): Promise<Api> {
  port ??= await freePort();
  const child = spawn(command, args, {
    cwd: join(REPO, "server"),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  const exited = new Promise<number | null>((done) => {
    child.on("exit", done);
    child.on("error", (error) => {
      lines.push(String(error));
      done(null);
    });
  });
  const api: Api = { name, port, child, lines, exited };
  running.add(api);
  void exited.then(() => running.delete(api));
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean)));
  }
  return api;
}

export async function start(...args: Parameters<typeof launch>): Promise<Api> {
  const api = await launch(...args);
  await until(`${api.name} to listen`, 60_000, async () => {
    if (!running.has(api)) {
      throw new Error(`${api.name} exited at boot:\n${api.lines.slice(-15).join("\n")}`);
    }
    return send(api.port, { path: "/health" }).then((answer) => answer.status === 200, () => false);
  });
  return api;
}

/** One reading of a Rust server's metrics: the sum over every series that has all of `labels`. */
export async function readMetrics(port: number) {
  const text = (await send(port, { path: "/" })).body.toString();
  return (name: string, ...labels: string[]) =>
    text
      .split("\n")
      .filter((line) => line.startsWith(name) && /^[{ ]/.test(line.slice(name.length)))
      .filter((line) => labels.every((label) => line.includes(label)))
      .reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(" ") + 1)), 0);
}

/**
 * A TCP relay to Postgres that can break for whoever is behind it. `cut` closes
 * every connection and refuses new ones; `silent` keeps them open and moves
 * nothing, which is what a lost network looks like; `slow` adds `SLOW_MS` to
 * every reply.
 */
export const SLOW_MS = 300;
export async function startRelay(target: URL) {
  const sockets = new Set<Socket>();
  let state: "up" | "cut" | "silent" | "slow" = "up";
  const server = createServer((inbound) => {
    if (state === "cut") {
      inbound.destroy();
      return;
    }
    const outbound = connect(Number(target.port || 5432), target.hostname);
    for (const [from, to] of [[inbound, outbound], [outbound, inbound]] as const) {
      sockets.add(from);
      from.on("error", () => to.destroy());
      from.on("close", () => {
        sockets.delete(from);
        // What it said last still has to arrive: asking Postgres to stop a
        // statement is one message and a goodbye.
        to.destroySoon();
      });
      if (from === outbound) {
        const late = new Transform({
          transform(chunk, _, done) {
            if (state === "slow") setTimeout(done, SLOW_MS, null, chunk);
            else done(null, chunk);
          },
        });
        from.pipe(late).pipe(to);
      } else {
        from.pipe(to);
      }
      if (state === "silent") from.pause();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as AddressInfo).port);
  return {
    url: url.toString(),
    set(next: typeof state) {
      state = next;
      for (const socket of sockets) {
        if (next === "cut") socket.destroy();
        else if (next === "silent") socket.pause();
        else socket.resume();
      }
    },
    close() {
      this.set("cut");
      server.close();
    },
  };
}

/**
 * In Node's place, a server that does what it is told at the moments a real one
 * cannot be made to hit. `act` answers a request, or closes the connection.
 */
export interface Heard {
  method: string;
  /** Which connection, and whether it had carried a request before. */
  line: number;
  again: boolean;
}
export async function startStandIn(act: (one: Heard) => "answer" | "close") {
  const heard: Heard[] = [];
  const sockets = new Set<Socket>();
  let healthy = true;
  let lines = 0;
  const listen = async (port: number) => {
    const server = createServer((socket) => {
      const line = (lines += 1);
      let [got, again] = ["", false];
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.on("data", (chunk) => {
        got += chunk.toString("latin1");
        const end = got.indexOf("\r\n\r\n");
        const length = Number(/\r\ncontent-length: (\d+)/i.exec(got)?.[1] ?? 0);
        if (end < 0 || got.length < end + 4 + length) return;
        const [method, path] = got.split(" ") as [string, string];
        got = got.slice(end + 4 + length);
        const say = (status: string) => socket.write(`HTTP/1.1 ${status}\r\nContent-Length: 2\r\n\r\nok`);
        if (path === "/health") return void say(healthy ? "200 OK" : "503 Service Unavailable");
        const one = { method, line, again };
        again = true;
        heard.push(one);
        if (act(one) === "answer") say("200 OK");
        else socket.destroy();
      });
    });
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    return server;
  };
  let server = await listen(0);
  const { port } = server.address() as AddressInfo;
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return {
    port,
    heard,
    close,
    drain: () => void (healthy = false),
    async restart() {
      const closed = new Promise((done) => server.once("close", done));
      close();
      await closed;
      server = await listen(port);
    },
  };
}
