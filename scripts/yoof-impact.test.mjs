// "Share your own impact" API (2026-12-31): the real route code over a real SQL engine (node:sqlite behind D1's shape).
// BUILD-CHECK: tests for the new functions/api/yoof-impact.js; nearest scripts/yoof-claim.test.mjs.
// NEAREST: scripts/yoof-claim.test.mjs (mocked KV + Turnstile for the claim route).
// NOT-REUSED-BECAUSE: that file tests a different route over KV; this one needs SQL.
// APPROVED-BY: Kevin 2026-12-31 via brief claude-config/jobs/year-of-our-father/brief-share-20261231.md
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SCHEMA, VOTES_PER_IP } from '../functions/_lib/yoof-impact.js';
import { onRequestGet, onRequestPost } from '../functions/api/yoof-impact.js';

const ORIGIN = 'https://x.spirit-media-publishing.pages.dev';
const KEY = 'test-admin-key';
const LIVE = ['gloria-gaither', 'cory-asbury'];
const me = 'visitor-aaaaaaaaaaaa';

function d1() {
	const db = new DatabaseSync(':memory:');
	for (const s of SCHEMA) db.exec(s);
	return {
		prepare(sql) {
			let args = [];
			const st = db.prepare(sql);
			const o = {
				bind: (...a) => {
					args = a;
					return o;
				},
				first: async () => st.get(...args) ?? null,
				all: async () => ({ results: st.all(...args) }),
				run: async () => st.run(...args),
			};
			return o;
		},
	};
}
const newEnv = (over = {}) => ({
	YOOF_IMPACT_DB: d1(),
	YOOF_IMPACT_ADMIN_KEY: KEY,
	TURNSTILE_SECRET_KEY: 'ts',
	ASSETS: {
		fetch: async (u) => {
			const m = new URL(u).pathname.match(/^\/2027-the-year-of-our-father\/([^/]+)\/$/);
			return new Response('', { status: m && [...LIVE, 'nominate'].includes(m[1]) ? 200 : 404 });
		},
	},
	...over,
});
globalThis.fetch = async (u, o) => {
	assert.match(String(u), /turnstile\/v0\/siteverify$/);
	return Response.json({ success: o.body.get('response') === 'good' });
};
const get = async (env, slug = 'gloria-gaither') => {
	const r = await onRequestGet({ env, request: new Request(`${ORIGIN}/api/yoof-impact?slug=${slug}`) });
	const raw = await r.text();
	return { status: r.status, raw, ...JSON.parse(raw) };
};
const post = async (env, body, { key, ip = '203.0.113.5', origin = ORIGIN } = {}) => {
	const headers = { 'Content-Type': 'application/json', origin };
	if (ip) headers['cf-connecting-ip'] = ip;
	if (key) headers['x-yoof-impact-key'] = key;
	const r = await onRequestPost({
		env,
		request: new Request(`${ORIGIN}/api/yoof-impact`, { method: 'POST', headers, body: JSON.stringify(body) }),
	});
	return { status: r.status, ...(await r.json()) };
};
const note = (over = {}) => ({
	action: 'story',
	slug: 'gloria-gaither',
	text: 'Test note',
	name: 'Test',
	place: '',
	consent: true,
	turnstile: 'good',
	...over,
});
// A heart sits on ONE approved note (Kevin note #69, 2026-12-31), never on the page.
const press = (action, over = {}) => ({ action, slug: 'gloria-gaither', story: 1, visitor: me, ...over });
const withNotes = async (n = 1) => {
	const env = newEnv();
	for (let id = 1; id <= n; id++) {
		await post(env, note());
		await post(env, { action: 'approve', id }, { key: KEY });
	}
	return env;
};

