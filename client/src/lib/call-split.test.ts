import { afterEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.stubGlobal("localStorage", {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    store.set(key, value);
  },
  removeItem: (key: string) => {
    store.delete(key);
  },
  clear: () => {
    store.clear();
  },
});

const {
  phoneCallStageTarget,
  phoneShareNeed,
  PHONE_CALL_CHAT_LINES_PX,
  PHONE_SHARE_CHAT_LINE_PX,
  fitToPictureDelta,
  CALL_SPLIT_DEFAULT,
  CALL_SPLIT_DIVIDER_PX,
  MIN_CHAT_HEIGHT_PX,
  MIN_CHAT_WIDTH_PX,
  MIN_DM_CHAT_WIDTH_PX,
  MIN_ROOM_CHAT_WIDTH_PX,
  redesignCallSide,
  MIN_STAGE_HEIGHT_PX,
  MIN_STAGE_WIDTH_PX,
  clampSplit,
  effectiveOrientation,
  loadCallSplit,
  MIN_WATCH_CHAT_WIDTH_PX,
  nudgeSplit,
  CALL_SPLIT_STEP_PX,
  CALL_SPLIT_STEP_COARSE_PX,
  resolveCollapsed,
  resolveOrientation,
  saveCallSplit,
  splitAvailable,
  splitBounds,
  splitFraction,
  strongestStageShape,
  watchAudienceDefaultSide,
} = await import("./call-split");

const STACKED = splitBounds("stacked");

describe("clampSplit", () => {
  it("gives the stage the stored fraction of the usable pane", () => {
    // 900 usable plus the divider: 60% of the usable to the stage.
    expect(clampSplit({ fraction: 0.6, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED })).toBe(540);
  });

  it("refuses to drag the stage below its minimum", () => {
    expect(clampSplit({ fraction: 0, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED })).toBe(
      MIN_STAGE_HEIGHT_PX,
    );
    expect(clampSplit({ fraction: 0.01, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED })).toBe(
      MIN_STAGE_HEIGHT_PX,
    );
  });

  it("refuses to drag the transcript below its minimum", () => {
    expect(clampSplit({ fraction: 1, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED })).toBe(
      900 - MIN_CHAT_HEIGHT_PX,
    );
    // And that really does leave the transcript its minimum, divider included.
    expect(900 + CALL_SPLIT_DIVIDER_PX - (900 - MIN_CHAT_HEIGHT_PX) - CALL_SPLIT_DIVIDER_PX).toBe(
      MIN_CHAT_HEIGHT_PX,
    );
  });

  it("shares a pane too short for both minimums instead of starving one", () => {
    // A phone in landscape: 284px of pane, 380 asked for. Neither pane
    // vanishes, and neither gets its full minimum.
    const stage = clampSplit({ fraction: 0.9, container: 284, ...STACKED });
    expect(stage).toBeGreaterThan(0);
    expect(stage).toBeLessThan(MIN_STAGE_HEIGHT_PX);
    expect(284 - stage).toBeGreaterThan(0);
  });

  it("survives a container of zero, which is what an unmeasured pane reports", () => {
    expect(clampSplit({ fraction: 0.6, container: 0, ...STACKED })).toBe(0);
    expect(
      clampSplit({ fraction: 0.6, container: Number.NaN, ...STACKED }),
    ).toBe(0);
  });

  it("treats a corrupt fraction as the middle rather than throwing", () => {
    expect(
      clampSplit({ fraction: Number.NaN, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED }),
    ).toBe(450);
  });

  it("uses the width minimums when the panes sit side by side", () => {
    const side = splitBounds("side-by-side");
    expect(side).toEqual({
      minStage: MIN_STAGE_WIDTH_PX,
      minChat: MIN_CHAT_WIDTH_PX,
    });
    expect(clampSplit({ fraction: 1, container: 1000 + CALL_SPLIT_DIVIDER_PX, ...side })).toBe(
      1000 - MIN_CHAT_WIDTH_PX,
    );
  });
});

