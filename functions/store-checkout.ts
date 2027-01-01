// /store-checkout — the SMP store checkout (plan 3fb Phase 3; Kevin 2026-11-13 "SMP is the engine ... transfer the
// store TODAY"). Cloudflare Pages Function on the SMP project.
//
//   POST /store-checkout { counts: { "<book sku>": qty }, email?, country?, returnPath?, site?, utm? }
//     -> { url }          Stripe Checkout Session URL
//     -> { disabled }     no Stripe key bound
//     -> 400 { error }    invalid_selection | empty | too_many_items | bulk_quote_required | country_not_served
//
// Prices, discounts, far-band, margin floor and the author-royalty sale metadata come from the ONE store engine
// (src/store-engine/, the engine's MASTER since 2026-11-16; FHB carries a byte-identical copy). This file only does HTTP and Stripe.
// ONE STORE, TWO SHOP WINDOWS (Option C, Kevin 2026-11-16 "1 store SMP. 2 shop windows FHB and SMP"): this is the
// store for every window. Books sell from any site; BIBLES sell only in the FHB window (an FHB-origin order box, or
// site fhb): Kevin 2026-11-16 "2yes", FHB Bibles stay sold on FHB only. The FHB Bible box (FHB src/scripts/order-form.ts)
// posts here exactly as the FHB book box does, and its Stripe request is the one FHB /dvc-checkout sent, plus the tags
// (golden-parity test in scripts/store-checkout.test.mjs). Stripe account = the Spirit Media store account FHB /print
// already charges into (one account, sales split by metadata[site]); fulfilment runs through FHB's print-webhook exactly
// as for FHB orders (metadata[kind]=dvc_print). Every session carries site + window + family (storeTagErrors gates it).

import publishingPricing from '../src/data/publishing-service-pricing.json';
import { bibleEbookForm } from '../src/lib/bibleEbook.ts';
import { agreementLive, psPrice } from '../src/lib/format-price.js';
import {
	addRiabGift,
	addRiabReseller,
	addRiabResellerShipping,
	brandRiabForm,
	engineCounts,
	RIAB_BRAND,
	RIAB_CERT_PREFIX,
	RIAB_MAX_COPIES,
	RIAB_SITE,
	RIAB_SLUG,
	type RiabGateEnv,
	riabCounts,
	riabGiftPlan,
	riabKey,
	riabQuote,
	riabResellerPlan,
	riabSignedRefusal,
} from '../src/lib/riabOrder.ts';
import {
	allowCheck,
	answerBody,
	constantTime,
	emailTag,
	type FirstStatus,
	sameOrigin,
} from '../src/store-engine/lib/firstOrderGuard.ts';
import { BOOK_SKUS } from '../src/store-engine/lib/order-pricing.ts';
import {
	checkoutForm,
	EMAIL_RE,
	ebookCheckoutForm,
	encodeForm,
	familyOf,
	familyOfSku,
	firstOrderPromo,
	forwarderCoupon,
	isEbookSku,
	isFirstOrder,
	mixedCheckoutForm,
	type OrderPayload,
	shipQuote,
	shipToCredit,
	storeTagErrors,
	storeTags,
} from '../src/store-engine/lib/storeEngine.ts';
import { mintUploadTicket, quotedWordsFromTitle, uploadReturnUrl } from './_lib/signed-order.js';

interface Env extends RiabGateEnv {
	STRIPE_STORE_SECRET_KEY?: string;
	STORE_EBOOK?: R2Bucket; // the private eBook bucket: no binding, no Bible eBook sale (nothing could deliver it)
}

/** Sites that may start an SMP checkout (contract 3fe sites registry). */
export const SITES: Record<string, { utm_source: string }> = {
	smp: { utm_source: 'spiritmediapublishing.com' },
	fhb: { utm_source: 'fathersheartbible.com' },
	vaneure: { utm_source: 'vaneure.com' },
};
/**
 * Cross-origin order forms (Kevin 2026-11-13 ~22:53Z, L1999: FHB /books/who-am-i/ "put the order form on the page").
 * A Father Heart book's FHB page carries the order form itself and posts here (contract 3fe: site derived from Origin,
 * return_origins allowlist). ONLY these origins may call cross-origin; anything else gets no CORS headers and a 403.
 * The production Pages host is rewritten to the .com by the engine; previews (dev.… / <hash>.…) return to themselves.
 */
export const RETURN_ORIGINS: Record<string, RegExp> = {
	fhb: /^https:\/\/((www\.)?fathersheartbible\.com|([a-z0-9-]+\.)?fathersheartbible\.pages\.dev)$/,
};
/** The site a cross-origin caller belongs to, or null when the Origin is not allowlisted. */
export function siteForOrigin(origin: string | null): string | null {
	if (!origin) return null;
	for (const [site, re] of Object.entries(RETURN_ORIGINS)) if (re.test(origin)) return site;
	return null;
}
const corsHeaders = (origin: string): Record<string, string> => ({
	'access-control-allow-origin': origin,
	'access-control-allow-methods': 'POST, OPTIONS',
	'access-control-allow-headers': 'content-type',
	'access-control-max-age': '86400',
	vary: 'Origin',
});
const STRIPE_META_KEYS_MAX = 50;
const clip = (v: unknown) =>
	String(v ?? '')
		.replace(/[^\w .:/@-]/g, '')
		.slice(0, 60);