test('pending is never public, approve shows it, reject hides it', async () => {
	const env = newEnv();
	assert.equal((await post(env, note({ text: 'SECRETPENDING' }))).status, 200);
	let g = await get(env);
	assert.deepEqual(g.stories, []);
	assert.doesNotMatch(g.raw, /SECRETPENDING/);
	const { stories } = await post(env, { action: 'list', state: 'pending' }, { key: KEY });
	assert.equal(stories.length, 1);
	const id = stories[0].id;
	assert.equal((await post(env, { action: 'approve', id }, { key: KEY })).story.state, 'approved');
	g = await get(env);
	assert.deepEqual(g.stories, [{ id: 1, name: 'Test', place: '', text: 'SECRETPENDING', loves: 0 }]);
	assert.deepEqual((await get(env, 'cory-asbury')).stories, []);
	assert.equal((await post(env, { action: 'reject', id }, { key: KEY })).story.state, 'rejected');
	assert.doesNotMatch((await get(env)).raw, /SECRETPENDING/);
	assert.equal((await post(env, { action: 'approve', id: 999 }, { key: KEY })).status, 404);
});
test('newest first', async () => {
	const env = newEnv();
	for (const text of ['one', 'two']) await post(env, note({ text }));
	for (const id of [1, 2]) await post(env, { action: 'approve', id }, { key: KEY });
	assert.deepEqual((await get(env)).stories.map((s) => s.text), ['two', 'one']);
});
test('wrong or missing key is 403 and changes nothing', async () => {
	const env = newEnv();
	await post(env, note());
	for (const key of [undefined, 'wrong'])
		for (const b of [{ action: 'list' }, { action: 'approve', id: 1 }, { action: 'reject', id: 1 }]) {
			const r = await post(env, b, { key });
			assert.equal(r.status, 403);
			assert.equal(r.stories, undefined);
		}
	assert.equal((await post(env, { action: 'list' }, { key: KEY })).stories[0].state, 'pending');
});
test('refused notes are not stored', async () => {
	const env = newEnv();
	const bad = [
		{ turnstile: undefined },
		{ turnstile: 'bad' },
		{ consent: false },
		{ text: ' ' },
		{ name: '' },
		{ text: 'x'.repeat(601) },
		{ text: 'see https://a.example/x' },
		{ text: 'see www.a.example' },
		{ text: 'visit spam-site.com now' },
		{ text: 'write a@b.example' },
		{ place: 'spam.org' },
	];
	for (const b of bad) assert.equal((await post(env, note(b))).status, 400, JSON.stringify(b).slice(0, 60));
	assert.equal((await post(env, note({ website_hp: 'bot' }))).status, 200);
	assert.deepEqual((await post(env, { action: 'list' }, { key: KEY })).stories, []);
	assert.equal((await post(env, note({ text: 'He is good.I sing. "Abba"' }))).status, 200);
});
test('script tags leave as inert text', async () => {
	const env = newEnv();
	const text = '<script>alert(1)</script>';
	await post(env, note({ text }));
	await post(env, { action: 'approve', id: 1 }, { key: KEY });
	const g = await get(env);
	assert.doesNotMatch(g.raw, /</);
	assert.equal(g.stories[0].text, text);
});
test('a heart counts once per note, a second press takes it back, each note has its own', async () => {
	const env = await withNotes(2);
	const loves = async () => (await get(env)).stories.map((x) => [x.id, x.loves]);
	assert.deepEqual(await loves(), [[2, 0], [1, 0]]);
	assert.equal((await post(env, press('love'))).loves, 1);
	assert.equal((await post(env, press('love'))).loves, 1);
	assert.equal((await post(env, press('love', { visitor: 'someone-else-123456' }))).loves, 2);
	assert.deepEqual(await loves(), [[2, 0], [1, 2]]);
	assert.equal((await post(env, press('unlove'))).loves, 1);
	assert.equal((await post(env, press('unlove'))).loves, 1);
	assert.deepEqual(await loves(), [[2, 0], [1, 1]]);
});
test('no heart without an approved note of that page (note #69)', async () => {
	const env = await withNotes();
	await post(env, note()); // id 2, pending
	for (const over of [{ story: 2 }, { story: 99 }, { story: undefined }, { story: '1' }, { slug: 'cory-asbury' }])
		assert.equal((await post(env, press('love', over))).status, 404, JSON.stringify(over));
	assert.equal((await post(env, press('like'))).status, 400);
	assert.equal((await get(env)).stories[0].loves, 0);
});
test('one connection is capped (IPv6 by /64)', async () => {
	const env = await withNotes();
	const go = (i, ip) => post(env, press('love', { visitor: `visitor-number-${i}xx` }), { ip });
	for (let i = 0; i < VOTES_PER_IP; i++) assert.equal((await go(i, `2001:db8:1:2::${i + 1}`)).status, 200);
	assert.equal((await go(98, '2001:db8:1:2:9:9:9:9')).status, 429);
	assert.equal((await go(99, '2001:db8:1:3::1')).loves, VOTES_PER_IP + 1);
});
test('hourly limit on notes', async () => {
	const env = newEnv();
	for (let i = 0; i < 5; i++) assert.equal((await post(env, note())).status, 200);
	assert.equal((await post(env, note())).status, 429);
});
test('unknown and reserved slugs, other sites and unknown actions are refused', async () => {
	const env = newEnv();
	for (const slug of ['nobody', 'nominate', 'preview', '../index', '', undefined, 7]) {
		assert.equal((await post(env, press('love', { slug }))).status, 404, String(slug));
		assert.equal((await post(env, note({ slug }))).status, 404, String(slug));
	}
	assert.equal((await get(env, 'nobody')).status, 404);
	assert.equal((await post(env, press('love'), { origin: 'https://evil.example' })).status, 403);
	assert.equal((await post(env, press('constructor'))).status, 400);
	assert.equal((await post(env, press('love'), { ip: '' })).status, 400);
});
test('fails closed when a binding is missing or the database is down', async () => {
	for (const k of ['YOOF_IMPACT_DB', 'YOOF_IMPACT_ADMIN_KEY', 'ASSETS']) {
		const env = newEnv({ [k]: undefined });
		assert.equal((await get(env)).status, 503, k);
		assert.equal((await post(env, press('love'))).status, 503, k);
		assert.equal((await post(env, { action: 'list' }, { key: KEY })).status, 503, k);
	}
	const noTs = newEnv({ TURNSTILE_SECRET_KEY: undefined });
	assert.equal((await get(noTs)).form, false);
	assert.equal((await post(noTs, note())).status, 503);
	const down = newEnv({ YOOF_IMPACT_DB: { prepare: () => { throw new Error('down'); } } });
	assert.equal((await get(down)).status, 503);
});
