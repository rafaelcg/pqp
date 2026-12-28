import {
  Confetti as ConfettiGlyph,
  GlobeSimple as GlobeGlyph,
  Image as ImageGlyph,
  Key as KeyGlyph,
  Robot as RobotGlyph,
  Scroll as ScrollGlyph,
  ShieldCheck as ShieldCheckGlyph,
  ShieldSlash as ShieldSlashGlyph,
  Smiley as SmileyGlyph,
  SquaresFour as SquaresFourGlyph,
  Users as UsersGlyph,
  Warning as WarningGlyph,
  WebhooksLogo as WebhooksLogoGlyph,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import type {
  AuditAction,
  AuditLogEntry,
  AutomodRuleKind,
  Server,
} from "@pqp/shared";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Bot,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  PartyPopper,
  ScrollText,
  ShieldBan,
  ShieldCheck,
  Smile,
  TriangleAlert,
  Users,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SectionRail, SETTINGS_PANE_REDESIGN } from "@/components/ui/section-rail";
import { SETTINGS_CARD_REDESIGN } from "@/components/settings/kit/classes";
import { Select } from "@/components/ui/select";
import { ReportsSection } from "@/components/layout/reports-section";
import { AutomodSettingsSection } from "@/components/layout/automod-settings-section";
import { ServerIdentitySection } from "@/components/layout/server-identity-section";
import { ServerEmojiSection } from "@/components/layout/server-emoji-section";
import { CommunityHomeSettingsSection } from "@/components/community-home/community-home-settings-section";
import { DiscordImportSettingsRow } from "@/components/layout/discord-import-settings-row";
import { CommunitySettingsSection } from "@/components/communities/community-settings-section";
import { RolesSettingsSection } from "@/components/layout/roles-settings-section";
import { SoundboardSettingsSection } from "@/components/layout/soundboard-settings-section";
import {
  AppsSettingsSection,
  useServerAppsEnabled,
} from "@/components/layout/apps-settings-section";
import { OutgoingWebhooksSection } from "@/components/layout/outgoing-webhooks-section";
import { BotsSettingsSection } from "@/components/layout/bots-settings-section";
import { useCommunitiesEnabled } from "@/components/communities/use-communities-enabled";
import { shouldShowCommunityHomeSettingsRow } from "@/lib/community-home";
import { useTranslation, type MessageKey, type Translator } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PaneHeader, SectionLabel } from "@/components/ui/section-header";
import {
  ApiError,
  deleteServer,
  exportServerData,
  fetchAuditLog,
  fetchBotsConfig,
  fetchMembers,
  updateServer,
  type ServerMember,
} from "@/lib/api";

const TRANSFER_PHRASE = "TRANSFER";

/**
 * Every action the log can carry, as a catalogue key.
 *
 * Keyed by `AuditAction`, so a new action that nobody wrote copy for is a
 * compile error here rather than a raw `member.voice_mute` rendered to an
 * owner. The lookup below is widened to `string` because the fallback still
 * has to exist for a server newer than the client during a rolling deploy.
 */
