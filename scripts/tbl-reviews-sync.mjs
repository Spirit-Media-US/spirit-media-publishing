// tbl-book-reviews M6/M7 SMP part (Kevin 2026-12-08 L4279: "raisedinabarn.org, spiritmediapublishing.com etc ... reviews
// need to show and be collection be offered on each"; Q4 "all ye": a static site rebuilds nightly for review data).
// Writes src/data/books/tbl-reviews.json from TBL's PUBLIC read functions (anon, published reviews only; migrations
// 0057 + 0089): per book, the rating summary, the top 5 written reviews and the Praise list. Reader email addresses are
// never in these functions. TBL unreachable -> the committed file is kept and the script says so (exit 0), so a TBL
// outage never breaks an SMP build; --strict exits 1 instead (the nightly job uses it).
// BUILD-CHECK: searched SMP scripts/ + src/lib (customerReviews.ts = Google Customer Reviews merchant opt-in, not book
//   reviews) and bin/ (tool-inventory "review sync tbl"): nothing reads TBL reviews into SMP.
// NEAREST: projects/raised-in-a-barn/site/build_site.py tbl_reviews()/tbl_praise_overlay() (same reads, Python, RIAB only)
// NOT-REUSED-BECAUSE: that is the RIAB static builder (Python, one site); SMP builds with Astro from src/data JSON,
//   so its build needs the data as a JSON file in this repo.
// APPROVED-BY: kevin 2026-12-08 L4279 + Q4 "all ye" (decisions/kevin-decisions.md); deploy directive 2026-12-15T09:46Z.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import doNotPublish from '../src/data/books/do-not-publish.json' with { type: 'json' };
import pagesLive from '../src/data/books/pages-live.json' with { type: 'json' };
import { dnpMatcher } from '../src/lib/do-not-publish.mjs';

// TBL_REVIEWS_OUT / TBL_SITE: used by scripts/tbl-reviews-sync.test.mjs only (a throwaway file + a local stand-in for TBL)
const OUT = process.env.TBL_REVIEWS_OUT || new URL('../src/data/books/tbl-reviews.json', import.meta.url);
const TBL_SITE = process.env.TBL_SITE || 'https://thebelieverslibrary.com';
const TBL_COMMUNITY = 'fc6e9f33-481a-481e-811f-c6a58e6d16ce'; // public.communities slug=tbl
// M12 (Kevin 2026-12-08 L4284 "C = RIAB pilot then every TBL book"): no hand list. A book gets the block when SMP has a
// page for it (pages-live.json, minus do-not-publish) AND TBL answers 200 for /books/<same slug> (TBL keys an SMP title by
// its SMP slug). TBL hides a book = its page is 404 = it drops out of the file on the next run, block and all.
// KEEP = the one book that stays while hidden on TBL: Raised in a Barn, live on SMP since 12-16 (hidden on TBL, L4860).
const KEEP = new Set(['raised-in-a-barn']);
const isDoNotPublish = dnpMatcher(doNotPublish);
const BOOKS = [...new Set([...KEEP, ...pagesLive.slugs])].filter((slug) => !isDoNotPublish({ slug, title: '' })).sort();
// A TBL fault that answers 404 for many books must not wipe their blocks: more than this many leaving in one run = exit 1,
// file kept. A real mass hide is let through by hand with --allow-drop.
const MAX_DROP = 10;
// M7 second book (deploy 2026-12-23 14:38Z; RIAB is hidden on TBL): listed now, but SWITCHED OFF until its Praise rows
// exist on TBL. A book in this set gets NO entry (so nothing at all shows on its SMP page) while its praise list is empty.
// Loading MMFI's rows waits on Kevin item 217 (endorsements public before the 2027-01-07 release + SMP ship).
const PRAISE_GATED = new Set(['make-me-feel-important']);
const STRICT = process.argv.includes('--strict');

