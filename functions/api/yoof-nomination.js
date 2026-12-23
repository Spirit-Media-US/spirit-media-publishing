// Cloudflare Pages Function — 2027 The Year of Our Father nominations → GoHighLevel (private)
// Route: POST /api/yoof-nomination (JSON). Form: src/pages/2027-the-year-of-our-father/nominate.astro.
// BUILD-CHECK: searched nomination form turnstile (tool-inventory.py) + functions/api, /srv/sites/smp-forms, community Turnstile
// NEAREST: functions/api/author-survey.js translationIntake + tiGhl (GHL email-only contact + tag + note, prod-only mail)
// NOT-REUSED-BECAUSE: tiGhl hard-codes the translation tags/source and lives inside the translation route; this ports it
//   with campaign tags. Turnstile verify ported from community src/pages/api/library/guest-review.ts verifyTurnstile.
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 4)
//
// STORAGE = where SMP forms store submissions (smp-forms submit.js, author-survey.js): a GHL contact in the SMP location
// (identity by EMAIL ONLY, never phone: reference-ghl-upsert-phone-collision), tagged `yoof-nomination`, with the
// nomination as a contact NOTE. Nominator name/email live ONLY in GHL: never in git, never on a page.
// MAIL: the team notice (Mailgun, same as the other SMP forms) is sent ONLY on the production host. On a preview host
// (*.pages.dev) nothing is emailed; the GHL record is still written, extra-tagged `yoof-nomination-preview-test`, so a
// preview test proves the record lands.
// GUARDS: Turnstile REQUIRED (fails closed when TURNSTILE_SECRET_KEY is unset) · honeypot `website_hp` · field limits.

const GHL_LOCATION_ID = 'oPP9m0hKJpU6cFB7yD9w';
const MAILGUN_DOMAIN = 'notify.spiritmediapublishing.com';
const FROM = 'SMP Year of Our Father <survey@notify.spiritmediapublishing.com>';
const DEFAULT_TO = 'kevin@spiritmediapublishing.com';
const PROD_HOSTS = new Set(['spiritmediapublishing.com', 'www.spiritmediapublishing.com']);
const API = 'https://services.leadconnectorhq.com';

const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const esc = (x) =>
	String(x == null ? '' : x)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');

// Field key → [label, max length, required]
export const FIELDS = {
	nominee: ['Nominee (worship leader or songwriter)', 120, true],
	songs: ['Song title(s)', 400, true],
	line: ['The line that points to our Father', 300, true],
	link: ['Link to the official song or video', 500, true],
	why: ['Why they should be honored', 2000, true],
	name: ['Nominator name', 120, true],
	email: ['Nominator email', 200, true],
};

/** Validate + trim a JSON body. Returns { values } or { error }. Pure. */
export function validate(body) {
	const values = {};
	const missing = [];
	for (const [k, [label, max, req]] of Object.entries(FIELDS)) {
		const v = String(body?.[k] ?? '').trim();
		if (v.length > max) return { error: `${label} is too long (max ${max} characters).` };
		if (req && !v) missing.push(label.toLowerCase());
		values[k] = v;
	}
	if (missing.length) return { error: `Please add: ${missing.join(', ')}.` };
	values.email = values.email.toLowerCase();
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
		return { error: 'Please enter a valid email.' };
	if (!/^https?:\/\/\S+$/i.test(values.link))
		return { error: 'Please paste a full link (https://...).' };
	return { values };
}

async function verifyTurnstile(secret, token, ip) {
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

export async function onRequestPost({ request, env }) {
	const prod = PROD_HOSTS.has(new URL(request.url).hostname);
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	if (body?.website_hp) return json({ ok: true }); // honeypot: bots fill hidden fields

	if (!env.TURNSTILE_SECRET_KEY || !env.GHL_API_TOKEN)
		return json({ ok: false, error: 'Server not configured.' }, 500);
	const ip = request.headers.get('cf-connecting-ip') || '';
	if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body?.turnstile, ip)))
		return json({ ok: false, error: 'Please complete the security check and try again.' }, 400);

	const { values, error } = validate(body);
	if (error) return json({ ok: false, error }, 400);

	const rows = Object.entries(FIELDS).map(([k, [label]]) => [label, values[k]]);
	const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
	const subject = `Year of Our Father nomination: ${values.nominee}${prod ? '' : ' (PREVIEW TEST)'}`;

	let ghlOk = false;
	try {
		ghlOk = await ghlRecord(env.GHL_API_TOKEN, {
			name: values.name,
			email: values.email,
			tags: prod ? ['yoof-nomination'] : ['yoof-nomination', 'yoof-nomination-preview-test'],
			note: `${subject}\n\n${text}`,
		});
	} catch (e) {
		console.log('yoof nomination ghl error', e);
	}

	let emailOk = false;
	if (prod && env.MAILGUN_API_KEY) {
		try {
			const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:660px;margin:0 auto;color:#292524;">
				<h2 style="margin:0 0 12px;">${esc(subject)}</h2>
				<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
				${rows.map((r) => `<tr><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-weight:700;font-size:13px;width:38%;">${esc(r[0])}</td><td style="vertical-align:top;padding:8px 12px;border-bottom:1px solid #eee;font-size:14px;white-space:pre-wrap;">${esc(r[1])}</td></tr>`).join('')}
				</table>
				<p style="color:#78716c;font-size:12px;margin-top:12px;">Next: the research seat checks the nominee against the dossier standard before the roster.</p>
			</div>`;
			const form = new URLSearchParams();
			form.set('from', FROM);
			form.set('to', env.NOTIFY_TO || DEFAULT_TO);
			form.set('subject', subject);
			form.set('text', text);
			form.set('html', html);
			const r = await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
				method: 'POST',
				headers: {
					Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY),
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: form.toString(),
			});
			emailOk = r.ok;
		} catch (e) {
			console.log('yoof nomination mailgun error', e);
		}
	}

	if (!ghlOk && !emailOk)
		return json({ ok: false, error: 'We could not save your nomination. Please try again.' }, 502);
	return json({ ok: true, preview: !prod });
}

// Port of author-survey.js tiGhl: identity by email only; an existing contact is additive (tags + note only).
async function ghlRecord(token, { name, email, tags, note }) {
	const headers = {
		Authorization: `Bearer ${token}`,
		Version: '2021-07-28',
		'Content-Type': 'application/json',
	};
	let contactId = null;
	const look = await fetch(
		`${API}/contacts/?${new URLSearchParams({ locationId: GHL_LOCATION_ID, query: email, limit: '20' })}`,
		{ headers },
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
		const t = await fetch(`${API}/contacts/${contactId}/tags`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ tags }),
		});
		if (!t.ok) throw new Error(`ghl tag ${t.status}`);
	} else {
		const [firstName, ...rest] = name.split(/\s+/);
		const c = await fetch(`${API}/contacts/`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				locationId: GHL_LOCATION_ID,
				email,
				firstName,
				lastName: rest.join(' ') || undefined,
				source: '2027 The Year of Our Father nomination (website)',
				tags,
			}),
		});
		if (!c.ok) throw new Error(`ghl create ${c.status}`);
		const made = await c.json();
		contactId = made?.contact?.id || made?.id;
	}
	if (!contactId) throw new Error('ghl returned no contact id');
	const n = await fetch(`${API}/contacts/${contactId}/notes`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ body: note.slice(0, 15000) }),
	});
	if (!n.ok) throw new Error(`ghl note ${n.status}`);
	return true;
}