const AUDIT_ACTION_KEYS: Record<AuditAction, MessageKey> = {
  "member.kick": "serverSettings.audit.action.member.kick",
  "member.ban": "serverSettings.audit.action.member.ban",
  "member.unban": "serverSettings.audit.action.member.unban",
  "member.role_update": "serverSettings.audit.action.member.role_update",
  "channel.create": "serverSettings.audit.action.channel.create",
  "channel.update": "serverSettings.audit.action.channel.update",
  "channel.delete": "serverSettings.audit.action.channel.delete",
  "channel.move": "serverSettings.audit.action.channel.move",
  "channel.reorder": "serverSettings.audit.action.channel.reorder",
  "message.delete": "serverSettings.audit.action.message.delete",
  "message.bulk_delete": "serverSettings.audit.action.message.bulk_delete",
  "story.remove": "serverSettings.audit.action.story.remove",
  "server.update": "serverSettings.audit.action.server.update",
  "server.retention_update":
    "serverSettings.audit.action.server.retention_update",
  "server.icon_update": "serverSettings.audit.action.server.icon_update",
  "server.banner_update": "serverSettings.audit.action.server.banner_update",
  "emoji.create": "serverSettings.audit.action.emoji.create",
  "emoji.update": "serverSettings.audit.action.emoji.update",
  "emoji.delete": "serverSettings.audit.action.emoji.delete",
  "server.ownership_transfer":
    "serverSettings.audit.action.server.ownership_transfer",
  "server.data_export": "serverSettings.audit.action.server.data_export",
  "server.discord_import":
    "serverSettings.audit.action.server.discord_import",
  "server.discord_import_merge":
    "serverSettings.audit.action.server.discord_import_merge",
  "invite.create": "serverSettings.audit.action.invite.create",
  "invite.delete": "serverSettings.audit.action.invite.delete",
  "server.sso_domain_update":
    "serverSettings.audit.action.server.sso_domain_update",
  "member.sso_join": "serverSettings.audit.action.member.sso_join",
  "server.community_update":
    "serverSettings.audit.action.server.community_update",
  "member.community_join":
    "serverSettings.audit.action.member.community_join",
  "webhook.create": "serverSettings.audit.action.webhook.create",
  "webhook.delete": "serverSettings.audit.action.webhook.delete",
  "outgoing_webhook.create":
    "serverSettings.audit.action.outgoing_webhook.create",
  "outgoing_webhook.update":
    "serverSettings.audit.action.outgoing_webhook.update",
  "outgoing_webhook.delete":
    "serverSettings.audit.action.outgoing_webhook.delete",
  "outgoing_webhook.rotate":
    "serverSettings.audit.action.outgoing_webhook.rotate",
  "report.resolve": "serverSettings.audit.action.report.resolve",
  "report.attachment_reveal":
    "serverSettings.audit.action.report.attachment_reveal",
  "report.bau_view": "serverSettings.audit.action.report.bau_view",
  "role.create": "serverSettings.audit.action.role.create",
  "role.update": "serverSettings.audit.action.role.update",
  "role.delete": "serverSettings.audit.action.role.delete",
  "member.nickname_update":
    "serverSettings.audit.action.member.nickname_update",
  "member.roles_update": "serverSettings.audit.action.member.roles_update",
  "channel.overwrite_update":
    "serverSettings.audit.action.channel.overwrite_update",
  "channel.overwrite_delete":
    "serverSettings.audit.action.channel.overwrite_delete",
  "automod.rule_create": "serverSettings.audit.action.automod.rule_create",
  "automod.rule_update": "serverSettings.audit.action.automod.rule_update",
  "automod.rule_delete": "serverSettings.audit.action.automod.rule_delete",
  "automod.block": "serverSettings.audit.action.automod.block",
  // The instance operator's two levers, from the dashboard rather than
  // from this server's staff. They land in the server's own log because
  // they change the server; the actor is null, so the row reads as the
  // system did it, the same as an AutoMod block.
  "server.live_hls_update":
    "serverSettings.audit.action.server.live_hls_update",
  "channel.voice_transport_update":
    "serverSettings.audit.action.channel.voice_transport_update",
  "channel.sfu_region_update":
    "serverSettings.audit.action.channel.sfu_region_update",
  "soundboard.create": "serverSettings.audit.action.soundboard.create",
  "soundboard.update": "serverSettings.audit.action.soundboard.update",
  "soundboard.delete": "serverSettings.audit.action.soundboard.delete",
  "bot.create": "serverSettings.audit.action.bot.create",
  "bot.update": "serverSettings.audit.action.bot.update",
  "bot.delete": "serverSettings.audit.action.bot.delete",
  "bau_follow.create": "serverSettings.audit.action.bau_follow.create",
  "bau_follow.delete": "serverSettings.audit.action.bau_follow.delete",
  "bau_follow.pause": "serverSettings.audit.action.bau_follow.pause",
  "bau_follow.resume": "serverSettings.audit.action.bau_follow.resume",
  "bau_follow.remove_follower": "serverSettings.audit.action.bau_follow.remove_follower",
  "bau_follow.block": "serverSettings.audit.action.bau_follow.block",
  "bau_follow.unblock": "serverSettings.audit.action.bau_follow.unblock",
  "bau_follow.allow": "serverSettings.audit.action.bau_follow.allow",
  "bau_follow.disallow": "serverSettings.audit.action.bau_follow.disallow",
  "bau_plus.plan_update": "serverSettings.audit.action.bau_plus.plan_update",
  "bau_plus.activate": "serverSettings.audit.action.bau_plus.activate",
  "bau_plus.cancel": "serverSettings.audit.action.bau_plus.cancel",
  "bau_plus.resume": "serverSettings.audit.action.bau_plus.resume",
  "bau_plus.refund": "serverSettings.audit.action.bau_plus.refund",
  "bau_plus.grace": "serverSettings.audit.action.bau_plus.grace",
  "bau_plus.expire": "serverSettings.audit.action.bau_plus.expire",
  "bau_plus.vip_regrant": "serverSettings.audit.action.bau_plus.vip_regrant",
  "watch_party.recording_delete":
    "serverSettings.audit.action.watch_party.recording_delete",
  "forum.post_pin": "serverSettings.audit.action.forum.post_pin",
  "forum.post_lock": "serverSettings.audit.action.forum.post_lock",
  "forum.post_delete": "serverSettings.audit.action.forum.post_delete",
  "forum.post_edit": "serverSettings.audit.action.forum.post_edit",
  "forum.tags_update": "serverSettings.audit.action.forum.tags_update",
  "forum.settings_update": "serverSettings.audit.action.forum.settings_update",
  "webhook.forum_settings": "serverSettings.audit.action.webhook.forum_settings",
  "member.timeout": "serverSettings.audit.action.member.timeout",
  "member.timeout_lift": "serverSettings.audit.action.member.timeout_lift",
  "member.voice_disconnect":
    "serverSettings.audit.action.member.voice_disconnect",
  "member.voice_move": "serverSettings.audit.action.member.voice_move",
  "member.voice_mute": "serverSettings.audit.action.member.voice_mute",
  "member.voice_unmute": "serverSettings.audit.action.member.voice_unmute",
  "channel.voice_audience_on":
    "serverSettings.audit.action.channel.voice_audience_on",
  "channel.voice_audience_off":
    "serverSettings.audit.action.channel.voice_audience_off",
};

/**
 * The rule kind an `automod.block` row stores as its reason. The server writes
 * the raw kind (`keywords`), not copy, so the name comes from the same strings
 * the AutoMod pane uses for that rule.
 */
const AUDIT_AUTOMOD_KIND_KEYS: Record<AutomodRuleKind | "baseline", MessageKey> = {
  // The built-in filter's hits are stored with the reason `baseline`.
  baseline: "automod.baseline.title",
  keywords: "automod.keywords.title",
  invite_links: "automod.inviteLinks.title",
  mention_spam: "automod.mentionSpam.title",
};

/**
 * The reason to show after the action, translated when the server stored a
 * code instead of text. Every other action stores what a person typed.
 */
export function auditReasonKey(
  entry: Pick<AuditLogEntry, "action" | "reason">,
): MessageKey | null {
  if (entry.action !== "automod.block" || !entry.reason) {
    return null;
  }
  return (
    (AUDIT_AUTOMOD_KIND_KEYS as Partial<Record<string, MessageKey>>)[
      entry.reason
    ] ?? null
  );
}

/**
 * The first section of the rail a non-owner can see, in the rail's own order,
 * so the dialog never opens on a pane that is not theirs (a Manage Soundboard
 * cargo alone lands on Soundboard, a Manage Messages one on AutoMod).
 */
export function firstVisibleSection(
  visible: Partial<Record<SectionId, boolean>>,
): SectionId {
  return SECTIONS.find((section) => visible[section.id])?.id ?? "overview";
}