/** A book sells from any window; a Bible only from the FHB window; anything else is refused before the engine sees it. */
const sellableIn = (site: string, sku: string) =>
	Boolean(BOOK_SKUS[sku]) || (site === 'fhb' && familyOfSku(sku) === 'bible');

/** A print order (books from any window, Bibles from the FHB window only) -> the engine's print form, or the refusal. */
async function printForm(
	payload: OrderPayload,
	requestUrl: string,
	key: string | undefined,
	site: string,
	counts: Record<string, number>,
) {
	if (Object.entries(counts).some(([sku, n]) => Number(n) > 0 && !sellableIn(site, sku))) {
		return { status: 400, body: { error: 'invalid_selection' } } as const;
	}
	return checkoutForm(payload, requestUrl, {
		enabled: Boolean(key),
		isFirstOrder: (em) => isFirstOrder(em, key as string),
		firstOrderPromo: () => firstOrderPromo(key as string),
		forwarderCoupon: (f) => forwarderCoupon(key as string, f),
	});
}

/** RESERVED / DISPOSABLE TEST EMAIL (pmbuilder 2027-01-01, pmshipping finding): an outside bot opened 18 'Hold It,
 *  Daniel!' sessions, 17 pre-filled with test@example.com-style addresses. RFC 2606/6761 example.com/.net/.org,
 *  *.example, *.test, *.invalid, *.localhost and mailinator.com are never a buyer: refused with 400 BEFORE any Stripe
 *  call. An empty email is fine (Stripe asks for it on its own page). Same list as bin/stripe-session-watch.py (c). */
export const TEST_EMAIL_RE =
	/@(?:(?:[\w-]+\.)*example\.(?:com|net|org)|(?:[\w-]+\.)*mailinator\.com|(?:[\w-]+\.)+(?:example|test|invalid|localhost)|example|test|invalid|localhost)$/i;
export const isTestEmail = (email: unknown) =>
	typeof email === 'string' && TEST_EMAIL_RE.test(email.trim());

/** The Stripe form for one SMP order, or the refusal. Pure apart from the engine's injected lookups. */
export async function smpCheckoutForm(
	payload: OrderPayload & { site?: string; utm?: Record<string, string> },
	requestUrl: string,
	key: string | undefined,
) {
	if (isTestEmail(payload.email))
		return {
			status: 400,
			body: { error: 'test_email', message: 'Please use your own email address.' },
		} as const;
	const counts = payload.counts ?? {};
	const site = SITES[String(payload.site)] ? String(payload.site) : 'smp';
	// EBOOKS (Kevin 2026-11-16 "We point to our own ebook sales"): a cart holding a book's eBook goes to the engine's
	// eBook form (no shipping; it refuses a cart mixing an eBook with print, and an eBook still in KDP Select).
	const ebook = Object.entries(counts).some(([sku, n]) => Number(n) > 0 && isEbookSku(sku));
	// ONE CHECKOUT FOR PRINT + EBOOK (plan s8d #3): a cart holding both goes to the engine's mixed form (print exactly as
	// printForm prices it + the eBook line); the print SKUs pass the same window check first.
	const print = Object.fromEntries(
		Object.entries(counts).filter(([sku, n]) => Number(n) > 0 && !isEbookSku(sku)),
	);
	const mixed = ebook && Object.keys(print).length > 0;
	const r = mixed
		? Object.keys(print).some((sku) => !sellableIn(site, sku))
			? ({ status: 400, body: { error: 'invalid_selection' } } as const)
			: await mixedCheckoutForm(payload, requestUrl, {
					enabled: Boolean(key),
					isFirstOrder: (em) => isFirstOrder(em, key as string),
					firstOrderPromo: () => firstOrderPromo(key as string),
					forwarderCoupon: (f) => forwarderCoupon(key as string, f),
				})
		: ebook
			? await ebookCheckoutForm(payload, requestUrl, {
					enabled: Boolean(key),
					isFirstOrder: (em) => isFirstOrder(em, key as string),
					firstOrderPromo: () => firstOrderPromo(key as string),
				})
			: await printForm(payload, requestUrl, key, site, counts);
	if (!('form' in r)) return r;

	// Option C tags first, always (the engine reserves their keys); storeTagErrors refuses the session without them
	Object.assign(r.form, storeTags(site, familyOf(counts)));
	const extra: Record<string, string> = {};
	const utm = payload.utm ?? {};
	for (const k of ['source', 'medium', 'campaign', 'content'])
		if (utm[k]) extra[`metadata[utm_${k}]`] = clip(utm[k]);
	// never past Stripe's 50 metadata keys: site/window/family first, then utm in order (contract 3fe item 5)
	const used = Object.keys(r.form).filter((k) => k.startsWith('metadata[')).length;
	for (const [k, v] of Object.entries(extra).slice(0, Math.max(0, STRIPE_META_KEYS_MAX - used)))
		r.form[k] = v;
	return r;
}

