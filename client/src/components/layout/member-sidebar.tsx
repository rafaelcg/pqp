import {
  AtSign,
  Ban,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Flag,
  Gavel,
  MessageCircle,
  Search,
  TimerOff,
  TimerReset,
  UserMinus,
  UserPen,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  parseBotFaceAvatar,
  type PublicUser,
  type UserStatus,
  type VoiceParticipant,
} from "@pqp/shared";
import { RightColumnTabs } from "@/components/chat/right-column-tabs";
import { ContextMenu, type ContextMenuItemDef } from "@/components/ui/context-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useRedesign } from "@/lib/redesign";
import { StatusDot } from "@/components/user/status-dot";
import { UserAvatar } from "@/components/user/user-avatar";
import { RankMarks } from "@/components/user/rank-marks";
import { useProfilePopover } from "@/components/user/user-profile-popover";
import {
  MemberModerationDialog,
  type ModerationSubject,
} from "@/components/user/member-moderation-dialog";
import { BotFace } from "@/components/bots/bot-face";
import { ServerBotTags } from "@/components/bots/server-bot-tags";
import { BetaTag } from "@/components/ui/beta-tag";
import {
  moderationActions,
  moderationNeedsConfirmation,
  publicProfileHref,
  type ProfileModerationAction,
  type ProfileModerationContext,
  type ProfileSubject,
} from "@/components/user/profile-relations";
import {
  applyMemberModeration,
  moderationActionLabel,
} from "@/lib/member-moderation";
import { ApiError, memberDisplayName, memberMatchesQuery, updateMemberNickname, type ServerMember, type ServerRole } from "@/lib/api";
import { highestRoleColor, identityMarks, rankBadges } from "@/lib/author-display";
import { useTranslation } from "@/lib/i18n";
import { useAppPresenceLine } from "@/lib/apps/presence";
import { displayRoleName } from "@/lib/role-labels";
import {
  MEMBER_PAGE_SIZE,
  NO_COLLAPSE,
  groupMembers,
  isAround,
  sectionCollapsed,
  singleSection,
  toggleSectionCollapse,
  effectiveRoleIds,
  type MemberRole,
  type MemberSection,
  type SectionCollapseState,
} from "@/lib/member-groups";
import { cn } from "@/lib/utils";
import { PANE_SIDE_REDESIGN } from "@/components/ui/pane";
import { SidebarResizeHandle } from "@/components/layout/sidebar-resize-handle";
import { useChannelSidebarWidth } from "@/hooks/use-channel-sidebar-width";
import { MEMBER_SIDEBAR_SLOT } from "@/lib/channel-sidebar-width";
import {
  PANE_HEADER_ACTION_REDESIGN,
  PANE_HEADER_REDESIGN,
  PANE_HEADER_TITLE_REDESIGN,
} from "@/components/ui/pane-header";
import {
  CATEGORY_LABEL_REDESIGN,
  CATEGORY_ROW_REDESIGN,
  SectionCaret,
} from "@/components/layout/channel-section-header";
import { ChatCircle, MagnifyingGlass, X as XGlyph } from "@phosphor-icons/react";
import { Icon } from "@/components/ui/icon";

/*
 * The member list under the redesign (s-member-list): the channel list's
 * grammar on the other side. Section headers are the category rows; a person
 * is `ui/list-row.tsx`'s `md` row on its tokens (a pill, the row roles); the
 * header is the pane header; the search is a round field.
 */
const MEMBER_ROW_REDESIGN =
  "redesign:min-h-[var(--list-row-h-md)] redesign:gap-[var(--list-row-gap)] redesign:rounded-[var(--list-row-radius)] redesign:py-1 redesign:pl-2 redesign:pr-1 redesign:hover:bg-[color:var(--list-row-hover)]";
const MEMBER_DETAIL_REDESIGN = "redesign:text-xs redesign:text-[color:var(--list-row-detail)]";

const EMPTY_MEMBERS: readonly ServerMember[] = [];

/**
 * The member list, as a sidebar that is simply *there*.
 *
 * WHY THIS EXISTS SEPARATELY FROM `members-panel.tsx`. That panel is a modal
 * moderation console — it opens over the app, loads bans and timeouts, and hangs
 * five action buttons off every row. Reaching it takes a right-click on the
 * server header or a hunt for a small icon, which is why the owner's report was
 * "we have no user list": a roster you have to go and open is not a roster you
 * can see. This is the other half of the same feature, and the two are not the
 * same component for the same reason Discord's member list is not its
 * "Server Settings → Members" table: one answers "who is here", continuously,
 * and the other answers "what am I going to do about this person".
 *
 * THE LADDER IS ON THE ROW NOW. It used to be a door into the panel and
 * nothing else, on the argument that a second copy of the enforcement ladder is
 * the code you cannot afford to have drift. The argument was right and the
 * conclusion was wrong: it meant timing one person out cost a right-click, a
 * "Manage members…", a second list of the same people, finding them again and
 * another menu. What removes the drift is one implementation, not one caller.
 * `moderationActions` decides which rungs a row may show (the same function the
 * profile card asks), `applyMemberModeration` runs them, and
 * `MemberModerationDialog` asks how long and whether you are sure. The panel
 * stays for bulk work and for the ban list.
 *
 * PRESENCE IS PULLED, NOT PUSHED, and that is not this component's decision to
 * revisit: `server/src/ws/status.ts` argues it at length (a push has to reach
 * every member of every server the changing person shares). The poll and the
 * `presence-update` nudge live on the shared roster in `App.tsx` so the
 * transcript pip and this list read the same map. This file only draws it.
 */

