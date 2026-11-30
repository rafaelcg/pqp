import {
  JAM_BETA_INSTRUMENTS,
  type JamBetaEntry,
  type JamBetaInstrument,
  type JamBetaServer,
  type JamBetaState,
  type JoinJamBetaRequest,
} from "@pqp/shared";
import { useEffect, useSyncExternalStore } from "react";
import { apiFetch } from "@/lib/api";
import { onConfigRefresh } from "@/lib/config-refresh";
import { forgetJamBetaListed, markJamBetaListed } from "@/lib/jam-beta-listed";

/**
 * The Jam beta list, client side (`docs/JAM_BETA.md`, flag `jam_teaser`).
 *
 * WHAT THE PIECES ARE. A corner card ("Em breve", `components/layout/
 * jam-teaser-hint.tsx`), a popup with two questions (`components/jam/
 * jam-beta-dialog.tsx`), a Ctrl/Cmd+K row, and on `jam.pqp.gg` while it is
 * closed a page that hands the visitor to the same popup. All of them read this
 * one store, so a join in the popup turns the card, the row and the next
 * `/app` load into "already on the list" with no extra request.
 *
 * OFF IS NOTHING. The store asks nothing until `active` (the signed-in config
 * said `teaser`), and an API that predates the route (404) reads as off.
 */

export const fetchJamBeta = () => apiFetch<JamBetaState>("/api/jam-beta");

export const postJamBeta = (body: JoinJamBetaRequest) =>
  apiFetch<{ entry: JamBetaEntry }>("/api/jam-beta", {
    method: "POST",
    body: JSON.stringify(body),
  });

export interface JamBetaView {
  /** The first answer is in (or the API has no such route). Nothing says "on the list" before it. */
  loaded: boolean;
  /** The last ask failed (network, 5xx) and nothing has answered since. */
  failed: boolean;
  /** The server says the list is open (`jam_teaser`). */
  enabled: boolean;
  /** This account's row, when it is on the list. */
  entry: JamBetaEntry | null;
  /** Servers the second question may name. */
  servers: readonly JamBetaServer[];
  /** The account is in a server where Jam is on: the per-server beta card owns the corner. */
  inBetaServer: boolean;
}

const UNKNOWN: JamBetaView = {
  loaded: false,
  failed: false,
  enabled: false,
  entry: null,
  servers: [],
  inBetaServer: false,
};

let view: JamBetaView = UNKNOWN;
let epoch = 0;
let load: Promise<void> | null = null;
const listeners = new Set<() => void>();
let refreshRegistered = false;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function status(error: unknown): number | undefined {
  const value = (error as { status?: unknown } | null)?.status;
  return typeof value === "number" ? value : undefined;
}

/** What the site's closed page reads to say "Tu tá na lista": written when the answer is known, in the cookie both origins share. */
function noteListed(next: JamBetaView): void {
  if (!next.loaded || !next.enabled) {
    return;
  }
  if (next.entry) {
    markJamBetaListed();
  } else {
    forgetJamBetaListed();
  }
}

/** Whose answer the store holds. */
let owner: string | null = null;

/** Another account is looking now: nothing held is theirs. */
export function resetJamBeta(): void {
  epoch += 1;
  view = UNKNOWN;
  load = null;
  emit();
}

/** The signed-in account, told by `App`: a different one empties the store. */
export function setJamBetaOwner(userId: string | null): void {
  if (userId === owner) {
    return;
  }
  owner = userId;
  resetJamBeta();
}

