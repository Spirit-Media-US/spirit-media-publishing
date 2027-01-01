// /store-webhook — Stripe webhook for every store sale (Cloudflare Pages Function on the SMP site).
//
// MOVED from FHB functions/print-webhook.ts (map smp-store-one-home-v1 §4 moves 1+2): the SMP store takes the payment,
// so the SMP site now does everything after it. On `checkout.session.completed` it emails us the fulfilment details
// (Kevin's notice, incl. Ingram lines and signed copies) and the buyer their confirmation, sends the Spirit Media
// Charities gift receipt when the order carries a gift, then stamps `notified_at` on the session so an order nobody was
// told about can be found later (bin/fhb-order-reconcile.py). Covers all three kinds the store creates: `dvc_print`
// (every print order, FHB Bibles and books), `print_bulk` (the retired 25-copy path) and `ebook_direct`.
// Signature-verified with STRIPE_STORE_WEBHOOK_SECRET (this endpoint's own Stripe signing secret).
//
// DUPLICATE-SAFE (move 1): during the switch BOTH this endpoint and FHB /print-webhook receive every event. Before any
// email, each endpoint CLAIMS the session in Stripe with an Idempotency-Key unique to the session and a body unique to
// the endpoint (claimSession below). Stripe executes the first claim and refuses the other (idempotency_error), so
// exactly one endpoint sends; a Stripe redelivery to the SAME endpoint replays its own claim and re-sends as before.
// A session already stamped notified_at, or claimed by the other endpoint, is acknowledged without a send.
//
// It ACKs 2xx for anything it deliberately ignores, but answers 5xx when an email genuinely failed, so Stripe
// redelivers instead of the order vanishing quietly.
// BUILD-CHECK: searched ebook link signer, store webhook, order page (tool-inventory.py) + ls functions/ src/lib in FHB and SMP
// NEAREST: FHB functions/print-webhook.ts (this file, ported; same tests in scripts/store-webhook.test.mjs)
// NOT-REUSED-BECAUSE: this IS that code, MOVED into SMP (a Pages project cannot import another's files); FHB's endpoint
//   is retired in move 5 once this one is live and proven.
// APPROVED-BY: Kevin 2026-11-20 ~18:51Z "2 this needs to be moved. You are inheriting OLD instead of making it new" (brief jobs/smp-store-one-home-brief.md)

import publishingPricing from '../src/data/publishing-service-pricing.json';
import { ebookLinkUrl, windowOrigin } from '../src/lib/ebookLink.ts';
import { storeMailHtml } from '../src/lib/emailShell.ts';
import { fmtAddr, fmtOrder, ingramLines, skuTitle } from '../src/lib/orderText.ts';
import { readBreakdown, releaseDateText } from '../src/store-engine/lib/order-pricing.ts';
import { countryFor } from '../src/store-engine/lib/shipCountries.ts';
import { EBOOK_SKUS } from '../src/store-engine/lib/storeEngine.ts';

interface Env {
	STRIPE_STORE_WEBHOOK_SECRET?: string;
	// The store account's key: claims the session (claimSession) and stamps notified_at (markNotified).
	STRIPE_STORE_SECRET_KEY?: string;
	// SMP's own eBook link signing secret (src/lib/ebookLink.ts v2). Unbound: the email carries the session link.
	EBOOK_LINK_SECRET?: string;
	MAILGUN_API_KEY?: string;
	MAILGUN_SENDING_DOMAIN?: string;
	PRINT_ORDER_NOTIFY_TO?: string;
	// SMP GHL location token (same var as functions/api/author-survey.js). Unbound: reseller orders skip the CRM upsert.
	GHL_API_TOKEN?: string;
	// Shared with the e-sign app (same var as functions/api/author-survey.js): tells it a signed order is paid.
	ESIGN_SELFSERVE_SECRET?: string;
}

// Kevin 2026-11-16 (Option C item 10): "The order emails show FHB Orders. Should be SMP Orders." Every order email.
export const NOTIFY_FROM = 'SMP Orders <orders@send.spiritmediapublishing.com>';

// AUTHOR ORDER NOTICES (Kevin 2026-12-30, Doc 'From Kevin' 3 + 'Please confirm' 19:04Z: George La Du gets a notice "when
// someone orders any of his books", at BOTH his addresses). Every PAID order holding one of the author's books (any format:
// a SKU starting "<book>-") sends the author ONE notice: book + format, copies, date. Never the buyer's name, address,
// email or payment. Kevin's own notice is unchanged. scripts/store-webhook.test.mjs cross-checks this list against the ship
// set (every title by the author is listed) and proves the notice carries no buyer data.
export const AUTHOR_NOTICES: readonly { author: string; to: string; books: readonly string[] }[] = [
	{
		author: 'George La Du',
		to: 'georgeladu@comcast.net, georgeladu777@gmail.com',
		books: ['beloved-daily', 'outrageously-loved'],
	},
];

/** The author notices for an order: tally "sku:qty,sku:qty" (eBook = its sku with qty 1). Pure; [] = none. */
export function authorNotices(
	tally: string,
	date: string,
	title: (sku: string) => string = skuTitle,
): { to: string; subject: string; text: string }[] {
	const lines = tally
		.split(/[,\s]+/)
		.filter(Boolean)
		.map((p) => {
			const i = p.lastIndexOf(':');
			return i < 0 ? { sku: p, qty: 1 } : { sku: p.slice(0, i), qty: Number(p.slice(i + 1)) || 0 };
		})
		.filter((l) => l.qty > 0);
	const out: { to: string; subject: string; text: string }[] = [];
	for (const a of AUTHOR_NOTICES) {
		const mine = lines.filter((l) => a.books.some((b) => l.sku.startsWith(`${b}-`)));
		if (!mine.length) continue;
		const copies = mine.reduce((n, l) => n + l.qty, 0);
		const rows = mine.map((l) => `  ${l.qty} × ${title(l.sku)}`).join('\n');
		out.push({
			to: a.to,
			subject: `📚 An order of your book — ${copies} ${copies === 1 ? 'copy' : 'copies'}`,
			text:
				`Good news: someone ordered your book from Spirit Media Publishing.\n\n` +
				`${rows}\n\nDate: ${date}\n\n` +
				`This notice lists the book and copies only; we never share the buyer's details.\n`,
		});
	}
	return out;
}

/** "December 30, 2026" in New York time for a Stripe session's created stamp. */
export function orderDate(created: number | undefined): string {
	return new Date((created || Math.floor(Date.now() / 1000)) * 1000).toLocaleDateString('en-US', {
		year: 'numeric',
		month: 'long',
		day: 'numeric',
		timeZone: 'America/New_York',
	});
}
// TBL's own sale kinds (I22 2026-11-23): TBL delivers them, this endpoint only notifies Kevin.
export const TBL_DELIVERED_KINDS: readonly string[] = [
	'audiobook_direct',
	'tbl_ebook',
	'ebook_bundle',
];
// Every BUYER order email (print, both windows, and the eBook email) ends with this, verbatim, below the item-8
// window line. = Kevin's CORPORATE signature, verbatim: claude-config/templates/kevin-signature-corporate.txt
// (2026-11-28, kevin-decisions L3286). Kevin L3292 2026-11-28 ~15:3xZ: "Corporate is when I am corresponding with
// logistics like magic link, etc" -> order/receipt mail = CORPORATE (no name/mobile). Supersedes the 11-24 identity
// block (Phone:/Email: hello@/street address). scripts/store-webhook.test.mjs pins it to the template file.
// Mirrored in community src/lib/email-templates.ts SMP_IDENTITY_LINES + bin/fhb-order-reconcile.py +
// bin/fhb-order-ship.py. Never edit one without the others.
export const SIGNATURE = [
	'Spirit Media Publishing',
	'Tel. 1-888-800-3744',
	'kevin@spiritmediapublishing.com',
	'',
	"Spirit Media Publishing publishes Christian books and the Father's Heart Bible™ in Divine Voice™ Color. We deliver them through The Believer's Library: one app for every believer worldwide providing free Bibles and access to all Christian books.",
	'',
	'spiritmediapublishing.com',
	'fathersheartbible.com',
	'thebelieverslibrary.com',
].join('\n');
const NOTIFY_TO_DEFAULT = 'kevin@spiritmediapublishing.com';
// Contact us = hello@ at every step (Kevin 2026-11-16): the BUYER's emails reply there. Kevin's internal notification
// keeps its own Reply-To (the buyer) and its own recipient.
export const BUYER_REPLY_TO = 'hello@spiritmediapublishing.com';

