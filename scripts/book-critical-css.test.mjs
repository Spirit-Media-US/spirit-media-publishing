// The first-screen CSS copy on book pages (book-critical-css.mjs): what it must keep, drop and refuse.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { couldMatch, firstScreen, firstSections, namesIn, subset } from './book-critical-css.mjs';
import { FIRST_SCREEN_2027, FIRST_SCREEN_PAGES } from './first-screen-pages.mjs';

const HTML =
	'<body class="b"><header class="h lg:block"></header><main><section><h1 class="md:grid-cols-2 w-1.5" data-x>t</h1><form id="order"></form></section><section class="below"></section></main></body>';
const N = namesIn(firstScreen(HTML));
test('the first screen ends with the section that holds the order box', () => {
	assert.ok(N.classes.has('md:grid-cols-2') && N.ids.has('order') && !N.classes.has('below'));
	assert.equal(firstScreen('<body><p>no main</p></body>'), null);
});
test('other pages: up to the end of the third section, or the whole body', () => {
	const four = '<body><main><section>1</section><section>2</section><section>3</section><section>4</section></main></body>';
	assert.ok(firstSections(four).endsWith('3') && !firstSections(four).includes('4'));
	assert.equal(firstSections('<body><p>x</p></body>'), '<body><p>x</p></body>');
	assert.equal(firstSections('no body'), null);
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
test('every page listed in first-screen-pages.mjs is built and carries the copy; no unlisted page does', () => {
	const dist = path.resolve('dist');
	const has = (f) => {
		const h = fs.readFileSync(path.join(dist, f), 'utf8');
		const n = (h.match(/<style data-first-screen>/g) ?? []).length;
		assert.ok(n === 0 || n === h.match(/<link rel="stylesheet"[^>]*media="print"/g).length, f);
		return n > 0;
	};
	for (const f of FIRST_SCREEN_PAGES) {
		assert.ok(fs.existsSync(path.join(dist, f)), `${f} is listed in scripts/first-screen-pages.mjs but is not built: page renamed or removed?`);
		assert.ok(has(f), f);
	}
	for (const f of ['index.html', 'about/index.html', 'bookstore/index.html', 'publishing/index.html']) assert.equal(has(f), false, f);
});
test('every built 2027 page carries the copy (without it Gloria Gaither jumped 0.64 on a phone)', () => {
	const dist = path.resolve('dist');
	const root = path.join(dist, '2027-the-year-of-our-father');
	if (!fs.existsSync(root)) return;
	for (const f of fs.readdirSync(root, { recursive: true }).filter((x) => x.endsWith('index.html') && !x.startsWith('preview'))) {
		const rel = path.join('2027-the-year-of-our-father', f);
		assert.match(rel, FIRST_SCREEN_2027);
		assert.match(fs.readFileSync(path.join(dist, rel), 'utf8'), /<style data-first-screen>/, rel);
	}
});
test('Translate Your Book: the hero columns and the line above them are in the copy (without it the page jumped 0.84 on a computer)', () => {
	const h = fs.readFileSync(path.resolve('dist/translate-your-book/index.html'), 'utf8');
	const first = [...h.matchAll(/<style data-first-screen>([\s\S]*?)<\/style><link rel="stylesheet"/g)].map((m) => m[1]).join('');
	for (const re of [/\.lg\\:grid-cols-2\{grid-template-columns/, /\.tw-reach(\[[^\]]*\])?\{/, /\.tw-h1(\[[^\]]*\])?\{/, /\.tw-stage(\[[^\]]*\])?\{/])
		assert.match(first, re);
});
