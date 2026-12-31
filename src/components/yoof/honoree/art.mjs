// Year of Our Father honoree pages: palettes + helpers for the designed (drawn) song art.
// Every palette is dark, so cream type passes contrast on all of them. No red backgrounds.
export const PALETTES = [
	{ bg: '#101431', line: '#8ea6ff', glow: '#f3d9a4' },
	{ bg: '#0d3536', line: '#79cdbf', glow: '#f3d9a4' },
	{ bg: '#371a35', line: '#dca6cb', glow: '#f7d6b0' },
	{ bg: '#1c3626', line: '#a5cf95', glow: '#f2e3b3' },
	{ bg: '#3a2612', line: '#e3b063', glow: '#f9e7c6' },
	{ bg: '#1a2c45', line: '#86bfe6', glow: '#f6c9b2' },
];
export const MOTIFS = ['rain', 'rays', 'record', 'strings', 'wave', 'staff'];

const dayNo = (iso) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86400000) - Math.floor(Date.UTC(2027, 0, 1) / 86400000);
/** Same day = same art, on every build. Neighbouring days never share a motif or a palette. */
// The palette shifts one step each round of six, so day 2 and day 8 share a drawing but not a color.
export const paletteFor = (iso) => PALETTES[(dayNo(iso) + Math.floor(dayNo(iso) / MOTIFS.length)) % PALETTES.length];
/** Rain falls only on a page whose honored song is about rain ("It's Beginning to Rain"), never by calendar day. */
export const isRainSong = (h) => /\brain\b/i.test(h.songs[0].title);
export const motifFor = (iso, shift = 0) => MOTIFS[(dayNo(iso) + shift) % MOTIFS.length];

/** Small seeded random, so the drawings are identical on every build. */
export function seeded(n) {
	let s = (n * 9301 + 49297) % 233280;
	return () => {
		s = (s * 9301 + 49297) % 233280;
		return s / 233280;
	};
}
export const seedFor = (iso) => dayNo(iso) + 7;

/** Real pixel size, read from the Sanity address (…-1024x768.jpg). */
export function pixels(src) {
	const m = src.match(/-(\d+)x(\d+)\.[a-z]+$/i);
	return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 960, h: 1200 };
}
/** Sanity address at a width, never above the real width. */
export const sized = (src, w) => `${src}?w=${Math.min(w, pixels(src).w)}&fm=webp&q=85`;
/** The same picture in smaller widths too, so a phone does not download the desktop size (Kevin note 78). Never above `max`. */
export const sizedSet = (src, max) => {
	const top = Math.min(max, pixels(src).w);
	return [...[480, 720, 800, 1024].filter((w) => w < top), top]
		.map((w) => `${sized(src, w)} ${w}w`)
		.join(', ');
};

/** Licence page for a Creative Commons licence name such as "CC BY-SA 4.0". */
export function licenceUrl(name) {
	const m = name.match(/^CC (BY(?:-SA)?) (\d\.\d)$/);
	return m ? `https://creativecommons.org/licenses/${m[1].toLowerCase()}/${m[2]}/` : undefined;
}
