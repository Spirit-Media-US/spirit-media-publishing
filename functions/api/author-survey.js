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

import TI_PRICING from '../../src/data/translation-pricing.json';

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
	// Author offer sign-up (/publish-your-book/, master plan M12) posts multipart to ?offer=author.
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
// From the upload form on /translate-your-book/. Sends the team one Mailgun notice with
// the author's files attached (Reply-To = the author) and adds a tagged GHL contact + note.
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

/** The self-serve hand-off payload, or { person: reason }. Pure. */
export function tiSelfServe(val, fd) {
	if (val('review') !== 'auto' || val('rights') !== 'yes')
		return { person: 'exception or rights review' };
	if (val('smp_published') !== 'yes') return { person: 'not published by SMP' };
	let q;
	let chk;
	try {
		q = JSON.parse(val('quote') || 'null');
		chk = JSON.parse(val('auto_check') || 'null');
	} catch {
		return { person: 'quote unreadable' };
	}
	if (!q || !chk || chk.kind !== 'pdf' || q.source !== 'file')
		return { person: 'no instant file quote' };
	const door = val('door') === 'childrens' ? 'childrens' : 'all';
	const languages = val('languages')
		.split(/[,\n;]+/)
		.map((x) => x.trim())
		.filter(Boolean);
	const words = Math.floor(Number(chk.words) || 0);
	const reletterPages =
		door === 'childrens' && val('art_text') === 'reletter'
			? Math.max(0, Math.floor(Number(q.reletterPages) || 0))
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
	const link = val('files_link');
	const files = fd.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
	const total = files.reduce((n, f) => n + f.size, 0);

	const missing = [];
	if (!door) missing.push("which door (children's book or other book)");
	if (!name) missing.push('your name');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) missing.push('a valid email');
	if (!title) missing.push('the book title');
	if (!languages) missing.push('the language(s) you want');
	if (!files.length && !/^https?:\/\//i.test(link)) missing.push('your files or a link to them');
	if (!['yes', 'review'].includes(val('rights'))) missing.push('answers to the rights questions');
	if (missing.length) return json({ ok: false, error: `Please add ${missing.join(', ')}.` }, 400);
	if (total > TI_MAX_BYTES) {
		return json(
			{
				ok: false,
				error:
					'Your files are over 20 MB. Please share them with a link (Google Drive, Dropbox or WeTransfer) instead.',
			},
			413,
		);
	}

	const rows = [
		['Door', TI_DOORS[door]],
		['Name', name],
		['Email', email],
		['Phone', val('phone')],
		['Book title', title],
		['Author', val('book_author')],
		['Where it is published (link or ISBN)', val('book_link')],
		['Language(s) wanted', languages],
		['Formats wanted', fd.getAll('formats').map(String).join(', ')],
		[
			"Words painted into the art (children's)",
			door === 'childrens' ? TI_ART[val('art_text')] || '' : '',
		],
		['Link to files', link],
		[
			'Files attached',
			files.map((f) => `${f.name} (${(f.size / 1048576).toFixed(1)} MB)`).join('; '),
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
		['Automatic file check', val('auto_check')],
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
			fileCount: files.length,
			totalBytes: total,
		});
	}

	let emailOk = false;
	let ghlOk = false;
	if (env.MAILGUN_API_KEY) {
		try {
			const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:660px;margin:0 auto;color:#292524;">
				<h2 style="margin:0 0 12px;">${esc(subject)}</h2>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
				${rows.map((r) => `<tr><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:38%;">${esc(r[0])}</td><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
				<p style="color:#78716c;font-size:12px;margin-top:12px;">Next step: free inspection, then the Translation Edition agreement (e-sign).</p>
			</div>`;
			const mg = new FormData();
			mg.append('from', 'SMP Translation Editions <survey@notify.spiritmediapublishing.com>');
			for (const a of (env.NOTIFY_TO || DEFAULT_TO).split(',')) mg.append('to', a.trim());
			mg.append('subject', subject);
			mg.append('text', text);
			mg.append('html', html);
			mg.append('h:Reply-To', email);
			for (const f of files) mg.append('attachment', f, f.name);
			const r = await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
				method: 'POST',
				headers: { Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY) },
				body: mg,
			});
			emailOk = r.ok;
			if (!r.ok)
				console.log('translation intake mailgun', r.status, (await r.text()).slice(0, 200));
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
	let signUrl = '';
	if (ss.payload && env.ESIGN_SELFSERVE_URL && env.ESIGN_SELFSERVE_SECRET) {
		try {
			const r = await fetch(env.ESIGN_SELFSERVE_URL, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-selfserve-key': env.ESIGN_SELFSERVE_SECRET,
				},
				body: JSON.stringify(ss.payload),
			});
			const out = await r.json().catch(() => ({}));
			if (
				r.ok &&
				typeof out.signUrl === 'string' &&
				out.signUrl.startsWith('https://sign.spiritmediapublishing.com/sign/')
			)
				signUrl = out.signUrl;
			else console.log('translation selfserve refused', r.status, out.error || '');
		} catch (e) {
			console.log('translation selfserve error', e);
		}
	}
	return json({ ok: true, emailOk, ghlOk, ...(signUrl ? { signUrl } : {}) });
}