// ONE STORE = Spirit Media Publishing for every order, FHB or not (Kevin 2026-11-20 ~16:07Z: "This needs to be cleaned up
// NOW and everywhere as the store is NOW Spirit Media Publishing whether it is FHB or not. It is confusing for SMP books
// to show order confrimation FHB."). Supersedes the 2026-11-16 "1A" two-window subjects/sign-offs: every buyer email is
// "Your Spirit Media Publishing order" with NO window line above the address signature (Kevin 2026-11-16 15:42Z: the
// signature already says it). Product names (Father's Heart Bible editions) stay in the line items.
// `window` is still computed (session Option C tag, else site) because it routes the SIGNED eBook link to its own site
// (windowOrigin) and is logged on Kevin's notice; it no longer brands anything the buyer reads.
// signoffBlock() stays the one place a window line could be written: it now always receives ''.
// TBL ORDERS (Kevin D99 2026-11-23: "Make sure order emails are worded as Spirit Media Publishing Order through The
// Believer's Library."). A session sold through The Believer's Library carries the TBL host as metadata utm_source
// (community src/lib/library-billing-store.ts tblCheckoutForm/audiobookForm). Its BUYER email subject + first line say
// TBL_ORDER_LINE; From stays "SMP Orders", the body + signature are unchanged, and every FHB/SMP order is untouched.
export const TBL_ORDER_LINE = "Spirit Media Publishing Order through The Believer's Library";
// Lockup A-70 (Kevin 2026-12-19 "A-70 please"): a TBL-sale BUYER email opens with The Believer's Library lockup (TBL mark +
// wordmark + "by" SMP logo, black on transparent, R2 2x PNG 601x92 shown 300x46). FHB/SMP orders and Kevin's notice: none.
export const TBL_LOCKUP_HTML =
	'<p style="margin:0 0 16px;"><img src="https://assets.spiritmediapublishing.com/TBL/brand/lockup-a70-black-2x.png" width="300" height="46" alt="The Believer\'s Library by Spirit Media Publishing" style="display:block;width:300px;max-width:100%;height:auto;border:0;"></p>';
const TBL_HOST_RE =
	/^(?:(?:www\.)?thebelieverslibrary\.com|tbl[a-z0-9-]*\.community-cm1\.pages\.dev)$/i;
/** True when the session was sold through The Believer's Library (its utm_source is a TBL host). */
export const viaTbl = (m: Record<string, string> | null | undefined) =>
	TBL_HOST_RE.test(String(m?.utm_source ?? '').trim());
export function buyerBrand(m: Record<string, string> | null | undefined, amount: string) {
	const w = m?.window || (m?.site && m.site !== 'fhb' ? 'smp' : 'fhb');
	const tbl = viaTbl(m);
	return {
		window: w === 'smp' ? 'smp' : 'fhb',
		subject: tbl
			? `${TBL_ORDER_LINE} — ${amount}`
			: `Your Spirit Media Publishing order — ${amount}`,
		/** The buyer email's first line ('' = none): TBL orders only. */
		heading: tbl ? `${TBL_ORDER_LINE}\n\n` : '',
		tbl,
		signoff: '',
	};
}
export const signoffBlock = (signoff: string) => (signoff ? `${signoff}\n\n` : '');

// PRE-ORDER (Kevin 2026-11-24 MMFI: "payment confirmation sent with note of delivery in January"): a session the engine
// marked metadata preorder=true + ship_after=YYYY-MM-DD. The buyer email says when it ships IN PLACE of the in-stock
// delivery estimate (which would be wrong for a book not yet released); Kevin's notice says not to place it early.
/** The release date text of a pre-order session ("January 7, 2027"), or null for an ordinary order. */
export function preorderDate(m: Record<string, string> | null | undefined): string | null {
	const d = String(m?.ship_after ?? '');
	return m?.preorder === 'true' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? releaseDateText(d) : null;
}
export const preorderBuyerLine = (date: string) =>
	`This is a pre-order. Your book ships at release. Releasing ${date}. Shipping is free.\n\n`;

// RIAB RESELLER ORDER (SMP src/lib/riabOrder.ts (e); Kevin 2026-12-04 L3918-L3921): wholesale 40%, tax-exempt customer.
// The buyer is told the certificate is required before shipment; INTERNALLY the order ships on payment and staff chase a
// missing certificate inside the 90-day window. So Kevin's notice says SHIP NOW and flags a missing certificate loudly.
export function resellerNotice(m: Record<string, string> | null | undefined): string {
	if (m?.reseller !== 'true') return '';
	const onFile = m.reseller_cert === 'on_file';
	return (
		`\nRESELLER ORDER (40% wholesale, NO sales tax: Stripe customer is tax-exempt)\n` +
		`Business: ${m.reseller_business ?? '?'}\n` +
		`Resale number: ${m.reseller_number ?? '?'} (issued by ${m.reseller_state ?? '?'})\n` +
		(resellerShipText(m)
			? `Shipping charged: ${resellerShipText(m)} (Ingram Ground + 10%)\n`
			: '') +
		(onFile
			? `Resale certificate: ON FILE (private R2 fhb-ebook: ${m.reseller_cert_key ?? '?'})\n`
			: `*** RESALE CERTIFICATE MISSING: chase it (NC E-595E or Streamlined/multistate). Ship now, do NOT hold; collect within 90 days. ***\n`)
	);
}
/** The reseller's paid Ground shipping (riabOrder.ts (f)), as text; '' when the session carries none. */
export const resellerShipText = (m: Record<string, string> | null | undefined): string => {
	const c = Number(m?.reseller_shipping_cents);
	return Number.isFinite(c) && c > 0 ? `$${(c / 100).toFixed(2)} (Ground)` : '';
};

