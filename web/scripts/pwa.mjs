import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Files that are never worth caching for offline play. */
const SKIP = new Set(["sw.js", "sitemap.xml", "og-image.png", "robots.txt"]);

/** Recursively list files below `dir` as posix-style paths relative to it. */
export function listFiles(dir, root = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, root));
    else out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

/** Paths precached by the service worker (relative to the site root). */
export function precacheList(files) {
  const list = files.filter((f) => !SKIP.has(f));
  // The app shell must be present for offline start-up.
  if (!list.includes("index.html")) throw new Error("index.html missing from the build output");
  return list;
}

/** Stable version string derived from the file names and contents. */
export function buildVersion(files, read) {
  const h = createHash("sha1");
  for (const f of files) {
    h.update(f);
    h.update(read(f));
  }
  return h.digest("hex").slice(0, 10);
}

/** Fill the service worker template. */
export function renderServiceWorker(template, files, version) {
  return template.replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(files, null, 2));
}

/** Write `sw.js` into the finished build directory. */
export function writeServiceWorker(distDir) {
  const files = precacheList(listFiles(distDir));
  const version = buildVersion(files, (f) => readFileSync(join(distDir, f)));
  const template = readFileSync(resolve(here, "sw-template.js"), "utf8");
  writeFileSync(join(distDir, "sw.js"), renderServiceWorker(template, files, version));
  return { files, version };
}
