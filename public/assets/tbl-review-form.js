/* TBL guest review form for spiritmediapublishing.com book pages (copy of raisedinabarn.org assets/tr-form.js) (tbl-book-reviews, L4315). Loaded only when the reader opens
   "Write a review". Posts JSON to TBL's /api/library/guest-review; the reader confirms by email, then the review is
   screened and appears on every site that shows the book. No account, no cookies, nothing stored here.
   BUILD-CHECK: page asset, not a tool. Searched FHB/src + community/src for review-form client code (2026-12-15).
   NEAREST: FHB/src/pages/review.astro inline script (posts to /api/review-submit, fhb_reviews).
   NOT-REUSED-BECAUSE: it is inline in an Astro page for a different API + table (fhb_reviews, a §3 non-goal to touch);
     this static Python-built site cannot import it, and guest-review takes a different body (work_key, email confirm).
   APPROVED-BY: kevin L4315 2026-12-08 "Then add RIAB review to RIAB site" + Q2 "all ye" (no-account form); deploy directive 2026-12-15T09:46Z. */
(() => {
	var MSG = {
		bad_stars: 'Please choose a star rating.',
		missing_review: 'Please write a few words for your review.',
		missing_name: 'Please add your name.',
		bad_name: 'Please use your name, not an email address, in the name box.',
		bad_email: 'Please check your email address.',
		rate_limited:
			'Thank you! We have received several reviews from you already. Please try again later.',
		challenge_failed: 'We could not verify this request. Please try again.',
		origin_not_allowed:
			'Reviews cannot be sent from this page. Please review on The Believer’s Library.',
		not_found: 'This book could not be found. Please review on The Believer’s Library.',
	};
	var DONE_DEFAULT =
		'Thank you! Please check your email and click the link to confirm your review. Once confirmed and checked, ' +
		'it will appear here, on The Believer’s Library and on Spirit Media Publishing.';
	function wire(f) {
		if (f.dataset.wired) return;
		f.dataset.wired = '1';
		// es/fr pages send their own messages (data-msgs); a page without them keeps the English ones above
		var M = f.dataset.msgs ? JSON.parse(f.dataset.msgs) : MSG;
		var out = f.querySelector('.tr-msg'),
			btn = f.querySelector('button[type=submit]');
		f.addEventListener('submit', (ev) => {
			ev.preventDefault();
			var d = new FormData(f),
				star = f.querySelector('input[name=stars]:checked');
			var body = {
				work_key: f.dataset.workKey,
				stars: star ? Number(star.value) : 0,
				review: (d.get('review') || '').trim(),
				name: (d.get('name') || '').trim(),
				email: (d.get('email') || '').trim(),
				city: (d.get('city') || '').trim(),
				country: (d.get('country') || '').trim(),
				website: d.get('website') || '',
			};
			if (!body.stars) {
				out.textContent = M.bad_stars;
				return;
			}
			if (!body.review) {
				out.textContent = M.missing_review;
				return;
			}
			btn.disabled = true;
			out.textContent = M.sending || 'Sending…';
			fetch(f.dataset.endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			})
				.then((r) => r.json().catch(() => ({ ok: false })))
				.then((j) => {
					if (j && j.ok) {
						f.reset();
						f.querySelectorAll('label,fieldset,button').forEach((n) => {
							n.hidden = true;
						});
						out.textContent = f.dataset.done || DONE_DEFAULT;
					} else {
						btn.disabled = false;
						out.textContent =
							M[j && j.error] ||
							M.failed ||
							'Sorry, your review could not be sent. Please try again in a moment.';
					}
				})
				.catch(() => {
					btn.disabled = false;
					out.textContent =
						M.offline ||
						'Sorry, your review could not be sent. Please check your connection and try again.';
				});
		});
	}
	document.querySelectorAll('form.tr-guest').forEach(wire);
})();
