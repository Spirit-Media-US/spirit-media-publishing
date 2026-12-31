// Production pages.dev alias (spirit-media-publishing.pages.dev) -> 301 to spiritmediapublishing.com,
// same path + query. Preview aliases and the real domain pass straight through. Mirrors FHB's
// functions/_middleware.js redirect step (unit 2mp).
// Preview Comment button (pmbuilder 2026-12-31): on PREVIEW hosts with the preview bindings only
// (functions/_lib/preview-notes.js notesEnabled), HTML pages get one <script> tag for the button. Production
// (real domain, production alias, production <hash> addresses) never matches, and dist/ never contains it.
import { pagesDevRedirectTarget } from './_lib/pagesdev-redirect.js';
import { notesEnabled } from './_lib/preview-notes.js';
import { yoofApiClosed } from './_lib/yoof-closed.js';

export async function onRequest(context) {
	const { request, next, env } = context;
	const pd = pagesDevRedirectTarget(request.url, request.headers);
	if (pd)
		return new Response(null, {
			status: 301,
			headers: { Location: pd, 'Cache-Control': 'public, max-age=3600' },
		});
	if (yoofApiClosed(request.url)) return new Response('Not found', { status: 404 });
	const res = await next();
	if (request.method !== 'GET' || !notesEnabled(env, new URL(request.url).hostname)) return res;
	if (!(res.headers.get('content-type') || '').includes('text/html')) return res;
	return new HTMLRewriter()
		.on('body', {
			element(e) {
				e.append('<script src="/api/preview-notes?asset=js" defer></script>', { html: true });
			},
		})
		.transform(res);
}
