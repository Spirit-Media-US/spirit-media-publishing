// Cloudflare Pages Function — 2027 The Year of Our Father claim ADMIN (pmsmp + pmshipping only).
// Route: POST /api/yoof-claim-admin (JSON), header `x-yoof-admin-key: <YOOF_CLAIMS_ADMIN_KEY>`.
// BUILD-CHECK: searched "form turnstile claim storage" (tool-inventory.py), functions/api/*, /srv/sites/smp-forms
// NEAREST: none in SMP manages a private record by state; shipper-desk desk.py manages ORDERS (pmshipping), not claims
// NOT-REUSED-BECAUSE: the claim store lives in Cloudflare KV beside the form (no Bethel file holds it); this route is the
//   only way to read or move it. Shared logic lives once in functions/_lib/yoof-claims.js
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-claim-20261223.md
//
// Rules + storage: functions/_lib/yoof-claims.js. No email is sent from here; every step is a record change.
// Actions (body.action):
//   list          { state? }                      -> claims WITHOUT personal data, each with the private check:
//                                                    result looks-right / check / suspicious + the reasons in words
//   get           { id }                          -> one claim WITH personal data (for the desk hand-off)
//   verify        { id, evidence, official_url, honoree_slug? } -> unverified -> verified, after THE HUMAN STEP below;
//                                                    409 if the honoree already has a verified claim (first wins)
//   reject        { id, reason }                  -> rejected, personal data deleted at once
//   confirm-print { id, print_name? }             -> the name for the award page is confirmed
//   set-desk      { id, desk_sid }                -> shipper desk row id (pmshipping record-direct)
//   ship          { id, tracking? }               -> verified -> shipped (needs the award page name confirmed)
//   delivered     { id }                          -> personal data now expires 90 days later
// THE HUMAN STEP, for EVERY request before anything ships, also one that "looks right" (Kevin 2026-12-31, note #83):
//   1. Find the management company, label or church YOURSELF (web search, the honoree's own site, our dossier). Never
//      follow a link or use a site the request gave.
//   2. See that its site names the honoree, or that the honoree's own site names it as management or booking.
//   3. Call the number published THERE, never the one in the request alone. Ask whether the person works there and asked
//      for this gift, and whether the address and the name for the award page are right.
//   4. Only then `verify`: evidence = who confirmed, how, when; official_url = the page where you found the number.
//   No published number: use that site's own contact form or address. Not confirmed: leave it, or `reject`.
//   The honoree's own home and own email are welcome: confirm them the same way, kindly. Never tell the sender of a mark.
//   Sources: ic3.gov/PSA/2023/PSA230324 · pollstar.com 2018-05-15 (UK Entertainment Agents' Association checklist).
// Fails closed: no YOOF_CLAIMS_ADMIN_KEY or no YOOF_CLAIMS binding = 500; wrong key = 403.

import { getClaim, listClaims, sha256, transition } from '../_lib/yoof-claims.js';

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
	if (!env.YOOF_CLAIMS_ADMIN_KEY || !env.YOOF_CLAIMS)
		return json({ ok: false, error: 'Server not configured.' }, 500);
	// Compare digests, not strings, so timing does not reveal the key.
	const given = await sha256(request.headers.get('x-yoof-admin-key') || '');
	const want = await sha256(env.YOOF_CLAIMS_ADMIN_KEY);
	if (given !== want) return json({ ok: false, error: 'Forbidden.' }, 403);

	let p;
	try {
		p = await request.json();
	} catch {
		return json({ ok: false, error: 'Invalid request.' }, 400);
	}
	const kv = env.YOOF_CLAIMS;
	const action = String(p?.action || '');
	if (action === 'list') return json({ ok: true, claims: await listClaims(kv, p.state) });
	if (action === 'get') {
		const c = await getClaim(kv, String(p.id || ''), true);
		return c ? json({ ok: true, claim: c }) : json({ ok: false, error: 'no such claim' }, 404);
	}
	const r = await transition(kv, action, p);
	return r.error
		? json({ ok: false, error: r.error }, r.status || 400)
		: json({ ok: true, claim: r.claim });
}
