// Preview Comment button — shared logic (pmbuilder 2026-12-31).
// BUILD-CHECK: tool-inventory.py "comment preview pin annotate" (2026-12-31): nothing that stores notes on a page.
// NEAREST: functions/_lib/yoof-claims.js (KV store behind a hashed admin key) — same key pattern reused here.
// NOT-REUSED-BECAUSE: claims are personal records in KV; KV reads can be up to 60 s stale, so a reloaded page could
//   miss the note just saved. Notes need read-after-write, so they live in D1 (PREVIEW_NOTES_DB).
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
//
// THE GATE (fails closed, all three must hold, else the feature does not exist):
//   1. host is a PREVIEW alias (<x>.spirit-media-publishing.pages.dev), never the production alias or the real domain;
//   2. the PREVIEW environment's bindings are present (PREVIEW_NOTES_DB + PREVIEW_NOTES_KEY are set on the preview
//      environment ONLY, so a production deployment, even on its <hash>.pages.dev address, has neither);
//   3. reads and writes carry the private key (x-preview-notes-key), compared as digests.
// Notes are keyed by PAGE PATH (not preview address) so they survive a new preview.
// No email, no GHL record: notes go only to D1.

import { PROD_ALIAS } from './pagesdev-redirect.js';

const PREVIEW_SUFFIX = '.' + PROD_ALIAS; // .spirit-media-publishing.pages.dev

export function isPreviewHost(hostname) {
	const h = String(hostname || '').toLowerCase();
	return h.endsWith(PREVIEW_SUFFIX) && h !== PROD_ALIAS && h.length > PREVIEW_SUFFIX.length;
}

export function notesEnabled(env, hostname) {
	return Boolean(isPreviewHost(hostname) && env && env.PREVIEW_NOTES_DB && env.PREVIEW_NOTES_KEY);
}

export async function sha256(s) {
	const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
	return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function keyOk(env, given) {
	if (!given) return false;
	return (await sha256(given)) === (await sha256(env.PREVIEW_NOTES_KEY));
}

// Normalise a page path: no query/hash, leading slash, trailing slash for directory pages.
export function normPath(p) {
	let s = String(p || '/')
		.split('#')[0]
		.split('?')[0]
		.trim();
	if (!s.startsWith('/')) s = '/' + s;
	if (!/\.[a-z0-9]{2,5}$/i.test(s) && !s.endsWith('/')) s += '/';
	return s.slice(0, 300);
}

const cut = (v, n) => (v == null ? null : String(v).slice(0, n));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

export async function addNote(db, p, host) {
	const note = cut(p.note, 4000);
	if (!note || !note.trim()) return { error: 'Empty note.' };
	const now = new Date().toISOString();
	const r = await db
		.prepare(
			'INSERT INTO notes (path, heading, clicked, selector, ox, oy, xpct, ypx, vw, vh, note, state, created, host) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
		)
		.bind(
			normPath(p.path),
			cut(p.heading, 300),
			cut(p.clicked, 300),
			cut(p.selector, 600),
			num(p.ox),
			num(p.oy),
			num(p.xpct),
			num(p.ypx),
			num(p.vw),
			num(p.vh),
			note.trim(),
			'open',
			now,
			cut(host, 120),
		)
		.first();
	return { note: r };
}

export async function listNotes(db, { path, state } = {}) {
	const where = [];
	const args = [];
	if (path) {
		where.push('path = ?');
		args.push(normPath(path));
	}
	if (state === 'open' || state === 'done') {
		where.push('state = ?');
		args.push(state);
	}
	const sql =
		'SELECT * FROM notes' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id';
	const r = await db
		.prepare(sql)
		.bind(...args)
		.all();
	return r.results || [];
}

export async function setState(db, id, state) {
	if (state !== 'open' && state !== 'done') return { error: 'Bad state.' };
	const r = await db
		.prepare('UPDATE notes SET state = ?, done_at = ? WHERE id = ? RETURNING *')
		.bind(state, state === 'done' ? new Date().toISOString() : null, Number(id))
		.first();
	return r ? { note: r } : { error: 'No such note.' };
}
