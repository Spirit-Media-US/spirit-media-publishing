// 2027 The Year of Our Father private claim (T-20261223-YOOF-CLAIM): the verification rules, run against an in-memory
// KV with Turnstile and the mail lookup stubbed. Kevin 2026-12-31, notes #83-#88 (they replace the one-time code of
// 2026-12-23): anyone may ask without a code, a home address is welcome, a phone is required, a suspicious request is
// stored and marked for us but answered with the same thank-you, ship needs a person's confirmation, nothing is emailed.
// Run: node --test scripts/yoof-claim.test.mjs
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py) + scripts/*.test.mjs
// NEAREST: scripts/yoof-publish.test.mjs (same campaign, tests the daily-publish rule only)
// NOT-REUSED-BECAUSE: that test covers src/lib/yoof.mjs dates; the claim routes need their own cases. Same node --test
//   style as the other scripts/*.test.mjs so it can join the build's test list on merge.
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md (TESTS)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { onRequestPost as admin } from '../functions/api/yoof-claim-admin.js';
import { onRequestPost as claimRoute } from '../functions/api/yoof-claim.js';
import { checkRequest, countryCode, domainName, matchesCompany } from '../functions/_lib/yoof-claim-check.js';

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
	if (String(url).startsWith('https://cloudflare-dns.com/dns-query')) {
		const name = new URL(url).searchParams.get('name');
		if (name === 'down.example') throw new Error('lookup down');
		if (name.startsWith('nomail')) return new Response(JSON.stringify({ Status: 3 }));
		return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 15, data: `10 mx.${name}.` }] }));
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
	honoree: 'Gloria Gaither',
	claimant_name: 'Anna Miller',
	role: 'Manager, Gaither Music',
	email: 'anna@gaither.com',
	line1: '1700 State Road',
	line2: '',
	city: 'Alexandria',
	state: 'IN',
	postal_code: '46001',
	country: 'USA',
	phone: '(765) 555-0142',
	print_name: 'Gloria Gaither',
	turnstile: 'PASS',
};
const VERIFY = { evidence: 'front desk confirmed by phone 2026-12-31', official_url: 'https://gaither.com/contact/' };
const claims = async (env, state) => (await adm(env, { action: 'list', state })).body.claims;

test('notes #83, #84: a request without a code is accepted, stored unverified, and never ships by itself', async () => {
	const env = mkEnv();
	const r = await post(claimRoute, env, base);
	assert.equal(r.status, 200);
	assert.equal(r.body.status, 'received');
	const [c] = await claims(env);
	assert.equal(c.state, 'unverified');
	assert.equal(c.check.result, 'looks-right');
	assert.equal(await env.YOOF_CLAIMS.get('honoree:gloria-gaither'), null, 'no honoree lock');
	assert.equal((await adm(env, { action: 'ship', id: c.id })).status, 409, 'even a request that looks right');
});

test('notes #83, #84: a code from an old link changes nothing, and no code can be issued', async () => {
	const env = mkEnv();
	const plain = await post(claimRoute, mkEnv(), base);
	const r = await post(claimRoute, env, { ...base, code: 'AAAA-BBBB-CCCC-DDDD' });
	assert.deepEqual(r, plain);
	assert.equal((await claims(env))[0].state, 'unverified');
	assert.ok(!JSON.stringify([...env.YOOF_CLAIMS.m]).includes('AAAA-BBBB'));
	assert.notEqual((await adm(env, { action: 'issue-code', honoree_name: 'Gloria Gaither' })).status, 200);
});

test('note #85: phone is required, and so is each field the gift needs', async () => {
	for (const k of ['phone', 'honoree', 'claimant_name', 'role', 'email', 'line1', 'city', 'country', 'print_name']) {
		const env = mkEnv();
		const r = await post(claimRoute, env, { ...base, [k]: '' });
		assert.equal(r.status, 400, k);
		assert.equal((await claims(env)).length, 0, k);
	}
	assert.match((await post(claimRoute, mkEnv(), { ...base, phone: '' })).body.error, /your phone/);
	for (const k of ['state', 'postal_code', 'line2'])
		assert.equal((await post(claimRoute, mkEnv(), { ...base, [k]: '' })).status, 200, `${k} is optional`);
});

test('note #86: a home address is accepted, from the honoree with their own free email', async () => {
	const env = mkEnv();
	const r = await post(claimRoute, env, {
		...base,
		claimant_name: 'Gloria Gaither',
		role: 'I am the honoree',
		email: 'someone@gmail.com',
		line1: '12 Maple Lane',
	});
	assert.equal(r.body.status, 'received');
	const [c] = await claims(env);
	assert.equal(c.check.result, 'check', 'a call, not a suspicion');
	const got = (await adm(env, { action: 'get', id: c.id })).body.claim;
	assert.equal(got.pii.ship.line1, '12 Maple Lane');
	assert.equal(got.pii.ship.name, 'Gloria Gaither');
	assert.equal(got.pii.phone, base.phone);
});

test('note #83: a suspicious request is stored and marked, answered with the same thank-you; the mark stays private', async () => {
	const good = await post(claimRoute, mkEnv(), base);
	const env = mkEnv();
	const bad = await post(claimRoute, env, {
		...base,
		role: 'manager',
		email: 'someone@yahoo.com',
		line1: 'somewhere',
		postal_code: '1',
	});
	assert.deepEqual(bad, good);
	assert.deepEqual(Object.keys(bad.body).sort(), ['message', 'ok', 'status']);
	assert.doesNotMatch(JSON.stringify(bad.body), /suspicious|looks-right|check|reason|unverified|verif|confirm/i);
	const [c] = await claims(env);
	assert.equal(c.state, 'unverified');
	assert.equal(c.check.result, 'suspicious');
	assert.deepEqual(c.check.codes, ['no-company', 'free-mail', 'address-odd']);
	assert.ok(c.check.reasons.every((x) => x.endsWith('.')));
	assert.ok(!JSON.stringify(c).includes('yahoo.com') && !JSON.stringify(c).includes('somewhere'), 'no personal data');
	assert.equal((await post(admin, env, { action: 'list' }, { 'x-yoof-admin-key': 'nope' })).status, 403);
});

test('the private check: domains, mail, country, address', async () => {
	const run = async (over, ctx = {}) =>
		checkRequest({ ...base, ...over }, { slug: 'gloria-gaither', ...ctx });
	assert.equal((await run({})).result, 'looks-right');
	const abc = await run({ role: 'ABC Management', email: 'a@abcmgmt.com' });
	assert.deepEqual([abc.result, abc.codes], ['looks-right', ['domain-matches-company', 'mail-ok']]);
	assert.ok((await run({ email: 'a@gaithr.com' })).codes.includes('domain-lookalike'));
	assert.equal((await run({ email: 'a@nomail-gaither.com' })).result, 'suspicious');
	assert.equal((await run({ email: 'a@mailinator.com' })).result, 'suspicious');
	assert.ok((await run({ email: 'a@down.example' })).codes.includes('mail-not-checked'));
	assert.ok((await run({ email: 'a@other-firm.com' })).codes.includes('domain-unrelated'));
	assert.ok((await run({}, { fromCountry: 'RU' })).codes.includes('country-differs'));
	assert.ok(!(await run({}, { fromCountry: 'US' })).codes.includes('country-differs'));
	assert.ok((await run({ country: 'Nowhereland' })).codes.includes('country-unknown'));
	assert.ok((await run({ line1: 'TEST do not ship' })).codes.includes('placeholder'));
	assert.ok((await run({}, { slug: 'nobody-we-know' })).codes.includes('honoree-not-in-contacts'));
	for (const [n, c] of [['United Kingdom', 'GB'], ['England', 'GB'], ['Nigeria', 'NG'], ['us', 'US'], ['Brazil', 'BR']])
		assert.equal(countryCode(n), c);
	assert.equal(domainName('mail.abc-mgmt.co.uk'), 'abcmgmt');
	assert.equal(matchesCompany('wmeagency.com', 'WME'), true);
	assert.equal(matchesCompany('musicgroup.com', 'Manager, Smith Music Group'), true);
	assert.equal(matchesCompany('randomfirm.com', 'Manager, Smith Music Group'), false);
});

test('a second, different request marks both; the first verified wins', async () => {
	const env = mkEnv();
	await post(claimRoute, env, base);
	const again = await post(claimRoute, env, { ...base, claimant_name: 'Bob Jones', email: 'bob@gaither.com', line1: '9 Elm St' });
	assert.equal(again.body.status, 'received');
	const two = await claims(env);
	assert.ok(two.every((c) => c.check.codes.includes('conflicting-request') && c.check.result === 'check'));
	assert.equal(two[0].requests_for_honoree, 2);
	assert.equal((await adm(env, { action: 'verify', id: two[0].id, ...VERIFY })).body.claim.state, 'verified');
	const late = await adm(env, { action: 'verify', id: two[1].id, ...VERIFY });
	assert.equal(late.status, 409);
	assert.match(late.body.error, /first verified wins/);
	const third = await post(claimRoute, env, base);
	assert.deepEqual(third, again, 'the sender is not told');
	const c3 = (await claims(env, 'unverified')).find((c) => c.check.codes.includes('already-verified'));
	assert.ok((await adm(env, { action: 'get', id: c3.id })).body.claim.flags.includes(`duplicate:${two[0].id}`));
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
	await post(claimRoute, env, { ...base, honoree: 'Cody Carnes', print_name: 'Cody Carnes', role: 'Publicist' });
	const [c] = (await adm(env, { action: 'list' })).body.claims;
	assert.equal((await adm(env, { action: 'verify', id: c.id })).status, 400, 'evidence required');
	const v = await adm(env, {
		action: 'verify',
		id: c.id,
		evidence: VERIFY.evidence,
	});
	assert.equal(v.status, 400, 'the official page where we found the number is required');
	const ok = await adm(env, { action: 'verify', id: c.id, ...VERIFY });
	assert.equal(ok.body.claim.state, 'verified');
	assert.equal((await adm(env, { action: 'ship', id: c.id })).status, 409, 'award page name not confirmed');
	await adm(env, { action: 'confirm-print', id: c.id });
	await adm(env, { action: 'set-desk', id: c.id, desk_sid: 'direct:yoof-20270102-cody-carnes' });
	const s = await adm(env, { action: 'ship', id: c.id, tracking: '1Z-TEST' });
	assert.equal(s.body.claim.state, 'shipped');
	await adm(env, { action: 'delivered', id: c.id });
	assert.equal(env.YOOF_CLAIMS.m.get(`pii:${c.id}`).ttl, 90 * 86400);
	const g = (await adm(env, { action: 'get', id: c.id })).body.claim;
	assert.equal(g.pii.ship.line1, '1700 State Road');
	assert.ok(
		!JSON.stringify(env.YOOF_CLAIMS.m.get(`claim:${c.id}`)).includes('1700 State Road'),
		'record holds no address',
	);
});

test('decline needs no address; reject deletes personal data; rate limit; honeypot', async () => {
	const env = mkEnv();
	const d = await post(claimRoute, env, {
		response: 'decline',
		honoree: 'Phil Wickham',
		claimant_name: 'A',
		role: 'publicist',
		email: 'a@example.com',
		turnstile: 'PASS',
	});
	assert.equal(d.body.status, 'declined');
	await post(claimRoute, env, { ...base, honoree: 'Someone' });
	const u = (await adm(env, { action: 'list', state: 'unverified' })).body.claims[0];
	await adm(env, { action: 'reject', id: u.id, reason: 'official contact did not request it' });
	assert.equal(env.YOOF_CLAIMS.m.has(`pii:${u.id}`), false);
	for (let i = 0; i < 6; i++) assert.equal((await post(claimRoute, env, base)).status, 200);
	const limited = await post(claimRoute, env, base);
	assert.equal(limited.status, 429);
	const hp = await post(claimRoute, mkEnv(), { ...base, website_hp: 'bot' });
	assert.equal(hp.status, 200);
	assert.ok(
		outbound.every((u) => u.includes('turnstile') || /^https:\/\/cloudflare-dns\.com\/dns-query\?name=[a-z.-]+&type=MX$/.test(u)),
		'only Turnstile and a mail lookup of the bare domain go out: no email, no personal data',
	);
});

test('notes #83-#88: the page says nothing of a letter, a code or how we check, and asks only what it needs', () => {
	const src = readFileSync(new URL('../src/pages/2027-the-year-of-our-father/receive.astro', import.meta.url), 'utf8');
	const page = src.slice(src.indexOf('<main'), src.indexOf('</main>'));
	assert.doesNotMatch(page, /letter|one-time|name="code"|not a home|verif|confirm|suspicious|official contact|deleted|90 days|MailtoLink/i);
	assert.match(page, /used only for its intended purpose and is never shared or sold/);
	assert.match(page, /awards page/);
	const fields = [...page.matchAll(/<input[^>]*? name="(\w+)"/g)].map((m) => m[1]);
	assert.deepEqual(fields, [
		'website_hp', 'honoree', 'print_name', 'claimant_name', 'role', 'email', 'phone',
		'line1', 'line2', 'city', 'state', 'postal_code', 'country',
	]);
});
