import type { PoolClient } from "pg";
import { outsidePoolHold } from "./pool-hold.js";
import { z } from "zod";
import { getPool } from "../db.js";
import {
  isBusEnabled,
  publishToCluster,
  subscribeToCluster,
} from "./bus.js";
import { HttpError } from "./http.js";
import { logEvent } from "./log.js";

/**
 * RUNTIME FEATURE FLAGS. See `docs/FEATURE_FLAGS.md`.
 *
 * A switch that used to be an environment variable, and so needed an env edit
 * plus a container recreate to move, is now answered here, in this order:
 *
 *   1. a per-server override (`feature_flag_overrides`), for flags that allow one;
 *   2. the global row (`feature_flags.enabled`, when not NULL);
 *   3. the environment variable, parsed exactly the way its old reader did;
 *   4. the code default.
 *
 * With no row at all, 3 and 4 are the whole answer, which is byte for byte
 * what the old reader returned. That is the self-host story: an instance that
 * never opens the dashboard keeps configuring these by environment and never
 * notices this file exists.
 *
 * READS ARE SYNCHRONOUS. Every converted switch was a plain `boolean` function
 * read on hot paths (a room pin, a monitor tick, a config request), and making
 * each caller async to consult Postgres would have been a rewrite of half of
 * `voice/` for no gain. So the whole table (it is tiny: a row per flag the
 * operator touched, plus the per-server overrides) lives in one in-process
 * snapshot, and `isEnabled` is a Map lookup.
 *
 * FRESHNESS, in three layers:
 *   - The instance that takes a write reloads before it answers the request.
 *   - It then publishes `flags.changed` on the cluster bus, and every sibling
 *     reloads the moment the frame lands: one query, a few milliseconds.
 *   - Independently of the bus, a read that finds the snapshot older than the
 *     TTL (`FEATURE_FLAGS_TTL_MS`, 10 s) starts a reload in the background and
 *     answers from the snapshot it has. So with the bus off (a self-host, the
 *     worker, which publishes but never listens) or a frame dropped while the
 *     bus was reconnecting, a flip is still seen, just up to a TTL late.
 *
 * FAIL SAFE. A reload that fails keeps the last snapshot it had and waits a
 * TTL before trying again, so an outage does not turn every read into a
 * query. Before any snapshot has ever loaded, the answer is the environment
 * default. There is no state in which a flag answers something nobody set.
 *
 * NOT STARTED, NOT CONSULTED. Until `startFeatureFlags()` runs (boot does it,
 * right after `initDb`), reads never touch the database and answer from the
 * environment alone. That is what keeps every unit test that sets
 * `process.env.X` and calls a reader exactly as it was.
 */

// ----------------------------------------------------------------- registry

type EnvParser = (raw: string | undefined) => boolean | null;

/**
 * Words, not a generic "truthy": each flag keeps its old reader's exact
 * vocabulary, including its quirks (`VOICE_MESH_RESUME_REQUIRES_CAP` was
 * `=== "true"`, case sensitive and untrimmed, and still is).
 */
function words({
  on,
  off,
  otherwise = null,
  normalise = true,
}: {
  on: string[];
  off: string[];
  /** What a SET value outside both lists meant to the old reader. */
  otherwise?: boolean | null;
  normalise?: boolean;
}): EnvParser {
  return (raw) => {
    if (raw === undefined) {
      return null;
    }
    const value = normalise ? raw.trim().toLowerCase() : raw;
    if (value === "") {
      return null;
    }
    if (on.includes(value)) {
      return true;
    }
    if (off.includes(value)) {
      return false;
    }
    return otherwise;
  };
}

/** `=== "true"`: only the exact lowercase word turned it on. */
const exactTrue = words({ on: ["true"], off: ["false"], normalise: false });
/** On unless `false` / `0` / `off` (trimmed, any case). Any other value was on. */
const onUnlessOff = words({ on: [], off: ["false", "0", "off"], otherwise: true });

export interface FlagDefinition {
  /** One line, shown on the dashboard. */
  description: string;
  /** The environment variable that was the switch, and is now the default. */
  env: string;
  parseEnv: EnvParser;
  /**
   * With no row and no usable environment value. A function when the answer
   * depends on something else the process knows (see `bindFlagDefault`).
   */
  codeDefault: boolean | "bound";
  /** What `codeDefault` means, for the dashboard, when it is not a constant. */
  codeDefaultLabel?: string;
  /**
   * Whether a per-server override means anything. Only where every reader of
   * the flag knows the server it is answering for; a flag half of whose
   * readers cannot see a server would answer two things at once.
   */
  perServer: boolean;
  /** Reaches clients through a config endpoint (named here for the dashboard). */
  clientVia?: string;
}

/**
 * EVERY FLAG, IN ONE PLACE. Adding one is an entry here and a call to
 * `isEnabled` where the old env read was. The key is the environment variable
 * in lower case, so the two can always be found from each other.
 */