// GHL CRM (Kevin 2026-12-04, pmseoaeo): a PAID reseller order upserts the buyer as a contact in the SMP main location
// with company, name, email, phone and address, tagged "RIAB Reseller" (+ "Resale cert missing" when none was uploaded).
// FAIL-SOFT: any GHL error (no token, network, 4xx/5xx, timeout) is logged and swallowed; it never touches the order,
// its emails or the webhook's answer to Stripe. Tags go through POST /contacts/{id}/tags (ADDITIVE) so an existing
// contact's other tags are never replaced by the upsert.
export const GHL_LOCATION_ID = 'oPP9m0hKJpU6cFB7yD9w';
export const GHL_BASE = 'https://services.leadconnectorhq.com';
export const GHL_RESELLER_TAG = 'RIAB Reseller';
export const GHL_CERT_MISSING_TAG = 'Resale cert missing';
type Addr = {
	line1?: string;
	line2?: string;
	city?: string;
	state?: string;
	postal_code?: string;
	country?: string;
};
export function ghlResellerContact(
	m: Record<string, string>,
	d: { email?: string; name?: string; phone?: string; address?: Addr },
): { contact: Record<string, unknown>; tags: string[] } | null {
	if (m?.reseller !== 'true' || !d.email) return null;
	const name = String(d.name ?? '').trim();
	const [firstName, ...rest] = name.split(/\s+/);
	const a = d.address ?? {};
	const contact: Record<string, unknown> = {
		locationId: GHL_LOCATION_ID,
		email: d.email,
		...(name ? { name, firstName, lastName: rest.join(' ') } : {}),
		...(d.phone ? { phone: d.phone } : {}),
		companyName: m.reseller_business ?? '',
		...(a.line1 ? { address1: [a.line1, a.line2].filter(Boolean).join(', ') } : {}),
		...(a.city ? { city: a.city } : {}),
		...(a.state ? { state: a.state } : {}),
		...(a.postal_code ? { postalCode: a.postal_code } : {}),
		...(a.country ? { country: a.country } : {}),
		source: 'RIAB reseller order (spiritmediapublishing.com)',
	};
	const tags = [GHL_RESELLER_TAG, ...(m.reseller_cert === 'on_file' ? [] : [GHL_CERT_MISSING_TAG])];
	return { contact, tags };
}
// ── TRANSLATION EDITION started (Kevin 2026-12-20 00:15Z: approved quote -> sign + pay -> the project starts
// automatically). store-checkout.ts translationCheckout opens these sessions (metadata kind translation_edition +
// envelope = the signed e-sign envelope). A PAID session = the project starts: the team notice below (same Mailgun
// path and recipient as every store sale) and the author's GHL contact (created by the intake, author-survey.js)
// gets GHL_TRANSLATION_TAG. An unpaid session never starts anything. No email to the author from here.
export const GHL_TRANSLATION_TAG = 'translation-project-started';
// PUBLISHING SERVICE (M29, Kevin L5607; spec jobs/briefs/m29-tbl-ebook-audiobook-buy-SPEC-20261224.md 2a): the
// publish-your-book ebook / audiobook fee is paid on the same sign-then-pay path (store-checkout.ts
// signedServiceCheckout, metadata kind publishing_service + service = the pricing door). Same start rule: PAID only,
// one team notice, the author's GHL contact tagged GHL_PUBLISHING_TAG, no email to the author.
export const GHL_PUBLISHING_TAG = 'publishing-project-started';
export const SIGNED_SERVICE_KINDS: readonly string[] = [
	'translation_edition',
	'publishing_service',
];
export function translationStartedNotice(s: any): { subject: string; body: string } | null {
	return s?.metadata?.kind === 'translation_edition' ? signedServiceStartedNotice(s) : null;
}
// ORDER (Kevin L5559: sign, pay, THEN upload): this notice's notified_at stamp (markNotified below) is what unlocks the
// author's file upload on the SMP page (functions/_lib/signed-order.js uploadGate). The files arrive in a second notice.
const uploadLine = (s: any) =>
	`Quoted word count: ${
		s?.metadata?.service === 'ebook-picture'
			? '(not needed: a picture book has one price)'
			: (s?.metadata?.quoted_words ?? '(none)')
	}\n` +
	'Files: the author uploads them on the SMP page now (unlocked by this paid notice); they arrive in a second notice.\n';
const envelopeLine = (envelope: string) =>
	`E-sign envelope: ${envelope}\n` +
	'The signing site is told about this payment automatically. A second notice comes only if that fails.\n';
