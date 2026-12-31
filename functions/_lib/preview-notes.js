// Preview Comment button — shared logic (pmbuilder 2026-12-31).
// BUILD-CHECK: tool-inventory.py "comment preview pin annotate" (2026-12-31): nothing that stores notes on a page.
// NEAREST: functions/_lib/yoof-claims.js (KV store behind a hashed admin key) — same key pattern reused here.
// NOT-REUSED-BECAUSE: claims are personal records in KV; KV reads can be up to 60 s stale, so a reloaded page could
//   miss the note just saved. Notes need read-after-write, so they live in D1 (PREVIEW_NOTES_DB).
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
//
// ONE FILE, THREE REPOS (Kevin 2026-12-31 "the comment tool available on all pages in dev review"; brief
// claude-config/jobs/kevin-doc-20261231/briefs.md A). This file and preview-notes-ui.js are byte-identical in:
//   SMP functions/_lib/ (the original: change it HERE, then copy) · FHB functions/_lib/ · community src/lib/preview-notes/
//   (community serves both the FHB reader app and The Believer's Library).
//
// THE GATE (fails closed, all must hold, else the feature does not exist: 404, nothing injected):
//   1. host is a PREVIEW alias (<x>.<project>.pages.dev), never the production alias or a real domain;
//   2. the PREVIEW environment's bindings are present (PREVIEW_NOTES_DB + PREVIEW_NOTES_KEY are set on the preview
//      environment ONLY, so a production deployment, even on its <hash>.pages.dev address, has neither);
//   3. the browser opened Kevin's private link (cookie below), or a seat command sent the key (x-preview-notes-key).
//      Anyone else gets the page exactly as built, no script tag, and 404 from the API.
//
// PRIVATE LINK: /api/preview-notes?open=<key>&to=/page/ sets one cookie on <project>.pages.dev and goes to the page.
// pages.dev is on the public suffix list, so that cookie covers every preview of the project and no other project; open
// it once per project. HttpOnly: page scripts cannot read it. The cookie holds a digest, never the key itself.
// Notes are keyed by site + PAGE PATH (not preview address) so they survive a new preview. All sites share one D1.
// No email, no GHL record: notes go only to D1.

import { PREVIEW_NOTES_UI } from './preview-notes-ui.js';

// production alias -> site
const PROJECTS = {
	'spirit-media-publishing.pages.dev': 'smp',
	'fathersheartbible.pages.dev': 'fhb',
	'community-cm1.pages.dev': 'fhb-app',
};
const COOKIE = '__Secure-preview-notes';
const COOKIE_DAYS = 400; // the longest a browser keeps one
const API = '/api/preview-notes';

/** The project alias a PREVIEW host belongs to, or null (production alias, real domains, look-alikes). */
export function previewAlias(hostname) {
	const h = String(hostname || '').toLowerCase();
	for (const alias of Object.keys(PROJECTS))
		if (h.endsWith('.' + alias) && h.length > alias.length + 1) return alias;
	return null;
}

export function isPreviewHost(hostname) {
	return previewAlias(hostname) !== null;
}

export function notesEnabled(env, hostname) {
	return Boolean(isPreviewHost(hostname) && env && env.PREVIEW_NOTES_DB && env.PREVIEW_NOTES_KEY);
}

// The stored `host` is the preview address; a Believer's Library page is stored as "tbl:<address>" because the
// community project serves two sites and only the caller knows which one answered.
export const storedHost = (host, site) => (site === 'tbl' ? 'tbl:' : '') + host;
export function siteOf(stored) {
	const s = String(stored || '');
	return s.startsWith('tbl:') ? 'tbl' : PROJECTS[previewAlias(s)] || 'smp';
}

