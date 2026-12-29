import { describe, expect, it } from "vitest";
import { reuseEqual } from "./reuse-equal";

describe("reuseEqual", () => {
  it("keeps the old identity when the content is the same", () => {
    const people = ["a", "b"];
    expect(reuseEqual(people, ["a", "b"])).toBe(people);
    const volumes = { a: 1 };
    expect(reuseEqual(volumes, { a: 1 })).toBe(volumes);
  });

  it("hands over the new one when anything differs", () => {
    expect(reuseEqual(["a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(reuseEqual(["a", "b"], ["a"])).toEqual(["a"]);
    expect(reuseEqual<Record<string, number>>({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
    expect(reuseEqual<Record<string, unknown>>({ a: undefined }, { b: undefined })).toEqual({
      b: undefined,
    });
    expect(reuseEqual<string[] | null>(["a"], null)).toBeNull();
  });

  it("keeps the untouched branches of a list that did change", () => {
    const before = { room: [{ id: "a", muted: false }], other: [{ id: "b", muted: false }] };
    const after = reuseEqual(
      before,
      { room: [{ id: "a", muted: true }], other: [{ id: "b", muted: false }] },
      3,
    );
    expect(after.room[0]).toEqual({ id: "a", muted: true });
    expect(after.other).toBe(before.other);
  });

  it("compares anything that is not a plain record by identity", () => {
    class Stream {}
    const one = { stream: new Stream() };
    const two = { stream: new Stream() };
    expect(reuseEqual(one, two, 5).stream).toBe(two.stream);
  });
});
