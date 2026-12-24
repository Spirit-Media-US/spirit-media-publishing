// 2027 The Year of Our Father private claim (T-20261223-YOOF-CLAIM): the verification rules, run against an in-memory
// KV with Turnstile stubbed. Proves: no code = UNVERIFIED (failure path), valid code = VERIFIED, a second claim for the
// same honoree never wins, a failed Turnstile is rejected, ship needs verified + print confirmed, nothing is emailed.
// Run: node --test scripts/yoof-claim.test.mjs
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py) + scripts/*.test.mjs
// NEAREST: scripts/yoof-publish.test.mjs (same campaign, tests the daily-publish rule only)
// NOT-REUSED-BECAUSE: that test covers src/lib/yoof.mjs dates; the claim routes need their own cases. Same node --test
//   style as the other scripts/*.test.mjs so it can join the build's test list on merge.
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md (TESTS)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onRequestPost as admin } from '../functions/api/yoof-claim-admin.js';
import { onRequestPost as claimRoute } from '../functions/api/yoof-claim.js';

function memKV() {
	const m = new Map();
	return {
		m,
		async get(k, t) {
			const e = m.get(k);
			if (!e) return null;
			return t === 'json' ? JSON.parse(e.v) : e.v;
		},
		async put(k, v, o = {}) {
			m.set(k, { v: String(v), meta: o.metadata, ttl: o.expirationTtl });
		},
		async delete(k) {
			m.delete(k);
		},
		async list({ prefix = '' } = {}) {
			const keys = [...m.entries()]
				.filter(([k]) => k.startsWith(prefix))
				.map(([name, e]) => ({ name, metadata: e.meta }));
			return { keys, list_complete: true };
		},
	};
}

const outbound = [];
globalThis.fetch = async (url, init) => {
	outbound.push(String(url));
	if (String(url).includes('turnstile/v0/siteverify')) {
		const ok = new URLSearchParams(String(init.body)).get('response') === 'PASS';
		return new Response(JSON.stringify({ success: ok }));
	}
	throw new Error(`unexpected outbound fetch ${url}`);
};

const KEY = 'test-admin-key';
const mkEnv = () => ({ YOOF_CLAIMS: memKV(), TURNSTILE_SECRET_KEY: 'x', YOOF_CLAIMS_ADMIN_KEY: KEY });
const post = (fn, env, body, headers = {}) =>
	fn({
		env,
		request: new Request('https://example.pages.dev/api/x', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9', ...headers },
			body: JSON.stringify(body),
		}),
	}).then(async (r) => ({ status: r.status, body: await r.json() }));
const adm = (env, body) => post(admin, env, body, { 'x-yoof-admin-key': KEY });

const base = {
	response: 'accept',
	honoree: 'Gloria Gaither',
	claimant_name: 'Test Person',
	role: 'manager',
	email: 'test@example.com',
	attention: 'Test Person',
	line1: '1 Test St',
	city: 'Testville',
	state: 'NC',
	postal_code: '27513',
	country: 'US',
	phone: '555-0100',
	print_name: 'Gloria Gaither',
	privacy_ok: 'yes',
	turnstile: 'PASS',
};

test('failure path: a claim with NO code stays unverified', async () => {
	const env = mkEnv();
	const r = await post(claimRoute, env, base);
	assert.equal(r.status, 200);
	assert.equal(r.body.status, 'received');
	const list = await adm(env, { action: 'list' });
	assert.equal(list.body.claims.length, 1);
	assert.equal(list.body.claims[0].state, 'unverified');
	assert.equal(await env.YOOF_CLAIMS.get('honoree:gloria-gaither'), null, 'no honoree lock');
	const got = await adm(env, { action: 'get', id: list.body.claims[0].id });
	assert.deepEqual(got.body.claim.flags, ['no-code']);
	// shipping an unverified claim is refused
	const s = await adm(env, { action: 'ship', id: list.body.claims[0].id });
	assert.equal(s.status, 409);
});

test('a wrong code stays unverified too', async () => {
	const env = mkEnv();
	await adm(env, { action: 'issue-code', honoree_slug: 'gloria-gaither', honoree_name: 'Gloria Gaither' });
	const r = await post(claimRoute, env, { ...base, code: 'AAAA-BBBB-CCCC-DDDD' });
	assert.equal(r.body.status, 'received');
	const [c] = (await adm(env, { action: 'list' })).body.claims;
	assert.equal(c.state, 'unverified');
});

test('a valid one-time code verifies; the code is stored only hashed; second claim does not win', async () => {
	const env = mkEnv();
	const iss = await adm(env, {
		action: 'issue-code',
		honoree_slug: 'gloria-gaither',
		honoree_name: 'Gloria Gaither',
	});
	assert.match(iss.body.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
	const dump = JSON.stringify([...env.YOOF_CLAIMS.m.entries()]);
	assert.ok(
		!dump.includes(iss.body.code) && !dump.includes(iss.body.code.replace(/-/g, '')),
		'plain code never stored',
	);

	const r1 = await post(claimRoute, env, { ...base, honoree: '', code: iss.body.code.toLowerCase() });
	assert.equal(r1.body.status, 'confirmed');
	const lock = JSON.parse(await env.YOOF_CLAIMS.get('honoree:gloria-gaither'));
	const first = (await adm(env, { action: 'list', state: 'verified' })).body.claims;
	assert.equal(first.length, 1);
	assert.equal(lock.winner, first[0].id);

	// same code again: one-time, so unverified
	const r2 = await post(claimRoute, env, { ...base, code: iss.body.code });
	assert.equal(r2.body.status, 'received');
	// a re-issued code for the same honoree still cannot win over the first verified claim
	const iss2 = await adm(env, {
		action: 'issue-code',
		honoree_slug: 'gloria-gaither',
		honoree_name: 'Gloria Gaither',
	});
	const r3 = await post(claimRoute, env, { ...base, code: iss2.body.code });
	assert.equal(r3.body.status, 'received');
	const unv = (await adm(env, { action: 'list', state: 'unverified' })).body.claims;
	assert.equal(unv.length, 2);
	const c3 = (await adm(env, { action: 'get', id: unv[1].id })).body.claim;
	assert.ok(c3.flags.includes(`duplicate:${lock.winner}`));
	// and an admin "verify" of a later claim is refused: first verified wins
	const v = await adm(env, { action: 'verify', id: unv[0].id, evidence: 'test' });
	assert.equal(v.status, 409);
	assert.match(v.body.error, /first verified wins/);
	assert.equal(JSON.parse(await env.YOOF_CLAIMS.get('honoree:gloria-gaither')).winner, lock.winner);
});

test('Turnstile failure is rejected and nothing is stored', async () => {
	const env = mkEnv();
	const r = await post(claimRoute, env, { ...base, turnstile: 'FAIL' });
	assert.equal(r.status, 400);
	assert.match(r.body.error, /security check/);
	const r2 = await post(claimRoute, env, { ...base, turnstile: '' });
	assert.equal(r2.status, 400);
	assert.equal(env.YOOF_CLAIMS.m.size, 0);
});

test('fails closed without the KV binding or the Turnstile secret', async () => {
	const r = await post(claimRoute, { TURNSTILE_SECRET_KEY: 'x' }, base);
	assert.equal(r.status, 500);
	const r2 = await post(claimRoute, { YOOF_CLAIMS: memKV() }, base);
	assert.equal(r2.status, 500);
});

test('admin: wrong key 403; out-of-band verify -> print confirm -> ship -> delivered (90-day pii TTL)', async () => {
	const env = mkEnv();
	const bad = await post(admin, env, { action: 'list' }, { 'x-yoof-admin-key': 'nope' });
	assert.equal(bad.status, 403);
	await post(claimRoute, env, { ...base, honoree: 'Cody Carnes', print_name: 'Cody Carnes' });
	const [c] = (await adm(env, { action: 'list' })).body.claims;
	assert.equal((await adm(env, { action: 'verify', id: c.id })).status, 400, 'evidence required');
	const v = await adm(env, {
		action: 'verify',
		id: c.id,
		evidence: 'label publicist confirmed by phone 2026-12-23',
	});
	assert.equal(v.body.claim.state, 'verified');
	assert.equal((await adm(env, { action: 'ship', id: c.id })).status, 409, 'print not confirmed');
	await adm(env, { action: 'confirm-print', id: c.id });
	await adm(env, { action: 'set-desk', id: c.id, desk_sid: 'direct:yoof-20270102-cody-carnes' });
	const s = await adm(env, { action: 'ship', id: c.id, tracking: '1Z-TEST' });
	assert.equal(s.body.claim.state, 'shipped');
	await adm(env, { action: 'delivered', id: c.id });
	assert.equal(env.YOOF_CLAIMS.m.get(`pii:${c.id}`).ttl, 90 * 86400);
	const g = (await adm(env, { action: 'get', id: c.id })).body.claim;
	assert.equal(g.pii.ship.line1, '1 Test St');
	assert.ok(
		!JSON.stringify(env.YOOF_CLAIMS.m.get(`claim:${c.id}`)).includes('1 Test St'),
		'record holds no address',
	);
});

test('decline needs no address; reject deletes personal data; rate limit; honeypot', async () => {
	const env = mkEnv();
	const iss = await adm(env, {
		action: 'issue-code',
		honoree_slug: 'phil-wickham',
		honoree_name: 'Phil Wickham',
	});
	const d = await post(claimRoute, env, {
		response: 'decline',
		code: iss.body.code,
		claimant_name: 'A',
		role: 'publicist',
		email: 'a@example.com',
		privacy_ok: 'yes',
		turnstile: 'PASS',
	});
	assert.equal(d.body.status, 'declined');
	await post(claimRoute, env, { ...base, honoree: 'Someone' });
	const u = (await adm(env, { action: 'list', state: 'unverified' })).body.claims[0];
	await adm(env, { action: 'reject', id: u.id, reason: 'official contact did not request it' });
	assert.equal(env.YOOF_CLAIMS.m.has(`pii:${u.id}`), false);
	for (let i = 0; i < 6; i++) await post(claimRoute, env, base);
	const limited = await post(claimRoute, env, base);
	assert.equal(limited.status, 429);
	const hp = await post(claimRoute, mkEnv(), { ...base, website_hp: 'bot' });
	assert.equal(hp.status, 200);
	assert.ok(
		outbound.every((u) => u.includes('turnstile')),
		'the only outbound call is Turnstile: no email',
	);
});
