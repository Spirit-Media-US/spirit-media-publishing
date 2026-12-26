// Failure paths of the nightly TBL review sync (M12). A local stand-in plays TBL's pages and its read functions, and the
// result goes to a throwaway file: nothing here reaches TBL or touches src/data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import pagesLive from '../src/data/books/pages-live.json' with { type: 'json' };

const SCRIPT = new URL('./tbl-reviews-sync.mjs', import.meta.url).pathname;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbl-reviews-'));
const RIAB = 'raised-in-a-barn';
const BOOK = 'clowning-from-the-heart';

/** status(slug) -> HTTP status of that book's TBL page; rpcStatus -> status of every read function */
async function run(name, { status, rpcStatus = 200, prev, args = [] }) {
	const srv = http.createServer((req, res) => {
		if (req.url.startsWith('/books/')) {
			res.statusCode = status(req.url.slice(7));
			return res.end();
		}
		res.statusCode = rpcStatus;
		res.end('[]');
	});
	await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
	const base = `http://127.0.0.1:${srv.address().port}`;
	const out = path.join(dir, `${name}.json`);
	if (prev) fs.writeFileSync(out, prev);
	const env = { ...process.env, TBL_SITE: base, TBL_REVIEWS_OUT: out, SUPABASE_FHB_URL: base, SUPABASE_FHB_ANON_KEY: 'x' };
	const r = await new Promise((ok) =>
		execFile('node', [SCRIPT, '--strict', ...args], { env }, (err, so, se) => ok({ code: err ? err.code : 0, log: so + se })),
	);
	srv.close();
	return { ...r, text: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null };
}
const all = await run('all', { status: () => 200 });

test('every SMP page with a TBL page gets an entry', () => {
	assert.equal(all.code, 0, all.log);
	assert.ok(Object.keys(JSON.parse(all.text)).length >= pagesLive.slugs.length - 5, all.log);
});
test('a book hidden on TBL (404) drops out by itself; Raised in a Barn stays, without TBL links', async () => {
	const r = await run('hidden', { status: (s) => (s === BOOK || s === RIAB ? 404 : 200), prev: all.text });
	assert.equal(r.code, 0, r.log);
	const d = JSON.parse(r.text);
	assert.equal(d[BOOK], undefined);
	assert.equal(d[RIAB].tbl_page, false);
	assert.equal(Object.keys(d).length, Object.keys(JSON.parse(all.text)).length - 1);
});
test('TBL pages or read functions failing: exit 1 and the last good file is kept byte for byte', async () => {
	const down = await run('down', { status: () => 503, prev: all.text });
	assert.equal(down.code, 1, down.log);
	assert.equal(down.text, all.text);
	const rpc = await run('rpc', { status: () => 200, rpcStatus: 500, prev: all.text });
	assert.equal(rpc.code, 1, rpc.log);
	assert.equal(rpc.text, all.text);
});
test('404 for every book at once is treated as a TBL fault, not a mass hide; --allow-drop lets a real one through', async () => {
	const r = await run('mass', { status: () => 404, prev: all.text });
	assert.equal(r.code, 1, r.log);
	assert.equal(r.text, all.text);
	const ok = await run('mass-ok', { status: () => 404, prev: all.text, args: ['--allow-drop'] });
	assert.equal(ok.code, 0, ok.log);
	assert.deepEqual(Object.keys(JSON.parse(ok.text)), [RIAB]);
});
test('the site-wide security header lets the review form reach TBL (it did not until 2026-12-26: every send failed)', () => {
	const h = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
	const site = h.slice(h.indexOf('/*\n'), h.indexOf('\n/_astro/*'));
	assert.match(site, /connect-src [^;\n]*https:\/\/thebelieverslibrary\.com[ ;]/);
});
test('the site-wide security header lets the bot check load, as one exact host in script-src and frame-src only', () => {
	const h = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
	const csp = h.slice(h.indexOf('/*\n'), h.indexOf('\n/_astro/*')).match(/Content-Security-Policy: (.*)/)[1];
	const having = csp.split(';').filter((d) => / https:\/\/challenges\.cloudflare\.com( |$)/.test(d));
	assert.deepEqual(having.map((d) => d.trim().split(' ')[0]), ['script-src', 'frame-src']);
	assert.doesNotMatch(csp, /\*\.cloudflare\.com/);
});
