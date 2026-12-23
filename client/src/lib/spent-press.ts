/**
 * The press that opened a menu is spent: letting go of it chooses nothing.
 *
 * A menu opened by a long press can appear right under the finger. When the
 * finger lifts, the browser replays the touch as a mouse press and a click at
 * that spot, so whatever row was there ran: a message got pinned by somebody
 * who only wanted to see the menu. A right click let go over a sheet that
 * rose under the cursor is the same mistake with a mouse.
 *
 * `begin` is called as the menu opens. From then until something NEW starts (a
 * touch, a press, a key), `isSpent` is true and the menu ignores what it is
 * told. The lift itself is also cancelled where the browser allows it, so the
 * replay never happens: nothing under the finger takes focus, and the message
 * does not keep its hover bar.
 */
export interface SpentPress {
  begin(): void;
  isSpent(): boolean;
  end(): void;
}

export function createSpentPress(doc: Document): SpentPress {
  let spent = false;

  const onTouchEnd = (event: TouchEvent) => {
    if (event.cancelable) {
      event.preventDefault();
    }
  };
  const end = () => {
    if (!spent) {
      return;
    }
    spent = false;
    doc.removeEventListener("touchend", onTouchEnd, true);
    doc.removeEventListener("touchstart", end, true);
    doc.removeEventListener("pointerdown", end, true);
    doc.removeEventListener("keydown", end, true);
  };

  return {
    begin() {
      end();
      spent = true;
      // Not passive, or the browser refuses the cancel.
      doc.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
      doc.addEventListener("touchstart", end, true);
      doc.addEventListener("pointerdown", end, true);
      doc.addEventListener("keydown", end, true);
    },
    isSpent: () => spent,
    end,
  };
}
