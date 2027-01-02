import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

const note = (y: number, title: string, state: string, color: string) =>
  `<rect x="32" y="${y}" width="576" height="64" rx="12" fill="#fff" stroke="#d9dee7"/>
  <text x="56" y="${y + 39}" font-size="18" fill="#1c2433">${title}</text>
  <rect x="468" y="${y + 18}" width="116" height="28" rx="14" fill="${color}"/>
  <text x="526" y="${y + 37}" font-size="13" fill="#1c2433" text-anchor="middle">${state}</text>`;
/** A screen of the example app. Its script must never run. */
const SCREEN = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" font-family="sans-serif" onload="parent.hacked = true">
  <script>parent.hacked = true</script>
  <rect width="640" height="360" fill="#f3f5f9"/>
  <text x="32" y="52" font-size="26" font-weight="700" fill="#1c2433">Notes</text>
  ${note(84, "Groceries", "Saved", "#cfeedd")}
  ${note(164, "Ideas for the talk", "Waits", "#fbe7c1")}
  ${note(244, "Packing list", "Saved", "#cfeedd")}
</svg>`;
const PHONE = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="320" font-family="sans-serif">
  <rect width="180" height="320" rx="20" fill="#1c2433"/>
  <text x="20" y="48" font-size="20" font-weight="700" fill="#fff">Notes</text>
  <rect x="16" y="68" width="148" height="44" rx="10" fill="#2c3750"/><rect x="16" y="122" width="148" height="44" rx="10" fill="#2c3750"/>
</svg>`;
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const REPORT = `<!doctype html>
<meta charset="utf-8">
<title>Report</title>
<style>
  body { margin: 2rem; font: 16px/1.5 sans-serif; color: #1c2433; }
  h1 { margin: 0 0 1rem; font-size: 1.5rem; }
  td, th { padding: .5rem 1rem; border-bottom: 1px solid #d9dee7; text-align: left; }
</style>
<h1>Offline queue</h1>
<table><tr><th>Case</th><th>Time</th></tr><tr><td>100 edits</td><td>0.4 s</td></tr><tr><td>1,000 edits</td><td>2.1 s</td></tr></table>
<script>document.title = "Scripts run"; document.body.textContent = "Scripts run";</script>
`;

/** What the agents of the fixture can show: some files in `folder`, and some that no agent may show. */
export async function writeChatFiles(folder: string, home: string): Promise<void> {
  await mkdir(join(folder, "shots"));
  await writeFile(join(folder, "shots/list.svg"), SCREEN);
  await writeFile(join(folder, "shots/phone (1).svg"), PHONE);
  await writeFile(join(folder, "shots/pixel.png"), Buffer.from(PIXEL, "base64"));
  await writeFile(join(folder, "shots/report.html"), REPORT);
  await writeFile(join(home, "outside.png"), Buffer.from(PIXEL, "base64"));
  await symlink(join(home, "outside.png"), join(folder, "shots/link.png"));
}
