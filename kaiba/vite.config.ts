import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { THEME_INLINE_SCRIPT } from "@pelen/kit/themes";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import solid from "vite-plugin-solid";

// The server's CSP allows exactly this script by hash, so it must be injected byte for byte.
const prepaint: Plugin = {
  name: "pelen-prepaint",
  transformIndexHtml: (html) =>
    html.replace("<!--pelen-prepaint-->", () => `<script>${THEME_INLINE_SCRIPT}</script>`),
};

// Kaiba has the icon of the repo. It is copied on every start and build, so it cannot go stale.
const icons: Plugin = {
  name: "kaiba-icons",
  config() {
    const target = join(import.meta.dirname, "public");
    mkdirSync(target, { recursive: true });
    for (const name of ["favicon.svg", "app-icon.svg"]) {
      copyFileSync(join(import.meta.dirname, "../favicon.svg"), join(target, name));
    }
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [solid(), tailwindcss(), prepaint, icons],
  // Two copies of solid-js would break the contexts of @pelen/kit.
  resolve: { dedupe: ["solid-js", "@kobalte/core"] },
  // It finds its WebAssembly next to its own file, which a bundle for development would move.
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  server: {
    host: "127.0.0.1",
    port: 3031,
    strictPort: true,
    cors: false,
    // `bun run dev` serves the API, because bun:sqlite cannot load in Vite, which runs on Node.
    proxy: { "/api": { target: process.env.KAIBA_DEV_API ?? "http://127.0.0.1:3030" } },
  },
  // An e2e build never replaces the directory that `start` serves.
  build: { outDir: mode === "e2e" ? ".verify/dist-e2e" : "dist" },
}));