/** An order with an audiobook is named in words too: the team must see that one payment covers both formats. */
const serviceWords = (service: string) => {
	const doors = publishingPricing.doors as Record<string, { label: string; service: string }>;
	const d = Object.hasOwn(doors, service) ? doors[service] : null;
	return d && d.service !== 'ebook' ? `${service} = ${d.label}` : service;
};
/** The team notice for a PAID signed-service session (either kind); null = not such a session, or not paid. */
export function signedServiceStartedNotice(s: any): { subject: string; body: string } | null {
	const kind = s?.metadata?.kind;
	if (!SIGNED_SERVICE_KINDS.includes(kind) || s?.payment_status !== 'paid') return null;
	const amount = ((s.amount_total ?? 0) / 100).toLocaleString('en-US', {
		style: 'currency',
		currency: (s.currency ?? 'usd').toUpperCase(),
	});
	const envelope = String(s.metadata?.envelope ?? '?');
	if (kind === 'publishing_service') {
		const service = String(s.metadata?.service ?? '?');
		return {
			subject: `Publishing service (${service}) PROJECT STARTED — ${amount}`,
			body:
				`A publishing service agreement (${service}) was signed and paid. The project has started.\n\n` +
				`Paid: ${amount}\nService: ${serviceWords(service)}\nAuthor: ${s.customer_details?.name ?? '(no name)'}\n` +
				`Author email: ${s.customer_details?.email ?? '(no email)'}\n` +
				envelopeLine(envelope) +
				`Stripe session: ${s.id ?? '?'}\n` +
				uploadLine(s),
		};
	}
	return {
		subject: `Translation Edition PROJECT STARTED — ${amount}`,
		body:
			`A Translation Edition agreement was signed and paid. The project has started.\n\n` +
			`Paid: ${amount}\nAuthor: ${s.customer_details?.name ?? '(no name)'}\n` +
			`Author email: ${s.customer_details?.email ?? '(no email)'}\n` +
			envelopeLine(envelope) +
			`Stripe session: ${s.id ?? '?'}\n` +
			uploadLine(s) +
			`\nClock: published within 30 days of receiving the payment and the book file, plus the author's proof review time.\n`,
	};
}
// ── THE E-SIGN APP HEARS OF THE PAYMENT (self-service paid orders, 2026-12-31) ───────────────────────────────────────
// Interface: community src/pages/api/esign/[action].ts selfServePaid. It records the payment (Pay disappears), applies
// the publisher's signature when the order waits for payment, and sends the executed copy. The same payment sent twice
// is safe there ({already:true}). It never blocks the payment confirmation: the team notice, the GHL tag and the
// notified_at stamp (which opens the upload) are done first. Then 503 is retried here, and after that by Stripe, which
// redelivers the event for up to 3 days as long as this endpoint answers 5xx. Every failure is mailed to the team.
export const ESIGN_PAID_URL = 'https://sign.spiritmediapublishing.com/api/esign/selfserve-paid';
export const ESIGN_RETRY_WAITS_MS: readonly number[] = [500, 1500];
/** confirmed; retry = may work later; final = a person has to look; test = a test payment, never sent. */
export type EsignConfirm = { state: 'confirmed' | 'retry' | 'final' | 'test'; error: string };
export async function confirmEsignPaid(
	secret: string | undefined,
	s: any,
	f: typeof fetch = fetch,
	waits: readonly number[] = ESIGN_RETRY_WAITS_MS,
): Promise<EsignConfirm> {
	// a test-mode payment must never mark a real agreement as paid
	if (s?.livemode === false || String(s?.id ?? '').startsWith('cs_test_'))
		return { state: 'test', error: '' };
	if (!secret) return { state: 'retry', error: 'secret_not_set' };
	if (String(s?.currency ?? 'usd').toLowerCase() !== 'usd')
		return { state: 'final', error: 'not_usd' };
	const body = JSON.stringify({
		envelope_id: s?.metadata?.envelope,
		payment_ref: s?.id,
		amount_cents: s?.amount_total,
	});
	for (let i = 0; ; i++) {
		let status: number;
		let out: { ok?: boolean; error?: string } | null;
		try {
			const r = await f(ESIGN_PAID_URL, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-selfserve-key': secret },
				body,
				redirect: 'manual',
				signal: AbortSignal.timeout(12000),
			});
			status = r.status;
			out = (await r.json().catch(() => null)) as typeof out;
		} catch {
			// The outcome is unknown and the app may still be working: leave the next try to Stripe's redelivery.
			return { state: 'retry', error: 'no_answer' };
		}
		if (status === 200 && out?.ok === true) return { state: 'confirmed', error: '' };
		const error = String(out?.error || `http_${status}`).slice(0, 80);
		if (status === 503 && i < waits.length) {
			await new Promise((r) => setTimeout(r, waits[i]));
			continue;
		}
		// 5xx, 429 and a 200 without ok:true may clear up; 3xx and 4xx are the app's final answer
		const later = status >= 500 || status === 429 || status === 200;
		return { state: later ? 'retry' : 'final', error };
	}
}
const ESIGN_ERROR_WORDS: Record<string, string> = {
	secret_not_set: 'the website setting ESIGN_SELFSERVE_SECRET is missing',
	no_answer: 'the signing site did not answer',
	forbidden: 'the shared key on the two sites is not the same',
	publisher_not_configured: 'the publisher signature is not set up on the signing site',
	delivery_failed: 'the payment is recorded, but the signed copy could not be emailed',
	delivery_in_progress: 'the payment is recorded, and the signed copy is still being sent',
	amount_mismatch: 'the amount paid is not the amount in the agreement',
	already_paid_by_another_payment:
		'this agreement was already paid by a different payment. The author may have paid twice. Compare both payments in Stripe; a refund is Kevin\u2019s decision',
	payment_used_for_another_order: 'this payment is already recorded on a different agreement',
	not_selfserve: 'this agreement was not made by a website order',
	illegal_state:
		'the agreement is not in a state that can be paid (for example not signed, or voided)',
	not_found: 'the signing site does not know this agreement',
	tampered: 'the signing site found the agreement record changed',
	not_usd: 'the payment is not in US dollars',
	bad_body: 'the signing site could not read the payment details the website sent',
	countersigner_required:
		'the signing site has no name or email for the publisher\u2019s automatic signature',
	try_again: 'the signing site had a temporary problem',
};
/** The team notice when the e-sign app did not confirm. Pure. */
export function esignFailedNotice(s: any, r: EsignConfirm): { subject: string; body: string } {
	const final = r.state === 'final';
	return {
		subject: final
			? 'ACTION NEEDED: a paid order was refused by the signing site'
			: 'Paid order not confirmed by the signing site yet (retrying)',
		body:
			`The card payment is confirmed. The signing site has not completed the agreement.\n\n` +
			`Reason: ${ESIGN_ERROR_WORDS[r.error] ?? 'see the code'} (${r.error})\n` +
			`E-sign envelope: ${s?.metadata?.envelope ?? '?'}\nStripe session: ${s?.id ?? '?'}\n` +
			`Paid: ${s?.amount_total ?? '?'} cents\nAuthor email: ${s?.customer_details?.email ?? '(no email)'}\n\n` +
			(final
				? 'This is not retried. A person has to look at the agreement. After fixing the cause, resend this event in Stripe (Developers, Webhooks) and it is tried again.\n'
				: 'It is retried automatically for up to 3 days. A notice follows when it goes through. If none arrives within a day, a person has to look.\n'),
	};
}
/** Tag the author's existing GHL contact (EMAIL ONLY identity, as author-survey.js). 'skipped' | 'ok' | 'failed'. */
export async function ghlTranslationStarted(
	token: string | undefined,
	email: string | undefined,
	f: typeof fetch = fetch,
	tag: string = GHL_TRANSLATION_TAG,
): Promise<'skipped' | 'ok' | 'failed'> {
	if (!token || !email || !email.includes('@')) return 'skipped';
	try {
		const headers = {
			Authorization: `Bearer ${token}`,
			Version: '2021-07-28',
			'Content-Type': 'application/json',
		};
		const signal = AbortSignal.timeout(8000);
		const up = await f(`${GHL_BASE}/contacts/upsert`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ locationId: GHL_LOCATION_ID, email: email.toLowerCase() }),
			signal,
		});
		const id = up.ok
			? ((await up.json()) as { contact?: { id?: string } })?.contact?.id
			: undefined;
		if (!id) return 'failed';
		const tg = await f(`${GHL_BASE}/contacts/${encodeURIComponent(id)}/tags`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ tags: [tag] }),
			signal,
		});
		return tg.ok ? 'ok' : 'failed';
	} catch (e) {
		console.error('ghl translation tag threw', e);
		return 'failed';
	}
}

/** Upsert + tag. Returns 'skipped' | 'ok' | 'failed'; never throws. */
export async function ghlResellerUpsert(
	token: string | undefined,
	m: Record<string, string>,
	d: { email?: string; name?: string; phone?: string; address?: Addr },
	f: typeof fetch = fetch,
): Promise<'skipped' | 'ok' | 'failed'> {
	try {
		const c = ghlResellerContact(m, d);
		if (!c) return 'skipped';
		if (!token) {
			console.error('ghl reseller upsert skipped: GHL_API_TOKEN not bound');
			return 'skipped';
		}
		const headers = {
			Authorization: `Bearer ${token}`,
			Version: '2021-07-28',
			'Content-Type': 'application/json',
		};
		const signal = AbortSignal.timeout(8000);
		const up = await f(`${GHL_BASE}/contacts/upsert`, {
			method: 'POST',
			headers,
			body: JSON.stringify(c.contact),
			signal,
		});
		if (!up.ok) {
			console.error('ghl reseller upsert failed', up.status, (await up.text()).slice(0, 300));
			return 'failed';
		}
		const id = ((await up.json()) as { contact?: { id?: string } })?.contact?.id;
		if (!id) return 'failed';
		const tg = await f(`${GHL_BASE}/contacts/${encodeURIComponent(id)}/tags`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ tags: c.tags }),
			signal,
		});
		if (!tg.ok) {
			console.error('ghl reseller tag failed', tg.status, (await tg.text()).slice(0, 300));
			return 'failed';
		}
		return 'ok';
	} catch (e) {
		console.error('ghl reseller upsert threw', e);
		return 'failed';
	}
}

export const resellerBuyerLine = (m: Record<string, string>) =>
	`Reseller order for ${m.reseller_business ?? 'your business'}: 40% off list, no sales tax.\n` +
	(m.reseller_cert === 'on_file'
		? `We received your resale certificate. Thank you.\n`
		: `A completed resale certificate (NC Form E-595E or the multistate/Streamlined certificate) is required before shipment. Please reply to this email with it attached.\n`);

