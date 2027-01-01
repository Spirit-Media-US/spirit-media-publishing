/**
 * Pages other than the book pages that get the first-screen CSS copy (async-css.mjs, book-critical-css.mjs).
 * Measured 2026-12-26: each of these moved by more than 0.1 when its stylesheet came late. Pages that stay under 0.1
 * (home, bookstore, about, publishing, blog posts ...) are left out on purpose: the copy adds about 3 KB to the download.
 * Built file, relative to dist/. A renamed or removed page must be changed here too: the build test says so.
 */
export const FIRST_SCREEN_PAGES = [
	'marketing/index.html',
	'blog/index.html',
	'media-center/index.html',
	'portfolio/index.html',
	'join/index.html',
	'thank-you/index.html',
	'publishing-options/index.html',
	'reels-for-authors/index.html',
	'bookstore/express-books/index.html',
	'authors/alfred-cherubim/index.html',
	'privacy/index.html',
	'terms/index.html',
	'404.html',
	// 2026-12-31, layout shift on Google PageSpeed (phone / computer): translate 0.52 / 0.84, formats 0.20 / 1.08, new book 0.70 / 0.89
	'translate-your-book/index.html',
	'translate-your-book/spanish/index.html',
	'translate-your-book/childrens-books/index.html',
	'additional-formats/index.html',
	'publish-your-new-book/index.html',
	'publish-your-childrens-book/index.html',
	// the Raised in a Barn order pages: styles only, the form and its scripts are not touched
	'checkout/raised-in-a-barn/index.html',
	'checkout/raised-in-a-barn/embed/index.html',
	'checkout/raised-in-a-barn/reseller/index.html',
];

/** The 2027 pages (hub, honorees, nominate, receive): all of them, as each honoree page appears on its own day.
 *  Measured 2026-12-31 on a built copy with late stylesheets: Gloria Gaither moved 0.64 on a phone, 0.56 on a computer. */
export const FIRST_SCREEN_2027 = /^2027-the-year-of-our-father\/(?:[^/]+\/)?index\.html$/;