/** RAISED IN A BARN branded checkout (src/lib/riabOrder.ts): same engine form, RIAB's ladder + signed split + branding.
 *  Refusals run before any Stripe call, in this order: bad cart, too many, gift (amount, designation, Connect switch),
 *  key/test-mode gate. A gift is its own line, transferred to Spirit Media Charities (riabOrder.ts (c)). */
export async function riabCheckout(
	payload: OrderPayload & {
		donation_cents?: unknown;
		designation?: unknown;
		fee_cover?: unknown;
		utm?: Record<string, string>;
		reseller?: unknown;
	},
	requestUrl: string,
	env: RiabGateEnv & { STORE_EBOOK?: R2Bucket },
) {
	const counts = riabCounts(payload.counts as Record<string, unknown>);
	if (!counts) return { status: 400, body: { error: 'invalid_selection' } } as const;
	const noSigned = riabSignedRefusal(counts);
	if (noSigned) return { status: 400, body: noSigned } as const;
	const country = String(payload.country ?? 'US').toUpperCase();
	const isReseller = Boolean(payload.reseller);
	const q = riabQuote(counts, country, isReseller);
	if (q.copies < 1) return { status: 400, body: { error: 'empty' } } as const;
	if (q.copies > RIAB_MAX_COPIES)
		return {
			status: 400,
			body: {
				error: 'bulk_call',
				message: `For more than ${RIAB_MAX_COPIES} copies, please contact us.`,
			},
		} as const;
	// RESELLER (riabOrder.ts (e)): US only, 10+ copies, business/state/number valid; no charity gift on a wholesale order
	const resale = isReseller ? riabResellerPlan(payload, q.copies) : null;
	if (resale && 'error' in resale) return { status: 400, body: resale } as const;
	if (resale && country !== 'US')
		return {
			status: 400,
			body: { error: 'reseller_us_only', message: 'Reseller orders ship within the US.' },
		} as const;
	const gift = resale ? null : riabGiftPlan(payload, env);
	if (gift && 'error' in gift) return { status: 400, body: gift } as const;
	const k = riabKey(env);
	if ('status' in k) return k;
	const r = await smpCheckoutForm(
		{
			counts: engineCounts(counts),
			country,
			// NO first-order 15% on RIAB (Kevin 2026-11-20): no email reaches the engine, so it never looks one up
			email: undefined,
			returnPath: `/books/${RIAB_SLUG}/`,
			site: RIAB_SITE,
			utm: payload.utm,
		},
		requestUrl,
		k.key,
	);
	if (!('form' in r)) return r;
	brandRiabForm(r.form, counts, country, Boolean(resale));
	if (gift) addRiabGift(r.form, gift);
	if (resale) {
		// the certificate (optional) goes to the PRIVATE store bucket, never git, never a public URL; a failed or absent
		// upload is NOT a refusal: the order is taken and the notice flags the certificate as missing (Kevin L3921)
		let certKey: string | null = null;
		if (resale.cert && env.STORE_EBOOK) {
			const key = `${RIAB_CERT_PREFIX}${new Date().toISOString().slice(0, 10)}/${resale.state}-${resale.resale_number.replace(/[^A-Za-z0-9-]/g, '')}-${crypto.randomUUID()}.${resale.cert.ext}`;
			try {
				await env.STORE_EBOOK.put(key, resale.cert.bytes, {
					httpMetadata: { contentType: resale.cert.type },
					customMetadata: {
						business: resale.business,
						state: resale.state,
						resale_number: resale.resale_number,
					},
				});
				certKey = key;
			} catch (e) {
				console.error('riab reseller certificate upload failed', e);
			}
		}
		const cust = await createExemptCustomer(resale, certKey, k.key);
		if ('status' in cust) return cust;
		addRiabReseller(r.form, resale, cust.id, certKey);
		// the shop pays Ingram Ground + 10% (riabOrder.ts (f)); the public form keeps free US shipping
		addRiabResellerShipping(r.form, q.copies);
	}
	return createSession(r.form, k.key);
}

/** A TAX-EXEMPT Stripe customer for a reseller order (Kevin 2026-12-02: exemption certificate process + tax-exempt
 *  customers in Stripe): Stripe Tax then charges $0 and records the sale as exempt. Name = the business. */
