// 2027 The Year of Our Father — PRIVATE claim store + verification rules (pmbuilder 2026-12-23, T-20261223-YOOF-CLAIM).
// Used by functions/api/yoof-claim.js (public request form) and functions/api/yoof-claim-admin.js (pmsmp + pmshipping).
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py) + functions/api/*, /srv/sites/smp-forms, the
//   SMP Pages project bindings (CF API: r2 STORE_EBOOK only, no KV/D1).
// NEAREST: functions/api/yoof-nomination.js (Turnstile verify, honeypot, field limits: ported) and smp-forms
//   functions/api/draft.js (private form data in a Cloudflare KV namespace with a TTL: the storage pattern ported here).
// NOT-REUSED-BECAUSE: the nomination route stores in GHL, and the gifting study s3/s6.11 bars claimants from GHL or any
//   marketing list; claims need a private store with a state machine and address expiry, which neither has.
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md
//
// VERIFICATION (Kevin 2026-12-31, notes #83-#86: anyone may ask freely, no code, no hurdle; we check privately):
//  - Every request is stored UNVERIFIED and answered with the same thank-you. Nothing here emails anyone, ever.
//  - yoof-claim-check.js marks it looks-right / check / suspicious for OUR eyes only (admin route). It blocks nothing.
//  - A person then confirms it with the honoree's official contact, found independently (steps: yoof-claim-admin.js).
//  - State machine: unverified -> verified -> shipped (+ terminal: declined, rejected). FIRST verified claim per honoree
//    wins (honoree lock); a later claim stays unverified with a `duplicate` flag and can never verify.
//  - Ship refuses until the name for the award page is confirmed on our side (confirm-print).
//  - The one-time code of 2026-12-23 is gone. A `code` sent by an old link or page is ignored.
//
// STORAGE: Cloudflare KV namespace bound as YOOF_CLAIMS (never git, never a page, never logs). Keys:
//   claim:<id>        record WITHOUT personal data (honoree, state, flags, check, dates, desk sid)   metadata {state,honoree,check}
//   pii:<id>          claimant name/role/email/phone, address, award-page name             expires (see TTL below)
//   honoree:<slug>    { winner, verified_at }  the first verified claim (the lock)
//   rl:<iphash>:<hour> request counter (rate limit), 1 h TTL
// RETENTION (pmsmp 22:46Z): personal data is deleted 90 days after delivery (pii TTL reset at `delivered`). A claim that
//   is never delivered expires 400 days after it was made; a rejected claim's personal data is deleted at once.
// KV is eventually consistent: two verifications for the same honoree within ~60 s in different regions could race.
//   Admin verification is by hand, so this is accepted (documented in claim-RESULT).

import { checkRequest, explain, verdict } from './yoof-claim-check.js';

export const RESPONSES = {
	accept: 'Yes, we gladly accept',
	redirect: 'Please give it to someone else',
	decline: 'No thank you',
};
export const STATES = ['unverified', 'verified', 'shipped', 'declined', 'rejected'];

const DAY = 86400;
export const PII_TTL_OPEN = 400 * DAY;
export const PII_TTL_AFTER_DELIVERY = 90 * DAY;
export const RATE_LIMIT_PER_HOUR = 8;

// Field key -> [label, max length]
const TEXT = {
	honoree: ['Honoree', 120],
	claimant_name: ['Your name', 120],
	email: ['Your email', 200],
	role: ['Your role or company', 160],
	phone: ['Your phone', 40],
	line1: ['Address line 1', 160],
	line2: ['Address line 2', 160],
	city: ['City', 100],
	state: ['State / region', 100],
	postal_code: ['Postal code', 20],
	country: ['Country', 60],
	print_name: ['The name for the award page', 80],
};

const enc = new TextEncoder();
export async function sha256(s) {
	const buf = await crypto.subtle.digest('SHA-256', enc.encode(String(s)));
	return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function slugify(s) {
	return String(s || '')
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 80);
}

export function newId() {
	const b = crypto.getRandomValues(new Uint8Array(9));
	const t = new Date().toISOString().slice(0, 10).replace(/-/g, '');
	return `c${t}-${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** Validate + trim a public request. Returns { values } or { error }. Pure. */
export function validate(body) {
	const v = {};
	for (const [k, [label, max]] of Object.entries(TEXT)) {
		const s = String(body?.[k] ?? '').trim();
		if (s.length > max) return { error: `${label} is too long (max ${max} characters).` };
		v[k] = s;
	}
	v.response = String(body?.response || 'accept');
	v.email = v.email.toLowerCase();
	if (!RESPONSES[v.response])
		return { error: 'Please choose accept, give to someone else, or decline.' };
	const missing = [];
	if (!v.honoree) missing.push('the honoree');
	if (!v.claimant_name) missing.push('your name');
	if (!v.role) missing.push('your role or company');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) missing.push('a valid email');
	const ships = v.response !== 'decline';
	if (ships) {
		if (!v.line1) missing.push('the address');
		if (!v.city) missing.push('the city');
		if (!v.country) missing.push('the country');
		if (!v.phone) missing.push('your phone');
		if (!v.print_name) missing.push('the name for the award page');
	}
	if (missing.length) return { error: `Please add: ${missing.join(', ')}.` };
	if (!ships) {
		for (const k of [
			'phone',
			'line1',
			'line2',
			'city',
			'state',
			'postal_code',
			'country',
			'print_name',
		])
			v[k] = '';
	}
	return { values: v };
}

