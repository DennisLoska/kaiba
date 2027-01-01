/** The parts of the World page that other pages lead to. */
export const WORLD_PARTS = [
  "cpu",
  "ram",
  "disk",
  "gpu",
  "gpu-memory",
  "emulators",
  "tmp",
  "agents",
  "leases",
  "postgres",
  "quota",
] as const;
export type WorldPart = (typeof WORLD_PARTS)[number];

/** The ID of the element, and what follows the "#" in an address. */
export const partId = (part: WorldPart): string => `world-${part}`;

/** The part that an address names, `undefined` for any other text. */
export const partOfHash = (hash: string): WorldPart | undefined =>
  WORLD_PARTS.find((part) => `#${partId(part)}` === hash);
