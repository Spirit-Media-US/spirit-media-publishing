/**
 * The CSS a page's first screen needs (book pages, and the pages listed in first-screen-pages.mjs), copied out of the page's own stylesheets (called by async-css.mjs).
 *
 * WHY: async-css.mjs lets the page paint before its stylesheets arrive, on the hand-written critical CSS in Layout.astro.
 * That set never had the book page's desktop layout, so the cover and the text painted stacked and then jumped into two
 * columns (layout shift 0.45 to 0.6 on desktop, 2026-12-26). Here the rules are COPIED from the built files, so they cannot
 * drift from the real design: when the full stylesheet lands right after this copy it says the same thing again.
 *
 * BUILD-CHECK: tool-inventory "critical css inline above fold" (2026-12-26): nothing near.
 * NEAREST: scripts/async-css.mjs, which calls this file; Layout.astro's hand-written block.
 * NOT-REUSED-BECAUSE: the hand-written block is site-wide and has to be extended by hand after every design change; it was
 *   already repaired twice for this same fault (notes 2uv and 3ce there). async-css.mjs only rewrites link tags.
 */
import postcss from 'postcss';

/** header, banner, hero and order box: from <body> to the end of the section that holds the order box */
export function firstScreen(html) {
	const start = html.indexOf('<body');
	const main = html.indexOf('<main', start);
	if (start < 0 || main < 0) return null;
	const order = html.indexOf('id="order"', main);
	const end = html.indexOf('</section>', order < 0 ? main : order);
	return end < 0 ? null : html.slice(start, end);
}

/** any other page: from <body> to the end of the third section after <main> (the whole body when it has fewer) */
export function firstSections(html, count = 3) {
	const start = html.indexOf('<body');
	if (start < 0) return null;
	let at = Math.max(html.indexOf('<main', start), start);
	for (let i = 0; i < count; i++) {
		at = html.indexOf('</section>', at + 1);
		if (at < 0) return html.slice(start);
	}
	return html.slice(start, at);
}

/** every class, id, tag and attribute name the fragment uses */
export function namesIn(fragment) {
	const n = { classes: new Set(), ids: new Set(), tags: new Set(['html', 'body']), attrs: new Set() };
	const clean = fragment.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '');
	for (const [, tag, rest] of clean.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)/g)) {
		n.tags.add(tag.toLowerCase());
		for (const [, name, a, b] of rest.matchAll(/([^\s=>/]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) {
			n.attrs.add(name);
			const v = a ?? b ?? '';
			if (name === 'class') for (const c of v.split(/\s+/)) c && n.classes.add(c.replace(/&amp;/g, '&'));
			if (name === 'id') n.ids.add(v);
		}
	}
	return n;
}

const LATER = /:(hover|focus|active|visited|disabled|target|checked|open|popover-open)|::(backdrop|selection|file-selector|placeholder|-webkit|-moz)|:-(moz|webkit)/;

/** could this selector match something in the fragment? Unsure = yes (an extra rule is harmless, a missing one jumps). */
export function couldMatch(selector, n) {
	if (LATER.test(selector)) return false;
	const NAME = '((?:\\\\.|[\\w-]|[^\\x00-\\x7f])+)';
	// an escaped bracket belongs to a class name (.w-\\[220px\\]); only a bare one opens an attribute
	const s = selector.replace(/:(not|is|where|has)\((?:[^()]|\([^()]*\))*\)/g, '');
	const un = (x) => x.replace(/\\(.)/g, '$1');
	for (const [, a] of s.matchAll(/(?<!\\)\[([\w-]+)[^\]]*\]/g)) if (!n.attrs.has(a)) return false;
	const t = s.replace(/(?<!\\)\[[^\]]*\]/g, '');
	for (const [, c] of t.matchAll(new RegExp(`(?<!\\\\)\\.${NAME}`, 'g'))) if (!n.classes.has(un(c))) return false;
	for (const [, i] of t.matchAll(new RegExp(`(?<!\\\\)#${NAME}`, 'g'))) if (!n.ids.has(un(i))) return false;
	const bare = t.replace(new RegExp(`[.#]${NAME}`, 'g'), '').replace(/::?[\w-]+(\([^)]*\))?/g, '');
	for (const [w] of bare.matchAll(/[a-zA-Z][\w-]*/g)) if (!n.tags.has(w.toLowerCase())) return false;
	return true;
}

const parsed = new Map();
/** the part of one stylesheet the fragment needs, in the file's own order and layers */
export function subset(css, n) {
	if (!parsed.has(css)) parsed.set(css, postcss.parse(css));
	const root = parsed.get(css).clone();
	root.walkComments((c) => c.remove());
	// fonts stay as Layout.astro declares them (font-display: optional); the bundle's "swap" copies would move text sooner
	root.walkAtRules('font-face', (a) => {
		a.remove();
	});
	root.walkRules((r) => {
		if (r.parent.type === 'atrule' && /keyframes$/.test(r.parent.name)) return;
		if (r.parent.type === 'rule') return; // nested: kept or dropped with its parent
		const keep = r.selectors.filter((s) => couldMatch(s, n));
		if (keep.length) r.selectors = keep;
		else r.remove();
	});
	// (postcss stops a walk when the callback returns false, so every callback here has a body)
	root.walkAtRules('media', (a) => {
		if (/print|hover|prefers|forced/.test(a.params)) a.remove();
	});
	// custom properties and animations: only the ones the kept rules use, following var() inside var()
	const used = new Set();
	const scan = (text) => {
		for (const [v] of String(text).matchAll(/--[\w-]+/g)) used.add(v);
	};
	root.walkDecls((d) => {
		if (!d.prop.startsWith('--')) scan(d.value);
	});
	for (let size = -1; size !== used.size; ) {
		size = used.size;
		root.walkDecls((d) => {
			if (used.has(d.prop)) scan(d.value);
		});
	}
	root.walkDecls((d) => {
		if (d.prop.startsWith('--') && !used.has(d.prop)) d.remove();
	});
	root.walkAtRules('property', (a) => {
		if (!used.has(a.params)) a.remove();
	});
	const names = new Set();
	root.walkDecls(/^animation/, (d) => {
		for (const w of d.value.split(/[\s,]+/)) names.add(w);
	});
	root.walkAtRules(/keyframes$/, (a) => {
		if (!names.has(a.params)) a.remove();
	});
	for (let gone = true; gone; ) {
		gone = false;
		root.walk((x) => {
			// an empty @layer stays: it holds the layer order
			if (x.nodes && x.nodes.length === 0 && x.name !== 'layer') {
				x.remove();
				gone = true;
			}
		});
	}
	return root.toString();
}
