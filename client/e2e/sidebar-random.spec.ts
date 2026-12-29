import { expect, test, type Page } from "@playwright/test";
import { forceFullRedraw, seeded } from "../src/test/force-redraw";

/**
 * NOTHING ON SCREEN IS STALE, in the real app, whatever happens.
 *
 * `App` hands the rail, the channel list, the message list and the member list
 * props that keep their identity, so they skip most renders. The danger is one
 * that skips a render it needed. Two other accounts make random things happen
 * on a real server, the page clicks around in between, and after each event the
 * whole page is drawn again as if nothing were memoized
 * (`src/test/force-redraw.ts`). It must look the same before and after.
 *
 * `sidebar-random.test.tsx` is the same idea on the components alone, with menus
 * and far more steps. This one is about what `App.tsx` passes.
 *
 * A longer run: SIDEBAR_SEEDS=10 SIDEBAR_STEPS=150 playwright test sidebar-random
 */

const API = process.env.E2E_API_URL ?? "http://localhost:3101";
const WS_URL = API.replace(/^http/, "ws") + "/ws";
const SEEDS = Number(process.env.SIDEBAR_SEEDS ?? 1);
const FIRST = Number(process.env.SIDEBAR_FIRST_SEED ?? 1);
const STEPS = Number(process.env.SIDEBAR_STEPS ?? 36);

declare global {
  interface Window {
    __force: typeof forceFullRedraw;
    /** Bumped by every React commit, socket frame and finished request. */
    __busy: number;
    /** The same without the commits: something new arrived. */
    __arrived: number;
  }
}

/** Runs before the app: knowing when the page has gone quiet. */
function watchForQuiet() {
  window.__busy = 0;
  window.__arrived = 0;
  const arrived = () => {
    window.__busy += 1;
    window.__arrived += 1;
  };
  Object.assign(window, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      checkDCE() {},
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot() {
        window.__busy += 1;
      },
    },
  });
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", arrived);
    }
  };
  const realFetch = window.fetch;
  window.fetch = async (...args) => {
    try {
      return await realFetch(...args);
    } finally {
      arrived();
    }
  };
}

type Verdict = { stale: string | null; arrived: boolean; missed: string[]; components: number; stores: number };

/** Draw everything again and say what changed on screen, if anything did. */
async function redrawAndCompare(page: Page): Promise<Verdict> {
  return page.evaluate(async () => {
    const quiet = async () => {
      const giveUp = performance.now() + 4_000;
      let last = -1;
      let since = performance.now();
      while (performance.now() < giveUp) {
        if (window.__busy !== last) {
          last = window.__busy;
          since = performance.now();
        } else if (performance.now() - since > 150) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const parts = ["[data-frame='rail']", "[data-frame='sidebar']", "[role='log']", "aside", "[role='menu']"];
    const look = () =>
      parts.map((part) =>
        [...document.querySelectorAll(part)].map((one) => one.outerHTML).join("\n"),
      );
    await quiet();
    const before = look();
    const mark = window.__arrived;
    const forced = window.__force(document.getElementById("root")!);
    // The first moment React is done, so little else has time to land.
    const giveUp = performance.now() + 1_000;
    let missed = forced.missed();
    while (missed.length > 0 && performance.now() < giveUp) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      missed = forced.missed();
    }
    const after = look();
    let stale: string | null = null;
    parts.forEach((part, n) => {
      if (stale === null && before[n] !== after[n]) {
        const [a, b] = [before[n]!, after[n]!];
        let at = 0;
        while (a[at] === b[at]) {
          at += 1;
        }
        const around = (text: string) => text.slice(Math.max(0, at - 200), at + 150);
        stale = `${part}\n  on screen: ${around(a)}\n  should be: ${around(b)}`;
      }
    });
    return { stale, arrived: window.__arrived !== mark, missed, components: forced.components, stores: forced.stores };
  });
}

async function api<T>(who: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer dev-local-token:${who}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as T;
}

async function account(who: string, displayName: string) {
  const me = await api<{ id: string; username: string; ageGate?: string }>(who, "GET", "/api/me");
  if (me.ageGate && me.ageGate !== "passed") {
    await api(who, "POST", "/api/me/age-check", { dateOfBirth: "1990-01-01" });
  }
  const now = new Date().toISOString();
  await api(who, "PATCH", "/api/me", { displayName });
  await api(who, "PATCH", "/api/me/preferences", { onboardedAt: now, firstRunDismissedAt: now });
  return me;
}

async function connect(who: string) {
  const socket = new WebSocket(WS_URL);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("error", () => reject(new Error("ws error")));
    socket.addEventListener("message", (event) => {
      if ((JSON.parse(String(event.data)) as { type: string }).type === "ready") {
        resolve();
      }
    });
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ type: "auth", token: `dev-local-token:${who}` })),
    );
  });
  return {
    send: (frame: object) => socket.send(JSON.stringify(frame)),
    close: () => socket.close(),
  };
}

