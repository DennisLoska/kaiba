export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns a new set with `value` toggled, or set to `include` when specified. */
export function toggleSet<T>(set: ReadonlySet<T>, value: T, include?: boolean): ReadonlySet<T> {
  const next = new Set(set);
  if (include ?? !next.has(value)) next.add(value);
  else next.delete(value);
  return next;
}
