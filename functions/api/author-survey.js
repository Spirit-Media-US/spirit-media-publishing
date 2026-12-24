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
import {
	requoteCheck,
	stripeGetSession,
	uploadGate,
	uploadNotice,
	verifyUploadTicket,
} from '../_lib/signed-order.js';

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
			const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:660px;margin:0 auto;color:#292524;">
				<h2 style="margin:0 0 4px;">New Author Motive Survey — ${esc(name)}</h2>
				<div style="color:#78716c;font-size:13px;margin-bottom:14px;">${esc(email)}${phone ? ' · ' + esc(phone) : ''}</div>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
					<tr style="background:#fafaf9;">
						<th style="text-align:left;padding:8px 12px;font-size:12px;color:#78716c;text-transform:uppercase;letter-spacing:.04em;">Question</th>
						<th style="text-align:left;padding:8px 12px;font-size:12px;color:#78716c;text-transform:uppercase;letter-spacing:.04em;">Response</th>
					</tr>
					${rows.map((r) => `<tr><td style="vertical-align:top;padding:10px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:50%;">${esc(r[0])}</td><td style="vertical-align:top;padding:10px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
			</div>`;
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
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	const tag = val('review') === 'person' ? 'QUOTE NEEDED' : 'QUOTE APPROVED';
	const subject = `Translation Edition ${tag} — ${title} (${TI_DOORS[door]}) — ${name}`;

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
					'Next: the author signs the agreement and pays, then uploads the book.',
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
	if (!emailOk && !ghlOk) {
		return json({ ok: false, error: 'We could not receive your upload. Please try again.' }, 502);
	}
	// Self-serve: the agreement + signing link (fails soft: the team notice above already has everything).
	const signUrl = ss.payload ? await esignSelfServe(env, ss.payload) : '';
	return json({ ok: true, emailOk, ghlOk, ...(signUrl ? { signUrl } : {}) });
}

/** The SMP e-sign host makes the agreement (community /api/esign/selfserve) and returns the signing link. '' = none. */
async function esignSelfServe(env, payload) {
	if (!env.ESIGN_SELFSERVE_URL || !env.ESIGN_SELFSERVE_SECRET) return '';
	try {
		const r = await fetch(env.ESIGN_SELFSERVE_URL, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-selfserve-key': env.ESIGN_SELFSERVE_SECRET,
			},
			body: JSON.stringify(payload),
		});
		const out = await r.json().catch(() => ({}));
		if (
			r.ok &&
			typeof out.signUrl === 'string' &&
			out.signUrl.startsWith('https://sign.spiritmediapublishing.com/sign/')
		)
			return out.signUrl;
		console.log('esign selfserve refused', r.status, out.error || '');
	} catch (e) {
		console.log('esign selfserve error', e);
	}
	return '';
}

const rowsHtml = (
	subject,
	rows,
	foot,
) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:660px;margin:0 auto;color:#292524;">
				<h2 style="margin:0 0 12px;">${esc(subject)}</h2>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
				${rows.map((r) => `<tr><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:38%;">${esc(r[0])}</td><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
				<p style="color:#78716c;font-size:12px;margin-top:12px;">${esc(foot)}</p>
			</div>`;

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
		['Add-ons wanted', fd.getAll('addons').map(String).join(', ')],
		['Translation languages', val('languages')],
		['Word count entered by the author', val('words')],
		['E-sign consent', val('esign_consent') === 'yes' ? 'Yes, agrees to sign and pay online' : ''],
		[
			'Files',
			'Uploaded by the author after signing (and paying for any add-on), in a second notice.',
		],
		['Rights answers', rights],
		['Notes', val('notes')],
	].filter((r) => r[1]);
}

/** -> error text for a sign-up that cannot be accepted, else ''. Pure.
 *  esign_consent is checked HERE, on the server (the page's tick box alone was not enough: coordinator 2026-12-24). */
