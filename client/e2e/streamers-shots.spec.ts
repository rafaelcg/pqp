import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Re-records the three product screenshots on `pqp.gg/streamers`
 * (`client/public/images/streamers/<step>-<locale>[-720].webp`).
 *
 * NOT A TEST. Skipped unless `STREAMERS_SHOTS_DIR` names an output directory,
 * like `bau-demo-record.spec.ts`, and for the same reason it lives here: it
 * needs the suite's webServer pair (API on 3101, Vite on 5174) and the
 * dev-bypass identities.
 *
 *   cd client
 *   STREAMERS_SHOTS_DIR=/tmp/streamers-shots E2E_DATABASE_URL=... \
 *     npx playwright test e2e/streamers-shots.spec.ts --project=chromium
 *
 * then, per file, two widths of webp into `client/public/images/streamers/`:
 *
 *   cwebp -q 78 setup-pt-BR.png -o setup-pt-BR.webp
 *   cwebp -q 78 -resize 720 0 setup-pt-BR.png -o setup-pt-BR-720.webp
 *
 * Every account wears "pqp (novo)", the look of the captures on the page.
 *
 * WHAT IS REAL AND WHAT IS NOT, said once so nobody has to guess from a
 * picture. The server, the accounts, the party, its options, the go-live, the
 * chat and every piece of chrome are the real app. Two things a laptop cannot
 * produce are stood in for, both with frames of "Sprite Fright", Blender
 * Studio's open film (CC BY 4.0, `art/README.md`): the presenter's screen is a
 * fake capture device showing one (`--use-file-for-fake-video-capture`), and
 * the audience's playlist is another, encoded by ffmpeg and served in place of
 * the egress (the `withFakeLiveStream` seam of `watch-party.spec.ts`). The host
 * has no camera on. The viewer count is the server's own: every person counted
 * is an account with a socket open that told the server it is watching.
 *
 * `STREAMERS_SHOTS_AVATARS` names a folder of `<first name>.png` pictures,
 * drawn the way `home-reels-record.spec.ts` draws its own.
 *
 * Needs ffmpeg on the PATH.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.E2E_API_URL ?? "http://localhost:3101";
const OUT = process.env.STREAMERS_SHOTS_DIR;
const DEV_TOKEN = "dev-local-token";
const LOCALES = ["pt-BR", "en", "es"] as const;
/** `SHOTS.live.height` in `pages/streamers-page.tsx`. */
const LIVE_SHOT_HEIGHT = 850;

test.skip(!OUT, "Set STREAMERS_SHOTS_DIR to record the /streamers screenshots");

const MEDIA = OUT ? fs.mkdtempSync(path.join(os.tmpdir(), "pqp-streamers-shots-")) : "";

function ffmpeg(args: string[]): void {
  const run = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  if (run.status !== 0) {
    throw new Error(`ffmpeg failed: ${run.stderr.toString()}`);
  }
}

/** A frame of the film on black, 16:9, the way a player letterboxes it. */
const frame = (at: number) => [
  "-loop", "1", "-framerate", "15", "-i", path.join(HERE, "art", `sprite-fright-${at}.jpg`),
];
const LETTERBOX = "scale=1280:-2,pad=1280:720:0:(oh-ih)/2,format=yuv420p";
function playlistOf(name: string, at: number): void {
  ffmpeg([
    ...frame(at),
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-t", "90", "-vf", LETTERBOX, "-c:v", "libx264", "-crf", "14", "-g", "30", "-c:a", "aac", "-shortest",
    "-f", "hls", "-hls_time", "2", "-hls_list_size", "0",
    "-hls_segment_filename", path.join(MEDIA, `${name}%d.ts`),
    path.join(MEDIA, `${name}.m3u8`),
  ]);
}

// What the presenter shares, and what the host's own small monitor of the
// broadcast shows: the film a few seconds earlier, because it runs behind.
const SCENE = path.join(MEDIA, "scene.y4m");
if (OUT) {
  ffmpeg([...frame(181), "-t", "2", "-vf", LETTERBOX, SCENE]);
  playlistOf("behind", 177);
  playlistOf("screen", 228);
}

