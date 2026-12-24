// ONE release switch for the translate offer: /translate-your-book/ and its answer pages
// (/translate-your-book/spanish/, /cost/, /childrens-books/). true = noindex + preview bar.
// Flip to false only when Kevin approves the translate release (dev -> main); every page follows.
export const TRANSLATE_PREVIEW = true;

// Author offer /take-your-book-to-the-nations/ (master plan M12, pmpublish 2026-12-24): its OWN switch, same pattern.
// true = noindex + preview bar, out of the sitemap (astro.config.mjs), and the sign-up form is a DRY RUN off the
// production host (functions/api/author-survey.js?offer=author). Flip to false ONLY on Kevin's own yes to THIS
// release (feedback_nothing_goes_live_without_kevin_yes), shipped dev -> main with Approved-By.
export const AUTHOR_OFFER_PREVIEW = true;
