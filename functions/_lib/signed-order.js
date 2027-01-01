// signed-order.js — the ORDER rule of the two signed checkouts (Translation Edition + publishing service), Kevin L5559:
// account -> purchase decision -> agreement e-sign -> card payment -> file upload -> next steps.
// BUILD-CHECK: searched upload ticket / paid gate / sign then pay (tool-inventory.py 2026-12-24: nothing near) and the
//   SMP functions: the pay token (store-checkout.ts verifyPayToken, tp1) and the webhook's paid stamp (store-webhook.ts
//   markNotified -> session metadata notified_at) already exist, so this file adds NO new store or secret.
// NEAREST: functions/store-checkout.ts verifyPayToken (tp1). NOT-REUSED-BECAUSE: tp1 is minted by the e-sign page and
//   proves SIGNED; the upload must prove PAID, which only the store webhook knows. Same HMAC shape, new prefix (tu1), the
//   same shared TRANSLATION_PAY_SECRET, so a pay token can never be spent as an upload ticket or the reverse.
// APPROVED-BY: deploy ruling 2026-12-24 06:28Z under Kevin L5559 ("the real flow is sign, pay, then upload ... if the
//   file later differs, the team sends a new quote, never an automatic charge").
//
// HOW THE ORDER IS ENFORCED
//   1. /api/author-survey (order step) refuses files: nothing is uploaded before payment.
//   2. The e-sign page mints the tp1 pay token ONLY after signing (community core.ts mintPayToken), so no payment
//      without e-sign.
//   3. store-checkout.ts opens Stripe Checkout for a tp1 claim and returns the author to the SMP page with
//      ?session={CHECKOUT_SESSION_ID}&ut=<tu1 ticket> (the ticket names the envelope + kind, minted here).
//   4. /api/author-survey?upload= accepts files only when uploadGate() says PAID: the ticket verifies AND the Stripe
//      session is payment_status 'paid' AND carries the webhook's notified_at stamp (webhook-confirmed) AND names the
//      same envelope + kind. The webhook writes notified_at only after its team notice for a PAID session.
//   5. If the file's word count differs from the quoted word count, the team notice says NEW QUOTE NEEDED. Nothing here
//      can charge: this module never POSTs to Stripe, and the upload path only READS the session.
// Pure helpers + one injected reader (getSession), so tests never touch the network (Kevin L5478).

export const SIGNED_KINDS = ['translation_edition', 'publishing_service'];
// DISTRIBUTION-ONLY (deploy ruling 2026-12-24 06:41Z): the author signs the team-sent agreement, there is NO payment,
// and the upload opens on the signed agreement alone. Its tu1 ticket is minted by the e-sign page ONLY after signing
// (claim k:'distribution' + sg = signed-at epoch seconds); uploadGate accepts it with no Stripe session.
export const UNPAID_KIND = 'distribution';
export const TICKET_KINDS = [...SIGNED_KINDS, UNPAID_KIND];
/** Where the author lands after paying (the same page as the checkout, upload panel unlocked). */
export const RETURN_PAGE = {
	translation_edition: '/translate-your-book/',
	publishing_service: '/additional-formats/',
	distribution: '/take-your-book-to-the-nations/',
};
// RE-QUOTE RULE (deploy ruling 2026-12-24 06:41Z, replaces the 2% tolerance): a new quote ONLY when the file's word
// count lands in a DIFFERENT PRICE BAND of the existing word-count pricing than the quoted count.

const enc = new TextEncoder();
const b64url = (bytes) => {
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
async function mac(secret, msg) {
	const key = await crypto.subtle.importKey(
		'raw',
		enc.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))));
}

/** tu1 upload ticket: {e envelope, k kind, x expiry[, sg signed-at]}. Minted by store-checkout when it opens Checkout
 *  (paid kinds), or by the e-sign page after signing (distribution, with sg).
 *  @param {string} secret
 *  @param {{ e: string, k: string, sg?: number }} claim */
export async function mintUploadTicket(
	secret,
	{ e, k, sg },
	ttlSec = 30 * 86400,
	now = Date.now(),
) {
	if (!secret || secret.length < 32) throw new Error('upload ticket: secret missing or too short');
	const claim = { e, k, x: Math.floor(now / 1000) + ttlSec, ...(sg ? { sg } : {}) };
	const body = b64url(enc.encode(JSON.stringify(claim)));
	return `tu1.${body}.${await mac(secret, `tu1|${body}`)}`;
}

