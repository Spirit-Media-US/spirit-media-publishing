// BUILD-CHECK: searched tool-inventory.py "llms" (nothing) + /srv/sites/FHB/scripts, /srv/sites/community/scripts
// NEAREST: /srv/sites/FHB/scripts/llms-answer-pages.mjs (same GENERATED-block + apply() pattern, copied here)
// NOT-REUSED-BECAUSE: it lives in the FHB repo and collects FHB src/pages folders + FHB books.json; it cannot read
//   SMP's pages-live.json switch or the SMP ship set, and a cross-repo import would break SMP's standalone build
// APPROVED-BY: pmseoaeo brief pmprint-smp-growth-20261116 #1 (Kevin L1138 "SEO plan improvements ship")
//
// Book-page index for public/llms.txt and public/llms-full.txt.
// WHY: both files were hand-written and listed 0 of the live /books/<slug>/ pages, so AI engines that read llms.txt
// never saw a single SMP book. The list is DERIVED from src/data/books/pages-live.json (the BOOK PAGES SWITCH, the
// same list the page route builds) on every build, with each book's one-line description from the same data the
// page uses (store-engine books.json for the FHB-owned titles, the ship set for the rest). Never hand-edit the block.
// Second block (2027-01-01, SEO audit fixes 5, 6, 7): the 12 reasons, rights and royalties, service prices, shipping and
// how to start, from the SAME data files the pages use (reasons-2027.ts, publishing-service-pricing.json,
// translation-pricing.json, catalog-claims.ts, shipsCount.ts), so a price or reason cannot differ from the page.
// Test: scripts/llms-books.test.mjs fails if any live page is missing from either file.
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'tsx/esm/api';
import { dnpMatcher } from '../src/lib/do-not-publish.mjs';

export const BEGIN =
	'<!-- GENERATED:book-pages (scripts/llms-books.mjs — edit the script or the book data, not this block) -->';
export const END = '<!-- /GENERATED:book-pages -->';
export const FACTS_BEGIN =
	'<!-- GENERATED:services (scripts/llms-books.mjs — edit the script or the data files, not this block) -->';
export const FACTS_END = '<!-- /GENERATED:services -->';
export const FILES = ['llms.txt', 'llms-full.txt'];

const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.resolve(root, rel), 'utf8'));
// the page's own copy gate strips this tail (src/pages/books/[slug]/index.astro copy()); do the same
const strip = (s) =>
	String(s ?? '')
		.replace(/,?\s+per the Doc\b/gi, '')
		.replace(/\s+/g, ' ')
		.trim();

// DO NOT PUBLISH (Kevin 2026-11-16 "These should NOT show on SMP at all"): src/data/books/do-not-publish.json
const dnp = (root) => dnpMatcher(readJson(root, 'src/data/books/do-not-publish.json'));

export function liveSlugs(root = process.cwd()) {
	const isDnp = dnp(root);
	return readJson(root, 'src/data/books/pages-live.json').slugs.filter((slug) => !isDnp({ slug }));
}

/** One entry per live page: { slug, url, title, author, description }. Throws if a live slug has no data. */
export function collect(root = process.cwd()) {
	const engine = readJson(root, 'src/store-engine/data/books.json').books;
	const set = readJson(root, 'src/data/books/shipset-v2.json').titles;
	const bySlug = new Map();
	for (const b of engine)
		bySlug.set(b.slug, { title: b.title, author: b.author?.name, desc: b.short });
	for (const t of set)
		if (!bySlug.has(t.slug))
			bySlug.set(t.slug, {
				title: t.book.title,
				author: t.book.author?.name,
				desc: t.book.short || t.book.meta,
			});
	return liveSlugs(root)
		.map((slug) => {
			const b = bySlug.get(slug);
			if (!b)
				throw new Error(
					`llms-books: live slug "${slug}" has no book data (engine books.json or shipset-v2.json)`,
				);
			return {
				slug,
				url: `/books/${slug}/`,
				title: strip(b.title),
				author: strip(b.author),
				description: strip(b.desc),
			};
		})
		.filter((e) => !dnp(root)({ slug: e.slug, title: e.title }))
		.sort((a, b) => a.title.localeCompare(b.title));
}

