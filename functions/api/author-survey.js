// Cloudflare Pages Function — Author Motive Survey → GoHighLevel
//
// Receives the /contact "Getting to Know You" survey submission and upserts a
// GHL contact (SMP location) with the six survey answers mapped to custom
// fields, tagged "author-motive-survey". The GHL token lives ONLY in the CF
// Pages environment (env.GHL_API_TOKEN) — never in the browser.
//
// Deployed automatically by `wrangler pages deploy dist/` (run from the repo
// root) because a root-level functions/ directory is compiled into the Pages
// Worker alongside the static assets. Route: POST /api/author-survey

import PS_PRICING from '../../src/data/publishing-service-pricing.json';
import TI_PRICING from '../../src/data/translation-pricing.json';
import { wrapMailHtml } from '../../src/lib/emailShell.ts';
import {
	AUDIO_DOORS,
	agreementReady,
	doorOrderable,
	orderDoor,
	psPrice,
} from '../../src/lib/format-price.js';
import {
	flatPrice,
	requoteCheck,
	stripeGetSession,
	uploadGate,
	uploadNotice,
	verifyUploadTicket,
} from '../_lib/signed-order.js';
import { agreementPaid } from '../store-checkout.ts';

const GHL_LOCATION_ID = 'oPP9m0hKJpU6cFB7yD9w';
const MAILGUN_DOMAIN = 'notify.spiritmediapublishing.com';
const FROM = 'SMP Author Survey <survey@notify.spiritmediapublishing.com>';
const DEFAULT_TO = 'kevin@spiritmediapublishing.com';
const esc = (x) =>
	String(x == null ? '' : x)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');

// Answer key → GHL custom field ID (created 2026-07-21 for the SMP location).
const FIELD_IDS = {
	lookingFor: 'iHEUIbJL6zjQRz6Kx8za', // Author Survey — What are you looking for in a publisher
	worthItScale: 'qRvX1BneydZiHLI5eU87', // Author Survey — Worth it if no dollars (1-10)
	worthItWhy: '2Z4BAjdMj3uw0YunA0yP', // Author Survey — Worth it, why
	investmentScale: 'fX0nBIy6GXnJvavAxtS0', // Author Survey — Investment readiness (1-10)
	investmentWhy: 'QjvP5mGaIZtXUS8Yinv7', // Author Survey — Investment readiness, why
	writingFor: 'F3ZbCt8EYOv0MuBUW7Ts', // Author Survey — Who are you writing for and why
	whyYes: 'GkXuUOsMZ6RFDf36Wfyz', // Author Survey — What would make you say yes
};

const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

export async function onRequestPost({ request, env }) {
	// ORDER (Kevin L5559): the book files come LAST, after e-sign and a PAID, webhook-confirmed payment.
	// ?upload=status (JSON {session, ut}) answers whether the upload is open; ?upload=files takes the files.
	const upload = new URL(request.url).searchParams.get('upload');
	if (upload === 'status') return uploadStatus(request, env);
	if (upload === 'files') return uploadIntake(request, env);
	// Author offer sign-up (/take-your-book-to-the-nations/, master plan M12) posts multipart to ?offer=author.
	if (new URL(request.url).searchParams.get('offer') === 'author') {
		return authorOfferIntake(request, env);
	}
	// Translation Edition intake (/translate-your-book/) arrives here as multipart form data
	// (it carries files). The JSON survey path below is unchanged.
	if ((request.headers.get('content-type') || '').includes('multipart/form-data')) {
		return translationIntake(request, env);
	}
	const token = env.GHL_API_TOKEN;
	if (!token) return json({ ok: false, error: 'Server not configured.' }, 500);

	let body;
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}

	// Honeypot: bots fill hidden fields; humans leave them empty.
	if (body.website_hp) return json({ ok: true });

	const name = (body.name || '').trim();
	const email = (body.email || '').trim();
	const phone = (body.phone || '').trim();

	if (!name || !email) {
		return json({ ok: false, error: 'Please share your name and email.' }, 400);
	}

	const [firstName, ...rest] = name.split(/\s+/);
	const lastName = rest.join(' ');

	// Q1 arrives as an array of selected labels (+ optional "Other" text).
	const lookingFor = Array.isArray(body.lookingFor)
		? body.lookingFor.filter(Boolean).join('; ')
		: body.lookingFor || '';

	const customFields = [
		{ id: FIELD_IDS.lookingFor, field_value: lookingFor },
		{ id: FIELD_IDS.worthItScale, field_value: String(body.worthItScale ?? '') },
		{ id: FIELD_IDS.worthItWhy, field_value: (body.worthItWhy || '').trim() },
		{ id: FIELD_IDS.investmentScale, field_value: String(body.investmentScale ?? '') },
		{ id: FIELD_IDS.investmentWhy, field_value: (body.investmentWhy || '').trim() },
		{ id: FIELD_IDS.writingFor, field_value: (body.writingFor || '').trim() },
		{ id: FIELD_IDS.whyYes, field_value: (body.whyYes || '').trim() },
	].filter((f) => f.field_value !== '');

	const payload = {
		locationId: GHL_LOCATION_ID,
		firstName,
		lastName,
		name,
		email,
		phone,
		source: 'Author Motive Survey (website)',
		tags: ['author-motive-survey'],
		customFields,
	};

	try {
		const res = await fetch('https://services.leadconnectorhq.com/contacts/upsert', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				Version: '2021-07-28',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(payload),
		});

		if (!res.ok) {
			const detail = await res.text();
			console.log('GHL upsert failed', res.status, detail);
			return json({ ok: false, error: 'We could not save your responses. Please try again.' }, 502);
		}

		// Notify the team directly via Mailgun (reliable; independent of GHL workflow).
		if (env.MAILGUN_API_KEY) {
			// Full survey questions paired with the person's answers.
			const worthWhy = (body.worthItWhy || '').trim();
			const investWhy = (body.investmentWhy || '').trim();
			const rows = [
				['What are you looking for in a partner?', lookingFor || '—'],
				[
					'If your message reached the nations but never earned you a dollar, would it still be worth it? (1 = no · 10 = absolutely)',
					(body.worthItScale ? `${body.worthItScale} / 10` : '—') +
						(worthWhy ? `\n\nWhy: ${worthWhy}` : ''),
				],
				[
					'Taking your message to the nations takes real investment. Where are you today? (1 = someone else funds it · 10 = whatever it takes)',
					(body.investmentScale ? `${body.investmentScale} / 10` : '—') +
						(investWhy ? `\n\nWhy: ${investWhy}` : ''),
				],
				[
					'Who is the one person or people this message is for — and why?',
					(body.writingFor || '').trim() || '—',
				],
				[
					'What would make you say yes to us publishing and/or marketing your message?',
					(body.whyYes || '').trim() || '—',
				],
			];
			const html = wrapMailHtml(`
				<h2 style="margin:0 0 4px;">New Author Motive Survey — ${esc(name)}</h2>
				<div style="color:#78716c;font-size:13px;margin-bottom:14px;">${esc(email)}${phone ? ' · ' + esc(phone) : ''}</div>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
					<tr style="background:#fafaf9;">
						<th style="text-align:left;padding:8px 12px;font-size:12px;color:#78716c;text-transform:uppercase;letter-spacing:.04em;">Question</th>
						<th style="text-align:left;padding:8px 12px;font-size:12px;color:#78716c;text-transform:uppercase;letter-spacing:.04em;">Response</th>
					</tr>
					${rows.map((r) => `<tr><td style="vertical-align:top;padding:10px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:50%;">${esc(r[0])}</td><td style="vertical-align:top;padding:10px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>`);
			const form = new URLSearchParams();
			form.set('from', FROM);
			form.set('to', env.NOTIFY_TO || DEFAULT_TO);
			form.set('subject', `New Author Motive Survey — ${name}`);
			form.set('html', html);
			try {
				await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
					method: 'POST',
					headers: {
						Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY),
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					body: form.toString(),
				});
			} catch (e) {
				console.log('Mailgun notify error', e);
			}
		}

		return json({ ok: true });
	} catch (err) {
		console.log('GHL upsert error', err);
		return json({ ok: false, error: 'Something went wrong. Please try again.' }, 502);
	}
}

