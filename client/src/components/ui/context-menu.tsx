import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import {
  CaretRight as PhCaretRight,
  Plus as PhPlus,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { BELOW_SM_QUERY } from "@/lib/breakpoints";
import { horizontalShiftIntoView } from "@/lib/context-menu-placement";
import { isRedesignOn } from "@/lib/redesign";
import { createSpentPress } from "@/lib/spent-press";
import { cn } from "@/lib/utils";
import { Icon, type IconKind } from "@/components/ui/icon";
import {
  MENU_ICON_BOX,
  MENU_ROW,
  MENU_SURFACE,
  MenuItemRows,
  MenuRowIcon,
  type MenuItemComponentProps,
  type MenuSeparatorComponentProps,
} from "@/components/ui/menu-items";

export interface ContextMenuItemDef {
  id: string;
  label: string;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  /**
   * A non-interactive label over the rows below it. For a menu whose items
   * differ in WHO they affect rather than in what they do, where the
   * difference is not in any one label ("Parar de ouvir" against "Parar pra
   * todos") and a separator alone does not say it.
   */
  heading?: boolean;
  /** Left of the label. Menus that set this on any row reserve the column. */
  icon?: LucideIcon;
  /**
   * The Phosphor twin of `icon`, drawn instead of it under the redesign
   * (`IconSwap`). Only read beside `icon`. Without it the row draws `icon`
   * in both looks, exactly as before.
   */
  glyph?: PhosphorIcon;
  /** The glyph's weight rule (`ui/icon.tsx`): `object` fill, `symbol` bold. */
  glyphKind?: IconKind;
  /** Tick on the right. Used for exclusive choices like notification level. */
  checked?: boolean;
  /**
   * A second, smaller line under the label: what the choice reaches, or why
   * a row is disabled. Described by, never part of, the row's name, so a
   * test or a screen reader still finds the row by its label alone.
   */
  detail?: string;
  /**
   * A small non-interactive mark at the end of the row, such as the `BetaTag`
   * beside "Fórum" in the Texto section's "+" menu. Read as part of the row's
   * name, so keep it a word or two; the label alone must still say what the
   * row does.
   */
  trailing?: ReactNode;
  /**
   * Rows that open beside this one instead of a choice of its own (the
   * message menu's "Copiar"). `ContextMenu` only: `Menu` draws the row and
   * ignores this. Arrow right opens it, arrow left closes it. Keep it off a
   * phone sheet, where a submenu has nowhere to open.
   */
  submenu?: ContextMenuItemDef[];
}

/**
 * One emoji in the strip across the top of the menu.
 *
 * Separate from `ContextMenuItemDef` on purpose. Quick reactions used to be
 * ordinary items, and an item is a full-width row — eight of them stacked into
 * a tall column of one emoji per line, which is what the menu looked like on
 * desktop and on iOS. Giving them their own type is what stops the next person
 * from putting an emoji back in `items` and re-growing the column.
 */
export interface ContextMenuReactionDef {
  emoji: string;
  /**
   * Accessible name override. Left undefined the emoji itself names the
   * button, which is what a reader wants; set it only to add state ("you
   * already reacted with this one") that the glyph cannot carry.
   */
  label?: string;
  onSelect: () => void;
  /** Drawn lit, the same way the reaction pill under the message is. */
  active?: boolean;
}

interface ContextMenuProps {
  items: ContextMenuItemDef[];
  /**
   * Drawn as ONE horizontal row at the top of the menu, above `items`.
   * Empty or omitted and the strip is not rendered at all.
   */
  reactions?: ContextMenuReactionDef[];
  /** Accessible name for the strip as a whole. */
  reactionsLabel?: string;
  /** The `+` at the tail of the strip. Omitted and no tail is drawn. */
  onMoreReactions?: () => void;
  /** Accessible name for that `+`. */
  moreReactionsLabel?: string;
  children: ReactNode;
  disabled?: boolean;
  /**
   * The menu stays mounted but its trigger hears nothing: no right-click and
   * no long-press timer. For a menu nested in another menu's trigger that
   * must let a press through to the outer one (an image inside a message row,
   * for a finger). Unlike `disabled` it does not change the tree, so it can
   * flip in the middle of a press without remounting the child.
   */
  triggerDisabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Under the redesign, below `sm`, the menu rises from the bottom edge as a
   * sheet instead of floating at the finger (the text channels canvas,
   * "Segurando uma mensagem"). The rule lives in index.css, on
   * `[data-sheet-on-phone]`, because Radix positions the wrapper inline.
   */
  sheetOnPhone?: boolean;
  /**
   * Drawn at the top of the phone sheet, under its grabber and above the
   * reaction strip: what the sheet acts on (the message menu's author and
   * excerpt). Opt-in, so the image menu and channel rows stay as they are.
   * Only under the redesign, below `sm`, and only with `sheetOnPhone`.
   */
  sheetHeader?: ReactNode;
}

/** Keeps the menu clear of the very edge of the window on every side. */
const COLLISION_PADDING = 8;

export function ContextMenu({
  items,
  reactions,
  reactionsLabel,
  onMoreReactions,
  moreReactionsLabel,
  children,
  disabled = false,
  triggerDisabled = false,
  onOpenChange,
  sheetOnPhone = false,
  sheetHeader,
}: ContextMenuProps) {
  // Radix anchors the menu to a zero-size rect at the pointer, which is right —
  // but it hardcodes `side="right" align="start"`, so floating-ui handles
  // vertical overflow with `shift`, which slides the menu along the anchor
  // instead of flipping it. A menu taller than the room below the click (a
  // message menu is ~550px; the room below a message row is usually far less)
  // gets dragged up until its *middle* is at the pointer, leaving the click
  // sitting in the menu's left edge with the menu's corners hundreds of pixels
  // away. That is what reads as "the menu belongs to nothing".
  //
  // `side`/`align` are overwritten by Radix's own Content, so they cannot be
  // corrected from here — but `alignOffset` is passed through. Measuring the
  // menu as it mounts and offsetting by its own height flips it above the
  // pointer the way a native context menu does, which puts a corner back on the
  // click. When it fits neither way the offset stays at zero and Radix's
  // collision handling takes over, with a max-height so it can still never
  // spill out of the window.
  const pointerYRef = useRef(0);
  const [alignOffset, setAlignOffset] = useState(0);

  // The same problem on the other axis, with no prop to fix it: Radix pins
  // `side="right"` and `sideOffset={2}` after our props, so the menu opens 2px
  // right of the pointer. It flips to the left when the right side has no room,
  // but a phone is narrower than twice the menu, so at a long-press near the
  // middle of a 390px screen NEITHER side fits. Radix keeps the less bad one
  // and lets it hang off the edge, which cut the reaction strip and its `+`.
  // Once Radix has placed the menu, measure it and slide it back in with the
  // `translate` property, which does not touch the `transform` Radix positions
  // with. The wrapper's `style` changes on every placement, including a
  // resize, so watching it keeps the correction current.
  const [shiftX, setShiftX] = useState(0);
  const shiftXRef = useRef(0);
  const placementObserverRef = useRef<MutationObserver | null>(null);
  useEffect(() => () => placementObserverRef.current?.disconnect(), []);

  const fingerRef = useRef(false);
  const recordPointer = useCallback((event: { clientY: number }) => {
    pointerYRef.current = event.clientY;
  }, []);
  const recordPress = useCallback(
    (event: { clientY: number; pointerType: string }) => {
      recordPointer(event);
      fingerRef.current = event.pointerType !== "mouse";
    },
    [recordPointer],
  );

  const placeContent = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      // Next open starts from the unflipped placement and measures again.
      setAlignOffset(0);
      shiftXRef.current = 0;
      setShiftX(0);
      placementObserverRef.current?.disconnect();
      placementObserverRef.current = null;
      return;
    }
    const clampSideways = () => {
      const next = horizontalShiftIntoView(
        node.getBoundingClientRect(),
        shiftXRef.current,
        window.innerWidth,
        COLLISION_PADDING,
      );
      if (Math.abs(next - shiftXRef.current) < 0.5) return;
      shiftXRef.current = next;
      setShiftX(next);
    };
    const wrapper = node.parentElement;
    if (wrapper && typeof MutationObserver !== "undefined") {
      placementObserverRef.current?.disconnect();
      placementObserverRef.current = new MutationObserver(clampSideways);
      placementObserverRef.current.observe(wrapper, {
        attributes: true,
        attributeFilter: ["style"],
      });
    }
    const height = node.offsetHeight;
    const pointerY = pointerYRef.current;
    const spaceBelow = window.innerHeight - pointerY - COLLISION_PADDING;
    const spaceAbove = pointerY - COLLISION_PADDING;
    const fitsBelow = height <= spaceBelow;
    const fitsAbove = height <= spaceAbove;
    // Flip when it cannot sit below, or when both sides fit and there is
    // more room above. That keeps a last-row menu on the click instead of
    // hanging into empty space below a short sheet.
    const openAbove = fitsAbove && (!fitsBelow || spaceAbove > spaceBelow);
    setAlignOffset(openAbove ? -height : 0);
  }, []);

  // Under the redesign the press that opened the menu chooses nothing when it
  // is let go, whatever ended up under it (`lib/spent-press.ts`): a finger
  // after a long press, or the release of the right click that raised the
  // sheet. Radix would run the row it lands on, and "Apagar" is in that list.
  // It holds until a new touch, press or key. A mouse over a floating menu is
  // left alone: press, drag to a row and let go is a way to choose there.
  const [spentPress] = useState(() =>
    typeof document === "undefined" ? null : createSpentPress(document),
  );
  useEffect(() => () => spentPress?.end(), [spentPress]);
  const handleOpenChange = useCallback(
    (open: boolean) => {
      const risesUnderPointer =
        sheetOnPhone &&
        typeof window !== "undefined" &&
        (window.matchMedia?.(BELOW_SM_QUERY).matches ?? false);
      if (open && isRedesignOn() && (fingerRef.current || risesUnderPointer)) {
        spentPress?.begin();
      } else {
        spentPress?.end();
      }
      onOpenChange?.(open);
    },
    [onOpenChange, sheetOnPhone, spentPress],
  );
  const dropIfSpent = (event: SyntheticEvent) => {
    if (spentPress?.isSpent()) {
      // Prevented, so Radix's handler on the row skips it, and stopped, so
      // the click never reaches the row at all.
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const strip = reactions ?? [];
  const hasStrip = strip.length > 0;
  if (disabled || (items.length === 0 && !hasStrip)) {
    return <>{children}</>;
  }

  return (
    <ContextMenuPrimitive.Root onOpenChange={handleOpenChange}>
      {/* Radix composes these with its own handlers, so the coordinates
          recorded here are exactly the ones it anchors to — for a right-click
          and for the touch long-press alike. */}
      <ContextMenuPrimitive.Trigger
        asChild
        disabled={triggerDisabled}
        onContextMenu={recordPointer}
        onPointerDown={recordPress}
      >
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          ref={placeContent}
          alignOffset={alignOffset}
          collisionPadding={COLLISION_PADDING}
          style={shiftX === 0 ? undefined : { translate: `${shiftX}px 0` }}
          // Named so a test can address the open menu and its rows without
          // matching on translated labels.
          data-context-menu=""
          data-sheet-on-phone={sheetOnPhone ? "" : undefined}
          // `animate-fade-in` rather than `animate-rise`: the latter animates
          // `translateY(14px)` over 650ms, so the menu spends half a second
          // visibly detached from the point it is anchored to.
          className={cn(
            MENU_SURFACE,
            "z-[100] max-h-[var(--radix-context-menu-content-available-height)]",
            // The strip sets the width: it is a fixed number of equal cells
            // laid out in a row, and a menu narrower than their natural width
            // would wrap them back into the column this exists to kill.
            hasStrip ? "min-w-[16.5rem]" : "min-w-[11.5rem]",
          )}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerUpCapture={dropIfSpent}
          onClickCapture={dropIfSpent}
        >
          {sheetOnPhone && (
            // The sheet's grab handle, drawn only (the scrim or Escape
            // closes it). The same mark the reactions sheet draws.
            <span
              aria-hidden
              data-sheet-grabber=""
              className="mx-auto mb-2 mt-0.5 hidden h-1 w-9 rounded-full bg-[color:var(--color-border-strong)] redesign:max-sm:block"
            />
          )}
          {sheetOnPhone && sheetHeader && (
            // A copy of what is on the page, so hidden from assistive tech:
            // the menu's rows already say what they act on.
            <div
              data-sheet-header=""
              aria-hidden
              className="mb-1.5 hidden border-b border-[color:var(--menu-separator,var(--color-border))] px-2.5 pb-2.5 redesign:max-sm:block"
            >
              {sheetHeader}
            </div>
          )}
          {hasStrip && (
            <>
              {/* ONE ROW. `flex` with no wrapping and equal-basis cells is the
                  whole fix — every emoji shares a y-centre, which is what a
                  quick-reaction strip is supposed to look like and what the
                  e2e test measures. */}
              <div
                role="group"
                aria-label={reactionsLabel}
                className="flex items-center gap-0.5 px-0.5 pb-1"
                data-quick-reactions=""
              >
                {strip.map((reaction) => (
                  <ContextMenuPrimitive.Item
                    key={reaction.emoji}
                    aria-label={reaction.label}
                    onSelect={reaction.onSelect}
                    data-quick-reaction=""
                    className={cn(
                      "flex h-8 flex-1 cursor-default select-none items-center justify-center rounded-[var(--menu-row-radius,var(--radius-control))] text-base leading-none outline-none redesign:h-[var(--menu-strip-h)] redesign:text-lg data-[highlighted]:bg-[color:var(--menu-row-hover,var(--color-surface-2))]",
                      reaction.active && "bg-accent/15 ring-1 ring-accent/40",
                    )}
                  >
                    {reaction.emoji}
                  </ContextMenuPrimitive.Item>
                ))}
                {onMoreReactions && (
                  <ContextMenuPrimitive.Item
                    aria-label={moreReactionsLabel}
                    onSelect={onMoreReactions}
                    data-quick-reaction-more=""
                    className="flex h-8 flex-1 redesign:h-[var(--menu-strip-h)] cursor-default select-none items-center justify-center rounded-[var(--menu-row-radius,var(--radius-control))] border border-dashed border-[color:var(--menu-more-edge,var(--color-border))] text-sm leading-none text-text-tertiary outline-none data-[highlighted]:bg-[color:var(--menu-row-hover,var(--color-surface-2))] data-[highlighted]:text-text"
                  >
                    <span aria-hidden="true" className="redesign:hidden">+</span>
                    <PhPlus aria-hidden="true" weight="bold" className="hidden size-4 redesign:block" />
                  </ContextMenuPrimitive.Item>
                )}
              </div>
              {items.length > 0 && (
                <div className="mb-1 redesign:mb-1.5 h-px bg-[color:var(--menu-separator,var(--color-border))]" />
              )}
            </>
          )}
          {items.some((item) => item.submenu) ? (
            <RowsWithSubmenus items={items} />
          ) : (
            <MenuItemRows items={items} Item={RadixItem} Separator={RadixSeparator} />
          )}
          {sheetOnPhone && (
            // Clear of the home indicator. The sheet's own bottom padding
            // (index.css) is `max(0.75rem, inset)`, which on a phone with an
            // inset is the inset alone and put the last row right on the
            // indicator. This adds the 0.75rem back there, and nothing on a
            // screen without an inset.
            <div
              aria-hidden
              data-sheet-safe-area=""
              className="hidden h-[min(0.75rem,env(safe-area-inset-bottom))] redesign:max-sm:block"
            />
          )}
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

const RadixItem = ContextMenuPrimitive.Item as ComponentType<MenuItemComponentProps>;
const RadixSeparator =
  ContextMenuPrimitive.Separator as ComponentType<MenuSeparatorComponentProps>;

/**
 * `items` with one or more `submenu` rows. Runs of plain rows still go
 * through `MenuItemRows`, so they look exactly as in every other menu; a
 * submenu row is drawn here, on the same row recipe. Each run reserves its
 * own icon column, so a menu that mixes rows with and without icons around
 * a submenu can misalign; the message menu puts an icon on every row.
 */
function RowsWithSubmenus({ items }: { items: ContextMenuItemDef[] }) {
  const reserveIcon = items.some((item) => !item.separator && !item.heading && item.icon);
  const parts: ReactNode[] = [];
  let run: ContextMenuItemDef[] = [];
  const flush = () => {
    if (run.length > 0) {
      parts.push(
        <MenuItemRows key={`run-${run[0].id}`} items={run} Item={RadixItem} Separator={RadixSeparator} />,
      );
      run = [];
    }
  };
  for (const item of items) {
    if (!item.submenu || item.separator || item.heading) {
      run.push(item);
      continue;
    }
    flush();
    parts.push(<SubmenuRow key={item.id} item={item} reserveIcon={reserveIcon} />);
  }
  flush();
  return <>{parts}</>;
}

function SubmenuRow({ item, reserveIcon }: { item: ContextMenuItemDef; reserveIcon: boolean }) {
  const rows = item.submenu ?? [];
  return (
    <ContextMenuPrimitive.Sub>
      <ContextMenuPrimitive.SubTrigger
        disabled={item.disabled || rows.length === 0}
        data-menu-item={item.id}
        className={cn(
          MENU_ROW,
          "text-left text-text data-[state=open]:bg-[color:var(--menu-row-hover,var(--color-surface-2))]",
        )}
      >
        {reserveIcon && (
          <span aria-hidden="true" className={MENU_ICON_BOX}>
            <MenuRowIcon item={item} />
          </span>
        )}
        <span className="min-w-0 flex-1 whitespace-normal">{item.label}</span>
        <ChevronRight
          aria-hidden="true"
          className="ml-3 size-3.5 shrink-0 text-text-tertiary redesign:hidden"
        />
        <Icon
          icon={PhCaretRight}
          kind="symbol"
          size="sm"
          className="ml-3 hidden text-text-tertiary redesign:block"
        />
      </ContextMenuPrimitive.SubTrigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.SubContent
          sideOffset={4}
          alignOffset={-4}
          collisionPadding={COLLISION_PADDING}
          data-context-submenu={item.id}
          className={cn(
            MENU_SURFACE,
            "z-[100] min-w-[11.5rem] max-h-[var(--radix-context-menu-content-available-height)]",
          )}
        >
          <MenuItemRows items={rows} Item={RadixItem} Separator={RadixSeparator} />
        </ContextMenuPrimitive.SubContent>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Sub>
  );
}
