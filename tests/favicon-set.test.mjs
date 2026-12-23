import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const PAGES = [
  "index.html", "graph/index.html", "genre-graph/index.html", "cards/index.html",
  "daily/index.html", "fantasy/index.html", "rawkle/index.html",
  "rawkle/alice-in-chains/index.html", "rawkle/pearl-jam/index.html",
  "hinge/index.html", "hinge/alice-in-chains.html", "hinge/devin-townsend.html",
  "hinge/fleetwood-mac.html", "hinge/metallica.html", "hinge/pantera.html",
  "hinge/radiohead.html", "hinge/robert-trujillo.html",
  "remind/index.html", "privacy.html", "terms.html", "admin/audit.html",
];

test("every page references the cream 6° favicon set, none suppresses it", () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.ok(!html.includes('rel="icon" href="data:,"'), `${page} suppresses favicon`);
    for (const href of ["/favicon.ico?v=4", "/favicon.svg?v=4", "/favicon-32.png?v=4", "/favicon-96.png?v=4",
                        "/favicon-16.png?v=4", "/apple-touch-icon.png?v=4"]) {
      assert.ok(html.includes(`href="${href}"`), `${page} missing ${href}`);
    }
    const manifest = page === "daily/index.html" ? "/game.webmanifest?v=4" : "/site.webmanifest?v=4";
    assert.ok(html.includes(`rel="manifest" href="${manifest}"`), `${page} manifest`);
  }
});

function pngSize(p) {
  const b = readFileSync(new URL(p, root));
  assert.equal(b.toString("ascii", 1, 4), "PNG", p);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test("icon files exist at bookmark/home-screen sizes", () => {
  assert.deepEqual(pngSize("favicon-16.png"), [16, 16]);
  assert.deepEqual(pngSize("favicon-32.png"), [32, 32]);
  assert.deepEqual(pngSize("favicon-48.png"), [48, 48]);
  assert.deepEqual(pngSize("favicon-96.png"), [96, 96]);
  assert.deepEqual(pngSize("apple-touch-icon.png"), [180, 180]);
  assert.deepEqual(pngSize("icon-192.png"), [192, 192]);
  assert.deepEqual(pngSize("icon-512.png"), [512, 512]);
  assert.deepEqual(pngSize("icon-maskable-512.png"), [512, 512]);
  assert.deepEqual(pngSize("game-icon-180.png"), [180, 180]);
  assert.deepEqual(pngSize("game-icon-192.png"), [192, 192]);
  assert.deepEqual(pngSize("game-icon-512.png"), [512, 512]);
  const svg = read("favicon.svg");
  assert.ok(svg.includes("prefers-color-scheme: dark"), "svg adapts to dark tab bars");
  const ico = readFileSync(new URL("favicon.ico", root));
  assert.equal(ico.readUInt16LE(4), 3, "ico carries 16/32/48");
});

test("manifests parse and point at real icons", () => {
  for (const name of ["site.webmanifest", "game.webmanifest"]) {
    const m = JSON.parse(read(name));
    assert.ok(m.icons.length >= 2, name);
    for (const icon of m.icons) {
      const file = icon.src.split("?")[0].replace(/^\//, "");
      assert.ok(existsSync(new URL(file, root)), `${name} -> ${file}`);
    }
  }
});
