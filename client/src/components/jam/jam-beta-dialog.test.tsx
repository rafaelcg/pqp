// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import type { JamBetaEntry, JamBetaState } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jam beta popup, end to end in a DOM: the two questions, what the fourth
 * lane of the strip does as they are answered, who is asked the second one,
 * what is sent, and the confirmation (`components/jam/jam-beta-dialog.tsx`).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));

const store = await import("@/lib/jam-beta");
const { JamBetaDialog } = await import("./jam-beta-dialog");

const GARAGEM = { id: "11111111-1111-4111-8111-111111111111", name: "Garagem" };
const SESSAO = { id: "22222222-2222-4222-8222-222222222222", name: "Sessão" };

function state(patch: Partial<JamBetaState> = {}): JamBetaState {
  return { enabled: true, entry: null, servers: [], inBetaServer: false, ...patch };
}

function entry(patch: Partial<JamBetaEntry> = {}): JamBetaEntry {
  return {
    kind: "interest",
    instruments: ["bass"],
    serverId: null,
    serverName: null,
    ref: null,
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    ...patch,
  };
}

/** GET answers `answer`; POST echoes the row the server would file. */
function serve(answer: JamBetaState, post?: (body: Record<string, unknown>) => unknown) {
  apiFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (post) {
        return post(body);
      }
      const server = answer.servers.find((one) => one.id === body.serverId);
      return {
        entry: entry({
          kind: server ? "request" : "interest",
          instruments: body.instruments as JamBetaEntry["instruments"],
          serverId: server?.id ?? null,
          serverName: server?.name ?? null,
          ref: (body.ref as string | null) ?? null,
        }),
      };
    }
    return answer;
  });
}

let root: Root | null = null;
let host: HTMLElement;
const closes = vi.fn();