const join = (title) => (/[.!?…]$/.test(title) ? `${title} ` : `${title}. `);
export function render(entries) {
	const out = [
		BEGIN,
		'## Books (every live book page, generated from the site on each build)',
		'',
		'Books published by Spirit Media Publishing, each with its own page:',
		'',
	];
	for (const e of entries)
		out.push(
			`- ${e.url} — ${join(`${e.title}${e.author ? ` by ${e.author}` : ''}`)}${e.description}`.trimEnd(),
		);
	out.push('', END);
	return out.join('\n');
}

const usd = (cents) => `$${(cents / 100).toLocaleString('en-US')}`;
const words = (n) => n.toLocaleString('en-US');

/** "$15 for each 1,000 words up to 50,000 words ($750), then $5 ..." from a `rate` door of publishing-service-pricing.json. */
function rateText({ per, price_cents, up_to, after_cents, min_cents }) {
	const at = (w) => (Math.min(w, up_to) / per) * price_cents + (Math.max(0, w - up_to) / per) * after_cents;
	const head =
		after_cents === price_cents
			? `${usd(price_cents)} for each ${words(per)} words`
			: `${usd(price_cents)} for each ${words(per)} words up to ${words(up_to)}, then ${usd(after_cents)} for each extra ${words(per)}`;
	return `${head}; ${usd(min_cents)} minimum, no upper limit (40,000 words = ${usd(at(40000))}, 100,000 words = ${usd(at(100000))})`;
}

/** The services block: 12 reasons, rights, prices, shipping, how to start. */
export async function renderFacts(root = process.cwd()) {
	const un = register(); // the .ts data files import JSON without an import attribute (same as store-checkout.test.mjs)
	const { REASONS_2027, REASONS_HEADING, SHIPS_TO } = await import('../src/data/reasons-2027.ts');
	await un();
	const { doors } = readJson(root, 'src/data/publishing-service-pricing.json');
	const tr = readJson(root, 'src/data/translation-pricing.json').doors;
	for (const d of ['ebook', 'ebook-picture', 'audiobook-ai-voice', 'audiobook-human-voice'])
		if (!doors[d]?.approved) throw new Error(`llms-books: price door "${d}" is not approved`);
	const from = Math.min(...Object.values(tr).flatMap((d) => d.bands.map((b) => b.price)));
	const e = doors.ebook;
	const kids = readJson(root, 'src/data/childrens-book-packages.json');
	const nb = readJson(root, 'src/data/new-book-packages.json');
	const longest = Math.max(...nb.sizes.map((s) => s.words_max));
	const ebook = e.bands.map((b) => `${usd(b.price_cents)} up to ${words(b.max)} words`).join(', ');
	const site = 'https://spiritmediapublishing.com';
	return [
		FACTS_BEGIN,
		`## ${REASONS_HEADING}`,
		'',
		...REASONS_2027.map((r, i) => `${i + 1}. ${r}`),
		'',
		`Details: ${site}/publish-your-new-book/`,
		'',
		'## Rights and royalties',
		'',
		'- The author keeps the rights. Your book is always yours.',
		'- We invest half the cost to publish your book, and you invest the other half. Online royalties are shared 50/50. When you sell books yourself, you keep 100%.',
		'- An author who would rather keep 100% of the royalties pays the full cost of publishing.',
		"- Every book with 100% royalties is published in the author's own publishing accounts, using ISBNs assigned by Spirit Media Publishing. Only books on a 50/50 royalty split are published in Spirit Media Publishing's accounts.",
		'- With a new book, hardback and audiobook are extra.',
		'- A new book is published in about 5 months or less. Expedited publishing in 14 days is available by custom quote.',
		'',
		'## How we publish a new book',
		'',
		'- Step 1: The author emails us the manuscript.\n- Step 2: We send a free 20-point review, a full production plan and the publishing agreement.\n- Step 3: The author signs the publishing agreement.\n- Step 4: The author pays the deposit.\n- Step 5: We get started.',
		'',
		'## Publish a new book: prices',
		'',
		...nb.packages.map(
			(p) =>
				`- ${p.name}: ${nb.sizes.map((s) => `${s.name}, up to ${words(s.words_max)} words, ${usd(p.prices[s.id] * 100)}, ${usd(p.deposits[s.id] * 100)} deposit due to start`).join('; ')}. ${p.invest} ${p.royalties} ${p.accounts}`,
		),
		`- Longer than ${words(longest)} words: a quote after the free manuscript review. Hardback and audiobook cost extra. Expedited publishing in ${nb.expedited_days} days is available by custom quote. ${site}/publish-your-new-book/`,
		'',
		"## Publish a children's book: prices",
		'',
		...kids.packages.map((p) => `- ${p.name}: ${usd(p.price * 100)}. ${usd(p.deposit * 100)} deposit due to start. ${p.invest} ${p.royalties} ${p.accounts}`),
		`- Early reader: usually fewer than ${words(kids.early_reader.words_under)} words, with ${kids.early_reader.illustrations} illustrations plus the cover.`,
		`- Chapter book: up to ${words(kids.chapter_book.words_max)} words, with ${kids.chapter_book.sketches} black-and-white sketches plus the cover design.`,
		`- Paperback and eBook, in about ${kids.months} months. Hardback and audiobook cost extra. Expedited publishing in ${kids.expedited_days} days is available by custom quote. ${site}/publish-your-childrens-book/`,
		'',
		'## Services for a finished book: prices',
		'',
		`- Translation: your published book translated and published in up to 80 languages, from ${usd(from * 100)} per book, per language, by word count, with an instant quote on the page. ${site}/translate-your-book/`,
		`- eBook: ${ebook}, plus ${usd(e.over.price_cents)} for each extra ${words(e.over.per)} words; picture book ${usd(doors['ebook-picture'].bands[0].price_cents)}. Sold on The Believer's Library, Amazon Kindle and other eBook stores. ${site}/additional-formats/`,
		`- Audiobook read by a computer voice the author chooses: ${rateText(doors['audiobook-ai-voice'].rate)}. Sold on The Believer's Library and other stores that accept computer-read audiobooks. Audible does not. ${site}/additional-formats/`,
		`- Audiobook read by a human narrator: ${rateText(doors['audiobook-human-voice'].rate)}. Sold on The Believer's Library, Audible, Spotify, Apple Books and more, through Voices by INaudio. ${site}/additional-formats/`,
		'',
		'## Shipping',
		'',
		`- We ship to ${SHIPS_TO} countries! Standard shipping is free; expedited delivery is available at checkout.`,
		'',
		'## How to start',
		'',
		`- Publish a new book: email us your manuscript from ${site}/publish-your-new-book/ for a free 20-point review by our editors. If it is not finished yet, Angel Writing can help: ${site}/christian-ghostwriting/`,
		`- Translate a published book: choose the languages and word count at ${site}/translate-your-book/ and see the price at once.`,
		`- Turn a finished book into an eBook, an audiobook or both: choose the format at ${site}/additional-formats/`,
		`- Read the Father's Heart Bible™ in Divine Voice™ Color, free: https://fathersheartbible.com/`,
		`- 2027 The Year of Our Father, and the Worship Leaders of the Day: ${site}/2027-the-year-of-our-father/`,
		`- Anything else: ${site}/contact/ or phone 1-888-800-3744`,
		'',
		FACTS_END,
	].join('\n');
}