test.use({
  viewport: { width: 1440, height: 900 },
  colorScheme: "dark",
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${SCENE}`,
      "--auto-select-desktop-capture-source=Entire screen",
      "--auto-accept-this-tab-capture",
    ],
  },
  permissions: ["microphone"],
});

test.setTimeout(240_000);

function headers(suffix: string) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${DEV_TOKEN}:${suffix}`,
  };
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw new Error(`${response.url} ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as T;
}

const AVATARS = process.env.STREAMERS_SHOTS_AVATARS;
const plain = (name: string) => name.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase();
const hasPicture = (name: string) =>
  Boolean(AVATARS) && fs.existsSync(path.join(AVATARS!, `${plain(name)}.png`));

/** Past the age gate and onboarding, with a display name a person would pick. */
async function person(suffix: string, displayName: string): Promise<void> {
  await fetch(`${API}/api/me`, { headers: headers(suffix) });
  await fetch(`${API}/api/me/age-check`, {
    method: "POST",
    headers: headers(suffix),
    body: JSON.stringify({ dateOfBirth: "1990-01-01" }),
  });
  await fetch(`${API}/api/me`, {
    method: "PATCH",
    headers: headers(suffix),
    // A name of its own too, or the user panel shows the dev bypass's id.
    body: JSON.stringify({
      displayName,
      username: plain(displayName),
      ...(hasPicture(displayName) ? { avatarUrl: `/reels-avatars/${plain(displayName)}.png` } : {}),
    }),
  });
  await fetch(`${API}/api/me/preferences`, {
    method: "PATCH",
    headers: headers(suffix),
    body: JSON.stringify({
      onboardedAt: new Date().toISOString(),
      firstRunDismissedAt: new Date().toISOString(),
      theme: "dark",
      appearance: "pqp",
    }),
  });
}

async function join(owner: string, serverId: string, suffix: string): Promise<void> {
  const { invite } = await json<{ invite: { code: string } }>(
    await fetch(`${API}/api/servers/${serverId}/invites`, {
      method: "POST",
      headers: headers(owner),
      body: JSON.stringify({}),
    }),
  );
  await json(
    await fetch(`${API}/api/invites/${invite.code}/join`, {
      method: "POST",
      headers: headers(suffix),
    }),
  );
}

/** Somebody watching the party with no seat: the frame the app itself sends. */
async function watching(suffix: string, channelId: string): Promise<() => void> {
  const socket = new WebSocket(API.replace(/^http/, "ws") + "/ws");
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("ws")), { once: true });
  });
  socket.send(JSON.stringify({ type: "auth", token: `${DEV_TOKEN}:${suffix}` }));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  socket.send(JSON.stringify({ type: "watch-live", channelId, watching: true }));
  return () => socket.close();
}

/** A line in a channel, sent the way the app sends one: over the socket. */
async function say(suffix: string, channelId: string, body: string): Promise<void> {
  const url = API.replace(/^http/, "ws") + "/ws";
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("ws")), { once: true });
  });
  const ready = new Promise<void>((resolve) => {
    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as { type?: string };
      if (frame.type === "ready" || frame.type === "welcome" || frame.type === "auth-ok") {
        resolve();
      }
    });
    setTimeout(resolve, 2500);
  });
  socket.send(JSON.stringify({ type: "auth", token: `${DEV_TOKEN}:${suffix}` }));
  await ready;
  // A picture of a chat that silently lost a line is a wrong picture: a
  // refusal, or no echo at all, stops the recording.
  const echoed = new Promise<void>((resolve, reject) => {
    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as { type?: string; reason?: string };
      if (frame.type === "message-broadcast") {
        resolve();
      } else if (frame.type === "message-rejected") {
        reject(new Error(`message refused: ${frame.reason ?? "unknown"}`));
      }
    });
    setTimeout(() => reject(new Error("message never echoed")), 5000);
  });
  socket.send(JSON.stringify({ type: "message-create", channelId, body }));
  try {
    await echoed;
  } finally {
    socket.close();
  }
}

/**
 * The live frame's `stream`, pointing at the generated playlists above, for
 * whichever channel `channel()` names. A getter, because the host's page is
 * opened before the party (and so its channel) exists.
 */
async function servePlaylists(
  page: Page,
  channel: () => string | null,
  film: "screen" | "behind" = "screen",
): Promise<{ announce: () => void }> {
  const startedAt = Date.now() - 60_000;
  const streamFor = (channelId: string) => ({
    hlsUrl: `/api/voice/hls-playlist/${channelId}/shots-screen?t=shots`,
    startedAt,
    presenterPeerId: "shots-presenter",
    delaySeconds: 8,
  });
  await page.route("**/api/channels/*/live", async (route) => {
    const response = await route.fetch();
    const id = channel();
    if (!id || !route.request().url().includes(id)) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, stream: streamFor(id) } });
  });
  const playlist = (name: string) =>
    fs
      .readFileSync(path.join(MEDIA, `${name}.m3u8`), "utf8")
      .replace("#EXT-X-ENDLIST\n", "");
  await page.route("**/api/voice/hls-playlist/**", (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.split("/").pop()!;
    if (file.endsWith(".ts")) {
      return route.fulfill({
        status: 200,
        contentType: "video/mp2t",
        body: fs.readFileSync(path.join(MEDIA, file)),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/vnd.apple.mpegurl",
      body: playlist(film),
    });
  });
  // The host's half: the room's own `voice-stream`, which is what tells a
  // presenter the egress is up. Sent once `announce()` is called, the moment
  // a real egress would have answered.
  const sockets: { send: (message: string) => void }[] = [];
  let announced = false;
  // The server's own last word on the room (how many are watching), so the
  // announcement repeats its count rather than making one up.
  let lastLive: Record<string, unknown> | null = null;
  const voiceStream = (id: string) =>
    JSON.stringify({
      type: "voice-stream",
      channelId: id,
      stream: { ...streamFor(id), topHeight: 720 },
    });
  await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
    sockets.push(ws);
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (typeof message === "string") {
        try {
          const frame = JSON.parse(message) as Record<string, unknown>;
          const id = channel();
          if (frame.type === "channel-live" && id && frame.channelId === id) {
            lastLive = frame;
            ws.send(JSON.stringify({ ...frame, stream: streamFor(id) }));
            return;
          }
          if (announced && frame.type === "voice-stream" && id && frame.channelId === id) {
            ws.send(voiceStream(id));
            return;
          }
        } catch {
          // Not ours.
        }
      }
      ws.send(message);
    });
  });
  return {
    announce: () => {
      const id = channel();
      if (!id) return;
      announced = true;
      const live = JSON.stringify({
        ...(lastLive ?? { type: "channel-live", channelId: id, watching: 0 }),
        stream: streamFor(id),
      });
      for (const socket of sockets) {
        socket.send(voiceStream(id));
        socket.send(live);
      }
    },
  };
}

/** The operator's per-server answer, which a laptop cannot produce. */
async function liveHlsOn(page: Page): Promise<void> {
  await page.route("**/api/live-hls/config*", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, enabled: true } });
  });
}

/**
 * Who the page is, plus the furniture a returning person has already put
 * away (the member list, the desktop download strip), and a screen share that
 * hands back the fake camera device, which is playing the generated scene.
 * The real picker would capture this very tab.
 */
async function as(page: Page, suffix: string): Promise<void> {
  // The pictures' address is on the API, which has no such route.
  await page.route("**/reels-avatars/*.png", (route) =>
    route.fulfill({
      path: path.join(AVATARS ?? "", path.basename(new URL(route.request().url()).pathname)),
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.addInitScript((value) => {
    localStorage.setItem("pqp:dev-user-suffix", value);
    localStorage.setItem("pqp-appearance", "pqp");
    localStorage.setItem("pqp:member-sidebar", "false");
    localStorage.setItem("pqp:download-hint-dismissed", "1");
    const media = navigator.mediaDevices;
    if (media) {
      media.getDisplayMedia = () =>
        media.getUserMedia({ video: { width: 1280, height: 720 }, audio: true });
    }
  }, suffix);
}

/** The dev bypass's own banner is not part of the product. */
async function hideDevBanner(page: Page): Promise<void> {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `main > [class*="border-warning/30"] { display: none !important; }`;
    document.head.appendChild(style);
  });
}

/** Who hosts, who the audience's window belongs to, and who else is there. */
const HOST = "Duda";
const VIEWER = "Bia";
const TALKERS = ["Leo", "Caio", "Nico", "Lara", "Zeca"];
const QUIET = ["Tina", "Gui", "Mel", "Teo", "Isa", "Davi"];

/** What the room says, one line each in TALKERS order. The last comes late. */
const CHAT: Record<(typeof LOCALES)[number], string[]> = {
  "pt-BR": ["boa noite, galera", "o som tá ótimo daqui", "cheguei!", "kkkk olha a cara dele", "amo esse cogumelo"],
  en: ["evening, everyone", "sound is great from here", "made it!", "haha look at his face", "i love that mushroom"],
  es: ["buenas noches, banda", "el sonido se oye perfecto", "¡llegué!", "jajaja mira su cara", "amo a ese hongo"],
};

const PARTY_NAME: Record<(typeof LOCALES)[number], string> = {
  "pt-BR": "Sexta com a comunidade",
  en: "Friday with the community",
  es: "Viernes con la comunidad",
};

for (const locale of LOCALES) {
  test(`records the three steps in ${locale}`, async ({ page, browser }) => {
    const run = `${locale.toLowerCase().replace("-", "")}${Date.now().toString(36)}`.slice(0, 20);
    const host = `sh-host-${run}`;
    const viewer = `sh-view-${run}`;
    const crowd = [...TALKERS, ...QUIET];
    const crowdIds = crowd.map((_, i) => `sh-${i}-${run}`);
    const chatters = crowdIds.slice(0, TALKERS.length);
    await person(host, HOST);
    await person(viewer, VIEWER);
    for (const [i, suffix] of crowdIds.entries()) {
      await person(suffix, crowd[i]!);
    }
    const { server } = await json<{ server: { id: string } }>(
      await fetch(`${API}/api/servers`, {
        method: "POST",
        headers: headers(host),
        body: JSON.stringify({ name: locale === "en" ? "The Crew" : "A Galera" }),
      }),
    );
    for (const suffix of [viewer, ...crowdIds]) {
      await join(host, server.id, suffix);
    }
    const { channels } = await json<{ channels: { id: string; type: string }[] }>(
      await fetch(`${API}/api/servers/${server.id}/channels`, { headers: headers(host) }),
    );
    const text = channels.find((one) => one.type === "text")!;

    // 1. The host sets the party up.
    let partyChannel: string | null = null;
    await liveHlsOn(page);
    const hostStream = await servePlaylists(page, () => partyChannel, "behind");
    await as(page, host);
    await page.goto(
      `/app/server/${server.id}/channel/${text.id}?lang=${locale}&watchParty=1`,
    );
    await hideDevBanner(page);
    const create = page.locator("[data-live-party-create]");
    await expect(create).toBeVisible({ timeout: 30_000 });
    await create.click();
    await page.locator("[data-create-watch-party-name]").fill(PARTY_NAME[locale]);
    await page.locator("[data-create-watch-party-submit]").click();
    const setup = page.getByTestId("watch-party-setup");
    await expect(setup).toBeVisible({ timeout: 20_000 });
    const channelId = new URL(page.url()).pathname.split("/").pop()!;
    partyChannel = channelId;
    const ack = page.getByRole("dialog");
    await expect(ack).toBeVisible({ timeout: 20_000 });
    await ack.getByRole("button").last().click();
    await expect(ack).toBeHidden({ timeout: 20_000 });
    await setup
      .getByRole("button", {
        name: /Escolher o que compartilhar|Pick what to share|Elegir qué compartir/,
      })
      .click({ timeout: 20_000 });
    await expect(page.getByTestId("watch-party-preview")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await page.mouse.move(1430, 890);
    await page.screenshot({ path: `${OUT}/setup-${locale}.png` });

    // 2. Live, from the host's chair, with the room talking.
    await page.locator("[data-watch-party-go-live]").click();
    await expect(page.getByTestId("watch-party-bar")).toBeVisible({ timeout: 20_000 });
    // "Turn the mic on?": yes, the page says the host's voice goes out too.
    const micAsk = page.getByRole("dialog");
    const asked = await micAsk
      .waitFor({ state: "visible", timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (asked) {
      await micAsk.getByRole("button").last().click();
      await expect(micAsk).toBeHidden({ timeout: 10_000 });
    }
    const leave = await Promise.all(crowdIds.map((suffix) => watching(suffix, channelId)));
    for (const [i, suffix] of chatters.slice(0, -1).entries()) {
      await say(suffix, channelId, CHAT[locale][i]!);
    }

    // 3. The audience, in a browser of its own, with no seat. Opened before
    // the host's picture is taken, so the host's count is a real one.
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    try {
      const watcher = await context.newPage();
      await liveHlsOn(watcher);
      await servePlaylists(watcher, () => channelId);
      await as(watcher, viewer);
      await watcher.goto(
        `/app/server/${server.id}/channel/${channelId}?lang=${locale}&watchParty=1`,
      );
      await hideDevBanner(watcher);
      await expect(watcher.getByTestId("watch-channel-stage")).toBeVisible({
        timeout: 30_000,
      });
      await say(chatters.at(-1)!, channelId, CHAT[locale].at(-1)!);
      // Playing, not buffering: the picture's own clock has moved.
      await watcher.waitForFunction(
        () => {
          const videos = [...document.querySelectorAll("video")];
          return videos.some((video) => video.currentTime > 1 && !video.paused);
        },
        undefined,
        { timeout: 60_000 },
      );
      await watcher.waitForTimeout(2000);
      await watcher.mouse.move(1430, 890);
      await watcher.waitForTimeout(3500);
      await watcher.screenshot({ path: `${OUT}/watch-${locale}.png` });

      // The page draws this one 850 tall, so the window is that tall: nothing
      // is cut in half at the bottom edge. On this laptop the room is a
      // peer-to-peer call with no egress, so the microphone pill reads "only
      // the room hears you", which is true here and not what a real party says
      // (its mic goes out with the picture): it is left out of the capture.
      await page.setViewportSize({ width: 1440, height: LIVE_SHOT_HEIGHT });
      // The activity list folded: its row carries the real clock, and the home
      // page shows this capture in its 23:00 scene.
      await page.getByTestId("watch-party-activity").getByRole("button").first().click();
      const pill = page.getByText(/^(Mic ligado, só a sala ouve|Mic encendido, solo la sala|Mic on, room only)/);
      for (const one of await pill.all()) {
        await one.evaluate((el) => {
          (el.closest("button") ?? el).style.visibility = "hidden";
        });
      }
      // The server tells a room how many are watching every 30 s: the crowd,
      // the viewer's window and the host's own seat.
      await expect(page.getByText(new RegExp(`\\b${crowdIds.length + 2}\\b`)).first()).toBeVisible({
        timeout: 60_000,
      });
      // What a real egress would have answered. Only now: the stand-in playlist
      // never grows, and the player gives up on one that stands still.
      hostStream.announce();
      await page.waitForFunction(
        () => [...document.querySelectorAll("video")].filter((v) => v.currentTime > 1 && !v.paused).length > 1,
        undefined,
        { timeout: 60_000 },
      );
      await page.waitForTimeout(1500);
      await page.mouse.move(1430, 840);
      await page.screenshot({ path: `${OUT}/live-${locale}.png` });
    } finally {
      // A status poll may be in flight: the mocks stop before the window does.
      await context.unrouteAll({ behavior: "ignoreErrors" });
      for (const open of context.pages()) await open.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }

    // 4. The share card's capture (og/share.html, not on the page): the same
    // party in a narrow window, where the title and the picture are drawn near
    // their real size. 2x; `cwebp -q 85` it to og/captures/streamers-<locale>.webp.
    const small = await browser.newContext({
      viewport: { width: 560, height: 560 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    try {
      const phone = await small.newPage();
      await liveHlsOn(phone);
      await servePlaylists(phone, () => channelId);
      await as(phone, viewer);
      await phone.goto(
        `/app/server/${server.id}/channel/${channelId}?lang=${locale}&watchParty=1`,
      );
      await hideDevBanner(phone);
      await phone.waitForFunction(
        () => [...document.querySelectorAll("video")].some((v) => v.currentTime > 1 && !v.paused),
        undefined,
        { timeout: 60_000 },
      );
      await phone.waitForTimeout(6000);
      await phone.screenshot({ path: `${OUT}/card-${locale}.png` });
    } finally {
      for (const open of small.pages()) await open.unrouteAll({ behavior: "ignoreErrors" });
      await small.close();
      for (const stop of leave) stop();
    }
  });
}