export function loadJamBeta(options: { force?: boolean } = {}): Promise<void> {
  if (view.loaded && !options.force) {
    return Promise.resolve();
  }
  if (load) {
    return load;
  }
  const mine = epoch;
  const run = fetchJamBeta()
    .then((answer) => {
      if (mine !== epoch) return;
      view = {
        loaded: true,
        failed: false,
        enabled: answer.enabled === true,
        entry: answer.entry ?? null,
        servers: answer.servers ?? [],
        inBetaServer: answer.inBetaServer === true,
      };
      noteListed(view);
      emit();
    })
    .catch((error: unknown) => {
      if (mine !== epoch) return;
      // An API without the route (404) reads as off; anything else (a blip, an auth that has not settled) is a failure that a later ask may fix.
      const code = status(error);
      if (code === 404) {
        view = { ...UNKNOWN, loaded: true };
        emit();
      } else {
        // 401 and 403 are an account not ready yet, not a list that is off: retryable, never cached as "off".
        view = { ...view, failed: true };
        emit();
      }
    })
    .finally(() => {
      if (load === run) load = null;
    });
  load = run;
  if (!refreshRegistered) {
    refreshRegistered = true;
    // The operator turns the flag on or off with no deploy: an open tab follows.
    onConfigRefresh(() => {
      if (view.loaded) void loadJamBeta({ force: true });
    });
  }
  return run;
}