// ---------------------------------------------------------------------------
// Translation Edition intake — POST /api/author-survey (multipart/form-data)
// From the checkout on /translate-your-book/ (ORDER step, Kevin L5559: account, purchase, agreement; NO files: the
// book is uploaded after e-sign + a PAID session, ?upload=files below). Sends the team one notice (Reply-To = the
// author) and adds a tagged GHL contact + note.
// Identity is the EMAIL ONLY (same rule as smp-forms submit.js: /contacts/upsert also matches
// on phone and once overwrote an unrelated contact). Existing contact = additive only.
// Never emails the author. PHASE 2 (Kevin 2026-12-20 00:15Z, SIGN then PAY on one screen): a clean auto quote for a
// book SMP PUBLISHED is re-priced HERE from src/data/translation-pricing.json (the browser's number is never trusted);
// when it matches, the quote goes to the SMP e-sign host (community /api/esign/selfserve, shared secret) which makes
// the Translation Edition agreement and returns the signing link to the author's own browser. A book SMP did not
// publish, a mismatch, or any exception goes to a person (the not-SMP-published clause is a DRAFT awaiting Kevin).
// Off the production host (dev/preview *.pages.dev) it is a DRY RUN: everything is validated
// and parsed, nothing is sent or written, and the response says what would have been sent.
const TI_MAX_BYTES = 20 * 1024 * 1024; // Mailgun's message cap is 25 MB; larger books send a link
const TI_PROD_HOSTS = new Set(['spiritmediapublishing.com', 'www.spiritmediapublishing.com']);
const TI_DOORS = { childrens: "Children's book", all: 'All other books' };
const TI_ART = {
	reletter: 'Erase and re-letter the painted words (higher fee)',
	overlay: 'Overlaid text bubbles or panels (faster, included at no charge)',
	unsure: 'Not sure yet, advise me after the inspection',
	none: 'No words are painted into the art',
};

// Server re-price, mirror of the quote tool in src/components/TranslationQuote.astro (same JSON, same rules).
export function tiPrice(P, { door, words, langCount, reletterPages }) {
	const d = P.doors[door] || P.doors.all;
	const hit = d.bands.find((b) => words <= b.max);
	const last = d.bands[d.bands.length - 1];
	const per = hit
		? hit.price
		: last.price + Math.ceil((words - last.max) / d.over.per) * d.over.price;
	let rl = 0;
	let prev = 0;
	for (const s of P.extras.reletterSteps) {
		const top = s.upTo || Number.POSITIVE_INFINITY;
		if (reletterPages > prev) rl += (Math.min(reletterPages, top) - prev) * s.perPage;
		prev = top;
	}
	const sub = per * langCount + rl * langCount;
	const tier = [...P.bundles].sort((a, b) => b.min - a.min).find((b) => langCount >= b.min);
	const save = tier ? Math.round((sub * tier.pct) / 100) : 0;
	return sub - save;
}

/** The self-serve hand-off payload, or { person: reason }. Pure.
 *  ORDER (Kevin L5559, deploy 2026-12-24 06:28Z): the price is set from the WORD COUNT the author entered (field
 *  `words`), re-priced here from translation-pricing.json; the file comes after payment, and a file that differs gets a
 *  NEW QUOTE from the team (signed-order.js requoteCheck), never an automatic charge. */
export function tiSelfServe(val, fd) {
	if (val('review') !== 'auto' || val('rights') !== 'yes')
		return { person: 'exception or rights review' };
	if (val('smp_published') !== 'yes') return { person: 'not published by SMP' };
	let q;
	try {
		q = JSON.parse(val('quote') || 'null');
	} catch {
		return { person: 'quote unreadable' };
	}
	if (!q) return { person: 'no quote' };
	const door = val('door') === 'childrens' ? 'childrens' : 'all';
	const languages = val('languages')
		.split(/[,\n;]+/)
		.map((x) => x.trim())
		.filter(Boolean);
	const words = Math.floor(Number(val('words')) || 0);
	const reletterPages =
		door === 'childrens' && val('art_text') === 'reletter'
			? Math.max(0, Math.floor(Number(val('reletter_pages')) || 0))
			: 0;
	if (!languages.length || words < TI_PRICING.auto.minWords || words > TI_PRICING.auto.maxWords)
		return { person: 'outside auto limits' };
	const total = tiPrice(TI_PRICING, { door, words, langCount: languages.length, reletterPages });
	if (Number(q.total) !== total)
		return { person: `quote mismatch (browser ${q.total}, server ${total})` };
	return {
		payload: {
			author_name: val('name'),
			email: val('email').toLowerCase(),
			book_title: val('book_title'),
			book_byline: val('book_author') || val('name'),
			languages,
			formats: fd.getAll('formats').map(String).filter(Boolean),
			words,
			total_usd: total,
			smp_published: true,
		},
	};
}