describe("splitAvailable", () => {
  it("is false where the pane cannot hold both minimums plus the divider", () => {
    const floor =
      MIN_STAGE_HEIGHT_PX + MIN_CHAT_HEIGHT_PX + CALL_SPLIT_DIVIDER_PX;
    expect(splitAvailable(floor - 1, "stacked")).toBe(false);
    expect(splitAvailable(floor, "stacked")).toBe(true);
    // A landscape phone, which is the case that must keep today's layout.
    expect(splitAvailable(284, "stacked")).toBe(false);
  });

  it("asks for more width than height, because two columns are the wider ask", () => {
    expect(splitAvailable(700, "stacked")).toBe(true);
    expect(splitAvailable(700, "side-by-side")).toBe(false);
    expect(
      splitAvailable(
        MIN_STAGE_WIDTH_PX + MIN_CHAT_WIDTH_PX + CALL_SPLIT_DIVIDER_PX,
        "side-by-side",
      ),
    ).toBe(true);
  });
});

describe("splitFraction", () => {
  it("round-trips a clamped pixel size", () => {
    const px = clampSplit({ fraction: 0.42, container: 900 + CALL_SPLIT_DIVIDER_PX, ...STACKED });
    expect(splitFraction(px, 900 + CALL_SPLIT_DIVIDER_PX)).toBeCloseTo(0.42, 2);
  });

  it("never leaves 0..1, whatever it is handed", () => {
    expect(splitFraction(5000, 900 + CALL_SPLIT_DIVIDER_PX)).toBe(1);
    expect(splitFraction(-40, 900 + CALL_SPLIT_DIVIDER_PX)).toBe(0);
    expect(splitFraction(100, 0)).toBe(0.5);
  });
});

describe("nudgeSplit", () => {
  it("moves by the pixels asked for", () => {
    const next = nudgeSplit({
      fraction: 0.5,
      container: 900 + CALL_SPLIT_DIVIDER_PX,
      orientation: "stacked",
      deltaPx: 16,
    });
    expect(Math.round(next * 900)).toBe(466);
  });

  it("stops at the same ends the pointer stops at", () => {
    const top = nudgeSplit({
      fraction: 1,
      container: 900 + CALL_SPLIT_DIVIDER_PX,
      orientation: "stacked",
      deltaPx: 400,
    });
    expect(Math.round(top * 900)).toBe(900 - MIN_CHAT_HEIGHT_PX);

    const bottom = nudgeSplit({
      fraction: 0,
      container: 900 + CALL_SPLIT_DIVIDER_PX,
      orientation: "stacked",
      deltaPx: -400,
    });
    expect(Math.round(bottom * 900)).toBe(MIN_STAGE_HEIGHT_PX);
  });
});

describe("nudgeSplit with the live bounds", () => {
  // QA-015: a room's pane is too narrow for the call's 560px chat floor, so a
  // nudge clamped against the call bounds threw the divider to the minimum.
  const ROOM = splitBounds("side-by-side", "room");
  const container = 820 + CALL_SPLIT_DIVIDER_PX;
  const px = (fraction: number) => Math.round(fraction * 820);

  it("steps from a mid value in both directions", () => {
    const start = 0.45;
    const grown = nudgeSplit({
      fraction: start,
      container,
      orientation: "side-by-side",
      deltaPx: CALL_SPLIT_STEP_PX,
      bounds: ROOM,
    });
    expect(px(grown) - px(start)).toBe(CALL_SPLIT_STEP_PX);
    const shrunk = nudgeSplit({
      fraction: grown,
      container,
      orientation: "side-by-side",
      deltaPx: -CALL_SPLIT_STEP_PX,
      bounds: ROOM,
    });
    expect(px(shrunk)).toBe(px(start));
  });

  it("keeps moving on repeated presses and takes the coarse step", () => {
    let fraction = 0.4;
    const seen: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      fraction = nudgeSplit({
        fraction,
        container,
        orientation: "side-by-side",
        deltaPx: CALL_SPLIT_STEP_COARSE_PX,
        bounds: ROOM,
      });
      seen.push(px(fraction));
    }
    expect(seen[1]! - seen[0]!).toBe(CALL_SPLIT_STEP_COARSE_PX);
    // The third press runs into the maximum and stops there.
    expect(seen[2]).toBe(820 - ROOM.minChat);
  });

  it("sends Home and End to the live minimum and maximum", () => {
    const home = nudgeSplit({
      fraction: 0.5,
      container,
      orientation: "side-by-side",
      deltaPx: -container,
      bounds: ROOM,
    });
    const end = nudgeSplit({
      fraction: 0.5,
      container,
      orientation: "side-by-side",
      deltaPx: container,
      bounds: ROOM,
    });
    expect(px(home)).toBe(ROOM.minStage);
    expect(px(end)).toBe(820 - ROOM.minChat);
  });
});

