// One door (Aaron, 2026-12-21): QR stickers point at the root, so /
// serves the graph document via a forced rewrite. /graph/ keeps working
// for existing links; canonical + og:url consolidate on /.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(__dirname, '..', p), 'utf8');

test('root rewrites to the graph document, forced, URL stays /', () => {
  assert.match(read('_redirects'), /^\/\s+\/graph\/\s+200!$/m);
});

test('graph canonical and og:url point at the root', () => {
  const graph = read('graph/index.html');
  assert.match(graph, /<link rel="canonical" href="https:\/\/sixdegreesofrock\.com\/" \/>/);
  assert.match(graph, /<meta property="og:url" content="https:\/\/sixdegreesofrock\.com\/" \/>/);
});

test('sitemap lists the root, not the duplicate /graph/', () => {
  const sitemap = read('sitemap.xml');
  assert.match(sitemap, /<loc>https:\/\/sixdegreesofrock\.com\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/sixdegreesofrock\.com\/graph\/<\/loc>/);
});
