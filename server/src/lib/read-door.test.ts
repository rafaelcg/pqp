import type { IncomingMessage } from "node:http";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { READ_DOOR_HEADER } from "@pqp/shared";
import { corsHeaders } from "./http.js";
import { openReadDoor } from "./read-door.js";

const ask = (over: Partial<{ method: string; url: string; headers: Record<string, string> }> = {}) => {
  const req = {
    method: "POST",
    url: "/api/read",
    headers: { authorization: "Bearer t", "x-pqp-read": "/api/channels/a/messages?limit=50" },
    ...over,
  } as unknown as IncomingMessage;
  openReadDoor(req);
  return `${req.method} ${req.url}`;
};

describe("the one address for signed-in reads", () => {
  it("becomes the GET it stands for, query and all", () => {
    expect(ask()).toBe("GET /api/channels/a/messages?limit=50");
  });

  it("carries the read cursor, and no other write", () => {
    const write = (path: string) => ask({ headers: { authorization: "Bearer t", "x-pqp-read": `POST ${path}` } });
    expect(write("/api/channels/0b9c1c1e-aaaa/read")).toBe("POST /api/channels/0b9c1c1e-aaaa/read");
    for (const path of ["/api/servers", "/api/channels/a/messages", "/api/channels/a/read?x", "/api/channels/../read"]) {
      expect(write(path)).toBe("POST /api/read");
    }
  });

  it("opens for nothing else", () => {
    const closed = "POST /api/read";
    expect(ask({ headers: { "x-pqp-read": "/api/me" } })).toBe(closed); // signed out
    expect(ask({ headers: { authorization: "Bearer t" } })).toBe(closed);
    for (const path of ["/health", "/api/admin/metrics", "/api/me/../admin/metrics", "/api/../health", "/api/me/%2e%2e/admin/metrics", "https://elsewhere.example/api/me", "//elsewhere.example/api/", `/api/${"a".repeat(2048)}`]) {
      expect(ask({ headers: { authorization: "Bearer t", "x-pqp-read": path } })).toBe(closed);
    }
    expect(ask({ method: "DELETE" })).toBe("DELETE /api/read");
    expect(ask({ url: "/api/channels/a/messages" })).toBe("POST /api/channels/a/messages");
  });

  it("is a header the browser is allowed to send", () => {
    const allowed = corsHeaders({ headers: {} } as IncomingMessage)["Access-Control-Allow-Headers"];
    expect(allowed).toContain(READ_DOOR_HEADER);
  });

  it("opens before anything has read the address", () => {
    const entry = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
    const opened = entry.indexOf("openReadDoor(req);");
    expect(opened).toBeGreaterThan(0);
    expect(opened).toBeLessThan(entry.indexOf("req.url ??"));
  });
});