describe("resolveOrientation", () => {
  it("keeps a stored side-by-side only while the pane is wide enough", () => {
    expect(resolveOrientation("side-by-side", 1200, "expanded")).toBe(
      "side-by-side",
    );
    expect(resolveOrientation("side-by-side", 500, "expanded")).toBe("stacked");
    expect(resolveOrientation("stacked", 1600, "expanded")).toBe("stacked");
  });

  /**
   * Reported from live use on 7 Sep 2026: side by side was chosen during a
   * share, the share ended, and the left column stayed: a quarter of the
   * window holding the call's control strip and nothing else, with the chat
   * squeezed into the rest. A column for a stage is only a column while there
   * is a stage.
   */
  it("refuses a column for a stage with nothing on it", () => {
    for (const shape of ["none", "compact", "fullscreen"] as const) {
      expect(resolveOrientation("side-by-side", 1600, shape)).toBe("stacked");
    }
  });

  /**
   * And the way back needs no click. Nothing here writes, so the stored
   * choice is untouched by the fallback and applies again the moment somebody
   * turns a camera on. Same treatment the narrow window already gets.
   */
  it("gives the column back as soon as somebody publishes again", () => {
    expect(resolveOrientation("side-by-side", 1600, "compact")).toBe("stacked");
    expect(resolveOrientation("side-by-side", 1600, "expanded")).toBe(
      "side-by-side",
    );
  });
});

describe("stored preference", () => {
  afterEach(() => store.clear());

  it("defaults to today's layout when nothing is stored", () => {
    expect(loadCallSplit()).toEqual(CALL_SPLIT_DEFAULT);
  });

  it("survives a reload", () => {
    saveCallSplit({
      orientation: "side-by-side",
      orientationChosen: true,
      watchOrientation: "stacked",
      roomOrientation: null,
      stacked: 0.4,
      side: 0.55,
      watchAudienceSide: 0.7,
      collapsed: "none",
    });
    expect(loadCallSplit()).toEqual({
      orientation: "side-by-side",
      orientationChosen: true,
      watchOrientation: "stacked",
      roomOrientation: null,
      stacked: 0.4,
      side: 0.55,
      watchAudienceSide: 0.7,
      collapsed: "none",
    });
  });

  it("keeps the two orientations' fractions apart", () => {
    saveCallSplit({
      orientation: "stacked",
      orientationChosen: true,
      watchOrientation: null,
      roomOrientation: null,
      stacked: 0.3,
      side: 0.8,
      watchAudienceSide: null,
      collapsed: "none",
    });
    const loaded = loadCallSplit();
    expect(loaded.stacked).toBe(0.3);
    expect(loaded.side).toBe(0.8);
  });

  it("keeps the audience's own column apart from both", () => {
    // A person who has dragged the audience chat, the call's side-by-side
    // AND the stacked divider all keep their own numbers: three questions,
    // three answers.
    saveCallSplit({
      orientation: "stacked",
      orientationChosen: true,
      watchOrientation: "side-by-side",
      roomOrientation: null,
      stacked: 0.3,
      side: 0.8,
      watchAudienceSide: 0.9,
      collapsed: "none",
    });
    const loaded = loadCallSplit();
    expect(loaded.stacked).toBe(0.3);
    expect(loaded.side).toBe(0.8);
    expect(loaded.watchAudienceSide).toBe(0.9);
  });

  it("ignores junk rather than rendering a broken split", () => {
    store.set("pqp:call-split", "not json");
    expect(loadCallSplit()).toEqual(CALL_SPLIT_DEFAULT);

    store.set(
      "pqp:call-split",
      JSON.stringify({ orientation: "diagonal", stacked: "big", side: 12 }),
    );
    expect(loadCallSplit()).toEqual({
      orientation: "stacked",
      orientationChosen: false,
      watchOrientation: null,
      roomOrientation: null,
      stacked: CALL_SPLIT_DEFAULT.stacked,
      side: 1,
      watchAudienceSide: null,
      collapsed: "none",
    });
  });
});

