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
		check_wait:
			'The security check above the button is not finished yet. Please complete it, then send again. Your review is still here.',
		check_blocked:
			'The security check could not be completed, so your review cannot be sent yet. It is still here. Please turn off any ad blocker for this page, or copy your review and try another browser, then send again.',
	};
	// BOT CHECK (Cloudflare Turnstile). Only when the form carries a site key (.tr-check[data-sitekey]); without one the
	// form works exactly as before. This file itself loads only when the reader opens the form, so a closed form costs nothing.
	function botCheck(f, onBlocked) {
		var box = f.querySelector('.tr-check');
		if (!box) return null;
		var id, blocked, loading;
		function fail() {
			blocked = true;
			onBlocked();
			return true;
		}
		function render() {
			if (id !== undefined) return;
			try {
				id = window.turnstile.render(box, {
					sitekey: box.dataset.sitekey,
					language: box.dataset.lang,
					size: box.clientWidth < 300 ? 'compact' : 'flexible',
					'response-field': false,
					callback: () => {
						blocked = false;
						onBlocked(true);
					},
					'error-callback': fail,
				});
			} catch {
				fail();
			}
		}
		function load() {
			if (window.turnstile) return render();
			if (loading) return;
			loading = true;
			blocked = false;
			var s = document.createElement('script');
			s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
			s.onload = () => {
				loading = false;
				if (window.turnstile) render();
				else fail();
			};
			s.onerror = () => {
				loading = false;
				s.remove();
				fail();
			};
			document.head.appendChild(s);
		}
		load();
		return {
			box: box,
			token: () => (id === undefined ? '' : window.turnstile.getResponse(id) || ''),
			// why there is no token, as a message key; a script that did not load is tried again
			why: () => {
				var k = blocked ? 'check_blocked' : 'check_wait';
				if (id === undefined) load();
				return k;
			},
			// a token works once: after any refused send the reader needs a new one
			renew: () => {
				if (id !== undefined) window.turnstile.reset(id);
			},
		};
	}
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
		var checkMsg = false; // the line under the button is about the check, so a passed check may clear it
		var check = botCheck(f, (passed) => {
			if (passed && checkMsg) out.textContent = '';
			if (!passed) out.textContent = M.check_blocked || MSG.check_blocked;
			checkMsg = !passed;
		});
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
			if (check) {
				body.turnstile = check.token();
				if (!body.turnstile) {
					const k = check.why();
					out.textContent = M[k] || MSG[k];
					checkMsg = true;
					return;
				}
			}
			checkMsg = false;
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
						if (check) check.box.hidden = true;
						out.textContent = f.dataset.done || DONE_DEFAULT;
					} else {
						if (check) check.renew();
						btn.disabled = false;
						out.textContent =
							M[j && j.error] ||
							M.failed ||
							'Sorry, your review could not be sent. Please try again in a moment.';
					}
				})
				.catch(() => {
					if (check) check.renew();
					btn.disabled = false;
					out.textContent =
						M.offline ||
						'Sorry, your review could not be sent. Please check your connection and try again.';
				});
		});
	}
	document.querySelectorAll('form.tr-guest').forEach(wire);
})();
