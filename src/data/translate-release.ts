// ONE release switch for the translate offer: /translate-your-book/ and its answer pages
// (/translate-your-book/spanish/, /childrens-books/). true = noindex + preview bar.
// false since the 2027 pages release (Kevin 2026-12-31 "Launch tonight."); every page follows.
export const TRANSLATE_PREVIEW = false;

// Author offer /publish-your-book/ (master plan M12, pmpublish 2026-12-24): its OWN switch, same pattern.
// true = noindex + preview bar, out of the sitemap (astro.config.mjs), and the sign-up form is a DRY RUN off the
// production host (functions/api/author-survey.js?offer=author). Flip to false ONLY on Kevin's own yes to THIS
// release (feedback_nothing_goes_live_without_kevin_yes), shipped dev -> main with Approved-By.
export const AUTHOR_OFFER_PREVIEW = true;

// Additional formats page /additional-formats/ (eBook + audiobook, Kevin 2026-12-31): its OWN switch, same pattern.
// true = noindex + out of the sitemap (astro.config.mjs). false since the same release.
export const FORMATS_PREVIEW = false;

// New book page /publish-your-new-book/ (2027 12 Reasons page): its OWN switch, same pattern.
// true = noindex + preview bar + out of the sitemap (astro.config.mjs). false since the same release.
export const NEW_BOOK_PREVIEW = false;