describe("collapsing a pane", () => {
  it("starts with neither pane put away", () => {
    expect(CALL_SPLIT_DEFAULT.collapsed).toBe("none");
  });

  it("survives a reload, and is shared by both orientations", () => {
    // "Put the chat away" is a wish about what somebody wants to look at, not
    // about whether the panes are stacked. Rotating the layout must not read
    // as the app forgetting.
    saveCallSplit({
      orientation: "stacked",
      orientationChosen: true,
      watchOrientation: null,
      roomOrientation: null,
      stacked: 0.5,
      side: 0.6,
      watchAudienceSide: null,
      collapsed: "chat",
    });
    const loaded = loadCallSplit();
    expect(loaded.collapsed).toBe("chat");
    // And the orientation the pane happens to draw does not change the answer.
    expect(resolveCollapsed(loaded.collapsed, "expanded")).toBe("chat");
  });

  it("reads a preference written before this existed as neither", () => {
    // The shape every account already has in localStorage today. Failing
    // towards "both panes visible" is the only safe direction: the opposite
    // is somebody staring at a layout with no way back that they never asked
    // for.
    store.set(
      "pqp:call-split",
      JSON.stringify({ orientation: "side-by-side", stacked: 0.4, side: 0.7 }),
    );
    const loaded = loadCallSplit();
    expect(loaded.collapsed).toBe("none");
    // The rest of the older preference is still honoured.
    expect(loaded.orientation).toBe("side-by-side");
    expect(loaded.side).toBe(0.7);
  });

  it("reads an unknown value as neither, rather than hiding a pane", () => {
    store.set(
      "pqp:call-split",
      JSON.stringify({ orientation: "stacked", collapsed: "everything" }),
    );
    expect(loadCallSplit().collapsed).toBe("none");
  });

  it("is only honoured where there are two panes to arrange", () => {
    // Same rule as the orientation: stored is what they asked for, this is
    // what the pane can honour now. Putting the chat away to make room for a
    // slim call bar is not a thing anybody means.
    expect(resolveCollapsed("chat", "expanded")).toBe("chat");
    expect(resolveCollapsed("stage", "expanded")).toBe("stage");
    for (const shape of ["none", "compact", "fullscreen"] as const) {
      expect([shape, resolveCollapsed("chat", shape)]).toEqual([shape, "none"]);
    }
  });

  it("does not write, so the collapse comes back when a picture does", () => {
    // `resolveCollapsed` is pure. The stored value is untouched by a stage
    // that happens to be empty right now.
    saveCallSplit({ ...CALL_SPLIT_DEFAULT, collapsed: "chat" });
    expect(resolveCollapsed("chat", "none")).toBe("none");
    expect(loadCallSplit().collapsed).toBe("chat");
  });

  it("keeps honouring a collapsed stage while the stage still reports itself", () => {
    // THE LOOP THIS PINS. Hiding the pane rather than unmounting it is what
    // keeps `shape` at "expanded" while the stage is put away. Unmount it and
    // the shape falls to "none", this returns "none", and the stage comes
    // straight back: a click that undoes itself. The component test asserts
    // the hiding; this asserts why it matters.
    expect(resolveCollapsed("stage", "expanded")).toBe("stage");
    expect(resolveCollapsed("stage", "none")).toBe("none");
  });
});

