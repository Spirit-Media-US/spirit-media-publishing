// Cloudflare Pages Function — preview Comment button API (pmbuilder 2026-12-31).
// BUILD-CHECK: tool-inventory.py "comment preview pin annotate" (2026-12-31); ls functions/api: author-survey,
//   partnership-survey, yoof-claim, yoof-claim-admin, yoof-nomination — none stores notes on a page.
// NEAREST: functions/api/yoof-claim-admin.js (hashed-key admin route over a KV store).
// NOT-REUSED-BECAUSE: that route manages claim records (personal data, KV, state machine); notes need read-after-write
//   storage (D1) and a different gate (preview hosts only). Its hashed-key pattern is reused in _lib/preview-notes.js.
// APPROVED-BY: Kevin 2026-12-30 18:31Z + ~23:50Z via deploy brief
//   claude-config/jobs/year-of-our-father/brief-pmbuilder-comment-button-20261230.md
//
// Logic, gate and routes: functions/_lib/preview-notes.js (shared with FHB and community).
//   GET  ?open=<key>&to=/x/   Kevin's private link: sets the cookie, goes to the page
//   GET  ?asset=js            the button script
//   GET  ?path=/x/&state=open notes
//   POST {action:'add', path, heading, clicked, selector, ox, oy, xpct, ypx, vw, vh, note} | {action:'done'|'reopen', id}
// Production, or no cookie and no key: 404, nothing read or written.

import { handlePreviewNotes } from '../_lib/preview-notes.js';

export const onRequest = ({ request, env }) => handlePreviewNotes(request, env);
