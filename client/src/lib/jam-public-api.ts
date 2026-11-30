import {
  JAM_PUBLIC_ERRORS,
  type CreatePublicJamRequest,
  type JamPublicChannelOffer,
  type JamPublicConsent,
  type JamPublicConsentsResponse,
  type JamPublicInboxResponse,
  type JamPublicLikeResponse,
  type JamPublicMeConfig,
  type JamPublicMineResponse,
  type JamPublicMyPartsResponse,
  type JamPublicReportResponse,
  type JamTakeNoticesResponse,
  type JamPublicSongCreated,
  type JamPublicSongForViewer,
  type JamPublicationResponse,
  type PublicJamListQuery,
  type PublicJamListResponse,
  type ReportPublicJamRequest,
} from "@pqp/shared";
import { ApiError, apiFetch } from "@/lib/api";

/**
 * The public jam routes, as frozen in `packages/shared/src/jam-public.ts` and
 * `docs/JAM_PUBLIC.md`. Everything here is behind the runtime flag
 * `jam_public`: off, the reads answer 401 or 404 and the writes answer
 * `jam_public_off`, which `jamPublicErrorKind` turns into "paused".
 */

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

/** The signed-in account's view of the flag, and what it may do. */
export const fetchJamPublicMe = () => apiFetch<JamPublicMeConfig>("/api/jam-public/config");

/** Does the start sheet of a channel song draw "Aparecer no jam.pqp.gg" in this channel, and does it start on (the server's rule). */
export const fetchJamPublicChannelOffer = (channelId: string) =>
  apiFetch<JamPublicChannelOffer>(`/api/jam-public/channel-offer?channelId=${encodeURIComponent(channelId)}`);

export function publicJamListPath(query: PublicJamListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.sort) params.set("sort", query.sort);
  if (query.needs) params.set("needs", query.needs);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return `/api/public/jams${qs ? `?${qs}` : ""}`;
}

export const fetchPublicJams = (query: PublicJamListQuery = {}, signal?: AbortSignal) =>
  apiFetch<PublicJamListResponse>(publicJamListPath(query), signal ? { signal } : {});

export const fetchPublicSongForViewer = (songId: string, signal?: AbortSignal) =>
  apiFetch<JamPublicSongForViewer>(`/api/jam-public/songs/${songId}`, signal ? { signal } : {});

export const createPublicJam = (body: CreatePublicJamRequest) =>
  apiFetch<JamPublicSongCreated>("/api/jam-public/songs", json("POST", body));

/** One play, counted once per song per account per hour by the server. Best effort: never an error to the listener. */
export async function notePublicPlay(songId: string): Promise<void> {
  try {
    await apiFetch<unknown>(`/api/jam-public/songs/${songId}/play`, json("POST"));
  } catch {
    // A 204 has no body, which `apiFetch` reports with that status; any other failure costs one play.
  }
}

export const likePublicJam = (songId: string, liked: boolean) =>
  apiFetch<JamPublicLikeResponse>(
    `/api/jam-public/songs/${songId}/like`,
    json(liked ? "PUT" : "DELETE"),
  );

export const reportPublicJam = (body: ReportPublicJamRequest) =>
  apiFetch<JamPublicReportResponse>("/api/jam-public/reports", json("POST", body));

export const fetchJamPublicConsents = () =>
  apiFetch<JamPublicConsentsResponse>("/api/jam-public/consents");

export const fetchJamPublicInbox = () => apiFetch<JamPublicInboxResponse>("/api/jam-public/inbox");

/** "Tuas músicas", first half: the public songs I started, newest first. */
export const fetchJamPublicMine = () => apiFetch<JamPublicMineResponse>("/api/jam-public/mine");

/** "Tuas músicas", second half: the parts I sent to other people's songs, and how each was answered. */
export const fetchJamPublicMyParts = () => apiFetch<JamPublicMyPartsResponse>("/api/jam-public/my-parts");

/** The open take notices: parts waiting for this account's answer, and the starter's answers to its own. */
export const fetchJamTakeNotices = () => apiFetch<JamTakeNoticesResponse>("/api/jam-public/notices");

export const ackJamTakeNotice = (id: string) =>
  apiFetch<{ ok: true }>("/api/jam-public/notices/ack", json("POST", { id }));

export const fetchJamPublication = (songId: string) =>
  apiFetch<JamPublicationResponse>(`/api/jam-songs/${songId}/public`);

export const publishJamSong = (
  songId: string,
  showOrigin?: boolean,
  options: { fromStart?: boolean; consent?: "yes" | "audio_only" } = {},
) =>
  apiFetch<JamPublicationResponse>(
    `/api/jam-songs/${songId}/public`,
    json("PUT", {
      ...(showOrigin === undefined ? {} : { showOrigin }),
      // The start sheet's switch: the server also refuses a channel @everyone cannot view.
      ...(options.fromStart ? { fromStart: true } : {}),
      // The starter's picture choice, stored in the same transaction as the publication.
      ...(options.consent ? { consent: options.consent } : {}),
    }),
  );

export const setJamShowOrigin = (songId: string, showOrigin: boolean) =>
  apiFetch<JamPublicationResponse>(`/api/jam-songs/${songId}/public`, json("PATCH", { showOrigin }));

/** The starter's auto-accept switch for outside takes (docs/JAM_PUBLIC.md, "Auto-accept"). */
export const setJamAutoAccept = (songId: string, autoAcceptOutside: boolean) =>
  apiFetch<JamPublicationResponse>(`/api/jam-songs/${songId}/public`, json("PATCH", { autoAcceptOutside }));

export const unpublishJamSong = (songId: string) =>
  apiFetch<JamPublicationResponse>(`/api/jam-songs/${songId}/public`, json("DELETE"));

export const answerJamConsent = (songId: string, choice: JamPublicConsent) =>
  apiFetch<JamPublicationResponse>(
    `/api/jam-songs/${songId}/public-consent`,
    json("PUT", { choice }),
  );

/** What a failed public jam call means in the person's terms (copy: `jam.public.error.*`). */
export type JamPublicErrorKind =
  | "off"
  | "blocked"
  | "removed"
  | "rateLimited"
  | "notStarter"
  | "cover"
  | "privateChannel"
  | "network"
  | "gone"
  | "other";

export function jamPublicErrorKind(error: unknown): JamPublicErrorKind {
  if (error instanceof ApiError) {
    switch (error.message) {
      case JAM_PUBLIC_ERRORS.off:
        return "off";
      case JAM_PUBLIC_ERRORS.blocked:
        return "blocked";
      case JAM_PUBLIC_ERRORS.removed:
        return "removed";
      case JAM_PUBLIC_ERRORS.rateLimited:
        return "rateLimited";
      case JAM_PUBLIC_ERRORS.notStarter:
        return "notStarter";
      case JAM_PUBLIC_ERRORS.cover:
        return "cover";
      case JAM_PUBLIC_ERRORS.privateChannel:
        return "privateChannel";
      default:
        break;
    }
    if (error.status === 0) {
      return "network";
    }
    if (error.status === 404) {
      return "gone";
    }
    return "other";
  }
  return "network";
}
