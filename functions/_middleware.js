// Production pages.dev alias (spirit-media-publishing.pages.dev) -> 301 to spiritmediapublishing.com,
// same path + query. Preview aliases and the real domain pass straight through. Mirrors FHB's
// functions/_middleware.js redirect step (unit 2mp).
// Preview Comment button (pmbuilder 2026-12-31): on PREVIEW hosts with the preview bindings only
// (functions/_lib/preview-notes.js), a browser that opened Kevin's private link gets one <script> tag for the button.
// Production (real domain, production alias, production <hash> addresses) never matches, and dist/ never contains it.
import { pagesDevRedirectTarget } from './_lib/pagesdev-redirect.js';
import { withPreviewNotes } from './_lib/preview-notes.js';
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
	return withPreviewNotes(request, env, (r) => (r === request ? next() : next(r)));
}
