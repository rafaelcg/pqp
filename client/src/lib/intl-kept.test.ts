import { afterEach, describe, expect, it, vi } from "vitest";
import { compareNames, formatDate } from "./intl-kept";
import { formatDayLabel, formatFullTimestamp, formatRecency, formatTime } from "./utils";

const NAMES = [
  "ana", "Ana", "Âna", "ANA 2", "ana 10", "Zé 🔥", "zé", "João", "joao", "", " ",
  "✨mari", "_dark_", "Ñandú", "nandu", "123", "Øyvind", "李", "Иван", "a-b", "ab",
];

describe("compareNames", () => {
  it("answers what localeCompare with the same options answers, for every pair", () => {
    for (const a of NAMES) {
      for (const b of NAMES) {
        expect(Math.sign(compareNames(a, b)), `${a} / ${b}`).toBe(
          Math.sign(a.localeCompare(b, undefined, { sensitivity: "base" })),
        );
      }
    }
  });
});

describe("the date helpers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("answer what the date's own methods answer", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T15:00:00Z"));
    const stamps = ["2026-12-25T03:04:05Z", "2026-07-01T23:59:59Z", "2024-02-29T12:00:00Z"];
    for (const tag of ["pt-BR", "en", "es-MX"]) {
      for (const iso of stamps) {
        const date = new Date(iso);
        const age = Date.now() - date.getTime();
        const thisYear = date.getFullYear() === new Date().getFullYear();
        expect(formatTime(iso, tag)).toBe(
          date.toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" }),
        );
        expect(formatFullTimestamp(iso, tag)).toBe(
          date.toLocaleString(tag, { dateStyle: "medium", timeStyle: "short" }),
        );
        const week = age < 6 * 86_400_000;
        expect(formatDayLabel(iso, tag)).toBe(
          date.toLocaleDateString(tag, {
            weekday: week ? "long" : undefined,
            month: "short",
            day: "numeric",
            year: thisYear ? undefined : "numeric",
          }),
        );
        expect(formatRecency(iso, tag)).toBe(
          week
            ? date.toLocaleDateString(tag, { weekday: "short" })
            : date.toLocaleDateString(tag, {
                day: "numeric",
                month: "short",
                year: thisYear ? undefined : "2-digit",
              }),
        );
      }
    }
  });

  it("a date that is not one reads as it always did, and does not throw", () => {
    expect(formatTime("nope", "en")).toBe(new Date("nope").toLocaleTimeString("en"));
    expect(formatFullTimestamp("nope", "en")).toBe("Invalid Date");
  });

  it("builds a formatter once, and again when the computer changes time zone", () => {
    const Real = Intl.DateTimeFormat;
    let built = 0;
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (
      ...args: ConstructorParameters<typeof Real>
    ) {
      built += 1;
      return new Real(...args);
    } as never);
    const offset = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(180);
    const show = () => formatDate(new Date(0), "en", "test-kind", { hour: "2-digit" });
    show();
    show();
    expect(built).toBe(1);
    offset.mockReturnValue(-60);
    show();
    expect(built).toBe(2);
  });
});