describe("strongestStageShape", () => {
  it("is none when nobody is claiming anything", () => {
    expect(strongestStageShape([])).toBe("none");
    expect(strongestStageShape([undefined, "none"])).toBe("none");
  });

  it("takes the strongest claim, not the latest", () => {
    // The bug: a watch party channel mounts the party panel, the watch stage
    // and the call stage together. The one that unmounts reports "none" about
    // ITSELF, and under last-write-wins that flattened the pane while another
    // was still showing a picture.
    expect(strongestStageShape(["expanded", "none"])).toBe("expanded");
    expect(strongestStageShape(["none", "expanded"])).toBe("expanded");
    expect(strongestStageShape(["none", "compact", "expanded"])).toBe(
      "expanded",
    );
  });

  it("lets fullscreen beat everything, because it has taken the window", () => {
    expect(strongestStageShape(["expanded", "fullscreen", "none"])).toBe(
      "fullscreen",
    );
  });

  it("keeps compact above none, so a slim bar still reports itself", () => {
    expect(strongestStageShape(["none", "compact"])).toBe("compact");
  });
});


describe("collapsing a pane", () => {
  it("starts with neither pane put away", () => {
    expect(CALL_SPLIT_DEFAULT.collapsed).toBe("none");
  });

  it("survives a reload, and is shared by both orientations", () => {
    // "Put the chat away" is a wish about what somebody wants to look at, not
    // about whether the panes are stacked. Rotating the layout must not read
    // as the app forgetting.
    saveCallSplit({
      orientation: "stacked",
      orientationChosen: true,
      watchOrientation: null,
      roomOrientation: null,
      stacked: 0.5,
      side: 0.6,
      watchAudienceSide: null,
      collapsed: "chat",
    });
    expect(loadCallSplit().collapsed).toBe("chat");
  });

  it("reads an unknown value as neither, rather than hiding a pane", () => {
    // Failing towards "both panes visible" is the only safe direction: the
    // opposite is a person staring at a layout with no way back that they
    // never asked for.
    store.set(
      "pqp:call-split",
      JSON.stringify({ orientation: "stacked", collapsed: "everything" }),
    );
    expect(loadCallSplit().collapsed).toBe("none");
  });

  it("is only honoured where there are two panes to arrange", () => {
    // Same rule as the orientation: stored is what they asked for, this is
    // what the pane can honour now. Putting the chat away to make room for a
    // slim call bar is not a thing anybody means.
    expect(resolveCollapsed("chat", "expanded")).toBe("chat");
    expect(resolveCollapsed("stage", "expanded")).toBe("stage");
    for (const shape of ["none", "compact", "fullscreen"] as const) {
      expect([shape, resolveCollapsed("chat", shape)]).toEqual([shape, "none"]);
    }
  });

  it("does not write, so the collapse comes back when a picture does", () => {
    // `resolveCollapsed` is pure. The stored value is untouched by a stage
    // that happens to be empty right now.
    saveCallSplit({ ...CALL_SPLIT_DEFAULT, collapsed: "chat" });
    expect(resolveCollapsed("chat", "none")).toBe("none");
    expect(loadCallSplit().collapsed).toBe("chat");
  });
});

describe("collapsing does not undo itself", () => {
  it("keeps honouring a collapsed stage while the stage still reports expanded", () => {
    // THE LOOP THIS PINS. The first cut UNMOUNTED the collapsed pane, which
    // took its `onShapeChange` reporter with it, so the pane's shape fell to
    // "none", `resolveCollapsed` stopped honouring the collapse, and the stage
    // came straight back: a click that undid itself. The component hides the
    // pane instead, so the shape stays `expanded` and this stays "stage".
    expect(resolveCollapsed("stage", "expanded")).toBe("stage");
    // And the failure mode, written down: if the shape ever did fall away,
    // the collapse is dropped rather than leaving somebody with two hidden
    // panes and no divider to restore from.
    expect(resolveCollapsed("stage", "none")).toBe("none");
  });
});

