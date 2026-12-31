// Cloudflare Pages Function — "Share your own impact" on the 2027 honoree pages (2026-12-31).
// BUILD-CHECK: ls functions/api: none stores likes or public notes.
// NEAREST: functions/api/preview-notes.js (D1 route, hashed key) and yoof-nomination.js (Turnstile, honeypot).
// NOT-REUSED-BECAUSE: the first is private to Kevin, the second writes to GHL; see functions/_lib/yoof-impact.js.
// APPROVED-BY: Kevin 2026-12-31 via brief claude-config/jobs/year-of-our-father/brief-share-20261231.md
//
//   GET  ?slug=gloria-gaither                         -> { stories (approved only, each with its loves), form }
//   POST { action: love|unlove, slug, story: id, visitor } -> { loves }   one heart per approved note (Kevin note #69)
//   POST { action: story, slug, text, name, place, consent, turnstile, website_hp } -> stored PENDING
//   POST { action: list, state } | { action: approve|reject, id }   header x-yoof-impact-key required, else 403
// A missing binding = 503 "Not available yet." for everything (bindings exist on the PREVIEW environment only).

import { verifyTurnstile } from '../_lib/yoof-claims.js';
import {
	addStory,
	adminOk,
	approvedStories,
	decide,
	impactEnabled,
	ipHash,
	listStories,
	rateOk,
	realSlug,
	validateStory,
	vote,
} from '../_lib/yoof-impact.js';

// "<" leaves as \u003c, so the reply is inert even if something treats it as HTML; the page prints it as plain text.
const json = (obj, status = 200) =>
	new Response(JSON.stringify(obj).replace(/</g, '\\u003c'), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
			'X-Robots-Tag': 'noindex, nofollow',
		},
	});
const fail = (error, status) => json({ ok: false, error }, status);
const off = () => fail('Not available yet.', 503);

const VOTES = { love: true, unlove: false };

const guarded = (fn) => async (ctx) => {
	if (!impactEnabled(ctx.env)) return off();
	try {
		return await fn(ctx);
	} catch (e) {
		console.log('yoof impact error', e?.message);
		return off();
	}
};

export const onRequestGet = guarded(async ({ request, env }) => {
	const url = new URL(request.url);
	const slug = url.searchParams.get('slug');
	if (!(await realSlug(env, url.origin, slug))) return fail('Unknown page.', 404);
	const db = env.YOOF_IMPACT_DB;
	return json({
		ok: true,
		stories: await approvedStories(db, slug),
		form: Boolean(env.TURNSTILE_SECRET_KEY),
	});
});

export const onRequestPost = guarded(async ({ request, env }) => {
	const url = new URL(request.url);
	const from = request.headers.get('origin');
	if (from && from !== url.origin) return fail('Forbidden.', 403);
	let p;
	try {
		p = await request.json();
	} catch {
		return fail('Invalid request.', 400);
	}
	const action = String(p?.action || '');
	if (['list', 'approve', 'reject'].includes(action)) return admin(request, env, action, p);
	if (action !== 'story' && !Object.hasOwn(VOTES, action)) return fail('Unknown action.', 400);
	if (!(await realSlug(env, url.origin, p.slug))) return fail('Unknown page.', 404);
	const ip = request.headers.get('cf-connecting-ip') || '';
	const hash = await ipHash(env, ip);
	if (!hash) return fail('Invalid request.', 400);
	return action === 'story' ? story(env, p, ip, hash) : press(env, p, VOTES[action], hash);
});

async function admin(request, env, action, p) {
	if (!(await adminOk(env, request.headers.get('x-yoof-impact-key'))))
		return fail('Forbidden.', 403);
	const db = env.YOOF_IMPACT_DB;
	if (action === 'list') return json({ ok: true, stories: await listStories(db, p.state) });
	const r = await decide(db, p.id, action === 'approve' ? 'approved' : 'rejected');
	return r.error ? fail(r.error, r.status) : json({ ok: true, ...r });
}

async function press(env, p, on, hash) {
	if (!(await rateOk(env.YOOF_IMPACT_DB, 'vote', hash)))
		return fail('Please try again a little later.', 429);
	const r = await vote(env, { slug: p.slug, id: p.story, on, visitor: p.visitor, hash });
	return r.error ? fail(r.error, r.status) : json({ ok: true, ...r });
}

async function story(env, p, ip, hash) {
	if (p.website_hp) return json({ ok: true }); // honeypot: bots fill hidden fields
	if (!env.TURNSTILE_SECRET_KEY) return off();
	const { values, error } = validateStory(p);
	if (error) return fail(error, 400);
	if (!(await verifyTurnstile(env.TURNSTILE_SECRET_KEY, p.turnstile, ip)))
		return fail('Please complete the security check and try again.', 400);
	if (!(await rateOk(env.YOOF_IMPACT_DB, 'story', hash)))
		return fail('Please try again a little later.', 429);
	await addStory(env.YOOF_IMPACT_DB, p.slug, values);
	return json({ ok: true });
}
