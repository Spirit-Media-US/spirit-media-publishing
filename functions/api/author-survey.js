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
// Never creates an agreement and never emails the author: the team inspects first.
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

	if (dryRun) {
		return json({
			ok: true,
			dryRun: true,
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
	return json({ ok: true, emailOk, ghlOk });
}

async function tiGhl(token, { name, email, phone, door, subject, text }) {
	const headers = {
		Authorization: `Bearer ${token}`,
		Version: '2021-07-28',
		'Content-Type': 'application/json',
	};
	const tags = ['translation-offer', `translation-offer-${door}`];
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
			source: 'Translation Edition upload (website)',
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