async function translationIntake(request, env) {
	const dryRun = !TI_PROD_HOSTS.has(new URL(request.url).hostname);
	let fd;
	try {
		fd = await request.formData();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const val = (k) => String(fd.get(k) || '').trim();
	if (val('website_hp')) return json({ ok: true });

	const door = TI_DOORS[val('door')] ? val('door') : '';
	const name = val('name');
	const email = val('email').toLowerCase();
	const title = val('book_title');
	const languages = val('languages');
	const files = fd.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
	// ORDER (Kevin L5559): no file before e-sign + payment. The upload step (?upload=files) takes it after a PAID session.
	if (files.length || val('files_link'))
		return json(
			{
				ok: false,
				error:
					'Your book is uploaded after you sign and pay. Please continue to your agreement first.',
			},
			400,
		);
	const words = Math.floor(Number(val('words')) || 0);

	const missing = [];
	if (!door) missing.push("which door (children's book or other book)");
	if (!name) missing.push('your name');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) missing.push('a valid email');
	if (!title) missing.push('the book title');
	if (!languages) missing.push('the language(s) you want');
	if (words < 1) missing.push('the number of words in your book');
	if (!['yes', 'review'].includes(val('rights'))) missing.push('answers to the rights questions');
	if (missing.length) return json({ ok: false, error: `Please add ${missing.join(', ')}.` }, 400);

	const rows = [
		['Door', TI_DOORS[door]],
		['Name', name],
		['Email', email],
		['Phone', val('phone')],
		['Book title', title],
		['Author', val('book_author')],
		['Where it is published (link or ISBN)', val('book_link')],
		['Language(s) wanted', languages],
		['Word count entered by the author (the price is set from it)', String(words)],
		['Formats wanted', fd.getAll('formats').map(String).join(', ')],
		[
			"Words painted into the art (children's)",
			door === 'childrens' ? TI_ART[val('art_text')] || '' : '',
		],
		['Notes', val('notes')],
		['Rights answers', val('rights_answers') || (val('rights') === 'yes' ? 'All yes' : '')],
		[
			'Review',
			val('review') === 'person'
				? 'PERSON: exception, send the quote by hand'
				: 'Auto quote approved by the author',
		],
		['Exceptions', val('exceptions')],
		[
			'Quote shown to the author (JSON, browser-computed: re-check before the agreement)',
			val('quote'),
		],
		['Files', 'Uploaded by the author after signing and payment (a second notice).'],
	].filter((r) => r[1]);
	const tag = val('review') === 'person' ? 'QUOTE NEEDED' : 'QUOTE APPROVED';
	let subject = `Translation Edition ${tag} — ${title} (${TI_DOORS[door]}) — ${name}`;

	const ss = tiSelfServe(val, fd);
	if (dryRun) {
		const { email: _e, ...shown } = ss.payload || {};
		return json({
			ok: true,
			dryRun: true,
			selfServe: ss.payload
				? {
						next: 'sign then pay (the e-sign host would make the agreement from this)',
						quote: shown,
					}
				: { next: 'a person will contact you', reason: ss.person },
			subject,
			fields: Object.fromEntries(rows),
		});
	}

	// The agreement is asked for BEFORE the notice, so the notice can say when there is none.
	const es = ss.payload ? await orderAgreement(env, ss.payload) : null;
	const noAgreement = agreementProblem(es, val('review') === 'person' ? '' : ss.person);
	if (noAgreement) {
		rows.unshift(['Agreement', noAgreement]);
		subject += ' — AGREEMENT NOT CREATED';
	}
	const repeat = repeatNote(es);
	if (repeat) {
		rows.unshift(['Repeat order', repeat]);
		subject += alreadyPaid(es) ? ' — SENT AGAIN, ALREADY PAID' : ' — SENT AGAIN, same agreement';
	}
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	let emailOk = false;
	let ghlOk = false;
	if (env.MAILGUN_API_KEY) {
		try {
			emailOk = await teamMail(env, {
				from: 'SMP Translation Editions <survey@notify.spiritmediapublishing.com>',
				subject,
				text,
				html: rowsHtml(
					subject,
					rows,
					noAgreement
						? 'Next: send the author the agreement by hand. The author has no signing link yet.'
						: alreadyPaid(es)
							? PAID_FOOT
							: 'Next: the author signs the agreement and pays, then uploads the book.',
				),
				replyTo: email,
			});
		} catch (e) {
			console.log('translation intake mailgun error', e);
		}
	}
	if (env.GHL_API_TOKEN) {
		try {
			ghlOk = await tiGhl(env.GHL_API_TOKEN, {
				name,
				email,
				phone: val('phone'),
				door,
				subject,
				text,
			});
		} catch (e) {
			console.log('translation intake ghl error', e);
		}
	}
	if (alreadyPaid(es)) return json({ ok: false, alreadyPaid: true, error: ALREADY_PAID }, 409);
	if (!emailOk && !ghlOk) {
		return json({ ok: false, error: 'We could not receive your upload. Please try again.' }, 502);
	}
	return json({ ok: true, emailOk, ghlOk, ...(es?.signUrl ? { signUrl: es.signUrl } : {}) });
}

// An order for both formats when this author already signed for the eBook of this book: the e-sign app makes no agreement
// and offers the audiobook alone. The author sees its message and can send that order instead.
const EBOOK_ORDERED = 'ebook_already_ordered';
/** -> { message, offer: { service, total_usd } }, or null when the answer names no audiobook that we sell. */
function ebookOrderedOffer({ message, offer }) {
	if (typeof message !== 'string' || !message.trim()) return null;
	if (!Object.values(AUDIO_DOORS).includes(offer?.service)) return null;
	return {
		message: message.trim().slice(0, 500),
		offer: { service: offer.service, total_usd: Number(offer.total_usd) || 0 },
	};
}
/** The SMP e-sign host makes the agreement (community /api/esign/selfserve). -> { signUrl } or { code }: why there is
 *  none, the e-sign app's own error code (plus its `why`) or one of ours. Never throws: the order goes on by hand. */
export async function esignSelfServe(env, payload) {
	if (!env.ESIGN_SELFSERVE_URL || !env.ESIGN_SELFSERVE_SECRET)
		return { code: 'website_not_set_up' };
	let code;
	try {
		const r = await fetch(env.ESIGN_SELFSERVE_URL, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-selfserve-key': env.ESIGN_SELFSERVE_SECRET,
			},
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(20000), // a silent e-sign app must not hold back the order notice
		});
		const out = (await r.json().catch(() => null)) || {};
		if (
			r.ok &&
			typeof out.signUrl === 'string' &&
			out.signUrl.startsWith('https://sign.spiritmediapublishing.com/sign/')
		)
			return { signUrl: out.signUrl, envelope: String(out.envelopeId || '') };
		code = r.ok ? 'no_signing_link' : String(out.error || `http_${r.status}`);
		if (out.why) code += `/${out.why}`;
		code = code.slice(0, 120);
		const offer = code === EBOOK_ORDERED ? ebookOrderedOffer(out) : null;
		if (offer) return { code, ...offer };
	} catch {
		code = 'no_answer';
	}
	console.log('esign selfserve refused', code);
	return { code };
}

