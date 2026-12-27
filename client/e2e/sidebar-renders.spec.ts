import { expect, test, type Page } from "@playwright/test";

/**
 * THE APP DOES NOT REDRAW THE SIDEBAR FOR EVERY MESSAGE.
 *
 * `App` renders on every live event. The server rail and the channel list are
 * memoized, which holds only while every prop `App` hands them keeps its
 * identity: one inline arrow brings back a full redraw of every server and
 * every channel per message, with nothing on screen to show for it. The unit
 * half (`sidebar-renders.test.tsx`) cannot see that; this counts in the real
 * app, with a second account making the noise.
 *
 * Counted by place in the page and not by component name, because CI runs this
 * against a minified build.
 */

const API = process.env.E2E_API_URL ?? "http://localhost:3101";
const WS_URL = API.replace(/^http/, "ws") + "/ws";
const DEV_TOKEN = "dev-local-token";

test.setTimeout(120_000);

type Renders = {
  /** Components drawn inside the rail, and inside the channel list's own part. */
  rail: number;
  list: number;
  /** The channels and servers whose rows were drawn. */
  rows: string[];
  tiles: string[];
  commits: number;
};

declare global {
  interface Window {
    __renders: Renders;
  }
}

/** Runs before React loads: it looks for this hook once. */
function installCounter() {
  type Fiber = {
    tag: number;
    flags: number;
    stateNode: unknown;
    alternate: Fiber | null;
    child: Fiber | null;
    sibling: Fiber | null;
  };
  const fresh = (): Renders => ({ rail: 0, list: 0, rows: [], tiles: [], commits: 0 });
  window.__renders = fresh();
  type Place = { area: "rail" | "list" | null; row: string | null; tile: string | null };
  const walk = (fiber: Fiber | null, place: Place) => {
    for (let node = fiber; node; node = node.sibling) {
      let here = place;
      if (node.tag === 5 && node.stateNode instanceof HTMLElement) {
        const { frame, channelId, railItem } = node.stateNode.dataset;
        if (frame === "rail") {
          here = { ...here, area: "rail" };
        } else if (frame === "sidebar") {
          here = { ...here, area: "list" };
        }
        if (channelId) {
          here = { ...here, row: channelId };
        }
        if (railItem) {
          here = { ...here, tile: railItem };
        }
      }
      const before = node.alternate;
      const component = [0, 11, 14, 15].includes(node.tag);
      if (component && here.area && (!before || node.flags & 1)) {
        const seen = window.__renders;
        seen[here.area] += 1;
        if (here.row && !seen.rows.includes(here.row)) {
          seen.rows.push(here.row);
        }
        if (here.tile && !seen.tiles.includes(here.tile)) {
          seen.tiles.push(here.tile);
        }
      }
      if (!before || node.child !== before.child) {
        walk(node.child, here);
      }
    }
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
      onCommitFiberRoot(_id: number, root: { current: Fiber }) {
        window.__renders.commits += 1;
        walk(root.current, { area: null, row: null, tile: null });
      },
    },
  });
}