/**
 * A watch party is a film with a chat beside it. It starts side by side
 * unless the person chose otherwise, and its chat column may be narrower
 * than a call's transcript, which is what let side by side never appear on
 * a laptop with the roster open.
 */
describe("a watch party's own layout", () => {
  it("starts side by side, and follows its own choice, not the call's", () => {
    const base = { ...CALL_SPLIT_DEFAULT, orientation: "stacked" as const };
    expect(effectiveOrientation(base, "watch")).toBe("side-by-side");
    expect(effectiveOrientation(base, "call")).toBe("stacked");
    expect(
      effectiveOrientation({ ...base, watchOrientation: "stacked" }, "watch"),
    ).toBe("stacked");
  });

  it("asks less width of the chat than a call does", () => {
    expect(MIN_WATCH_CHAT_WIDTH_PX).toBeLessThan(MIN_CHAT_WIDTH_PX);
    const tight = MIN_STAGE_WIDTH_PX + MIN_WATCH_CHAT_WIDTH_PX + CALL_SPLIT_DIVIDER_PX;
    expect(splitAvailable(tight, "side-by-side", "watch")).toBe(true);
    expect(splitAvailable(tight, "side-by-side", "call")).toBe(false);
    expect(resolveOrientation("side-by-side", tight, "expanded", "watch")).toBe(
      "side-by-side",
    );
  });
});

/**
 * The AUDIENCE's own placement: a seatless viewer watching a watch party's
 * HLS picture, drawn with `kind: "watch-audience"`. Twitch on desktop —
 * stream wide on the left, chat pinned to about 340px on the right — stacks
 * on a phone, and native fullscreen takes the window and leaves the chat
 * with nothing (see the e2e fullscreen specs for the pixel-level version of
 * that last one; `resolveOrientation` forcing "stacked" is the half of it
 * that lives here).
 */