/**
 * The clip a soundboard entry is about, and for an edit what changed. Audio
 * is not scanned, so the name is the part of this row a moderator needs, and
 * a deleted clip's id points at nothing. Other actions render no detail.
 * An edit written before the old value was stored (`old: null`) shows the
 * new value alone.
 */
export function soundboardAuditDetails(
  entry: Pick<AuditLogEntry, "action" | "changes">,
  t: Translator["t"],
): string[] {
  if (
    entry.action !== "soundboard.create" &&
    entry.action !== "soundboard.update" &&
    entry.action !== "soundboard.delete"
  ) {
    return [];
  }
  const text = (value: unknown): string | null =>
    typeof value === "string" && value !== "" ? value : null;
  const percent = (value: unknown): string | null =>
    typeof value === "number" && Number.isFinite(value)
      ? `${Math.round(value * 100)}%`
      : null;
  const change = (key: string) => entry.changes?.find((c) => c.key === key);
  // A rename carries `name`; a volume-only edit names the clip as `clip`.
  const nameChange = change("name") ?? change("clip");
  const oldName = text(nameChange?.old);
  const newName = text(nameChange?.new);
  const details: string[] = [];
  if (entry.action === "soundboard.update") {
    if (oldName && newName) {
      details.push(
        t("serverSettings.audit.soundboard.renamed", { old: oldName, new: newName }),
      );
    } else if (newName) {
      details.push(t("serverSettings.audit.soundboard.clip", { name: newName }));
    }
    const oldVolume = percent(change("volume")?.old);
    const newVolume = percent(change("volume")?.new);
    if (newVolume) {
      details.push(
        t("serverSettings.audit.soundboard.volume", {
          old: oldVolume ?? "?",
          new: newVolume,
        }),
      );
    }
    return details;
  }
  const name = entry.action === "soundboard.delete" ? oldName : newName;
  return name ? [t("serverSettings.audit.soundboard.clip", { name })] : [];
}

/* ------------------------------------------------------------------ layout */

/**
 * The sections, in rail order.
 *
 * WHY THESE FIVE. The dialog was one column that ran a rename, a retention
 * policy, an SSO domain, a public-listing switch, a moderation queue, an audit
 * log and the button that destroys the server all past each other. The grouping
 * below is by the question an owner arrived with, not by which API each control
 * happens to call:
 *
 *  - **Overview** — what the server is: its name and its two pictures, plus the
 *    community listing, because "is this room public" is part of what it *is*.
 *  - **Access** — who can walk in without an invite. Today that is the SSO
 *    domain alone; invites and bans have their own surfaces already.
 *  - **Moderation** — the reports queue and message retention. Both are "what
 *    happens to things members said".
 *  - **Audit log** — its own door because it is a *record*, not a setting, and
 *    it is the one thing here an admin can see without being able to change
 *    anything.
 *  - **Danger zone** — export, transfer, delete. Export sits with the other two
 *    because all three are things you do to the server as a whole rather than
 *    settings you change on it, and because an export taken on the way out is
 *    the common reason to want one.
 *
 * There is no Channels section: channel management lives in the sidebar, where
 * the channels are. There is no Members or Webhooks section either — both are
 * their own dialogs already, reached from the rail and the channel row. Adding
 * a door here that opens another dialog would be a worse version of both.
 */
export type SectionId =
  | "overview"
  | "emoji"
  | "community"
  | "access"
  | "roles"
  | "soundboard"
  | "bots"
  | "apps"
  | "integrations"
  | "moderation"
  | "automod"
  | "audit"
  | "danger";

interface SectionDef {
  id: SectionId;
  label: MessageKey;
  description: MessageKey;
  icon: LucideIcon;
  /** Under the redesign: the filled Phosphor icon. */
  glyph: PhosphorIcon;
  /** False for a section an admin may see too. */
  ownerOnly: boolean;
}

const SECTIONS: SectionDef[] = [
  {
    id: "overview",
    label: "serverSettings.section.overview",
    description: "serverSettings.overview.description",
    icon: ImageIcon,
    glyph: ImageGlyph,
    ownerOnly: true,
  },
  {
    // Manage Server, the bit the icon and banner sit on.
    id: "emoji",
    label: "serverSettings.section.emoji",
    description: "serverSettings.emoji.description",
    icon: Smile,
    glyph: SmileyGlyph,
    ownerOnly: false,
  },
  {
    // The public address and the directory, a door of their own since
    // October 2026: at the foot of Overview, under the name, the pictures and
    // Baú, most owners with an address never found the directory switch.
    id: "community",
    label: "serverSettings.section.community",
    description: "serverSettings.community.description",
    icon: Globe,
    glyph: GlobeGlyph,
    ownerOnly: false,
  },
  {
    id: "access",
    label: "serverSettings.section.access",
    description: "serverSettings.access.description",
    icon: KeyRound,
    glyph: KeyGlyph,
    ownerOnly: true,
  },
  {
    id: "roles",
    label: "serverSettings.section.roles",
    description: "serverSettings.roles.description",
    icon: Users,
    glyph: UsersGlyph,
    ownerOnly: false,
  },
  {
    id: "soundboard",
    label: "serverSettings.section.soundboard",
    description: "serverSettings.soundboard.description",
    icon: PartyPopper,
    glyph: ConfettiGlyph,
    ownerOnly: false,
  },
  {
    id: "bots",
    label: "serverSettings.section.bots",
    description: "serverSettings.bots.description",
    icon: Bot,
    glyph: RobotGlyph,
    ownerOnly: false,
  },
  {
    // The apps the operator released here, each with a switch the owner can
    // only turn off. Drawn only while the `apps` flag is on for the server.
    id: "apps",
    label: "serverSettings.section.apps",
    description: "serverSettings.apps.description",
    icon: LayoutGrid,
    glyph: SquaresFourGlyph,
    ownerOnly: false,
  },
  {
    id: "integrations",
    label: "serverSettings.section.integrations",
    description: "serverSettings.integrations.description",
    icon: Webhook,
    glyph: WebhooksLogoGlyph,
    ownerOnly: false,
  },
  {
    id: "moderation",
    label: "serverSettings.section.moderation",
    description: "serverSettings.moderation.description",
    icon: ShieldCheck,
    glyph: ShieldCheckGlyph,
    ownerOnly: false,
  },
  {
    id: "automod",
    label: "serverSettings.section.automod",
    description: "serverSettings.automod.description",
    icon: ShieldBan,
    glyph: ShieldSlashGlyph,
    ownerOnly: false,
  },
  {
    id: "audit",
    label: "serverSettings.section.audit",
    description: "serverSettings.audit.description",
    icon: ScrollText,
    glyph: ScrollGlyph,
    ownerOnly: false,
  },
  {
    id: "danger",
    label: "serverSettings.section.danger",
    description: "serverSettings.danger.description",
    icon: TriangleAlert,
    glyph: WarningGlyph,
    ownerOnly: true,
  },
];


