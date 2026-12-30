/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

import type { PqpDesktop } from "./lib/desktop";
import type { Gtag } from "./lib/google-ads";
import type { VoiceStatsConsole } from "./lib/voice-stats-probe";
import type { ShareAudioProbeConsole } from "./lib/share-audio-probe";
import type { ShareHealthConsole } from "./lib/share-health";

interface ImportMetaEnv {
  readonly VITE_CLERK_PUBLISHABLE_KEY: string;
  readonly VITE_API_URL?: string;
  /** `true` turns on the sign-up resume (`lib/signup-assist.ts`). Public, not a secret. */
  readonly VITE_SIGNUP_ASSIST?: string;
  readonly VITE_WS_URL?: string;
  /** Hours past which a page that is out of date reloads without asking; 0 is off. Default 12. */
  readonly VITE_UPDATE_MAX_STALE_HOURS?: string;
  /** Hour of day (UTC, 0 to 23) a new build is announced to an open page; `off` announces at once. Default 9. */
  readonly VITE_UPDATE_ANNOUNCE_HOUR_UTC?: string;
  readonly VITE_TURN_URL?: string;
  readonly VITE_TURN_USERNAME?: string;
  readonly VITE_TURN_CREDENTIAL?: string;
  readonly VITE_VOICE_BACKEND?: "mesh" | "cloudflare-sfu" | "livekit";
  /**
   * Live reactions over a shared screen: the floating emoji and the bar that
   * sends them. `"true"` turns them on; anything else, including unset, leaves
   * the client with no bar, no overlay and no frame on the wire. Read through
   * `isLiveReactionsEnabled()` in `client/src/lib/live-reactions.ts`, never
   * inline.
   */
  readonly VITE_LIVE_REACTIONS?: string;
  readonly VITE_DEV_AUTH_BYPASS?: string;
  /**
   * Watch party channels: the sidebar section, its create button and the
   * live row. Build-time, off unless the literal "true". See
   * `lib/watch-party-channels.ts`.
   */
  readonly VITE_WATCH_PARTY_CHANNELS?: string;
  /**
   * The sidebar's "próxima: sex 21h" hint for a scheduled session. Build-time,
   * off unless the literal "true". Read through `isWatchPartyScheduleEnabled()`
   * in `client/src/lib/channel-session-schedule.ts`, never inline.
   */
  readonly VITE_WATCH_PARTY_SCHEDULE?: string;
  /**
   * Public TestFlight join URL. Optional; a default lives in `lib/testflight.ts`.
   */
  readonly VITE_TESTFLIGHT_URL?: string;
  /**
   * Public Android beta APK URL. Optional; a GitHub Release default lives in
   * `lib/android-apk.ts`. A single space hides the download button.
   */
  readonly VITE_ANDROID_APK_URL?: string;
  /**
   * Public Google Play listing URL. Hosted-only, no code default: unset means
   * no Play link exists yet and `/android` behaves exactly as it does today
   * (the APK as the only button). Set, the Play button becomes primary and
   * the APK drops to a secondary "or download the APK" link. See
   * `lib/play-store.ts`.
   */
  readonly VITE_PLAY_STORE_URL?: string;
  /**
   * Public POST URL that counts a tap on the Android APK button. Hosted-only:
   * unset means the client never beacons, which is what every self-hosted
   * build wants. See `lib/android-apk-click.ts`.
   */
  readonly VITE_ANDROID_APK_CLICK_URL?: string;
  /**
   * The Google Ads advertiser id (`AW-…`) and the label of the sign-up
   * conversion action. Optional, and absent on every self-hosted build: without
   * them no Google tag is injected and nothing is ever reported. See
   * `lib/google-ads-tag.ts` and `lib/google-ads.ts`.
   */
  readonly VITE_GOOGLE_ADS_ID?: string;
  readonly VITE_GOOGLE_ADS_SIGNUP_LABEL?: string;
  /**
   * The donation page (`/apoie`, `/support`). Hosted-only: a GitHub Sponsors
   * URL, a Pix random key and, optionally, the "Pix copia e cola" payload.
   * The page and its footer link exist only when the URL or the key is set,
   * so a self-hosted build never carries our links. See `lib/support-links.ts`.
   */
  readonly VITE_SPONSOR_URL?: string;
  readonly VITE_PIX_KEY?: string;
  readonly VITE_PIX_BRCODE?: string;
  readonly VITE_JAM_SITE_URL?: string;
  /**
   * Where the "Build yours" section of `/apps` sends a developer to read the
   * apps documentation. Public, optional, and absent on a self-host: empty
   * means the link is not drawn. See `lib/apps-landing.ts`.
   */
  readonly VITE_APPS_DOCS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  interface Window {
    /**
     * Written into the page by `client/vite.config.ts`, which also writes it to
     * `/version.json`. Absent under vitest and `vite dev`: read it through
     * `lib/build-info.ts`, never raw.
     */
    __PQP_PAGE_BUILD__?: { build: string; builtAt: number; files?: string };
    /** This browser cannot run the bundle (`lib/page-start.ts`). */
    __pqpTooOld?: 1;
    pqpDesktop?: PqpDesktop;
    /**
     * Attached only once a mesh call has opened its first connection — see
     * `lib/voice-stats-probe.ts`. Nothing in the app reads it; it exists so a
     * live call can be measured from the console instead of described.
     */
    pqpVoiceStats?: VoiceStatsConsole;
    /**
     * Console-only: is the call in the share-audio track? See
     * `lib/share-audio-probe.ts` and `e2e/share-audio-echo/README.md`.
     */
    pqpShareAudioProbe?: ShareAudioProbeConsole;
    /**
     * Console-only: what the live screen share is doing (codec, hardware or
     * software encode, sent and captured fps, limitation, size, bitrate).
     * See `lib/share-health.ts`.
     */
    pqpShareHealth?: ShareHealthConsole;
    /**
     * Defined only by the Google tag, which is only injected on the pqp.gg
     * build. Optional here because on a self-hosted build it genuinely is not
     * there, and `lib/google-ads.ts` has to be able to see that.
     */
    gtag?: Gtag;
  }
}

export {};
