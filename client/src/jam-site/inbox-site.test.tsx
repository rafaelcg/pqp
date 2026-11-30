// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setJamSiteMarker } from "@/lib/jam-intent";
import { JAM_SIGNED_IN_KEY, JAM_SITE_TOKEN_COOKIE, JAM_SITE_TOKEN_KEY } from "@/lib/jam-signed-in";
import { loadJamLocale } from "@/lib/i18n/jam-site";
import { AskProvider } from "./auth-sheet";
import { InboxProvider } from "./inbox-context";
import { InboxLineCard, SongInboxNotice } from "./inbox-ui";
import { MinePage } from "./mine";
import { Header } from "./shell";

/**
 * The site's inbox, drawn: the badge in the header, the line on the home, "Tuas músicas", a song the
 * person started. The API is a stub that answers what the real one answers
 * (`server/src/api/jam-site-inbox.test.ts` pins that side on a real Postgres).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SONG = "11111111-1111-4111-8111-111111111111";
const OTHER_SONG = "22222222-2222-4222-8222-222222222222";
const TOKEN = "jst1.eyJ1IjoieCIsImUiOjk5OTk5OTk5OTk5OTl9.c2ln";

beforeAll(async () => {
  await loadJamLocale("pt-BR");
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const fetched: Array<{ url: string; authorization: string | null }> = [];

function reply(status: number, body: unknown = {}) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    fetched.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
}

const inbox = (patch: Record<string, unknown> = {}) => ({
  waiting: [],
  songs: [],
  sent: [],
  answers: [],
  ...patch,
});

beforeEach(() => {
  fetched.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jam");
  localStorage.setItem(JAM_SIGNED_IN_KEY, JSON.stringify({ value: "1.Rafael", at: Date.now() }));
  localStorage.setItem(JAM_SITE_TOKEN_KEY, JSON.stringify({ token: TOKEN, until: Date.now() + 60_000 }));
});
afterEach(() => {
  setJamSiteMarker(false);
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

async function mount(stub: ReturnType<typeof reply>, enabled = true, children?: React.ReactNode) {
  vi.stubGlobal("fetch", stub);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AskProvider>
        <InboxProvider enabled={enabled}>
          <Header />
          {children ?? <InboxLineCard />}
        </InboxProvider>
      </AskProvider>,
    );
  });
  await act(async () => undefined);
}

const text = (selector: string) => host!.querySelector(selector)?.textContent ?? null;
const openMenu = () => act(() => host!.querySelector<HTMLButtonElement>("[data-jam-account-menu]")!.click());

describe("with a part waiting on a song of the signed-in person", () => {
  const waiting = inbox({
    waiting: [{ songId: SONG, title: "Fim de tarde", count: 1, instruments: ["vocals"], from: "Bruna", at: "2026-11-29T10:00:00.000Z" }],
  });

  it("draws the badge, the line, and sends Ouvir to the app's Jam view for that song", async () => {
    await mount(reply(200, waiting));
    expect(fetched[0]).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    expect(fetched[0]!.url).toContain("/api/jam-site/inbox");
    expect(text("[data-jam-badge]")).toBe("1");
    expect(host!.querySelector("[data-jam-account]")?.getAttribute("aria-label")).toBe("Tuas músicas, 1 novidade");
    expect(text("[data-jam-inbox-text]")).toBe('Bruna mandou uma parte de voz pra "Fim de tarde".');
    const cta = host!.querySelector<HTMLAnchorElement>("[data-jam-inbox-cta]")!;
    expect(cta.textContent).toBe("Ouvir");
    expect(cta.getAttribute("href")).toBe(`/app?jam=${SONG}`);
    // The chip is an account menu, and its "Tuas músicas" is the site's own page, not the app's.
    openMenu();
    expect(host!.querySelector("[data-jam-menu-mine]")?.getAttribute("href")).toBe("/jam?mine=1");
  });

  it("closing the line keeps it closed, and the badge still counts what waits", async () => {
    await mount(reply(200, waiting));
    act(() => host!.querySelector<HTMLButtonElement>("[data-jam-inbox-close]")!.click());
    expect(host!.querySelector("[data-jam-inbox-line]")).toBeNull();
    expect(text("[data-jam-badge]")).toBe("1");
  });

  it("says how many for several parts and goes to the list", async () => {
    const many = inbox({
      waiting: [
        { songId: SONG, title: "Fim de tarde", count: 2, instruments: ["bass", "vocals"], from: "Bruna", at: "2026-11-29T10:00:00.000Z" },
        { songId: OTHER_SONG, title: "Outra", count: 1, instruments: ["keys"], from: "Caio", at: "2026-11-29T11:00:00.000Z" },
      ],
    });
    await mount(reply(200, many));
    expect(text("[data-jam-badge]")).toBe("3");
    expect(text("[data-jam-inbox-text]")).toBe("3 partes esperando tua resposta.");
    expect(host!.querySelector("[data-jam-inbox-cta]")?.getAttribute("href")).toBe("/jam?mine=1");
  });
});

describe("with the answer to a part the person sent", () => {
  const answered = inbox({
    answers: [{ id: "33333333-3333-4333-8333-333333333333", kind: "accepted", songId: SONG, title: "Fim de tarde", instruments: ["bass"], by: "Rafael", at: "2026-11-29T11:00:00.000Z" }],
    sent: [{ trackId: "44444444-4444-4444-8444-444444444444", songId: SONG, title: "Fim de tarde", instrument: "bass", state: "in", startedBy: "Rafael Silva", sentAt: "2026-11-29T10:00:00.000Z", answeredAt: null }],
  });

  it("says it was accepted, on the site, and sends Ouvir to the song's page here", async () => {
    await mount(reply(200, answered));
    expect(text("[data-jam-inbox-text]")).toBe('Rafael aceitou tua parte de baixo em "Fim de tarde".');
    expect(host!.querySelector("[data-jam-inbox-cta]")?.getAttribute("href")).toBe(`/jam/m/${SONG}`);
    expect(text("[data-jam-badge]")).toBe("1");
  });

  it("says plainly when it was not used, and still counts as news until seen", async () => {
    await mount(
      reply(200, inbox({ answers: [{ id: "55555555-5555-4555-8555-555555555555", kind: "refused", songId: SONG, title: "Fim de tarde", instruments: ["drums"], by: "Rafael", at: "2026-11-29T11:00:00.000Z" }] })),
    );
    expect(text("[data-jam-inbox-text]")).toBe('Tua parte de bateria não entrou em "Fim de tarde" desta vez.');
  });

  it("the song page says where the part stands", async () => {
    await mount(reply(200, answered), true, <SongInboxNotice songId={SONG} />);
    expect(text('[data-jam-song-sent="in"]')).toBe("Tua parte de baixo entrou nessa música.");
    expect(host!.querySelector("[data-jam-song-waiting]")).toBeNull();
  });
});

describe("a song the person started", () => {
  it("offers the way to hear and answer the parts waiting on it, and nothing on another song", async () => {
    const stub = reply(
      200,
      inbox({ waiting: [{ songId: SONG, title: "Fim de tarde", count: 2, instruments: ["bass", "vocals"], from: "Bruna", at: "2026-11-29T10:00:00.000Z" }] }),
    );
    await mount(stub, true, (
      <>
        <SongInboxNotice songId={SONG} />
        <div data-other="">
          <SongInboxNotice songId={OTHER_SONG} />
        </div>
      </>
    ));
    expect(text("[data-jam-song-waiting]")).toContain("2 partes esperando tua resposta");
    expect(host!.querySelector<HTMLAnchorElement>("[data-jam-respond]")?.getAttribute("href")).toBe(`/app?jam=${SONG}`);
    expect(host!.querySelector("[data-other] [data-jam-song-inbox]")).toBeNull();
  });
});

describe("the site as it was", () => {
  it("draws nothing and asks nothing with the flag off, and the chip is the app's own", async () => {
    await mount(reply(200, inbox()), false);
    expect(fetched).toEqual([]);
    expect(host!.querySelector("[data-jam-badge]")).toBeNull();
    expect(host!.querySelector("[data-jam-account]")?.getAttribute("href")).toBe("/app?jam=mine");
  });

  it("asks nothing without a token, and Tuas músicas stays the app's", async () => {
    localStorage.removeItem(JAM_SITE_TOKEN_KEY);
    await mount(reply(200, inbox()));
    expect(fetched).toEqual([]);
    openMenu();
    expect(host!.querySelector("[data-jam-menu-mine]")?.getAttribute("href")).toBe("/app?jam=mine");
  });

  it("a 200 that is not the shape is an error to retry, never an empty inbox", async () => {
    await mount(reply(200, {}), true, <MinePage />);
    expect(host!.querySelector("[data-jam-mine='error']")).not.toBeNull();
    expect(host!.querySelector("[data-jam-mine-empty]")).toBeNull();
  });

  it("a dead token (401) is nothing, not an error: no badge, no line, the app's chip", async () => {
    await mount(reply(401, { error: "Unauthorized" }));
    expect(host!.querySelector("[data-jam-badge]")).toBeNull();
    expect(host!.querySelector("[data-jam-inbox-line]")).toBeNull();
    openMenu();
    expect(host!.querySelector("[data-jam-menu-mine]")?.getAttribute("href")).toBe("/app?jam=mine");
  });

  it("a signed-out visitor is never asked, and Entrar is a Jam link when the inbox is on", async () => {
    localStorage.removeItem(JAM_SIGNED_IN_KEY);
    setJamSiteMarker(true);
    await mount(reply(200, inbox()));
    expect(fetched).toEqual([]);
    const entrar = host!.querySelector<HTMLAnchorElement>("[data-jam-signin]")!;
    expect(entrar.getAttribute("href")).toMatch(/^\/app\?jam=mine&ref=jam&site=jam/);
  });
});

describe("Tuas músicas on the site", () => {
  const full = inbox({
    waiting: [{ songId: SONG, title: "Fim de tarde", count: 1, instruments: ["vocals"], from: "Bruna", at: "2026-11-29T10:00:00.000Z" }],
    songs: [
      { songId: SONG, title: "Fim de tarde", coverUrl: null, parts: 2, plays: 12, status: "live", publishedAt: "2026-11-28T10:00:00.000Z" },
      { songId: OTHER_SONG, title: "Ainda em análise", coverUrl: null, parts: 1, plays: 0, status: "review", publishedAt: "2026-11-28T10:00:00.000Z" },
    ],
    sent: [
      { trackId: "44444444-4444-4444-8444-444444444444", songId: "99999999-9999-4999-8999-999999999999", title: "Madrugada", instrument: "bass", state: "waiting", startedBy: "Caio Mendes", sentAt: "2026-11-29T10:00:00.000Z", answeredAt: null },
      { trackId: "66666666-6666-4666-8666-666666666666", songId: "88888888-8888-4888-8888-888888888888", title: "Sol", instrument: "keys", state: "refused", startedBy: null, sentAt: "2026-11-27T10:00:00.000Z", answeredAt: "2026-11-28T10:00:00.000Z" },
    ],
    answers: [{ id: "33333333-3333-4333-8333-333333333333", kind: "refused", songId: "88888888-8888-4888-8888-888888888888", title: "Sol", instruments: ["keys"], by: null, at: "2026-11-28T10:00:00.000Z" }],
  });

  it("lists what waits, the songs and the parts sent, each in plain words, with the site's own links", async () => {
    await mount(reply(200, full), true, <MinePage />);
    expect(text("h1")).toBe("Tuas músicas");
    expect(host!.querySelector("[data-jam-mine-section='waiting']")?.textContent).toContain("Bruna mandou voz");
    expect(host!.querySelector<HTMLAnchorElement>("[data-jam-respond]")?.getAttribute("href")).toBe(`/app?jam=${SONG}`);
    // A live song links to its page on the site; one under review has no page yet.
    expect(host!.querySelector(`a[data-jam-mine-song="${SONG}"]`)?.getAttribute("href")).toBe(`/jam/m/${SONG}`);
    expect(host!.querySelector(`div[data-jam-mine-song="${OTHER_SONG}"]`)?.textContent).toContain("Em análise, ainda não tá no ar");
    const states = [...host!.querySelectorAll("[data-jam-part-state]")].map((one) => one.textContent);
    expect(states).toEqual(["Esperando Caio", "Não entrou desta vez"]);
    // Nothing in it is the chat app.
    expect(host!.textContent).not.toMatch(/servidor|canal|QG|Baú|Amigos|Discord/i);
  });

  it("opening it is what marks the answers as seen: the badge drops to what still waits", async () => {
    await mount(reply(200, full), true, <MinePage />);
    expect(host!.querySelector("[data-jam-badge]")?.textContent).toBe("1");
    expect(JSON.parse(localStorage.getItem("pqp:jam-site-seen") ?? "[]")).toHaveLength(1);
  });

  it("an empty one says so and offers a start", async () => {
    await mount(reply(200, inbox()), true, <MinePage />);
    expect(host!.querySelector("[data-jam-mine-empty]")?.textContent).toContain("Ainda não tem nada aqui.");
  });

  it("without a token it offers to sign in, with Tuas músicas as where to come back to", async () => {
    localStorage.removeItem(JAM_SITE_TOKEN_KEY);
    setJamSiteMarker(true);
    await mount(reply(200, inbox()), true, <MinePage />);
    const entrar = host!.querySelector<HTMLAnchorElement>("[data-jam-mine='off'] [data-jam-signin]")!;
    expect(entrar.getAttribute("href")).toMatch(/^\/app\?jam=mine&ref=jam&site=jam/);
  });
});

describe("Sair, from the site", () => {
  it("is in the account menu, and leaving ends the token, takes every local copy and goes to the app to sign out there", async () => {
    document.cookie = `${JAM_SITE_TOKEN_COOKIE}=${TOKEN}; Path=/`;
    const assigned: string[] = [];
    const location = { ...window.location, assign: (href: string) => void assigned.push(href) };
    vi.stubGlobal("location", location);
    const stub = reply(200, inbox());
    await mount(stub);
    expect(host!.querySelector("[data-jam-menu]")).toBeNull();
    openMenu();
    const out = host!.querySelector<HTMLButtonElement>("[data-jam-signout]")!;
    expect(out.textContent).toBe("Sair");
    act(() => out.click());
    // The token that proves who is leaving ends every token, in a request that outlives the page.
    const signout = fetched.find((one) => one.url.includes("/api/jam-site/signout"));
    expect(signout).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    expect(stub.mock.calls.find(([url]) => String(url).includes("/signout"))?.[1]).toMatchObject({ method: "POST", keepalive: true });
    // Nothing of the session is left on the site: hint, token, storage.
    expect(localStorage.getItem(JAM_SIGNED_IN_KEY)).toBeNull();
    expect(localStorage.getItem(JAM_SITE_TOKEN_KEY)).toBeNull();
    expect(document.cookie).not.toContain(JAM_SITE_TOKEN_COOKIE);
    // And the app's origin signs the account out and sends the person back.
    expect(assigned).toEqual(["/app?jamout=1"]);
  });

  it("is not there with the flag off: the chip is the link it always was", async () => {
    await mount(reply(200, inbox()), false);
    expect(host!.querySelector("[data-jam-account-menu]")).toBeNull();
    expect(host!.querySelector("[data-jam-signout]")).toBeNull();
  });

  it("the menu closes on Escape", async () => {
    await mount(reply(200, inbox()));
    openMenu();
    expect(host!.querySelector("[data-jam-menu]")).not.toBeNull();
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(host!.querySelector("[data-jam-menu]")).toBeNull();
  });
});

describe("a song that went off the air", () => {
  it("is said plainly, with no link to a page that is not there, and the line can still be closed", async () => {
    await mount(
      reply(
        200,
        inbox({
          answers: [{ id: "33333333-3333-4333-8333-333333333333", kind: "accepted", songId: SONG, title: "Fim de tarde", instruments: ["bass"], by: "Rafael", at: "2026-11-29T11:00:00.000Z", live: false }],
        }),
      ),
    );
    expect(text("[data-jam-inbox-text]")).toBe('"Fim de tarde" saiu do ar.');
    expect(host!.querySelector("[data-jam-inbox-cta]")).toBeNull();
    act(() => host!.querySelector<HTMLButtonElement>("[data-jam-inbox-close]")!.click());
    expect(host!.querySelector("[data-jam-inbox-line]")).toBeNull();
  });
});
