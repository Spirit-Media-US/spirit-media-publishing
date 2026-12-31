// Preview Comment button gate (pmbuilder 2026-12-31): preview hosts + preview bindings only; production never.
// BUILD-CHECK: tests for the new functions/_lib/preview-notes.js; nearest scripts/pagesdev-redirect.test.mjs.
// NEAREST: scripts/pagesdev-redirect.test.mjs (tests the production-alias redirect, same host family).
// NOT-REUSED-BECAUSE: that file tests a different module; this one tests the notes gate + the dist check.
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
	handlePreviewNotes,
	isPreviewHost,
	normPath,
	notesEnabled,
	siteOf,
	storedHost,
	withPreviewNotes,
} from '../functions/_lib/preview-notes.js';
import { PREVIEW_NOTES_UI } from '../functions/_lib/preview-notes-ui.js';

const ENV = { PREVIEW_NOTES_DB: {}, PREVIEW_NOTES_KEY: 'k' };
test('preview aliases are preview hosts', () => {
	for (const h of ['dev', 'yoof-release', 'a1b2c3d4', 'x.y'])
		assert.equal(isPreviewHost(`${h}.spirit-media-publishing.pages.dev`), true, h);
});
test('production alias, real domain and look-alikes are not', () => {
	for (const h of [
		'spirit-media-publishing.pages.dev',
		'spiritmediapublishing.com',
		'www.spiritmediapublishing.com',
		'spirit-media-publishing.pages.dev.evil.com',
		'evilspirit-media-publishing.pages.dev',
		'.spirit-media-publishing.pages.dev',
		'',
	])
		assert.equal(isPreviewHost(h), false, h);
});
test('needs BOTH preview bindings (a production deployment has neither)', () => {
	const h = 'abc123.spirit-media-publishing.pages.dev';
	assert.equal(notesEnabled(ENV, h), true);
	assert.equal(notesEnabled({}, h), false);
	assert.equal(notesEnabled({ PREVIEW_NOTES_DB: {} }, h), false);
	assert.equal(notesEnabled({ PREVIEW_NOTES_KEY: 'k' }, h), false);
	assert.equal(notesEnabled(ENV, 'spiritmediapublishing.com'), false);
});
test('notes are keyed by page path, not address', () => {
	assert.equal(normPath('/2027-the-year-of-our-father/gloria?c=1#x'), '/2027-the-year-of-our-father/gloria/');
	assert.equal(normPath('2027-the-year-of-our-father/'), '/2027-the-year-of-our-father/');
	assert.equal(normPath('/a/file.html'), '/a/file.html');
});
test('button script parses and carries no key', () => {
	assert.doesNotThrow(() => new Function(PREVIEW_NOTES_UI));
	assert.doesNotMatch(PREVIEW_NOTES_UI, /PREVIEW_NOTES_KEY|x-preview-notes-key|localStorage/);
});

// ---- all sites (Kevin 2026-12-31): private link, cookie, who sees what ----
const PREVIEWS = [
	'dev.spirit-media-publishing.pages.dev',
	'dev.fathersheartbible.pages.dev',
	'tbl.community-cm1.pages.dev',
];
const PRODUCTION = [
	'spiritmediapublishing.com',
	'spirit-media-publishing.pages.dev',
	'fathersheartbible.com',
	'fathersheartbible.pages.dev',
	'community-cm1.pages.dev',
	'thebelieverslibrary.com',
	'join.fathersheartbible.com',
	'sign.spiritmediapublishing.com',
];
const KEY = 'test-key-0123456789';
const DB = {
	prepare() {
		throw new Error('the notes store was touched');
	},
};
const env = { PREVIEW_NOTES_DB: DB, PREVIEW_NOTES_KEY: KEY };
const req = (host, q = '', o = {}) => new Request(`https://${host}/api/preview-notes${q}`, o);
const cookieFrom = async (host) => {
	const r = await handlePreviewNotes(req(host, `?open=${KEY}&to=/a/`), env);
	return { r, cookie: r.headers.get('set-cookie').split(';')[0] };
};
const page = async (host, headers = {}) => {
	const seen = [];
	globalThis.HTMLRewriter = class {
		on() {
			return this;
		}
		transform(res) {
			return new Response('BUTTON', res);
		}
	};
	const r = await withPreviewNotes(new Request(`https://${host}/`, { headers }), env, async (rq) => {
		seen.push(rq);
		return new Response('page', { headers: { 'content-type': 'text/html', etag: 'x' } });
	});
	return { body: await r.text(), r, seen };
};

