// 2027 The Year of Our Father — "Share your own impact": readers' notes and one heart on each (2026-12-31).
// Used by functions/api/yoof-impact.js; section: src/components/yoof/honoree/ShareImpact.astro.
// BUILD-CHECK: read functions/api/yoof-nomination.js, yoof-claim-admin.js, preview-notes.js and their _lib files.
// NEAREST: functions/_lib/preview-notes.js (D1 storage + hashed-key admin) and yoof-claims.js (Turnstile, hashed IP limit).
// NOT-REUSED-BECAUSE: preview notes are private and keyed only for Kevin; claims are KV records of personal addresses.
//   This is public counts + public notes with an approval step. sha256 and verifyTurnstile are imported, not copied.
// APPROVED-BY: Kevin 2026-12-31 via brief claude-config/jobs/year-of-our-father/brief-share-20261231.md
//
// RULES
//  - A note is stored PENDING. The public read selects state = 'approved' only, and only first name, place and text.
//  - Counts are COUNT(*) of real rows. Nothing seeds them.
//  - A heart belongs to ONE approved note (Kevin note #69, 2026-12-31). Same votes table, no new column: its slug column holds
//    "<page>#story-<id>" (voteKey), kind = 'love'. 'like' and page-level rows are no longer written or read.
//  - One heart per visitor per note (primary key), at most VOTES_PER_IP per connection, so a family or a
//    church on one connection still counts, a script does not. IP and visitor id are stored only as salted hashes.
//  - Fails closed: without both bindings nothing is read or written.
//  - No email, no GHL record.

import { BASE, RESERVED_SLUGS } from '../../src/lib/yoof.mjs';
import { sha256 } from './yoof-claims.js';

export const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS votes (
		slug TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('like','love')), visitor TEXT NOT NULL,
		ip_hash TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY (slug, kind, visitor))`,
	'CREATE INDEX IF NOT EXISTS votes_ip ON votes (slug, kind, ip_hash)',
	`CREATE TABLE IF NOT EXISTS stories (
		id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, name TEXT NOT NULL, place TEXT NOT NULL,
		text TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
		created TEXT NOT NULL, decided TEXT)`,
	'CREATE INDEX IF NOT EXISTS stories_slug ON stories (slug, state, id)',
	'CREATE TABLE IF NOT EXISTS hits (k TEXT NOT NULL, hour TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (k, hour))',
];

export const VOTES_PER_IP = 5;
export const LIMIT_PER_HOUR = { vote: 60, story: 5 };
export const PUBLIC_STORIES_MAX = 200;
const STATES = ['pending', 'approved', 'rejected'];

export const impactEnabled = (env) =>
	Boolean(env?.YOOF_IMPACT_DB && env.YOOF_IMPACT_ADMIN_KEY && env.ASSETS);

export async function adminOk(env, given) {
	if (!given || !env.YOOF_IMPACT_ADMIN_KEY) return false;
	return (await sha256(given)) === (await sha256(env.YOOF_IMPACT_ADMIN_KEY));
}

/** A real honoree = a page this very deployment serves, so a future or invented honoree is refused. */
export async function realSlug(env, origin, slug) {
	if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80)
		return false;
	if (RESERVED_SLUGS.includes(slug)) return false;
	const r = await env.ASSETS.fetch(new URL(`${BASE}${slug}/`, origin).href);
	return r.status === 200;
}

/** Salted hash of the connection; an IPv6 household is its /64. Empty when there is no address. */
export async function ipHash(env, ip) {
	if (!ip) return '';
	const net = ip.includes(':') ? ipv6Net(ip) : ip;
	return (await sha256(`yoof-impact-ip|${env.YOOF_IMPACT_ADMIN_KEY}|${net}`)).slice(0, 32);
}
function ipv6Net(ip) {
	const [head, tail] = ip.toLowerCase().split('::');
	const a = head ? head.split(':') : [];
	const b = tail ? tail.split(':') : [];
	const gap = tail === undefined ? 0 : Math.max(0, 8 - a.length - b.length);
	return [...a, ...Array(gap).fill('0'), ...b]
		.slice(0, 4)
		.map((x) => x.replace(/^0+(?=.)/, ''))
		.join(':');
}

/** Counts this request and says whether it may go on. `kind` = vote | story. */
export async function rateOk(db, kind, hash) {
	const hour = new Date().toISOString().slice(0, 13);
	const r = await db
		.prepare(
			'INSERT INTO hits (k, hour, n) VALUES (?, ?, 1) ON CONFLICT (k, hour) DO UPDATE SET n = n + 1 RETURNING n',
		)
		.bind(`${kind}:${hash}`, hour)
		.first();
	if (r.n === 1) await db.prepare('DELETE FROM hits WHERE hour < ?').bind(hour).run();
	return r.n <= LIMIT_PER_HOUR[kind];
}

const voteKey = (slug, id) => `${slug}#story-${id}`;
const loves = async (db, key) =>
	(
		await db
			.prepare("SELECT COUNT(*) AS n FROM votes WHERE slug = ? AND kind = 'love'")
			.bind(key)
			.first()
	).n;

