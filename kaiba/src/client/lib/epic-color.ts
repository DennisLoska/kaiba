/** Far enough from each other to tell two neighbors apart. */
const HUES = 24;

/**
 * The color of an epic, the same on every page, in every browser and after a reload. It depends on nothing
 * but the ID, so no epic changes its color when another one comes or goes. Two of many epics can share one,
 * so it never stands alone: the title is always next to it.
 */
export function epicColor(epicId: string): string {
  // FNV-1a, with a last mix so that IDs that only differ in their last digit are far apart.
  let hash = 0x811c9dc5;
  for (let index = 0; index < epicId.length; index++) {
    hash = Math.imul(hash ^ epicId.charCodeAt(index), 0x01000193);
  }
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  const hue = (((hash ^ (hash >>> 12)) >>> 0) % HUES) * (360 / HUES);
  return `light-dark(oklch(0.58 0.17 ${hue}), oklch(0.76 0.14 ${hue}))`;
}