test('the private link sets one HttpOnly cookie for every preview of that project, without the key in it', async () => {
	for (const h of PREVIEWS) {
		const { r } = await cookieFrom(h);
		const c = r.headers.get('set-cookie');
		assert.equal(r.status, 302);
		assert.equal(r.headers.get('location'), '/a/');
		assert.match(c, new RegExp(`Domain=${h.slice(h.indexOf('.') + 1)};`));
		assert.match(c, /HttpOnly; Secure; SameSite=Lax/);
		assert.ok(!c.includes(KEY));
	}
});
test('the private link never sends the browser to another site', async () => {
	for (const to of ['//evil.com', 'https://evil.com', '/\\evil.com', 'evil', '/\tx'])
		assert.equal(
			(await handlePreviewNotes(req(PREVIEWS[0], `?open=${KEY}&to=${encodeURIComponent(to)}`), env)).headers.get(
				'location',
			),
			'/',
			to,
		);
});
test('no link, wrong link or wrong cookie: 404 everywhere and a page with no button', async () => {
	for (const h of PREVIEWS) {
		for (const q of ['', '?asset=js', '?path=/', '?open=wrong-key-123456', '?open='])
			assert.equal((await handlePreviewNotes(req(h, q), env)).status, 404, h + q);
		const bad = { cookie: '__Secure-preview-notes=nope', 'x-preview-notes-key': 'nope' };
		assert.equal((await handlePreviewNotes(req(h, '?path=/', { headers: bad }), env)).status, 404);
		const w = await handlePreviewNotes(req(h, '', { method: 'POST', body: '{"action":"add","note":"x"}' }), env);
		assert.equal(w.status, 404);
		assert.equal((await page(h)).body, 'page');
		assert.equal((await page(h, bad)).body, 'page');
	}
});
test('with the cookie: button script served, button on the page, page always fresh', async () => {
	const { cookie } = await cookieFrom(PREVIEWS[1]);
	const js = await handlePreviewNotes(req(PREVIEWS[1], '?asset=js', { headers: { cookie } }), env);
	assert.equal(js.status, 200);
	const p = await page('other-branch.fathersheartbible.pages.dev', { cookie, 'if-none-match': 'x' });
	assert.equal(p.body, 'BUTTON');
	assert.equal(p.r.headers.get('cache-control'), 'no-store');
	assert.equal(p.r.headers.get('etag'), null);
	assert.equal(p.seen[0].headers.get('if-none-match'), null);
});
test('production hosts: 404 and an untouched page, even with the key, the cookie and the bindings', async () => {
	const { cookie } = await cookieFrom(PREVIEWS[0]);
	const headers = { cookie, 'x-preview-notes-key': KEY };
	for (const h of PRODUCTION) {
		for (const q of ['', '?asset=js', '?path=/', `?open=${KEY}`])
			assert.equal((await handlePreviewNotes(req(h, q, { headers }), env)).status, 404, h + q);
		const p = await page(h, headers);
		assert.equal(p.body, 'page');
		assert.equal(p.r.headers.get('etag'), 'x');
	}
});
test('a page gets only its own site\'s notes', async () => {
	const rows = [
		{ id: 1, host: 'dev.spirit-media-publishing.pages.dev' },
		{ id: 2, host: 'dev.fathersheartbible.pages.dev' },
		{ id: 3, host: 'dev.community-cm1.pages.dev' },
		{ id: 4, host: storedHost('dev.community-cm1.pages.dev', 'tbl') },
	];
	assert.deepEqual(
		rows.map((r) => siteOf(r.host)),
		['smp', 'fhb', 'fhb-app', 'tbl'],
	);
	const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) };
	const e = { ...env, PREVIEW_NOTES_DB: db };
	const ids = async (h, site) => {
		const r = await handlePreviewNotes(req(h, '?path=/', { headers: { 'x-preview-notes-key': KEY } }), e, site);
		return (await r.json()).notes.map((n) => n.id);
	};
	assert.deepEqual(await ids(PREVIEWS[0]), [1]);
	assert.deepEqual(await ids(PREVIEWS[1]), [2]);
	assert.deepEqual(await ids(PREVIEWS[2]), [3]);
	assert.deepEqual(await ids(PREVIEWS[2], 'tbl'), [4]);
});
test('production build output never contains the button', { skip: !existsSync('dist') }, () => {
	let hits = '';
	try {
		hits = execSync("grep -rlE 'preview-notes|smp-pn' dist --include=*.html --include=*.js", { encoding: 'utf8' });
	} catch (e) {
		hits = e.stdout || ''; // grep exit 1 = no match
	}
	assert.equal(hits.trim(), '', 'dist contains the preview button: ' + hits);
});