// ── ONE AGREEMENT PER ORDER ─────────────────────────────────────────────────────────────────────────────────────────
// The e-sign app makes a new agreement for every call (no idempotency key, no lookup by order), so the first answer is
// kept here, in the private store bucket (STORE_EBOOK, already bound; the reseller certificates live there too).
// Name = hash of email + service + title + languages. The record is created only if it does not exist (R2 conditional
// put, atomic), BEFORE the e-sign app is asked: of two orders at the same moment one asks, the other waits for its answer.
// Sent again: same details, unpaid = the first agreement's link; paid = said so, nothing opened; other details (words,
// price, formats, names), an old link, or an unknown first outcome = no second agreement, a person decides.
// No record possible = no automatic agreement. No email or title is stored. A person who has cancelled the first
// agreement deletes the record (its name is in the notice) to let the same order through again.
export const ORDER_PREFIX = 'selfserve-orders/';
// The signing link lives 7 days (community core.ts ttlHours). After that it opens only for an agreement already signed.
const SIGN_LINK_MS = 7 * 24 * 3600e3 - 3600e3;
const ORDER_WAIT = { tries: 25, ms: 1000 }; // longer than the 20 s the e-sign app is given
const plain = (x) =>
	String(x ?? '')
		.normalize('NFKC')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();
const digest = async (x) =>
	[
		...new Uint8Array(
			await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(x))),
		),
	]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
/** -> { name: which order this is, details: everything the agreement is made from }. */
export async function orderKey(p) {
	const list = (a) => [...new Set((a || []).map(plain))].sort();
	const service = p.service ? PS_PRICING.doors[p.service]?.service || p.service : 'translation';
	const title = plain(p.book_title);
	const bare = title.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() || title;
	const details = Object.entries(p)
		.map(([k, v]) => [k, Array.isArray(v) ? list(v) : plain(v)])
		.sort(([a], [b]) => (a < b ? -1 : 1));
	return {
		name: `${ORDER_PREFIX}${await digest([plain(p.email), service, bare, list(p.languages)])}.json`,
		details: await digest(details),
	};
}
/** esignSelfServe, at most once per order. -> its answer, plus: again (this order came before), paid, first (envelope),
 *  record (its name), unread (Stripe could not say whether the first is paid). Never throws. */
export async function orderAgreement(env, payload, wait = ORDER_WAIT) {
	const { name, details } = await orderKey(payload);
	const box = env.STORE_EBOOK;
	const save = (o, opt) => box.put(name, JSON.stringify({ details, at: Date.now(), ...o }), opt);
	let rec;
	try {
		if (await save({ state: 'asking' }, { onlyIf: { etagDoesNotMatch: '*' } })) {
			const es = await esignSelfServe(env, payload);
			// No agreement was made and none is to be sent: the same order may be asked again (not deleted = a person).
			if (es.offer) {
				await box
					.delete(name)
					.catch((e) => console.error('order record not deleted', String(e).slice(0, 200)));
				return es;
			}
			// Not saved = the record stays 'asking', so a repeat goes to a person, never to a second agreement.
			await save({ state: es.signUrl ? 'made' : 'by_hand', ...es }).catch((e) =>
				console.error('order record not completed', String(e).slice(0, 200)),
			);
			return es;
		}
		for (let i = 0; ; i++) {
			rec = await (await box.get(name)).json();
			if (rec.state !== 'asking' || rec.details !== details || i >= wait.tries) break;
			await new Promise((r) => setTimeout(r, wait.ms));
		}
	} catch (e) {
		console.error('order record unavailable', String(e).slice(0, 200));
		return { code: 'order_record_unavailable' };
	}
	const back = { again: true, first: rec.envelope || '', record: name };
	if (rec.state === 'by_hand') return { ...back, code: 'sent_again_by_hand' };
	if (rec.state !== 'made') return { ...back, code: 'sent_again_first_unknown' };
	let paid = null;
	try {
		if (rec.envelope && env.STRIPE_STORE_SECRET_KEY)
			paid = await agreementPaid(rec.envelope, env.STRIPE_STORE_SECRET_KEY);
	} catch (e) {
		console.error('repeat order: Stripe could not be read', String(e).slice(0, 200));
	}
	back.unread = paid === null;
	if (rec.details !== details) return { ...back, paid, code: 'sent_again_changed' };
	if (paid) return { ...back, paid };
	if (Date.now() - rec.at > SIGN_LINK_MS) return { ...back, code: 'sent_again_link_old' };
	return { ...back, signUrl: rec.signUrl };
}
const ALREADY_PAID =
	'You have already paid for this order, so we did not open a second agreement and nothing was charged. If you need a change, please write to us.';
const PAID_FOOT =
	'Next: nothing to prepare. The first order is paid; check that the author could upload the book.';
const alreadyPaid = (es) => es?.paid === true && !es.code;

const ESIGN_CREATE_WORDS = {
	order_record_unavailable:
		'the website could not check whether this order was sent before, so it did not ask for an agreement',
	sent_again_by_hand:
		'the author sent this order before, and that time it was left to a person. A second agreement could be paid twice',
	sent_again_first_unknown:
		'the author sent this order before, and it is not known whether that agreement was made',
	sent_again_changed:
		'the author has an agreement for this book and service, and now sent it with other details (words, price, formats or names)',
	sent_again_link_old:
		'the author sent this order before, it is not paid, and its signing link is more than 7 days old',
	website_not_set_up: 'the website settings for the signing site are missing',
	no_answer: 'the signing site did not answer',
	no_signing_link: 'the signing site answered without a signing link',
	forbidden: 'the shared key on the two sites is not the same',
	selfserve_not_enabled: 'automatic agreements are not switched on at the signing site',
	publisher_not_configured: 'the publisher signature is not set up on the signing site',
	agreement_not_ready: 'the approved agreement is not live on the signing site',
	price_not_approved: 'the price is not approved',
	ebook_already_ordered: 'the author already signed an eBook agreement for this book',
	price_mismatch: 'the two sites do not have the same price for this order',
	create_failed: 'the signing site could not make the agreement',
};
// The app may have made the agreement and only failed to say so.
const ESIGN_MAYBE_MADE = ['no_answer', 'no_signing_link', 'create_failed'];
/** The team notice's Agreement line when an order got no automatic agreement; '' = nothing to say. Pure.
 *  es = esignSelfServe's answer (null = not asked); person = why this order was never sent to the e-sign app. */