interface MemberSidebarProps {
  /** Set while a thread is stashed behind this list — see RightColumnTabs. */
  onSelectThread?: (() => void) | null;
  open: boolean;
  /** Column beside the transcript (true) or drawer over it. */
  wide: boolean;
  onClose: () => void;
  /** Server roster mode. Null in a conversation. */
  serverId: string | null;
  /**
   * Conversation mode: the other participants, as the DM list already holds
   * them. Only a group is worth a sidebar — a 1:1's "member list" is one row
   * naming the person whose name is already in the header, which is why
   * `App.tsx` passes null for a direct conversation.
   */
  participants: readonly PublicUser[] | null;
  /**
   * The account itself, for the conversation case only. `DmSummary.participants`
   * excludes the viewer by design — the DM list draws its title and avatars from
   * that list, and including yourself would put your own face on every 1:1 — so
   * a participant list built straight from it would say "Participants — 2" about
   * a group of three. The server roster needs nothing here: it already contains
   * everybody, the reader included.
   */
  self: PublicUser | null;
  currentUserId: string | null;
  /**
   * What this account's own status is right now, from the same hook the user
   * panel reads. The roster is pulled every few seconds, so without this the
   * viewer's own row kept the old dot after a status change until the next
   * read. Null leaves the row to the roster.
   */
  selfStatus?: UserStatus | null;
  /** The acting account's role here, for the profile card's own gating. */
  role: MemberRole;
  blockedUserIds: ReadonlySet<string>;
  /**
   * The selected server's roster, owned by the shell. Same map the
   * transcript pips read. Ignored in a conversation (see `participants`).
   */
  members?: readonly ServerMember[];
  /** Writes a nickname back onto the shared roster after a successful edit. */
  onMemberNickname?: (userId: string, nickname: string | null) => void;
  onMention?: (username: string) => void;
  /**
   * Set for staff on a server with bots on and none yet: a "create a bot"
   * row where the Bots group will be.
   */
  onCreateBot?: (() => void) | null;
  /**
   * Conversas (`conversations_home`): "Mensagem" on every row but your own and
   * a blocked one, as a hover action and in the row's menu. The shell opens or
   * reuses the conversation; a refusal comes back in the server's words.
   * Absent with the flag off, and then the rows are what they were.
   */
  onMessageMember?: (userId: string) => void;
  onReportUser?: (member: ServerMember) => void;
  onBlockUser: (userId: string) => void;
  onUnblockUser: (userId: string) => void;
  /** Opens the full moderation panel, for bulk work and the ban list. */
  onOpenMembersPanel?: () => void;
  /**
   * What the viewer may do to people in this server, exactly as the profile
   * card is handed it. Null in a conversation and for anybody holding none of
   * the staff bits, which is why this file never asks the question itself.
   */
  moderation?: ProfileModerationContext | null;
  /** channelId → participants, from the live `voice-roster` frames. */
  voiceOccupancy?: Record<string, VoiceParticipant[]>;
  /** This server's voice channels, for the "in voice" second line. */
  voiceChannels?: ReadonlyArray<{ id: string; name: string }>;
  /** Server roles, for hoist sections and name colour. */
  roles?: readonly ServerRole[];
  /**
   * Accepted-friend ids from the shell's friends snapshot. Incoming and
   * outgoing requests stay out: those people are not friends yet.
   */
  friendIds?: ReadonlySet<string>;
  canManageNicknames?: boolean;
  showManageRoster?: boolean;
}

/** A row, as the profile card wants it. */

const MODERATION_ICON: Record<ProfileModerationAction, LucideIcon> = {
  timeout: TimerOff,
  endTimeout: TimerReset,
  kick: UserMinus,
  ban: Gavel,
};

function subjectOf(member: ServerMember): ProfileSubject {
  return {
    id: member.id,
    displayName: memberDisplayName(member),
    tag: member.tag ?? null,
    avatarUrl: member.avatarUrl ?? null,
    status: member.status ?? null,
    username: member.username ?? null,
    roleIds: member.roleIds,
    rank: member.role,
    isCharacter: member.isCharacter,
    handle: member.handle ?? null,
    customStatus: member.customStatus ?? null,
  };
}

/**
 * A conversation participant, in the shape the rest of this file speaks. Role is
 * `member` because a conversation has none — nobody moderates a group DM — and
 * status is absent because `publicUserSchema` does not carry one.
 */
