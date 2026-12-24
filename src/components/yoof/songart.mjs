// Which drawn artwork stands for an honoree who has no cleared photo yet. The song (or instrument) picks the motif;
// a motif is not repeated within 10 days, so neighbours in the calendar always look different.
export const PALETTES = {
	rain: ['#161c44', '#4a5ca6'],
	house: ['#0b3134', '#2b7f78'],
	rays: ['#6a3a05', '#e3a03c'],
	waves: ['#062a42', '#2a86a6'],
	keys: ['#32123a', '#87478f'],
	strings: ['#33200f', '#a06a35'],
	record: ['#1c1a22', '#5b5468'],
	staff: ['#152a4a', '#4d79b3'],
	hills: ['#43264f', '#e08a6e'],
	path: ['#12331f', '#5a9b62'],
	heart: ['#6b2a4b', '#dc93ad'],
};
const RULES = [
	['rain', /\brain\b/i],
	['house', /\bhouse\b/i],
	['strings', /guitar/i],
	['keys', /pian(o|ist)/i],
	['waves', /\bdeep\b|slaves|\bsea\b|ocean|river/i],
	['heart', /\bheart\b|\blove\b/i],
	['path', /\bway\b|\brun\b/i],
	['staff', /hymn/i],
	['rays', /\bgood\b|\blight\b|heaven|glory/i],
];
const FALLBACK = ['record', 'staff', 'hills', 'path', 'rays', 'keys', 'strings', 'waves', 'heart', 'house', 'rain'];

/** Map slug -> motif for honorees in date order. */
export function motifs(list) {
	const out = new Map();
	const recent = [];
	for (const h of list) {
		if (h.photo) continue;
		const text = `${h.songs[0].title} ${h.role}`;
		const wanted = RULES.filter(([, re]) => re.test(text)).map(([m]) => m);
		const pick = [...wanted, ...FALLBACK].find((m) => !recent.includes(m)) ?? FALLBACK[0];
		out.set(h.slug, pick);
		recent.push(pick);
		if (recent.length > 9) recent.shift();
	}
	return out;
}
