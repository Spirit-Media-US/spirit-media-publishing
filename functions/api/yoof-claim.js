// Cloudflare Pages Function — 2027 The Year of Our Father: REQUEST a Worship Leader's Bible (private, $0).
// Route: POST /api/yoof-claim (JSON). Form: src/pages/2027-the-year-of-our-father/receive.astro.
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py), functions/api/*, /srv/sites/smp-forms
// NEAREST: functions/api/yoof-nomination.js (Turnstile + honeypot form route; storage = GHL)
// NOT-REUSED-BECAUSE: claimants may never go to GHL (gifting study s3/s6.11); a claim needs a private store, one-time
//   codes and a state machine, so it is its own route; the shared logic lives once in functions/_lib/yoof-claims.js
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md
//
// Rules + storage: functions/_lib/yoof-claims.js (read its header). In short: this route only RECORDS a request.
// A request with a valid one-time code (from Kevin's letter to the official contact) is verified; any other request
// stays UNVERIFIED until a person confirms it with the official contact we already hold. Nothing ships from here and
// this route sends no email to anyone. Personal data goes only to the private KV namespace YOOF_CLAIMS; never logged.
// GUARDS: Turnstile REQUIRED (fails closed when TURNSTILE_SECRET_KEY is unset) · honeypot `website_hp` · rate limit
// per hashed IP · field limits · fails closed (500) when the YOOF_CLAIMS binding is missing.

import { createClaim, rateOk, sha256, validate, verifyTurnstile } from '../_lib/yoof-claims.js';

const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			'X-Robots-Tag': 'noindex, nofollow',
		},
	});

export async function onRequestPost({ request, env }) {
	let body;
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	if (body?.website_hp) return json({ ok: true, status: 'received' }); // honeypot: bots fill hidden fields

	if (!env.TURNSTILE_SECRET_KEY || !env.YOOF_CLAIMS)
		return json({ ok: false, error: 'Server not configured.' }, 500);
	const ip = request.headers.get('cf-connecting-ip') || '';
	if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body?.turnstile, ip)))
		return json({ ok: false, error: 'Please complete the security check and try again.' }, 400);
	if (!(await rateOk(env.YOOF_CLAIMS, ip)))
		return json(
			{ ok: false, error: 'Too many requests from this network. Please try again later.' },
			429,
		);

	const { values, error } = validate(body);
	if (error) return json({ ok: false, error }, 400);

	try {
		const ipHash = ip ? (await sha256(`yoof-ip|${ip}`)).slice(0, 16) : '';
		const { claim } = await createClaim(env.YOOF_CLAIMS, values, { ipHash });
		if (claim.state === 'declined')
			return json({
				ok: true,
				status: 'declined',
				message: 'Thank you for letting us know. Nothing will be sent.',
			});
		if (claim.state === 'verified')
			return json({
				ok: true,
				status: 'confirmed',
				message:
					'Thank you. Your request is confirmed. Before anything is printed we will confirm the exact name to print with your team.',
			});
		return json({
			ok: true,
			status: 'received',
			message:
				"Thank you. We received your request. We will confirm it with the honoree's team through the official contact we already hold. Nothing is sent until that is confirmed.",
		});
	} catch (e) {
		console.log('yoof claim store error', e?.name || 'error'); // never log the request: it holds an address
		return json({ ok: false, error: 'We could not save your request. Please try again.' }, 502);
	}
}