function asRosterRow(person: PublicUser, redesign: boolean): ServerMember {
  return {
    id: person.id,
    displayName: person.displayName,
    username: person.username,
    tag: person.tag,
    role: "member",
    avatarUrl: person.avatarUrl,
    // A group conversation carries no roster read and no presence, but it does
    // carry the recado: it is on `publicUserSchema`, so the participant list
    // already has it and the row can draw the same second line it draws in a
    // server. Presence stays absent here on purpose (see the note on the pip).
    customStatus: person.customStatus ?? null,
    // So the new look's card offers "Ver perfil" for a group's participants too.
    handle: redesign ? (person.handle ?? null) : null,
  };
}

export const MemberSidebar = memo(function MemberSidebar({
  open,
  onSelectThread = null,
  wide,
  onClose,
  serverId,
  participants,
  self,
  currentUserId,
  selfStatus = null,
  blockedUserIds,
  members = EMPTY_MEMBERS,
  onMemberNickname,
  onMention,
  onCreateBot,
  onMessageMember,
  onReportUser,
  onBlockUser,
  onUnblockUser,
  onOpenMembersPanel,
  moderation = null,
  voiceOccupancy = {},
  voiceChannels = [],
  roles = [],
  friendIds,
  canManageNicknames = false,
  showManageRoster = false,
}: MemberSidebarProps) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const width = useChannelSidebarWidth(MEMBER_SIDEBAR_SLOT);
  const openProfile = useProfilePopover();
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] =
    useState<SectionCollapseState>(NO_COLLAPSE);
  /** A rung picked from a row's menu, held until its dialog answers. */
  const [pendingModeration, setPendingModeration] = useState<{
    action: Exclude<ProfileModerationAction, "endTimeout">;
    subject: ModerationSubject;
  } | null>(null);
  /** section id → how many of its rows are mounted. */
  const [shown, setShown] = useState<Record<string, number>>({});
  const loading = !participants && members.length === 0;

  // Wipe pagination / collapse only when the server changes. Resetting on
  // every roster patch would slam the list shut each time a pip moved.
  useEffect(() => {
    setError(null);
    setQuery("");
    setShown({});
    setCollapsed(NO_COLLAPSE);
  }, [serverId]);

  // Escape closes the DRAWER only. In column mode it is not a transient thing
  // covering anything, so eating Escape there would take the key away from the
  // popover and the composer for no gain. A typed query is dismissed first so
  // the first Escape is "back to the roster", not "close the list".
  useEffect(() => {
    if (!open || wide) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (query.trim()) {
        setQuery("");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, wide, onClose, query]);

  // ----------------------------------------------------------------- grouping

  const adminRoleId = useMemo(
    () => roles.find((role) => role.systemKey === "admin")?.id ?? null,
    [roles],
  );
  const ownerRoleId = useMemo(
    () => roles.find((role) => role.systemKey === "owner")?.id ?? null,
    [roles],
  );
  const hoistedRoles = useMemo(
    () =>
      [...roles]
        .filter((role) => role.hoist && !role.isEveryone)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({
          id: role.systemKey === "owner" ? "owner" : role.id,
          name: displayRoleName(role, t, roles),
        })),
    [roles, t],
  );

  const rows = useMemo(
    () =>
      participants
        ? [...participants, ...(self ? [self] : [])].map((person) => asRosterRow(person, redesign))
        : members.map((member) => {
            const ids = effectiveRoleIds(member, adminRoleId, ownerRoleId);
            if (member.role === "owner" && !ids.includes("owner")) {
              ids.push("owner");
            }
            return {
              ...member,
              roleIds: ids,
              // Your own dot follows the panel at once, not the next poll.
              ...(redesign && selfStatus && member.id === currentUserId
                ? { status: selfStatus }
                : null),
            };
          }),
    [participants, self, members, adminRoleId, ownerRoleId, selfStatus, currentUserId, redesign],
  );

  const conversationKey = serverId
    ?? (participants ? participants.map((person) => person.id).sort().join(",") : "");

  useEffect(() => {
    setQuery("");
  }, [conversationKey]);

  const searching = query.trim().length > 0;
  const visibleRows = useMemo(
    () => rows.filter((member) => memberMatchesQuery(member, query)),
    [rows, query],
  );

  const sections = useMemo(
    () =>
      participants
        ? singleSection(visibleRows)
        : groupMembers(visibleRows, hoistedRoles, friendIds),
    [participants, visibleRows, hoistedRoles, friendIds],
  );

  // userId → where they are in this server's voice, from the live rosters. Same
  // restriction the moderation panel applies: only this server's channels, so a
  // DM call this account can see never leaks into a server's roster.
  const voiceByUser = useMemo(() => {
    const map = new Map<string, string>();
    for (const channel of voiceChannels) {
      for (const person of voiceOccupancy[channel.id] ?? []) {
        map.set(person.userId, channel.name);
      }
    }
    return map;
  }, [voiceChannels, voiceOccupancy]);

  if (!open) {
    return null;
  }
  if (!serverId && !participants) {
    return null;
  }

  // ---------------------------------------------------------------- rendering

  function headingFor(section: MemberSection<ServerMember>): string {
    let label: string;
    switch (section.kind) {
      case "role":
        label = section.label ?? t("memberList.admins");
        break;
      case "bots":
        label = t("memberList.bots");
        break;
      case "friends":
        label = t("memberList.friends");
        break;
      case "offline":
        label = t("memberList.offline");
        break;
      case "all":
        label = t("memberList.participants");
        break;
      case "online":
        label = t("memberList.online");
        break;
    }
    return t("memberList.sectionHeading", {
      label,
      count: section.members.length,
    });
  }

  async function changeNickname(member: ServerMember) {
    if (!serverId) {
      return;
    }
    const next = window.prompt(
      t("member.nicknamePrompt"),
      member.nickname ?? "",
    );
    if (next === null) {
      return;
    }
    const trimmed = next.trim();
    try {
      const nickname = trimmed.length === 0 ? null : trimmed;
      await updateMemberNickname(serverId, member.id, nickname);
      onMemberNickname?.(member.id, nickname);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : t("member.nicknameFailed"),
      );
    }
  }

  /**
   * The one rung that needs no dialog. Errors land in the same line the
   * nickname failure uses: a moderator has to be told the API said no, and the
   * row itself has nowhere to put a sentence.
   */
  async function runModeration(
    action: ProfileModerationAction,
    member: ServerMember,
  ) {
    if (!moderation) {
      return;
    }
    setError(null);
    try {
      await applyMemberModeration({
        action,
        serverId: moderation.serverId,
        userId: member.id,
      });
      moderation.onModerated();
    } catch (err) {
      setError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : t("member.moderationFailed"),
      );
    }
  }

  function menuFor(member: ServerMember): ContextMenuItemDef[] {
    const items: ContextMenuItemDef[] = [];
    const publicHref = publicProfileHref(member.handle);
    if (publicHref) {
      items.push({
        id: "public-profile",
        label: t("profile.viewPublic"),
        icon: ExternalLink,
        onSelect: () => {
          window.open(publicHref, "_blank", "noopener,noreferrer");
        },
      });
    }
    if (
      onMessageMember &&
      member.id !== currentUserId &&
      !blockedUserIds.has(member.id)
    ) {
      items.push({
        id: "message",
        label: t("friends.message"),
        icon: MessageCircle,
        onSelect: () => onMessageMember(member.id),
      });
    }
    if (onMention && member.username) {
      const username = member.username;
      items.push({
        id: "mention",
        label: t("memberList.mention"),
        icon: AtSign,
        onSelect: () => onMention(username),
      });
    }
    if (
      serverId &&
      !participants &&
      (member.id === currentUserId || canManageNicknames)
    ) {
      items.push({
        id: "nickname",
        label: t("member.nickname"),
        icon: UserPen,
        onSelect: () => void changeNickname(member),
      });
    }
    // The ladder, on the row. Only ever the rungs `moderationActions` allows,
    // which is the same judgement the card makes and mirrors the server's
    // `requireOutranked`. A plain member reads this list and finds nothing of
    // it, and a moderator never sees a rung the API would refuse.
    const rungs = participants
      ? []
      : moderationActions(member.id, currentUserId, moderation);
    if (rungs.length > 0) {
      items.push({ id: "sep-mod", label: "", separator: true });
      for (const rung of rungs) {
        items.push({
          id: `mod-${rung}`,
          label: moderationActionLabel(rung, t),
          icon: MODERATION_ICON[rung],
          danger: moderationNeedsConfirmation(rung),
          onSelect: () => {
            if (rung === "endTimeout") {
              // Lifting a sentence takes nothing away, so it is the one rung
              // with nothing to ask: no duration, no confirmation.
              void runModeration(rung, member);
              return;
            }
            setPendingModeration({
              action: rung,
              subject: {
                id: member.id,
                displayName: memberDisplayName(member),
              },
            });
          },
        });
      }
      items.push({ id: "sep-after-mod", label: "", separator: true });
    }
    if (member.id !== currentUserId) {
      items.push(
        blockedUserIds.has(member.id)
          ? {
              id: "unblock",
              label: t("profile.unblock"),
              icon: Ban,
              onSelect: () => onUnblockUser(member.id),
            }
          : {
              id: "block",
              label: t("profile.block"),
              icon: Ban,
              onSelect: () => onBlockUser(member.id),
              danger: true,
            },
      );
      if (onReportUser) {
        items.push({
          id: "report",
          label: t("profile.report"),
          icon: Flag,
          onSelect: () => onReportUser(member),
          danger: true,
        });
      }
    }
    // The door to the enforcement ladder rather than a second copy of it — see
    // the note at the top of this file.
    if (onOpenMembersPanel && showManageRoster) {
      items.push({ id: "sep", label: "", separator: true });
      items.push({
        id: "manage",
        label: t("memberList.manage"),
        icon: Users,
        onSelect: onOpenMembersPanel,
      });
    }
    return items;
  }

  function renderSection(section: MemberSection<ServerMember>): ReactNode {
    const shut = searching ? false : sectionCollapsed(section, collapsed);
    const limit = shown[section.id] ?? MEMBER_PAGE_SIZE;
    const visible = shut ? [] : section.members.slice(0, limit);
    const remaining = shut ? 0 : section.members.length - visible.length;

    return (
      <section key={section.id} data-member-section={section.id} className="mb-4">
        {searching ? (
          <div className={cn("flex w-full items-center gap-1 px-1 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-paper-muted", CATEGORY_ROW_REDESIGN, "redesign:hover:text-text-secondary")}>
            <span className={cn("truncate", CATEGORY_LABEL_REDESIGN)}>{headingFor(section)}</span>
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={!shut}
            className={cn(
              "flex w-full items-center gap-1 rounded px-1 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-paper-muted hover:text-paper",
              CATEGORY_ROW_REDESIGN,
              "redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent",
            )}
            onClick={() =>
              setCollapsed((prev) => toggleSectionCollapse(section, prev))
            }
          >
            {shut ? (
              <ChevronRight className="h-3 w-3 shrink-0 redesign:hidden" />
            ) : (
              <ChevronDown className="h-3 w-3 shrink-0 redesign:hidden" />
            )}
            <span className="hidden redesign:contents">
              <SectionCaret collapsed={shut} />
            </span>
            <span className={cn("truncate", CATEGORY_LABEL_REDESIGN)}>{headingFor(section)}</span>
          </button>
        )}
        {visible.map((member) => (
          <MemberRow
            key={member.id}
            member={member}
            blocked={blockedUserIds.has(member.id)}
            dim={!isAround(member.status)}
            voiceChannelName={voiceByUser.get(member.id) ?? null}
            items={menuFor(member)}
            nameColor={highestRoleColor(member.roleIds, roles)}
            roles={roles}
            serverId={serverId}
            onOpenProfile={(anchor) => openProfile(subjectOf(member), anchor)}
            onMessage={
              onMessageMember &&
              member.id !== currentUserId &&
              !blockedUserIds.has(member.id)
                ? () => onMessageMember(member.id)
                : undefined
            }
          />
        ))}
        {remaining > 0 && (
          <button
            type="button"
            className="mt-1 w-full rounded px-2 py-1.5 text-left text-xs text-signal hover:bg-ink-3 redesign:min-h-9 redesign:rounded-[var(--list-row-radius)] redesign:px-[var(--list-row-px)] redesign:text-[0.8125rem] redesign:font-semibold redesign:text-accent-text redesign:hover:bg-[color:var(--list-row-hover)] redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent"
            onClick={() =>
              setShown((prev) => ({
                ...prev,
                [section.id]: limit + MEMBER_PAGE_SIZE,
              }))
            }
          >
            {t("memberList.showMore", { count: remaining })}
          </button>
        )}
      </section>
    );
  }

  const total = rows.length;

  return (
    <>
      {/* Drawer mode only: a tap outside closes it, the way the mobile channel
          list already behaves. In column mode there is no outside. */}
      {!wide && (
        <button
          type="button"
          className="fixed inset-0 z-20 bg-ink/70 redesign:bg-[color:var(--sheet-scrim)]"
          aria-label={t("memberList.close")}
          onClick={onClose}
        />
      )}
      <aside
        data-member-sidebar=""
        data-immersive-hide=""
        aria-label={t("memberList.title")}
        style={wide && redesign ? ({ "--member-sidebar-width": `${width.width}px` } as CSSProperties) : undefined}
        className={cn(
          "flex shrink-0 flex-col border-l border-ink-4/60 bg-channel",
          wide
            ? cn(redesign ? "relative w-[var(--member-sidebar-width)]" : "w-60", PANE_SIDE_REDESIGN)
            : "fixed inset-y-0 right-0 z-30 w-[min(100%,15rem)] shadow-[var(--shadow-popover)]",
        )}
      >
        {wide && redesign && (
          <SidebarResizeHandle
            edge="left"
            label={t("chrome.resizeMemberList")}
            width={width.width}
            maxWidth={width.maxWidth}
            defaultWidth={MEMBER_SIDEBAR_SLOT.defaultWidth}
            onWidthChange={width.setWidth}
            onCommit={width.commitWidth}
          />
        )}
        {/* --- threads --- a thread that was swapped out for this list is
            still open as far as the reader is concerned, so it keeps a seat
            here rather than being silently discarded. */}
        {onSelectThread && (
          <div className="shrink-0 px-3 pt-2">
            <RightColumnTabs
              active="members"
              membersLabel={t("memberList.sectionHeading", {
                label: t("memberList.title"),
                count: total,
              })}
              threadLabel={t("thread.title")}
              onSelectMembers={() => {}}
              onSelectThread={onSelectThread}
            />
          </div>
        )}
        <div
          className={cn(
            "flex shrink-0 items-center justify-between gap-2 border-b border-ink-4/60 px-3",
            // The switch above already carries the heading and the count.
            onSelectThread ? "h-10" : "h-14",
            PANE_HEADER_REDESIGN,
            onSelectThread && "redesign:h-12",
          )}
        >
          {!onSelectThread && (
            <p className={cn("truncate text-[11px] font-semibold uppercase tracking-wider text-paper-muted", "redesign:font-[family-name:var(--type-title-font)] redesign:font-bold redesign:normal-case redesign:tracking-normal", PANE_HEADER_TITLE_REDESIGN)}>
              {t("memberList.sectionHeading", {
                label: t("memberList.title"),
                count: total,
              })}
            </p>
          )}
          {/* `side="left"`: this sits in the top-right corner of the window,
              where a bubble above or beside it would run off the edge. */}
          <Tooltip label={t("memberList.close")} side="left">
            <button
              type="button"
              className={cn("shrink-0 rounded-md p-1.5 text-paper-muted hover:bg-ink-3 hover:text-paper", PANE_HEADER_ACTION_REDESIGN, "redesign:ml-auto redesign:-mr-1.5 redesign:flex redesign:items-center redesign:justify-center redesign:p-0")}
              onClick={onClose}
            >
              <X className="h-4 w-4 redesign:hidden" />
              <Icon icon={XGlyph} kind="symbol" size="md" className="hidden redesign:block" />
            </button>
          </Tooltip>
        </div>

        {rows.length > 0 && (
          <div role="search" className="shrink-0 px-2 pb-1 pt-2 redesign:px-3 redesign:pt-2">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-paper-muted redesign:hidden"
              />
              <Icon
                icon={MagnifyingGlass}
                kind="symbol"
                size="sm"
                className="pointer-events-none absolute left-3.5 top-1/2 hidden -translate-y-1/2 text-[color:var(--input-placeholder)] redesign:block"
              />
              <input
                ref={searchRef}
                type="search"
                value={query}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="search"
                aria-label={t("memberList.search")}
                placeholder={t("memberList.search")}
                className={cn(
                  "h-9 w-full appearance-none rounded-xl bg-ink-2 pl-9 text-sm text-paper placeholder:text-paper-muted",
                  "focus:outline-none focus:ring-2 focus:ring-signal/60",
                  // The sidebar search's pill, like "Buscar mensagens" across the shell.
                  "redesign:h-[var(--sidebar-search-h)] redesign:rounded-full redesign:border redesign:border-[color:var(--sidebar-search-border)] redesign:bg-[color:var(--sidebar-search-bg)] redesign:pl-10 redesign:text-text redesign:placeholder:text-[color:var(--input-placeholder)] redesign:hover:bg-[color:var(--sidebar-search-hover)] redesign:focus:ring-accent",
                  "[&::-webkit-search-cancel-button]:hidden",
                  searching ? "pr-9" : "pr-3",
                )}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                  }
                }}
              />
              {searching && (
                <button
                  type="button"
                  aria-label={t("memberList.searchClear")}
                  className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-paper-muted hover:bg-ink-3 hover:text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:rounded-full redesign:text-text-secondary redesign:hover:bg-[color:var(--button-ghost-hover)] redesign:hover:text-text redesign:focus-visible:ring-accent"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  <X className="h-3.5 w-3.5 redesign:hidden" />
                  <Icon icon={XGlyph} kind="symbol" size="sm" className="hidden redesign:block" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* `relative`: the scroller is the containing block for anything
            absolutely positioned inside it. Without it the `sr-only` label
            on every rank mark escaped this clip, sat below the window for a
            long roster, and gave the app shell height to scroll into
            (e2e/app-shell-scroll.spec.ts). */}
        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-3 redesign:px-3 redesign:py-2">
          {error && (
            <p role="alert" className="px-1 pb-2 text-xs text-danger">
              {error}
            </p>
          )}
          {loading && sections.length === 0 && !error && (
            <p
              role="status"
              aria-live="polite"
              className="px-1 py-2 text-xs text-paper-muted redesign:px-2 redesign:text-[0.8125rem] redesign:text-text-secondary"
            >
              {t("memberList.loading")}
            </p>
          )}
          {!loading && sections.length === 0 && !error && (
            <p className="px-1 py-2 text-xs text-paper-muted redesign:px-2 redesign:text-[0.8125rem] redesign:text-text-secondary">
              {searching
                ? t("memberList.noMatches", { query: query.trim() })
                : t("memberList.empty")}
            </p>
          )}
          {(() => {
            if (!onCreateBot || searching || sections.some((s) => s.kind === "bots")) {
              return sections.map(renderSection);
            }
            // Where the Bots group would sit: after the hoisted roles.
            const at = sections.findIndex((s) => s.kind !== "role");
            const split = at === -1 ? sections.length : at;
            return (
              <>
                {sections.slice(0, split).map(renderSection)}
                <BotInviteRow onCreate={onCreateBot} />
                {sections.slice(split).map(renderSection)}
              </>
            );
          })()}
        </div>
      </aside>
      {moderation && (
        <MemberModerationDialog
          action={pendingModeration?.action ?? null}
          subject={pendingModeration?.subject ?? null}
          serverId={moderation.serverId}
          onDone={() => {
            moderation.onModerated();
            // A kick or a ban takes the row this menu was opened on off the
            // list. `onRolesChanged` is the shell's roster re-read, and the
            // roster is the thing the reader is looking at right now.
            moderation.onRolesChanged?.();
          }}
          onClose={() => setPendingModeration(null)}
        />
      )}
    </>
  );
});

