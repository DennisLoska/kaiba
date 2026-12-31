import { join } from "node:path";

export const FIXTURES = join(import.meta.dirname, "../../contracts/epic/v1/fixtures");
export const GOLDEN = join(FIXTURES, "example-app-42");

export async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await Bun.file(path).text());
}

export async function readJsonl(path: string): Promise<unknown[]> {
  const text = await Bun.file(path).text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
