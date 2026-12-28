/**
 * Where an arrow, Home or End lands in the message list. Null when the key is
 * not one of those. Rows `skip` names (drawn as nothing, like the tail of a
 * blocked run) are passed over: focus cannot rest on them, and a key pressed
 * after landing on one would have nowhere to be heard. With only skipped rows
 * ahead it stays where it is.
 */
export function nextRowIndex(
  key: string,
  index: number,
  count: number,
  skip: (index: number) => boolean = () => false,
): number | null {
  let next: number;
  let step: 1 | -1;
  switch (key) {
    case "ArrowDown":
      next = index + 1;
      step = 1;
      break;
    case "ArrowUp":
      next = index - 1;
      step = -1;
      break;
    case "Home":
      next = 0;
      step = 1;
      break;
    case "End":
      next = count - 1;
      step = -1;
      break;
    default:
      return null;
  }
  while (next >= 0 && next < count && skip(next)) {
    next += step;
  }
  return next >= 0 && next < count ? next : index;
}