// --------------------------------------------------------------------- a row

interface MemberRowProps {
  member: ServerMember;
  /**
   * The viewer has blocked this person. Only the recado cares: a block is the
   * reader saying they do not want this account's writing, and a status line is
   * the one thing on this row that this account wrote. The name and the picture
   * stay, because the row still has to be identifiable enough to unblock.
   */
  blocked: boolean;
  /** Offline rows are drawn back, the way every member list does it. */
  dim: boolean;
  voiceChannelName: string | null;
  items: ContextMenuItemDef[];
  nameColor: string | null;
  roles: readonly ServerRole[];
  /** The server this list is of: an app line counts only this server's channels. */
  serverId?: string | null;
  onOpenProfile: (anchor: HTMLElement) => void;
  /** Conversas: the row's "Mensagem" door. Absent for yourself and a block. */
  onMessage?: () => void;
}

/**
 * One person: picture, pip, name, and a second line when there is something true
 * to put on it.
 *
 * THE SECOND LINE IS THE RECADO, and the third is voice.
 *
 * That order was decided when there was no recado to draw and the voice line
 * had the slot to itself: a person's own line about themselves outranks a fact
 * the channel list is already showing two inches to the left. Both can be true
 * at once, so both are drawn when both are, and each is capped at one line.
 *
 * NEITHER LINE WRAPS. A member list whose rows are different heights stops
 * being scannable, and a recado is the one field here whose length somebody
 * else chooses. Eighty characters is roughly twice what fits at this width, so
 * `truncate` is the normal case rather than the edge case, and the `title`
 * carries the rest for anybody who wants it. The tooltip is on the text and not
 * on the row: the row's own title says "open profile", and two nested titles
 * would make which one appears a matter of where the pointer stopped.
 *
 * `data-member-sidebar-trigger` rather than `members-panel`'s
 * `data-member-trigger`: both can be on screen at once (the panel opens over
 * this), and one attribute matching two elements would make every existing
 * `[data-member-trigger=...]` locator ambiguous.
 */
