/**
 * The app's own vite.config.ts, with HMR off.
 *
 * Why: src/ is often being edited while screenshots run. With HMR on, every
 * save hot-swaps or full-reloads the page mid-shot (black/white frames,
 * half-applied styles). With it off, each page load still gets the latest
 * transformed source — the shot is just never interrupted.
 * `UI_PREVIEW_HMR=1` turns HMR back on for interactive use.
 *
 * `UI_PREVIEW_CACHE_DIR` gives a run its own dep-optimizer cache. Two runs on
 * different ports (`UI_PREVIEW_APP_PORT`/`UI_PREVIEW_MOCK_PORT`) sharing
 * `node_modules/.vite` race on the re-optimize and one of them serves a
 * half-written chunk.
 */
import { defineConfig, mergeConfig } from "vite";
import baseConfig from "../../vite.config.ts";

export default defineConfig(async (env) => {
  const base = typeof baseConfig === "function" ? await baseConfig(env) : baseConfig;
  const plugins = [];
  if (env.mode === "uipreview" && process.env.UI_PREVIEW_COBRANCA === "1") {
    const { initialStorage } = await import("./browser-session.mjs");
    const storage = JSON.stringify(initialStorage({ theme: "dark" })).replace(/</g, "\\u003c");
    plugins.push({
      name: "ui-preview-cobranca-session",
      transformIndexHtml() {
        return [{
          tag: "script",
          injectTo: "head-prepend",
          children: `(() => {
            if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
            const { local, session } = ${storage};
            for (const [key, val] of Object.entries(local)) if (localStorage.getItem(key) === null) localStorage.setItem(key, val);
            for (const [key, val] of Object.entries(session)) sessionStorage.setItem(key, val);
          })();`,
        }];
      },
    });
  }
  return mergeConfig(base, {
    plugins,
    cacheDir: process.env.UI_PREVIEW_CACHE_DIR,
    server: { hmr: process.env.UI_PREVIEW_HMR === "1" ? {} : false },
  });
});