async function createExemptCustomer(
	r: { business: string; state: string; resale_number: string },
	certKey: string | null,
	key: string,
): Promise<{ id: string } | { status: number; body: Record<string, unknown> }> {
	const body = new URLSearchParams({
		name: r.business,
		tax_exempt: 'exempt',
		'metadata[reseller]': 'riab',
		'metadata[resale_state]': r.state,
		'metadata[resale_number]': r.resale_number,
		'metadata[resale_cert]': certKey ? 'on_file' : 'missing',
		...(certKey ? { 'metadata[resale_cert_key]': certKey.slice(0, 500) } : {}),
	});
	const res = await fetch('https://api.stripe.com/v1/customers', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${key}`,
			'content-type': 'application/x-www-form-urlencoded',
		},
		body: body.toString(),
	});
	if (!res.ok) return { status: 502, body: { error: 'stripe_error', detail: await res.text() } };
	const c = (await res.json()) as { id?: string };
	return c.id ? { id: c.id } : { status: 502, body: { error: 'no_customer' } };
}

/** The ONE way this store creates a Checkout Session: an untagged form is refused (500 untagged) and never sent. */
// A Translation Edition fee (translationCheckout below) is a SERVICE, not an engine product: it is tagged
// site smp / window smp / family translation_edition, and only that exact service family is let past the
// product-family check (every other tag rule still applies). publishing_service (M29, L5607) = the
// publish-your-book ebook / audiobook service fee, the same sign-then-pay path (signedServiceCheckout below).
export const SERVICE_FAMILIES = ['translation_edition', 'publishing_service'] as const;
export async function createSession(form: Record<string, string | number>, key: string) {
	const service = (SERVICE_FAMILIES as readonly string[]).includes(
		String(form['metadata[family]'] ?? ''),
	);
	const errs = storeTagErrors(form).filter((e) => !(service && e.startsWith('family ')));
	if (errs.length) {
		console.error('store-checkout untagged session refused', errs);
		return { status: 500, body: { error: 'untagged' } } as const;
	}
	const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${key}`,
			'content-type': 'application/x-www-form-urlencoded',
		},
		body: encodeForm(form),
	});
	if (!res.ok)
		return { status: 502, body: { error: 'stripe_error', detail: await res.text() } } as const;
	const session = (await res.json()) as { url?: string };
	return session.url
		? ({ status: 200, body: { url: session.url } } as const)
		: ({ status: 502, body: { error: 'no_session_url' } } as const);
}

/** The FHB Bible box asks "is this email a first order?" before checkout (the same guarded lookup FHB /dvc-checkout
 *  answered: our-origin only, soft rate limit, one answer shape, constant time). Bibles take the 15%; books never do. */
async function firstOrderAnswer(
	request: Request,
	payload: OrderPayload,
	key: string | undefined,
): Promise<Response> {
	const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
	const reply = (status: FirstStatus) => new Response(answerBody(status), { headers });
	if (!sameOrigin(request.headers)) return reply('unknown'); // an SMP page sells books only: nothing to look up
	return constantTime(async () => {
		const em = String(payload.email ?? '')
			.trim()
			.toLowerCase();
		if (!key || em.length > 254 || !EMAIL_RE.test(em)) return reply('unknown');
		const tag = await emailTag(em);
		const ip = request.headers.get('cf-connecting-ip') ?? '';
		// No cache to count in = no way to limit = fail closed to "unknown" (list price).
		const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
		if (!(cache ? await allowCheck(cache, ip, tag) : false)) {
			console.log(`first-order-check limited tag=${tag}`);
			return reply('unknown');
		}
		const first = (await isFirstOrder(em, key)) && (await firstOrderPromo(key)) !== null;
		return reply(first ? 'first' : 'repeat');
	});
}

export const onRequestOptions: PagesFunction<Env> = async ({ request }) => {
	const origin = request.headers.get('origin');
	return siteForOrigin(origin)
		? new Response(null, { status: 204, headers: corsHeaders(origin as string) })
		: new Response(null, { status: 403 });
};

// 3ef-1 (pmseoaeo 2026-11-13) kept through the move: FHB /dvc-checkout reported every order POST server-side to FHB's
// /_evt sink (kind checkout_server, tag site|qa, status, error code, path; aggregate only: no email, cart or IP). The
// FHB order boxes now post here, so an FHB-window POST reports the same event, or the 3ef ledger would go blind.
const QA_UA = /headless|playwright|puppeteer|python|curl|wget|node-fetch|undici|go-http|java\//i;
export function fhbCheckoutEvent(
	request: Request,
	status: number,
	body: Record<string, unknown> | null,
	reason: string,
) {
	const host = new URL(request.headers.get('origin') ?? request.url).hostname;
	const qa =
		host.endsWith('.pages.dev') ||
		/@example\.(com|org|net)$/i.test(String(body?.email ?? '')) ||
		!!request.headers.get('x-fhb-qa') ||
		QA_UA.test(request.headers.get('user-agent') ?? '');
	return {
		kind: 'checkout_server',
		tag: qa ? 'qa' : 'site',
		status,
		reason,
		path: String(body?.returnPath ?? '').slice(0, 60),
	};
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
	const copy = context.request.clone();
	const res = await handlePost(context);
	const origin = context.request.headers.get('origin');
	if (typeof context.waitUntil === 'function' && siteForOrigin(origin) === 'fhb') {
		const body = (await copy.json().catch(() => null)) as Record<string, unknown> | null;
		if (!body?.firstOrderCheck && !body?.shipToCredit && !body?.shipQuote) {
			const j =
				res.status >= 400
					? ((await res
							.clone()
							.json()
							.catch(() => null)) as { error?: string } | null)
					: null;
			const ev = fhbCheckoutEvent(
				context.request,
				res.status,
				body,
				res.status >= 400 ? String(j?.error ?? `http_${res.status}`) : '',
			);
			context.waitUntil(
				fetch('https://fathersheartbible.com/_evt', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(ev),
				}).catch(() => undefined),
			);
		}
	}
	return res;
};

