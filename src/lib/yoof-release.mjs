// BUILD-TIME ONLY (fs): makes the built files around the 2027 pages match src/data/yoof-approved.mjs.
//   production, empty list : no 2027 page, and _redirects, _headers and the llms files as they were before the campaign
//   production, with pages : the temporary /2027... redirects go away; the llms files name the approved pages
//   preview                : the redirects go away, so a preview shows its pages
// Kept out of yoof.mjs because Cloudflare Functions import that file. Run from astro.config.mjs at astro:build:done.
import fs from 'node:fs';
import path from 'node:path';
import { BASE, isOpen, isPreview, monthDay, NOMINATE_PATH, shownHonorees } from './yoof.mjs';

const HONOREES = path.resolve('src/content/honorees');
/** { file, slug, date, name, hasWords } of every honoree file. */
export function readHonorees(dir = HONOREES) {
	return fs
		.readdirSync(dir)
		.filter((f) => f.endsWith('.md'))
		.map((file) => {
			const t = fs.readFileSync(path.join(dir, file), 'utf8');
			const get = (k) => t.match(new RegExp(`^${k}:\\s*"?([^"\\n]+?)"?\\s*$`, 'm'))?.[1];
			return { file, slug: get('slug'), date: get('date'), name: get('name'), hasWords: /^onBehalf:/m.test(t) };
		});
}

const REFLECTIONS = path.resolve('src/data/yoof-reflections.md');
/** { slug: { paragraphs, signature } } from the one file Kevin's words are pasted into; headings without words are left out. */
export function readReflections(text = fs.readFileSync(REFLECTIONS, 'utf8'), honorees = readHonorees()) {
	const out = {};
	const seen = new Set();
	for (const part of text.replace(/\r/g, '').split(/^## /m).slice(1)) {
		const [head, ...rest] = part.split('\n');
		const slug = head.trim();
		const stop = (why) => {
			throw new Error(`[yoof] src/data/yoof-reflections.md: "${slug}" ${why}`);
		};
		const page = honorees.find((h) => h.slug === slug);
		if (!page) stop('is not an honoree page');
		if (seen.has(slug)) stop('has two headings');
		seen.add(slug);
		const paragraphs = rest
			.join('\n')
			.split(/\n\s*\n/)
			.map((p) => p.replace(/\s+/g, ' ').trim())
			.filter(Boolean);
		if (!paragraphs.length) continue;
		if (page.hasWords) stop('already has words in its own file');
		out[slug] = { paragraphs, signature: 'Kevin White, Spirit Media Publishing' };
	}
	return out;
}

const DRAFTS = path.resolve('src/data/yoof-reflection-drafts.md');
/** { slug: { paragraphs, prompts, signature, draft: true } }: copy recommended to Kevin, for PREVIEWS ONLY. Any other build
 * gets {} before the file is even opened, so it builds as if the file did not exist. [Bracketed] paragraphs = prompts. */
export function readDrafts(env = {}, read = () => fs.readFileSync(DRAFTS, 'utf8')) {
	if (!isPreview(env)) return {};
	const out = {};
	for (const part of read().split(/^## /m).slice(1)) {
		const [slug, ...rest] = part.split('\n');
		const all = rest.join('\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
		const isPrompt = (p) => /^\[.*\]$/s.test(p);
		out[slug.trim()] = {
			paragraphs: all.filter((p) => !isPrompt(p)),
			prompts: all.filter(isPrompt),
			signature: 'Kevin White, Spirit Media Publishing',
			draft: true,
		};
	}
	return out;
}

const REDIRECT = /^\/2027-the-year-of-our-father(\/\*?)? \/publishing\/ 302\n/gm;
const HEADERS = /^# BEGIN 2027 .*\n[\s\S]*?^# END 2027 .*\n/gm;
const LLMS = ['llms.txt', 'llms-full.txt', 'studio/llms.txt', 'studio/llms-full.txt'];

export function applyRelease(dist, { env = {}, honorees = readHonorees(), approved, now } = {}) {
	const edit = (name, fn) => {
		const f = path.join(dist, name);
		if (fs.existsSync(f)) fs.writeFileSync(f, fn(fs.readFileSync(f, 'utf8')));
	};
	if (isPreview(env)) {
		edit('_redirects', (t) => t.replace(REDIRECT, ''));
		return 'preview';
	}
	if (!isOpen(env, approved)) {
		fs.rmSync(path.join(dist, BASE), { recursive: true, force: true });
		for (const f of ['_headers', 'studio/_headers']) edit(f, (t) => t.replace(HEADERS, ''));
		for (const f of LLMS) edit(f, (t) => t.replace(/^.*2027-the-year-of-our-father.*\n/gm, ''));
		return 'closed';
	}
	edit('_redirects', (t) => t.replace(REDIRECT, ''));
	const lines = shownHonorees(honorees, env, now, approved)
		.map((h) => `- ${BASE}${h.slug}/ — ${h.name}, honored ${monthDay(h.date)}, 2027\n`)
		.join('');
	for (const f of LLMS) edit(f, (t) => t.replace(/^.*2027-the-year-of-our-father.*\n/m, (l) => l + lines));
	return 'open';
}

/** Sitemap: the hub, the nomination form and the approved pages, and only on a production build that publishes them. */
export function inSitemap(url, { env = {}, honorees = readHonorees(), approved, now } = {}) {
	const p = new URL(url).pathname;
	if (!p.startsWith(BASE)) return true;
	if (!isOpen(env, approved)) return false;
	return (
		[BASE, NOMINATE_PATH].includes(p) ||
		shownHonorees(honorees, env, now, approved).some((h) => p === `${BASE}${h.slug}/`)
	);
}
