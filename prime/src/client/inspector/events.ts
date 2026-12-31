/** The first of these event numbers that comes after the moment `seq`, if any does. */
export function firstAfter(seqs: readonly number[], seq: number): number | undefined {
  return seqs.find((each) => each > seq);
}

interface Span {
  top: number;
  bottom: number;
}

/**
 * How far a list has to scroll until `row` is in sight, 0 if it already is. A row that is taller than
 * the list shows its beginning.
 */
export function scrollToReveal(row: Span, list: Span, margin = 8): number {
  const above = row.top - list.top - margin;
  const below = row.bottom - list.bottom + margin;
  if (above < 0) return above;
  return below > 0 ? Math.min(below, above) : 0;
}
