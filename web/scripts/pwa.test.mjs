import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildVersion, precacheList, renderServiceWorker } from "./pwa.mjs";

describe("pwa build helpers", () => {
  const files = ["assets/main-abc.js", "index.html", "og-image.png", "sitemap.xml", "sw.js", "wasm/makhos_wasm.wasm"];

  it("precaches the shell, assets and wasm but not SEO leftovers or itself", () => {
    expect(precacheList(files)).toEqual(["assets/main-abc.js", "index.html", "wasm/makhos_wasm.wasm"]);
  });

  it("refuses a build without index.html", () => {
    expect(() => precacheList(["assets/a.js"])).toThrow();
  });

  it("changes the version when content changes", () => {
    const a = buildVersion(["a.js"], () => "one");
    expect(a).toHaveLength(10);
    expect(buildVersion(["a.js"], () => "one")).toBe(a);
    expect(buildVersion(["a.js"], () => "two")).not.toBe(a);
  });

  it("fills the service worker template", () => {
    const sw = renderServiceWorker('const V="__VERSION__"; const P=__PRECACHE__;', ["index.html"], "abc");
    expect(sw).toContain('const V="abc"');
    expect(JSON.parse(sw.split("const P=")[1].replace(/;$/, ""))).toEqual(["index.html"]);
  });
});

describe("service worker fetch routing", () => {
  const template = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "sw-template.js"), "utf8");
  const code = renderServiceWorker(template, ["index.html"], "test");

  function loadWorker() {
    let onFetch;
    const cache = { match: async () => undefined, put: async () => {}, addAll: async () => {} };
    const self = {
      registration: { scope: "https://limakhos.example/" },
      location: { origin: "https://limakhos.example" },
      addEventListener: (type, fn) => {
        if (type === "fetch") onFetch = fn;
      },
      skipWaiting: () => {},
      clients: { claim: () => {} },
    };
    vm.runInNewContext(code, {
      self,
      URL,
      Headers,
      Request,
      Response,
      caches: { open: async () => cache, keys: async () => [], delete: async () => true },
      fetch: async () => new Response("net"),
    });
    return (url, init = {}) => {
      let handled = false;
      onFetch({
        request: { url, method: init.method ?? "GET", mode: init.mode ?? "cors", headers: new Headers(init.headers) },
        respondWith: () => {
          handled = true;
        },
      });
      return handled;
    };
  }

  it("never intercepts the API, WebSockets or Google sign-in", () => {
    const intercepts = loadWorker();
    expect(intercepts("https://limakhos.example/api/lobby")).toBe(false);
    expect(intercepts("https://limakhos.example/api/auth/me", { headers: { Authorization: "Bearer x" } })).toBe(false);
    expect(intercepts("https://limakhos.example/ws/room/abc")).toBe(false);
    expect(intercepts("https://accounts.google.com/gsi/client")).toBe(false);
    expect(intercepts("https://accounts.google.com/gsi/style")).toBe(false);
    expect(intercepts("https://www.gstatic.com/images/branding/product/1x/googleg_48dp.png")).toBe(false);
    expect(intercepts("https://limakhos.example/api/auth/google", { method: "POST" })).toBe(false);
  });

  it("still serves the app shell and hashed assets from the cache layer", () => {
    const intercepts = loadWorker();
    expect(intercepts("https://limakhos.example/", { mode: "navigate" })).toBe(true);
    expect(intercepts("https://limakhos.example/assets/main-abc.js")).toBe(true);
    expect(intercepts("https://limakhos.example/wasm/makhos_wasm.wasm")).toBe(true);
  });
});