describe("the audience's watch layout", () => {
  it("shares the watch party's own orientation choice with the seated surface", () => {
    // A person who flips the toggle while watching should not have it flip
    // back the moment they take a seat, or the other way round.
    const base = { ...CALL_SPLIT_DEFAULT, orientation: "stacked" as const };
    expect(effectiveOrientation(base, "watch-audience")).toBe("side-by-side");
    expect(
      effectiveOrientation(
        { ...base, watchOrientation: "stacked" },
        "watch-audience",
      ),
    ).toBe("stacked");
  });

  it("desktop: a wide pane puts the chat beside the stream", () => {
    const width = 1440;
    expect(resolveOrientation("side-by-side", width, "expanded", "watch-audience")).toBe(
      "side-by-side",
    );
  });

  it("phone: a pane too narrow for the minimums stacks instead", () => {
    // The same width already fails a plain call's wider chat minimum; the
    // audience's narrower one is what a phone in landscape still fails.
    const width = 480;
    expect(splitAvailable(width, "side-by-side", "watch-audience")).toBe(false);
    expect(
      resolveOrientation("side-by-side", width, "expanded", "watch-audience"),
    ).toBe("stacked");
  });

  it("fullscreen: only `expanded` is split, so the chat loses its column", () => {
    // Native fullscreen already takes the whole screen and the pane's other
    // children with it; this is the half of "chat hidden" `CallSplit` itself
    // is responsible for regardless of what the browser does.
    expect(
      resolveOrientation("side-by-side", 1600, "fullscreen", "watch-audience"),
    ).toBe("stacked");
  });

  it("defaults the chat to about 340px, not a proportion of the window", () => {
    // A call's shared `side` (0.62) would hand a 1920 window's chat more than
    // 700px. The audience default instead gives the chat exactly its
    // minimum, whatever the window does, so a wider monitor grows the FILM
    // rather than the column beside it.
    for (const width of [1024, 1440, 1920, 2560]) {
      const usable = width - CALL_SPLIT_DIVIDER_PX;
      const stagePx = clampSplit({
        fraction: watchAudienceDefaultSide(width),
        container: width,
        ...splitBounds("side-by-side", "watch-audience"),
      });
      expect(usable - stagePx).toBe(MIN_WATCH_CHAT_WIDTH_PX);
    }
  });

  it("still respects the stage minimum on a pane too narrow for a fixed 340px chat", () => {
    // Just above `splitAvailable`'s own floor: giving the chat a flat 340px
    // would leave the stage under its own minimum, so the default has to
    // clamp like every other fraction does.
    const tight = MIN_STAGE_WIDTH_PX + MIN_WATCH_CHAT_WIDTH_PX + CALL_SPLIT_DIVIDER_PX + 10;
    const stagePx = clampSplit({
      fraction: watchAudienceDefaultSide(tight),
      container: tight,
      ...splitBounds("side-by-side", "watch-audience"),
    });
    expect(stagePx).toBeGreaterThanOrEqual(MIN_STAGE_WIDTH_PX);
  });

  it("a dragged column behaves like an ordinary stored fraction from then on", () => {
    // Once somebody has actually moved the divider it is a proportion again,
    // same as `side`: `watchAudienceSide` stops being recomputed and starts
    // being honoured, including on an ultrawide monitor.
    const dragged = { ...CALL_SPLIT_DEFAULT, watchAudienceSide: 0.5 };
    const stagePx = clampSplit({
      fraction: dragged.watchAudienceSide!,
      container: 2000,
      ...splitBounds("side-by-side", "watch-audience"),
    });
    expect(stagePx).toBe(Math.round((2000 - CALL_SPLIT_DIVIDER_PX) * 0.5));
  });
});

describe("fitToPictureDelta", () => {
  it("shrinks a stacked stage by the letterbox bands", () => {
    // 16:9 in a 1000x700 box draws 1000x563: 137px of black to give back.
    expect(
      fitToPictureDelta({
        boxWidth: 1000,
        boxHeight: 700,
        videoWidth: 1280,
        videoHeight: 720,
        sideBySide: false,
      }),
    ).toBe(-137);
  });

  it("grows a stacked stage that pillarboxes the picture", () => {
    expect(
      fitToPictureDelta({
        boxWidth: 1000,
        boxHeight: 400,
        videoWidth: 1280,
        videoHeight: 720,
        sideBySide: false,
      }),
    ).toBe(163);
  });

  it("works on the width side by side", () => {
    expect(
      fitToPictureDelta({
        boxWidth: 900,
        boxHeight: 450,
        videoWidth: 1280,
        videoHeight: 720,
        sideBySide: true,
      }),
    ).toBe(-100);
  });

  it("does nothing before the picture has a size", () => {
    expect(
      fitToPictureDelta({
        boxWidth: 900,
        boxHeight: 450,
        videoWidth: 0,
        videoHeight: 0,
        sideBySide: false,
      }),
    ).toBe(0);
  });
});

/**
 * A server voice call under the redesign is a grid of cards with the
 * channel's chat beside it. It starts side by side unless the person chose,
 * and its choice is its own: flipping it must not rearrange a DM call.
 */
