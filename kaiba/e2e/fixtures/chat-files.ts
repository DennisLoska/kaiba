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
/** One second of a test picture, 160 by 90 pixels, in VP8. */
const CLIP = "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";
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
  await writeFile(join(folder, "shots/demo.webm"), Buffer.from(CLIP, "base64"));
  await writeFile(join(home, "outside.png"), Buffer.from(PIXEL, "base64"));
  await symlink(join(home, "outside.png"), join(folder, "shots/link.png"));
}
