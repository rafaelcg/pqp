import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CALL_SPLIT_DEFAULT,
  CALL_SPLIT_DIVIDER_PX,
  MIN_CHAT_HEIGHT_PX,
  MIN_STAGE_HEIGHT_PX,
  MIN_WATCH_CHAT_WIDTH_PX,
  type CallSplitPreference,
  type CallStageShape,
} from "@/lib/call-split";
import { CallSplit, type CallSplitPhoneRoom } from "./call-split";
import { AppColumnContext } from "@/components/apps/app-column";
import { appColumnStageTarget } from "@/lib/call-split";

/**
 * THE INVARIANT THIS FILE EXISTS FOR.
 *
 * `lib/remote-video-delivery.ts` pauses an SFU publication a second after the
 * last `<video>` bound to it goes away. A layout that unmounted the stage —
 * to move it into a different branch for the side-by-side arrangement, say —
 * would therefore not merely re-render: the server would stop sending that
 * camera and the viewer would be looking at black a moment later, in a layout
 * that otherwise looks correct. So the tests below check where the stage IS in
 * the tree, not only that it rendered.
 *
 * A Node test cannot observe React reconciling, but it can observe the thing
 * reconciliation depends on: with the same element types in the same child
 * slots, React keeps the DOM node and the `<video>` with it. The structural
 * comparison here is that check, and it fails the moment a layout branches.
 */

