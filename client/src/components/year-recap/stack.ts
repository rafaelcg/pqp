/**
 * The slides on screen during a change, bottom first. Pure.
 *
 * People tap through a story faster than a slide takes to arrive, so a change
 * can start while the last one is still running. Every slide already drawn
 * keeps its layer and heads for a new place from wherever it is: nothing jumps,
 * and what is behind the slides never shows.
 */

export type Direction = 1 | -1;

export interface Layer {
  index: number;
  /** Where it is heading, in slide widths: 0 is on screen. */
  x: number;
  /** The side it came in from, or null for one that was simply there. */
  from: Direction | null;
}

/** How far a covered slide drifts, so the change has some depth. */
const DRIFT = 0.24;

export function activeLayer(layers: readonly Layer[]): Layer {
  return layers.find((layer) => layer.x === 0) ?? layers[layers.length - 1]!;
}

export function moveTo(layers: readonly Layer[], index: number): Layer[] {
  const active = activeLayer(layers);
  if (index === active.index) {
    return layers as Layer[];
  }
  const by: Direction = index > active.index ? 1 : -1;
  const place = layers.findIndex((layer) => layer.index === index);
  if (place === -1) {
    return [
      ...layers.map((layer) => (layer.x === 0 ? { ...layer, x: -by * DRIFT } : layer)),
      { index, x: 0, from: by },
    ];
  }
  // Still on screen: what covers it leaves by the way it came in, or, when it
  // is underneath, it simply comes back over.
  return layers.map((layer, at) => {
    if (at === place) {
      return { ...layer, x: 0 };
    }
    return at > place ? { ...layer, x: layer.from ?? by } : layer.x === 0 ? { ...layer, x: -by * DRIFT } : layer;
  });
}
