// The page itself: what it loads, and that its code only uses elements that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { readData } from './helpers.js';

const html = readData('index.html'), at = p => new URL('../' + p, import.meta.url);

test('the page loads nothing from other servers', () => {
  assert.deepEqual(html.match(/(?:src|href)="(?:https?:)?\/\/[^"]*"|url\((?:https?:)?\/\/[^)]*\)/g), null);
  const files = [...html.matchAll(/<(?:link|script)[^>]*(?:src|href)="([^"#]+)"|url\(([^)]+)\)/g)].map(m => m[1] || m[2]);
  assert.ok(files.includes('assets/fonts/inter-latin.woff2'));
  for (const f of files) assert.ok(existsSync(at(f)), f);
});

test('every element the code asks for is on the page', () => {
  const code = ['src/app.js', ...readdirSync(at('src/ui')).map(f => 'src/ui/' + f)].map(readData), all = [html, ...code].join('\n');
  const ids = new Set([...all.matchAll(/id="([A-Za-z][\w-]*)"/g)].map(m => m[1])); let checked = 0;
  for (const text of code) for (const [, id] of text.matchAll(/\$\('#([A-Za-z][\w-]*)(?:'[,)]| )/g)) { assert.ok(ids.has(id), `#${id} is used but not on the page`); checked++; }
  assert.ok(checked > 100, `${checked} uses found`);
});