function headersFor(suffix: string) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${DEV_TOKEN}:${suffix}`,
  };
}

async function api<T>(suffix: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: headersFor(suffix),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
  return (await res.json()) as T;
}

async function materialise(suffix: string): Promise<void> {
  const me = await api<{ ageGate?: string }>(suffix, "GET", "/api/me");
  if (me.ageGate && me.ageGate !== "passed") {
    await api(suffix, "POST", "/api/me/age-check", { dateOfBirth: "1990-01-01" });
  }
  const now = new Date().toISOString();
  await api(suffix, "PATCH", "/api/me/preferences", { onboardedAt: now, firstRunDismissedAt: now });
}

/** A signed-in socket for the second account, kept open for the whole test. */
async function connect(suffix: string) {
  const socket = new WebSocket(WS_URL);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("error", () => reject(new Error("ws error")));
    socket.addEventListener("message", (event) => {
      if ((JSON.parse(String(event.data)) as { type: string }).type === "ready") {
        resolve();
      }
    });
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ type: "auth", token: `${DEV_TOKEN}:${suffix}` })),
    );
  });
  return {
    send: (frame: object) => socket.send(JSON.stringify(frame)),
    close: () => socket.close(),
  };
}

/** What the page drew because of `cause`, once `settled` is true of it. */
async function rendersOf(page: Page, cause: () => void | Promise<void>, settled: () => Promise<void>) {
  await page.waitForTimeout(1_500);
  await page.evaluate(() => {
    window.__renders = { rail: 0, list: 0, rows: [], tiles: [], commits: 0 };
  });
  await cause();
  await settled();
  await page.waitForTimeout(300);
  return page.evaluate(() => window.__renders);
}

test("a message, typing, and activity elsewhere draw only what they touch", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const owner = `draw-owner-${stamp}`;
  const guest = `draw-guest-${stamp}`;
  await materialise(owner);
  await materialise(guest);
  const late = `draw-late-${stamp}`;
  await materialise(late);

  const makeServer = async (name: string, rooms: string[]) => {
    const { server } = await api<{ server: { id: string } }>(owner, "POST", "/api/servers", { name });
    const ids: string[] = [];
    for (const room of rooms) {
      const { channel } = await api<{ channel: { id: string } }>(
        owner, "POST", `/api/servers/${server.id}/channels`, { name: room, type: "text" },
      );
      ids.push(channel.id);
    }
    const { invite } = await api<{ invite: { code: string } }>(
      owner, "POST", `/api/servers/${server.id}/invites`, {},
    );
    await api(guest, "POST", `/api/invites/${invite.code}/join`);
    await api(late, "POST", `/api/invites/${invite.code}/join`);
    return { id: server.id, rooms: ids };
  };
  const here = await makeServer(`Here ${stamp}`, ["open", "noisy", "quiet", "still"]);
  const there = await makeServer(`There ${stamp}`, ["elsewhere"]);
  await makeServer(`Idle ${stamp}`, []);

  await page.addInitScript(installCounter);
  await page.addInitScript((suffix) => {
    localStorage.setItem("pqp:dev-user-suffix", suffix);
  }, owner);
  await page.goto(`/app/server/${here.id}/channel/${here.rooms[0]}?lang=en`);
  const row = (channelId: string) => page.locator(`[data-channel-id="${channelId}"]`).first();
  await expect(row(here.rooms[1]!)).toBeVisible({ timeout: 20_000 });
  const other = await connect(guest);

  try {
    other.send({ type: "join-channel", channelId: here.rooms[0] });

    // The counter works: opening a channel does draw the list.
    const opened = await rendersOf(
      page,
      () => row(here.rooms[2]!).locator("button").first().click(),
      () => expect(row(here.rooms[2]!).locator('[aria-current="page"]')).toBeVisible(),
    );
    expect(opened.list).toBeGreaterThan(0);
    await row(here.rooms[0]!).locator("button").first().click();
    await expect(row(here.rooms[0]!).locator('[aria-current="page"]')).toBeVisible();

    const log = page.getByRole("log");
    const typing = await rendersOf(
      page,
      () => other.send({ type: "typing", channelId: here.rooms[0] }),
      () => expect(page.getByText(/is typing/i).first()).toBeVisible(),
    );
    expect(typing.commits).toBeGreaterThan(0);
    expect(typing).toMatchObject({ rail: 0, rows: [], tiles: [] });

    const message = await rendersOf(
      page,
      () => other.send({ type: "message-create", channelId: here.rooms[0], body: "hello there" }),
      () => expect(log.getByText("hello there")).toBeVisible(),
    );
    expect(message).toMatchObject({ rail: 0, rows: [], tiles: [] });

    const latecomer = await connect(late);
    const presence = await rendersOf(
      page,
      () => latecomer.send({ type: "join-channel", channelId: here.rooms[0] }),
      () => expect.poll(() => page.evaluate(() => window.__renders.commits)).toBeGreaterThan(0),
    );
    latecomer.close();
    expect(presence).toMatchObject({ rail: 0, rows: [], tiles: [] });

    const elsewhereInServer = await rendersOf(
      page,
      () => other.send({ type: "message-create", channelId: here.rooms[1], body: "psst" }),
      () => expect(row(here.rooms[1]!)).toContainText(/unread/i),
    );
    expect(elsewhereInServer.rows).toEqual([here.rooms[1]]);

    const elsewhere = await rendersOf(
      page,
      () => other.send({ type: "message-create", channelId: there.rooms[0], body: "over here" }),
      () => expect(page.locator(`[data-rail-item="${there.id}"]`)).toContainText(/unread/i),
    );
    expect(elsewhere.tiles).toEqual([there.id]);
    expect(elsewhere.rows).toEqual([]);
  } finally {
    other.close();
  }
});