// GIFT TO CHARITY on a RIAB order (SMP src/lib/riabOrder.ts (c); Kevin 2026-11-20 ~16:10Z optional gift designated CF /
// FOH / 50-50, ~16:20Z "receipted from spirit media charities with 100% going to the charities", ~16:25Z "Each order
// with donation receives 2 emails one for purchase confirmation. One for donation confirmation to be used as tax
// deductible receipt.", ~16:30Z "100% of the amount received"). The session carries metadata donation_cents (the gift),
// designation (cf|foh|split), fee_covered, donation_fee_cover_cents, donation_total_cents (what the donor gave = the
// receipt amount), donation_transfer_cents (what Spirit Media Charities receives). The gift is transferred to SMC's
// Stripe account by the charge itself; this webhook only tells people.
export const SMC_NAME = 'Spirit Media Charities';
export const SMC_EIN = '88-4352701';
export const SMC_FROM = 'Spirit Media Charities <receipts@send.spiritmediapublishing.com>';
export const SMC_ADDRESS = ['205 S Academy St Unit 3251', 'Cary, NC 27519', 'USA'].join('\n');
export const GIFT_COPY =
	'Receipted by Spirit Media Charities, a 501(c)(3). 100% of the amount Spirit Media Charities receives goes to the charity you choose (Cheyenne Foundation, Foundation of Hope, or split 50/50).';
const DESIGNATION: Record<string, string> = {
	cf: 'Cheyenne Foundation',
	foh: 'Foundation of Hope',
	split: 'Split 50/50: Cheyenne Foundation and Foundation of Hope',
};
const usd = (c: number) =>
	(c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export type Gift = {
	gift: number;
	cover: number;
	total: number;
	transfer: number;
	designation: string;
	label: string;
	cf: number;
	foh: number;
};
/** The gift on a session, or null (no gift, or metadata that does not describe one). */
export function giftOf(m: Record<string, string> | null | undefined): Gift | null {
	const gift = Number(m?.donation_cents);
	const d = String(m?.designation ?? '');
	if (!Number.isInteger(gift) || gift <= 0 || !DESIGNATION[d]) return null;
	const cover = Number(m?.donation_fee_cover_cents) || 0;
	const total = Number(m?.donation_total_cents) || gift + cover;
	const transfer = Number(m?.donation_transfer_cents) || gift;
	const foh = d === 'foh' ? total : d === 'split' ? Math.floor(total / 2) : 0;
	return {
		gift,
		cover,
		total,
		transfer,
		designation: d,
		label: DESIGNATION[d],
		cf: total - foh,
		foh,
	};
}
/** The designation as the receipt and the notice print it: each charity's part of what the donor gave. */
export const giftSplit = (g: Gift) =>
	g.designation === 'split'
		? `  Cheyenne Foundation: ${usd(g.cf)}\n  Foundation of Hope: ${usd(g.foh)}`
		: `  ${g.label}: ${usd(g.total)}`;
/** The SEPARATE tax receipt from Spirit Media Charities. Stands alone: name, date, amount, designation, EIN, IRS line. */
export function giftReceipt(
	g: Gift,
	donor: string,
	date: string,
	ref: string,
): { subject: string; text: string } {
	return {
		subject: `Your gift receipt from Spirit Media Charities — ${usd(g.total)}`,
		text:
			`Thank you for your gift.\n\n` +
			`DONATION RECEIPT\n` +
			`Donor: ${donor}\n` +
			`Date of gift: ${date}\n` +
			`Amount of gift: ${usd(g.total)}` +
			(g.cover > 0
				? ` (your gift of ${usd(g.gift)} plus ${usd(g.cover)} you added to cover the card processing fee)`
				: '') +
			`\n` +
			`Designation: ${g.label}\n${giftSplit(g)}\n` +
			`Receipt reference: ${ref}\n\n` +
			`${GIFT_COPY}\n\n` +
			`No goods or services were provided in exchange for this gift. (Any books on the same order were purchased\n` +
			`separately from Spirit Media Publishing and are not part of this gift.)\n\n` +
			`Spirit Media Charities is a tax-exempt organization under section 501(c)(3) of the Internal Revenue Code,\n` +
			`EIN ${SMC_EIN}. Your gift is tax-deductible to the extent allowed by law. Please keep this receipt for your records.\n\n` +
			`${SMC_NAME}\n${SMC_ADDRESS}\n`,
	};
}

function hexToBytes(hex: string): Uint8Array | null {
	if (hex.length % 2 !== 0) return null;
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		const b = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
		if (Number.isNaN(b)) return null;
		out[i] = b;
	}
	return out;
}
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