/** One heart on one APPROVED note of this page: on = give it, off = take it back. */
export async function vote(env, { slug, id, on, visitor, hash }) {
	const db = env.YOOF_IMPACT_DB;
	if (typeof visitor !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(visitor))
		return { error: 'Invalid request.', status: 400 };
	const note =
		Number.isInteger(id) &&
		(await db
			.prepare("SELECT 1 AS x FROM stories WHERE id = ? AND slug = ? AND state = 'approved'")
			.bind(id, slug)
			.first());
	if (!note) return { error: 'No such note.', status: 404 };
	const key = voteKey(slug, id);
	const v = (await sha256(`${env.YOOF_IMPACT_ADMIN_KEY}|${key}|${visitor}`)).slice(0, 32);
	if (!on) {
		await db
			.prepare("DELETE FROM votes WHERE slug = ? AND kind = 'love' AND visitor = ?")
			.bind(key, v)
			.run();
		return { loves: await loves(db, key) };
	}
	await db
		.prepare(
			`INSERT OR IGNORE INTO votes (slug, kind, visitor, ip_hash, created) SELECT ?, 'love', ?, ?, ?
			 WHERE (SELECT COUNT(*) FROM votes WHERE slug = ? AND kind = 'love' AND ip_hash = ?) < ?`,
		)
		.bind(key, v, hash, new Date().toISOString(), key, hash, VOTES_PER_IP)
		.run();
	const mine = await db
		.prepare("SELECT 1 AS x FROM votes WHERE slug = ? AND kind = 'love' AND visitor = ?")
		.bind(key, v)
		.first();
	if (!mine) return { error: 'Already counted from this connection. Thank you.', status: 429 };
	return { loves: await loves(db, key) };
}

// Control and text-direction characters are dropped; line breaks stay in the note only.
const tidy = (v, keepLines) =>
	String(v ?? '')
		.normalize('NFC')
		.replace(/\r\n?/g, '\n')
		.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, (c) => (c === '\n' ? c : ''))
		.replace(keepLines ? /\n{3,}/g : /\s+/g, keepLines ? '\n\n' : ' ')
		.trim();
const LINK =
	/:\/\/|\bwww\.|\S@\S+\.\S|\b[a-z0-9-]+\.(?:com|org|net|info|biz|io|co|us|uk|me|tv|ly|gl|app|dev|shop|store|site|online|xyz|top|club|link|live|church|ru|cn|be)\b/iu;

/** Returns { values } or { error }. Pure. */
export function validateStory(p) {
	const values = {
		text: tidy(p?.text, true),
		name: tidy(p?.name, false),
		place: tidy(p?.place, false),
	};
	if (!values.text) return { error: 'Please write your note.' };
	if (values.text.length > 600) return { error: 'Your note is too long (max 600 characters).' };
	if (!values.name) return { error: 'Please add your first name.' };
	if (values.name.length > 40) return { error: 'First name is too long (max 40 characters).' };
	if (values.place.length > 80)
		return { error: 'City or country is too long (max 80 characters).' };
	if (Object.values(values).some((v) => LINK.test(v.normalize('NFKC'))))
		return { error: 'Please leave out links and email addresses.' };
	if (p?.consent !== true) return { error: 'Please tick the box so we may show your note here.' };
	return { values };
}

export async function addStory(db, slug, v) {
	await db
		.prepare(
			"INSERT INTO stories (slug, name, place, text, state, created) VALUES (?, ?, ?, ?, 'pending', ?)",
		)
		.bind(slug, v.name, v.place, v.text, new Date().toISOString())
		.run();
}

/** The ONLY public read of notes. */
export async function approvedStories(db, slug) {
	const r = await db
		.prepare(
			`SELECT id, name, place, text,
				(SELECT COUNT(*) FROM votes v WHERE v.slug = s.slug || '#story-' || s.id AND v.kind = 'love') AS loves
			 FROM stories s WHERE slug = ? AND state = 'approved' ORDER BY id DESC LIMIT ?`,
		)
		.bind(slug, PUBLIC_STORIES_MAX)
		.all();
	return r.results || [];
}

/** Admin only. state = pending | approved | rejected | '' (all). */
export async function listStories(db, state) {
	const s = STATES.includes(state) ? state : '';
	const r = await db
		.prepare("SELECT * FROM stories WHERE (? = '' OR state = ?) ORDER BY id")
		.bind(s, s)
		.all();
	return r.results || [];
}

export async function decide(db, id, state) {
	if (!Number.isInteger(id)) return { error: 'No such note.', status: 404 };
	const story = await db
		.prepare('UPDATE stories SET state = ?, decided = ? WHERE id = ? RETURNING *')
		.bind(state, new Date().toISOString(), id)
		.first();
	return story ? { story } : { error: 'No such note.', status: 404 };
}
