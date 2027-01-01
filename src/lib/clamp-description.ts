// Meta-description cap (3ac, 2026-11-13): the community app's 2ya clampDescription
// (community src/lib/chapter-meta.ts), ported for the English marketing pages. Collapse
// whitespace; result <= 160 code points (Bing/Google truncate past that). Text under the cap is
// returned unchanged. Longer text ends where a reader would stop, never with "…" (2027-01-01):
// after its last whole sentence that fits, else at the end of a phrase, else at a whole word.
export const META_DESCRIPTION_MAX = 160;
const MIN = 60; // a shorter remainder says too little

const cpLen = (s: string) => [...s].length;
// A full stop after these is not the end of a sentence; nor is one after a single initial ("A. W. Tozer").
const ABBREVIATION = /(?:^|[\s(“"])(?:Dr|Mr|Mrs|Ms|Rev|St|Jr|Sr|vs|No|Vol|[A-Z])\.$/;
// Words a phrase cannot end on.
const DANGLING =
	/[\s,;:–—-]+(?:a|an|the|and|or|but|nor|so|of|to|in|on|at|by|for|from|with|into|as|is|are|was|were|be|that|which|who|whose|when|while|where|how|what|why|if|than|then|this|these|those|his|her|its|their|our|your|my|it|he|she|they|you|we|not|no|can|will|has|have|had|about|through|between|over|under|after|before|until|because|every|each|one|de|la|el|los|las|un|una|y|que|en|le|les|des|du|et|à|con|por|para)$/iu;

export function clampDescription(raw: string, max = META_DESCRIPTION_MAX): string {
	const clean = raw
		.replace(/\p{Cc}+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (cpLen(clean) <= max) return clean;
	// One code point more than fits, so that an end exactly at the limit still counts.
	const head = [...clean].slice(0, max + 1).join('');

	let sentence = '';
	for (const m of head.matchAll(/[.!?][”"’')]*(?=\s)/g)) {
		const upTo = head.slice(0, m.index + m[0].length);
		if (!ABBREVIATION.test(upTo)) sentence = upTo;
	}
	if (cpLen(sentence) >= MIN) return sentence;

	// No whole sentence: room for the full stop, then the last phrase end, else the last word.
	const room = [...head].slice(0, max).join('');
	const phrase = [...room.matchAll(/[,;:](?=\s)|\s[–—](?=\s)/g)]
		.map((m) => room.slice(0, m.index))
		.filter((s) => cpLen(s) >= MIN)
		.pop();
	let words = phrase ?? room.slice(0, room.lastIndexOf(' '));
	// Never stop inside a bracket: end before it.
	const open = words.lastIndexOf('(');
	if (open > words.lastIndexOf(')')) words = words.slice(0, open);
	for (let prev = ''; prev !== words; ) {
		prev = words;
		words = words.replace(DANGLING, '').replace(/[\s,;:–—-]+$/, '');
	}
	return /[.!?][”"’')]*$/.test(words) ? words : `${words}.`;
}