function MemberRow({
  member,
  blocked,
  dim,
  voiceChannelName,
  items,
  nameColor,
  roles,
  serverId,
  onOpenProfile,
  onMessage,
}: MemberRowProps) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const status = member.status ?? null;
  const shown = memberDisplayName(member);
  // Absent and empty are the same thing here. The API stores NULL for a recado
  // that normalises to nothing, but a client must not depend on that being the
  // only shape it will ever see: an empty string would draw a blank line that
  // makes one row taller than its neighbours for no visible reason.
  const recado = blocked ? null : member.customStatus?.trim() || null;
  // In an app, that app is the line (decision 6) and the recado returns when
  // the person leaves it. Only this server's channels count for this list.
  const appLine = useAppPresenceLine(member.id, shown, "short", serverId);
  const statusLine = appLine ?? recado;

  const serverBot = parseBotFaceAvatar(member.avatarUrl) !== null;
  return (
    <ContextMenu items={items}>
      <div
        className={cn(
          "group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-ink-3",
          dim && "opacity-60 hover:opacity-100",
          MEMBER_ROW_REDESIGN,
          "redesign:relative",
          dim && "redesign:opacity-[var(--list-row-muted-opacity)]",
        )}
      >
        <button
          type="button"
          data-member-sidebar-trigger={member.id}
          title={t("profile.open", { name: shown })}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:gap-[var(--list-row-gap)] redesign:rounded-full redesign:focus-visible:ring-accent"
          onClick={(event) => onOpenProfile(event.currentTarget)}
        >
          <span className="relative shrink-0">
            <UserAvatar
              name={shown}
              avatarUrl={member.avatarUrl}
              className="h-8 w-8"
              rounded="full"
              fallbackClassName="bg-ink-3 text-xs"
              // A switched-off server bot is listed offline: it sleeps.
              botFace={member.isCharacter && member.status === "offline" ? "dormindo" : undefined}
            />
            {/* Null means the payload carried no status at all — a group
                conversation's participants. Nothing is drawn rather than a
                confident "offline" for everybody. */}
            {status && (
              <StatusDot
                status={status}
                className="absolute -bottom-0.5 -right-0.5 redesign:bottom-0 redesign:right-0"
                ringClassName="rounded-full bg-channel ring-2 ring-channel redesign:bg-[color:var(--avatar-dot-ring)] redesign:ring-[color:var(--avatar-dot-ring)]"
              />
            )}
          </span>
          {/* Where the message button floats over the row, the text fades under it
              while the row is hovered or focused, so nothing reflows. */}
          <span className="min-w-0 flex-1 redesign:[@media(hover:hover)]:group-hover:[mask-image:linear-gradient(to_left,transparent_2.75rem,#000_3.75rem)] redesign:[@media(hover:hover)]:group-focus-within:[mask-image:linear-gradient(to_left,transparent_2.75rem,#000_3.75rem)]">
            {/* `text-paper` explicitly: role colours are the next thing to land
                here, and a name that inherits its colour has nowhere to put
                one. */}
            <span className="flex min-w-0 items-center gap-1">
              <span
                className={cn(
                  "truncate text-sm font-medium",
                  !nameColor && "text-paper",
                  // The message row's clamp, so a role colour reads on both
                  // themes and a name is the same colour in both places.
                  nameColor &&
                    "redesign:text-[color:oklch(from_var(--role-color)_max(l,0.72)_c_h)]! redesign:[:root[data-theme=light]_&]:text-[color:oklch(from_var(--role-color)_min(l,0.52)_c_h)]!",
                )}
                style={nameColor ? ({ color: nameColor, "--role-color": nameColor } as CSSProperties) : undefined}
              >
                {shown}
              </span>
              <RankMarks
                marks={identityMarks({
                  rank: member.role,
                  // A server bot says so in words (BOT, BETA) instead.
                  isCharacter: serverBot ? false : member.isCharacter,
                  ...rankBadges(member.roleIds, roles),
                })}
              />
              {serverBot && <ServerBotTags />}
            </span>
            {statusLine && (
              <span
                className={cn(
                  "block truncate text-[11px] text-paper-muted",
                  MEMBER_DETAIL_REDESIGN,
                  appLine && "redesign:text-[color:var(--app-run-text)]",
                )}
                title={statusLine}
                data-member-custom-status={appLine ? undefined : member.id}
                data-member-app-presence={appLine ? member.id : undefined}
              >
                {statusLine}
              </span>
            )}
            {voiceChannelName && (
              <span className="block truncate text-[11px] text-signal redesign:text-xs redesign:font-medium redesign:text-success">
                {t("memberList.inVoice", { channel: voiceChannelName })}
              </span>
            )}
          </span>
        </button>
        {onMessage && (
          <Tooltip
            label={t("friends.message")}
            name={`${t("friends.message")}: ${shown}`}
            // Beside the button under the redesign, so it never covers the
            // row above (its status line).
            side={redesign ? "left" : undefined}
          >
            <button
              type="button"
              data-member-message={member.id}
              // Out of the flow where a pointer can hover, so a status line
              // keeps its full width until the row is hovered.
              className="redesign:[@media(hover:hover)]:absolute redesign:[@media(hover:hover)]:right-1.5 redesign:[@media(hover:hover)]:top-1/2 redesign:[@media(hover:hover)]:-translate-y-1/2 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-text-tertiary opacity-0 transition-opacity duration-[var(--duration-fast)] hover:bg-surface-3 hover:text-text focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 redesign:rounded-full redesign:text-text-secondary redesign:hover:bg-[color:var(--button-ghost-hover)] redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent"
              onClick={onMessage}
            >
              <MessageCircle className="h-4 w-4 redesign:hidden" aria-hidden="true" />
              <Icon icon={ChatCircle} size="sm" className="hidden redesign:block" />
            </button>
          </Tooltip>
        )}
      </div>
    </ContextMenu>
  );
}