export const FEATURE_FLAGS = {
  watch_party_waitlist: {
    description:
      "Teaser e lista de espera de watch party onde a watch party está desligada.",
    env: "WATCH_PARTY_WAITLIST",
    parseEnv: words({ on: ["on", "true", "1"], off: ["off", "false", "0"] }),
    codeDefault: "bound",
    codeDefaultLabel: "segue LIVE_HLS_ENABLED (+ LiveKit e bucket)",
    perServer: true,
    clientVia: "GET /api/watch-party/waitlist (campaign)",
  },
  live_hls_camera: {
    description: "Transcode da câmera do apresentador (a PiP sobre o filme).",
    env: "LIVE_HLS_CAMERA",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  live_hls_camera_480: {
    description: "Câmera do apresentador em 480p (desligado: 360p).",
    env: "LIVE_HLS_CAMERA_480",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/live-hls/config (cameraHeight)",
  },
  live_hls_voice_track: {
    description: "Opção de voz separada do filme para o apresentador.",
    env: "LIVE_HLS_VOICE_TRACK",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/live-hls/config (voiceTrack)",
  },
  live_hls_mic_archive: {
    description: "Gravar o microfone do apresentador numa faixa à parte.",
    env: "LIVE_HLS_MIC_ARCHIVE",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/live-hls/config (micArchive)",
  },
  live_hls_reap_orphans: {
    description: "Parar egresses órfãos nas salas que este processo apresenta.",
    env: "LIVE_HLS_REAP_ORPHANS",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  hls_sharer_resume_hold: {
    description:
      "Segurar a transmissão enquanto o apresentador reconecta (desligado: 5 s de tolerância).",
    env: "HLS_SHARER_RESUME_HOLD",
    parseEnv: words({ on: [], off: ["off", "false", "0"], otherwise: true }),
    codeDefault: true,
    perServer: false,
  },
  livekit_region_require_cap: {
    description:
      "Só abrir sala fora de casa para quem declarou sfu-region (reversão).",
    env: "LIVEKIT_REGION_REQUIRE_CAP",
    parseEnv: words({ on: ["true", "1", "on"], off: ["false", "0", "off"] }),
    codeDefault: false,
    perServer: false,
  },
  audience_set_query: {
    description:
      "Quem vê um canal é calculado numa consulta só pro servidor inteiro (desligado: a função por membro, mais lenta).",
    env: "AUDIENCE_SET_QUERY",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  sfu_region_scoped_calls: {
    description:
      "Moderação do SFU pergunta só à região da sala, com limite de tempo e disjuntor por região (desligado: pergunta a todas e espera 5 s).",
    env: "SFU_REGION_SCOPED_CALLS",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  sfu_video_budget_per_box: {
    description:
      "O orçamento de vídeo do SFU vale por servidor de mídia: só as salas da mesma região somam, e cada região tem o seu teto (desligado: soma o cluster inteiro contra um número só).",
    env: "SFU_VIDEO_BUDGET_PER_BOX",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  sfu_video_price_calibrated: {
    description:
      "Preço das câmeras em sala comum pela camada que cada quadro pede de verdade: a primeira câmera custa 1,5 Mbit/s, as outras 0,4 (desligado: 1,5 Mbit/s cada, como antes).",
    env: "SFU_VIDEO_PRICE_CALIBRATED",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  voice_mesh_resume_requires_cap: {
    description:
      "Só segurar assento mesh por 90 s para quem declarou mesh-resume.",
    env: "VOICE_MESH_RESUME_REQUIRES_CAP",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  turn_prefer_static: {
    description: "Preferir o TURN estático ao Cloudflare/Metered (reversão).",
    env: "TURN_PREFER_STATIC",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/ice-servers",
  },
  member_status_previous_read: {
    description:
      "Reversão: o status da lista de membros volta a ler a lista inteira, como antes (mesma resposta, bem mais lento em servidor grande).",
    env: "MEMBER_STATUS_PREVIOUS_READ",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  read_cache: {
    description:
      "Cache curto de leituras repetidas no Postgres (desligado: toda leitura vai ao banco).",
    env: "READ_CACHE",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  channel_access_previous_sql: {
    description:
      "Reversão: a checagem de acesso a canais volta à consulta anterior (mesmas respostas, bem mais lenta em conta grande).",
    env: "CHANNEL_ACCESS_PREVIOUS_SQL",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  unread_previous_sql: {
    description:
      "Reversão: a contagem de não lidas do servidor volta à consulta anterior (mesmos números).",
    env: "UNREAD_PREVIOUS_SQL",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  stable_media_urls: {
    description:
      "Endereço estável de mídia: as fotos do chat e as fotos, vídeos e capas do Baú (para membros) mantêm o mesmo endereço por algumas horas, então o navegador reaproveita o que já baixou e um vídeo do Baú não volta pro começo quando alguém posta. Desligado: um endereço novo a cada leitura, como antes. Nenhum endereço dura mais ligado do que desligado.",
    env: "STABLE_MEDIA_URLS",
    parseEnv: onUnlessOff,
    codeDefault: true,
    // GLOBAL: a chat attachment is signed from its own row, which does not say
    // for which server (a DM has none).
    perServer: false,
  },
  user_stats: {
    description:
      "Conta por pessoa e por dia o tempo em call, o tempo compartilhando tela, as músicas postas na fila e as watch parties assistidas, pra Retrospectiva (desligado: nada novo é gravado).",
    env: "USER_STATS",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  year_recap: {
    description:
      "Retrospectiva: a fita do ano de cada pessoa, de 1º de dezembro a 31 de janeiro (desligado: ninguém vê, a contagem continua). Ligada num servidor, vale pra quem está nele.",
    env: "YEAR_RECAP",
    parseEnv: exactTrue,
    // Off: a small server first (its override), then everybody.
    codeDefault: false,
    // A recap belongs to a person, not a server, so an override here reads as
    // "the people in this server may see theirs". Only ON means anything: see
    // `isYearRecapOnFor` in services/year-recap.ts, the one reader.
    perServer: true,
    clientVia: "GET /api/me/year-recap/config (available)",
  },
  ws_auth_admission: {
    description:
      "Fila na chegada dos sockets: uma rajada de reconexão (deploy) espera na porta do WebSocket, não no pool do Postgres (desligado: todos de uma vez).",
    env: "WS_AUTH_ADMISSION",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  push_fanout_pacing: {
    description:
      "Envio de notificações em fatias, pra um envio grande não travar o servidor (desligado: tudo de uma vez, como antes).",
    env: "PUSH_FANOUT_PACING",
    parseEnv: onUnlessOff,
    codeDefault: true,
    perServer: false,
  },
  ws_shared_deflate: {
    description:
      "Compressão uma vez só por envio em massa: um roster ou mensagem grande para muitos sockets é comprimido uma vez e os mesmos bytes vão para todos (desligado: o ws comprime de novo para cada socket).",
    env: "WS_SHARED_DEFLATE",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  presence_lean_fanout: {
    description:
      "Lista de quem está no canal: manda só o que mudou, entre as máquinas e para os apps, e nada quando nada mudou (desligado: a lista inteira vai para todos de tempos em tempos e cruza as máquinas a cada entrada).",
    env: "PRESENCE_LEAN_FANOUT",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
  call_ring_state: {
    description:
      "Ligação privada: quem ligou fica sabendo se a pessoa está em outra call que ele já consegue ver na pqp, e na hora em que o toque acaba (desligado: nada é dito e o app conta 45 s sozinho).",
    env: "CALL_RING_STATE",
    parseEnv: exactTrue,
    codeDefault: false,
    // A conversation has no server, so there is nothing to override it for.
    perServer: false,
  },
  community_home: {
    description: "Baú (Community Home).",
    env: "COMMUNITY_HOME_ENABLED",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/community-home/config (enabled)",
  },
  party_newcomer_experience: {
    description:
      "Festa para quem chegou agora: chat garantido no celular, faixa que explica a sala, sem convite de app.",
    env: "PARTY_NEWCOMER_EXPERIENCE",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
    clientVia: "GET /api/live-hls/config?serverId= (newcomerExperience)",
  },
  watch_party_server_audience: {
    description:
      "Contagem da festa feita pelo servidor: quem está assistindo agora, sem repetir conta, igual ao painel.",
    env: "WATCH_PARTY_SERVER_AUDIENCE",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
    clientVia: "channel-live and GET /api/channels/:id/live (viewers)",
  },
  watch_party_keep_recording: {
    description:
      "Guardar as gravações de watch party por padrão (desligado: a gravação é escolha de quem apresenta, em Manter gravação). Vale a partir da próxima transmissão.",
    env: "WATCH_PARTY_KEEP_RECORDING",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
  },
  community_home_vip: {
    description: "Posts VIP do Baú (só vale com o Baú ligado).",
    env: "COMMUNITY_HOME_VIP_ENABLED",
    parseEnv: exactTrue,
    codeDefault: false,
    // Every reader knows the server: the feed, unread counts, the latest read,
    // the post write and the push all work from a server id, and the config
    // probe is asked `?serverId=`. Still needs the global `community_home`.
    perServer: true,
    clientVia: "GET /api/community-home/config?serverId= (vipEnabled)",
  },
  bau_payments: {
    description:
      "Baú+: o fã paga o VIP no próprio pqp (Pix). Precisa do Baú e do VIP ligados e de um provedor configurado.",
    env: "BAU_PAYMENTS",
    parseEnv: exactTrue,
    codeDefault: false,
    // Every reader knows the server: the offer, checkout and the creator's
    // plan are routes under `/servers/:id`; a charge, a membership and the
    // sweep's rows each carry their server id.
    perServer: true,
    clientVia: "GET /api/servers/:id/bau-plus (enabled)",
  },
  community_home_translation: {
    description:
      "Tradução automática dos posts do Baú para quem lê em outro idioma.",
    env: "COMMUNITY_HOME_TRANSLATION",
    parseEnv: exactTrue,
    codeDefault: false,
    // Every reader knows the server: the feed read, the single-post read and
    // the background job all work from a post, and a post has a server.
    perServer: true,
    clientVia: "GET /api/servers/:id/home/posts (translationEnabled)",
  },
  bau_mobile_rendition: {
    description:
      "Versão pro celular dos vídeos do Baú: quem posta anexa um segundo corte (vertical) e o celular toca esse.",
    env: "BAU_MOBILE_RENDITION",
    parseEnv: exactTrue,
    codeDefault: false,
    // Every reader knows the server: the feed and post reads hydrate posts of
    // one server, and create / update are routes under `/servers/:id`.
    perServer: true,
    clientVia: "GET /api/servers/:id/home/posts (mobileRenditionEnabled)",
  },
  bau_custom_cover: {
    description:
      "Capa dos vídeos do Baú: quem posta escolhe um frame do vídeo ou sobe uma imagem (desligado: todo mundo vê o primeiro frame, as capas ficam guardadas).",
    env: "BAU_CUSTOM_COVER",
    parseEnv: onUnlessOff,
    // On: it only changes the picture shown before play, and the off switch
    // is here for a misfire seen live. Per server for the same reason as the
    // phone cut: every reader hydrates posts of one server, and create /
    // update are routes under `/servers/:id`.
    codeDefault: true,
    perServer: true,
    clientVia: "GET /api/servers/:id/home/posts (customCoverEnabled)",
  },
  bau_latest_preview: {
    description:
      "Prévia do Baú na lista de canais: o último post com capa enquanto tem novidade, depois uma linha com miniatura (desligado: a linha de antes, só com o número).",
    env: "BAU_LATEST_PREVIEW",
    parseEnv: onUnlessOff,
    // On: it reads what the feed already shows, adds no fan-out, and replaces
    // the unread read instead of adding one. The switch is here for a misfire
    // seen live: off, the route answers 404 and every client goes back to
    // `…/home/unread` and the old row on its next read.
    codeDefault: true,
    // The one reader is a route under `/servers/:id`.
    perServer: true,
    clientVia: "GET /api/servers/:id/home/latest",
  },
  bau_post_push: {
    description:
      "Push de post novo no Baú (celular e navegador): quem não mutou o servidor é avisado quando um post é publicado ou o horário agendado chega.",
    env: "BAU_POST_PUSH",
    parseEnv: exactTrue,
    // Off: a push is the one Baú surface that interrupts people who are not
    // looking at the app. Turned on one server at a time first (its override),
    // then everybody. Needs `community_home` and a configured push transport.
    codeDefault: false,
    // The fan-out starts from a post, and a post has a server.
    perServer: true,
  },
  bau_follow: {
    description:
      "Seguir um Baú: quem gerencia um canal de outro servidor passa a receber ali os posts livres novos deste Baú, como um cartão de encaminhado. Ligado para o servidor DE ORIGEM (o Baú seguido).",
    env: "BAU_FOLLOW",
    parseEnv: exactTrue,
    // Off: the Seguir button is absent, creating a follow is a 404 and nothing
    // is delivered. Turned on for ONE source first (the QG, its override), then
    // any community that asks, with no deploy. It reads the SOURCE: a follow is
    // set up from the source's Baú and delivered when the source publishes.
    codeDefault: false,
    // Every reader knows the source server: the follow routes sit under
    // `/servers/:id/home`, and the delivery job works from a post, which has one.
    perServer: true,
    clientVia: "GET /api/servers/:id/home/follow (enabled)",
  },
  bau_public_posts: {
    description:
      "Página pública de post do Baú (pqp.gg/c/<comunidade>/p/<post>) e o botão Compartilhar: só posts grátis e publicados de comunidade com endereço público.",
    env: "BAU_PUBLIC_POSTS",
    parseEnv: exactTrue,
    // Off: a post that was members' business becomes a page anybody holding the
    // link can read, and an Open Graph card on every network it is pasted into.
    // Turned on one community first (its override), then everybody. Needs
    // `COMMUNITIES_ENABLED` and the Baú on; with either off the page answers
    // 404 like an unknown address.
    codeDefault: false,
    // Every reader starts from a post, and a post has a server: the public
    // read, the cover redirect and the `publicUrl` on a feed post.
    perServer: true,
    clientVia: "publicUrl on GET /api/servers/:id/home/posts",
  },
  community_home_video_captions: {
    description:
      "Legendas automáticas nos vídeos enviados pro Baú (o áudio vai pro Cloudflare Workers AI; a tradução das legendas também precisa da tradução do Baú ligada).",
    env: "COMMUNITY_HOME_VIDEO_CAPTIONS",
    parseEnv: exactTrue,
    // Off: it sends a video's sound to a third party (Cloudflare Workers AI,
    // outside Brazil) and costs money per minute. One server first.
    codeDefault: false,
    // Every reader works from a post, and a post has a server: the enqueue at
    // publish and in the sweep, the worker before it calls the provider (a
    // flip mid-queue drops the job with no call), and every read. Off also
    // HIDES stored captions, so it is a kill switch like voice_note_transcription.
    perServer: true,
    clientVia: "GET /api/servers/:id/home/posts (captions)",
  },
  desktop_share_audio_native: {
    description:
      "Som do compartilhamento de tela no app desktop do Windows por processo (Windows 10 incluso, sem a chamada).",
    env: "DESKTOP_SHARE_AUDIO_NATIVE",
    parseEnv: exactTrue,
    codeDefault: false,
    // The one reader is `GET /api/share/config`, which is asked with the
    // server the call is in; a DM call asks with none and gets the global.
    perServer: true,
    clientVia: "GET /api/share/config (desktopShareAudioNative)",
  },
  share_high_motion_guard: {
    description:
      "Compartilhamento de tela que aguenta jogo em taxa de quadros alta: o cliente mede o encoder e, se travar, baixa um degrau de resolução, depois a taxa de quadros; o app desktop sobe a prioridade dos processos enquanto compartilha.",
    env: "SHARE_HIGH_MOTION_GUARD",
    parseEnv: exactTrue,
    codeDefault: false,
    // Read by `GET /api/share/config`, which the client asks with the server
    // the call is in (a DM call asks with none and gets the global answer).
    perServer: true,
    clientVia: "GET /api/share/config (shareHighMotionGuard)",
  },
  share_fast_start_quality: {
    description:
      "Compartilhamento de tela nítido desde o começo: quem entra na call pede a camada do palco antes da assinatura (sem os primeiros segundos em 360p), e o compartilhamento não é republicado quando a sala passa de 20 pessoas (só o teto da camada de cima muda, sem a imagem sumir pra todo mundo).",
    env: "SHARE_FAST_START_QUALITY",
    parseEnv: exactTrue,
    codeDefault: false,
    // Read by `GET /api/share/config` with the call's server, like the guard:
    // the viewer's and the presenter's clients both ask with it.
    perServer: true,
    clientVia: "GET /api/share/config (shareFastStartQuality)",
  },
  share_game_capture_hint: {
    description:
      "Aviso de jogo em tela cheia exclusiva: no app desktop do Windows, se o compartilhamento chega preto, sem quadros ou cai sozinho enquanto o Windows diz que um jogo ocupa a tela, quem compartilha vê como trocar pra tela cheia em janela.",
    env: "SHARE_GAME_CAPTURE_HINT",
    parseEnv: exactTrue,
    codeDefault: false,
    // Read by `GET /api/share/config` with the call's server, like the guard.
    perServer: true,
    clientVia: "GET /api/share/config (shareGameCaptureHint)",
  },
  desktop_hidden_video_pause: {
    description:
      "App desktop: com a janela minimizada ou escondida na bandeja, para de receber as câmeras e telas da call (o áudio continua), como o navegador já faz numa aba escondida. Precisa de uma versão do app que avise a página.",
    env: "DESKTOP_HIDDEN_VIDEO_PAUSE",
    parseEnv: exactTrue,
    // Off: a wrong "hidden" is a frozen picture, and only macOS was measured.
    codeDefault: false,
    // Global: a fact about the device's window, and DM calls have no server.
    perServer: false,
    clientVia: "GET /api/share/config (desktopHiddenVideoPause)",
  },
  linux_desktop_system_audio: {
    description:
      "Som do computador no compartilhamento de tela do app desktop no Linux (sem a chamada; precisa de PulseAudio ou PipeWire).",
    env: "LINUX_DESKTOP_SYSTEM_AUDIO",
    parseEnv: exactTrue,
    codeDefault: false,
    // Global on purpose. The client's three readers
    // (`lib/linux-shell-share-audio.ts`, the call-stage hint, `use-voice`) ask
    // `GET /api/share/config` without a server and keep one answer for the
    // whole page, so a per-server override would be accepted by the dashboard
    // and never read: a switch that looks on and does nothing. Make it
    // per-server together with a client that asks with the call's server.
    perServer: false,
    clientVia: "GET /api/share/config (linuxDesktopSystemAudio)",
  },
  mac_desktop_system_audio: {
    description:
      "Som do computador no compartilhamento de tela do app desktop no Mac (macOS 14.2 ou mais novo; sem a chamada; pede a permissão Gravação de Áudio do Sistema). Ligado por padrão: desligar é o interruptor de emergência.",
    env: "MAC_DESKTOP_SYSTEM_AUDIO",
    // ON by default (Rafael, 2026-11-05): a Mac share carries sound like the
    // other platforms do (Windows 11, the phones). Only Linux ships dark. The
    // flag is the live kill switch; `false` / `0` / `off` turns it off.
    parseEnv: onUnlessOff,
    codeDefault: true,
    // Global on purpose, for the same reason as `linux_desktop_system_audio`:
    // the client reads `GET /api/share/config` without a server and keeps one
    // answer per page, so a per-server override would be accepted by the
    // dashboard and never read.
    perServer: false,
    clientVia: "GET /api/share/config (macDesktopSystemAudio)",
  },
  share_sound_promotion: {
    description:
      "Celular que só manda o som da tela pelo servidor de voz (iPhone) leva a chamada ponto a ponto (DM ou servidor pequeno) pro servidor de voz quando começa a compartilhar, e a tela vai com som (desligado: o celular apresenta só a imagem, como antes).",
    env: "SHARE_SOUND_PROMOTION",
    parseEnv: onUnlessOff,
    codeDefault: true,
    // Global on purpose: the trigger fires in a DM or group call, which has
    // no server for a per-server override to name.
    perServer: false,
  },
  party_fast_start: {
    description:
      "Primeiro quadro mais rápido no watch party (só cliente: pré-carrega o player, adia a animação de espera e mostra o andamento).",
    env: "PARTY_FAST_START",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
    clientVia: "GET /api/live-hls/config (fastStart)",
  },
  watch_camera_sync: {
    description:
      "Câmera de quem apresenta no compasso do filme (só cliente: o player da câmera acompanha o relógio do filme, com até 5 % de velocidade ou um salto; o filme nunca é mexido).",
    env: "WATCH_CAMERA_SYNC",
    parseEnv: exactTrue,
    // Off until it has been checked by hand on a real party: measured on the
    // real player (the PR that added it has the numbers), but turned on one
    // server at a time from the dashboard, then globally.
    codeDefault: false,
    // The only reader is `GET /api/live-hls/config?serverId=`, which knows
    // the server; the deployment-wide answer is the global value.
    perServer: true,
    clientVia: "GET /api/live-hls/config (cameraSync)",
  },
  audience_mode: {
    description:
      "Modo plateia nas calls: quem modera liga com um toque e só a staff e quem ela liberar falam; o resto vê o motivo no microfone e pede a palavra levantando a mão.",
    env: "AUDIENCE_MODE",
    parseEnv: exactTrue,
    // Off until it has been run on a real call: one server first (its
    // override), then everybody. See docs/plans/AUDIENCE_MODE.md.
    codeDefault: false,
    // Every reader knows the server: the client asks
    // `GET /api/voice/config?serverId=` with the call's server, and the
    // server side reads it per room with the channel's server in hand. Off
    // for a server also switches off a session already running there (the
    // sweep in ws/voice.ts), so this is the kill switch as well.
    perServer: true,
    clientVia: "GET /api/voice/config?serverId= (audienceMode)",
  },
  soundboard: {
    description:
      "Soundboard nas calls: quem pode falar toca clipes curtos (até 5,2 s) que todo mundo na sala ouve, e a staff sobe os sons do servidor nas configurações (desligado: o botão e a aba somem e o servidor recusa o clipe).",
    env: "SOUNDBOARD",
    parseEnv: exactTrue,
    // Off: the migration grants USE_SOUNDBOARD to @everyone on every server,
    // communities included, so the bit alone would turn it on everywhere at
    // once. One server first (its override), then everybody.
    codeDefault: false,
    // Every reader knows the server: the play gate and the seat's grant read
    // the call's server, the upload routes have it in the path, and the client
    // asks `GET /api/voice/config?serverId=`. Off also refuses plays in a call
    // already running, so it is the kill switch.
    perServer: true,
    clientVia: "GET /api/voice/config?serverId= (soundboard)",
  },
  attachment_pin_copy: {
    description:
      "Cópia do anexo no envio: a pqp copia o arquivo para um lugar onde quem enviou não consegue mais trocar, e verifica essa cópia antes de publicar (se a cópia falha, o arquivo é recusado; desligado: verifica o próprio upload, como sempre foi).",
    env: "ATTACHMENT_PIN_COPY",
    parseEnv: exactTrue,
    // Off: it adds one storage round trip to every send with a file. One
    // server first, watching `attachmentPin` on the metrics, then everybody.
    codeDefault: false,
    // The one reader is the send, which knows the channel's server (a
    // conversation reads the global value).
    perServer: true,
  },
  custom_bots: {
    description:
      "Bots do servidor: a staff cria um bot com nome, personalidade e conhecimento, e ele responde quando alguém menciona ou responde a ele nos canais escolhidos (a pqp paga o modelo; desligado: a aba some e nenhum bot responde).",
    env: "CUSTOM_BOTS",
    parseEnv: exactTrue,
    // Off: every reply is a model call pqp pays for. One server first (its
    // override), then everybody once the daily ceilings are proven.
    codeDefault: false,
    // Every reader knows the server: the trigger reads the channel's server,
    // the runner re-reads it before calling the model (so off silences a reply
    // already queued), and the client asks `GET /api/bots/config?serverId=`.
    perServer: true,
    clientVia: "GET /api/bots/config?serverId= (enabled)",
  },
  bot_test_chat: {
    description:
      "Conversa de teste no assistente de bot: antes de criar, a staff troca umas mensagens com o bot pra ver o jeito dele (cada turno é uma chamada de modelo; limite diário por pessoa).",
    env: "BOT_TEST_CHAT",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
    clientVia: "GET /api/bots/config?serverId= (testChat)",
  },
  voice_audio_self_heal: {
    description:
      "Call que se conserta sozinha: percebe mic que parou de mandar som e call que parou de tocar, tenta arrumar sem ninguém notar e, se não der, mostra \"Arrumar\" com um toque (desligado: nada disso roda).",
    env: "VOICE_AUDIO_SELF_HEAL",
    parseEnv: onUnlessOff,
    // On: the repairs are the ones the call already does on its own (reopen
    // the mic, replay an element, resubscribe, ICE restart), each bounded per
    // call, and the off switch is here for a misfire seen live. Global, not
    // per server: half of the reports are DM calls, which have no server.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (audioSelfHeal)",
  },
  voice_calm_detector: {
    description:
      "Detector de quem está falando no app web, num temporizador (20 vezes por segundo, 4 com a janela escondida) em vez de a cada quadro da tela, que acordava o navegador e a GPU 120 vezes por segundo numa call vazia (desligado: o laço por quadro de antes).",
    env: "VOICE_CALM_DETECTOR",
    parseEnv: onUnlessOff,
    // On: a call alone in a silent room measured 10 % of a core in headless
    // Chromium with the per-frame loop (the only thing waking the page),
    // 21-24 % with a repeating tone. The ring, the music ducking and the
    // transmit gate behave as before (the gate keeps its own 16 ms clock). Off
    // is the old loop on the client's next config refresh, mid-call. Global:
    // the detector belongs to the device, and a DM call has no server.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (calmDetector)",
  },
  instant_switch: {
    description:
      "Voltar pra um canal ou servidor aberto há pouco mostra na hora o que estava lá, e a cópia nova entra por cima quando a API responde (desligado: tela de espera até responder). Só na memória da aba, por até 10 minutos.",
    env: "INSTANT_SWITCH",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/voice/config (instantSwitch)",
  },
  voice_fast_join: {
    description:
      "Entrar na call sem esperar o som de entrada: no computador, o microfone abre e a pessoa senta na hora do clique, uns 0,6 s mais cedo, com o som tocando por cima (desligado: tudo espera o som acabar). No celular continua esperando.",
    env: "VOICE_FAST_JOIN",
    parseEnv: exactTrue,
    // Off until somebody has listened to it with a Bluetooth headset: opening
    // the microphone there can switch the headset's mode and cut the sound.
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/voice/config (fastJoin)",
  },
  raised_hand_sticky: {
    description:
      "Mão levantada que fica: só quem levantou, quem modera ou sair da call abaixa a mão. Liberar o microfone na plateia não abaixa mais, clicar na própria mão abaixa, e quem modera ganha \"Baixar todas\" (desligado: liberar o microfone na plateia abaixa a mão, sem clique na mão e sem \"Baixar todas\").",
    env: "RAISED_HAND_STICKY",
    parseEnv: onUnlessOff,
    // On: Rafael's call, after a table that runs RPG initiative over calls
    // asked for the hand to be a place in the turn order that only a person
    // or a moderator takes down. The kill switch restores the audience-mode
    // side effect (allowing somebody to speak lowers their hand) and hides
    // the new controls. Global: the server's lowering rules read it with no
    // server in hand on some paths, and a DM call has no server to override.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (raisedHandSticky)",
  },
  clean_voice_default: {
    description:
      "Voz limpa como padrão do microfone: quem nunca escolheu a redução de ruído neste aparelho começa na Voz limpa (RNNoise), se o navegador aguenta e o aparelho tem 4 núcleos ou mais; quem já escolheu um modo fica onde está (desligado: volta pro filtro do navegador na hora, até no meio da call).",
    env: "CLEAN_VOICE_DEFAULT",
    parseEnv: onUnlessOff,
    // On: decided 2026-10-20. The kill switch is for what the doc said had to
    // be heard first (a low-end Android, a two-hour call): off moves every
    // device that never chose back to the browser's suppressor on the next
    // config refresh, because a default is never written to storage. Global,
    // not per server: the microphone belongs to the device, and a DM call has
    // no server. Client-only.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (cleanVoiceDefault)",
  },
  message_list_windowing: {
    description:
      "Lista de mensagens que só monta o que está perto da tela (janela de linhas) e só monta a barra de reação e os tooltips de uma mensagem quando o mouse ou o foco chega nela. Sem isso, cada mensagem carregada fica montada: 2.000 mensagens passavam de 1 GB e 100 mil nós no app desktop. Desligado: volta a montar todas as linhas, na hora (abas abertas no próximo refresh da config).",
    env: "MESSAGE_LIST_WINDOWING",
    parseEnv: onUnlessOff,
    // On: the point is that nobody has to remember to turn it on. The kill
    // switch is for a scroll anchoring or focus problem seen live: off puts
    // every client back on the old list (every row mounted, `content-visibility`
    // only) on its next config refresh, with nothing to migrate. Global: it is
    // a rendering strategy of the client and a DM has no server. Client-only.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (messageListWindowing)",
  },
  voice_gate: {
    description:
      "Porta de voz da Voz limpa: depois do RNNoise, um expansor adaptativo abaixa uns 20 dB o que sobra entre as falas (sem cortar seco, com antecipação pra não comer o começo das palavras). Desligado: a Voz limpa volta a ser só o RNNoise, na hora, até no meio da call.",
    env: "VOICE_GATE",
    parseEnv: onUnlessOff,
    // On: the gate only ever attenuates the gaps and fails open to the plain
    // RNNoise chain. The switch is for the thing no bench can say, how it
    // sounds on a real voice in a real room: off bypasses every running gate
    // on the next config refresh (a message to the worklet, no rebuild, no
    // rejoin) and builds no new one. Global: the microphone belongs to the
    // device and a DM call has no server. Client-only.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/voice/config (voiceGate)",
  },
  watch_now_banner: {
    description:
      "Faixa \"Assistir\" (só cliente: quem está num canal de texto vê que alguém compartilha a tela ou que uma watch party está no ar, e entra com um toque, sem microfone).",
    env: "WATCH_NOW_BANNER",
    parseEnv: exactTrue,
    // Off so it can go on for one server first, then globally. The banner is
    // derived on the client from frames it already holds, so there is nothing
    // else to switch.
    codeDefault: false,
    // The only reader is `GET /api/live-hls/config?serverId=`, which knows the
    // server; the deployment-wide answer (what a DM reads) is the global value.
    perServer: true,
    clientVia: "GET /api/live-hls/config?serverId= (watchNowBanner)",
  },
  stream_start_notifications: {
    description:
      "Aviso de início de transmissão (quando alguém começa a compartilhar a tela ou uma watch party entra no ar, avisa quem pediu, com limites: servidor pequeno por padrão, 20 s de estabilidade, 1 aviso por canal a cada 30 min).",
    env: "STREAM_START_NOTIFICATIONS",
    parseEnv: exactTrue,
    // Off: this is the one that can interrupt people, so it is separate from
    // the banner and turned on one server at a time. Large servers and
    // communities notify nobody by default even with it on.
    codeDefault: false,
    // The decision runs where the share starts and knows the channel, so the
    // server is always in hand; the client reads it per server too.
    perServer: true,
    clientVia: "GET /api/live-hls/config?serverId= (streamStartNotifications)",
  },
  live_preview: {
    description:
      "Prévia ao vivo sem conta: em comunidade, quem abre o link sem estar logado e confirma a idade assiste a watch party no navegador por alguns minutos (LIVE_PREVIEW_SECONDS, padrão 5 min), sem chat e sem microfone, e depois é chamado a criar conta.",
    env: "LIVE_PREVIEW",
    parseEnv: exactTrue,
    // Off: it opens a door to people with no account, so it goes on for one
    // community first (its override), then wider. Off also changes nothing in
    // what the public endpoints answer.
    codeDefault: false,
    // Every reader holds the channel's server: the public listing resolves the
    // community first, the start route reads the channel row, and the playlist
    // proxy re-checks the channel it is serving.
    perServer: true,
    clientVia: "GET /api/public/live-preview/communities/:slug (livePreview)",
  },
  desktop_notify_default_on: {
    description:
      "Notificações padrão (só cliente: no app desktop o banner do sistema já vem ligado, DMs e servidores têm níveis padrão separados, e o servidor fica em só menções; no navegador, depois da primeira DM ou menção com a aba escondida, aparece um cartão único pra ativar).",
    env: "DESKTOP_NOTIFY_DEFAULT_ON",
    parseEnv: exactTrue,
    // Off until it has been checked on a real desktop build: turning it on
    // changes what banners an account that never opened the settings gets.
    codeDefault: false,
    // `GET /api/push/config` has no server in hand and the client keeps one
    // answer per page: a per-server override would never be read.
    perServer: false,
    clientVia: "GET /api/push/config (desktopNotifyDefaultOn)",
  },
  voice_notes: {
    description:
      "Mensagens de voz: segurar o microfone no chat grava e manda um áudio com a duração e a onda, como no WhatsApp.",
    env: "VOICE_NOTES",
    parseEnv: exactTrue,
    // Off until the recorder has been used on a real server: one server
    // first (its override), then everybody. See the voice notes plan.
    codeDefault: false,
    // Every reader knows the server: the mint checks the channel's server
    // (a conversation reads the global value), and the client asks
    // `GET /api/attachments/config?serverId=` with the server it is in.
    // Off also stops new notes being minted, so it is the kill switch; notes
    // already sent stay readable.
    perServer: true,
    clientVia: "GET /api/attachments/config?serverId= (voiceNotes)",
  },
  voice_note_transcription: {
    description:
      "Transcrição de mensagens de voz: o texto aparece embaixo do áudio. Em conversa sai na hora; em canal de servidor só quando alguém pede.",
    env: "VOICE_NOTE_TRANSCRIPTION",
    parseEnv: exactTrue,
    // Off: it sends audio to a third party (Cloudflare Workers AI) and costs
    // money per minute. One server first, then everybody.
    codeDefault: false,
    // Every reader knows the note, and so its channel's server: the enqueue at
    // send, the worker before it calls the provider (a flip mid-queue costs
    // nothing), the lazy request route and every read. A conversation reads
    // the global value. Off also HIDES stored transcripts on read, so it is a
    // real kill switch and not just "stop making new ones".
    perServer: true,
    // Served as `voiceTranscription` on `GET /api/attachments/config?serverId=`,
    // but no client reads it yet, so no `clientVia`: the contract test
    // (`flag-client-contract.test.ts`) would rightly fail a field nobody
    // reads. The client PR that reads it adds the line back.
  },
  notify_open_channel: {
    description:
      "Aviso do canal aberto (só cliente: com a janela minimizada, escondida ou sem foco, uma mensagem no canal ou na conversa que está aberta vira banner do sistema, respeitando nível, mudo e não perturbe).",
    env: "NOTIFY_OPEN_CHANNEL",
    parseEnv: exactTrue,
    // Off until it has been checked on a real desktop: the open channel used to
    // be the one place that never raised a banner, so turning it on changes
    // what a blurred window does for everybody who has banners enabled.
    codeDefault: false,
    // The client asks `GET /api/push/config`, which has no server in hand, and
    // keeps one answer per page: a per-server override would never be read.
    perServer: false,
    clientVia: "GET /api/push/config (notifyOpenChannel)",
  },
  push_attention_gate: {
    description:
      "Push pelo que a pessoa está olhando: o celular recebe a notificação a menos que um app ou aba esteja na frente dela e ativo. Desligado, qualquer conexão aberta em qualquer lugar (uma aba esquecida, o desktop minimizado) cala o celular.",
    env: "PUSH_ATTENTION_GATE",
    parseEnv: exactTrue,
    // Off until the clients that report attention are out (web and desktop
    // first) and `pushSkipped` / `pushAttentionPassed` have been read on a
    // real day. A socket that never reports it counts as foreground unless
    // idle, so turning this on cannot double-notify an old build.
    codeDefault: false,
    // Global: the decision is about a person's sockets, not about a server,
    // and the call and DM paths have no server at all.
    perServer: false,
  },
  client_wait_for_socket: {
    description:
      "Desligar o carregamento antecipado de mensagens: o cliente web ou desktop volta a pedir as primeiras mensagens só depois que o WebSocket conecta (mais lento em rede lenta). Vale a partir da próxima carga. Desligado (normal): pede na hora.",
    env: "CLIENT_WAIT_FOR_SOCKET",
    parseEnv: exactTrue,
    codeDefault: false,
    // Read on `/api/me`, before the client has chosen a server.
    perServer: false,
    clientVia: "GET /api/me (waitForSocket)",
  },
  client_force_update: {
    description:
      "Empurrar atualização: todo cliente web ou desktop fora do último build recebe o aviso na hora, sem esperar o horário diário (09:00 UTC), e o ícone de atualização fica em destaque. Não bloqueia a tela de ninguém e não recarrega ninguém numa call. Desligue quando o build bom já estiver na mão de todo mundo.",
    env: "CLIENT_FORCE_UPDATE",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/client-update/config (forceUpdate)",
  },
  client_start_spread: {
    description:
      "Freio de carga inicial: o cliente web ou desktop volta a esperar de 0 a 3 s (aleatório) antes de carregar o app. Vale a partir da carga seguinte à que ouviu a resposta (quem nunca abriu o app não espera). Desligado (normal): abre na hora.",
    env: "CLIENT_START_SPREAD",
    parseEnv: exactTrue,
    codeDefault: false,
    // Decided before the client knows any server.
    perServer: false,
    clientVia: "GET /api/me (startSpread)",
  },
  client_force_update_in_call: {
    description:
      "Atualização crítica: com \"Empurrar atualização\" ligada (ou CLIENT_MIN_BUILT_AT), o cliente recarrega sozinho mesmo no meio de uma call e mostra a tela \"atualização necessária\". É a única coisa que bloqueia a tela, e derruba quem está em call: só para um conserto crítico, e desligue assim que o build bom estiver no ar.",
    env: "CLIENT_FORCE_UPDATE_IN_CALL",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/client-update/config (interruptCalls)",
  },
  send_fewer_trips: {
    description:
      "Mensagem chega antes: no envio, as leituras do banco que não dependem uma da outra saem juntas e as que não valem pra canal de servidor são puladas. As regras (acesso, permissão, bloqueio, modo lento, automod) são as mesmas, na mesma ordem.",
    env: "SEND_FEWER_TRIPS",
    parseEnv: exactTrue,
    // Off until it has carried real messages on production.
    codeDefault: false,
    // Read once per send, before the channel (and so the server) is known.
    perServer: false,
  },
  mention_ids_from_db: {
    description:
      "Menção de cargo (@cargo) avisa de verdade: o selo ao vivo e o push usam as pessoas que a mensagem registrou, não só o @usuário digitado (desligado: só quem foi citado pelo nome recebe).",
    env: "MENTION_IDS_FROM_DB",
    parseEnv: exactTrue,
    // Off until a role mention has been seen to notify on a real server.
    codeDefault: false,
    // Read once per send, on the instance that took it, where the server is
    // known but a conversation has no roles: global on purpose.
    perServer: false,
  },
  newcomer_invite_moment: {
    description:
      "Chama teus amigos (só cliente): quem chegou sem convite e só está em comunidades públicas (o QG) vê uma faixa pra criar uma sala e mandar o link, e a lista de primeiros passos para de contar o QG como sala.",
    env: "NEWCOMER_INVITE_MOMENT",
    parseEnv: exactTrue,
    // Off until the strip has been seen on production by a real newcomer.
    codeDefault: false,
    // About an account, not a server: the strip asks whether ANY of your
    // servers is a room of your own, and the hub's checklist has no server in
    // hand. A per-server override would never be read.
    perServer: false,
    clientVia: "GET /api/onboarding/config (inviteMoment)",
  },
  first_night_test: {
    description:
      "Teste da primeira noite: de quem chega sozinho (sem convite nem intenção de entrar em algum lugar), metade ganha uma sala já criada com um link que não vence e, se tiver gente numa call do QG, um botão pra entrar nela. A outra metade segue como hoje. Desligado, ninguém entra no teste e todo mundo vê o de hoje.",
    env: "FIRST_NIGHT_TEST",
    parseEnv: exactTrue,
    // Off: it is started by hand, once, and left alone until it has its
    // numbers (docs/FIRST_NIGHT_TEST.md).
    codeDefault: false,
    // About an account with no server of its own yet.
    perServer: false,
    clientVia: "GET /api/onboarding/first-night (active)",
  },
  conversations_home: {
    description:
      "Conversas (só cliente): a porta das DMs na barra ganha nome e mostra quem te escreveu, a lista vira estilo WhatsApp (presença, prévia, digitando, fixadas, filtros), Nova conversa já lista os amigos e Ctrl/Cmd+K vira \"ir pra\".",
    env: "CONVERSATIONS_HOME",
    parseEnv: exactTrue,
    // Off until QA has walked it on both themes with two accounts.
    codeDefault: false,
    // About a person's conversations, which belong to no server.
    perServer: false,
    clientVia: "GET /api/dms/config (home)",
  },
  conversations_home_phone_tabs: {
    description:
      "Conversas no celular (só cliente, precisa de Conversas ligado): no navegador do celular a barra de servidores sai e entra uma barra embaixo com Conversas, Servidores e Tu. Abre na última aba usada; quem nunca escolheu começa em Servidores.",
    env: "CONVERSATIONS_HOME_PHONE_TABS",
    parseEnv: exactTrue,
    // The riskiest half (it moves the whole phone shell), so it has its own
    // switch: desktop can go first and this can be turned off alone.
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/dms/config (phoneTabs)",
  },
  forum_channels: {
    description:
      "Canais fórum: posts com título, tags e respostas, em vez de um chat corrido (desligado: ninguém cria fórum nem post novo; o que já existe continua aberto pra ler e responder).",
    env: "FORUM_CHANNELS",
    parseEnv: exactTrue,
    // Off: one server first (its override), then everybody once the web and
    // the phones handle forums. See docs/plans/FORUM_CHANNELS.md.
    codeDefault: false,
    // Every reader knows the server: the create-channel route starts from a
    // server, the forum routes from a channel, and the client asks
    // `GET /api/forum/config?serverId=`. The Discord import is the exception
    // (a new server has no override yet) and asks without one: global only.
    perServer: true,
    clientVia: "GET /api/forum/config?serverId= (enabled)",
  },
  forum_announcement: {
    description:
      "Aviso do fórum (só cliente): quem é membro do servidor vê uma vez um cartão no canto, \"O fórum abriu\", com Abrir o fórum e Agora não. Só aparece com o forum_channels ligado no mesmo servidor e um canal fórum que a pessoa enxerga; nunca numa call, compartilhando, numa watch party ou digitando.",
    env: "FORUM_ANNOUNCEMENT",
    parseEnv: exactTrue,
    // Off: a campaign is switched on for one server (the QG) from the
    // dashboard and off again when it has done its job.
    codeDefault: false,
    // The client asks `GET /api/forum/config?serverId=` for the server it has
    // open; nothing else reads it.
    perServer: true,
    clientVia: "GET /api/forum/config?serverId= (announce)",
  },
  jam_channels: {
    description:
      "Canais jam: músicas em que cada pessoa grava uma faixa (violão, baixo, voz...) e tudo toca junto (desligado: ninguém cria canal jam, música nem faixa nova; o que já existe continua aberto pra ouvir e dá pra apagar).",
    env: "JAM_CHANNELS",
    parseEnv: exactTrue,
    // Off: one server first (its override), then everybody. See docs/JAM.md.
    codeDefault: false,
    // Every reader knows the server: the create-channel route starts from a
    // server, the jam routes from a channel or a song (which names its
    // server), and the client asks `GET /api/jam/config?serverId=`.
    perServer: true,
    clientVia: "GET /api/jam/config?serverId= (enabled)",
  },
  jam_beta_notice: {
    description:
      "Aviso da beta da Jam: quem pediu a Jam pra esse servidor na lista da beta é avisado uma vez, \"A Jam chegou no {servidor}\" (cartão no app, aviso ao vivo e push), quando o jam_channels é ligado ali; salvar de novo o interruptor do servidor reenvia só pra quem ainda não foi avisado. Desligado, a aprovação fica registrada e ninguém é avisado. Fora isso é só cliente: quem é membro do servidor vê uma vez um cartão no canto, \"A Jam tá no servidor\", dizendo que o servidor está entre os primeiros a testar. Com canal jam: Abrir a Jam. Sem canal jam: Criar a Jam, só pra quem pode criar (quem não pode só vê o cartão depois que existir um canal). Só aparece com o jam_channels ligado no mesmo servidor; nunca numa call, compartilhando, numa watch party ou digitando. Com o jam_announcement ligado (o lançamento público) o cartão público é o dono do momento e este não aparece.",
    env: "JAM_BETA_NOTICE",
    parseEnv: exactTrue,
    // Off: the closed beta is switched on for a few chosen servers (the
    // override) beside `jam_channels`, and off again when the public launch
    // takes over. Only `true`.
    codeDefault: false,
    // The client asks `GET /api/jam/config?serverId=` for the server it has
    // open; the server reads it per server when an operator write approves the
    // Jam beta list's requests (`services/jam-beta-approval.ts`).
    perServer: true,
    clientVia: "GET /api/jam/config?serverId= (betaNotice)",
  },
  report_attachment_preview: {
    description:
      "Moderação: no cartão de uma denúncia, o botão Mostrar que abre, borrado e só com um clique, a imagem ou o gif da mensagem denunciada. Desligado: a lista de anexos (tipo, veredito do scanner) continua aparecendo, só o botão e a rota somem.",
    env: "REPORT_ATTACHMENT_PREVIEW",
    parseEnv: exactTrue,
    // Off: it lets a person look at what somebody else reported. Turn it on
    // globally once the instance moderators have read the runbook; the
    // guardrails (docs/CONTENT_SAFETY.md) hold with it on.
    codeDefault: false,
    // A report belongs to a server only some of the time (a conversation
    // report has none) and the reader is an instance moderator, who is not
    // "in" any server: global only.
    perServer: false,
    clientVia: "GET /api/reports/all, /api/servers/:id/reports (attachments[].preview)",
  },
  emulator_room: {
    description:
      "Sala de emulador (só local): uma janela no servidor onde cada pessoa abre, do próprio computador, um jogo que ela tem, num emulador que roda no navegador dela. O pqp não fornece jogo nenhum, o arquivo nunca sai do navegador e não existe sala compartilhada. Desligado: o item some do menu do servidor. Não ligue antes da revisão do advogado (docs/EMULATOR_ROOM.md).",
    env: "EMULATOR_ROOM",
    parseEnv: exactTrue,
    // Off, and it stays off until the lawyer review in docs/EMULATOR_ROOM.md is
    // done. One server first (its override), never globally by default.
    codeDefault: false,
    // The client asks `GET /api/emulator/config?serverId=` with the server it is
    // in. Nothing server side reads it beyond that answer: the emulator is
    // entirely in the browser and no route touches a game file.
    perServer: true,
    clientVia: "GET /api/emulator/config?serverId= (enabled)",
  },
  nudge: {
    description:
      "Chamar a atenção: em DM entre amigos, um toque chacoalha a janela do outro (com som) e deixa uma linha na conversa. Desligado, o servidor recusa todo pedido e os apps escondem o botão.",
    env: "NUDGE",
    parseEnv: exactTrue,
    // Off until the web build that draws the line and the shake is live, and
    // one phone build renders the pill: before that, an old client shows a
    // bare 📳 bubble, which is readable but not the feature.
    codeDefault: false,
    // Conversations have no server: a per-server override would never be
    // read. Checked on every nudge frame, so off is a real kill switch (the
    // server refuses the frame whatever a stale client thinks).
    perServer: false,
    clientVia: "GET /api/fun/config (nudge)",
  },
  community_listing_nudge: {
    description:
      "Card único pro dono de comunidade com endereço público e fora do diretório: pergunta se quer aparecer no diretório. Só aparece pra sala que passa no filtro do diretório.",
    env: "COMMUNITY_LISTING_NUDGE",
    parseEnv: onUnlessOff,
    // On: the card asks once and only an owner can answer it. This is the
    // switch to stop asking, not a rollout.
    codeDefault: true,
    // About an owner across all their rooms: the route picks the room.
    perServer: false,
    clientVia: "GET /api/communities/listing-nudge (listingNudge)",
  },
  retro_look: {
    description:
      "Modo 2005 (só cliente): o visual escondido que a pessoa acha com /2005. Ligado por padrão; é o interruptor de emergência: desligado, quem estava nele volta pro visual padrão no próximo refresh da config e o atalho some.",
    env: "RETRO_LOOK",
    parseEnv: onUnlessOff,
    // On: a kill switch, not a rollout. Off only if the look breaks.
    codeDefault: true,
    // A look belongs to a person, not a server.
    perServer: false,
    // Read by `client/src/lib/retro-look.ts`, only in a browser that found the
    // look; a `false` paints the look underneath and hides tile and command.
    clientVia: "GET /api/fun/config (retroLook)",
  },
  pqp_look: {
    description:
      "Visual \"pqp (novo)\": mostra a opção em Configurações > Aparência. Desligado por padrão. Só decide quem VÊ a opção: quem já escolheu continua com o visual, ligado ou desligado.",
    env: "PQP_LOOK",
    parseEnv: exactTrue,
    codeDefault: false,
    // A look belongs to a person, not a server.
    perServer: false,
    // Read by `client/src/lib/pqp-look.ts` when the picker opens. Anything but
    // `true` hides the tile, an older API that lacks the field included.
    clientVia: "GET /api/fun/config (pqpLook)",
  },
  stories: {
    description:
      "Stories nos servidores: fotos, vídeos de até 30 s e textos que somem em 24 h, com o anel no topo da lista de canais.",
    env: "STORIES",
    parseEnv: exactTrue,
    // Off: one server first (the QG, by its override), then everybody.
    codeDefault: false,
    // Every reader knows the server: the strip and every route under
    // `/servers/:id`, and a story's reads work from its server audiences.
    // Off for a server hides its strip and refuses its routes; nothing is
    // deleted, and the expiry sweep keeps running, so bytes never outlive
    // the 24 h promise because a flag moved.
    perServer: true,
    // No `(field)`: the contract test would ask for a client reader, and the
    // clients that read it land after the server.
    clientVia: "GET /api/stories/config + GET /api/servers/:id/stories",
  },
  stories_friends: {
    description:
      "Stories pros amigos: o mesmo story vai pra quem é teu amigo, com a faixa no topo das Conversas.",
    env: "STORIES_FRIENDS",
    parseEnv: exactTrue,
    // Off until the Conversas redesign lands and the per-server test is
    // judged: the friends audience crosses servers, so it waits.
    codeDefault: false,
    // About a friendship, not a server: nothing that reads it has a server.
    perServer: false,
    clientVia: "GET /api/stories/config + GET /api/stories/friends",
  },
  stories_eager_uploads: {
    description:
      "Stories: o arquivo começa a subir assim que a pessoa o tem, antes do Postar, e o Postar só cria e publica. Ligado por padrão; é o interruptor de emergência: desligado, a rota de upload adiantado responde 404 e o app cai no fluxo de sempre (criar, subir, publicar).",
    env: "STORIES_EAGER_UPLOADS",
    parseEnv: onUnlessOff,
    // On: a kill switch, not a rollout. The plain flow is the whole fallback.
    codeDefault: true,
    // About the deployment's storage and traffic, not a server.
    perServer: false,
    // Web and the phones read `eagerUploads` from the stories config; a client
    // that never asks still gets a 404 from the route and falls back by itself.
    // No `(field)`: the contract test would ask for a client reader, and the
    // clients that read it land after the server.
    clientVia: "GET /api/stories/config + POST /api/stories/uploads",
  },
  age_gate_readback: {
    description:
      "Portão de idade: antes de enviar, a data aparece escrita por extenso (\"Tu nasceu em 3 de dezembro de 2008\") com Está certo / Corrigir. Desligado, volta o envio direto.",
    env: "AGE_GATE_READBACK",
    parseEnv: onUnlessOff,
    // On: a kill switch, not a rollout. Off is exactly today's direct submit.
    codeDefault: true,
    // About the sign-up screen of an account that belongs to no server.
    perServer: false,
    // Served on /api/me while the gate is pending: it is the only route a
    // pending account may call besides the declaration. No `(field)` for the
    // contract test, whose readers are config routes.
    clientVia: "GET /api/me (ageGateReadback, only while ageGate is pending)",
  },
  mixed_channel_list: {
    description:
      "Lista de canais só com categorias: tipos misturados em cada categoria, a ordem que o gerente escolher, e um servidor novo nasce com a categoria Canais.",
    env: "MIXED_CHANNEL_LIST",
    parseEnv: exactTrue,
    // Off: the QG first (override, then the operator's migrate), a day on web
    // and on the phones already in the stores, then a few servers, then on.
    codeDefault: false,
    // Every reader knows the server: the config route, the migration job (it
    // reads the overrides to find its work) and the legacy-create rule. The
    // global answer alone also decides how a NEW server is born.
    perServer: true,
    // No `(field)`: the clients that read `mixed` land after the server.
    clientVia: "GET /api/servers/:id/channel-layout",
  },
  forward_messages: {
    description:
      "Encaminhar: mandar um post do Baú ou uma mensagem pra outro canal ou DM como um card que diz de onde veio. Desligado, o servidor recusa (404) e os apps escondem a ação; os cards que já foram enviados continuam aparecendo.",
    env: "FORWARD_MESSAGES",
    parseEnv: exactTrue,
    // Off until the web and the phones draw the card: before that, an old
    // client shows the plain fallback line, which is readable but not the
    // feature.
    codeDefault: false,
    // A forward fans out to many servers and to conversations (no server), so
    // a per-server override would never be read. Checked on every request, so
    // off is a real kill switch whatever a stale client thinks.
    perServer: false,
    clientVia: "GET /api/forwards/config",
  },
  default_text_filter: {
    description:
      "Filtro de texto embutido do pqp (ofensa discriminatória, ameaça e conteúdo sexual com crianças, em inglês, português e espanhol) em mensagem de servidor, post, comentário e nome. Desligado por padrão: nada é filtrado até alguém ligar. Ligado aqui (global ou por servidor), vale para o servidor a não ser que o dono tenha escolhido o contrário nas configurações do AutoMod. Mensagem direta e de grupo nunca é lida.",
    env: "DEFAULT_TEXT_FILTER",
    parseEnv: exactTrue,
    // OFF by default (Rafael, 2026-11-05: no filtering unless somebody asks).
    // Per server so the operator can turn it on for one hall (the App Review
    // demo community) or for everybody; a server's owner has their own switch
    // on top (`server_text_filter_settings`, either direction), which wins
    // for that server. A profile name has no server, so it follows only the
    // global answer. DMs are not read by it at all.
    codeDefault: false,
    perServer: true,
    clientVia: "GET /api/servers/:id/automod/baseline",
  },
  discord_bring_crew: {
    description:
      "Traz tua galera (depois de copiar um Discord): o último passo vira um anúncio pronto pra colar no Discord antigo, e o dono vê quantas pessoas já chegaram, com um lembrete no dia seguinte se veio pouca gente.",
    env: "DISCORD_BRING_CREW",
    parseEnv: exactTrue,
    // Off until the step has been seen on a real import: on, it changes the
    // last screen of every import and puts a strip over the owner's channels.
    codeDefault: false,
    // Every reader has the server: the import's apply (the server it just
    // made) and the arrivals route.
    perServer: true,
    clientVia:
      "POST /api/import/discord/apply (bringCrew) and GET /api/servers/:id/import-arrivals (enabled)",
  },
  discord_import_existing: {
    description:
      "Importar um layout do Discord para uma comunidade que já existe: só adiciona categorias, canais e (se o dono marcar) cargos novos, nunca apaga nem muda nada do que está lá.",
    env: "DISCORD_IMPORT_EXISTING",
    parseEnv: exactTrue,
    // Off until it has been run on a real community: it writes channels into a
    // server that people already use.
    codeDefault: false,
    // Every reader has the server: the settings row, the preview and the apply
    // all take its id.
    perServer: true,
    clientVia: "GET /api/servers/:id/discord-import/config (enabled)",
  },
  discord_import_notice: {
    description:
      "Aviso \"Veio do Discord? Traz teu servidor pra cá\" no canal principal de um servidor pequeno e novo, pra quem pode gerenciar e ainda não copiou um Discord. Só cliente: nada é apagado, o botão abre a importação.",
    env: "DISCORD_IMPORT_NOTICE",
    parseEnv: exactTrue,
    // Off until the card has been seen on a real server: on, it puts a strip
    // over the main channel of every small, new server its owner manages.
    codeDefault: false,
    // About an account's open server, read by the client as one answer; the
    // arrivals route reads it to say whether the server came from an import.
    // A per-server override would never be read.
    perServer: false,
    clientVia:
      "GET /api/onboarding/config (discordImportNotice) and GET /api/servers/:id/import-arrivals (imported)",
  },
  hint_diet: {
    description:
      "Dieta de dicas (só cliente): esconde os cartões e as dicas que repetem o que o app já mostra (Novidades, cargos, atalhos, fixar canal, formatação, \"os controles mudaram\", dicas de call, Voz limpa, visual de temporada e o Copiar convite do canal vazio). Nada é gravado: desligado, tudo volta como estava.",
    env: "HINT_DIET",
    parseEnv: exactTrue,
    // Off so merging changes nothing until the operator flips it. Global: the
    // hints belong to the person's screen, and a DM or a conversation has no
    // server to override it for.
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/onboarding/config (hintDiet)",
  },
  hint_budget: {
    description:
      "Dicas quietas (só cliente): nenhuma dica não pedida enquanto a pessoa está numa call, num app ou jogo, compartilhando ou assistindo tela ou watch party, com o campo de mensagem em foco ou com rascunho, ou com uma janela aberta. A dica espera e aparece quando o momento acaba. Falhas, atualização, notificações e o aviso de transcrição de voz nunca esperam.",
    env: "HINT_BUDGET",
    parseEnv: exactTrue,
    // Off until the QG's impressions have been compared with and without it:
    // holding hints back is the one half that can lower a first-run funnel.
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/onboarding/config (hintBudget)",
  },
  redesign: {
    description:
      "Novo visual (só cliente): o padrão pra quem não escolheu em Configurações, Beta. Ligado, o app abre com o visual novo pra todo mundo e a chave aparece em Beta; quem desligou no próprio aparelho continua no antigo. Desligado, nada muda e a chave só aparece pra quem já escolheu ou destravou o navegador.",
    env: "REDESIGN",
    parseEnv: exactTrue,
    // Off: the person's own Beta switch is how it is tried, and that switch
    // shows only in an unlocked browser (`client/src/lib/redesign.ts`). This
    // flag is the rollout, flipped only once every element has shipped.
    codeDefault: false,
    // The look belongs to the person's screen, not to a server: a DM or the
    // friends list has no server to override it for.
    perServer: false,
    clientVia: "GET /api/onboarding/config (redesign)",
  },
  apps: {
    description:
      "Apps nos canais: liga a plataforma de apps pra este servidor (o botão de apps, o cartão ao vivo na conversa e o Entrar). Desligado, nada aparece e toda rota de apps responde 404. Cada app ainda precisa ser liberado por ti, servidor a servidor.",
    env: "APPS",
    parseEnv: exactTrue,
    // Off: the whole platform is dark. Turned on for ONE server first (its
    // override), then wider. It is the first of two gates: an app also needs the
    // operator's per server release (`server_apps.operator_enabled`), and
    // Locadora needs `emulator_room` on top. Nothing reads it in the change that
    // adds it; the sessions and config routes arrive with it as their kill switch.
    codeDefault: false,
    // Every reader knows the server: the config route takes `?serverId=`, a
    // session belongs to a channel that belongs to a server, and the admin
    // routes name one.
    perServer: true,
    clientVia: "GET /api/apps/config?serverId= (enabled)",
  },
  app_pane_layout_v2: {
    description:
      "Apps: o layout novo do lado do app. A call fica numa coluna com um só conjunto de controles, a tela compartilhada vira um quadro com tamanho máximo e o chat pode ser escondido. Desligado: volta o layout antigo (controles da call no compositor do chat).",
    env: "APP_PANE_LAYOUT_V2",
    parseEnv: onUnlessOff,
    // On: it is the layout the apps ship with now. The switch is a kill switch
    // for a relayout of the call surface, read by the client on its next config
    // refresh, no reload. Global: it is about the web client, not a server.
    codeDefault: true,
    perServer: false,
    clientVia: "GET /api/apps/config?serverId= (paneLayoutV2)",
  },
  locadora_share: {
    description:
      "Locadora compartilhando a tela do jogo: deixa o Locadora (e qualquer app de emulador) compartilhar o painel do jogo e deixa a galera assistir. Fica desligado até a resposta do advogado (Portão Legal L1b). Desligado, o servidor recusa o compartilhamento e a entrada como plateia nesses apps.",
    env: "LOCADORA_SHARE",
    parseEnv: exactTrue,
    // Off: showing a running game to other people is an open legal question
    // (docs/EMULATOR_ROOM.md item 6), so this waits for the lawyer's written
    // answer. Only `true` turns it on. It acts on apps of `category:
    // "emulator"` only; every other app shares through the ordinary path.
    codeDefault: false,
    // Every reader knows the server: a session belongs to a channel that
    // belongs to a server, and `appShareAllowed` takes the server id.
    perServer: true,
    // No `clientVia` field yet: the config carries it as `shareAllowed` per
    // app, and the client that reads it arrives with the product UI. Naming a
    // field here before a client mentions it fails the contract test.
  },
  locadora_save_sync: {
    description:
      "Saves na conta (Locadora): os saves do jogo e os saves de estado, com as fotinhos deles, ficam também na conta da pessoa, pra continuar em outro aparelho. Nunca a fita (o arquivo do jogo), nunca o nome dela. Desligado: nada novo sobe; quem já tinha saves ainda consegue pegar de volta e apagar por 30 dias.",
    env: "LOCADORA_SAVE_SYNC",
    parseEnv: exactTrue,
    // Off, dark: it amends rule 7 of docs/EMULATOR_ROOM.md (the server learns
    // save metadata and has routes for it), so it waits for Rafael's go and
    // the one-line lawyer check of the UX pass. One server first.
    codeDefault: false,
    // Every reader knows the server: each route takes a session id, and the
    // session row names its server. Needs `apps` and `emulator_room` on too.
    perServer: true,
    clientVia: "GET /api/apps/config?serverId= (saveSync)",
  },
  apps_landing: {
    description:
      "Páginas públicas do pqp Apps: pqp.gg/apps, pqp.gg/apps/locadora e o atalho pqp.gg/locadora. Desligado, as três redirecionam pra página inicial, não entram em lugar nenhum e nenhum link do site aponta pra elas.",
    env: "APPS_LANDING",
    parseEnv: exactTrue,
    // Off: the pages describe a product that is not open to everybody yet, so
    // they go on when Rafael says so. Only `true` turns it on.
    codeDefault: false,
    // GLOBAL: a visitor has no server, and the page is the same for everyone.
    // It is independent of `apps` (the per-server platform switch): this one
    // only decides whether the front door exists.
    perServer: false,
    clientVia: "GET /api/public/apps/config (enabled)",
  },
  locadora_guest: {
    description:
      "Locadora sem conta: pqp.gg/locadora/jogar (e pqp.gg/apps/locadora/play) deixa quem não tem conta abrir a Locadora e jogar um arquivo do próprio aparelho, sem pergunta nenhuma. Sem conta, sem cookie, sem websocket: as fitas e os saves ficam só naquele navegador. Na página da Locadora, o \"Botar a fita\" abre o seletor (ou aceita o arquivo arrastado) e já entra jogando; e o jogo mostra, no máximo uma vez por dia e nunca durante o jogo, o convite pra criar conta. Precisa do apps_landing ligado e da Locadora lançada (live e ligada no geral).",
    env: "LOCADORA_GUEST",
    parseEnv: exactTrue,
    // Off: a public surface that runs an emulator for anybody with a link is
    // the same legal question `emulator_room` waits on (docs/EMULATOR_ROOM.md),
    // asked for the open web. It goes on when Rafael says so. Only `true`.
    codeDefault: false,
    // GLOBAL: a guest has no server, no account and no session row.
    perServer: false,
    clientVia: "GET /api/public/apps/config (guest)",
  },
  locadora_saves_announced: {
    description:
      "Diz em público que existe Saves na conta: com ele ligado, a página da Locadora e o convite do jogo sem conta passam a dizer \"saves na nuvem pra continuar em outro aparelho\". Desligado, essa linha aparece como \"em breve\". Não liga nada: só a frase. Liga quando o locadora_save_sync estiver ligado pra todo mundo.",
    env: "LOCADORA_SAVES_ANNOUNCED",
    parseEnv: exactTrue,
    // Off: `locadora_save_sync` is per server, so a signed-out page cannot ask
    // it, and the public copy must not promise what a new account would not
    // get. This is the one bit the public pages read for that sentence.
    codeDefault: false,
    perServer: false,
    clientVia: "GET /api/public/apps/config (cloudSaves)",
  },
  jam_public: {
    description:
      "Jams públicas: músicas que qualquer pessoa ouve e assiste sem conta (jam.pqp.gg). Qualquer conta começa uma, e quem começou uma música de canal pode deixar ela pública (cada pessoa com parte gravada responde se a parte dela vai). Capa e vídeo passam pelo scanner; áudio não. Ligar muda a categoria jurídica (conteúdo público, como o COMMUNITIES_ENABLED): leia docs/JAM_PUBLIC.md antes. Desligado, as rotas públicas nem existem, ninguém publica e nada aparece; o que já é dos canais não muda.",
    env: "JAM_PUBLIC",
    parseEnv: exactTrue,
    // Off: public content changes the instance's legal category, the way
    // `COMMUNITIES_ENABLED` does (docs/JAM_PUBLIC.md, docs/CONTENT_SAFETY.md).
    // It goes on when Rafael says so. Only `true`.
    codeDefault: false,
    // GLOBAL: a standalone public jam has no server, and the public site's
    // visitor has none either.
    perServer: false,
    clientVia: "GET /api/public/jams/config (enabled), GET /api/jam-public/config (enabled)",
  },
  jam_public_default_in_communities: {
    description:
      "Jam: o interruptor \"Aparecer no jam.pqp.gg\" da folha de começar uma música de canal vem LIGADO num servidor que é comunidade pública (endereço público, não suspensa) e num canal que o @everyone vê, e a música sobe pro jam.pqp.gg logo depois da primeira parte. Vale pra qualquer música, com ou sem artista (cover pode), e só com o jam_public ligado. Desligado, o interruptor continua aparecendo onde o jam_public está ligado, mas começa desligado em todo servidor: quem não mexe não publica nada. Quem começa a música sempre pode desligar, e a escolha fica lembrada por servidor. A publicação segue todas as regras de sempre (consentimento de cada pessoa, scanner, revisão de conta nova, limite diário).",
    env: "JAM_PUBLIC_DEFAULT_IN_COMMUNITIES",
    parseEnv: exactTrue,
    // Off: it changes what a person who just presses Start ends up publishing to
    // the open web, so it goes on when Rafael says so. Only `true`.
    codeDefault: false,
    // GLOBAL like `jam_public`, whose answer it rides on (the rule per server is
    // the server's own: a public community, a channel @everyone can view).
    perServer: false,
    clientVia: "GET /api/jam-public/config (defaultInCommunities)",
  },
  jam_public_new_account_review: {
    description:
      "Segura a primeira música pública e as partes de uma conta nova pra revisão do operador (por padrão, conta com menos de 72 horas). Ligado é o comportamento de sempre. Desligado, nenhuma conta conta como nova pra isso: música e parte saem direto e a config diz \"open\". Denúncias, scanner de capa e vídeo, bloqueios, bans e limites não mudam. O que já está esperando revisão continua esperando.",
    env: "JAM_PUBLIC_NEW_ACCOUNT_REVIEW",
    parseEnv: onUnlessOff,
    // On: today's behaviour, so a self-host and production change nothing
    // until a row says otherwise. Only `false` / `0` / `off` turns it off.
    codeDefault: true,
    // GLOBAL, like `jam_public`: a standalone public jam has no server.
    perServer: false,
  },
  jam_announcement: {
    description:
      "Aviso da Jam (só cliente): quem está logado vê uma vez um cartão no canto, \"A Jam abriu\", com Ouvir uma jam (abre e toca a jam mais ouvida dentro do app) e Agora não. Só aparece com o jam_public ligado; nunca numa call, compartilhando, numa watch party ou digitando. Liga uns dias depois do jam_public, quando a moderação já está calma.",
    env: "JAM_ANNOUNCEMENT",
    parseEnv: exactTrue,
    // Off: the announcement is a second step. `jam_public` goes on first and is
    // watched for a day or two; this one goes on when Rafael says so
    // (docs/plans, the Jam launch plan, C3), and off again when it has done
    // its job. Only `true`.
    codeDefault: false,
    // GLOBAL like `jam_public`, whose answer it rides on: a public jam has no
    // server, so the card is not about the server on screen.
    perServer: false,
    clientVia: "GET /api/jam-public/config (announce)",
  },
  jam_teaser: {
    description:
      "Lista do beta da Jam (cliente e site): liga o cartão \"Em breve\" no canto do app (uma vez por conta), a pergunta \"O que tu toca?\" que entra na lista, a linha \"Entrar no beta da Jam\" no Ctrl/Cmd+K e, em jam.pqp.gg enquanto o jam_public estiver desligado, a página \"Falta a tua parte\" no lugar de \"A jam ainda não abriu\". Quem entra na lista não liga nada: a Jam continua sendo ligada na mão, servidor por servidor. O cartão para sozinho quando a conta já está na lista, quando está num servidor com a Jam ligada ou quando o jam_announcement liga. Desligado, tudo fica exatamente como antes, inclusive a página de jam.pqp.gg.",
    env: "JAM_TEASER",
    parseEnv: exactTrue,
    // Off: a campaign, and a write path (a list of accounts) nobody has
    // asked for yet. It goes on when Rafael says so. Only `true`.
    codeDefault: false,
    // GLOBAL: the list is about the account, not a server, and the public
    // site's visitor has no server at all.
    perServer: false,
    clientVia:
      "GET /api/jam-public/config (teaser), GET /api/public/jams/config (teaser), GET /api/jam-beta (enabled)",
  },
  jam_site_inbox: {
    description:
      "Caixa da Jam no site (jam.pqp.gg): quem está logado vê no próprio site um selo com o número de partes esperando resposta (e de partes suas aceitas ou recusadas), uma linha no topo da home (\"Fulana mandou uma parte de voz pra 'Fim de tarde'. Ouvir\") e a página Tuas músicas, no visual do site. Quem chegou pelo site e criou a conta lá nunca vê o app de chat: um link da Jam abre só a Jam, com o cartão de aceitar, e volta pro site. O app passa a entregar ao site um token só de leitura (7 dias) que abre uma única leitura, a lista de títulos, primeiros nomes e estados. Só aparece com o jam_public ligado. Desligado, o site e o app ficam exatamente como antes (o chip do site abre Tuas músicas no app).",
    env: "JAM_SITE_INBOX",
    parseEnv: exactTrue,
    // Off: a new door between two origins, and a token nobody has asked for
    // yet. It goes on when Rafael says so. Only `true`.
    codeDefault: false,
    // GLOBAL like `jam_public`, whose answer it rides on: the site's visitor
    // has no server, and a standalone public jam belongs to none.
    perServer: false,
    clientVia:
      "GET /api/public/jams/config (inbox), GET /api/jam-public/config (siteInbox, siteOrigin)",
  },
  jam_take_notices: {
    description:
      "Avisos de partes na Jam pública: quem começou a música é avisado (cartão no app, ao vivo se estiver online, push se o celular estiver fechado) quando um visitante manda uma parte, e quem mandou é avisado quando a parte é aceita ou recusada. Várias partes na mesma música viram um aviso só, com a contagem. Respeita DND, silenciar e bloqueios. Desligado, nada disso é escrito nem enviado; a lista de pedidos na música e o marcador no app continuam, porque leem o estado e não o aviso.",
    env: "JAM_TAKE_NOTICES",
    parseEnv: onUnlessOff,
    // On: strictly additive (a card, a frame the old clients ignore, one push
    // per song per half hour), and it answers the launch test's N1, where a
    // starter never learned a stranger had sent a part. Only `false` / `0` /
    // `off` turns it off. docs/JAM_PUBLIC.md, "Telling the starter".
    codeDefault: true,
    // GLOBAL like `jam_public`: a standalone public jam has no server.
    perServer: false,
  },
  jam_audio_copy: {
    description:
      "Cópia de escuta das partes da Jam: o worker faz uma cópia Opus (64 kbps) de cada parte gravada em FLAC, e quem só ouve (jam.pqp.gg e a jam pública dentro do app) baixa a cópia, uns 5 a 6 vezes menor, no lugar do FLAC. O FLAC original continua sendo a fonte: o estúdio grava em cima dele e qualquer exportação sai dele. Sem cópia pronta, ou se ela falhar, a parte toca do FLAC como sempre. Ligar também começa a fazer as cópias das partes que já existem, devagar (poucas por minuto). Desligado, nada é enfileirado, o worker não pega trabalho e nenhuma leitura oferece a cópia: o comportamento de antes, byte por byte. As cópias já feitas ficam guardadas.",
    env: "JAM_AUDIO_COPY",
    parseEnv: exactTrue,
    // Off: it adds a job kind, an object per track and a second file a
    // listener may decode, and it ships dark until the worker image carrying
    // ffmpeg's libopus is deployed and the first copies have been checked
    // (docs/JAM_ENGINE.md, "The listening copy"). Only `true` turns it on.
    codeDefault: false,
    // GLOBAL like `jam_public`: a standalone public jam has no server, and the
    // public site's visitor has none either.
    perServer: false,
  },
  jam_funnel_events: {
    description:
      "Registro dos passos da Jam (funil da beta): liga a tabela jam_funnel_events, com o nome do passo (o aviso ao dono, o canal criado, a primeira parte, a parte de uma segunda pessoa...), o dia e no máximo uma pessoa e um servidor. Sem texto, sem conteúdo de mensagem ou de música, sem IP. O cliente só manda os passos dele enquanto isto está ligado (vem em GET /api/jam-public/config, funnel). A leitura é o GET /api/admin/jam-funnel, e linhas com mais de 90 dias são apagadas todo dia. Desligado, a rota aceita e joga fora, quem escreve do lado do servidor pula e o cliente não envia nada.",
    env: "JAM_FUNNEL_EVENTS",
    parseEnv: exactTrue,
    // Off: it adds a write on the part and channel paths and a table nobody has
    // asked to fill yet. It goes on when Rafael says so, for the beta. Only `true`.
    codeDefault: false,
    // GLOBAL: the funnel is about the beta as a whole, not one server's choice,
    // and the client's steps (the teaser card) have no server at all.
    perServer: false,
    clientVia: "GET /api/jam-public/config (funnel)",
  },
  jam_phone_video: {
    description:
      "Vídeo da Jam no celular: liga, no estúdio do app do iPhone (e do Android quando chegar), a escolha \"Só áudio\" ou \"Áudio e vídeo\" antes de gravar, a câmera da frente, a janelinha com a tua imagem, o vídeo tocando na revisão junto com a banda e o envio do vídeo com a parte. A câmera só é pedida quando a pessoa escolhe vídeo. Só cliente: o servidor já aceita o vídeo de uma parte (é o mesmo envio do site), então desligar não apaga nada, só tira a escolha do app. Precisa de uma versão do app que leia o campo phoneVideo de GET /api/jam/config.",
    env: "JAM_PHONE_VIDEO",
    parseEnv: exactTrue,
    // Off: a new capture path on a phone that has only ever been measured on a
    // simulator without a camera. It goes on when Rafael says so, after the
    // clap test on a real device. Only `true`.
    codeDefault: false,
    // GLOBAL: it is about which app builds offer the choice, not one server.
    perServer: false,
    clientVia: "GET /api/jam/config (phoneVideo)",
  },
  rust_server_settings: {
    description:
      "Backend novo (Rust) respondendo a leitura de cargos, convites e bans nas configurações do servidor. Desligado, o mesmo pedido é respondido pelo Node, como sempre. Só faz efeito depois que o serviço api-rust está no ar e o Caddy manda essas rotas pra ele.",
    env: "RUST_SERVER_SETTINGS",
    parseEnv: exactTrue,
    // Off: the switch of docs/plans/RUST_BACKEND.md, step 2. Read by the Rust
    // server (rust/crates/pqp-platform/src/flags.rs) and by nothing in Node:
    // it is registered here because this file is what the dashboard can write.
    codeDefault: false,
    // Every route of the group names a server.
    perServer: true,
  },
  rust_server_settings_shadow: {
    description:
      "Ensaio do backend novo (Rust) para cargos, convites e bans: quem responde é o Node, o Rust calcula a resposta dele por trás e só conta se deu igual. Ninguém vê diferença. Não vale onde o rust_server_settings está ligado.",
    env: "RUST_SERVER_SETTINGS_SHADOW",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: true,
  },
  rust_config_reads: {
    description:
      "Backend novo (Rust) respondendo as três configurações que todo app pede ao abrir: fun/config, onboarding/config e voice/config. Desligado, o mesmo pedido é respondido pelo Node, como sempre. Só faz efeito depois que o serviço api-rust está no ar e o Caddy manda essas rotas pra ele.",
    env: "RUST_CONFIG_READS",
    parseEnv: exactTrue,
    // Off: docs/plans/RUST_STEP_3.md, batch 1. Read by the Rust server only.
    codeDefault: false,
    // GLOBAL: fun and onboarding do not say for which server they are asked.
    perServer: false,
  },
  rust_config_reads_shadow: {
    description:
      "Ensaio do backend novo (Rust) para fun/config, onboarding/config e voice/config: quem responde é o Node, o Rust calcula a resposta dele por trás e só conta se deu igual. Ninguém vê diferença. Não vale com o rust_config_reads ligado.",
    env: "RUST_CONFIG_READS_SHADOW",
    parseEnv: exactTrue,
    codeDefault: false,
    perServer: false,
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagKey = keyof typeof FEATURE_FLAGS;

export const FEATURE_FLAG_KEYS = Object.keys(FEATURE_FLAGS) as [
  FlagKey,
  ...FlagKey[],
];

function definitionOf(key: FlagKey): FlagDefinition {
  return FEATURE_FLAGS[key];
}

/**
 * A default that depends on another part of the process. Bound by the module
 * that owns that part, at import, so this file imports nothing heavy (the
 * waitlist's default is "whatever `isLiveHlsEnabled` says", and `voice/`
 * importing this file must not make this file import `voice/`). Unbound, the
 * default is off, which is the safe answer for anything that advertises.
 */
const boundDefaults = new Map<FlagKey, () => boolean>();

export function bindFlagDefault(key: FlagKey, resolve: () => boolean): void {
  boundDefaults.set(key, resolve);
}

function codeDefaultOf(key: FlagKey): boolean {
  const def = definitionOf(key);
  if (def.codeDefault === "bound") {
    return boundDefaults.get(key)?.() ?? false;
  }
  return def.codeDefault;
}

/** What the environment says, or null when it says nothing usable. */
function envDecision(key: FlagKey): boolean | null {
  const def = definitionOf(key);
  return def.parseEnv(process.env[def.env]);
}

// ----------------------------------------------------------------- snapshot

interface Snapshot {
  global: Map<string, boolean>;
  /** key -> serverId -> enabled */
  servers: Map<string, Map<string, boolean>>;
}

export const FLAGS_BUS_TOPIC = "flags.changed";
const DEFAULT_TTL_MS = 10_000;

function ttlMs(): number {
  const raw = Number(process.env.FEATURE_FLAGS_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TTL_MS;
}

let started = false;
let snapshot: Snapshot | null = null;
/** Bumped by every invalidation. A load is fresh only if it began after it. */
let wantedGeneration = 0;
let loadedGeneration = -1;
let loadedAt = 0;
/** After a failed load, reads leave the database alone until this time. */
let retryAfter = 0;
let inflight: Promise<boolean> | null = null;
let lastFailureLoggedAt = 0;
/**
 * The newest `feature_flag_audit.id` the snapshot reflects. Every write this
 * module makes adds an audit row in the same transaction, so a TTL check is
 * one index-only `MAX(id)` and the full reload (every override row) only
 * happens when that number moved, when a sibling said so on the bus, or once
 * per `FULL_RELOAD_MS` as a backstop for rows written by hand in SQL.
 */
let loadedVersion: string | null = null;
let fullLoadedAt = 0;
const FULL_RELOAD_MS = 5 * 60_000;

const stats = {
  loads: 0,
  /** TTL checks that found nothing new and skipped the full reload. */
  unchangedChecks: 0,
  loadFailures: 0,
  busInvalidations: 0,
  /** Writes this process took that changed something. */
  flips: 0,
  lastLoadError: null as string | null,
};

async function currentVersion(): Promise<string> {
  const { rows } = await getPool().query<{ version: string }>(
    `SELECT COALESCE(MAX(id), 0)::text AS version FROM feature_flag_audit`,
  );
  return rows[0]?.version ?? "0";
}

async function loadSnapshot(): Promise<Snapshot> {
  const { rows } = await getPool().query<{
    key: string;
    server_id: string | null;
    enabled: boolean;
  }>(
    `SELECT key, NULL::uuid AS server_id, enabled
       FROM feature_flags WHERE enabled IS NOT NULL
     UNION ALL
     SELECT key, server_id, enabled FROM feature_flag_overrides`,
  );
  const next: Snapshot = { global: new Map(), servers: new Map() };
  for (const row of rows) {
    // A row for a flag this build does not know is ignored, not an error: a
    // flag removed from the registry leaves its row behind harmlessly.
    if (!(row.key in FEATURE_FLAGS)) {
      continue;
    }
    if (row.server_id === null) {
      next.global.set(row.key, row.enabled);
      continue;
    }
    let perServer = next.servers.get(row.key);
    if (!perServer) {
      perServer = new Map();
      next.servers.set(row.key, perServer);
    }
    perServer.set(row.server_id, row.enabled);
  }
  return next;
}

/**
 * One load at a time. A load that began before an invalidation cannot count
 * as fresh (it may have read before the write committed), so when it lands
 * behind one, another is started straight away.
 */
function refresh(): Promise<boolean> {
  if (inflight) {
    return inflight;
  }
  const generation = wantedGeneration;
  // An invalidation (a write here, a frame from a sibling) always reloads in
  // full. A plain TTL expiry asks for the version first.
  const invalidated = loadedGeneration < generation || snapshot === null;
  const attempt = (async () => {
    const version = await currentVersion();
    const backstopDue = Date.now() - fullLoadedAt >= FULL_RELOAD_MS;
    if (!invalidated && !backstopDue && version === loadedVersion) {
      stats.unchangedChecks += 1;
      return null;
    }
    // Version read BEFORE the rows: a write landing in between leaves the
    // version behind the rows, which costs one extra reload, never a miss.
    return { version, next: await loadSnapshot() };
  })().then(
    (loaded) => {
      if (loaded) {
        snapshot = loaded.next;
        loadedVersion = loaded.version;
        fullLoadedAt = Date.now();
        stats.loads += 1;
      }
      loadedGeneration = generation;
      loadedAt = Date.now();
      retryAfter = 0;
      stats.lastLoadError = null;
      return true;
    },
    (error: unknown) => {
      stats.loadFailures += 1;
      stats.lastLoadError = error instanceof Error ? error.message : String(error);
      retryAfter = Date.now() + Math.max(ttlMs(), 1_000);
      // One line per minute at most: during an outage every read would
      // otherwise log, and the outage is already loud elsewhere.
      if (Date.now() - lastFailureLoggedAt > 60_000) {
        lastFailureLoggedAt = Date.now();
        logEvent("flags.loadFailed", {
          error: stats.lastLoadError,
          keepingSnapshot: snapshot !== null,
        });
      }
      return false;
    },
  );
  inflight = attempt.finally(() => {
    inflight = null;
  });
  return inflight.then((ok) => {
    if (ok && loadedGeneration < wantedGeneration && started) {
      void refresh();
    }
    return ok;
  });
}

function maybeRefresh(): void {
  if (!started || inflight) {
    return;
  }
  const now = Date.now();
  if (now < retryAfter) {
    return;
  }
  if (loadedGeneration >= wantedGeneration && now - loadedAt < ttlMs()) {
    return;
  }
  // Nobody waits on this, so it is not a second checkout for whoever asked.
  void outsidePoolHold(refresh);
}

/**
 * Forget the snapshot's freshness and reload until a load that began after
 * this call has landed. Resolves false when the database would not answer
 * (the old snapshot stays in place).
 */
export async function reloadFeatureFlags(): Promise<boolean> {
  wantedGeneration += 1;
  const target = wantedGeneration;
  retryAfter = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const ok = await refresh();
    if (!ok) {
      return false;
    }
    if (loadedGeneration >= target) {
      return true;
    }
  }
  return loadedGeneration >= target;
}

// A sibling wrote. Subscribed at import, like chat.ts: subscriptions outlive
// the transport being installed later at boot.
subscribeToCluster(FLAGS_BUS_TOPIC, () => {
  stats.busInvalidations += 1;
  wantedGeneration += 1;
  retryAfter = 0;
  if (started) {
    void refresh();
  }
});

/**
 * Boot: load once and start consulting the database. Called after `initDb`
 * by the API and by the worker. A failed first load is not fatal: the
 * process answers from the environment until a later read gets through.
 */
export async function startFeatureFlags(): Promise<void> {
  started = true;
  const ok = await refresh();
  logEvent("flags.started", {
    loaded: ok,
    ttlMs: ttlMs(),
    bus: isBusEnabled(),
  });
}

/** Test seam: back to "never started", nothing cached, counters at zero. */
export function resetFeatureFlagsForTests(): void {
  started = false;
  snapshot = null;
  wantedGeneration = 0;
  loadedGeneration = -1;
  loadedAt = 0;
  retryAfter = 0;
  inflight = null;
  loadedVersion = null;
  fullLoadedAt = 0;
  stats.loads = 0;
  stats.unchangedChecks = 0;
  stats.loadFailures = 0;
  stats.busInvalidations = 0;
  stats.flips = 0;
  stats.lastLoadError = null;
}

// -------------------------------------------------------------------- reads

export type FlagSource = "server" | "global" | "env" | "default";

export interface FlagResolution {
  value: boolean;
  source: FlagSource;
}

export function resolveFlag(
  key: FlagKey,
  options: { serverId?: string | null } = {},
): FlagResolution {
  maybeRefresh();
  const current = snapshot;
  if (current) {
    if (options.serverId && definitionOf(key).perServer) {
      const override = current.servers.get(key)?.get(options.serverId);
      if (override !== undefined) {
        return { value: override, source: "server" };
      }
    }
    const global = current.global.get(key);
    if (global !== undefined) {
      return { value: global, source: "global" };
    }
  }
  const fromEnv = envDecision(key);
  if (fromEnv !== null) {
    return { value: fromEnv, source: "env" };
  }
  return { value: codeDefaultOf(key), source: "default" };
}

/**
 * THE read. Synchronous, and cheap enough for a hot path. `serverId` only
 * matters for a flag whose registry entry allows per-server overrides.
 */
export function isEnabled(
  key: FlagKey,
  options: { serverId?: string | null } = {},
): boolean {
  return resolveFlag(key, options).value;
}

/**
 * The servers that carry a per-server decision for `key`, from the snapshot
 * (empty before it loads). For a background job that has to find the work for
 * a per-server flag without asking `isEnabled` once per candidate: with the
 * global answer off it only needs the servers overridden ON, and with it on, all
 * but the servers overridden OFF.
 */
export function flagServerOverrides(key: FlagKey): Map<string, boolean> {
  maybeRefresh();
  return new Map(snapshot?.servers.get(key) ?? []);
}

// ------------------------------------------------------------------- writes

export type FlagActor =
  | { kind: "dashboard" }
  | { kind: "moderator"; userId: string };

export const ADMIN_FLAGS_PATH = "/api/admin/flags";
export const ADMIN_FLAG_OVERRIDE_PATH = "/api/admin/flag-overrides";

export const setFeatureFlagSchema = z.object({
  key: z.enum(FEATURE_FLAG_KEYS),
  /** `true` / `false` decide; `null` hands the answer back to the environment. */
  enabled: z.boolean().nullable(),
});

export const setFeatureFlagOverrideSchema = z.object({
  key: z.enum(FEATURE_FLAG_KEYS),
  serverId: z.string().guid(),
  /** `null` removes the override, so the global answer applies again. */
  enabled: z.boolean().nullable(),
});

function actorId(actor: FlagActor): string | null {
  return actor.kind === "moderator" ? actor.userId : null;
}

/**
 * After a write commits: this process reloads before the request answers, and
 * then tells its siblings. Publishing AFTER the commit is the ordering that
 * matters: a sibling that reloads on the frame must read the new row. The
 * frame goes out even when the local reload failed: the siblings' databases
 * connections are their own. Returns whether THIS process now answers with
 * the new row.
 */
async function afterWrite(key: FlagKey, serverId: string | null): Promise<boolean> {
  stats.flips += 1;
  const applied = await reloadFeatureFlags();
  publishToCluster(FLAGS_BUS_TOPIC, { key, serverId });
  return applied;
}

/**
 * ONE FLAG WRITER AT A TIME, for the whole table, held until COMMIT.
 *
 * Two reasons, and the second is why it is not per key. `SELECT ... FOR
 * UPDATE` locks nothing when the row does not exist yet, so two first writes
 * to one key would both read "no decision" and audit the wrong `previous`.
 * And the TTL check trusts `MAX(feature_flag_audit.id)` as a version: with
 * two writers overlapping, the one holding the LOWER id could commit after a
 * sibling had already read the higher one, and that change would be missed
 * until the backstop. With every flag transaction serialised, ids commit in
 * order and the version only ever moves forward. Operator writes are a few a
 * day; the lock costs nothing that matters.
 */
async function lockFlagWrites(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('feature_flags'))`);
}

/**
 * What a write answers. The row is already committed when this runs, so a
 * failed follow-up read must not turn the answer into an error: it falls back
 * to the snapshot (server names and the audit are what go missing). `applied`
 * is false when this process could not reload, which the dashboard says out
 * loud rather than showing the old value as if the click had not taken.
 */
export type FeatureFlagWriteResult = FeatureFlagView & {
  applied: boolean;
  changed: boolean;
};

async function writeResult(
  key: FlagKey,
  applied: boolean,
  changed: boolean,
): Promise<FeatureFlagWriteResult> {
  let view: FeatureFlagView | undefined;
  try {
    view = (await listFeatureFlags({ reload: false })).flags.find(
      (flag) => flag.key === key,
    );
  } catch (error) {
    logEvent("flags.writeViewFailed", {
      key,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { ...(view ?? snapshotView(key)), applied, changed };
}

/** A view built from this process's snapshot alone, for when the DB is not answering. */
function snapshotView(key: FlagKey): FeatureFlagView {
  const def = definitionOf(key);
  const envValue = envDecision(key);
  const codeDefault = codeDefaultOf(key);
  const resolved = resolveFlag(key);
  const global = snapshot?.global.get(key);
  return {
    key,
    description: def.description,
    env: def.env,
    envSet: envValue !== null,
    envValue,
    codeDefault,
    codeDefaultLabel: def.codeDefaultLabel ?? null,
    envDefault: envValue ?? codeDefault,
    perServer: def.perServer,
    clientVia: def.clientVia ?? null,
    stored:
      global === undefined ? null : { enabled: global, updatedAt: "", updatedBy: null },
    effective: resolved.value,
    source: resolved.source === "server" ? "global" : resolved.source,
    overrides: [...(snapshot?.servers.get(key) ?? new Map<string, boolean>())].map(
      ([serverId, enabled]) => ({
        serverId,
        serverName: null,
        enabled,
        updatedAt: "",
        updatedBy: null,
      }),
    ),
  };
}

export async function setGlobalFlag(
  key: FlagKey,
  enabled: boolean | null,
  actor: FlagActor,
): Promise<FeatureFlagWriteResult> {
  const client = await getPool().connect();
  let changed = false;
  try {
    await client.query("BEGIN");
    await lockFlagWrites(client);
    const previous = await client.query<{ enabled: boolean | null }>(
      `SELECT enabled FROM feature_flags WHERE key = $1 FOR UPDATE`,
      [key],
    );
    const before = previous.rows[0]?.enabled ?? null;
    changed = before !== enabled;
    if (changed) {
      await client.query(
        `INSERT INTO feature_flags (key, enabled, updated_at, updated_by)
         VALUES ($1, $2, NOW(), $3)
         ON CONFLICT (key) DO UPDATE
           SET enabled = EXCLUDED.enabled,
               updated_at = EXCLUDED.updated_at,
               updated_by = EXCLUDED.updated_by`,
        [key, enabled, actorId(actor)],
      );
      await client.query(
        `INSERT INTO feature_flag_audit
           (key, server_id, previous, next, actor_kind, actor_id)
         VALUES ($1, NULL, $2, $3, $4, $5)`,
        [key, before, enabled, actor.kind, actorId(actor)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  let applied = true;
  if (changed) {
    logEvent("flags.set", { key, enabled, actor: actor.kind });
    applied = await afterWrite(key, null);
  }
  return writeResult(key, applied, changed);
}

export async function setServerFlagOverride(
  key: FlagKey,
  serverId: string,
  enabled: boolean | null,
  actor: FlagActor,
): Promise<FeatureFlagWriteResult> {
  if (!definitionOf(key).perServer) {
    throw new HttpError(400, `${key} has no per-server overrides`);
  }
  const client = await getPool().connect();
  let changed = false;
  try {
    await client.query("BEGIN");
    await lockFlagWrites(client);
    const server = await client.query(`SELECT 1 FROM servers WHERE id = $1`, [
      serverId,
    ]);
    if (server.rowCount === 0) {
      throw new HttpError(404, "Server not found");
    }
    const previous = await client.query<{ enabled: boolean }>(
      `SELECT enabled FROM feature_flag_overrides
        WHERE key = $1 AND server_id = $2 FOR UPDATE`,
      [key, serverId],
    );
    const before = previous.rows[0]?.enabled ?? null;
    changed = before !== enabled;
    if (changed) {
      if (enabled === null) {
        await client.query(
          `DELETE FROM feature_flag_overrides WHERE key = $1 AND server_id = $2`,
          [key, serverId],
        );
      } else {
        await client.query(
          `INSERT INTO feature_flag_overrides
             (key, server_id, enabled, updated_at, updated_by)
           VALUES ($1, $2, $3, NOW(), $4)
           ON CONFLICT (key, server_id) DO UPDATE
             SET enabled = EXCLUDED.enabled,
                 updated_at = EXCLUDED.updated_at,
                 updated_by = EXCLUDED.updated_by`,
          [key, serverId, enabled, actorId(actor)],
        );
      }
      await client.query(
        `INSERT INTO feature_flag_audit
           (key, server_id, previous, next, actor_kind, actor_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [key, serverId, before, enabled, actor.kind, actorId(actor)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  let applied = true;
  if (changed) {
    logEvent("flags.override", { key, serverId, enabled, actor: actor.kind });
    applied = await afterWrite(key, serverId);
  }
  // After the commit and the reload, and whether or not the value moved: a
  // re-save of an unchanged override is how an operator re-runs what hangs off
  // a flag (`services/jam-beta-approval.ts`). A listener that throws fails the
  // request, never the write (it is committed); every listener is idempotent,
  // so the operator saves again.
  for (const listener of serverFlagWriteListeners) {
    await listener({ key, serverId, enabled, changed });
  }
  return writeResult(key, applied, changed);
}

export interface ServerFlagWrite {
  key: FlagKey;
  serverId: string;
  /** What the operator saved: a decision, or null for "clear the override". */
  enabled: boolean | null;
  /** The stored value moved. False is a re-save of what was already there. */
  changed: boolean;
}

const serverFlagWriteListeners: Array<(write: ServerFlagWrite) => Promise<void>> = [];

/**
 * Run something after every operator write of a per-server override. Called
 * once per write, in this process only (the machine that took the request), so
 * what it does must be safe on two machines at once. Registered at import.
 */
export function onServerFlagWritten(listener: (write: ServerFlagWrite) => Promise<void>): void {
  serverFlagWriteListeners.push(listener);
}

// ------------------------------------------------------------ operator view

export interface FeatureFlagOverrideView {
  serverId: string;
  serverName: string | null;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export interface FeatureFlagView {
  key: FlagKey;
  description: string;
  env: string;
  /** Whether the variable is set to something its reader understands. */
  envSet: boolean;
  /** What the variable says, or null when it says nothing. */
  envValue: boolean | null;
  /** The answer with no row and no variable. */
  codeDefault: boolean;
  codeDefaultLabel: string | null;
  /** What the environment alone would answer: `envValue ?? codeDefault`. */
  envDefault: boolean;
  perServer: boolean;
  clientVia: string | null;
  /** The global row, when one exists with a decision in it. */
  stored: { enabled: boolean; updatedAt: string; updatedBy: string | null } | null;
  /** What this process answers for a caller with no server override. */
  effective: boolean;
  source: Exclude<FlagSource, "server">;
  overrides: FeatureFlagOverrideView[];
}

export interface FeatureFlagAuditEntry {
  key: string;
  serverId: string | null;
  serverName: string | null;
  previous: boolean | null;
  next: boolean | null;
  actorKind: "dashboard" | "moderator";
  actorName: string | null;
  at: string;
}

export interface FeatureFlagList {
  flags: FeatureFlagView[];
  audit: FeatureFlagAuditEntry[];
  cache: FeatureFlagCacheStats;
}

export interface FeatureFlagCacheStats {
  started: boolean;
  ttlMs: number;
  bus: boolean;
  /** Milliseconds since the snapshot was last confirmed current; null when it never loaded. */
  ageMs: number | null;
  /** Full reloads (every row). */
  loads: number;
  /** TTL checks where the audit version had not moved, so nothing was reloaded. */
  unchangedChecks: number;
  loadFailures: number;
  busInvalidations: number;
  lastLoadError: string | null;
}

export function featureFlagCacheStats(): FeatureFlagCacheStats {
  return {
    started,
    ttlMs: ttlMs(),
    bus: isBusEnabled(),
    ageMs: snapshot ? Date.now() - loadedAt : null,
    loads: stats.loads,
    unchangedChecks: stats.unchangedChecks,
    loadFailures: stats.loadFailures,
    busInvalidations: stats.busInvalidations,
    lastLoadError: stats.lastLoadError,
  };
}

const AUDIT_LIMIT = 50;

/**
 * Everything the dashboard's "flags" section draws. Reads the rows straight
 * from Postgres (the operator must see the truth, not this replica's cache)
 * and reloads the snapshot on the way, so `effective` agrees with them.
 */
export async function listFeatureFlags(
  { reload = true }: { reload?: boolean } = {},
): Promise<FeatureFlagList> {
  if (reload) {
    await reloadFeatureFlags();
  }
  const pool = getPool();
  const [globals, overrides, audit] = await Promise.all([
    pool.query<{
      key: string;
      enabled: boolean | null;
      updated_at: Date;
      updated_by: string | null;
    }>(
      `SELECT f.key, f.enabled, f.updated_at, u.display_name AS updated_by
         FROM feature_flags f LEFT JOIN users u ON u.id = f.updated_by`,
    ),
    pool.query<{
      key: string;
      server_id: string;
      server_name: string | null;
      enabled: boolean;
      updated_at: Date;
      updated_by: string | null;
    }>(
      `SELECT o.key, o.server_id, s.name AS server_name, o.enabled, o.updated_at,
              u.display_name AS updated_by
         FROM feature_flag_overrides o
         LEFT JOIN servers s ON s.id = o.server_id
         LEFT JOIN users u ON u.id = o.updated_by
        ORDER BY o.updated_at DESC`,
    ),
    pool.query<{
      key: string;
      server_id: string | null;
      server_name: string | null;
      previous: boolean | null;
      next: boolean | null;
      actor_kind: "dashboard" | "moderator";
      actor_name: string | null;
      created_at: Date;
    }>(
      `SELECT a.key, a.server_id, s.name AS server_name, a.previous, a.next,
              a.actor_kind, u.display_name AS actor_name, a.created_at
         FROM feature_flag_audit a
         LEFT JOIN servers s ON s.id = a.server_id
         LEFT JOIN users u ON u.id = a.actor_id
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ${AUDIT_LIMIT}`,
    ),
  ]);
  const globalByKey = new Map(globals.rows.map((row) => [row.key, row]));
  const flags = FEATURE_FLAG_KEYS.map((key): FeatureFlagView => {
    const def = definitionOf(key);
    const envValue = envDecision(key);
    const codeDefault = codeDefaultOf(key);
    const row = globalByKey.get(key);
    const resolved = resolveFlag(key);
    return {
      key,
      description: def.description,
      env: def.env,
      envSet: envValue !== null,
      envValue,
      codeDefault,
      codeDefaultLabel: def.codeDefaultLabel ?? null,
      envDefault: envValue ?? codeDefault,
      perServer: def.perServer,
      clientVia: def.clientVia ?? null,
      stored:
        row && row.enabled !== null
          ? {
              enabled: row.enabled,
              updatedAt: row.updated_at.toISOString(),
              updatedBy: row.updated_by,
            }
          : null,
      effective: resolved.value,
      source: resolved.source === "server" ? "global" : resolved.source,
      overrides: overrides.rows
        .filter((override) => override.key === key)
        .map((override) => ({
          serverId: override.server_id,
          serverName: override.server_name,
          enabled: override.enabled,
          updatedAt: override.updated_at.toISOString(),
          updatedBy: override.updated_by,
        })),
    };
  });
  return {
    flags,
    audit: audit.rows.map((row) => ({
      key: row.key,
      serverId: row.server_id,
      serverName: row.server_name,
      previous: row.previous,
      next: row.next,
      actorKind: row.actor_kind,
      actorName: row.actor_name,
      at: row.created_at.toISOString(),
    })),
    cache: featureFlagCacheStats(),
  };
}

// ------------------------------------------------------------------ metrics

export interface FeatureFlagMetrics {
  /** Every flag's answer on this process, for a caller with no server. */
  values: Record<
    string,
    { effective: boolean; source: Exclude<FlagSource, "server">; serverOverrides: number }
  >;
  /** Writes that changed something, taken by THIS process since it booted. */
  flipsSinceBoot: number;
  /** Cluster-wide, from the audit trail. Null when that read failed. */
  flips24h: number | null;
  flips24hByKey: Record<string, number> | null;
  lastFlipAt: string | null;
  cache: FeatureFlagCacheStats;
}

/**
 * For `GET /api/admin/metrics`. Answers from the snapshot without forcing a
 * reload, and never throws: a metrics endpoint must not 500 over decoration.
 */
export async function featureFlagMetrics(): Promise<FeatureFlagMetrics> {
  const values: FeatureFlagMetrics["values"] = {};
  for (const key of FEATURE_FLAG_KEYS) {
    const resolved = resolveFlag(key);
    values[key] = {
      effective: resolved.value,
      source: resolved.source === "server" ? "global" : resolved.source,
      serverOverrides: snapshot?.servers.get(key)?.size ?? 0,
    };
  }
  let flips24h: number | null = null;
  let flips24hByKey: Record<string, number> | null = null;
  let lastFlipAt: string | null = null;
  try {
    // Both bounded by `idx_feature_flag_audit_created`: the window scan
    // touches one day of rows, and the newest flip is one index probe.
    const pool = getPool();
    const [window, last] = await Promise.all([
      pool.query<{ key: string; flips: string }>(
        `SELECT key, COUNT(*)::text AS flips
           FROM feature_flag_audit
          WHERE created_at > NOW() - INTERVAL '24 hours'
          GROUP BY key`,
      ),
      pool.query<{ created_at: Date }>(
        `SELECT created_at FROM feature_flag_audit ORDER BY created_at DESC LIMIT 1`,
      ),
    ]);
    flips24h = 0;
    flips24hByKey = {};
    for (const row of window.rows) {
      const count = Number(row.flips);
      flips24h += count;
      flips24hByKey[row.key] = count;
    }
    lastFlipAt = last.rows[0]?.created_at.toISOString() ?? null;
  } catch {
    // Decoration. The values above are still right.
  }
  return {
    values,
    flipsSinceBoot: stats.flips,
    flips24h,
    flips24hByKey,
    lastFlipAt,
    cache: featureFlagCacheStats(),
  };
}
