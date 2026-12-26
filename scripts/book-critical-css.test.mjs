// The first-screen CSS copy on book pages (book-critical-css.mjs): what it must keep, drop and refuse.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { couldMatch, firstScreen, namesIn, subset } from './book-critical-css.mjs';

const HTML =
	'<body class="b"><header class="h lg:block"></header><main><section><h1 class="md:grid-cols-2 w-1.5" data-x>t</h1><form id="order"></form></section><section class="below"></section></main></body>';
const N = namesIn(firstScreen(HTML));
test('the first screen ends with the section that holds the order box', () => {
	assert.ok(N.classes.has('md:grid-cols-2') && N.ids.has('order') && !N.classes.has('below'));
	assert.equal(firstScreen('<body><p>no main</p></body>'), null);
});
test('selectors: used ones stay (escapes, :not, attributes), unused and hover ones go', () => {
	for (const s of ['.h', '.md\\:grid-cols-2', '.w-1\\.5', 'h1[data-x]', '#order', '.h:not(.zzz)', '*', ':root', '.b>.h'])
		assert.equal(couldMatch(s, N), true, s);
	for (const s of ['.below', '.h .below', 'h1[data-y]', '#other', 'table', '.h:hover', '.w-1'])
		assert.equal(couldMatch(s, N), false, s);
});
test('style names with square brackets are class names, not attributes', () => {
	const n = namesIn('<div class="w-[220px] md:grid-cols-[minmax(0,320px)_1fr] text-[#5b4636] tracking-[0.14em]" data-x>');
	for (const s of [
		'.w-\\[220px\\]',
		'.md\\:grid-cols-\\[minmax\\(0\\,320px\\)_1fr\\]',
		'.text-\\[\\#5b4636\\]',
		'.tracking-\\[0\\.14em\\][data-x]',
	])
		assert.equal(couldMatch(s, n), true, s);
	for (const s of ['.w-\\[221px\\]', '.w-\\[220px\\][data-y]']) assert.equal(couldMatch(s, n), false, s);
});
test('variables are followed, unused ones dropped; layers and order are kept; fonts are left out', () => {
	const css =
		'@layer theme{:root{--a:var(--b);--b:1px;--c:2px}}@layer base{h1{margin:var(--a)}}@layer utilities{.below{color:red}@media (width>=64rem){.lg\\:block{display:block}}}@font-face{font-family:X}';
	assert.equal(
		subset(css, N),
		'@layer theme{:root{--a:var(--b);--b:1px}}@layer base{h1{margin:var(--a)}}@layer utilities{@media (width>=64rem){.lg\\:block{display:block}}}',
	);
});
test('every built book page carries the desktop columns and the cover size before its late stylesheets', () => {
	const dir = path.resolve('dist/books');
	const pages = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'index.html')));
	assert.ok(pages.length > 100, String(pages.length));
	for (const p of pages) {
		const h = fs.readFileSync(path.join(dir, p, 'index.html'), 'utf8');
		const first = [...h.matchAll(/<style data-first-screen>([\s\S]*?)<\/style><link rel="stylesheet"/g)].map((m) => m[1]).join('');
		assert.match(first, /\.md\\:grid-cols-2\{grid-template-columns/, p);
		assert.match(first, /\.book-cover(\[[^\]]*\])?\{/, p);
		assert.equal(h.match(/<link rel="stylesheet"[^>]*media="print"/g).length, h.match(/<style data-first-screen>/g).length, p);
	}
});