// Replace the block in `text`, or insert it before `anchor` the first time.
export function apply(text, block, begin = BEGIN, end = END, anchor = '\n## Contact') {
	const a = text.indexOf(begin);
	const b = text.indexOf(end);
	if (a !== -1 && b > a) return text.slice(0, a) + block + text.slice(b + end.length);
	const c = text.indexOf(anchor);
	if (c === -1) throw new Error(`llms-books: no "${anchor.trim()}" anchor to insert the block`);
	return `${text.slice(0, c + 1)}${block}\n\n${text.slice(c + 1)}`;
}

/** The live /books/ URLs missing from an llms text (the test's assertion, exported so it can be proven to fail). */
export function missing(text, slugs) {
	return slugs.filter((s) => !text.includes(`- /books/${s}/ — `));
}

const FACTS_ANCHOR = { 'llms.txt': '\n## What we do', 'llms-full.txt': '\n## About Spirit Media Publishing' };
export async function generate(root = process.cwd()) {
	const entries = collect(root);
	const block = render(entries);
	const facts = await renderFacts(root);
	const res = {};
	for (const name of FILES) {
		const f = path.resolve(root, 'public', name);
		const cur = fs.readFileSync(f, 'utf8');
		const next = apply(apply(cur, block), facts, FACTS_BEGIN, FACTS_END, FACTS_ANCHOR[name]);
		if (next !== cur) fs.writeFileSync(f, next);
		res[name] = entries.length;
	}
	return res;
}

if (import.meta.url === `file://${process.argv[1]}`) console.log('llms-books', await generate());
