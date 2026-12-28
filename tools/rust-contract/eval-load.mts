/**
 * The load of `eval.mts`, in a thread of its own.
 *
 * Plain sockets instead of `node:http`, which would spend more on a request
 * than the servers do and end up measuring itself. Every answer is compared
 * with the one expected, byte for byte.
 */
import { connect, type Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { connect as connectTls } from "node:tls";
import { parentPort, Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

export interface Load {
  port: number;
  tls: boolean;
  connections: number;
  ms: number;
  /** Requests a second, whatever the server does. Absent: each connection asks again at once. */
  rate?: number;
  asks: { request: string; status: number; body: string }[];
}
export interface Loaded {
  took: number[];
  wrong: number;
  firstWrong: string | null;
  /** The share of one core this thread used. */
  busy: number;
}

const HEAD_END = Buffer.from("\r\n\r\n");

/** One connection, one request at a time. */
class Line {
  private got: Buffer = Buffer.alloc(0);
  private done: ((status: number, body: Buffer) => void) | null = null;
  readonly socket: Socket;
  constructor(load: Load, lost: (error: Error) => void) {
    const to = { host: "127.0.0.1", port: load.port };
    this.socket = load.tls
      ? connectTls({ ...to, servername: "api.pqp.gg", rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] })
      : connect(to);
    this.socket.setNoDelay(true);
    this.socket.on("error", lost);
    // Asking on a connection that the server closed is no error, only silence.
    this.socket.on("close", () => lost(new Error("the server closed a connection")));
    this.socket.on("data", (chunk) => {
      this.got = this.got.length > 0 ? Buffer.concat([this.got, chunk]) : chunk;
      const end = this.got.indexOf(HEAD_END);
      if (end < 0) return;
      const head = this.got.toString("latin1", 0, end);
      const length = /\r\ncontent-length: (\d+)/i.exec(head);
      if (!length) return lost(new Error(`an answer without a length: ${head.slice(0, 200)}`));
      const total = end + 4 + Number(length[1]);
      if (this.got.length < total) return;
      const body = this.got.subarray(end + 4, total);
      const done = this.done!;
      this.got = this.got.subarray(total);
      done(Number(head.slice(9, 12)), body);
    });
  }
  ask(request: Buffer, done: (status: number, body: Buffer) => void): void {
    this.done = done;
    this.socket.write(request);
  }
}

async function run(load: Load): Promise<Loaded> {
  const asks = load.asks.map((one) => ({
    request: Buffer.from(one.request),
    status: one.status,
    body: Buffer.from(one.body),
  }));
  let lost: (error: Error) => void = () => {};
  const broken = new Promise<never>((_, fail) => (lost = fail));
  const lines = Array.from({ length: load.connections }, () => new Line(load, (error) => lost(error)));
  await Promise.race([
    broken,
    Promise.all(
      lines.map((line) => new Promise((open) => line.socket.once(load.tls ? "secureConnect" : "connect", open))),
    ),
  ]);

  const took: number[] = [];
  let wrong = 0;
  let firstWrong: string | null = null;
  // Each round of the list starts somewhere else, so that the callers mix.
  let turn = Math.floor(Math.random() * asks.length);
  const send = (line: Line, since: number, then: () => void) => {
    const one = asks[(turn = (turn + 1) % asks.length)]!;
    line.ask(one.request, (status, body) => {
      took.push(performance.now() - since);
      if (status !== one.status || !body.equals(one.body)) {
        wrong += 1;
        firstWrong ??= `${one.request.toString().split("\r\n")[0]}: ${status} ${body.toString().slice(0, 100)}`;
      }
      then();
    });
  };

  const before = performance.eventLoopUtilization();
  const began = performance.now();
  const until = began + load.ms;
  const finished = load.rate
    ? // Timed from when it was due: a server that stalls does not get to hide
      // the requests that had to wait for it.
      new Promise<void>((done) => {
        const free = [...lines];
        const every = 1_000 / load.rate!;
        const total = Math.floor(load.ms / every);
        let next = 0;
        let answered = 0;
        const step = () => {
          const now = performance.now();
          while (next < total && free.length > 0 && began + next * every <= now) {
            // In turn: a server closes one that has been idle for some seconds.
            const line = free.shift()!;
            send(line, began + next * every, () => {
              free.push(line);
              answered += 1;
              if (answered === total) done();
            });
            next += 1;
          }
          if (answered < total) setImmediate(step);
        };
        step();
      })
    : Promise.all(
        lines.map(
          (line) =>
            new Promise<void>((done) => {
              const again = () => (performance.now() < until ? send(line, performance.now(), again) : done());
              again();
            }),
        ),
      );
  await Promise.race([broken, finished]);
  const busy = performance.eventLoopUtilization(before).utilization;
  for (const line of lines) line.socket.destroy();
  return { took, wrong, firstWrong, busy: load.rate ? 0 : busy };
}

parentPort?.on("message", (load: Load) => {
  run(load).then(
    (value) => parentPort!.postMessage({ value }),
    (error: Error) => parentPort!.postMessage({ error: error.message }),
  );
});

const THREADS = 4;
let workers: Worker[] = [];

/** Runs it on up to four threads and puts the pieces together. */
export async function drive(load: Load): Promise<Loaded> {
  if (workers.length === 0) {
    workers = Array.from({ length: THREADS }, () => new Worker(fileURLToPath(import.meta.url)));
    for (const worker of workers) worker.unref();
  }
  // A paced load has one clock, so one thread.
  const threads = load.rate ? 1 : Math.min(THREADS, load.connections);
  const parts = await Promise.all(
    workers.slice(0, threads).map(
      (worker) =>
        new Promise<Loaded>((done, fail) => {
          worker.once("message", (answer: { value?: Loaded; error?: string }) =>
            answer.value ? done(answer.value) : fail(new Error(answer.error)),
          );
          worker.postMessage({ ...load, connections: load.connections / threads });
        }),
    ),
  );
  return {
    took: parts.flatMap((part) => part.took),
    wrong: parts.reduce((sum, part) => sum + part.wrong, 0),
    firstWrong: parts.find((part) => part.firstWrong)?.firstWrong ?? null,
    busy: Math.max(...parts.map((part) => part.busy)),
  };
}
