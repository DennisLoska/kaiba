/** The parts of the World page that other pages lead to. */
export const WORLD_PARTS = [
  "cpu",
  "ram",
  "disk",
  "gpu",
  "gpu-memory",
  "cpu-queue",
  "emulators",
  "tmp",
  "agents",
  "leases",
  "postgres",
  "quota",
] as const;
export type WorldPart = (typeof WORLD_PARTS)[number];

/** They are in the section of the host, which has none of them while nobody can read the host. */
export const HOST_PARTS: readonly WorldPart[] = ["cpu", "ram", "disk", "gpu"];
export const HOST_ID = "world-host";

/** The ID of the element, and what follows the "#" in an address. */
export const partId = (part: WorldPart): string => `world-${part}`;

/** The part that an address names, `undefined` for any other text. */
export const partOfHash = (hash: string): WorldPart | undefined =>
  WORLD_PARTS.find((part) => `#${partId(part)}` === hash);