/** null = forged, expired, malformed, or not a signed-checkout kind. */
export async function verifyUploadTicket(secret, token, now = Date.now()) {
	if (!secret || secret.length < 32) return null;
	const m = /^tu1\.([A-Za-z0-9_-]{10,600})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
	if (!m) return null;
	const want = await mac(secret, `tu1|${m[1]}`);
	let diff = want.length ^ m[2].length;
	for (let i = 0; i < want.length; i++)
		diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i % m[2].length);
	if (diff !== 0) return null;
	let c;
	try {
		c = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
	} catch {
		return null;
	}
	if (!c || typeof c.e !== 'string' || !/^[0-9a-f-]{36}$/.test(c.e)) return null;
	if (!TICKET_KINDS.includes(c.k)) return null;
	if (typeof c.x !== 'number' || c.x * 1000 < now) return null;
	return c;
}

/** The word count the author entered, as the e-sign envelope title carries it (", 45,000 words, US$1,500"). */
export function quotedWordsFromTitle(title) {
	const m = /, ([0-9]{1,3}(?:,[0-9]{3})*) words, US\$[0-9,]+$/.exec(String(title || ''));
	return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** The success URL Stripe returns the author to: the SMP page, upload panel, with the session id + ticket. */
export function uploadReturnUrl(origin, kind, ticket) {
	return `${origin}${RETURN_PAGE[kind]}?paid=1&session={CHECKOUT_SESSION_ID}&ut=${ticket}#checkout`;
}
/** The link the e-sign page shows a distribution-only author after signing (no payment step). */
export function signedUploadUrl(origin, ticket) {
	return `${origin}${RETURN_PAGE.distribution}?signed=1&ut=${ticket}#checkout`;
}

/** Stripe session read for the upload gate (GET only; never a POST, so it can never charge). */
export async function stripeGetSession(key, sid, f = fetch) {
	const r = await f(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sid)}`, {
		headers: { Authorization: `Bearer ${key}` },
	});
	return r.ok ? r.json() : null;
}

/**
 * The upload gate. -> { ok: true, kind, envelope, quotedWords, service, sessionId } or { ok: false, status, error }.
 * PAID = the ticket verifies, the Stripe session is paid, carries the webhook stamp notified_at, and names the same
 * envelope + kind. getSession is injected (tests pass a stub; production passes stripeGetSession bound to the key).
 */
export async function uploadGate({ secret, ticket, sessionId, getSession, now = Date.now() }) {
	const t = await verifyUploadTicket(secret, ticket, now);
	if (!t) return { ok: false, status: 403, error: 'upload_link_invalid' };
	if (t.k === UNPAID_KIND) {
		// Distribution-only: the signed agreement IS the gate (no fee, no Stripe read). sg is set only by the e-sign page
		// after signing; a ticket without it is refused.
		if (!(typeof t.sg === 'number' && t.sg > 0 && t.sg * 1000 <= now + 300000))
			return { ok: false, status: 403, error: 'not_signed' };
		return {
			ok: true,
			kind: t.k,
			envelope: t.e,
			quotedWords: null,
			service: null,
			sessionId: null,
			amountCents: 0,
			email: '',
			signedAt: t.sg,
		};
	}
	if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(String(sessionId || '')))
		return { ok: false, status: 402, error: 'not_paid' };
	let s = null;
	try {
		s = getSession ? await getSession(sessionId) : null;
	} catch {
		s = null;
	}
	const m = s?.metadata ?? {};
	if (!s || s.payment_status !== 'paid' || m.envelope !== t.e || m.kind !== t.k)
		return { ok: false, status: 402, error: 'not_paid' };
	if (!m.notified_at) return { ok: false, status: 409, error: 'payment_confirming' };
	const qw = Number(m.quoted_words);
	return {
		ok: true,
		kind: t.k,
		envelope: t.e,
		quotedWords: Number.isFinite(qw) && qw > 0 ? qw : null,
		service: m.service || null,
		sessionId,
		amountCents: s.amount_total ?? null,
		email: s.customer_details?.email ?? '',
	};
}

/**
 * The price band a word count falls in, for one door of a word-count pricing table (translation-pricing.json or
 * publishing-service-pricing.json: bands[{max}] + over{per}). Bands are 0..n-1; past the last band every `over.per`
 * step changes the price, so each step is its own band (n, n+1, ...). A band with max 0 = one flat price.
 */
export function priceBand(door, words) {
	const bands = door?.bands || [];
	const w = Number(words) || 0;
	const i = bands.findIndex((b) => !b.max || w <= b.max);
	if (i >= 0) return i;
	const last = bands[bands.length - 1];
	const per = door?.over?.per;
	if (!last || !per) return bands.length; // no over-rule: everything past the top band is one band
	return bands.length - 1 + Math.ceil((w - last.max) / per);
}

/** One price at any length (publishing-service-pricing.json: a single band with max 0, the picture book). */
export function flatPrice(door) {
	return door?.bands?.length === 1 && !door.bands[0].max;
}

/**
 * Does the uploaded file need a NEW QUOTE? Only when the file's word count (counted in the author's browser) lands
 * in a DIFFERENT PRICE BAND of `door` than the word count the price was set from. -> { requote, reason }. Never a
 * charge: the team sends a new quote. A flat-price door (picture book) has no word count and never needs one.
 * An order with an audiobook is priced per started 1,000 words, not by band: `priceOf` (words -> cents) decides there.
 */
export function requoteCheck(quotedWords, fileWords, door, priceOf = null) {
	if (flatPrice(door))
		return {
			requote: false,
			reason: 'picture book: one price at any length, no word count needed',
		};
	const q = Number(quotedWords) || 0;
	const f = Number(fileWords) || 0;
	if (!q)
		return { requote: true, reason: 'no quoted word count on the order: the team checks the file' };
	if (!f)
		return {
			requote: true,
			reason: 'the file could not be counted automatically: the team counts it',
		};
	if (!door?.bands?.length && !priceOf)
		return {
			requote: true,
			reason: 'no word-count pricing for this order: the team checks the file',
		};
	const fmt = (n) => n.toLocaleString('en-US');
	const bq = priceOf ? priceOf(q) : priceBand(door, q);
	const bf = priceOf ? priceOf(f) : priceBand(door, f);
	if (bq === bf)
		return {
			requote: false,
			reason: `file ${fmt(f)} words vs quoted ${fmt(q)} words: same price${priceOf ? '' : ' band'}`,
		};
	return {
		requote: true,
		reason: `file ${fmt(f)} words vs quoted ${fmt(q)} words (${f > q ? 'more' : 'fewer'}): a different price${priceOf ? '' : ' band'}`,
	};
}

/** The team notice for an upload. Pure. A mismatch says NEW QUOTE NEEDED and that nothing more was charged. */
export function uploadNotice(gate, rq, { title = '', fileNames = [], link = '' } = {}) {
	const unpaid = gate.kind === UNPAID_KIND;
	const what = unpaid
		? 'Distribution agreement'
		: gate.kind === 'publishing_service'
			? `Publishing service (${gate.service || '?'})`
			: 'Translation Edition';
	const tag = rq.requote ? 'NEW QUOTE NEEDED' : 'FILES RECEIVED';
	const subject = `${what} ${tag}${title ? ` — ${title}` : ''}`;
	const lines = [
		unpaid
			? `${what}: the author signed (no fee) and uploaded the book files.`
			: `${what}: the author paid and uploaded the book files.`,
		'',
		`E-sign envelope: ${gate.envelope}`,
		`Stripe session: ${unpaid ? '(none: distribution only, no payment)' : gate.sessionId}`,
		`Quoted word count: ${gate.service === 'ebook-picture' ? '(not needed: a picture book has one price)' : (gate.quotedWords ?? '(none)')}`,
		`Word count check: ${rq.reason}`,
		fileNames.length ? `Files attached: ${fileNames.join('; ')}` : '',
		link ? `Link to files: ${link}` : '',
		'',
		rq.requote
			? 'NEW QUOTE NEEDED: send the author a new quote for the difference. Nothing more was charged automatically; ' +
				'no charge is made until the author accepts the new quote.'
			: unpaid
				? 'Signed distribution agreement, no fee. Start the project.'
				: gate.service === 'ebook-picture'
					? 'The price is the same at any length. Start the project.'
					: /audiobook/.test(gate.service || '')
						? 'The price stays as quoted. Start the project.'
						: 'The file is in the quoted price band. Start the project.',
	];
	return { subject, body: lines.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n') };
}
