import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The member list, the status poll's lighter copy of it and the status poll's
 * shared answer are three cache entries. Dropping one and not the others would
 * let `/members` and `/members/status` answer from two memberships. So there is
 * one place that drops them, `invalidateServerMemberList`, and it drops all. This reads the
 * source to keep it that way: a new way of clearing the list fails here.
 */
const SRC = fileURLToPath(new URL("..", import.meta.url));

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
  .map((path) => ({
    path: relative(SRC, join(SRC, path)),
    // Comments may name anything; only code is checked. Whole lines only: a
    // string holding a comment opener must not swallow the code after it.
    code: readFileSync(join(SRC, path), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
      .join("\n"),
  }));

const linesWith = (pattern: RegExp) =>
  sources.flatMap(({ path, code }) =>
    code
      .split("\n")
      .filter((line) => pattern.test(line))
      .map((line) => `${path}: ${line.trim()}`),
  );

describe("the member caches are dropped together", () => {
  it("names each key in one function only", () => {
    expect(linesWith(/members:server:|member-presence:server:|member-status:server:/)).toEqual([
      "services/users.ts: return `members:server:${serverId}`;",
      "services/users.ts: return `member-presence:server:${serverId}`;",
      "services/users.ts: return `member-status:server:${serverId}`;",
    ]);
  });

  it("drops them in invalidateServerMemberList and nowhere else", () => {
    expect(linesWith(/invalidate\w*\(.*member(List|Presence|Status)CacheKey/)).toEqual([
      "services/users.ts: invalidateReadCacheExact(memberListCacheKey(serverId));",
      "services/users.ts: invalidateReadCacheExact(memberPresenceCacheKey(serverId));",
      "services/users.ts: invalidateReadCacheExact(memberStatusCacheKey(serverId));",
    ]);
    const users = sources.find((s) => s.path === "services/users.ts")!.code;
    const body = /export function invalidateServerMemberList\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(
      users,
    )![1]!;
    expect(body).toContain("memberListCacheKey(serverId)");
    expect(body).toContain("memberPresenceCacheKey(serverId)");
    expect(body).toContain("memberStatusCacheKey(serverId)");
  });

  it("is not bypassed by a prefix clear", () => {
    expect(linesWith(/invalidate\w*\(\s*["'`]member/)).toEqual([]);
  });
});