describe("a voice room's own layout", () => {
  it("gives the room's chat a narrower floor than a call's", () => {
    expect(splitBounds("side-by-side", "room").minChat).toBe(MIN_ROOM_CHAT_WIDTH_PX);
    expect(splitBounds("side-by-side", "call").minChat).toBe(MIN_CHAT_WIDTH_PX);
    expect(MIN_ROOM_CHAT_WIDTH_PX).toBeLessThan(MIN_CHAT_WIDTH_PX);
  });

  it("starts side by side and follows its own stored choice", () => {
    const base = { ...CALL_SPLIT_DEFAULT, orientation: "stacked" as const };
    expect(effectiveOrientation(base, "room")).toBe("side-by-side");
    expect(effectiveOrientation(base, "call")).toBe("stacked");
    expect(
      effectiveOrientation({ ...base, roomOrientation: "stacked" }, "room"),
    ).toBe("stacked");
  });

  it("reads a stored room choice back, and treats an old preference as none", () => {
    localStorage.setItem(
      "pqp:call-split",
      JSON.stringify({ ...CALL_SPLIT_DEFAULT, roomOrientation: "stacked" }),
    );
    expect(loadCallSplit().roomOrientation).toBe("stacked");
    localStorage.setItem(
      "pqp:call-split",
      JSON.stringify({ orientation: "side-by-side" }),
    );
    expect(loadCallSplit().roomOrientation).toBeNull();
  });
});

/** The redesign's defaults for people who never chose (`docs/DESIGN.md`). */
describe("chat beside the picture by default", () => {
  it("puts a conversation's chat beside the call until somebody says otherwise", () => {
    expect(effectiveOrientation(CALL_SPLIT_DEFAULT, "dm")).toBe("side-by-side");
    // The old look, same preference: exactly what it always was.
    expect(effectiveOrientation(CALL_SPLIT_DEFAULT, "call")).toBe("stacked");
    expect(
      effectiveOrientation({ ...CALL_SPLIT_DEFAULT, orientationChosen: true }, "dm"),
    ).toBe("stacked");
  });

  it("never moves a layout stored before the choice was recorded", () => {
    store.set("pqp:call-split", JSON.stringify({ orientation: "stacked" }));
    expect(effectiveOrientation(loadCallSplit(), "dm")).toBe("stacked");
  });

  it("gives the picture all but the chat's minimum, and lets a drag win", () => {
    const width = 1272;
    const usable = width - CALL_SPLIT_DIVIDER_PX;
    const room = redesignCallSide(CALL_SPLIT_DEFAULT.side, width, "room");
    expect(usable - room * usable).toBeCloseTo(MIN_ROOM_CHAT_WIDTH_PX);
    const dm = redesignCallSide(CALL_SPLIT_DEFAULT.side, width, "dm");
    expect(usable - dm * usable).toBeCloseTo(MIN_DM_CHAT_WIDTH_PX);
    expect(redesignCallSide(0.5, width, "room")).toBe(0.5);
  });
});

describe("phoneCallStageTarget", () => {
  const need = 200;
  it("leaves the last messages a place before the picture takes the rest", () => {
    const stage = phoneCallStageTarget(600, need);
    expect(600 - CALL_SPLIT_DIVIDER_PX - need - stage).toBeGreaterThanOrEqual(PHONE_CALL_CHAT_LINES_PX - 1);
  });
  it("never takes more than half of a tall pane", () => {
    expect(phoneCallStageTarget(1200, need)).toBe(600);
  });
  it("gives the picture its least height before the messages when room is short", () => {
    const container = CALL_SPLIT_DIVIDER_PX + need + MIN_STAGE_HEIGHT_PX;
    expect(phoneCallStageTarget(container, need)).toBe(MIN_STAGE_HEIGHT_PX);
  });
  it("gives a share its width on a small phone, and keeps the newest message", () => {
    const stage = phoneCallStageTarget(576, need, phoneShareNeed(320));
    expect(stage).toBe(phoneShareNeed(320));
    const tight = phoneCallStageTarget(500, need, phoneShareNeed(320));
    expect(500 - CALL_SPLIT_DIVIDER_PX - need - tight).toBe(PHONE_SHARE_CHAT_LINE_PX);
  });
  it.each([0, 308])("never pushes the controls off the screen (share need %i)", (share) => {
    for (const container of [150, 230, 300, 400]) {
      const stage = phoneCallStageTarget(container, need, share);
      expect(stage).toBeGreaterThanOrEqual(0);
      expect(stage).toBeLessThanOrEqual(Math.max(0, container - CALL_SPLIT_DIVIDER_PX - need));
    }
  });
});