/** A join landed: the row it answered with is the truth now, for the card, the row and the site. */
export function rememberJamBetaEntry(entry: JamBetaEntry): void {
  view = { ...view, loaded: true, enabled: true, entry };
  noteListed(view);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The store as React state. `active` false asks nothing (no flag, or no account yet). */
export function useJamBeta(active: boolean): JamBetaView {
  useEffect(() => {
    if (active) {
      void loadJamBeta();
    }
  }, [active]);
  return useSyncExternalStore(subscribe, () => view, () => UNKNOWN);
}

/** No answers: what a person who never joined (or only listens) holds. Stable, so a hook does not re-render on it. */
const NO_INSTRUMENTS: readonly JamBetaInstrument[] = [];

/**
 * What the person said they play when they joined the list, for the studio's
 * first choice (`preselectInstrument` in `lib/jam-record.ts`). Reads what the
 * store already holds and asks nothing: the store is loaded once per account by
 * `App` while the list is open, and a person who never joined, or whom the
 * server answered `enabled: false`, holds no answers. Their own row only
 * (`GET /api/jam-beta` never answers about anybody else).
 */
export function useJamBetaInstruments(): readonly JamBetaInstrument[] {
  return useSyncExternalStore(
    subscribe,
    () => view.entry?.instruments ?? NO_INSTRUMENTS,
    () => NO_INSTRUMENTS,
  );
}

/** Test seam. */
export function readJamBetaForTests(): JamBetaView {
  return view;
}

// ------------------------------------------------------------------ rules

/** The instruments a person can pick, in the order the chips list them. */
export const JAM_BETA_CHIP_ORDER: readonly JamBetaInstrument[] = JAM_BETA_INSTRUMENTS;

/**
 * What the chips do when one is tapped: pick or unpick, and "Não toco, quero
 * ouvir" is the opposite of every instrument, so it clears them and an
 * instrument clears it. A person is never "a guitarist who only listens".
 */
export function toggleJamBetaInstrument(
  picked: readonly JamBetaInstrument[],
  tapped: JamBetaInstrument,
): JamBetaInstrument[] {
  if (picked.includes(tapped)) {
    return picked.filter((one) => one !== tapped);
  }
  if (tapped === "listen") {
    return ["listen"];
  }
  return [...picked.filter((one) => one !== "listen"), tapped];
}

/** The instrument the popup's fourth lane takes: the first one picked; null while nothing is, or when the person only listens. */
/** An instrument a person plays: every answer but `listen`. */
export type JamBetaPlayed = Exclude<JamBetaInstrument, "listen">;

export function laneInstrument(picked: readonly JamBetaInstrument[]): JamBetaPlayed | null {
  const first = picked[0];
  return first && first !== "listen" ? first : null;
}

/** The first thing a stored row says the person plays, for the lane that turns solid. */
export function firstPlayed(instruments: readonly JamBetaInstrument[]): JamBetaPlayed | null {
  return laneInstrument(instruments.filter((one) => one !== "listen"));
}

/** The popup's `kind` of answer for the second question, as it would be filed. */
export interface JamBetaAnswers {
  instruments: readonly JamBetaInstrument[];
  /** Question two is asked (the account runs a server Jam is not on in). */
  asksServer: boolean;
  /** "Sim, no {server}" (true), "Não, me chama no QG" (false), or not answered (null). */
  wantsServer: boolean | null;
  serverId: string | null;
}

/** Question one is required, and question two is required when it is shown. */
export function jamBetaAnswersComplete(answers: JamBetaAnswers): boolean {
  if (answers.instruments.length === 0) {
    return false;
  }
  if (!answers.asksServer) {
    return true;
  }
  return answers.wantsServer === false || (answers.wantsServer === true && answers.serverId !== null);
}

/** The request body for a complete set of answers. A server only travels with "Sim". */
export function jamBetaRequestFor(answers: JamBetaAnswers, ref: string | null): JoinJamBetaRequest {
  return {
    instruments: [...answers.instruments],
    serverId: answers.asksServer && answers.wantsServer ? answers.serverId : null,
    ref,
  };
}

/** The open server when the person may ask for it, else the first they may ask for. */
export function prefilledServerId(
  servers: readonly JamBetaServer[],
  openServerId: string | null,
): string | null {
  if (openServerId && servers.some((server) => server.id === openServerId)) {
    return openServerId;
  }
  return servers[0]?.id ?? null;
}

// ---------------------------------------------------------- the corner card

export interface JamTeaserFacts {
  /** `teaser` on the signed-in jam-public config (the flag `jam_teaser`). */
  teaser: boolean;
  /** Signed in, onboarding done, the age gate passed. */
  ready: boolean;
  /** The list answer for this account is in, and the server says it is open. */
  listAnswered: boolean;
  /** The account is already on the list. */
  listed: boolean;
  /** The account is in a server where the beta is on: that server's card owns the corner. */
  inBetaServer: boolean;
  /** `jam_announcement` is on: the launch card takes over, and this one retires. */
  announced: boolean;
  /** `preferences.jamTeaserAt`: it painted for this account before, on any device. */
  seen: boolean;
  /** Pressed "Agora não" or the X in this page load. */
  closed: boolean;
  /** Playwright or another driver: never a card. */
  automated: boolean;
  /** A live party or the watch-now strip owns the moment. */
  campaignsYield: boolean;
  /**
   * First-run finished under 24 hours ago, or in this session
   * (`isNewcomerAccount`, `lib/party-newcomer.ts`, plus `justOnboarded`). A
   * brand-new account has the first-run checklist and the QG invite to read,
   * and the card stamps the account when it paints, so one that painted on top
   * of them and was lost to a reload would never be offered again.
   */
  newAccount: boolean;
  /**
   * The first-run checklist (the friends home's card) or a first-run sheet (the
   * age gate's hand-off) is on screen: nothing is drawn over it.
   */
  firstRunOnScreen: boolean;
}

/**
 * Whether the card wants the corner. The queue in `lib/corner-hints.ts`
 * decides whether it gets it (and the quiet contexts and the diet hold it, as
 * they hold every campaign); a live party and the watch-now strip yield here.
 *
 * Every one of these stops it AT ONCE, not just before the first paint: a card
 * that says "Em breve" to somebody who has just joined, or whose server has
 * just been switched on, is wrong in front of the person it is for.
 */
export function jamTeaserWanted(facts: JamTeaserFacts): boolean {
  return (
    facts.teaser &&
    facts.ready &&
    facts.listAnswered &&
    !facts.listed &&
    !facts.inBetaServer &&
    !facts.announced &&
    !facts.seen &&
    !facts.closed &&
    !facts.automated &&
    !facts.campaignsYield &&
    !facts.newAccount &&
    !facts.firstRunOnScreen
  );
}

/** The preference patch written the first time the card paints. */
export function jamTeaserSeenPatch(now: Date = new Date()): { jamTeaserAt: string } {
  return { jamTeaserAt: now.toISOString() };
}

/** Whether to ask for the list at all: the flag is on and somebody is ready to answer. */
export function shouldLoadJamBeta(input: { teaser: boolean; ready: boolean }): boolean {
  return input.teaser && input.ready;
}