export async function verifyTurnstile(secret, token, ip) {
	if (typeof token !== 'string' || !token) return false;
	const form = new URLSearchParams({ secret, response: token });
	if (ip) form.set('remoteip', ip);
	const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
		method: 'POST',
		body: form,
	})
		.then((x) => x.json())
		.catch(() => ({ success: false }));
	return r.success === true;
}

const getJ = (kv, key) => kv.get(key, 'json');
const now = () => new Date().toISOString();

async function putClaim(kv, rec) {
	await kv.put(`claim:${rec.id}`, JSON.stringify(rec), {
		metadata: {
			state: rec.state,
			honoree: rec.honoree_slug,
			created_at: rec.created_at,
			check: rec.check,
		},
	});
}

/** Rate limit by hashed IP. Returns true when the request may proceed. */
export async function rateOk(kv, ip) {
	if (!ip) return true;
	const key = `rl:${(await sha256(`yoof-rl|${ip}`)).slice(0, 24)}:${new Date().toISOString().slice(0, 13)}`;
	const n = Number((await kv.get(key)) || 0);
	if (n >= RATE_LIMIT_PER_HOUR) return false;
	await kv.put(key, String(n + 1), { expirationTtl: 3600 });
	return true;
}

/** Other open requests for the same honoree (newest 10), with what the private check compares. */
async function earlierRequests(kv, slug) {
	const same = (await listClaims(kv)).filter(
		(c) => c.honoree === slug && !['rejected', 'declined'].includes(c.state),
	);
	const piis = await Promise.all(same.slice(-10).map((c) => getJ(kv, `pii:${c.id}`)));
	return piis
		.filter(Boolean)
		.map((p) => ({ email: p.email, line1: p.ship?.line1, postal_code: p.ship?.postal_code }));
}

/**
 * Store a validated public request. Returns { claim } (record without personal data).
 * Always unverified (declined for a decline), whatever the private check says. Never ships, never emails.
 */
export async function createClaim(kv, values, { ipHash = '', fromCountry = '' } = {}) {
	const honoree_slug = slugify(values.honoree);
	const lock = honoree_slug ? await getJ(kv, `honoree:${honoree_slug}`) : null;
	const flags = lock?.winner ? [`duplicate:${lock.winner}`] : [];
	const state = values.response === 'decline' ? 'declined' : 'unverified';
	let check;
	try {
		check = await checkRequest(values, {
			slug: honoree_slug,
			earlier: await earlierRequests(kv, honoree_slug),
			alreadyVerified: Boolean(lock?.winner),
			fromCountry,
		});
	} catch {
		check = { result: 'check', codes: ['check-incomplete'] }; // a failed check never costs anyone their request
	}

	const id = newId();
	const rec = {
		id,
		created_at: now(),
		honoree_slug,
		honoree_name: values.honoree,
		response: values.response,
		state,
		check,
		verified_by: null,
		verified_at: null,
		flags,
		ip_hash: ipHash,
		print_confirmed: false,
		desk_sid: null,
		tracking: null,
		shipped_at: null,
		delivered_at: null,
		history: [{ at: now(), state, by: 'public form' }],
	};
	const self = slugify(values.claimant_name) === honoree_slug;
	const pii = {
		claimant_name: values.claimant_name,
		role: values.role,
		email: values.email,
		phone: values.phone,
		print_name: values.print_name,
		// Keys match the shipper desk's ship JSON (ship-RESULT D1): name, line1, line2, city, state, postal_code, country.
		ship: values.line1
			? {
					name: values.honoree,
					company: self ? '' : `c/o ${values.claimant_name}`,
					line1: values.line1,
					line2: values.line2,
					city: values.city,
					state: values.state,
					postal_code: values.postal_code,
					country: values.country,
					phone: values.phone,
				}
			: null,
	};
	await kv.put(`pii:${id}`, JSON.stringify(pii), { expirationTtl: PII_TTL_OPEN });
	await putClaim(kv, rec);
	return { claim: rec };
}

/** The private check in words, for the admin view. A second request for the same honoree marks the FIRST one too. */
function checkView(check, openForHonoree) {
	if (!check) return null;
	const codes = [...check.codes];
	if (
		openForHonoree > 1 &&
		!codes.some((c) => ['conflicting-request', 'repeat-request'].includes(c))
	)
		codes.push('conflicting-request');
	return { result: verdict(codes), reasons: explain(codes), codes };
}

export async function getClaim(kv, id, withPii = false) {
	const rec = await getJ(kv, `claim:${id}`);
	if (!rec) return null;
	const seen = (await listClaims(kv)).find((c) => c.id === id);
	rec.check = seen?.check ?? checkView(rec.check, 1);
	return withPii ? { ...rec, pii: await getJ(kv, `pii:${id}`) } : rec;
}

