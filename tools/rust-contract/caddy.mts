/** The Caddyfile production runs, with the names and ports of this laptop. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "./process.mts";

export interface CaddyPorts {
  nodes: number[];
  rust: number;
  https: number;
  metrics: number;
  admin: number;
}

/** Writes it into `dir` and returns its path. Certificates are read from `dir/certs`. */
export function writeCaddyfile(dir: string, ports: CaddyPorts): string {
  let text = readFileSync(join(REPO, "tools/api-host/Caddyfile"), "utf8");
  const swap = (from: string, to: string) => {
    if (!text.includes(from)) throw new Error(`the Caddyfile has no "${from}" any more`);
    text = text.replaceAll(from, to);
  };
  swap("api-a:3001 api-b:3001", ports.nodes.map((port) => `127.0.0.1:${port}`).join(" "));
  swap("api-rust:3001", `127.0.0.1:${ports.rust}`);
  swap("\napi.pqp.gg {", `\nhttps://api.pqp.gg:${ports.https} {`);
  swap("http://:2020", `http://127.0.0.1:${ports.metrics}`);
  swap("/etc/caddy/", `${dir}/`);
  // This laptop plays Cloudflare, so its word about the viewer is believed.
  swap("trusted_proxies static \\\n", "trusted_proxies static \\\n 127.0.0.1/32 \\\n");
  swap("\n{\n\tservers {", `\n{\n\tadmin 127.0.0.1:${ports.admin}\n\tauto_https disable_redirects\n\tservers {`);
  const path = join(dir, "Caddyfile");
  writeFileSync(path, text);
  return path;
}

export function makeCertificate(dir: string): void {
  mkdirSync(join(dir, "certs"), { recursive: true });
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=api.pqp.gg",
      "-addext", "subjectAltName=DNS:api.pqp.gg",
      "-keyout", join(dir, "certs/origin.key"), "-out", join(dir, "certs/origin.pem")],
    { stdio: "ignore" },
  );
}