export async function sha256(s) {
	const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
	return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function keyOk(env, given) {
	if (!given) return false;
	return (await sha256(given)) === (await sha256(env.PREVIEW_NOTES_KEY));
}

const cookieValue = (env) => sha256('preview-notes-cookie:' + env.PREVIEW_NOTES_KEY);

/** True when this browser opened the private link. */
export async function viewerOk(env, request) {
	for (const c of (request.headers.get('cookie') || '').split(';')) {
		const [k, v] = c.trim().split('=');
		if (k === COOKIE && v && (await sha256(v)) === (await sha256(await cookieValue(env))))
			return true;
	}
	return false;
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

export async function listNotes(db, { path, state, site } = {}) {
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
	const rows = r.results || [];
	// "/" exists on every site: a page asks only for its own site's notes.
	return site ? rows.filter((n) => siteOf(n.host) === site) : rows;
}

export async function setState(db, id, state) {
	if (state !== 'open' && state !== 'done') return { error: 'Bad state.' };
	const r = await db
		.prepare('UPDATE notes SET state = ?, done_at = ? WHERE id = ? RETURNING *')
		.bind(state, state === 'done' ? new Date().toISOString() : null, Number(id))
		.first();
	return r ? { note: r } : { error: 'No such note.' };
}

const H = {
	'Cache-Control': 'no-store',
	'X-Robots-Tag': 'noindex, nofollow',
	'Referrer-Policy': 'no-referrer',
};
const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj), {
		status,
		headers: { ...H, 'Content-Type': 'application/json' },
	});
const notFound = () => new Response('Not found', { status: 404, headers: H });

async function openLink(url, env) {
	if (!(await keyOk(env, url.searchParams.get('open')))) return notFound();
	const to = url.searchParams.get('to') || '/';
	const alias = previewAlias(url.hostname);
	return new Response(null, {
		status: 302,
		headers: {
			...H,
			// Only a path on this same host: never another site.
			Location: /^\/(?![/\\])[^\s\\]*$/.test(to) ? to : '/',
			'Set-Cookie': `${COOKIE}=${await cookieValue(env)}; Domain=${alias}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`,
			// Pages this browser saved before the button existed must not come back from its cache.
			'Clear-Site-Data': '"cache"',
		},
	});
}

/** The whole API. `site`: 'tbl' when the community app is answering as The Believer's Library. */
export async function handlePreviewNotes(request, env, site) {
	const url = new URL(request.url);
	if (!notesEnabled(env, url.hostname)) return notFound();
	const get = request.method === 'GET';
	if (get && url.searchParams.has('open')) return openLink(url, env);
	if (
		!(await viewerOk(env, request)) &&
		!(await keyOk(env, request.headers.get('x-preview-notes-key')))
	)
		return notFound();
	const db = env.PREVIEW_NOTES_DB;
	const host = storedHost(url.hostname, site);
	if (get) {
		if (url.searchParams.get('asset') === 'js')
			return new Response(PREVIEW_NOTES_UI, {
				headers: { ...H, 'Content-Type': 'application/javascript; charset=utf-8' },
			});
		const path = url.searchParams.get('path') || '';
		const state = url.searchParams.get('state') || '';
		return json({
			ok: true,
			notes: await listNotes(db, { path, state, site: path ? siteOf(host) : '' }),
		});
	}
	if (request.method !== 'POST') return notFound();
	let p;
	try {
		p = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const action = String(p?.action || '');
	let r;
	if (action === 'add') r = await addNote(db, p, host);
	else if (action === 'done') r = await setState(db, p.id, 'done');
	else if (action === 'reopen') r = await setState(db, p.id, 'open');
	else return json({ ok: false, error: 'Unknown action.' }, 400);
	return r.error ? json({ ok: false, error: r.error }, 400) : json({ ok: true, ...r });
}

/**
 * Wraps a page response. `render(request)` produces it. Off the gate: exactly render(request), untouched.
 * On a preview every HTML page is no-store (a copy saved before the button existed must never be reused, 2026-12-31);
 * the one <script> tag is added only for a browser that opened the private link.
 */
export async function withPreviewNotes(request, env, render) {
	if (request.method !== 'GET' || !notesEnabled(env, new URL(request.url).hostname))
		return render(request);
	const viewer = await viewerOk(env, request);
	let req = request;
	if (viewer) {
		// A 304 has no page to add the button to: always ask for the full page.
		const h = new Headers(request.headers);
		h.delete('If-None-Match');
		h.delete('If-Modified-Since');
		req = new Request(request, { headers: h });
	}
	const res = await render(req);
	if (!(res.headers.get('content-type') || '').includes('text/html')) return res;
	const fresh = new Response(res.body, res);
	fresh.headers.set('Cache-Control', 'no-store');
	fresh.headers.delete('ETag');
	fresh.headers.delete('Last-Modified');
	if (!viewer) return fresh;
	return new HTMLRewriter()
		.on('body', {
			element(e) {
				e.append(`<script src="${API}?asset=js" defer></script>`, { html: true });
			},
		})
		.transform(fresh);
}
