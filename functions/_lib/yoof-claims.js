// 2027 The Year of Our Father — PRIVATE claim store + verification rules (pmbuilder 2026-12-23, T-20261223-YOOF-CLAIM).
// Used by functions/api/yoof-claim.js (public request form) and functions/api/yoof-claim-admin.js (pmsmp + pmshipping).
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py) + functions/api/*, /srv/sites/smp-forms, the
//   SMP Pages project bindings (CF API: r2 STORE_EBOOK only, no KV/D1).
// NEAREST: functions/api/yoof-nomination.js (Turnstile verify, honeypot, field limits: ported) and smp-forms
//   functions/api/draft.js (private form data in a Cloudflare KV namespace with a TTL: the storage pattern ported here).
// NOT-REUSED-BECAUSE: the nomination route stores in GHL, and the gifting study s3/s6.11 bars claimants from GHL or any
//   marketing list; claims need a private store with a state machine, one-time codes and address expiry, which neither has.
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md
//
// VERIFICATION = gifting study (jobs/year-of-our-father/gifting-best-practice-RESULT-20261223.md) s5-s6, + pmsmp 22:46Z:
//  - The public button only REQUESTS. A request without a valid one-time code is stored UNVERIFIED and never ships; a
//    person then confirms it with the official contact WE already hold (dossier), never the email the claimant typed.
//    Nothing here emails anyone, ever.
//  - One-time code per honoree (issued by pmsmp via the admin route, delivered only in Kevin's letter to the official
//    contact). Stored HASHED (SHA-256); the plain code is shown once at issue and never stored.
//  - State machine: unverified -> verified -> shipped (+ terminal: declined, rejected). FIRST verified claim per honoree
//    wins (honoree lock); a later claim for that honoree stays unverified with a `duplicate` flag and can never verify.
//  - Print name: ship refuses until the exact print text is confirmed back with the official contact (confirm-print).
//
// STORAGE: Cloudflare KV namespace bound as YOOF_CLAIMS (never git, never a page, never logs). Keys:
//   claim:<id>        record WITHOUT personal data (honoree, state, flags, dates, desk sid)   metadata {state,honoree}
//   pii:<id>          claimant name/email/phone, office address, print name, note          expires (see TTL below)
//   code:<sha256>     { honoree_slug, honoree_name, issued_at, used_by }
//   honoree-code:<slug>  current code hash for that honoree (re-issue retires the old code)
//   honoree:<slug>    { winner, verified_at }  the first verified claim (the lock)
//   rl:<iphash>:<hour> request counter (rate limit), 1 h TTL
// RETENTION (pmsmp 22:46Z): personal data is deleted 90 days after delivery (pii TTL reset at `delivered`). A claim that
//   is never delivered expires 400 days after it was made; a rejected claim's personal data is deleted at once.
// KV is eventually consistent: two verifications for the same honoree within ~60 s in different regions could race.
//   Codes are one per honoree and admin verification is by hand, so this is accepted (documented in claim-RESULT).

export const ROLES = {
	honoree: 'The honoree',
	manager: 'Manager',
	producer: 'Producer',
	'executive-assistant': 'Executive assistant',
	label: 'Label',
	publicist: 'Publicist',
};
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
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

// Field key -> [label, max length]
const TEXT = {
	honoree: ['Honoree', 120],
	code: ['Claim code', 40],
	claimant_name: ['Your name', 120],
	email: ['Your email', 200],
	phone: ['Phone for the courier', 40],
	organization: ['Office or company', 160],
	attention: ['Attention (who receives it)', 120],
	line1: ['Address line 1', 160],
	line2: ['Address line 2', 160],
	city: ['City', 100],
	state: ['State / region', 100],
	postal_code: ['Postal code', 20],
	country: ['Country', 60],
	print_name: ['Name to print', 80],
	note: ['Note', 1000],
};

const enc = new TextEncoder();
export async function sha256(s) {
	const buf = await crypto.subtle.digest('SHA-256', enc.encode(String(s)));
	return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const normCode = (c) =>
	String(c || '')
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, '');

export function slugify(s) {
	return String(s || '')
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 80);
}

/** 16 characters from a 31-letter alphabet (~79 bits), shown as XXXX-XXXX-XXXX-XXXX. */
export function newCode() {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	const raw = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
	return raw.match(/.{4}/g).join('-');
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
	v.response = String(body?.response || '');
	v.role = String(body?.role || '');
	v.email = v.email.toLowerCase();
	if (!RESPONSES[v.response])
		return { error: 'Please choose accept, give to someone else, or decline.' };
	const missing = [];
	if (!v.honoree && !v.code) missing.push('the honoree');
	if (!v.claimant_name) missing.push('your name');
	if (!ROLES[v.role]) missing.push('your role');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) missing.push('a valid email');
	const ships = v.response !== 'decline';
	if (ships) {
		if (!v.attention) missing.push('who receives it (attention)');
		if (!v.line1) missing.push('the office address');
		if (!v.city) missing.push('the city');
		if (!v.country) missing.push('the country');
		if (!v.phone) missing.push('a phone for the courier');
		if (!v.print_name) missing.push('the name to print');
	}
	if (body?.privacy_ok !== true && body?.privacy_ok !== 'on' && body?.privacy_ok !== 'yes')
		missing.push('your OK to the privacy note');
	if (missing.length) return { error: `Please add: ${missing.join(', ')}.` };
	if (!ships) {
		for (const k of [
			'phone',
			'organization',
			'attention',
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
		metadata: { state: rec.state, honoree: rec.honoree_slug, created_at: rec.created_at },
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

/** Issue (or re-issue) the one-time code for an honoree. Returns the plain code ONCE. */
export async function issueCode(kv, { honoree_slug, honoree_name }) {
	const slug = slugify(honoree_slug || honoree_name);
	if (!slug || !honoree_name) return { error: 'honoree_slug and honoree_name are required' };
	const old = await kv.get(`honoree-code:${slug}`);
	if (old) await kv.delete(`code:${old}`); // re-issue retires the previous code
	const code = newCode();
	const hash = await sha256(normCode(code));
	await kv.put(
		`code:${hash}`,
		JSON.stringify({ honoree_slug: slug, honoree_name, issued_at: now(), used_by: null }),
	);
	await kv.put(`honoree-code:${slug}`, hash);
	return { code, honoree_slug: slug, link_fragment: `#code=${code}` };
}

/**
 * Store a validated public request. Returns { claim } (record without personal data).
 * A valid, unused code for an honoree with no verified claim -> verified (accept/redirect) or declined (decline).
 * Everything else -> unverified (flags say why). Never ships, never emails.
 */
export async function createClaim(kv, values, { ipHash = '' } = {}) {
	const flags = [];
	let honoree_slug = slugify(values.honoree);
	let honoree_name = values.honoree;
	let codeRec = null;
	let codeHash = '';
	if (values.code) {
		codeHash = await sha256(normCode(values.code));
		codeRec = await getJ(kv, `code:${codeHash}`);
		if (!codeRec) flags.push('code-not-recognised');
		else if (codeRec.used_by) {
			flags.push('code-already-used');
			codeRec = null;
		} else {
			honoree_slug = codeRec.honoree_slug; // the code decides the honoree, not the typed name
			honoree_name = codeRec.honoree_name;
		}
	} else flags.push('no-code');

	const lock = honoree_slug ? await getJ(kv, `honoree:${honoree_slug}`) : null;
	if (lock?.winner) flags.push(`duplicate:${lock.winner}`);

	const id = newId();
	let state = 'unverified';
	let verified_by = null;
	if (codeRec && !lock?.winner) {
		state = values.response === 'decline' ? 'declined' : 'verified';
		verified_by = 'one-time code';
	}
	const rec = {
		id,
		created_at: now(),
		honoree_slug,
		honoree_name,
		response: values.response,
		role: values.role,
		state,
		verified_by,
		verified_at: state === 'verified' ? now() : null,
		flags,
		ip_hash: ipHash,
		print_confirmed: false,
		desk_sid: null,
		tracking: null,
		shipped_at: null,
		delivered_at: null,
		history: [{ at: now(), state, by: 'public form' }],
	};
	const pii = {
		claimant_name: values.claimant_name,
		email: values.email,
		phone: values.phone,
		print_name: values.print_name,
		note: values.note,
		// Keys match the shipper desk's ship JSON (ship-RESULT D1): name, line1, line2, city, state, postal_code, country.
		ship: values.line1
			? {
					name: values.attention,
					company: values.organization,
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
	if (codeRec) {
		await kv.put(`code:${codeHash}`, JSON.stringify({ ...codeRec, used_by: id, used_at: now() }));
		if (state === 'verified')
			await kv.put(
				`honoree:${honoree_slug}`,
				JSON.stringify({ winner: id, verified_at: rec.verified_at }),
			);
	}
	await putClaim(kv, rec);
	return { claim: rec };
}

export async function getClaim(kv, id, withPii = false) {
	const rec = await getJ(kv, `claim:${id}`);
	if (!rec) return null;
	return withPii ? { ...rec, pii: await getJ(kv, `pii:${id}`) } : rec;
}

export async function listClaims(kv, state) {
	const out = [];
	let cursor;
	do {
		const page = await kv.list({ prefix: 'claim:', cursor });
		for (const k of page.keys)
			if (!state || k.metadata?.state === state) out.push({ id: k.name.slice(6), ...k.metadata });
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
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
			// Out-of-band confirmation by the official contact WE hold (dossier), recorded as evidence.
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
			if (p.honoree_slug) rec.honoree_slug = slugify(p.honoree_slug);
			const lock = await getJ(kv, `honoree:${rec.honoree_slug}`);
			if (lock?.winner && lock.winner !== rec.id)
				return {
					error: `honoree already has a verified claim (${lock.winner}); first verified wins`,
					status: 409,
				};
			rec.verified_by = `official contact: ${evidence.slice(0, 300)}`;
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
				return { error: 'only a verified claim can have its print text confirmed', status: 409 };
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
				event: 'print text confirmed by official contact',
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
			if (!rec.print_confirmed) return { error: 'print text not confirmed yet', status: 409 };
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
