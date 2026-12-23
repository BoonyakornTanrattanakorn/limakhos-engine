import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
// @ts-expect-error plain ESM helper without type declarations
import { writeServiceWorker } from "./scripts/pwa.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

function basePathHtmlPlugin(): Plugin {
  let normalizedBase = "/";
  return {
    name: "limakhos-base-path-html",
    configResolved(config) {
      normalizedBase = config.base.endsWith("/") ? config.base : `${config.base}/`;
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (normalizedBase === "/") {
          return html;
        }
        return html.replace(
          /\b(href|src)="\/(?!\/)([^"]*)"/g,
          (full, attr: string, rest: string) => {
            const current = `/${rest}`;
            if (current.startsWith(normalizedBase)) {
              return full;
            }
            return `${attr}="${normalizedBase}${rest}"`;
          },
        );
      },
    },
  };
}

/** After a production build, emit sw.js listing every built file for offline play. */
function serviceWorkerPlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "limakhos-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (process.env.VITEST) return;
      const { files, version } = writeServiceWorker(outDir);
      console.log(`[limakhos] service worker ${version}: precaching ${files.length} files`);
    },
  };
}

export default defineConfig((env) => {
  if (env.command === "build" && !process.env.VITEST && env.mode !== "test") {
    execFileSync(process.execPath, [resolve(here, "scripts/generate-seo-pages.mjs")], {
      cwd: here,
      stdio: "inherit",
    });
  }

  return {
    base: process.env.VITE_BASE_PATH ?? "/",
    plugins: [basePathHtmlPlugin(), serviceWorkerPlugin()],
    server: {
      port: 5173,
      headers: ISOLATION_HEADERS,
      // `wrangler dev` for crates/makhos-worker.
      proxy: {
        "/api": "http://localhost:8787",
        "/ws": {
          target: "http://localhost:8787",
          ws: true,
        },
      },
    },
    preview: {
      headers: ISOLATION_HEADERS,
    },
    build: {
      outDir: "dist",
      sourcemap: false,
      rollupOptions: {
        input: {
          main: resolve(here, "index.html"),
          rules: resolve(here, "rules/index.html"),
          learn: resolve(here, "learn/index.html"),
          puzzles: resolve(here, "puzzles/index.html"),
          openings: resolve(here, "openings/index.html"),
        },
      },
    },
  };
});
