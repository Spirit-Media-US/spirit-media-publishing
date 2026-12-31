// 2027 The Year of Our Father: THE list of honoree pages Kevin has approved for the public. The only release switch.
// A page not listed here is not built on a production build. An empty list = no 2027 page of any kind is public.
// The first entry also opens the hub and the nomination and request pages. Previews show every page and ignore this list.
//
// One line per page, only after Kevin approved THAT page (kevin-decisions.md):
//   { slug: 'gloria-gaither', live: '2027-01-02', ruling: 'L6001' },
//     slug   = the slug in src/content/honorees
//     live   = the Eastern date the page first goes public (its datePublished); never change it afterwards
//     ruling = the kevin-decisions.md line that approves this page
// A wrong slug, a repeat, a missing ruling or a live date still ahead stops the production build (src/lib/yoof.mjs).
export const APPROVED = [
	{ slug: 'gloria-gaither', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'cory-asbury', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'pat-barrett', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'jonathan-david-helser', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'jenn-johnson', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'cody-carnes', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'don-moen', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'ryan-ellis', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'chandler-moore', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'stuart-townend', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'dante-bowe', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'melissa-helser', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'elijah-oyelade', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'tony-brown', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'mack-brock', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'brian-johnson', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'forrest-frank', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'matt-maher', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'eddie-james', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'chris-tomlin', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'aodhan-king', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'ethan-hulse', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'bill-gaither', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'joth-hunt', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'covie', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'abbie-gamboa', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'brooke-ligertwood', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'josh-baldwin', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'dave-kull', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'don-hamilton', live: '2026-12-31', ruling: 'L5957' },
	{ slug: 'phil-wickham', live: '2026-12-31', ruling: 'L5957' },
];