// Verify Stripe's "t=…,v1=…" signature over "<t>.<rawBody>" (HMAC-SHA256).
async function verify(raw: string, header: string, secret: string): Promise<boolean> {
	const parts = Object.fromEntries(
		header.split(',').map((s) => s.trim().split('=', 2) as [string, string]),
	);
	const t = Number(parts.t);
	if (!Number.isFinite(t) || Math.abs(Math.floor(Date.now() / 1000) - t) > 300) return false;
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	);
	const sig = new Uint8Array(
		await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`)),
	);
	const v1 = hexToBytes(parts.v1 ?? '');
	return !!v1 && timingSafeEqual(sig, v1);
}

// THE CLAIM (duplicate safety, see the header). One Idempotency-Key per session, shared by every endpoint; the body
// names the endpoint, so a second endpoint's claim is a DIFFERENT request under the same key and Stripe refuses it
// (400 idempotency_error) while the first is stored. Stripe keeps keys 24h; the claim is also written to the session
// (metadata notify_claim) and read back first, so a redelivery days later still sees who owns it.
export const CLAIM_BY = 'smp-store-webhook';
export const claimKey = (sid: string) => `store-notify-claim-${sid}`;
export type Claim = 'ours' | 'theirs' | 'done' | 'retry';
export async function claimSession(
	key: string | undefined,
	sid: string,
	by = CLAIM_BY,
): Promise<Claim> {
	if (!key || !sid) return 'ours'; // no key bound (tests, preview without Stripe): nothing to coordinate with
	const auth = { Authorization: `Bearer ${key}` };
	try {
		const g = await fetch(
			`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sid)}`,
			{ headers: auth },
		);
		if (g.ok) {
			const m = ((await g.json()) as { metadata?: Record<string, string> }).metadata ?? {};
			if (m.notified_at) return 'done';
			if (m.notify_claim && m.notify_claim !== by) return 'theirs';
		}
		const r = await fetch(
			`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sid)}`,
			{
				method: 'POST',
				headers: {
					...auth,
					'Content-Type': 'application/x-www-form-urlencoded',
					'Idempotency-Key': claimKey(sid),
				},
				body: new URLSearchParams({ 'metadata[notify_claim]': by }),
			},
		);
		if (r.ok) return 'ours';
		const e = ((await r.json().catch(() => ({}))) as { error?: { type?: string } }).error;
		if (r.status === 400 && e?.type === 'idempotency_error') return 'theirs';
		return 'retry'; // 409 (the other claim is in flight) or Stripe unreachable: let Stripe redeliver
	} catch {
		return 'retry';
	}
}

/** The HTML part of an order email. ONE EMAIL STANDARD (Kevin L5674 2026-12-24): the e-sign email design, same words as
 *  the text part. Other brands keep today's look until Kevin rules on them: The Believer's Library sales and the Spirit
 *  Media Charities gift receipt. */
export function orderMailHtml(body: string, opts: { from?: string; tblLockup?: boolean }): string {
	if (!body.startsWith(TBL_ORDER_LINE) && opts.from !== SMC_FROM)
		return storeMailHtml(body, SIGNATURE);
	return `${opts.tblLockup ? TBL_LOCKUP_HTML : ''}<pre style="font:14px/1.5 ui-monospace,monospace">${body
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')}</pre>`;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
	const ack = () => new Response('ok', { status: 200 });
	// A 5xx makes Stripe redeliver this event with backoff for up to 3 days. Used only
	// when an email actually failed: the old code swallowed that, so a Mailgun outage
	// meant an order nobody was ever told about. If one of the two sends succeeded, the
	// retry re-sends it — a duplicate confirmation is a far smaller harm than a lost
	// order, and the reconciler (fhb-order-reconcile.py) catches anything that stays
	// unsent past the retry window.
	const retry = () => new Response('email failed — please retry', { status: 500 });
	const raw = await request.text();
	const sig = request.headers.get('stripe-signature') ?? '';

	if (!env.STRIPE_STORE_WEBHOOK_SECRET) return ack(); // not configured yet
	if (!(await verify(raw, sig, env.STRIPE_STORE_WEBHOOK_SECRET))) {
		return new Response('bad signature', { status: 400 });
	}

	let event: any;
	try {
		event = JSON.parse(raw);
	} catch {
		return ack();
	}
	if (event?.type !== 'checkout.session.completed') return ack();
	const s = event.data?.object ?? {};
	// Both checkout paths land here: the retired 25-copy /print-checkout stamps
	// `print_bulk`, the live /dvc-checkout stamps `dvc_print`. Matching only the
	// former meant NO /print order notified anyone between the mix-and-match
	// rewrite and 2026-09-03, when a customer asked why he got no confirmation.
	// eBook sales (`ebook_direct`) reached this endpoint too and were dropped: no
	// notification to us, no record, and the buyer's only route to their download
	// was the success page — close that tab and the link was gone, because no email
	// ever carried it. Handled below, before the print-shaped fields are read.
	const kind = s?.metadata?.kind;
	// TBL_DELIVERED_KINDS (I22 2026-11-23): TBL's own sales (audiobook, language eBook, series bundle). TBL delivers
	// them (My Library) and emails the buyer; here only Kevin's sale notice, once (below, before the print fields).
	if (
		kind !== 'print_bulk' &&
		kind !== 'dvc_print' &&
		kind !== 'ebook_direct' &&
		!SIGNED_SERVICE_KINDS.includes(kind) &&
		!TBL_DELIVERED_KINDS.includes(kind)
	)
		return ack();
	// A Translation Edition / publishing service session that is not PAID starts nothing (acknowledged, no notice,
	// no tag, no claim).
	if (SIGNED_SERVICE_KINDS.includes(kind) && !signedServiceStartedNotice(s)) return ack();

	const email = s.customer_details?.email ?? '(no email)';
	// Stripe moved the collected address to collected_information.shipping_details;
	// top-level shipping_details is null on current API versions. Try newest first.
	const ship =
		s.collected_information?.shipping_details ?? s.shipping_details ?? s.customer_details ?? {};
	const name = ship.name ?? s.customer_details?.name ?? '(no name)';
	const amount = ((s.amount_total ?? 0) / 100).toLocaleString('en-US', {
		style: 'currency',
		currency: (s.currency ?? 'usd').toUpperCase(),
	});
	const tax = s.total_details?.amount_tax
		? (s.total_details.amount_tax / 100).toLocaleString('en-US', {
				style: 'currency',
				currency: 'USD',
			})
		: '$0.00';
	const m = s.metadata ?? {};
	const gift = giftOf(m);
	const phone: string | undefined = s.customer_details?.phone || undefined;
	const destCode: string | undefined = ship.address?.country;
	const site = countryFor(destCode);

	// Duplicate safety: exactly one endpoint (this one or FHB /print-webhook) sends for a session.
	const claim = await claimSession(env.STRIPE_STORE_SECRET_KEY, s.id ?? '');
	// A signed order that was already notified still goes on: the e-sign app may not have confirmed it yet (below).
	const signedKind = SIGNED_SERVICE_KINDS.includes(kind);
	if ((claim === 'done' || claim === 'theirs') && !signedKind) return ack();
	if (claim === 'retry') return new Response('claim pending — please retry', { status: 503 });

	// Stamp the session once its emails are away. This is what makes an un-notified
	// order *findable*: fhb-order-reconcile.py sweeps paid sessions missing
	// `notified_at` and sends them itself. Stripe holds the mark, so there is no
	// second ledger to drift out of step with the orders it describes. Best-effort —
	// a failed stamp only costs a duplicate send from the reconciler, never a miss.
	const stamp = async (field: string, value: string) => {
		if (!env.STRIPE_STORE_SECRET_KEY || !s.id) return;
		try {
			await fetch(`https://api.stripe.com/v1/checkout/sessions/${s.id}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${env.STRIPE_STORE_SECRET_KEY}`,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: new URLSearchParams({ [`metadata[${field}]`]: value }),
			});
		} catch {
			/* the reconciler is the backstop */
		}
	};
	const markNotified = () => stamp('notified_at', new Date().toISOString());

	// Returns whether the message was actually accepted, so a failed send can be
	// escalated rather than swallowed (see the retry note at the end of the handler).
	const send = async (
		to: string,
		subject: string,
		body: string,
		replyTo?: string,
		opts: { from?: string; bcc?: string; tblLockup?: boolean } = {},
	) => {
		if (!env.MAILGUN_API_KEY) return false;
		const domain = env.MAILGUN_SENDING_DOMAIN || 'send.spiritmediapublishing.com';
		const form = new URLSearchParams();
		form.set('from', opts.from ?? NOTIFY_FROM);
		if (opts.bcc) form.set('bcc', opts.bcc);
		form.set('to', to);
		form.set('subject', subject);
		form.set('text', body);
		form.set('html', orderMailHtml(body, opts));
		form.set('o:tracking', 'no');
		if (replyTo) form.set('h:Reply-To', replyTo);
		try {
			const r = await fetch(`https://api.mailgun.net/v3/${domain}/messages`, {
				method: 'POST',
				headers: {
					Authorization: `Basic ${btoa(`api:${env.MAILGUN_API_KEY}`)}`,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: form,
			});
			return r.ok;
		} catch {
			return false;
		}
	};

	if (signedKind) {
		const team = env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT;
		if (claim === 'ours') {
			const n = signedServiceStartedNotice(s) as { subject: string; body: string };
			const ok = await send(team, n.subject, n.body);
			if (!ok) return retry();
			await ghlTranslationStarted(
				env.GHL_API_TOKEN,
				s.customer_details?.email,
				fetch,
				kind === 'publishing_service' ? GHL_PUBLISHING_TAG : GHL_TRANSLATION_TAG,
			);
			await markNotified();
		}
		// The payment is confirmed (notice, tag, stamp). Now the e-sign app: esign_confirmed_at = done, esign_alert = the
		// last failure the team was told about, so a redelivery neither repeats the call nor the mail. The event carries
		// the session as it was at payment, so the stamps are read fresh; unreadable = call again (safe to repeat).
		let seen: Record<string, string> = {};
		if (env.STRIPE_STORE_SECRET_KEY && s.id) {
			try {
				const g = await fetch(
					`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(s.id)}`,
					{ headers: { Authorization: `Bearer ${env.STRIPE_STORE_SECRET_KEY}` } },
				);
				if (g.ok) seen = ((await g.json()) as { metadata?: typeof seen }).metadata ?? {};
			} catch {
				/* call again */
			}
		}
		if (seen.esign_confirmed_at) return ack();
		const c = await confirmEsignPaid(env.ESIGN_SELFSERVE_SECRET, s);
		if (c.state === 'test') return ack();
		if (c.state === 'confirmed') {
			await stamp('esign_confirmed_at', new Date().toISOString());
			if (seen.esign_alert)
				await send(
					team,
					'Resolved: the signing site confirmed the paid order',
					`The earlier notice is settled. Nothing to do.\n\nE-sign envelope: ${m.envelope ?? '?'}\nStripe session: ${s.id ?? '?'}\n`,
				);
			return ack();
		}
		console.error('esign selfserve-paid not confirmed', c.state, c.error, s.id);
		const code = `${c.state}:${c.error}`;
		// A retry that fails again is quiet (the team was told once); a refusal is always told.
		if (c.state === 'final' || !seen.esign_alert?.startsWith('retry')) {
			const n = esignFailedNotice(s, c);
			if (!(await send(team, n.subject, n.body))) return retry();
			await stamp('esign_alert', code);
		}
		return c.state === 'final'
			? ack()
			: new Response('e-sign app not confirmed — please retry', { status: 503 });
	}

	if (TBL_DELIVERED_KINDS.includes(kind)) {
		const label =
			kind === 'audiobook_direct'
				? 'Audiobook'
				: kind === 'ebook_bundle'
					? 'eBook bundle'
					: 'eBook';
		const sku: string | undefined = m.audiobook_sku || m.bundle_sku || m.ebook_sku || undefined;
		const title = /(?:^|\|)title=([^|]*)/.exec(m.book_1 ?? '')?.[1] || sku || label;
		const ok = await send(
			env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT,
			`${kind === 'audiobook_direct' ? '🎧' : '📖'} ${label} sale — ${amount}`,
			`New ${label.toLowerCase()} sale — ${title}\n\n` +
				`Total: ${amount}\nCustomer email: ${email}\nStripe session: ${s.id ?? '?'}\n` +
				`${label} SKU: ${sku ?? '?'}\n` +
				`Delivered by The Believer's Library (My Library); no SMP email to the buyer.\n`,
			email !== '(no email)' ? email : undefined,
		);
		if (ok) {
			await markNotified();
			return ack();
		}
		return retry();
	}

	// eBook: no address, no production run — the buyer needs their download link in
	// writing, because the success page is otherwise the only place it ever appears.
	if (kind === 'ebook_direct') {
		// A book's eBook (metadata ebook_sku, SMP /store-checkout) gets the SIGNED link on its shop window's own site
		// (src/lib/ebookLink.ts); the Bible eBook keeps its v1 session link on FHB.
		const ebookSku: string | undefined = m.ebook_sku || undefined;
		const bookTitle = ebookSku ? (EBOOK_SKUS[ebookSku]?.title ?? ebookSku) : "Father's Heart Bible";
		// With SMP's signing secret bound the link is the v2 SIGNED link; without it, the session link (the success
		// redirect's own form, which /ebook-download re-reads from Stripe and signs on click), never a link that cannot work.
		const origin = windowOrigin(buyerBrand(m, amount).window);
		const sessionLink = `${ebookSku ? origin : 'https://fathersheartbible.com'}/ebook-download?s=${encodeURIComponent(s.id ?? '')}`;
		const link = ebookSku
			? env.EBOOK_LINK_SECRET
				? await ebookLinkUrl(env.EBOOK_LINK_SECRET, origin, s.id ?? '', ebookSku)
				: /^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(s.id ?? '')
					? sessionLink
					: null
			: sessionLink;
		if (!link) return retry(); // unsignable (no secret / malformed session): never email a link that cannot work
		const okKevin = await send(
			env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT,
			`📖 eBook sale — ${amount}`,
			`New eBook sale — ${bookTitle}\n\n` +
				`Total: ${amount}\nCustomer email: ${email}\nStripe session: ${s.id ?? '?'}\n` +
				(ebookSku ? `eBook SKU: ${ebookSku} · window: ${buyerBrand(m, amount).window}\n` : ''),
			email !== '(no email)' ? email : undefined,
		);
		const okCust =
			email === '(no email)' ||
			(await send(
				email,
				buyerBrand(m, amount).tbl
					? `${TBL_ORDER_LINE} — ${ebookSku ? bookTitle : 'Father’s Heart Bible'}`
					: `Your eBook — ${ebookSku ? bookTitle : 'Father’s Heart Bible'}`,
				`${buyerBrand(m, amount).heading}Thank you — your eBook is ready.\n\n` +
					(ebookSku ? `${bookTitle}\n\n` : '') +
					`Download it here (the link stays valid, so keep this email):\n${link}\n\n` +
					`It's a DRM-free EPUB — open it in Apple Books, Google Play Books,\n` +
					`or any reader. Total paid: ${amount}\n\n` +
					`Order reference: ${s.id ?? '?'}\n\n` +
					`Trouble opening it? Just reply to this email.\n\n${signoffBlock(buyerBrand(m, amount).signoff)}${SIGNATURE}\n`,
				BUYER_REPLY_TO,
				{ tblLockup: buyerBrand(m, amount).tbl },
			));
		if (okKevin && okCust) {
			await markNotified();
			// author notice (fail-soft, sent once: only after the order is marked notified, so a retry never repeats it)
			if (ebookSku)
				for (const n of authorNotices(`${ebookSku}:1`, orderDate(s.created as number)))
					if (!(await send(n.to, n.subject, n.text))) console.log('author notice failed', ebookSku);
			return ack();
		}
		return retry();
	}

	// ONE CHECKOUT FOR PRINT + EBOOK (plan s8d #3): a print order that also sold a book's eBook (engine mixedCheckoutForm:
	// metadata ebook_sku). The buyer gets the eBook's signed link now, in its own email, ONCE (ebook_sent_at on the session,
	// so a retry of the print notice below never sends it twice); the print part then goes on exactly as any print order.
	// A Stripe redelivery carries the FROZEN event payload (no ebook_sent_at), so after a print-email failure (5xx below)
	// the live session is read: the stamp there means the eBook already went (deploy 03:55Z M10: never twice).
	let ebookSentLive = false;
	if (
		kind === 'dvc_print' &&
		m.ebook_sku &&
		!m.ebook_sent_at &&
		env.STRIPE_STORE_SECRET_KEY &&
		s.id
	) {
		try {
			const g = await fetch(
				`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(s.id)}`,
				{
					headers: { Authorization: `Bearer ${env.STRIPE_STORE_SECRET_KEY}` },
				},
			);
			if (g.ok)
				ebookSentLive = Boolean(
					((await g.json()) as { metadata?: Record<string, string> }).metadata?.ebook_sent_at,
				);
		} catch {
			/* unreadable: fall through (a duplicate eBook link is a smaller harm than none) */
		}
	}
	if (
		kind === 'dvc_print' &&
		m.ebook_sku &&
		!m.ebook_sent_at &&
		!ebookSentLive &&
		email !== '(no email)'
	) {
		const ebookSku: string = m.ebook_sku;
		const bookTitle = EBOOK_SKUS[ebookSku]?.title ?? ebookSku;
		const origin = windowOrigin(buyerBrand(m, amount).window);
		const link = env.EBOOK_LINK_SECRET
			? await ebookLinkUrl(env.EBOOK_LINK_SECRET, origin, s.id ?? '', ebookSku)
			: /^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(s.id ?? '')
				? `${origin}/ebook-download?s=${encodeURIComponent(s.id ?? '')}`
				: null;
		if (!link) return retry();
		const ok = await send(
			email,
			buyerBrand(m, amount).tbl
				? `${TBL_ORDER_LINE} — ${bookTitle} (eBook)`
				: `Your eBook — ${bookTitle}`,
			`${buyerBrand(m, amount).heading}Thank you — your eBook is ready.\n\n${bookTitle}\n\n` +
				`Download it here (the link stays valid, so keep this email):\n${link}\n\n` +
				`It's a DRM-free EPUB — open it in Apple Books, Google Play Books,\nor any reader. ` +
				`Your printed copies ship separately; their confirmation comes in its own email.\n\n` +
				`Order reference: ${s.id ?? '?'}\n\n` +
				`Trouble opening it? Just reply to this email.\n\n${signoffBlock(buyerBrand(m, amount).signoff)}${SIGNATURE}\n`,
			BUYER_REPLY_TO,
		);
		if (!ok) return retry();
		if (env.STRIPE_STORE_SECRET_KEY && s.id) {
			try {
				await fetch(`https://api.stripe.com/v1/checkout/sessions/${s.id}`, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${env.STRIPE_STORE_SECRET_KEY}`,
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					body: new URLSearchParams({ 'metadata[ebook_sent_at]': new Date().toISOString() }),
				});
			} catch {
				/* a retry may resend the eBook link once; never a reason to drop the print notice */
			}
		}
	}

	// One store (Kevin 2026-11-20 ~16:07Z): every order notice is headed Spirit Media Publishing; the window is logged below.
	const text =
		`New print order — Spirit Media Publishing\n\n` +
		`Shop window: ${buyerBrand(m, amount).window === 'smp' ? 'spiritmediapublishing.com' : 'fathersheartbible.com'}\n` +
		`Total: ${amount} (incl. tax ${tax})\n` +
		`Copies: ${m.total ?? '?'}  ·  Discount: ${m.pct_off ?? '?'}% off${m.offer === 'first_order' ? ' (first order, WELCOME15)' : m.offer === 'volume' ? ' (volume)' : ''}\n` +
		`Editions:\n${fmtOrder(readBreakdown(m))}\n` +
		`${ingramLines(readBreakdown(m))}\n` +
		`Ship to:\n${name}\n${fmtAddr(ship.address)}\n\n` +
		`Customer email: ${email}\n` +
		`Phone (pass to the Ingram order, carriers call international buyers): ${phone ?? '*** MISSING: email the buyer before placing the order ***'}\n` +
		`Ingram print site for ${destCode ?? '?'}: ${site ? `${site.printSite} (${site.name}, config rate ${site.shippingRate.value} ${site.shippingRate.currency})` : '*** country not in the live ship list: check before ordering ***'}\n` +
		`Stripe session: ${s.id ?? '?'}\n` +
		(preorderDate(m)
			? `\nPRE-ORDER: paid now, ships at release ${m.ship_after} (${preorderDate(m)}). SKUs: ${m.preorder_skus ?? '?'}\n` +
				`Do NOT place with Ingram before ${m.ship_after} minus the print lead time.\n`
			: '') +
		resellerNotice(m) +
		(gift
			? `\nGIFT TO CHARITY (Spirit Media Charities receipts it; NOT SMP revenue)\n` +
				`Designation: ${gift.designation} = ${gift.label}\n${giftSplit(gift)}\n` +
				`Donor gave: ${usd(gift.total)}${gift.cover > 0 ? ` (gift ${usd(gift.gift)} + fee cover ${usd(gift.cover)})` : ' (fee not covered)'}\n` +
				`Transferred to Spirit Media Charities: ${usd(gift.transfer)}\n` +
				`Books total (Total minus the gift): ${usd((s.amount_total ?? 0) - gift.total)}\n` +
				`Tax receipt emailed to the donor from Spirit Media Charities (copy to this address).\n`
			: '');
	// The buyer's own confirmation. Until 2026-09-03 we sent the customer NOTHING —
	// Stripe's payment receipt was the only thing they ever received, so a buyer had
	// no confirmation their ORDER (as opposed to their payment) existed.
	const brand = buyerBrand(m, amount);
	const custText =
		`${brand.heading}Thank you for your order.\n\n` + // Kevin 2026-11-24: "orders need to say Thank you for your order"
		`What you ordered:\n${fmtOrder(readBreakdown(m))}\n\n` +
		`Total paid: ${amount}\n` +
		(m.reseller === 'true' ? resellerBuyerLine(m) : '') +
		(gift
			? `This includes your ${usd(gift.total)} gift to charity; Spirit Media Charities is emailing you its receipt separately.\n`
			: '') +
		`Order reference: ${s.id ?? '?'}\n\n` +
		`Shipping to:\n${name}\n${fmtAddr(ship.address)}\n` +
		`Phone for the delivery carrier: ${phone ?? '(none on file, please reply with one)'}\n\n` +
		(preorderDate(m)
			? preorderBuyerLine(preorderDate(m) as string)
			: m.reseller === 'true' && resellerShipText(m)
				? `Shipping: ${resellerShipText(m)}. Larger orders take about 3–4 weeks to reach you.\n\n`
				: Number(m.total) > 9
					? `Shipping is free. Larger bulk orders take about 3–4 weeks to reach you.\n\n`
					: `Shipping is free, and most orders arrive within 7–10 days.\n\n`) +
		`Need to change or ask about this order? Just reply to this email and it comes\n` +
		`straight to us — please include your order reference above.\n\n` +
		`${signoffBlock(brand.signoff)}${SIGNATURE}\n`;

	const okKevin = await send(
		env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT,
		`📚 ${preorderDate(m) ? 'PRE-ORDER ' : ''}Print order — ${m.total ?? '?'} copies · ${amount}`,
		text,
		email !== '(no email)' ? email : undefined,
	);
	const okCust =
		email === '(no email)' ||
		(await send(email, brand.subject, custText, BUYER_REPLY_TO, { tblLockup: brand.tbl }));
	// An order WITH a gift: a SECOND, separate email, the tax receipt from Spirit Media Charities; a copy goes to the
	// order notice address for SMC's books. A gift-free order sends nothing more.
	let okGift = true;
	if (gift) {
		const donor = s.customer_details?.name || name;
		const date = new Date(
			((s.created as number) || Math.floor(Date.now() / 1000)) * 1000,
		).toLocaleDateString('en-US', {
			year: 'numeric',
			month: 'long',
			day: 'numeric',
			timeZone: 'America/New_York',
		});
		const r = giftReceipt(gift, donor, date, s.id ?? '?');
		okGift =
			email === '(no email)'
				? await send(
						env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT,
						`[no donor email] ${r.subject}`,
						r.text,
						undefined,
						{ from: SMC_FROM },
					)
				: await send(email, r.subject, r.text, BUYER_REPLY_TO, {
						from: SMC_FROM,
						bcc: env.PRINT_ORDER_NOTIFY_TO || NOTIFY_TO_DEFAULT,
					});
	}

	// GHL CRM for a paid reseller order: fail-soft, never changes the outcome below
	if (m.reseller === 'true')
		await ghlResellerUpsert(env.GHL_API_TOKEN, m, {
			email: email !== '(no email)' ? email : undefined,
			name: s.customer_details?.name || (name !== '(no name)' ? name : undefined),
			phone,
			address: ship.address ?? s.customer_details?.address,
		});

	if (okKevin && okCust && okGift) {
		await markNotified();
		// author notice (fail-soft, once: after the order is marked notified). Print copies + a mixed order's eBook.
		for (const n of authorNotices(
			[readBreakdown(m), m.ebook_sku ? `${m.ebook_sku}:1` : ''].filter(Boolean).join(','),
			orderDate(s.created as number),
		))
			if (!(await send(n.to, n.subject, n.text))) console.log('author notice failed', s.id);
		return ack();
	}
	return retry();
};