export function aoMissing(val, _files) {
	const missing = [];
	if (!val('name')) missing.push('your name');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email').toLowerCase())) missing.push('a valid email');
	if (!val('book_title')) missing.push('the book title');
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
// Audiobook tiers carry no number at all, so an audiobook always goes to a person.
export const PS_ADDON_DOOR = { 'Accessible eBook': 'ebook' };
export function psPrice(P, door, words, { draft = false } = {}) {
	const d = P.doors[door];
	if (!d || !words) return null;
	const cents = (x) => (x ? (draft ? (x.draft_cents ?? null) : (x.price_cents ?? null)) : null);
	const hit = d.bands.find((b) => !b.max || words <= b.max);
	if (hit) return cents(hit);
	const last = d.bands[d.bands.length - 1];
	const base = cents(last);
	const over = cents(d.over);
	if (base == null || over == null) return null;
	return base + Math.ceil((words - last.max) / d.over.per) * over;
}
/** The publishing-service hand-off payload, or { person: reason }. Pure. */
export function psSelfServe(val, fd, { prod = false, P = PS_PRICING } = {}) {
	const addons = fd.getAll('addons').map(String);
	const paid = addons.filter((a) => PS_ADDON_DOOR[a]);
	if (!paid.length)
		return { person: addons.length ? 'add-on without a set price' : 'no paid add-on' };
	if (paid.length > 1) return { person: 'more than one paid add-on' };
	if ([1, 2, 3, 4].some((i) => val(`r${i}`) !== 'yes')) return { person: 'rights review' };
	const service = PS_ADDON_DOOR[paid[0]];
	const words = Math.floor(Number(val('words')) || 0);
	if (words < 1) return { person: 'no word count' };
	// Production: only an APPROVED price (file + door approved:true, as store-checkout.ts publishingServiceApproved).
	// The e-sign host refuses an eBook add-on agreement without price_approved:true (community core.ts ebookAddonEnvelope).
	const approved = P.approved === true && P.doors[service]?.approved === true;
	if (prod && !approved) return { person: 'price not approved' };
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
			words,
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
	const bad = aoMissing(val, files);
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
	const review = [1, 2, 3, 4].every((i) => val(`r${i}`) === 'yes') ? '' : 'RIGHTS REVIEW';
	const rows = aoRows(val, fd, files);
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	const subject = `Author offer SIGN-UP${review ? ` (${review})` : ''} — ${title} — ${name}`;
	if (dryRun) {
		return json({
			ok: true,
			dryRun: true,
			next: ps.payload
				? 'sign the add-on agreement, pay on the same screen, then upload (the e-sign host would make the agreement from this)'
				: 'the team prepares the agreement by e-sign (sign.spiritmediapublishing.com); the upload follows the signature',
			selfServe: ps.payload
				? { quote: (({ email: _e, ...shown }) => shown)(ps.payload), priceIsDraft: true }
				: { reason: ps.person },
			subject,
			fields: Object.fromEntries(rows.filter(([k]) => k !== 'Email')),
		});
	}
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
					'Next step: free check and positioning, then the agreement (e-sign); the author uploads after signing. Record it in the author offer sign-up log.',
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
					'author-offer-signup',
					...(review ? ['author-offer-rights-review'] : []),
				],
				source: 'Author offer sign-up (website)',
			});
		} catch (e) {
			console.log('author offer ghl error', e);
		}
	}
	if (!emailOk && !ghlOk) {
		return json({ ok: false, error: 'We could not receive your sign-up. Please try again.' }, 502);
	}
	const signUrl = ps.payload ? await esignSelfServe(env, ps.payload) : '';
	return json({ ok: true, emailOk, ghlOk, ...(signUrl ? { signUrl } : {}) });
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
	const door =
		g.kind === 'publishing_service'
			? PS_PRICING.doors[g.service || '']
			: TI_PRICING.doors[g.door || 'all'] || TI_PRICING.doors.all;
	return requoteCheck(g.quotedWords, counted, door);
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