/** Element openings and their markers, with class/style noise dropped. */
function shape(html: string): string[] {
  const tags = html.match(/<[a-z]+[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const name = /^<([a-z]+)/.exec(tag)?.[1] ?? "?";
    const markers = (tag.match(/data-[a-z-]+(="[^"]*")?/g) ?? [])
      // The root's own label names the arrangement, so of course it differs.
      // Everything else about the tree must not.
      .filter((marker) => !marker.startsWith('data-call-split="'))
      .sort();
    const role = /role="[a-z]+"/.exec(tag)?.[0] ?? "";
    return [name, role, ...markers].join(" ").trim();
  });
}

/**
 * The pane's own classes. `data-call-split` says "off" for every un-split
 * shape, so it cannot tell a stacked empty stage from a side-by-side one:
 * the flex direction on the root is the only thing that can, and it is the
 * thing the empty-column bug got wrong.
 */
function rootClass(html: string): string {
  return /^<div[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
}

function render(node: React.ReactElement) {
  return renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
}

const TALL = { width: 1400, height: 900 };

/** Somebody has dragged. Until they have, the stage still sizes itself. */
const DRAGGED: CallSplitPreference = {
  ...CALL_SPLIT_DEFAULT,
  stacked: 0.68,
};

function split({
  shape: stageShape = "expanded" as CallStageShape,
  preference = DRAGGED as CallSplitPreference,
  paneSize = TALL,
  kind,
}: {
  shape?: CallStageShape;
  preference?: CallSplitPreference;
  paneSize?: { width: number; height: number };
  kind?: "call" | "watch" | "watch-audience";
} = {}) {
  return render(
    <CallSplit
      shape={stageShape}
      kind={kind}
      preference={preference}
      onPreferenceChange={() => {}}
      paneSize={paneSize}
      chatHeader={{ title: "Chat", meta: "3 watching" }}
      stage={
        <div data-testid="stage">
          <video data-testid="stage-video" />
        </div>
      }
    >
      <div data-testid="chat" />
    </CallSplit>,
  );
}

describe("CallSplit keeps the stage mounted", () => {
  it("puts the same stage in the same slot in both orientations", () => {
    const stacked = split();
    const side = split({
      preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
    });

    // Both really are the layout they claim to be, or the comparison below
    // would be comparing one layout with itself.
    expect(stacked).toContain('data-call-split="stacked"');
    expect(side).toContain('data-call-split="side-by-side"');

    // Same elements, same order, same markers. Only classes differ, which is
    // what React reconciles in place rather than remounting.
    expect(shape(side)).toEqual(shape(stacked));
  });

  it("mounts a video on the stage in every layout it can draw", () => {
    for (const html of [
      split(),
      split({
        preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
      }),
      split({ shape: "compact" }),
      split({ shape: "fullscreen" }),
      // Too short to split: the un-split fallback, which is a phone sideways.
      split({ paneSize: { width: 780, height: 300 } }),
    ]) {
      expect(html).toContain('data-testid="stage-video"');
      expect(html).toContain('data-testid="chat"');
    }
  });

  /**
   * The last publisher leaving now changes the arrangement (an empty stage is
   * never a column), and that is a layout change like any other: it must move
   * classes, not elements. If it moved the `<video>` the SFU would stop
   * sending that camera a second later, which is the failure this whole file
   * is here to prevent.
   */
  it("keeps the stage as the pane's first child through every shape", () => {
    for (const stageShape of [
      "expanded",
      "compact",
      "fullscreen",
      "none",
    ] as const) {
      const tags = shape(
        split({
          shape: stageShape,
          preference: { ...DRAGGED, orientation: "side-by-side" },
          paneSize: { width: 1800, height: 900 },
        }),
      );
      expect(tags[1]).toContain("data-call-split-stage");
      expect(tags[2]).toContain('data-testid="stage"');
      expect(tags[3]).toContain('data-testid="stage-video"');
    }
  });

  it("keeps the stage ahead of the transcript in the DOM, both ways round", () => {
    for (const html of [
      split(),
      split({
        preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
      }),
    ]) {
      expect(html.indexOf("data-call-split-stage")).toBeLessThan(
        html.indexOf('data-testid="call-split-divider"'),
      );
      expect(html.indexOf('data-testid="call-split-divider"')).toBeLessThan(
        html.indexOf('data-testid="chat"'),
      );
    }
  });
});

describe("CallSplit divider hairline under the new look", () => {
  /** The divider's own class list, whatever order the attributes come in. */
  function dividerClass(html: string): string {
    const tag = /<div[^>]*data-testid="call-split-divider"[^>]*>/.exec(html)?.[0];
    return /class="([^"]*)"/.exec(tag ?? "")?.[1] ?? "";
  }

  it("pins the line to the stage's edge, not the middle of the hit area", () => {
    // The hit area is transparent, so a centred line leaves 10px of the
    // conversation pane's colour between the stage and the line.
    const side = dividerClass(
      split({ preference: { ...DRAGGED, orientation: "side-by-side" } }),
    );
    expect(side).toContain("redesign:after:left-0");
    expect(side).not.toContain("redesign:after:left-1/2");
    expect(side).not.toContain("redesign:after:-translate-x-1/2");

    const stacked = dividerClass(split());
    expect(stacked).toContain("redesign:after:-top-px");
    expect(stacked).not.toContain("redesign:after:top-1/2");
  });
});

describe("CallSplit draws a divider only where one can move", () => {
  it("offers it on an expanded stage", () => {
    expect(split()).toContain('data-testid="call-split-divider"');
  });

  it("offers none on a slim bar, a fullscreen stage, or no call at all", () => {
    for (const stageShape of ["compact", "fullscreen", "none"] as const) {
      expect(split({ shape: stageShape })).not.toContain(
        'data-testid="call-split-divider"',
      );
    }
  });

  it("offers none where the pane cannot hold both minimums", () => {
    const short = split({ paneSize: { width: 900, height: 300 } });
    expect(short).not.toContain('data-testid="call-split-divider"');
    // And the stage is left to size itself, as it did before any of this.
    expect(short).not.toMatch(/data-call-split-stage[^>]*style/);
  });

  it("leaves the stage sizing itself until somebody moves the divider", () => {
    // The whole point of the null: shipping this must not move anybody's
    // first render. The handle is there to be grabbed, and nothing else has
    // changed about the layout until it is.
    const untouched = split({ preference: CALL_SPLIT_DEFAULT });
    expect(untouched).toContain('data-testid="call-split-divider"');
    expect(untouched).not.toMatch(/data-call-split-stage[^>]*style=/);
    expect(untouched).not.toContain("data-call-split-sized");
  });

  it("takes the size over as soon as there is a stored fraction", () => {
    expect(split()).toContain("data-call-split-sized");
  });

  it("sizes side by side straight away, having no older layout to keep", () => {
    const side = split({
      preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
    });
    expect(side).toContain('data-call-split="side-by-side"');
    expect(side).toMatch(/data-call-split-stage[^>]*style="width:\s*\d+px/);
  });

  it("sizes the stage in the axis it is being split on", () => {
    expect(split()).toMatch(/data-call-split-stage[^>]*style="height:\s*\d+px/);
    expect(
      split({
        preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
      }),
    ).toMatch(/data-call-split-stage[^>]*style="width:\s*\d+px/);
  });

  /**
   * THE EMPTY COLUMN. Reported from live use on 7 Sep 2026: side by side was
   * chosen during a share, the share ended, and the stage pane stayed a
   * column: a quarter of a wide window holding the slim call bar and nothing
   * else, with the transcript wedged into what was left. A column for a
   * picture only makes sense while there is a picture.
   */
  it("never draws a column for a stage with nothing on it", () => {
    for (const stageShape of ["none", "compact", "fullscreen"] as const) {
      const html = split({
        shape: stageShape,
        preference: { ...DRAGGED, orientation: "side-by-side" },
        paneSize: { width: 1800, height: 900 },
      });
      // The pane is a column of rows, not two columns: the stage sits above
      // the transcript and takes only the height the slim bar needs.
      expect(rootClass(html)).toContain("flex-col");
      expect(rootClass(html)).not.toContain("flex-row");
      expect(html).not.toContain('data-call-split="side-by-side"');
      // And nothing writes a width on the stage pane, which is what made the
      // empty column a fixed quarter of the window.
      expect(html).not.toMatch(/data-call-split-stage[^>]*style=/);
    }
  });

  it("gives the column back the moment somebody publishes, unprompted", () => {
    const preference = { ...DRAGGED, orientation: "side-by-side" as const };
    const size = { width: 1800, height: 900 };
    expect(
      rootClass(split({ shape: "compact", preference, paneSize: size })),
    ).toContain("flex-col");
    // Same stored preference, nothing rewritten, a camera now on.
    const back = split({ shape: "expanded", preference, paneSize: size });
    expect(back).toContain('data-call-split="side-by-side"');
    expect(rootClass(back)).toContain("flex-row");
  });

  it("falls back to stacked when the pane is too narrow for two columns", () => {
    const narrow = split({
      preference: { ...DRAGGED, orientation: "side-by-side" },
      paneSize: { width: 560, height: 900 },
    });
    expect(narrow).toContain('data-call-split="stacked"');
    // And on the stacked fraction, not the side-by-side one: the pane is a
    // column now, so the column's number is the one that applies.
    expect(narrow).toMatch(/data-call-split-stage[^>]*style="height:/);
  });
});

describe("CallSplit's divider", () => {
  it("is a focusable separator that says where it is", () => {
    const html = split();
    expect(html).toContain('role="separator"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-orientation="horizontal"');
    expect(html).toContain('aria-valuenow="68"');
  });

  it("turns with the layout, so the arrow keys point the right way", () => {
    expect(
      split({
        preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
      }),
    ).toContain('aria-orientation="vertical"');
  });

  it("reports the ends it will actually stop at", () => {
    const html = split({ paneSize: { width: 1400, height: 900 + CALL_SPLIT_DIVIDER_PX } });
    const min = Math.round((MIN_STAGE_HEIGHT_PX / 900) * 100);
    const max = Math.round(((900 - MIN_CHAT_HEIGHT_PX) / 900) * 100);
    expect(html).toContain(`aria-valuemin="${min}"`);
    expect(html).toContain(`aria-valuemax="${max}"`);
  });

  it("clamps a stored fraction that would starve the transcript", () => {
    const html = split({
      preference: { ...CALL_SPLIT_DEFAULT, stacked: 1 },
      paneSize: { width: 1400, height: 900 + CALL_SPLIT_DIVIDER_PX },
    });
    expect(html).toMatch(
      new RegExp(`style="height:\\s*${900 - MIN_CHAT_HEIGHT_PX}px`),
    );
  });
});

describe("CallSplit puts a pane away without unmounting it", () => {
  const COLLAPSED_CHAT: CallSplitPreference = { ...DRAGGED, collapsed: "chat" };
  const COLLAPSED_STAGE: CallSplitPreference = {
    ...DRAGGED,
    collapsed: "stage",
  };

  /**
   * THE BUG THIS PINS, and it is the whole reason the collapse is a `hidden`
   * attribute rather than a conditional render. Unmounting the collapsed pane
   * takes the stage's `onShapeChange` reporter with it, the pane's shape falls
   * to "none", `resolveCollapsed` stops honouring the collapse, and the stage
   * comes straight back: a click that undid itself. Unmounting the `<video>`
   * would also make `lib/remote-video-delivery.ts` tear the SFU subscription
   * down, so coming back would cost a renegotiation.
   */
  it("keeps the hidden stage, and its video, in the tree", () => {
    const html = split({ preference: COLLAPSED_STAGE });
    expect(html).toContain('data-testid="stage"');
    expect(html).toContain('data-testid="stage-video"');
    expect(html).toMatch(/data-call-split-stage[^>]*hidden=""/);
  });

  it("keeps the hidden transcript in the tree, so it does not lose its place", () => {
    const html = split({ preference: COLLAPSED_CHAT });
    expect(html).toContain('data-testid="chat"');
    // The transcript's own wrapper carries the attribute, not the stage's.
    expect(html).not.toMatch(/data-call-split-stage[^>]*hidden=""/);
    // The last element opened before the transcript is the one hidden.
    // The chat header (2026-09-13) comes first inside that wrapper.
    expect(html).toMatch(/hidden=""[^>]*>[\s\S]*?<div data-testid="chat"/);
  });

  it("hides exactly one pane, and neither by default", () => {
    const both = split();
    // `hidden=""`, the attribute. Not `overflow-hidden` or `aria-hidden`,
    // which the pane is full of.
    expect(both).not.toMatch(/\shidden=""/);
    expect(both).not.toContain("data-call-split-collapsed");
  });

  it("offers the way back where the eye is: a pill on the stage, a button in the chat header", () => {
    // Chat hidden: the pill sits on the stage's corner (YouTube's "Show
    // chat"). Video hidden: the chat header, which is still on screen,
    // offers "Show the video". No edge strip either way (2026-09-13).
    const chatAway = split({ preference: COLLAPSED_CHAT });
    expect(chatAway).toContain('data-call-split-restore="chat"');
    expect(chatAway).toContain('data-call-split-collapsed="chat"');
    const stageAway = split({ preference: COLLAPSED_STAGE });
    expect(stageAway).toContain('data-call-split-restore="stage"');
    expect(stageAway).toContain('data-call-split-collapsed="stage"');
    for (const html of [chatAway, stageAway]) {
      expect(html).not.toContain('data-testid="call-split-divider"');
    }
  });

  it("puts hide-video and hide-chat in the chat header, and leaves the divider to the drag", () => {
    const html = split();
    const header = html.slice(html.indexOf('data-testid="call-split-chat-header"'));
    expect(header).toContain("Chat");
    expect(header).toContain("3 watching");
    expect(header).toContain('data-testid="call-split-collapse-stage"');
    expect(header).toContain('data-testid="call-split-collapse-chat"');
    const boundary = html.slice(
      html.indexOf('data-call-split-boundary=""'),
      html.indexOf('data-call-split-chat=""'),
    );
    expect(boundary).not.toContain("call-split-collapse-");
  });

  /**
   * A collapse is a deliberate, named, reversible act; a drag is not. So the
   * minimums stop applying to the pane that is put away, and go on protecting
   * the one that is left: the visible pane simply takes the whole container,
   * which is by definition at least its own minimum.
   */
  it("stops writing a fixed size on a stage that owns the whole pane", () => {
    const html = split({ preference: COLLAPSED_CHAT });
    expect(html).not.toMatch(/data-call-split-stage[^>]*style=/);
    expect(html).toMatch(/data-call-split-stage[^>]*class="[^"]*flex-1/);
  });

  it("still clamps the visible pane the moment both are back", () => {
    // Same stored fraction that would starve the transcript, with the
    // collapse cleared: the minimum is enforced exactly as before.
    const html = split({
      preference: { ...CALL_SPLIT_DEFAULT, stacked: 1, collapsed: "none" },
      paneSize: { width: 1400, height: 900 + CALL_SPLIT_DIVIDER_PX },
    });
    expect(html).toMatch(
      new RegExp(`style="height:\\s*${900 - MIN_CHAT_HEIGHT_PX}px`),
    );
  });

  it("survives an orientation change, because the wish is about the panes", () => {
    // Rotating the layout must not read as the app forgetting. Both
    // arrangements honour the same stored collapse.
    for (const orientation of ["stacked", "side-by-side"] as const) {
      const html = split({
        preference: { ...COLLAPSED_CHAT, orientation },
        paneSize: { width: 1800, height: 900 },
      });
      expect(html).toContain('data-call-split-collapsed="chat"');
      expect(html).toContain('data-call-split-restore="chat"');
    }
  });

  it("ignores a collapse where there are not two panes to arrange", () => {
    // Putting the chat away to make room for a slim call bar is not a thing
    // anybody means, and the stored wish is left alone so it comes back with
    // the picture.
    for (const stageShape of ["none", "compact", "fullscreen"] as const) {
      const html = split({ shape: stageShape, preference: COLLAPSED_CHAT });
      expect(html).not.toContain("data-call-split-collapsed");
      expect(html).not.toContain('data-testid="call-split-restore"');
    }
  });
});

describe("the pane holds the line when it owns the stage's size", () => {
  /** The stage pane's own class list. */
  function stagePaneClass(html: string): string {
    const tag = /<div[^>]*data-call-split-stage[^>]*>/.exec(html)?.[0] ?? "";
    return /class="([^"]*)"/.exec(tag)?.[1] ?? "";
  }

  it("clips the stage pane once the chat is put away", () => {
    /**
     * WHAT THIS PINS. The clip used to be `sized && "overflow-hidden"`, and
     * `sized` requires `collapsed === "none"` (through `resizable`). So the
     * one state in which the stage is handed the WHOLE pane was also the one
     * state with no guard on it, and a stage that got its own height wrong
     * ran out of the bottom of the pane, painted over the restore strip and
     * over whatever the app draws below it. That is what a host saw on
     * production after hiding the chat in a watch party: the surface
     * continuing past the pane with the bar overlapping it.
     */
    const collapsed = split({
      preference: { ...CALL_SPLIT_DEFAULT, collapsed: "chat" },
    });
    expect(stagePaneClass(collapsed)).toContain("overflow-hidden");
    expect(stagePaneClass(collapsed)).toContain("flex-1");
  });

  it("still clips it once somebody has dragged the divider", () => {
    // The case that always worked, kept so the widening cannot lose it.
    expect(stagePaneClass(split())).toContain("overflow-hidden");
  });

  it("leaves a stage that sizes itself alone", () => {
    // Nobody has dragged and nothing is collapsed: the stage keeps its own
    // height rule and the transcript keeps the rest, exactly as before. A
    // clip here would crop a stage the pane never sized.
    const untouched = split({ preference: CALL_SPLIT_DEFAULT });
    expect(stagePaneClass(untouched)).not.toContain("overflow-hidden");
  });
});

describe("the collapse controls are findable without hovering", () => {
  /**
   * Reported from production while hosting: "btw the hide chat button is so
   * small". It was `opacity-0` until the pointer reached the boundary and
   * 32x8 CSS pixels once it got there, so it had to be known about to be
   * found, and on a touch screen there is no hover at all.
   */
  function collapseTag(html: string, toward: "stage" | "chat"): string {
    return (
      new RegExp(`<button[^>]*call-split-collapse-${toward}[^>]*>`).exec(
        html,
      )?.[0] ?? ""
    );
  }

  for (const toward of ["stage", "chat"] as const) {
    it(`paints the ${toward} control before anybody hovers anything`, () => {
      const tag = collapseTag(split(), toward);
      expect(tag).not.toBe("");
      // `opacity-0` plus a `group-hover` reveal is what made it invisible.
      expect(tag).not.toContain("opacity-0");
      expect(tag).not.toContain("group-hover");
    });

    it(`gives the ${toward} control a target and a name, not a sliver`, () => {
      const tag = collapseTag(split(), toward);
      // A 28px button in the chat header (2026-09-13), with the action in
      // its accessible name, rather than a chevron on the divider.
      expect(tag).toMatch(/h-7 w-7/);
      expect(tag).toContain("aria-label=");
    });
  }
});

/**
 * THE AUDIENCE'S OWN COLUMN. A seatless viewer watching a watch party's HLS
 * picture (`kind="watch-audience"`) gets a chat about 340px wide from the
 * very first render — before anybody has dragged anything — rather than the
 * shared `side` proportion a call and the in-call watch surface use.
 */
describe("CallSplit sizes the audience's chat as a column, not a proportion", () => {
  it("gives the chat ~340px on a wide pane, straight away, unsized", () => {
    const html = split({
      kind: "watch-audience",
      preference: CALL_SPLIT_DEFAULT,
      paneSize: { width: 1800, height: 900 },
    });
    expect(html).toContain('data-call-split="side-by-side"');
    expect(html).toContain("data-call-split-sized");
    const match = /data-call-split-stage[^>]*style="width:\s*(\d+)px/.exec(
      html,
    );
    expect(match).not.toBeNull();
    const stagePx = Number(match![1]);
    const usable = 1800 - CALL_SPLIT_DIVIDER_PX;
    expect(usable - stagePx).toBe(MIN_WATCH_CHAT_WIDTH_PX);
  });

  it("grows the film, not the chat, on a wider pane", () => {
    const narrow = split({
      kind: "watch-audience",
      preference: CALL_SPLIT_DEFAULT,
      paneSize: { width: 1200, height: 900 },
    });
    const wide = split({
      kind: "watch-audience",
      preference: CALL_SPLIT_DEFAULT,
      paneSize: { width: 2400, height: 900 },
    });
    const stagePx = (html: string) =>
      Number(
        /data-call-split-stage[^>]*style="width:\s*(\d+)px/.exec(html)![1],
      );
    // A call's shared 0.62 default would have made both the stage AND the
    // chat grow with the window. Here only the stage does.
    expect(stagePx(wide) - stagePx(narrow)).toBe(2400 - 1200);
  });

  it("leaves an ordinary call's shared column alone", () => {
    const html = split({
      kind: "call",
      preference: { ...CALL_SPLIT_DEFAULT, orientation: "side-by-side" },
      paneSize: { width: 1800, height: 900 },
    });
    const stagePx = Number(
      /data-call-split-stage[^>]*style="width:\s*(\d+)px/.exec(html)![1],
    );
    const usable = 1800 - CALL_SPLIT_DIVIDER_PX;
    // The shared `side` fraction (0.62), not the audience's fixed column.
    expect(usable - stagePx).not.toBe(MIN_WATCH_CHAT_WIDTH_PX);
    expect(stagePx).toBe(Math.round(usable * 0.62));
  });

  it("stacks on a phone-width pane instead of shrinking the chat below its floor", () => {
    const html = split({
      kind: "watch-audience",
      preference: CALL_SPLIT_DEFAULT,
      paneSize: { width: 480, height: 900 },
    });
    expect(html).toContain('data-call-split="stacked"');
  });

  it("honours a drag: once stored, the column is an ordinary fraction again", () => {
    const html = split({
      kind: "watch-audience",
      preference: { ...CALL_SPLIT_DEFAULT, watchAudienceSide: 0.5 },
      paneSize: { width: 2000, height: 900 },
    });
    const stagePx = Number(
      /data-call-split-stage[^>]*style="width:\s*(\d+)px/.exec(html)![1],
    );
    const usable = 2000 - CALL_SPLIT_DIVIDER_PX;
    expect(stagePx).toBe(Math.round(usable * 0.5));
  });
});

describe("the phone chat floor (party_newcomer_experience)", () => {
  const PHONE = { width: 390, height: 600 };
  const UNMOVED: CallSplitPreference = { ...CALL_SPLIT_DEFAULT };

  function floorSplit(
    props: {
      phoneChatFloor?: boolean;
      preference?: CallSplitPreference;
      paneSize?: { width: number; height: number };
      kind?: "call" | "watch" | "watch-audience";
    } = {},
  ) {
    return render(
      <CallSplit
        shape="expanded"
        kind={props.kind ?? "watch-audience"}
        preference={props.preference ?? UNMOVED}
        onPreferenceChange={() => {}}
        paneSize={props.paneSize ?? PHONE}
        phoneChatFloor={props.phoneChatFloor}
        stage={<div data-testid="stage" />}
      >
        <div data-testid="chat" />
      </CallSplit>,
    );
  }

  const stageHeight = (html: string) =>
    Number(/data-call-split-stage=""[^>]*style="height:(\d+)px"/.exec(html)?.[1]);

  it("does nothing with the flag off: the stage keeps its own rule", () => {
    const html = floorSplit({ phoneChatFloor: false });
    expect(html).not.toContain("data-call-split-phone-floor");
    expect(html).not.toContain("data-call-split-sized");
    expect(Number.isNaN(stageHeight(html))).toBe(true);
  });

  it("sizes the stage to the picture and leaves the chat its floor", () => {
    const html = floorSplit({ phoneChatFloor: true });
    expect(html).toContain("data-call-split-phone-floor");
    const stage = stageHeight(html);
    expect(stage).toBeGreaterThanOrEqual(MIN_STAGE_HEIGHT_PX);
    expect(PHONE.height - CALL_SPLIT_DIVIDER_PX - stage).toBeGreaterThanOrEqual(
      MIN_CHAT_HEIGHT_PX,
    );
  });

  it("yields to a divider the person has moved", () => {
    const html = floorSplit({ phoneChatFloor: true, preference: DRAGGED });
    expect(html).not.toContain("data-call-split-phone-floor");
    expect(html).toContain("data-call-split-sized");
  });

  it("leaves a wide window and a seated call alone", () => {
    expect(
      floorSplit({
        phoneChatFloor: true,
        paneSize: { width: 1000, height: 700 },
      }),
    ).not.toContain("data-call-split-phone-floor");
    expect(floorSplit({ phoneChatFloor: true, kind: "watch" })).not.toContain(
      "data-call-split-phone-floor",
    );
  });

  it("gives a pane too short for a divider a stage that leaves the chat room", () => {
    const html = floorSplit({
      phoneChatFloor: true,
      paneSize: { width: 360, height: 360 },
    });
    expect(html).toContain("data-call-split-phone-floor");
    expect(html).toContain('data-call-split="off"');
    expect(stageHeight(html)).toBeLessThan(360 / 2);
  });
});

describe("CallSplit beside an app (app_pane_layout_v2)", () => {
  const COLUMN = { width: 320, height: 760 };
  const stageHeight = (html: string) =>
    Number(/data-call-split-stage=""[^>]*style="height:(\d+)px"/.exec(html)?.[1]);

  function inColumn(
    chatAway: boolean,
    preference: CallSplitPreference = CALL_SPLIT_DEFAULT,
    column: "side" | "stage" | "below" = chatAway ? "stage" : "side",
  ) {
    return render(
      <AppColumnContext.Provider
        value={{ active: true, chatAway, column, hideChat: () => {}, showChat: () => {} }}
      >
        <CallSplit
          shape="expanded"
          preference={preference}
          onPreferenceChange={() => {}}
          paneSize={COLUMN}
          chatHeader={{ title: "Chat" }}
          stage={
            <div data-testid="stage">
              <video data-testid="stage-video" />
            </div>
          }
        >
          <div data-testid="chat" />
        </CallSplit>
      </AppColumnContext.Provider>,
    );
  }

  it("sizes a picture as a 16:9 tile plus its bar before anybody drags", () => {
    const html = inColumn(false);
    expect(html).toContain("data-call-split-sized");
    expect(stageHeight(html)).toBe(appColumnStageTarget(COLUMN.width, COLUMN.height));
    expect(stageHeight(html)).toBeLessThanOrEqual(COLUMN.height / 2);
    // The transcript keeps the rest, and the divider is still there to drag.
    expect(html).toContain('data-testid="call-split-divider"');
  });

  it("a person's drag still wins over the tile", () => {
    const html = inColumn(false, { ...CALL_SPLIT_DEFAULT, stacked: 0.7 });
    expect(stageHeight(html)).toBeGreaterThan(appColumnStageTarget(COLUMN.width, COLUMN.height));
  });

  it("offers neither hide button in the chat header: the strip's toggle is the one", () => {
    const html = inColumn(false);
    expect(html).not.toContain("call-split-collapse-chat");
    expect(html).not.toContain("call-split-collapse-stage");
  });

  it("with the chat away the pictures stay a tile, the chat is hidden (not unmounted), and the rest says how to get it back", () => {
    const html = inColumn(true);
    expect(html).not.toContain('data-testid="call-split-divider"');
    expect(html).toMatch(/data-call-split-chat=""[^>]*hidden/);
    expect(html).toContain('data-testid="chat"');
    expect(html).toContain('data-testid="stage-video"');
    expect(stageHeight(html)).toBe(appColumnStageTarget(COLUMN.width, COLUMN.height, 1));
    expect(html).toContain("data-app-chat-away");
  });

  it("under the app (a phone) the away tile has no placeholder: the column is only the tile", () => {
    const html = inColumn(true, CALL_SPLIT_DEFAULT, "below");
    expect(html).not.toContain("data-app-chat-away");
    expect(stageHeight(html)).toBe(appColumnStageTarget(COLUMN.width, Number.MAX_SAFE_INTEGER, 1));
  });

  it("caps the tile at half the column, and a little less in a short one", () => {
    // 320 wide: a 180 px picture plus the 88 px band.
    expect(appColumnStageTarget(320, 900)).toBe(268);
    expect(appColumnStageTarget(320, 500)).toBe(250 - 40);
    expect(appColumnStageTarget(320, 0)).toBe(0);
  });
});

describe("a voice room on a phone", () => {
  const PHONE = { width: 390, height: 700 };
  const room: CallSplitPhoneRoom = {
    chatOpen: false,
    sideways: false,
    unseen: 0,
    preview: null,
    onOpenChat: () => {},
    onCloseChat: () => {},
  };
  const phone = (
    over: Partial<CallSplitPhoneRoom>,
    preference = CALL_SPLIT_DEFAULT,
    stageShape: CallStageShape = "expanded",
  ) =>
    render(
      <CallSplit
        shape={stageShape}
        preference={preference}
        onPreferenceChange={() => {}}
        paneSize={PHONE}
        chatHeader={{ title: "Chat" }}
        phoneRoom={{ ...room, ...over }}
        stage={<div data-testid="stage" />}
      >
        <div data-testid="chat" />
      </CallSplit>,
    );

  it("gives the people the page, with the chat one tap away and its count", () => {
    const html = phone({ unseen: 3, preview: "Bia: oi" });
    expect(html).toContain('data-call-split-collapsed="chat"');
    expect(html).toContain('data-testid="phone-chat-door"');
    expect(html).toContain("Bia: oi");
    expect(html).toContain("3 new messages");
    // Both stay mounted: the pictures keep arriving, the draft keeps waiting.
    expect(html).toContain('data-testid="stage"');
    expect(html).toContain('data-testid="chat"');
  });

  it("gives the chat the page once opened, with a way back", () => {
    const html = phone({ chatOpen: true });
    expect(html).toContain('data-call-split-collapsed="stage"');
    expect(html).toContain('data-testid="phone-chat-back"');
    expect(html).not.toContain('data-testid="phone-chat-door"');
  });

  it("puts mute and leave beside the way back while in the call", () => {
    const html = phone({ chatOpen: true, controls: <i data-testid="talk" /> });
    const header = html.slice(html.indexOf("call-split-chat-header"));
    expect(header.indexOf("phone-chat-back")).toBeLessThan(header.indexOf("talk"));
    expect(phone({ controls: <i data-testid="talk" /> })).toContain("phone-chat-door");
  });

  it("has the same way back before joining, where there is no stage", () => {
    expect(phone({ chatOpen: true }, CALL_SPLIT_DEFAULT, "none")).toContain(
      'data-testid="phone-chat-back"',
    );
  });

  it("does not read a collapse chosen on a wider window", () => {
    const html = phone({}, { ...CALL_SPLIT_DEFAULT, collapsed: "stage" });
    expect(html).toContain('data-call-split-collapsed="chat"');
  });
});
