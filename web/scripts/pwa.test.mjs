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