// ── TRANSLATION EDITION (Kevin 2026-12-20 00:15Z: SIGN then PAY on one screen) ─────────────────────────────────────
// The SMP e-sign page (community app, sign.spiritmediapublishing.com) shows "Pay" only AFTER the author signed, with a
// pay token it minted from the signed envelope (community src/lib/esign/core.ts mintPayToken: HMAC-SHA256 with the
// shared TRANSLATION_PAY_SECRET over {envelope, amount cents, title, exp}). This verifies the token and opens the
// store's Checkout (createSession, the one way) for exactly that amount = the fee written in the signed agreement.
// A plain form POST answered 303 to Checkout. The store webhook starts the project on payment (store-webhook.ts).
// SAFETY: off the production host it never uses a live key: without an sk_test_ key it answers a DRY RUN.
const TE_PROD_HOSTS = new Set(['spiritmediapublishing.com', 'www.spiritmediapublishing.com']);
const TE_RETURN = [
	/^https:\/\/sign\.spiritmediapublishing\.com\/sign\/[^/?#]+$/,
	/^https:\/\/esign-smp\.community-cm1\.pages\.dev\/sign\/[^/?#]+$/,
];
// s = the publishing service (M29): absent on a Translation Edition token, a publishing-service-pricing.json door
// key on a publishing_service token. It is inside the signed body, so the buyer cannot swap the service.
export type PayClaim = {
	e: string;
	a: number;
	t: string;
	x: number;
	s?: string;
};

async function teMac(secret: string, msg: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
	let bin = '';
	for (const b of sig) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Verify a tp1 pay token. null = forged, expired or malformed. */
export async function verifyPayToken(
	secret: string | undefined,
	token: string,
	now = Date.now(),
): Promise<PayClaim | null> {
	if (!secret || secret.length < 32) return null;
	const m = /^tp1\.([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{43})$/.exec(token);
	if (!m) return null;
	const want = await teMac(secret, `tp1|${m[1]}`);
	let diff = want.length ^ m[2].length;
	for (let i = 0; i < want.length; i++)
		diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i % m[2].length);
	if (diff !== 0) return null;
	let c: PayClaim;
	try {
		c = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
	} catch {
		return null;
	}
	if (!c || typeof c.e !== 'string' || !/^[0-9a-f-]{36}$/.test(c.e)) return null;
	if (!Number.isInteger(c.a) || c.a < 10000 || c.a > 20000000) return null;
	if (typeof c.x !== 'number' || c.x * 1000 < now) return null;
	if (c.s !== undefined && typeof c.s !== 'string') return null;
	return c;
}

// ── PUBLISHING SERVICE (M29, Kevin L5607; spec jobs/briefs/m29-tbl-ebook-audiobook-buy-SPEC-20261224.md 2a) ─────────
// The publish-your-book add-on (ebook / audiobook) is paid exactly like a Translation Edition: the author signs the
// agreement on the e-sign page, which mints a tp1 pay token whose claim also names the service (claim.s = a door key
// of src/data/publishing-service-pricing.json). One code path (signedServiceCheckout), two kinds.
// FAIL CLOSED until Kevin sets prices: on the production host a publishing_service checkout is refused unless that
// service's tier is approved:true in the pricing file and an agreement of that service is live; off production it is the
// same DRY RUN. An order with an audiobook is also priced again here (audiobookPriceFits), on every host.
export type SignedServiceKind = 'translation_edition' | 'publishing_service';
type PricingDoor = { service?: string; approved?: boolean };
export const PUBLISHING_SERVICES: readonly string[] = Object.keys(
	(publishingPricing as { doors: Record<string, PricingDoor> }).doors,
);
export function publishingServiceApproved(
	service: string | undefined,
	pricing: {
		approved?: boolean;
		doors: Record<string, PricingDoor>;
	} = publishingPricing as never,
): boolean {
	if (!service || !Object.hasOwn(pricing.doors, service)) return false;
	return pricing.approved === true && pricing.doors[service].approved === true;
}
/** An order with an audiobook: the signed amount must be OUR price for the signed word count (the envelope title carries
 *  it). A door without a price (a cloned voice) and a title without a word count never fit. eBook doors: always true. */
export function audiobookPriceFits(c: PayClaim, pricing = publishingPricing): boolean {
	const doors = pricing.doors as Record<string, PricingDoor>;
	if (!c.s || !Object.hasOwn(doors, c.s)) return false;
	if (doors[c.s].service === 'ebook') return true;
	const cents = psPrice(pricing, c.s, quotedWordsFromTitle(c.t) ?? 0);
	return cents !== null && cents === c.a;
}
/** The claim fits the kind: a translation token names no service; a publishing token names a known one. */
export function claimFitsKind(c: PayClaim, kind: SignedServiceKind): boolean {
	if (kind === 'translation_edition') return c.s === undefined;
	return typeof c.s === 'string' && PUBLISHING_SERVICES.includes(c.s);
}

export function translationCheckoutForm(
	c: PayClaim,
	returnUrl: string,
	successUrl?: string,
): Record<string, string | number> {
	return serviceCheckoutForm('translation_edition', c, returnUrl, successUrl);
}

// ORDER (Kevin L5559, deploy 2026-12-24 06:28Z: sign, pay, THEN upload): the author pays here, then Stripe returns them
// to the SMP page (successUrl = functions/_lib/signed-order.js uploadReturnUrl: ?session={CHECKOUT_SESSION_ID}&ut=tu1)
// whose upload panel opens only once the webhook has stamped the session PAID. Cancel returns to the signing page.
// metadata[quoted_words] = the word count the price was set from (read from the signed envelope title), so the upload
// can flag a file that differs for a NEW QUOTE (never an automatic charge).
export function serviceCheckoutForm(
	kind: SignedServiceKind,
	c: PayClaim,
	returnUrl: string,
	successUrl?: string,
): Record<string, string | number> {
	const words = quotedWordsFromTitle(c.t);
	const quoted: Record<string, string> = words ? { 'metadata[quoted_words]': String(words) } : {};
	const service: Record<string, string> =
		kind === 'publishing_service'
			? {
					'metadata[service]': String(c.s),
					'payment_intent_data[metadata][service]': String(c.s),
				}
			: {};
	return {
		mode: 'payment',
		'line_items[0][quantity]': 1,
		'line_items[0][price_data][currency]': 'usd',
		'line_items[0][price_data][unit_amount]': c.a,
		'line_items[0][price_data][product_data][name]': String(c.t).slice(0, 250),
		success_url: successUrl || `${returnUrl}?pay=done`,
		cancel_url: `${returnUrl}?pay=cancelled`,
		'metadata[kind]': kind,
		'metadata[envelope]': c.e,
		'metadata[site]': 'smp',
		'metadata[window]': 'smp',
		'metadata[family]': kind,
		'payment_intent_data[description]': String(c.t).slice(0, 250),
		'payment_intent_data[metadata][kind]': kind,
		'payment_intent_data[metadata][envelope]': c.e,
		...quoted,
		...service,
	};
}

// ONE PAYMENT PER AGREEMENT. A pay token lives 2 hours and a Checkout page 24, so a second click or an old tab could
// pay the same agreement twice. Stripe is the record (no second ledger): before a page opens, the store's sessions of
// the last 25 hours (listed: exact at once) and its payments of any age (searched by the envelope: up to about a minute
// behind, which the list covers) are read. Paid = refused. An open page = the author is sent to that same page, and
// Stripe takes one payment per page. Two clicks at the same moment: each reads again after creating, both keep the
// oldest page, the other is closed before anyone sees it. Stripe unreadable = no page (fail closed).
type SignedSession = {
	id: string;
	status?: string;
	payment_status?: string;
	created?: number;
	url?: string | null;
	amount_total?: number;
	metadata?: Record<string, string>;
};
const SIGNED_LOOKBACK_SEC = 25 * 3600;
async function stripeRead<T>(path: string, key: string): Promise<T> {
	const r = await fetch(`https://api.stripe.com/v1/${path}`, {
		headers: { authorization: `Bearer ${key}` },
	});
	if (!r.ok) throw new Error(`stripe read ${path.split('?')[0]} ${r.status}`);
	return (await r.json()) as T;
}
async function signedSessions(envelope: string, key: string, now: number) {
	const found: SignedSession[] = [];
	let after = '';
	for (let page = 0; page < 30; page++) {
		const q = new URLSearchParams({
			limit: '100',
			'created[gte]': String(Math.floor(now / 1000) - SIGNED_LOOKBACK_SEC),
			...(after ? { starting_after: after } : {}),
		});
		const r = await stripeRead<{ data: SignedSession[]; has_more?: boolean }>(
			`checkout/sessions?${q}`,
			key,
		);
		found.push(...r.data.filter((s) => s.metadata?.envelope === envelope));
		if (!r.has_more || !r.data.length)
			return {
				paid: found.some((s) => s.status === 'complete' || s.payment_status === 'paid'),
				open: found
					.filter((s) => s.status === 'open')
					.sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : 1)),
			};
		after = r.data[r.data.length - 1].id;
	}
	throw new Error('too many sessions to read');
}
async function signedPaymentExists(envelope: string, key: string) {
	const q = new URLSearchParams({ query: `metadata['envelope']:'${envelope}'`, limit: '100' });
	const r = await stripeRead<{ data: { status?: string }[] }>(`payment_intents/search?${q}`, key);
	return r.data.some((p) =>
		['succeeded', 'processing', 'requires_capture'].includes(String(p.status)),
	);
}
/** Is this agreement paid? Throws when Stripe cannot be read. Also asked when an order is sent again (author-survey.js). */
export async function agreementPaid(envelope: string, key: string, now = Date.now()) {
	return (
		(await signedSessions(envelope, key, now)).paid || (await signedPaymentExists(envelope, key))
	);
}
async function expireSession(id: string, key: string) {
	const r = await fetch(
		`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(id)}/expire`,
		{ method: 'POST', headers: { authorization: `Bearer ${key}` } },
	);
	return r.ok;
}
/** The one payment page of a signed agreement. Throws when Stripe cannot be read. */
export async function openSignedSession(
	form: Record<string, string | number>,
	claim: PayClaim,
	key: string,
	now = Date.now(),
): Promise<{ paid: true } | { url: string } | { failed: number }> {
	const closeAll = async (list: SignedSession[]) => {
		for (const o of list) await expireSession(o.id, key);
	};
	const usable = (o: SignedSession) => !!o.url && o.amount_total === claim.a;
	const before = await signedSessions(claim.e, key, now);
	if (before.paid || (await signedPaymentExists(claim.e, key))) {
		await closeAll(before.open);
		return { paid: true };
	}
	// a page for another amount cannot stay payable next to the right one
	for (const o of before.open.filter((x) => !usable(x)))
		if (!(await expireSession(o.id, key))) throw new Error('an older page could not be closed');
	const current = before.open.find(usable);
	if (current) return { url: current.url as string };
	const made = await createSession(form, key);
	if (made.status !== 200 || !('url' in made.body)) return { failed: made.status };
	const after = await signedSessions(claim.e, key, now);
	if (after.paid) {
		await closeAll(after.open);
		return { paid: true };
	}
	const first = after.open.find(usable);
	const mine = after.open.find((o) => o.url === made.body.url);
	if (!first || first === mine) return { url: made.body.url };
	if (mine) await expireSession(mine.id, key);
	return { url: first.url as string };
}

export async function translationCheckout(
	request: Request,
	env: Env & { TRANSLATION_PAY_SECRET?: string },
): Promise<Response> {
	return signedServiceCheckout(request, env, 'translation_edition');
}

export async function signedServiceCheckout(
	request: Request,
	env: Env & { TRANSLATION_PAY_SECRET?: string },
	kind: SignedServiceKind,
): Promise<Response> {
	const fd = await request.formData().catch(() => null);
	const text = (msg: string, status: number) =>
		new Response(msg, {
			status,
			headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
		});
	if (!fd) return text('Bad request.', 400);
	const returnUrl = String(fd.get('return_url') || '');
	if (!TE_RETURN.some((r) => r.test(returnUrl))) return text('Bad request.', 400);
	const claim = await verifyPayToken(env.TRANSLATION_PAY_SECRET, String(fd.get('pay_token') || ''));
	if (!claim || !claimFitsKind(claim, kind))
		return text(
			'This payment link is not valid or has expired. Please reload your agreement page and try again.',
			403,
		);
	const ticket = await mintUploadTicket(env.TRANSLATION_PAY_SECRET as string, {
		e: claim.e,
		k: kind,
	});
	const form = serviceCheckoutForm(
		kind,
		claim,
		returnUrl,
		uploadReturnUrl(new URL(request.url).origin, kind, ticket),
	);
	const key = env.STRIPE_STORE_SECRET_KEY || '';
	const prod = TE_PROD_HOSTS.has(new URL(request.url).hostname);
	if (
		kind === 'publishing_service' &&
		prod &&
		!(publishingServiceApproved(claim.s) && agreementLive(publishingPricing, claim.s))
	)
		return text('This service is not open for orders yet.', 403);
	if (kind === 'publishing_service' && !audiobookPriceFits(claim)) {
		console.error('publishing_service checkout: not our price', claim.e, claim.s, claim.a);
		return text(
			'The price in this agreement is not our price today, so nothing was charged. Please contact us and we will put it right.',
			409,
		);
	}
	if (!key || (!prod && !key.startsWith('sk_test_')))
		return new Response(
			JSON.stringify(
				{
					ok: true,
					dryRun: true,
					wouldCharge: {
						kind,
						amountCents: claim.a,
						envelope: claim.e,
						...(claim.s ? { service: claim.s } : {}),
					},
					form,
				},
				null,
				2,
			),
			{ status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
		);
	const s = await openSignedSession(form, claim, key).catch((e) => {
		console.error(`${kind} checkout: Stripe could not be read`, String(e).slice(0, 200));
		return { failed: 502 };
	});
	if ('paid' in s)
		return text(
			'This agreement is already paid, so no second payment was taken. You can close this page.',
			409,
		);
	if (!('url' in s)) {
		console.error(`${kind} checkout refused`, s.failed);
		return text('We could not open the payment page. Please try again in a minute.', 502);
	}
	return new Response(null, {
		status: 303,
		headers: { location: s.url, 'cache-control': 'no-store' },
	});
}

const handlePost: PagesFunction<Env> = async ({ request, env }) => {
	if ((request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded')) {
		const peek = await request
			.clone()
			.formData()
			.catch(() => null);
		const kind = peek?.get('kind');
		if (kind === 'translation_edition' || kind === 'publishing_service')
			return signedServiceCheckout(request, env, kind);
	}
	const origin = request.headers.get('origin');
	const self = new URL(request.url).origin;
	const crossSite = origin && origin !== self ? siteForOrigin(origin) : null;
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: {
				'content-type': 'application/json',
				...(crossSite ? corsHeaders(origin as string) : {}),
			},
		});
	// a foreign Origin that is not allowlisted: refused before anything is read (no CORS headers, so no browser reads it)
	if (origin && origin !== self && !crossSite) return json({ error: 'origin_not_allowed' }, 403);
	let payload: OrderPayload & { site?: string; utm?: Record<string, string> };
	try {
		payload = await request.json();
	} catch {
		return json({ error: 'bad_request' }, 400);
	}
	// SHIP-TO CREDIT (Kevin 2026-11-26 L3025): the order form asks when the buyer picks a ship-to country; the answer is
	// the engine's, from the country alone (never the client's claim), and null everywhere but a forwarder country, so no
	// other buyer's page ever carries the credit or the route's name. Read-only: no Stripe call, no session.
	if ((payload as { shipToCredit?: unknown }).shipToCredit === true) {
		const skus = (payload as { skus?: unknown }).skus;
		return json({
			credit: shipToCredit(payload.country, Array.isArray(skus) ? skus.slice(0, 400) : []),
		});
	}
	// SHIPPING QUOTE (1A, Kevin 2026-12-08): an SMP book page asks for its order's ONE shipping line before checkout; the
	// engine answers from the country + counts alone (only cents + units, never a cost). Read-only: no Stripe call.
	if ((payload as { shipQuote?: unknown }).shipQuote === true) {
		return json({ quote: shipQuote(payload.country, payload.counts) });
	}
	// The first-order 15% is for Bibles only (Kevin 11-10): the FHB Bible box asks; an SMP book page gets 'unknown'.
	if (payload.firstOrderCheck) {
		const a = await firstOrderAnswer(request, payload, env.STRIPE_STORE_SECRET_KEY);
		if (crossSite)
			for (const [k, v] of Object.entries(corsHeaders(origin as string))) a.headers.set(k, v);
		return a;
	}
	// RAISED IN A BARN: the branded page is on SMP itself (raisedinabarn.org LINKS to it), so same-origin only.
	if ((payload as { brand?: string }).brand === RIAB_BRAND) {
		if (crossSite) return json({ error: 'origin_not_allowed' }, 403);
		try {
			const r = await riabCheckout(payload, request.url, env);
			return json(r.body, r.status);
		} catch (e) {
			console.error('store-checkout riab threw', e);
			return json({ error: 'exception' }, 500);
		}
	}
	// THE FHB BIBLE EBOOK (moved from FHB /ebook-checkout, move 5): the FHB window's button posts { bibleEbook: true }.
	// FHB window only; the buyer returns to that FHB origin (its /ebook-download forwards to SMP's).
	if ((payload as { bibleEbook?: unknown }).bibleEbook === true) {
		if (crossSite !== 'fhb') return json({ error: 'bible_fhb_only' }, 400);
		if (!env.STRIPE_STORE_SECRET_KEY || !env.STORE_EBOOK)
			return json({ disabled: true, message: 'Direct download is not enabled yet.' });
		const form = bibleEbookForm(origin as string);
		if (storeTagErrors(form).length) return json({ error: 'untagged' }, 500);
		const s = await createSession(form, env.STRIPE_STORE_SECRET_KEY);
		return json(s.body, s.status);
	}
	// contract 3fe: the server derives the site from Origin. A cross-origin form returns its buyer (success + cancel)
	// to ITS OWN origin; the engine accepts /books/<slug>/ there only for a slug in its catalogue (no open redirect).
	if (crossSite) payload = { ...payload, site: crossSite };
	const engineUrl = crossSite ? `${origin}/store-checkout` : request.url;
	let r: Awaited<ReturnType<typeof smpCheckoutForm>>;
	try {
		r = await smpCheckoutForm(payload, engineUrl, env.STRIPE_STORE_SECRET_KEY);
	} catch (e) {
		console.error('store-checkout threw', e);
		return json({ error: 'exception' }, 500);
	}
	if (!('form' in r)) return json(r.body, r.status);
	const s = await createSession(r.form, env.STRIPE_STORE_SECRET_KEY as string);
	return json(s.body, s.status);
};
