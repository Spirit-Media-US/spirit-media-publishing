// Added content per honoree (Kevin 2026-12-31: quote, short answer, how the song names our Father, more lyrics, more photos).
// One file each: src/data/yoof-extra/<slug>.json. withExtra() folds the lyrics into the page's own song lists.
const files = import.meta.glob('../../../data/yoof-extra/*.json', { eager: true, import: 'default' });
export const extraFor = (slug) => files[`../../../data/yoof-extra/${slug}.json`] ?? {};

// "pronoun": "she" | "he" in that file switches ON "Our Prayer for <name>" and the her/his wording (Kevin notes #73, #75).
// Taken from words in each person's own or published biography, never from the name; a page without it shows no prayer and repeats the name instead of a pronoun.
const WORDS = {
	she: { they: 'she', them: 'her', their: 'her', child: 'daughter' },
	he: { they: 'he', them: 'him', their: 'his', child: 'son' },
};
export const pronounsFor = (slug) => WORDS[extraFor(slug).pronoun] ?? null;

// These did not write the words of the song (their pages' own credits; Bill Gaither wrote music): never "<name>'s lyrics".
const SINGS_ANOTHERS_SONG = ['jenn-johnson', 'dante-bowe', 'melissa-helser', 'bill-gaither'];
export const wroteLyrics = (slug) => !SINGS_ANOTHERS_SONG.includes(slug);

export function withExtra(page) {
	const x = extraFor(page.slug);
	const h = x.embeds?.length ? { ...page, embeds: [...page.embeds, ...x.embeds] } : page;
	const add = x.moreLines ?? [];
	if (!add.length) return h;
	const same = (a, b) => a.toLowerCase() === b.toLowerCase();
	const own = add.find((m) => same(m.song, h.songs[0].title));
	const others = add.filter((m) => m !== own);
	const listed = (h.moreSongs?.songs ?? []).map((s) => {
		const m = others.find((o) => same(o.song, s.title));
		return m && !s.line ? { ...s, line: m.lines.join('\n') } : s;
	});
	const fresh = others
		.filter((m) => ![...listed, ...h.songs].some((s) => same(s.title, m.song)))
		.map((m) => ({ title: m.song, line: m.lines.join('\n'), credit: m.credit, sourceUrl: m.sourceUrl }));
	return {
		...h,
		...(own ? { whyLyric: [...(h.whyLyric ?? []), ...own.lines] } : {}),
		...(listed.length || fresh.length ? { moreSongs: { ...h.moreSongs, songs: [...listed, ...fresh] } } : {}),
	};
}