/** No bot yet: the member list's own invitation to make one, for staff. */
function BotInviteRow({ onCreate }: { onCreate: () => void }) {
  const { t } = useTranslation();
  return (
    <section data-member-section="bot-invite" className="mb-4">
      <p className={cn("px-1 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-tertiary", CATEGORY_ROW_REDESIGN, "redesign:flex redesign:items-center redesign:hover:text-text-secondary", CATEGORY_LABEL_REDESIGN)}>
        {t("bots.memberList.heading")}
      </p>
      <button
        type="button"
        onClick={onCreate}
        className="group flex w-full items-center gap-2.5 rounded-[var(--radius-control)] border border-dashed border-border-strong px-2 py-2 text-left transition-colors duration-[var(--duration-fast)] hover:border-accent hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring)] redesign:gap-3 redesign:rounded-[var(--radius-card)] redesign:p-2.5 redesign:hover:bg-[color:var(--list-row-hover)] redesign:focus-visible:ring-accent"
      >
        <BotFace color="lime" face="curioso" className="h-8 w-8" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-semibold text-text">
            {t("bots.memberList.create")}
            <BetaTag />
          </span>
          <span className="block truncate text-xs text-text-tertiary">{t("bots.memberList.hint")}</span>
        </span>
      </button>
    </section>
  );
}