export function agreementProblem(es, person = '') {
	if (es?.offer) return '';
	const told = 'The author was told that we will send the agreement: prepare it and send it.';
	if (es?.code) {
		const key = es.code.split('/')[0];
		const words = ESIGN_CREATE_WORDS[key] || 'the signing site refused the order';
		const look = es.again
			? ` First look on the signing site for the first agreement${es.first ? ` (envelope ${es.first})` : ''}. If it is open, send that one again, or cancel it before you send a new one. Never leave two open.${es.paid ? ' THE FIRST ONE IS ALREADY PAID.' : es.first && es.unread ? ' Stripe could not be read: check whether the first one is paid.' : ''} Order record: ${es.record}.`
			: ESIGN_MAYBE_MADE.includes(key) || /^http_5/.test(key)
				? ' First look on the signing site: it may already hold this agreement.'
				: '';
		return `NOT CREATED AUTOMATICALLY: ${words} (reason code: ${es.code}). ${told}${look}`;
	}
	return !es && person ? `NOT CREATED AUTOMATICALLY: ${person}. ${told}` : '';
}
/** The team notice's line when an order that already has its agreement came again; '' = nothing to say. Pure. */
export function repeatNote(es) {
	if (!es?.again || es.code) return '';
	const first = `Envelope of the first agreement: ${es.first || 'not known'}. Order record: ${es.record}.`;
	return alreadyPaid(es)
		? `SENT AGAIN, ALREADY PAID: no second agreement was made and nothing was charged. The author was told so. ${first}`
		: `SENT AGAIN: no second agreement was made. The author got the link of the first one.${es.unread ? ' Stripe could not be read, so check whether the first one is paid.' : ''} ${first}`;
}