async function open(props: { openServerId?: string | null; refTag?: string | null } = {}) {
  await act(async () => {
    root = createRoot(host);
    root.render(
      <JamBetaDialog open onClose={closes} openServerId={props.openServerId ?? null} refTag={props.refTag ?? "jam-card"} />,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const view = () => document.querySelector("[data-jam-beta-dialog]")?.getAttribute("data-jam-beta-dialog") ?? null;
const chip = (id: string) => document.querySelector<HTMLButtonElement>(`[data-jam-beta-chip="${id}"]`)!;
const submit = () => document.querySelector<HTMLButtonElement>("[data-jam-beta-submit]")!;
const fourth = () => document.querySelector<HTMLElement>("[data-jam-beta-fourth]")!;
const q2 = (which: "yes" | "no") => document.querySelector<HTMLButtonElement>(`[data-jam-beta-q2-option="${which}"]`)!;
const serverSelect = () => document.querySelector<HTMLSelectElement>("[data-jam-beta-server]");

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  closes.mockReset();
  store.resetJamBeta();
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
});

describe("the first question", () => {
  it("opens on the line, with every chip, and nothing may be sent yet", async () => {
    serve(state());
    await open();
    expect(view()).toBe("form");
    expect(document.body.textContent).toContain("Join the Jam beta");
    expect(document.body.textContent).toContain("Two questions. They help us pick where to open first.");
    expect([...document.querySelectorAll("[data-jam-beta-chip]")].map((one) => one.textContent)).toEqual([
      "Guitar",
      "Bass",
      "Drums",
      "Vocals",
      "Keys",
      "Something else",
      "I don't play, I want to listen",
    ]);
    expect(fourth().getAttribute("data-jam-beta-fourth")).toBe("gap");
    expect(fourth().textContent).toBe("One part missing. Yours.");
    expect(submit().disabled).toBe(true);
  });

  it("the fourth lane takes the instrument tapped, and its name, the first one if there are several", async () => {
    serve(state());
    await open();
    await click(chip("bass"));
    expect(fourth().getAttribute("data-jam-beta-fourth")).toBe("picked");
    expect(fourth().textContent).toBe("bass");
    expect(chip("bass").getAttribute("aria-pressed")).toBe("true");
    expect(submit().disabled).toBe(false);
    await click(chip("drums"));
    expect(chip("drums").getAttribute("aria-pressed")).toBe("true");
    expect(fourth().textContent).toBe("bass");
    await click(chip("bass"));
    expect(fourth().textContent).toBe("drums");
  });

  it("'Não toco, quero ouvir' leaves the lane dashed and says 'tu ouve primeiro', and clears the instruments", async () => {
    serve(state());
    await open();
    await click(chip("guitar"));
    await click(chip("listen"));
    expect(chip("guitar").getAttribute("aria-pressed")).toBe("false");
    expect(chip("listen").getAttribute("aria-pressed")).toBe("true");
    expect(fourth().textContent).toBe("you listen first");
    expect(fourth().getAttribute("data-jam-beta-fourth")).toBe("gap");
    expect(submit().disabled).toBe(false);
    await click(chip("keys"));
    expect(chip("listen").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("the second question", () => {
  it("is never asked of somebody who runs no server, and the row is an interest for the QG", async () => {
    serve(state({ servers: [] }));
    await open();
    expect(document.querySelector("[data-jam-beta-q2]")).toBeNull();
    await click(chip("vocals"));
    await click(submit());
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/api/jam-beta",
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse(String((apiFetch.mock.lastCall![1] as RequestInit).body));
    expect(body).toEqual({ instruments: ["vocals"], serverId: null, ref: "jam-card" });
    expect(view()).toBe("done");
    expect(document.querySelector("[data-jam-beta-body]")?.getAttribute("data-jam-beta-body")).toBe("qg");
    expect(document.body.textContent).toContain("When it opens in the QG, you'll hear about it here in pqp.");
  });

  it("is required when it is shown: the answer to question one alone does not send", async () => {
    serve(state({ servers: [GARAGEM] }));
    await open();
    expect(document.querySelector("[data-jam-beta-q2]")).not.toBeNull();
    expect(document.body.textContent).toContain("Want Jam in a server you run?");
    await click(chip("bass"));
    expect(submit().disabled).toBe(true);
    await click(q2("no"));
    expect(submit().disabled).toBe(false);
  });

  it("one server is named in the sentence, with no select; 'Sim' sends it", async () => {
    serve(state({ servers: [GARAGEM] }));
    await open();
    expect(serverSelect()).toBeNull();
    expect(q2("yes").textContent).toBe("Yes, in Garagem");
    await click(chip("guitar"));
    await click(q2("yes"));
    await click(submit());
    const body = JSON.parse(String((apiFetch.mock.lastCall![1] as RequestInit).body));
    expect(body).toEqual({ instruments: ["guitar"], serverId: GARAGEM.id, ref: "jam-card" });
    expect(document.querySelector("[data-jam-beta-body]")?.getAttribute("data-jam-beta-body")).toBe("server");
    expect(document.body.textContent).toContain("When it's Garagem's turn, you'll see a notice here in pqp.");
  });

  it("several servers: the select starts on the open one, and choosing one says yes to it", async () => {
    serve(state({ servers: [GARAGEM, SESSAO] }));
    await open({ openServerId: SESSAO.id });
    const select = serverSelect()!;
    expect(select.value).toBe(SESSAO.id);
    expect(q2("yes").textContent).toBe("Yes, in");
    expect(q2("yes").getAttribute("aria-checked")).toBe("false");
    await choose(select, GARAGEM.id);
    expect(q2("yes").getAttribute("aria-checked")).toBe("true");
    await click(chip("drums"));
    await click(submit());
    const body = JSON.parse(String((apiFetch.mock.lastCall![1] as RequestInit).body));
    expect(body.serverId).toBe(GARAGEM.id);
  });

  it("reopened on another server, the select starts on that one and not the last choice", async () => {
    serve(state({ servers: [GARAGEM, SESSAO] }));
    await open({ openServerId: SESSAO.id });
    await choose(serverSelect()!, GARAGEM.id);
    expect(serverSelect()!.value).toBe(GARAGEM.id);
    await act(async () => {
      root!.render(<JamBetaDialog open={false} onClose={closes} openServerId={SESSAO.id} refTag="jam-card" />);
    });
    await act(async () => {
      root!.render(<JamBetaDialog open onClose={closes} openServerId={SESSAO.id} refTag="jam-card" />);
    });
    expect(serverSelect()!.value).toBe(SESSAO.id);
    expect(q2("yes").getAttribute("aria-checked")).toBe("false");
  });

  it("a server that is not one of the person's is not the starting value", async () => {
    serve(state({ servers: [GARAGEM, SESSAO] }));
    await open({ openServerId: "99999999-9999-4999-8999-999999999999" });
    expect(serverSelect()!.value).toBe(GARAGEM.id);
  });

  it("'Não, me chama no QG' sends no server even with a select chosen", async () => {
    serve(state({ servers: [GARAGEM, SESSAO] }));
    await open();
    await click(chip("keys"));
    await click(q2("no"));
    await click(submit());
    const body = JSON.parse(String((apiFetch.mock.lastCall![1] as RequestInit).body));
    expect(body.serverId).toBeNull();
  });
});

describe("the confirmation", () => {
  it("turns the lane solid in the instrument's colour, says 'Tá na lista' and closes with 'Beleza'", async () => {
    serve(state());
    await open();
    await click(chip("bass"));
    await click(submit());
    expect(view()).toBe("done");
    expect(fourth().getAttribute("data-jam-beta-fourth")).toBe("solid");
    expect(document.querySelector(".jam-beta-draw")).not.toBeNull();
    expect(document.body.textContent).toContain("You're on the list");
    expect(document.body.textContent).toContain("We turn Jam on by hand, one server at a time, with no fixed date.");
    expect(store.readJamBetaForTests().entry).not.toBeNull();
    const done = document.querySelector<HTMLButtonElement>("[data-jam-beta-done]")!;
    expect(done.textContent).toBe("Got it");
    await click(done);
    expect(closes).toHaveBeenCalled();
  });

  it("an account already on the list gets the confirmation at once, with its own answers", async () => {
    serve(state({ entry: entry({ kind: "request", instruments: ["guitar"], serverId: GARAGEM.id, serverName: "Garagem" }) }));
    await open();
    expect(view()).toBe("done");
    expect(document.querySelector("[data-jam-beta-chip]")).toBeNull();
    expect(document.body.textContent).toContain("When it's Garagem's turn");
    expect(fourth().textContent).toBe("guitar");
    expect(fourth().getAttribute("data-jam-beta-fourth")).toBe("solid");
  });
});

describe("when it goes wrong", () => {
  it("a refused write says so and keeps the answers, and a stale server list is read again", async () => {
    serve(state({ servers: [GARAGEM] }), () => {
      throw Object.assign(new Error("gone"), { status: 409 });
    });
    await open();
    await click(chip("bass"));
    await click(q2("yes"));
    const reads = apiFetch.mock.calls.filter(([, init]) => !init).length;
    await click(submit());
    expect(view()).toBe("form");
    expect(document.querySelector("[data-jam-beta-error]")?.textContent).toBe("Couldn't save. Try again.");
    expect(chip("bass").getAttribute("aria-pressed")).toBe("true");
    expect(submit().disabled).toBe(false);
    expect(apiFetch.mock.calls.filter(([, init]) => !init).length).toBeGreaterThan(reads);
  });

  it("a list that will not load says so instead of drawing a form that cannot work", async () => {
    apiFetch.mockRejectedValue(new Error("offline"));
    await open();
    expect(view()).toBe("loading");
    expect(document.querySelector("[data-jam-beta-error]")).not.toBeNull();
    expect(document.querySelector("[data-jam-beta-submit]")).toBeNull();
  });
});