export async function listClaims(kv, state) {
	const out = [];
	let cursor;
	do {
		const page = await kv.list({ prefix: 'claim:', cursor });
		for (const k of page.keys) out.push({ id: k.name.slice(6), ...k.metadata });
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	const open = {};
	for (const c of out)
		if (!['rejected', 'declined'].includes(c.state)) open[c.honoree] = (open[c.honoree] || 0) + 1;
	return out
		.filter((c) => !state || c.state === state)
		.map((c) => ({
			...c,
			check: checkView(c.check, open[c.honoree] || 0),
			requests_for_honoree: open[c.honoree] || 0,
		}))
		.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

const step = (rec, state, by, extra = {}) => {
	rec.history.push({ at: now(), state, by, ...extra });
	rec.state = state;
};

/** Admin transitions. Each returns { claim } or { error, status }. */
export async function transition(kv, action, p) {
	const rec = await getJ(kv, `claim:${p.id}`);
	if (!rec) return { error: 'no such claim', status: 404 };
	const by = String(p.by || 'admin').slice(0, 60);
	switch (action) {
		case 'verify': {
			// A person called the official contact on a number found independently, recorded as evidence (see the admin route).
			if (rec.state !== 'unverified')
				return { error: `claim is ${rec.state}, not unverified`, status: 409 };
			if (rec.response === 'decline')
				return { error: 'a decline has nothing to verify; use reject', status: 409 };
			const evidence = String(p.evidence || '').trim();
			if (!evidence)
				return {
					error: 'evidence required (who at the official contact confirmed, how, when)',
					status: 400,
				};
			const source = String(p.official_url || '').trim();
			if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(source))
				return {
					error:
						'official_url required (the official page, found by us, that shows the contact we called)',
					status: 400,
				};
			if (p.honoree_slug) rec.honoree_slug = slugify(p.honoree_slug);
			const lock = await getJ(kv, `honoree:${rec.honoree_slug}`);
			if (lock?.winner && lock.winner !== rec.id)
				return {
					error: `honoree already has a verified claim (${lock.winner}); first verified wins`,
					status: 409,
				};
			rec.verified_by = `official contact: ${evidence.slice(0, 300)} · found at ${source.slice(0, 200)}`;
			rec.verified_at = now();
			step(rec, 'verified', by);
			await kv.put(
				`honoree:${rec.honoree_slug}`,
				JSON.stringify({ winner: rec.id, verified_at: rec.verified_at }),
			);
			break;
		}
		case 'reject': {
			if (!['unverified', 'verified'].includes(rec.state))
				return { error: `claim is ${rec.state}`, status: 409 };
			const lock = await getJ(kv, `honoree:${rec.honoree_slug}`);
			if (lock?.winner === rec.id) await kv.delete(`honoree:${rec.honoree_slug}`);
			step(rec, 'rejected', by, { reason: String(p.reason || '').slice(0, 300) });
			await kv.delete(`pii:${rec.id}`); // rejected: personal data deleted at once
			break;
		}
		case 'confirm-print': {
			if (rec.state !== 'verified')
				return {
					error: 'only a verified claim can have its award page name confirmed',
					status: 409,
				};
			const pii = await getJ(kv, `pii:${rec.id}`);
			if (!pii) return { error: 'personal data has expired', status: 410 };
			if (p.print_name) {
				pii.print_name = String(p.print_name).trim().slice(0, 80);
				await kv.put(`pii:${rec.id}`, JSON.stringify(pii), { expirationTtl: PII_TTL_OPEN });
			}
			rec.print_confirmed = true;
			rec.history.push({
				at: now(),
				state: rec.state,
				by,
				event: 'award page name confirmed',
			});
			break;
		}
		case 'set-desk': {
			if (rec.state !== 'verified')
				return { error: 'only a verified claim goes to the desk', status: 409 };
			rec.desk_sid = String(p.desk_sid || '').slice(0, 120) || null;
			rec.history.push({ at: now(), state: rec.state, by, event: `desk ${rec.desk_sid}` });
			break;
		}
		case 'ship': {
			if (rec.state !== 'verified')
				return { error: `claim is ${rec.state}; only verified ships`, status: 409 };
			if (!rec.print_confirmed) return { error: 'award page name not confirmed yet', status: 409 };
			rec.tracking = String(p.tracking || '').slice(0, 120) || null;
			rec.shipped_at = now();
			step(rec, 'shipped', by);
			break;
		}
		case 'delivered': {
			if (rec.state !== 'shipped')
				return { error: 'only a shipped claim can be delivered', status: 409 };
			rec.delivered_at = now();
			rec.history.push({ at: now(), state: rec.state, by, event: 'delivered' });
			const pii = await getJ(kv, `pii:${rec.id}`);
			if (pii)
				await kv.put(`pii:${rec.id}`, JSON.stringify(pii), {
					expirationTtl: PII_TTL_AFTER_DELIVERY,
				});
			break;
		}
		default:
			return { error: 'unknown action', status: 400 };
	}
	await putClaim(kv, rec);
	return { claim: rec };
}
