// Blog tags as shown to readers and search engines. A tag Kevin retired (2026-12-30: "drop the use of Kingdom
// Messengers") can stay on old posts in Sanity; it is left out here, in one place.
const RETIRED = new Set(['Kingdom Messenger']);
export const shownTags = (tags?: string[] | null): string[] =>
	(tags ?? []).filter((t) => !RETIRED.has(t));