// ── Author offer sign-up (/publish-your-book/, master plan M12, pmpublish 2026-12-24) ─────────────────────────────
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
		['Link to files', val('files_link')],
		[
			'Files attached',
			files.map((f) => `${f.name} (${(f.size / 1048576).toFixed(1)} MB)`).join('; '),
		],
		['Rights answers', rights],
		['Notes', val('notes')],
	].filter((r) => r[1]);
}

/** -> error text for a sign-up that cannot be accepted, else ''. Pure. */
export function aoMissing(val, files) {
	const missing = [];
	if (!val('name')) missing.push('your name');
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email').toLowerCase())) missing.push('a valid email');
	if (!val('book_title')) missing.push('the book title');
	if (!AO_STATUS[val('book_status')]) missing.push('where your book stands today');
	if (!files.length && !/^https?:\/\//i.test(val('files_link')))
		missing.push('your files or a link to them');
	if ([1, 2, 3, 4].some((i) => !['yes', 'no'].includes(val(`r${i}`))))
		missing.push('answers to the rights questions');
	return missing.length ? `Please add ${missing.join(', ')}.` : '';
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
	const total = files.reduce((n, f) => n + f.size, 0);
	const bad = aoMissing(val, files);
	if (bad) return json({ ok: false, error: bad }, 400);
	if (total > TI_MAX_BYTES) {
		return json(
			{
				ok: false,
				error:
					'Your files are over 20 MB. Please share them with a link (Google Drive, Dropbox or WeTransfer) instead.',
			},
			413,
		);
	}
	const review = [1, 2, 3, 4].every((i) => val(`r${i}`) === 'yes') ? '' : 'RIGHTS REVIEW';
	const rows = aoRows(val, fd, files);
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	const subject = `Author offer SIGN-UP${review ? ` (${review})` : ''} — ${title} — ${name}`;
	if (dryRun) {
		return json({
			ok: true,
			dryRun: true,
			next: 'free check and positioning, then the agreement by e-sign (sign.spiritmediapublishing.com)',
			subject,
			fields: Object.fromEntries(rows.filter(([k]) => k !== 'Email')),
			fileCount: files.length,
			totalBytes: total,
		});
	}
	let emailOk = false;
	let ghlOk = false;
	if (env.MAILGUN_API_KEY) {
		try {
			const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:660px;margin:0 auto;color:#292524;">
				<h2 style="margin:0 0 12px;">${esc(subject)}</h2>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
				${rows.map((r) => `<tr><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:38%;">${esc(r[0])}</td><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
				<p style="color:#78716c;font-size:12px;margin-top:12px;">Next step: free check and positioning, then the agreement (e-sign). Record it in the author offer sign-up log.</p>
			</div>`;
			const mg = new FormData();
			mg.append('from', 'SMP Author Offer <survey@notify.spiritmediapublishing.com>');
			for (const a of (env.NOTIFY_TO || DEFAULT_TO).split(',')) mg.append('to', a.trim());
			mg.append('subject', subject);
			mg.append('text', text);
			mg.append('html', html);
			mg.append('h:Reply-To', email);
			for (const f of files) mg.append('attachment', f, f.name);
			const r = await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
				method: 'POST',
				headers: { Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY) },
				body: mg,
			});
			emailOk = r.ok;
			if (!r.ok) console.log('author offer mailgun', r.status, (await r.text()).slice(0, 200));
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
	return json({ ok: true, emailOk, ghlOk });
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
