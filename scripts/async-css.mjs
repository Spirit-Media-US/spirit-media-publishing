#!/usr/bin/env node
/**
 * Post-build: convert Astro's render-blocking <link rel="stylesheet" href="/_astro/*.css">
 * tags into async-loaded ones via the media="print" onload swap.
 *
 * This keeps the page rendering with our hand-rolled critical inline CSS
 * while the full Tailwind bundle arrives in the background.
 *
 * Book pages (/books/<slug>/) also get, right before each late stylesheet, a copy of the rules their first screen uses
 * (book-critical-css.mjs), so nothing on that screen moves when the stylesheet lands.
 */
import fs from 'node:fs';
import path from 'node:path';
import { firstScreen, namesIn, subset } from './book-critical-css.mjs';

const DIST = path.resolve('dist');

function walk(dir) {
	const out = [];
	for (const name of fs.readdirSync(dir)) {
		const p = path.join(dir, name);
		const stat = fs.statSync(p);
		if (stat.isDirectory()) out.push(...walk(p));
		else if (name.endsWith('.html')) out.push(p);
	}
	return out;
}

const re = /<link rel="stylesheet" href="\/_astro\/[^"]+\.css">/g;
let converted = 0;
const BOOK = /[\\/]books[\\/][^\\/]+[\\/]index\.html$/;
const files = new Map();
const cssOf = (href) => {
	if (!files.has(href)) files.set(href, fs.readFileSync(path.join(DIST, href), 'utf8'));
	return files.get(href);
};
let books = 0;
let bytes = 0;
for (const file of walk(DIST)) {
	const before = fs.readFileSync(file, 'utf8');
	const top = BOOK.test(file) ? firstScreen(before) : null;
	if (BOOK.test(file) && !top) throw new Error(`async-css: no first screen found in ${file}`);
	const names = top && namesIn(top);
	if (names) books++;
	const after = before.replace(re, (m) => {
		converted++;
		const href = m.match(/href="([^"]+)"/)[1];
		// media="print" onload swap → non-blocking async CSS
		// <noscript> fallback keeps the site usable when JS is disabled
		const first = names ? `<style data-first-screen>${subset(cssOf(href), names)}</style>` : '';
		bytes += first.length;
		return `${first}<link rel="stylesheet" href="${href}" media="print" onload="this.media='all'"><noscript><link rel="stylesheet" href="${href}"></noscript>`;
	});
	if (after !== before) fs.writeFileSync(file, after);
}
console.log(
	`async-css: converted ${converted} stylesheet tag(s); first-screen CSS on ${books} book page(s), ${Math.round(bytes / 1024 / (books || 1))} KB each on average`,
);
