import { join } from "node:path";
import { defineConfig, mergeConfig } from "vite";
import base from "../../vite.config.ts";

/** Adds the page of this directory to the build that the fixture server serves, as /e2e/panel/index.html. */
export default defineConfig((env) =>
  mergeConfig(base(env), {
    root: join(import.meta.dirname, "../.."),
    publicDir: false,
    build: {
      outDir: ".verify/dist-e2e",
      assetsDir: "assets/panel",
      emptyOutDir: false,
      rolldownOptions: { input: join(import.meta.dirname, "index.html") },
    },
  }),
);
