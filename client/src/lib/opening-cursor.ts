/**
 * Where the reader had stopped in the channel being opened, for the NEW line.
 *
 * Opening a channel moves that marker to now, and the answer to the move says
 * where it was. Messages are not drawn before it is known, so that the list can
 * open on the NEW line and does not jump there afterwards. When both requests
 * leave together that costs nothing.
 *
 * A page load is different: its first page is asked for at once, from the
 * address, and the channel is opened only when the lists are in. By then the
 * page has come, and it waited one more round trip for the marker. So that page
 * is asked to bring the marker along (`withPage`), and then:
 *
 * THE MARKER MOVES ONLY AFTER THE PAGE IS IN. If the two could cross, the page
 * might read the marker already moved, and the line would be lost.
 *
 * A page that failed, or came from an API that does not know the question, is
 * answered by the move, as always.
 */
export function openingCursor(
  move: () => Promise<string | null>,
  withPage: Promise<{ lastReadAt?: string | null }> | null,
): Promise<string | null> {
  if (!withPage) {
    return move();
  }
  return withPage.then(
    (page) => {
      const moved = move();
      return page.lastReadAt === undefined ? moved : page.lastReadAt;
    },
    () => move(),
  );
}
