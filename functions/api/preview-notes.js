// Cloudflare Pages Function — preview Comment button API (pmbuilder 2026-12-31).
// BUILD-CHECK: tool-inventory.py "comment preview pin annotate" (2026-12-31); ls functions/api: author-survey,
//   partnership-survey, yoof-claim, yoof-claim-admin, yoof-nomination — none stores notes on a page.
// NEAREST: functions/api/yoof-claim-admin.js (hashed-key admin route over a KV store).
// NOT-REUSED-BECAUSE: that route manages claim records (personal data, KV, state machine); notes need read-after-write
//   storage (D1) and a different gate (preview hosts only). Its hashed-key pattern is reused in _lib/preview-notes.js.
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
//
// Logic + gate: functions/_lib/preview-notes.js. Button script: functions/_lib/preview-notes-ui.js.
// Routes (all 404 unless the gate holds: preview host + preview bindings):
//   GET  /api/preview-notes?asset=js                 -> the button script (no secret in it; inert without the link key)
//   GET  /api/preview-notes?path=/x/&state=open      -> notes (header x-preview-notes-key required)
//   POST /api/preview-notes {action:'add', path, heading, clicked, selector, ox, oy, xpct, ypx, vw, vh, note}
//   POST /api/preview-notes {action:'done'|'reopen', id}
// Wrong or missing key = 403, nothing read or written.

import { addNote, keyOk, listNotes, notesEnabled, setState } from '../_lib/preview-notes.js';
import { PREVIEW_NOTES_UI } from '../_lib/preview-notes-ui.js';

const H = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj), {
		status,
		headers: { ...H, 'Content-Type': 'application/json' },
	});
const notFound = () => new Response('Not found', { status: 404, headers: H });

export async function onRequestGet({ request, env }) {
	const url = new URL(request.url);
	if (!notesEnabled(env, url.hostname)) return notFound();
	if (url.searchParams.get('asset') === 'js')
		return new Response(PREVIEW_NOTES_UI, {
			headers: { ...H, 'Content-Type': 'application/javascript; charset=utf-8' },
		});
	if (!(await keyOk(env, request.headers.get('x-preview-notes-key'))))
		return json({ ok: false, error: 'Forbidden.' }, 403);
	const notes = await listNotes(env.PREVIEW_NOTES_DB, {
		path: url.searchParams.get('path') || '',
		state: url.searchParams.get('state') || '',
	});
	return json({ ok: true, notes });
}

export async function onRequestPost({ request, env }) {
	const url = new URL(request.url);
	if (!notesEnabled(env, url.hostname)) return notFound();
	if (!(await keyOk(env, request.headers.get('x-preview-notes-key'))))
		return json({ ok: false, error: 'Forbidden.' }, 403);
	let p;
	try {
		p = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const db = env.PREVIEW_NOTES_DB;
	const action = String(p?.action || '');
	let r;
	if (action === 'add') r = await addNote(db, p, url.hostname);
	else if (action === 'done') r = await setState(db, p.id, 'done');
	else if (action === 'reopen') r = await setState(db, p.id, 'open');
	else return json({ ok: false, error: 'Unknown action.' }, 400);
	return r.error ? json({ ok: false, error: r.error }, 400) : json({ ok: true, ...r });
}