function env() {
	const e = { url: process.env.SUPABASE_FHB_URL, key: process.env.SUPABASE_FHB_ANON_KEY };
	if (e.url && e.key) return e;
	try {
		for (const l of fs.readFileSync('/srv/sites/community/.dev.vars', 'utf8').split('\n')) {
			const m = l.match(/^\s*(SUPABASE_FHB_URL|SUPABASE_FHB_ANON_KEY)=['"]?([^'"\n]+)/);
			if (m) e[m[1] === 'SUPABASE_FHB_URL' ? 'url' : 'key'] = m[2];
		}
	} catch {}
	return e;
}

// one retry: a nightly run makes several hundred small reads, and one dropped connection must not lose the night
async function get(url, init) {
	for (let last = false; ; last = true) {
		try {
			const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
			if (r.status < 500 || last) return r;
		} catch (err) {
			if (last) throw err;
		}
		await new Promise((ok) => setTimeout(ok, 1000));
	}
}

async function rpc(e, fn, args) {
	const r = await get(`${e.url}/rest/v1/rpc/${fn}`, {
		method: 'POST',
		headers: { apikey: e.key, Authorization: `Bearer ${e.key}`, 'content-type': 'application/json' },
		body: JSON.stringify(args),
	});
	if (!r.ok) throw new Error(`${fn} HTTP ${r.status}`);
	const j = await r.json();
	if (!Array.isArray(j)) throw new Error(`${fn}: not a list`);
	return j;
}

/** One book's entry, or null when it gets no block. Throws when TBL gives no clear answer. */
async function entry(e, key) {
	// Is the book's TBL page public? A hidden title 404s there: no block, except KEEP (the component then drops its links
	// to TBL but keeps the guest form; guest-review accepts rule-hidden books).
	const page = await get(`${TBL_SITE}/books/${key}`, { method: 'HEAD', redirect: 'manual' });
	if (![200, 404, 410].includes(page.status)) throw new Error(`TBL page ${key} HTTP ${page.status}`);
	if (page.status !== 200 && !KEEP.has(key)) return null;
	const [sum, revs, praise, outside] = await Promise.all([
		rpc(e, 'library_rating_summary', { p_community_id: TBL_COMMUNITY, p_keys: [key] }),
		rpc(e, 'library_book_reviews', { p_community_id: TBL_COMMUNITY, p_work_key: key, p_limit: 5 }),
		rpc(e, 'library_book_praise_list', { p_community_id: TBL_COMMUNITY, p_work_key: key }),
		// M8 (Kevin L4284 "A yed"): Amazon/Goodreads average + count + link, shown in their own box (community 0090)
		rpc(e, 'library_book_outside_ratings', { p_community_id: TBL_COMMUNITY, p_work_key: key }),
	]);
	if (PRAISE_GATED.has(key) && praise.length === 0) return null; // switched off until its Praise rows exist
	const s = sum[0] ?? {};
	return {
		tbl_page: page.status === 200,
		// library_rating_summary returns n_avg / n_ratings / n_reviews (live pg_proc 2026-12-23); the old avg/ratings/reviews
		// names were never there, so every count read as 0.
		avg: s.n_avg == null ? null : Number(s.n_avg),
		ratings: Number(s.n_ratings ?? 0),
		reviews: Number(s.n_reviews ?? 0),
		items: revs
			.filter((x) => (x.review ?? '').trim())
			.slice(0, 5)
			.map((x) => ({
				name: x.display_name || 'A reader',
				stars: x.stars,
				review: x.review,
				date: (x.updated_at ?? '').slice(0, 10),
				// M9 (0103): the staff/author reply under the review. Absent until 0103 is live or when none was posted.
				// On SMP a STAFF reply is signed "Spirit Media Publishing" (deploy 2026-12-23), whatever name TBL stored.
				...((x.reply ?? '').trim()
					? { reply: { name: x.reply_role === 'author' ? x.reply_name || 'The author' : 'Spirit Media Publishing', role: x.reply_role === 'author' ? 'author' : 'staff', text: x.reply.trim(), date: (x.reply_at ?? '').slice(0, 10) } }
					: {}),
			})),
		praise: praise.map((p) => ({ slug: p.slug, name: p.name, title: p.title, quote: p.quote })),
		outside: outside
			.filter((o) => Number(o.ratings_count) > 0)
			.map((o) => ({ source: o.source, avg: Number(o.avg_stars), count: Number(o.ratings_count), url: o.source_url })),
	};
}

async function main() {
	const e = env();
	if (!e.url || !e.key) throw new Error('TBL read settings not found');
	const got = {};
	const todo = [...BOOKS];
	// 6 books at a time
	await Promise.all(
		Array.from({ length: 6 }, async () => {
			for (let key = todo.shift(); key; key = todo.shift()) got[key] = await entry(e, key);
		}),
	);
	const out = Object.fromEntries(BOOKS.filter((k) => got[k]).map((k) => [k, got[k]]));
	const prev = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
	const gone = Object.keys(prev ? JSON.parse(prev) : {}).filter((k) => !out[k]);
	if (gone.length) console.log(`tbl-reviews-sync: ${gone.length} book(s) leave: ${gone.slice(0, 20).join(', ')}`);
	if (gone.length > MAX_DROP && !process.argv.includes('--allow-drop'))
		throw new Error(`${gone.length} books would lose their block in one run (limit ${MAX_DROP}; --allow-drop if real)`);
	const next = `${JSON.stringify(out, null, '\t')}\n`;
	if (next === prev) return console.log('tbl-reviews-sync: unchanged');
	fs.writeFileSync(OUT, next);
	console.log(`tbl-reviews-sync: wrote ${Object.keys(out).length} book(s)`);
	if (process.argv.includes('--commit')) commitToDev();
}

// --commit (nightly, deploy 2026-12-15 11:01Z option 2): the changed data file goes to SMP DEV only and ships with the
// next normal SMP deploy. Never merges to main, never stages anything but this one file. Any git failure exits 1.
function commitToDev() {
	const repo = new URL('..', import.meta.url).pathname;
	const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' }).toString().trim();
	if (git('branch', '--show-current') !== 'dev') throw new Error('not on dev; nothing committed');
	git('pull', '--ff-only', 'origin', 'dev');
	git('add', '--', 'src/data/books/tbl-reviews.json');
	git(
		'commit',
		'-m',
		'TBL reviews data: nightly refresh of src/data/books/tbl-reviews.json (tbl-book-reviews, Kevin Q4 "all ye")',
		'-m',
		'Approved-By: kevin-decisions 2026-12-08 "Did you consider raisedinabarn.org, spiritmediapublishing.com etc for example Van\'s book Raise in a Barn has presense on each so reviews need to show and be collection be offered on each."',
		'--',
		'src/data/books/tbl-reviews.json',
	);
	execFileSync('git', ['-C', repo, 'pushd', 'origin', 'dev'], { stdio: 'inherit' });
	console.log(`tbl-reviews-sync: committed + pushed to dev ${git('rev-parse', '--short', 'HEAD')}`);
}

main().catch((err) => {
	console.error(`tbl-reviews-sync: TBL unreadable (${err.message}) -- keeping the committed file`);
	process.exit(STRICT ? 1 : 0);
});