type Channel = { id: string; name: string; type: string };
type Role = { id: string; isEveryone?: boolean; systemKey?: string | null; permissions: string };

for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
  test(`seed ${seed}: after any event the page looks as if drawn in full`, async ({ page }) => {
    test.setTimeout(60_000 + STEPS * 6_000);
    const rnd = seeded(seed);
    const stamp = `${Date.now().toString(36)}${seed}`;
    // The page is a plain member, so roles and permissions happen TO it.
    const [boss, me, guest] = [`rnd-boss-${stamp}`, `rnd-me-${stamp}`, `rnd-guest-${stamp}`];
    await account(boss, "Boss");
    const mine = await account(me, "Me");
    const theirs = await account(guest, "Guest");

    const make = async (name: string) => {
      const { server } = await api<{ server: { id: string } }>(boss, "POST", "/api/servers", { name });
      const add = async (channel: object) =>
        (await api<{ channel: Channel }>(boss, "POST", `/api/servers/${server.id}/channels`, channel)).channel;
      const texts: Channel[] = [];
      for (const room of ["one", "two", "three"]) {
        texts.push(await add({ name: room, type: "text" }));
      }
      const voices = [await add({ name: "Den", type: "voice" }), await add({ name: "Attic", type: "voice" })];
      const folder = await add({ name: "Extras", type: "category" });
      texts.push(await add({ name: "inside", type: "text", parentId: folder.id }));
      const { invite } = await api<{ invite: { code: string } }>(
        boss, "POST", `/api/servers/${server.id}/invites`, {},
      );
      await api(me, "POST", `/api/invites/${invite.code}/join`);
      await api(guest, "POST", `/api/invites/${invite.code}/join`);
      const { roles } = await api<{ roles: Role[] }>(boss, "GET", `/api/servers/${server.id}/roles`);
      return { id: server.id, texts, voices, folder, roles };
    };
    const here = await make(`Here ${stamp}`);
    const there = await make(`There ${stamp}`);

    const { conversation } = await api<{ conversation: { channelId: string } }>(
      guest, "POST", "/api/dms", { userIds: [mine.id] },
    );

    await page.addInitScript(watchForQuiet);
    await page.addInitScript(`window.__force = ${forceFullRedraw.toString()}`);
    await page.addInitScript((who) => localStorage.setItem("pqp:dev-user-suffix", who), me);
    await page.goto(`/app/server/${here.id}/channel/${here.texts[0]!.id}?lang=en`);
    const row = (channel: Channel) => page.locator(`[data-channel-id="${channel.id}"]`).first();
    await expect(row(here.texts[1]!)).toBeVisible({ timeout: 20_000 });
    const [guestSocket, bossSocket] = [await connect(guest), await connect(boss)];

    let open = { place: here, channel: here.texts[0]! };
    const said: string[] = [];
    const all = () => [...here.texts, ...here.voices];
    const click = async (what: ReturnType<Page["locator"]>) => {
      if (await what.isVisible()) {
        await what.click({ timeout: 5_000 });
      }
    };
    const say = (channelId: string, body: string) =>
      guestSocket.send({ type: "message-create", channelId, body });
    const grants = here.roles.filter((one) => ["admin", "moderator"].includes(one.systemKey ?? ""));
    const everyone = here.roles.find((one) => one.isEveryone)!;
    let deny = false;
    const held = new Set<string>();
    const toggleRole = (who: string, role = rnd.pick(grants).id) => {
      const taken = held.delete(who + role);
      if (!taken) {
        held.add(who + role);
      }
      return api(
        boss, taken ? "DELETE" : "PUT", `/api/servers/${here.id}/members/${who}/roles/${role}`, {},
      );
    };
    const moderator = here.roles.find((one) => one.systemKey === "moderator")!.id;
    const guestSeat = `[data-voice-occupant="${theirs.id}"]`;
    const seatGuest = () =>
      guestSocket.send({ type: "join-voice-room", voiceChannelId: here.voices[1]!.id });
    const lookInMenu = async (what: string, nth = 0) => {
      const target = page.locator(what).nth(nth);
      if (await target.isVisible()) {
        await target.click({ button: "right" });
      }
    };

    const events: Record<string, () => unknown> = {
      "message here": () => {
        const body = `hello ${rnd.int(9999)}`;
        said.push(body);
        say(open.channel.id, body);
      },
      "message elsewhere": () => say(rnd.pick(here.texts).id, "psst"),
      "mention elsewhere": () => say(rnd.pick(here.texts).id, `@${mine.username} look`),
      "message in the other server": () => say(rnd.pick(there.texts).id, "over here"),
      "direct message": () => say(conversation.channelId, "just us"),
      typing: () => guestSocket.send({ type: "typing", channelId: open.channel.id }),
      presence: () =>
        rnd.chance(0.5)
          ? guestSocket.send({ type: "join-channel", channelId: rnd.pick(here.texts).id })
          : bossSocket.send({ type: "join-channel", channelId: open.channel.id }),
      "voice join": () =>
        rnd.pick([guestSocket, bossSocket]).send({
          type: "join-voice-room",
          voiceChannelId: rnd.pick(here.voices).id,
        }),
      "voice leave": () => rnd.pick([guestSocket, bossSocket]).send({ type: "leave-voice-room" }),
      "voice state": () =>
        rnd.pick([guestSocket, bossSocket]).send({
          type: "set-voice-state",
          muted: rnd.chance(0.5),
          deafened: rnd.chance(0.3),
        }),
      "hand raised": () => guestSocket.send({ type: "set-raised-hand", raised: rnd.chance(0.6) }),
      "channel renamed": () =>
        api(boss, "PATCH", `/api/channels/${rnd.pick(all()).id}`, { name: `room-${rnd.int(99)}` }),
      "channel moved": () =>
        api(boss, "PATCH", `/api/channels/${rnd.pick(here.texts).id}/move`, {
          parentId: rnd.chance(0.5) ? here.folder.id : null,
          index: rnd.int(4),
        }),
      "channel made": () =>
        api(boss, "POST", `/api/servers/${here.id}/channels`, { name: `new-${rnd.int(99)}`, type: "text" }),
      "server renamed": () =>
        api(boss, "PATCH", `/api/servers/${rnd.pick([here, there]).id}`, { name: `Hall ${rnd.int(99)}` }),
      "person renamed": () => api(guest, "PATCH", "/api/me", { displayName: `Guest ${rnd.int(99)}` }),
      // What the page's own person may do. Much of it shows only in a menu, and
      // the full redraw after each step also repairs what was stale, so the
      // menu is opened in the SAME step, on the server the role belongs to.
      // The guest's menu: nobody may ever kick the owner.
      "my role given or taken": async () => {
        if (open.place !== here) {
          await events["open the other server"]!();
        }
        seatGuest();
        await toggleRole(mine.id, moderator);
        await page.waitForTimeout(600);
        await lookInMenu(guestSeat);
      },
      "somebody's role given or taken": async () => {
        await toggleRole(theirs.id);
        await page.waitForTimeout(600);
        await lookInMenu(guestSeat);
      },
      "look in a menu": () => lookInMenu("[data-channel-row-main]", rnd.int(4)),
      "a room closed or opened": () => {
        deny = !deny;
        return api(boss, "PUT", `/api/channels/${here.voices[0]!.id}/overwrites`, {
          targetType: "role",
          targetId: everyone.id,
          allow: "0",
          // CONNECT
          deny: deny ? String(1n << 12n) : "0",
        });
      },
      "open a channel": async () => {
        const channel = rnd.pick(open.place.texts);
        if (await row(channel).isVisible()) {
          await click(row(channel).locator("[data-channel-row-main]"));
          open = { place: open.place, channel };
        }
      },
      "open the other server": async () => {
        const place = open.place === here ? there : here;
        await click(page.locator(`[data-rail-item="${place.id}"] button`).first());
        // Not a row: any section may be folded over there.
        await page.waitForURL(`**/server/${place.id}/**`);
        await click(row(place.texts[0]!).locator("[data-channel-row-main]"));
        open = { place, channel: place.texts[0]! };
      },
      "fold a section": () =>
        click(page.locator("[data-frame='sidebar'] [data-section-toggle]").nth(rnd.int(4))),
      "leave a draft": async () => {
        await page.locator("textarea[placeholder^='Message']").first().fill(rnd.chance(0.7) ? "half a" : "");
      },
      "pin or unpin": async () => {
        const target = row(rnd.pick(open.place.texts)).locator("[data-channel-row-main]");
        if (!(await target.isVisible())) {
          return;
        }
        await target.click({ button: "right" });
        const item = page.getByRole("menuitem", { name: /^(Pin|Unpin)$/ });
        if (await item.isVisible()) {
          await item.click();
        } else {
          await page.keyboard.press("Escape");
        }
      },
    };

    const trail: string[] = [];
    let deck: string[] = [];
    let judged = 0;
    page.setDefaultTimeout(8_000);
    const closeMenu = async () => {
      if (await page.locator("[role='menu']").count()) {
        await page.keyboard.press("Escape");
        await expect(page.locator("[role='menu']")).toHaveCount(0);
      }
    };
    /** Draw everything again: nothing may change. */
    const judge = async (name: string) => {
      trail.push(name);
      const { stale, arrived, missed, components, stores } = await redrawAndCompare(page);
      const at = `after step ${trail.length}: ${trail.slice(-6).join(" > ")}`;
      expect(components, "the oracle reaches the app").toBeGreaterThan(200);
      // The channel's chat, the thread's chat and the call. Anything else held
      // back from the redraw would be something this test no longer checks.
      expect(stores, "stores left alone").toBe(3);
      // It differs, and something landed between the two looks: no verdict.
      if (stale && arrived) {
        return;
      }
      judged += 1;
      expect(missed, `not redrawn by the oracle ${at}`).toEqual([]);
      expect(stale, `stale ${at}`).toBeNull();
    };
    try {
      // First of all, and not left to chance: made a moderator, and then not.
      // "Kick" has to come and go with it, in the menu and before any redraw.
      seatGuest();
      await expect(page.locator(guestSeat)).toBeVisible();
      for (const may of [true, false]) {
        await toggleRole(mine.id, moderator);
        await lookInMenu(guestSeat);
        await expect(page.getByRole("menu")).toBeVisible();
        await expect(page.getByRole("menuitem", { name: "Kick from community" })).toHaveCount(
          may ? 1 : 0,
        );
        await judge(may ? "made moderator" : "no longer moderator");
        await closeMenu();
      }
      for (let step = 0; step < STEPS; step += 1) {
        // Dealt from a shuffled deck, so that everything happens in every run.
        if (deck.length === 0) {
          deck = Object.keys(events);
        }
        const name = deck.splice(rnd.int(deck.length), 1)[0]!;
        await closeMenu();
        await events[name]!();
        await page.waitForTimeout(120);
        await judge(name);
      }
    } finally {
      guestSocket.close();
      bossSocket.close();
      console.log(`seed ${seed}: ${judged} of ${trail.length} steps judged`);
    }
    expect(judged).toBeGreaterThan(trail.length * 0.9);
  });
}