const rowsHtml = (subject, rows, foot) =>
	wrapMailHtml(`
				<h2 style="margin:0 0 12px;">${esc(subject)}</h2>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
				${rows.map((r) => `<tr><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:38%;">${esc(r[0])}</td><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
				<p style="color:#78716c;font-size:12px;margin-top:12px;">${esc(foot)}</p>`);

/** One team notice (Mailgun, Reply-To = the author, files attached). Never emails the author. -> sent? */
async function teamMail(env, { from, subject, text, html, replyTo, files = [] }) {
	const mg = new FormData();
	mg.append('from', from);
	for (const a of (env.NOTIFY_TO || DEFAULT_TO).split(',')) mg.append('to', a.trim());
	mg.append('subject', subject);
	mg.append('text', text);
	mg.append('html', html);
	if (replyTo) mg.append('h:Reply-To', replyTo);
	for (const f of files) mg.append('attachment', f, f.name);
	const r = await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
		method: 'POST',
		headers: { Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY) },
		body: mg,
	});
	if (!r.ok) console.log('team notice mailgun', r.status, (await r.text()).slice(0, 200));
	return r.ok;
}

// ── Author offer sign-up (/take-your-book-to-the-nations/, master plan M12, pmpublish 2026-12-24) ─────────────────────────────
// Same shape as translationIntake above (ported): one team notice with the files attached, Reply-To = the author,
// one tagged GHL contact + note, identity = EMAIL ONLY, never emails the author. The GHL tag `author-offer-signup`
// + its note IS the machine record of every sign-up; the sign-up log on Bethel
// (/home/deploy/projects/pmpublish/author-offer/signup-log.md) is filled from it. Off the production host = DRY RUN.
const AO_STATUS = {
	smp: 'Already published or distributed by Spirit Media Publishing',
	in_print: 'In print with another publisher',
	self: 'Self-published',
	out_of_print: 'Out of print',
	not_published: 'Not published yet (creation publishing, /publishing/)',
};
const AO_RIGHTS = [
	'Text rights',
	'Cover/art rights',
	'Free to grant distribution',
	'Christian book',
];

/** Notice rows for one sign-up. Pure. */
export function aoRows(val, fd, files) {
	const rights = AO_RIGHTS.map((k, i) => `${k}: ${val(`r${i + 1}`) || '?'}`).join('; ');
	return [
		['Name', val('name')],
		['Email', val('email').toLowerCase()],
		['Phone', val('phone')],
		['Book title', val('book_title')],
		['Author (as printed)', val('book_author')],
		['Book status', AO_STATUS[val('book_status')] || ''],
		['Where it is published (link or ISBN)', val('book_link')],
		['Formats the book has today', fd.getAll('have_formats').map(String).join(', ')],
		[
			'Book type',
			val('book_type') === 'picture' ? 'Picture book' : val('book_type') ? 'Text book' : '',
		],
		['Has an eBook on sale', val('has_ebook')],
		['Has an audiobook on sale', val('has_audiobook')],
		[
			'Audiobook voice',
			fd.getAll('addons').includes('Audiobook')
				? PS_PRICING.doors[val('audio_door')]?.label || ''
				: '',
		],
		['Add-ons wanted', fd.getAll('addons').map(String).join(', ')],
		['Translation languages', val('languages')],
		['Word count entered by the author', val('words')],
		['E-sign consent', val('esign_consent') === 'yes' ? 'Yes, agrees to sign and pay online' : ''],
		[
			'Files',
			val('r1')
				? 'Uploaded by the author after signing (and paying for any add-on), in a second notice.'
				: '',
		],
		['Rights answers', val('r1') ? rights : ''],
		['Notes', val('notes')],
	].filter((r) => r[1]);
}

/** -> error text for a sign-up that cannot be accepted, else ''. Pure.
 *  esign_consent is checked HERE, on the server (the page's tick box alone was not enough: coordinator 2026-12-24). */
export function aoMissing(val, _files, { interestOnly = false } = {}) {
	const missing = [];
	if (!val('name')) missing.push('your name');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email').toLowerCase())) missing.push('a valid email');
	if (!val('book_title')) missing.push('the book title');
	if (interestOnly) return missing.length ? `Please add ${missing.join(', ')}.` : '';
	if (!AO_STATUS[val('book_status')]) missing.push('where your book stands today');
	if ([1, 2, 3, 4].some((i) => !['yes', 'no'].includes(val(`r${i}`))))
		missing.push('answers to the rights questions');
	if (val('esign_consent') !== 'yes') missing.push('your agreement to sign electronically');
	return missing.length ? `Please add ${missing.join(', ')}.` : '';
}

// ── Publishing service self-serve (M29 kind publishing_service, Kevin L5559 order) ─────────────────────────────────────
// The add-on that has a word-count price (the accessible eBook, door `ebook` of publishing-service-pricing.json) goes
// to the e-sign host like a Translation Edition: agreement -> pay -> upload. Price = the WORD COUNT the author entered.
// price_cents only on production (all null today = a person sends the quote); draft_cents only off production (DRAFT).
// The computer-voice audiobook (door `audiobook-ai-voice`) is priced the same way; eBook + audiobook = ONE door, ONE
// agreement, ONE payment (`ebook-audiobook` / `ebook-picture-audiobook`; the e-sign app uses the same names, core.ts
// PUBLISHING_SERVICES). A human narrator (`audiobook-human-voice`, Kevin 2026-12-31) works the same way under its own
// service names (`ebook-audiobook-human` / `ebook-picture-audiobook-human`) and its own agreement switches.
export const PS_ADDON_DOOR = { 'Accessible eBook': 'ebook' };
/** The price door of one add-on: a picture book has its own eBook door; an audiobook only once a door has a price. */
export function psDoor(addon, val, P = PS_PRICING) {
	if (PS_ADDON_DOOR[addon])
		return val('book_type') === 'picture' ? 'ebook-picture' : PS_ADDON_DOOR[addon];
	const door = val('audio_door');
	return addon === 'Audiobook' && P.doors[door]?.service === 'audiobook' && doorOrderable(P, door)
		? door
		: null;
}
export { psPrice };
/** The form's book status -> the e-sign app's book_status (community core.ts EBOOK_BOOK_STATUS + smp). The app picks the
 *  agreement from it and refuses an order without it. */
export const PS_BOOK_STATUS = {
	smp: 'smp',
	self: 'self_published',
	in_print: 'in_print',
	out_of_print: 'out_of_print',
};
/** The publishing-service hand-off payload, or { person: reason }. Pure. */
export function psSelfServe(val, fd, { prod = false, P = PS_PRICING } = {}) {
	const addons = fd.getAll('addons').map(String);
	const paid = addons.filter((a) => psDoor(a, val, P));
	// An audiobook we cannot price online (no voice named, or a voice without a price) takes the WHOLE order to a person: never an
	// agreement for the eBook alone when the author asked for both.
	if (addons.includes('Audiobook') && !psDoor('Audiobook', val, P))
		return { person: 'an audiobook that is quoted by a person' };
	if (!paid.length)
		return { person: addons.length ? 'add-on without a set price' : 'no paid add-on' };
	const parts = [...new Set(paid.map((a) => psDoor(a, val, P)))];
	const service = orderDoor(P, parts);
	if (!service) return { person: 'more than one paid add-on' };
	if ([1, 2, 3, 4].some((i) => val(`r${i}`) !== 'yes')) return { person: 'rights review' };
	if (val('book_status') === 'not_published') return { person: 'the book is not finished yet' };
	const has = (s) => parts.some((k) => P.doors[k].service === s);
	if (val('has_ebook') === 'yes' && has('ebook'))
		return { person: 'the book already has an eBook on sale' };
	if (val('has_audiobook') === 'yes' && has('audiobook'))
		return { person: 'the book already has an audiobook on sale' };
	const bookStatus = Object.hasOwn(PS_BOOK_STATUS, val('book_status'))
		? PS_BOOK_STATUS[val('book_status')]
		: '';
	if (!bookStatus) return { person: 'no book status' };
	// A picture book eBook has one price at any length: no word count is asked for, and none is sent. Its audiobook is
	// priced by words like any other.
	const flat = flatPrice(P.doors[service]);
	const words = flat ? 1 : Math.floor(Number(val('words')) || 0);
	if (words < 1) return { person: 'no word count' };
	// Production: only an APPROVED price (file + door approved:true, as store-checkout.ts publishingServiceApproved).
	// The e-sign host refuses an eBook add-on agreement without price_approved:true (community core.ts ebookAddonEnvelope).
	const approved = P.approved === true && P.doors[service]?.approved === true;
	if (prod && !approved) return { person: 'price not approved' };
	// The eBook Edition Add-On Agreement needs an earlier agreement with us; a book from elsewhere waits for its own.
	// The audiobook agreements (alone, and with the eBook) wait until they are live.
	if (prod && !agreementReady(P, service, val('book_status')))
		return {
			person: has('audiobook')
				? 'no self-serve agreement with an audiobook yet'
				: 'no self-serve agreement for a book from elsewhere yet',
		};
	const cents = psPrice(P, service, words, { draft: !prod });
	if (cents == null || cents < 10000) return { person: 'price not set' };
	return {
		payload: {
			kind: 'publishing_service',
			service,
			author_name: val('name'),
			email: val('email').toLowerCase(),
			book_title: val('book_title'),
			book_byline: val('book_author') || val('name'),
			book_status: bookStatus,
			...(flat ? {} : { words }),
			total_usd: Math.round(cents / 100),
			price_approved: prod && approved,
		},
	};
}

async function authorOfferIntake(request, env) {
	const dryRun = !TI_PROD_HOSTS.has(new URL(request.url).hostname);
	let fd;
	try {
		fd = await request.formData();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const val = (k) => String(fd.get(k) || '').trim();
	if (val('website_hp')) return json({ ok: true });
	const name = val('name');
	const email = val('email').toLowerCase();
	const title = val('book_title');
	const files = fd.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
	// /additional-formats/: an audiobook without an online price (no voice named) is a quote request only (no agreement, no rights questions, no charge).
	const wanted = fd.getAll('addons').map(String);
	const fromFormats = val('from_page') === 'additional-formats';
	const interestOnly =
		fromFormats && wanted.length > 0 && wanted.every((a) => a === 'Audiobook' && !psDoor(a, val));
	if (fromFormats && !wanted.length)
		return json({ ok: false, error: 'Please choose an eBook, an audiobook, or both.' }, 400);
	const bad = aoMissing(val, files, { interestOnly });
	if (bad) return json({ ok: false, error: bad }, 400);
	// ORDER (Kevin L5559): no file before the agreement (and any add-on payment). ?upload=files takes it afterwards.
	if (files.length || val('files_link'))
		return json(
			{
				ok: false,
				error: 'Your book is uploaded after you sign. Please continue to your agreement first.',
			},
			400,
		);
	const ps = psSelfServe(val, fd, { prod: !dryRun });
	const review =
		interestOnly || [1, 2, 3, 4].every((i) => val(`r${i}`) === 'yes') ? '' : 'RIGHTS REVIEW';
	const rows = aoRows(val, fd, files);
	const kindOf = interestOnly
		? 'Audiobook QUOTE REQUEST (no online order)'
		: fromFormats
			? 'Additional Formats ORDER'
			: 'Author offer SIGN-UP';
	let subject = `${kindOf}${review ? ` (${review})` : ''} — ${title} — ${name}`;
	if (dryRun) {
		return json({
			ok: true,
			dryRun: true,
			next: ps.payload
				? 'sign the add-on agreement, pay on the same screen, then upload (the e-sign host would make the agreement from this)'
				: 'the team prepares the agreement by e-sign (sign.spiritmediapublishing.com); the upload follows the signature',
			selfServe: ps.payload
				? {
						quote: (({ email: _e, ...shown }) => shown)(ps.payload),
						priceIsDraft: !doorOrderable(PS_PRICING, ps.payload.service),
					}
				: { reason: ps.person },
			interestOnly,
			// What the LIVE site would do with this order today ('' = the agreement opens at once).
			liveBlocker: interestOnly ? '' : (psSelfServe(val, fd, { prod: true }).person ?? ''),
			subject,
			fields: Object.fromEntries(rows.filter(([k]) => k !== 'Email')),
		});
	}
	// The agreement is asked for BEFORE the notice, so the notice can say when there is none.
	const es = ps.payload ? await orderAgreement(env, ps.payload) : null;
	const noAgreement = agreementProblem(es, fromFormats && !interestOnly ? ps.person : '');
	if (noAgreement) {
		rows.unshift(['Agreement', noAgreement]);
		subject += ' — AGREEMENT NOT CREATED';
	}
	if (es?.offer) {
		rows.unshift([
			'Already ordered',
			`This author already signed an eBook agreement for this book, so no second one was made and nothing was charged. The website offered the audiobook alone ($${es.offer.total_usd.toLocaleString('en-US')}). If the author takes it, a new order follows.`,
		]);
		subject += ' — EBOOK ALREADY ORDERED';
	}
	const repeat = repeatNote(es);
	if (repeat) {
		rows.unshift(['Repeat order', repeat]);
		subject += alreadyPaid(es) ? ' — SENT AGAIN, ALREADY PAID' : ' — SENT AGAIN, same agreement';
	}
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	let emailOk = false;
	let ghlOk = false;
	if (env.MAILGUN_API_KEY) {
		try {
			emailOk = await teamMail(env, {
				from: 'SMP Author Offer <survey@notify.spiritmediapublishing.com>',
				subject,
				text,
				html: rowsHtml(
					subject,
					rows,
					interestOnly
						? 'No order was placed and nothing was charged. A person sends this author an audiobook quote.'
						: es?.signUrl
							? 'Next: the author signs the agreement and pays, then uploads the book. Record it in the author offer sign-up log.'
							: alreadyPaid(es)
								? PAID_FOOT
								: es?.offer
									? 'Next: nothing to prepare. Wait for the audiobook order, or write to the author if none comes.'
									: 'Next step: free check and positioning, then the agreement (e-sign); the author uploads after signing. Record it in the author offer sign-up log.',
				),
				replyTo: email,
			});
		} catch (e) {
			console.log('author offer mailgun error', e);
		}
	}
	if (env.GHL_API_TOKEN) {
		try {
			ghlOk = await tiGhl(env.GHL_API_TOKEN, {
				name,
				email,
				phone: val('phone'),
				subject,
				text,
				tags: [
					'author-offer',
					interestOnly ? 'audiobook-interest' : 'author-offer-signup',
					...(fromFormats ? ['additional-formats'] : []),
					...(review ? ['author-offer-rights-review'] : []),
				],
				source: 'Author offer sign-up (website)',
			});
		} catch (e) {
			console.log('author offer ghl error', e);
		}
	}
	if (alreadyPaid(es)) return json({ ok: false, alreadyPaid: true, error: ALREADY_PAID }, 409);
	if (es?.offer) return json({ ok: false, error: es.message, offer: es.offer }, 409);
	if (!emailOk && !ghlOk) {
		return json({ ok: false, error: 'We could not receive your sign-up. Please try again.' }, 502);
	}
	return json({
		ok: true,
		emailOk,
		ghlOk,
		...(interestOnly ? { interestOnly } : {}),
		...(es?.signUrl ? { signUrl: es.signUrl } : {}),
	});
}

// ── UPLOAD (step 5 of Kevin's L5559 order) — only after a PAID, webhook-confirmed session ────────────────────────────
// The author returns from Stripe to the SMP page with ?session=<id>&ut=<tu1 ticket> (store-checkout.ts). The page asks
// ?upload=status, then posts the files to ?upload=files. Both run uploadGate (functions/_lib/signed-order.js): ticket
// valid + session paid + webhook stamp notified_at + same envelope/kind. A file whose word count differs from the
// quoted count goes to the team as NEW QUOTE NEEDED; nothing is charged (this path only READS Stripe).
// Off the production host = DRY RUN: the ticket is checked, Stripe is never called, nothing is sent.
export async function uploadStatus(request, env, deps = {}) {
	const dryRun = !TI_PROD_HOSTS.has(new URL(request.url).hostname);
	let b;
	try {
		b = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	if (dryRun) {
		const d = await dryGate(env, b.ut);
		return json(d, d.ticket === 'valid' ? 200 : 403); // a missing or forged ticket is refused outright
	}
	const g = await uploadGate({
		secret: env.TRANSLATION_PAY_SECRET,
		ticket: b.ut,
		sessionId: b.session,
		getSession: deps.getSession ?? sessionReader(env),
	});
	if (!g.ok) return json({ ok: true, open: false, reason: g.error }, g.status); // 402 / 403 / 409: refused
	return json({ ok: true, open: true, kind: g.kind, quotedWords: g.quotedWords });
}

const sessionReader = (env) =>
	env.STRIPE_STORE_SECRET_KEY ? (sid) => stripeGetSession(env.STRIPE_STORE_SECRET_KEY, sid) : null;

async function dryGate(env, ut) {
	const t = env.TRANSLATION_PAY_SECRET
		? await verifyUploadTicket(env.TRANSLATION_PAY_SECRET, ut)
		: null;
	if (t?.k === 'distribution') {
		// No payment step: the signed ticket alone decides (no Stripe call exists on this path). Preview still sends nothing.
		const g = await uploadGate({ secret: env.TRANSLATION_PAY_SECRET, ticket: ut });
		return {
			ok: true,
			dryRun: true,
			open: g.ok,
			kind: 'distribution',
			ticket: 'valid',
			reason: g.ok
				? 'Preview: signed distribution agreement, no payment step. The upload panel shows; nothing is sent off the live site.'
				: 'Preview: the agreement is not signed yet.',
		};
	}
	return {
		ok: true,
		dryRun: true,
		open: false,
		ticket: t ? 'valid' : 'missing or invalid',
		reason:
			'Preview: the upload opens only after Stripe confirms the payment PAID and the store webhook stamps it. No Stripe call is made off the live site.',
	};
}

/** The re-quote check for a gated upload: the price band of the order's own word-count pricing (deploy ruling
 *  2026-12-24 06:41Z). Translation = translation-pricing.json door `all` (the tp1 claim carries no door; both doors
 *  share the same bands today); publishing service = its service door. Distribution-only has no fee: never a quote. */
export function requoteFor(g, counted) {
	if (g.kind === 'distribution')
		return { requote: false, reason: 'distribution only: no fee, no quote' };
	if (g.kind !== 'publishing_service')
		return requoteCheck(
			g.quotedWords,
			counted,
			TI_PRICING.doors[g.door || 'all'] || TI_PRICING.doors.all,
		);
	const door = PS_PRICING.doors[g.service || ''];
	const byPrice = door?.rate || door?.sum;
	return requoteCheck(
		g.quotedWords,
		counted,
		door,
		byPrice ? (w) => psPrice(PS_PRICING, g.service, w) : null,
	);
}

export async function uploadIntake(request, env, deps = {}) {
	const dryRun = !TI_PROD_HOSTS.has(new URL(request.url).hostname);
	let fd;
	try {
		fd = await request.formData();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const val = (k) => String(fd.get(k) || '').trim();
	if (val('website_hp')) return json({ ok: true });
	const files = fd.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
	const total = files.reduce((n, f) => n + f.size, 0);
	const link = val('files_link');
	if (!files.length && !/^https?:\/\//i.test(link))
		return json({ ok: false, error: 'Please upload your book or add a link to your files.' }, 400);
	if (total > TI_MAX_BYTES)
		return json(
			{
				ok: false,
				error:
					'Your files are over 20 MB. Please share them with a link (Google Drive, Dropbox or WeTransfer) instead.',
			},
			413,
		);
	let counted = 0;
	try {
		const chk = JSON.parse(val('auto_check') || 'null');
		if (chk?.kind === 'pdf') counted = Math.floor(Number(chk.words) || 0);
	} catch {
		counted = 0;
	}
	if (dryRun) {
		const g = await dryGate(env, val('ut'));
		if (g.ticket !== 'valid')
			return json(
				{
					...g,
					ok: false,
					error: 'This upload link is not valid. Please use the link from your payment page.',
				},
				403,
			);
		return json({
			...g,
			wouldSend:
				'the files to the team, after the PAID check; a word count that differs from the quote = NEW QUOTE NEEDED, never a charge',
			fileCount: files.length,
			totalBytes: total,
			countedWords: counted || null,
		});
	}
	const g = await uploadGate({
		secret: env.TRANSLATION_PAY_SECRET,
		ticket: val('ut'),
		sessionId: val('session'),
		getSession: deps.getSession ?? sessionReader(env),
	});
	if (!g.ok) {
		const msg = {
			upload_link_invalid:
				'This upload link is not valid. Please use the link from your payment page.',
			not_paid: 'Your upload opens after your payment is confirmed.',
			payment_confirming: 'We are still confirming your payment. Please try again in a minute.',
			not_signed: 'Your upload opens after you sign your agreement.',
		};
		return json(
			{ ok: false, error: msg[g.error] || 'Your upload is not open yet.', reason: g.error },
			g.status,
		);
	}
	const rq = requoteFor(g, counted);
	const n = uploadNotice(g, rq, {
		title: val('book_title'),
		fileNames: files.map((f) => `${f.name} (${(f.size / 1048576).toFixed(1)} MB)`),
		link,
	});
	const send =
		deps.sendTeam ??
		((m) =>
			env.MAILGUN_API_KEY
				? teamMail(env, {
						from: 'SMP Book Files <survey@notify.spiritmediapublishing.com>',
						subject: m.subject,
						text: m.body,
						html: `<pre style="font:14px/1.5 ui-monospace,monospace">${esc(m.body)}</pre>`,
						replyTo: g.email,
						files,
					})
				: Promise.resolve(false));
	const ok = await send(n, files);
	if (!ok)
		return json({ ok: false, error: 'We could not receive your upload. Please try again.' }, 502);
	return json({ ok: true, requote: rq.requote, charged: false });
}

async function tiGhl(
	token,
	{
		name,
		email,
		phone,
		door,
		subject,
		text,
		tags: tagsIn,
		source = 'Translation Edition upload (website)',
	},
) {
	const headers = {
		Authorization: `Bearer ${token}`,
		Version: '2021-07-28',
		'Content-Type': 'application/json',
	};
	const tags = tagsIn || ['translation-offer', `translation-offer-${door}`];
	const api = 'https://services.leadconnectorhq.com';
	let contactId = null;
	const look = await fetch(
		`${api}/contacts/?${new URLSearchParams({ locationId: GHL_LOCATION_ID, query: email, limit: '20' })}`,
		{
			headers,
		},
	);
	if (look.ok) {
		const hit = ((await look.json()).contacts || []).find(
			(c) =>
				String(c.email || '')
					.trim()
					.toLowerCase() === email,
		);
		if (hit) contactId = hit.id;
	}
	if (contactId) {
		const t = await fetch(`${api}/contacts/${contactId}/tags`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ tags }),
		});
		if (!t.ok) throw new Error(`ghl tag ${t.status}`);
	} else {
		const [firstName, ...rest] = name.split(/\s+/);
		const base = {
			locationId: GHL_LOCATION_ID,
			email,
			firstName,
			lastName: rest.join(' ') || undefined,
			source,
		};
		let c = await fetch(`${api}/contacts/`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ ...base, phone: phone || undefined, tags }),
		});
		if (!c.ok) {
			// Phone collides with another contact: never attach to that person; retry on email alone.
			c = await fetch(`${api}/contacts/`, {
				method: 'POST',
				headers,
				body: JSON.stringify({ ...base, tags: [...tags, 'phone-collision-review'] }),
			});
		}
		if (!c.ok) throw new Error(`ghl create ${c.status}`);
		const made = await c.json();
		contactId = made?.contact?.id || made?.id;
	}
	if (!contactId) throw new Error('ghl returned no contact id');
	const n = await fetch(`${api}/contacts/${contactId}/notes`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ body: `${subject}\n\n${text}`.slice(0, 15000) }),
	});
	if (!n.ok) throw new Error(`ghl note ${n.status}`);
	return true;
}
