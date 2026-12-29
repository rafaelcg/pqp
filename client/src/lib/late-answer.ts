/**
 * Which server the reader asked for last, so that a slow answer about another
 * one can tell that it is late. Null is a place outside every server.
 *
 * Kept beside the drawn selection and not read from it: a click and the answer
 * to the click before it can fall between two renders.
 */
export type AskedPlace = {
  ask: (serverId: string | null) => void;
  /** This server is still the one asked for. */
  is: (serverId: string) => boolean;
  /** Changes with every ask, also one for the same place. */
  mark: () => number;
};

export function createAskedPlace(): AskedPlace {
  let place: string | null = null;
  let asks = 0;
  return {
    ask(serverId) {
      place = serverId;
      asks += 1;
    },
    is: (serverId) => place === serverId,
    mark: () => asks,
  };
}