/** Heading for the pane, so a section always says what it is. */
function SectionHeader({ section }: { section: SectionDef }) {
  const { t } = useTranslation();
  return (
    <PaneHeader
      title={t(section.label)}
      description={t(section.description)}
      className="mb-5"
      titleClassName="font-display text-lg font-bold text-paper"
      descriptionClassName="mt-1 text-xs text-paper-muted"
    />
  );
}

/** A titled group inside a section. */
function Block({
  title,
  children,
  tone = "normal",
  card = false,
}: {
  title: string;
  children: ReactNode;
  tone?: "normal" | "danger";
  /** Under the redesign: the title and the fields in one card, like the channel overview's groups. */
  card?: boolean;
}) {
  return (
    <section
      className={cn(
        "space-y-2",
        card && cn(SETTINGS_CARD_REDESIGN, "redesign:p-4"),
        tone === "danger" && "rounded-lg border border-danger/40 bg-danger/5 p-4",
        // Under the redesign: a card with the danger banner's edge.
        tone === "danger" &&
          "redesign:rounded-[var(--radius-card)] redesign:border-[color:color-mix(in_oklab,var(--color-danger)_var(--banner-edge),transparent)] redesign:bg-[color:color-mix(in_oklab,var(--color-danger)_6%,transparent)] redesign:p-4",
      )}
    >
      <SectionLabel
        as="h4"
        variant="group"
        tone={tone === "danger" ? "danger" : undefined}
        className={cn(
          "font-display text-sm font-bold uppercase tracking-wider",
          tone === "danger" ? "text-danger" : "text-paper-muted",
        )}
      >
        {title}
      </SectionLabel>
      {children}
    </section>
  );
}

/* --------------------------------------------------------------- audit log */

/**
 * Visible to owners and admins alike — the whole point is that a moderator
 * with the power to kick, ban, or delete is accountable to the rest of the
 * community for having used it, not just to the owner.
 */
function AuditLogSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchAuditLog(serverId)
      .then((res) => {
        if (!cancelled) {
          setEntries(res.entries);
          setHasMore(res.hasMore);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(messageOf(err, t("serverSettings.audit.failed")));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, t]);

  async function loadMore() {
    const last = entries.at(-1);
    if (!last) {
      return;
    }
    setLoadingMore(true);
    try {
      const res = await fetchAuditLog(serverId, { before: last.id });
      setEntries((prev) => [...prev, ...res.entries]);
      setHasMore(res.hasMore);
    } catch (err) {
      setError(messageOf(err, t("serverSettings.audit.failedMore")));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="space-y-2">
      {loading && (
        <p role="status" aria-live="polite" className="text-sm text-paper-muted">
          {t("serverSettings.audit.loading")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {!loading && entries.length === 0 && !error && (
        <p className="text-sm text-paper-muted redesign:rounded-[var(--radius-card)] redesign:border redesign:border-dashed redesign:border-[color:var(--card-border)] redesign:px-6 redesign:py-8 redesign:text-center redesign:text-text-secondary">
          {t("serverSettings.audit.empty")}
        </p>
      )}
      {entries.length > 0 && (
        <ul className={cn("space-y-1.5", SETTINGS_CARD_REDESIGN, "redesign:space-y-0 redesign:overflow-hidden")}>
          {entries.map((entry) => {
            const key = (
              AUDIT_ACTION_KEYS as Partial<Record<string, MessageKey>>
            )[entry.action];
            const reasonKey = auditReasonKey(entry);
            const details = soundboardAuditDetails(entry, t);
            return (
              <li
                key={entry.id}
                className="rounded-md border border-ink-4 bg-ink-3/40 p-2 text-sm redesign:rounded-none redesign:border-0 redesign:bg-transparent redesign:px-4 redesign:py-3 redesign:not-last:border-b redesign:not-last:border-[color:var(--card-border)]"
              >
                {/* A reason is free text and can be one unbroken run of
                    characters, so it wraps anywhere rather than pushing the
                    card wider than the pane. */}
                <p className="text-paper [overflow-wrap:anywhere]">
                  <span className="font-semibold">
                    {entry.actorName ??
                      t("serverSettings.audit.departedActor")}
                  </span>{" "}
                  {/* The raw action id is the fallback for a server newer than
                      this client — legible enough to file a bug about, which a
                      blank would not be. */}
                  {key ? t(key) : entry.action}
                  {entry.reason && (
                    <span className="text-paper-muted">
                      {" "}
                      — {reasonKey ? t(reasonKey) : entry.reason}
                    </span>
                  )}
                </p>
                {details.map((detail) => (
                  <p
                    key={detail}
                    className="text-xs text-paper [overflow-wrap:anywhere]"
                  >
                    {detail}
                  </p>
                ))}
                <p className="text-xs text-paper-muted">
                  {new Date(entry.createdAt).toLocaleString()}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <Button
          variant="secondary"
          size="sm"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore
            ? t("serverSettings.audit.loadingMore")
            : t("serverSettings.audit.loadMore")}
        </Button>
      )}
    </div>
  );
}

interface ServerSettingsDialogProps {
  open: boolean;
  server: Server | null;
  currentUserId: string | null;
  canManageRoles?: boolean;
  canManageServer?: boolean;
  canManageSoundboard?: boolean;
  /** Manage Emoji: the Emoji pane. */
  canManageEmoji?: boolean;
  canManageWebhooks?: boolean;
  canModerateQueue?: boolean;
  /** Manage Messages: sees AutoMod read-only, with the test box. */
  canManageMessages?: boolean;
  /** Land on this pane when the dialog opens, if the viewer can see it. */
  requestedSection?: "roles" | "community" | "bots";
  /** The Bots pane's "create": the app closes settings and opens the bot wizard. */
  onCreateBot?: () => void;
  onClose: () => void;
  onRenamed: (server: Server) => void;
  /** `COMMUNITY_HOME_ENABLED` on this instance, from the config probe. */
  communityHomeFeatureOn?: boolean;
  onOwnershipTransferred: () => void;
  onDeleted: (serverId: string) => void;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

export function ServerSettingsDialog({
  open,
  server,
  currentUserId,
  canManageRoles = false,
  canManageServer = false,
  canManageSoundboard = false,
  canManageEmoji = false,
  canManageWebhooks = false,
  canModerateQueue = false,
  canManageMessages = false,
  requestedSection,
  onCreateBot,
  onClose,
  onRenamed,
  communityHomeFeatureOn = false,
  onOwnershipTransferred,
  onDeleted,
}: ServerSettingsDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaved, setNameSaved] = useState(false);
  const [savingName, setSavingName] = useState(false);

  const [candidates, setCandidates] = useState<ServerMember[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [transferArmed, setTransferArmed] = useState(false);
  const [transferPhrase, setTransferPhrase] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);

  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [retentionError, setRetentionError] = useState<string | null>(null);
  const [retentionSaved, setRetentionSaved] = useState(false);
  const [automodDirty, setAutomodDirty] = useState(false);
  const [ssoDomain, setSsoDomain] = useState("");
  const [savingSso, setSavingSso] = useState(false);
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [ssoSaved, setSsoSaved] = useState(false);
  const [savingRetention, setSavingRetention] = useState(false);

  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  // False on every deployment that has not turned the directory on, which is
  // all of them today — the opt-in block is then never rendered at all.
  const communitiesEnabled = useCommunitiesEnabled();

  const [section, setSection] = useState<SectionId>("overview");
  const wasOpenRef = useRef(false);
  const tabIdPrefix = useId();
  const panelId = useId();

  const serverId = server?.id ?? null;
  const isOwner = server?.role === "owner";
  const canSeeOverview = isOwner || canManageServer;
  const canSeeEmoji = (isOwner || canManageEmoji) && Boolean(serverId);
  const canSeeRoles = canManageRoles;
  const canSeeSoundboard = canManageSoundboard;
  const canSeeIntegrations = canManageWebhooks;
  // Bots: Manage Server, on a server where the `custom_bots` flag is on.
  const [botsOn, setBotsOn] = useState(false);
  useEffect(() => {
    if (!open || !serverId || !canManageServer) {
      setBotsOn(false);
      return;
    }
    let live = true;
    void fetchBotsConfig(serverId)
      .then((config) => {
        if (live) setBotsOn(config.enabled);
      })
      .catch(() => {
        if (live) setBotsOn(false);
      });
    return () => {
      live = false;
    };
  }, [open, serverId, canManageServer]);
  const canSeeBots = canManageServer && botsOn;
  const canSeeModeration = canModerateQueue || isOwner;
  const canSeeAudit = canManageServer;
  const canEditAutomod = isOwner || canManageServer;
  const canSeeAutomod = canEditAutomod || canManageMessages;
  const canOpenSettings =
    isOwner ||
    canSeeAutomod ||
    canSeeOverview ||
    canSeeEmoji ||
    canSeeRoles ||
    canSeeSoundboard ||
    canSeeBots ||
    canSeeIntegrations ||
    canSeeModeration ||
    canSeeAudit;

  // Seeded from a ref so a rename landing in the parent does not overwrite what
  // is being typed here; the form only resets when the dialog opens.
  const serverNameRef = useRef(server?.name ?? "");
  serverNameRef.current = server?.name ?? "";
  const retentionRef = useRef(server?.messageRetentionDays ?? null);
  retentionRef.current = server?.messageRetentionDays ?? null;
  const ssoRef = useRef(server?.ssoEmailDomain ?? null);
  ssoRef.current = server?.ssoEmailDomain ?? null;

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(serverNameRef.current);
    setNameError(null);
    setNameSaved(false);
    setTargetId("");
    setTransferArmed(false);
    setTransferPhrase("");
    setTransferError(null);
    setDeleteArmed(false);
    setDeletePhrase("");
    setDeleteError(null);
    setRetentionDays(retentionRef.current);
    setRetentionError(null);
    setRetentionSaved(false);
    setSsoDomain(ssoRef.current ?? "");
    setSsoError(null);
    setSsoSaved(false);
    setExportError(null);
  }, [open, serverId]);

  // Reopening lands on the first section the *current* role can see. An admin
  // reopening after an ownership change must not be left staring at a pane that
  // no longer exists for them.
  const firstSection: SectionId = isOwner
    ? "overview"
    : firstVisibleSection({
        overview: canSeeOverview,
        emoji: canSeeEmoji,
        roles: canSeeRoles,
        soundboard: canSeeSoundboard,
        integrations: canSeeIntegrations,
        moderation: canSeeModeration,
        automod: canSeeAutomod,
        audit: canSeeAudit,
      });
  const canSeeCommunity =
    communitiesEnabled && Boolean(serverId) && (isOwner || canManageServer);
  // Hidden unless the platform is on for THIS server (`GET /api/apps/config`).
  const appsOn = useServerAppsEnabled(serverId, open && (isOwner || canManageServer));
  const canSeeApps = appsOn && (isOwner || canManageServer);
  const openingSection: SectionId =
    requestedSection === "roles" && canSeeRoles
      ? "roles"
      : requestedSection === "community" && canSeeCommunity
        ? "community"
        : requestedSection === "bots" && canSeeBots
          ? "bots"
          : firstSection;
  // Apply on the closed→open render so the first paint is the requested pane,
  // not a frame of Overview. The effect still catches reopen / role changes.
  if (open && !wasOpenRef.current && section !== openingSection) {
    setSection(openingSection);
  }
  wasOpenRef.current = open;
  useEffect(() => {
    if (!open) {
      return;
    }
    setSection(openingSection);
  }, [open, serverId, openingSection]);

  useEffect(() => {
    if (!open || !isOwner || !serverId) {
      return;
    }
    let cancelled = false;
    setCandidatesLoading(true);
    void fetchMembers(serverId)
      .then((res) => {
        if (!cancelled) {
          setCandidates(res.members.filter((m) => m.id !== currentUserId));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setTransferError(
            messageOf(err, t("serverSettings.transfer.membersFailed")),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCandidatesLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, isOwner, serverId, currentUserId, t]);

  if (!open || !server) {
    return null;
  }

  const busy = savingName || transferring || deleting;
  const trimmedName = name.trim();
  const target = candidates.find((m) => m.id === targetId) ?? null;

  async function saveRetention(days: number | null) {
    if (!serverId) {
      return;
    }
    setSavingRetention(true);
    setRetentionError(null);
    setRetentionSaved(false);
    try {
      const res = await updateServer(serverId, { messageRetentionDays: days });
      if (res.server) {
        onRenamed(res.server);
        setRetentionDays(days);
        setRetentionSaved(true);
      } else {
        setRetentionError(t("serverSettings.retention.failed"));
      }
    } catch (err) {
      setRetentionError(messageOf(err, t("serverSettings.retention.failed")));
    } finally {
      setSavingRetention(false);
    }
  }

  async function saveSso() {
    if (!serverId) {
      return;
    }
    setSavingSso(true);
    setSsoError(null);
    setSsoSaved(false);
    try {
      // An empty box means "turn it off", which the API spells as explicit null
      // — sending "" would fail validation rather than clear the setting.
      const trimmed = ssoDomain.trim();
      const res = await updateServer(serverId, {
        ssoEmailDomain: trimmed === "" ? null : trimmed,
      });
      if (res.server) {
        onRenamed(res.server);
        setSsoDomain(res.server.ssoEmailDomain ?? "");
        setSsoSaved(true);
      } else {
        setSsoError(t("serverSettings.sso.failed"));
      }
    } catch (err) {
      setSsoError(messageOf(err, t("serverSettings.sso.failed")));
    } finally {
      setSavingSso(false);
    }
  }

  async function exportData() {
    if (!serverId) {
      return;
    }
    setExporting(true);
    setExportError(null);
    try {
      const blob = await exportServerData(serverId);
      // Same download mechanism a real file link uses — a Blob has no URL of
      // its own, so one is minted just long enough for the click to fire.
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${server?.name ?? "server"}-export-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(messageOf(err, t("serverSettings.export.failed")));
    } finally {
      setExporting(false);
    }
  }

  async function saveName() {
    if (!serverId || !trimmedName || trimmedName === server?.name) {
      return;
    }
    setSavingName(true);
    setNameError(null);
    setNameSaved(false);
    try {
      const res = await updateServer(serverId, { name: trimmedName });
      if (res.server) {
        onRenamed(res.server);
        setNameSaved(true);
      } else {
        setNameError(t("serverSettings.name.failed"));
      }
    } catch (err) {
      setNameError(messageOf(err, t("serverSettings.name.failed")));
    } finally {
      setSavingName(false);
    }
  }

  async function transferOwnership() {
    if (!serverId || !target) {
      return;
    }
    setTransferring(true);
    setTransferError(null);
    try {
      await updateServer(serverId, { ownerId: target.id });
      setTransferArmed(false);
      setTransferPhrase("");
      onOwnershipTransferred();
      onClose();
    } catch (err) {
      setTransferError(messageOf(err, t("serverSettings.transfer.failed")));
    } finally {
      setTransferring(false);
    }
  }

  async function destroyServer() {
    if (!serverId) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteServer(serverId);
      onDeleted(serverId);
    } catch (err) {
      setDeleteError(messageOf(err, t("serverSettings.delete.failed")));
    } finally {
      setDeleting(false);
    }
  }

  const sections = SECTIONS.filter((s) => {
    switch (s.id) {
      case "overview":
        return canSeeOverview;
      case "emoji":
        return canSeeEmoji;
      case "community":
        return canSeeCommunity;
      case "access":
        return isOwner;
      case "roles":
        return canSeeRoles;
      case "soundboard":
        return canSeeSoundboard;
      case "bots":
        return canSeeBots;
      case "apps":
        return canSeeApps;
      case "integrations":
        return canSeeIntegrations;
      case "moderation":
        return canSeeModeration;
      case "automod":
        return canSeeAutomod;
      case "audit":
        return canSeeAudit;
      case "danger":
        return isOwner;
    }
  });
  const active = sections.find((s) => s.id === section) ?? sections[0]!;

  /**
   * A plain member — neither owner nor admin — gets no rail at all.
   *
   * There is exactly one thing to say to them and no section that would contain
   * it, so a five-door surface behind which four doors are locked and the fifth
   * holds a sentence would be theatre. The `size="md"` dialog stays what it was.
   */
  if (!canOpenSettings) {
    return (
      <Dialog
        open
        title={server.name}
        eyebrow={t("serverSettings.eyebrow")}
        size="md"
        onClose={onClose}
        footer={
          <Button variant="secondary" onClick={onClose}>
            {t("serverSettings.close")}
          </Button>
        }
      >
        <div className="space-y-2 px-5 py-5">
          <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
            {t("serverSettings.readOnly.member")}
          </p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      title={server.name}
      eyebrow={t("serverSettings.eyebrow")}
      size="2xl"
      fill
      closeOnBackdrop={!transferArmed && !deleteArmed}
      onClose={onClose}
      footer={
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t("serverSettings.close")}
        </Button>
      }
    >
      <div className="flex h-full min-h-0 flex-col sm:flex-row">
        <SectionRail
          sections={sections.map((section) => ({
            id: section.id,
            label: t(section.label),
            icon: section.icon,
            glyph: section.glyph,
            danger: section.id === "danger",
            dirty: section.id === "automod" && automodDirty,
          }))}
          active={active.id}
          onSelect={setSection}
          idFor={(id) => `${tabIdPrefix}-${id}`}
          panelId={panelId}
          label={t("serverSettings.nav.label")}
        />

        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-${active.id}`}
          tabIndex={0}
          className={cn(
            "min-w-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5 focus-visible:outline-none redesign:space-y-4",
            SETTINGS_PANE_REDESIGN,
            "sm:redesign:px-8 sm:redesign:pt-7 sm:redesign:pb-8",
          )}
        >
          <SectionHeader section={active} />

          {active.id === "overview" && (
            <>
              <Block title={t("serverSettings.name.title")} card>
                <div className="space-y-2">
                <div className="flex gap-2">
                  <Input
                    value={name}
                    maxLength={64}
                    aria-label={t("serverSettings.name.label")}
                    disabled={savingName}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameSaved(false);
                    }}
                  />
                  <Button
                    disabled={
                      savingName || !trimmedName || trimmedName === server.name
                    }
                    onClick={() => void saveName()}
                  >
                    {savingName
                      ? t("serverSettings.name.saving")
                      : t("serverSettings.name.save")}
                  </Button>
                </div>
                <p
                  role="status"
                  aria-live="polite"
                  className="text-xs text-paper-muted"
                >
                  {nameSaved ? t("serverSettings.name.saved") : ""}
                </p>
                {nameError && (
                  <p role="alert" className="text-sm text-danger">
                    {nameError}
                  </p>
                )}
                </div>
              </Block>

              {serverId && (
                <ServerIdentitySection server={server} onUpdated={onRenamed} />
              )}

              {/* Baú opt-in: Server settings only (name / icon / roles panel).
                  Fail closed when the instance flag/latch is off. NEW sticker
                  lives on this control while the per-server bit is false.
                  Not channel settings, not the /c/slug listing editor, not
                  user settings. See settings-placement.test.ts. */}
              {serverId &&
                shouldShowCommunityHomeSettingsRow({
                  featureOn: communityHomeFeatureOn,
                  canManageServer,
                }) && (
                  <CommunityHomeSettingsSection
                    serverId={serverId}
                    enabled={server.communityHomeEnabled}
                    onUpdated={onRenamed}
                  />
                )}

              {/* Bring a Discord layout into this community (flag
                  `discord_import_existing`; the row checks it for this server
                  and draws nothing while it is off). */}
              {serverId && (
                <DiscordImportSettingsRow serverId={serverId} onBeforeOpen={onClose} />
              )}
            </>
          )}

          {/* Manage Server opens the panel; only the owner may tick the
              directory switch inside it. The address is the half a
              community's moderators actually need. */}
          {active.id === "community" && serverId && canSeeCommunity && (
            <CommunitySettingsSection
              bare
              serverId={serverId}
              serverName={server.name}
              canListPublicly={isOwner}
              onIdentitySaved={(patch) => onRenamed({ ...server, ...patch })}
            />
          )}

          {active.id === "access" && (
            <Block title={t("serverSettings.sso.title")} card>
              <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                {t("serverSettings.sso.description", { server: server.name })}
              </p>
              <div className="flex gap-2">
                <Input
                  value={ssoDomain}
                  placeholder="acme.com"
                  aria-label={t("serverSettings.sso.label")}
                  disabled={savingSso}
                  onChange={(e) => {
                    setSsoDomain(e.target.value);
                    setSsoSaved(false);
                    setSsoError(null);
                  }}
                />
                <Button
                  variant="secondary"
                  disabled={savingSso}
                  onClick={() => void saveSso()}
                >
                  {savingSso
                    ? t("serverSettings.sso.saving")
                    : t("serverSettings.sso.save")}
                </Button>
              </div>
              <p
                role="status"
                aria-live="polite"
                className="text-xs text-paper-muted"
              >
                {ssoSaved ? t("serverSettings.sso.saved") : ""}
              </p>
              {ssoError && (
                <p role="alert" className="text-sm text-danger">
                  {ssoError}
                </p>
              )}
            </Block>
          )}

          {active.id === "emoji" && serverId && (
            <ServerEmojiSection serverId={serverId} />
          )}

          {active.id === "roles" && serverId && (
            <RolesSettingsSection serverId={serverId} />
          )}

          {active.id === "soundboard" && serverId && (
            <SoundboardSettingsSection key={serverId} serverId={serverId} />
          )}

          {active.id === "bots" && serverId && (
            <BotsSettingsSection key={serverId} serverId={serverId} onCreate={onCreateBot ?? (() => {})} />
          )}
          {active.id === "apps" && serverId && (
            <AppsSettingsSection key={serverId} serverId={serverId} />
          )}

          {active.id === "integrations" && serverId && (
            <OutgoingWebhooksSection serverId={serverId} />
          )}

          {active.id === "moderation" && (
            <>
              {serverId && <ReportsSection serverId={serverId} />}

              {isOwner && (
                <Block title={t("serverSettings.retention.title")} card>
                  <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                    {t("serverSettings.retention.description", {
                      server: server.name,
                    })}
                  </p>
                  <Select
                    value={retentionDays === null ? "" : String(retentionDays)}
                    aria-label={t("serverSettings.retention.label")}
                    disabled={savingRetention}
                    
                    onChange={(e) =>
                      void saveRetention(
                        e.target.value === "" ? null : Number(e.target.value),
                      )
                    }
                  >
                    <option value="">
                      {t("serverSettings.retention.forever")}
                    </option>
                    <option value="30">
                      {t("serverSettings.retention.days30")}
                    </option>
                    <option value="90">
                      {t("serverSettings.retention.days90")}
                    </option>
                    <option value="365">
                      {t("serverSettings.retention.year")}
                    </option>
                  </Select>
                  <p
                    role="status"
                    aria-live="polite"
                    className="text-xs text-paper-muted"
                  >
                    {retentionSaved ? t("serverSettings.retention.saved") : ""}
                  </p>
                  {retentionError && (
                    <p role="alert" className="text-sm text-danger">
                      {retentionError}
                    </p>
                  )}
                </Block>
              )}
            </>
          )}

          {active.id === "automod" && serverId && (
            <AutomodSettingsSection
              serverId={serverId}
              onDirtyChange={setAutomodDirty}
              readOnly={!canEditAutomod}
            />
          )}

          {active.id === "audit" && serverId && (
            <AuditLogSection serverId={serverId} />
          )}

          {active.id === "danger" && (
            <>
              <Block title={t("serverSettings.export.title")} card>
                <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                  {t("serverSettings.export.description", {
                    server: server.name,
                  })}
                </p>
                <Button
                  variant="secondary"
                  disabled={exporting}
                  onClick={() => void exportData()}
                >
                  {exporting
                    ? t("serverSettings.export.preparing")
                    : t("serverSettings.export.action")}
                </Button>
                {exportError && (
                  <p role="alert" className="text-sm text-danger">
                    {exportError}
                  </p>
                )}
              </Block>

              <Block title={t("serverSettings.transfer.title")} card>
                <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                  {t("serverSettings.transfer.description", {
                    server: server.name,
                  })}
                </p>

                {candidatesLoading ? (
                  <p
                    role="status"
                    aria-live="polite"
                    className="text-sm text-paper-muted"
                  >
                    {t("serverSettings.transfer.loading")}
                  </p>
                ) : candidates.length === 0 ? (
                  <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                    {t("serverSettings.transfer.nobody")}
                  </p>
                ) : (
                  <div className="space-y-2">
                    <Select
                      value={targetId}
                      aria-label={t("serverSettings.transfer.label")}
                      disabled={transferArmed || transferring}
                      
                      onChange={(e) => setTargetId(e.target.value)}
                    >
                      <option value="">
                        {t("serverSettings.transfer.placeholder")}
                      </option>
                      {candidates.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.displayName}
                          {member.tag ? ` ${member.tag}` : ""}
                        </option>
                      ))}
                    </Select>

                    {!transferArmed ? (
                      <Button
                        variant="secondary"
                        disabled={!targetId || busy}
                        onClick={() => setTransferArmed(true)}
                      >
                        {t("serverSettings.transfer.action")}
                      </Button>
                    ) : (
                      <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
                        <p className="text-sm text-paper">
                          {t("serverSettings.transfer.confirmLead", {
                            server: server.name,
                            member: target?.displayName ?? "",
                            phrase: TRANSFER_PHRASE,
                          })}
                        </p>
                        <Input
                          value={transferPhrase}
                          aria-label={t("serverSettings.transfer.confirmAria", {
                            phrase: TRANSFER_PHRASE,
                          })}
                          autoFocus
                          disabled={transferring}
                          onChange={(e) => setTransferPhrase(e.target.value)}
                        />
                        <div className="flex gap-2">
                          <Button
                            variant="danger"
                            disabled={
                              transferring ||
                              !target ||
                              transferPhrase.trim().toUpperCase() !==
                                TRANSFER_PHRASE
                            }
                            onClick={() => void transferOwnership()}
                          >
                            {transferring
                              ? t("serverSettings.transfer.transferring")
                              : t("serverSettings.transfer.confirm")}
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={transferring}
                            onClick={() => {
                              setTransferArmed(false);
                              setTransferPhrase("");
                            }}
                          >
                            {t("serverSettings.transfer.cancel")}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {transferError && (
                  <p role="alert" className="text-sm text-danger">
                    {transferError}
                  </p>
                )}
              </Block>

              <Block title={t("serverSettings.delete.title")} tone="danger">
                <p className="text-sm text-paper-muted redesign:text-[13px] redesign:text-text-secondary">
                  {t("serverSettings.delete.description", {
                    server: server.name,
                  })}
                </p>

                {!deleteArmed ? (
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => setDeleteArmed(true)}
                  >
                    {t("serverSettings.delete.action")}
                  </Button>
                ) : (
                  <div className="space-y-2">
                    <label className="block text-sm text-paper">
                      {t("serverSettings.delete.typeLabel", {
                        server: server.name,
                      })}
                      <Input
                        className="mt-2"
                        value={deletePhrase}
                        aria-label={t("serverSettings.delete.typeAria", {
                          server: server.name,
                        })}
                        autoFocus
                        disabled={deleting}
                        onChange={(e) => setDeletePhrase(e.target.value)}
                      />
                    </label>
                    <div className="flex gap-2">
                      <Button
                        variant="danger"
                        disabled={deleting || deletePhrase !== server.name}
                        onClick={() => void destroyServer()}
                      >
                        {deleting
                          ? t("serverSettings.delete.deleting")
                          : t("serverSettings.delete.confirm")}
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={deleting}
                        onClick={() => {
                          setDeleteArmed(false);
                          setDeletePhrase("");
                        }}
                      >
                        {t("serverSettings.delete.cancel")}
                      </Button>
                    </div>
                  </div>
                )}

                {deleteError && (
                  <p role="alert" className="text-sm text-danger">
                    {deleteError}
                  </p>
                )}
              </Block>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
