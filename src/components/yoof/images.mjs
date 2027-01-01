// Picture helper for the 2027 The Year of Our Father pages. Every picture is an existing asset (Sanity / R2).
const FHB = 'https://cdn.sanity.io/images/rusi1hyi/production/';
export const R2 = 'https://assets.spiritmediapublishing.com/';

export const PICS = {
	heroWorship: `${FHB}7e6774ee23ba23ca84178a9cf6d30e7df98e7d92-1536x1024.png`,
	sky: `${FHB}36274e0aec379911a68840db4f085e54dbb8cd9b-3000x2260.jpg`, // Pexels 35468561, 哲聖 林
	flags: `${FHB}ac6cd4f70095ffd47f89121b9047963966de79f4-3000x2000.jpg`, // Pexels 30110942, Mathias Reding
	hymnal: `${FHB}4e8060806d15a78c4309d91965e8e40cbff14b74-3000x2000.jpg`, // Pexels 32632180, Zeal Creative Studios
	worshipper: `${FHB}60f88a8513509c4c97dd92603d06e32c0fe6098f-1536x1024.png`,
	wlBible: `${R2}FHB/print/dvc-worship-leaders-1200.webp`,
	plum: `${R2}FHB/print/general-regular-plum-600.webp`,
	charcoal: `${R2}FHB/print/general-regular-charcoal-600.webp`,
	white: `${R2}FHB/print/general-regular-white-600.webp`,
};

/** Sanity URL cropped around a focal point (fractions 0-1), so a face is never cut. */
export function crop(src, w, h, fx = 0.5, fy = 0.5, q = 75) {
	return `${src}?w=${w}&h=${h}&fit=crop&crop=focalpoint&fp-x=${fx}&fp-y=${fy}&auto=format&q=${q}`;
}
export const sized = (src, w, q = 75) => `${src}?w=${w}&auto=format&q=${q}`;
export const srcset = (src, widths) => widths.map((w) => `${sized(src, w)} ${w}w`).join(', ');

/** Portraits of the nations: the FHB country pages' Pexels ("-f") set. fx/fy = the face. */
export const NATIONS = [
	{ id: 'aa8821b46e994ecfec690257b4f8287eb810dbf4-1825x1300', fx: 0.55, fy: 0.5, alt: 'Smiling woman in a bright blue head wrap' },
	{ id: '48f20f07088dc4a1120bc4d199a4f783e3e2015a-1568x1300', fx: 0.54, fy: 0.45, alt: 'Two men in red turbans sharing a smile' },
	{ id: '0dd01dfa4ce5ac6710d00c91c5a7adf7ba1e11aa-1880x1254', fx: 0.52, fy: 0.45, alt: 'Laughing elder in beaded jewelry and a red checked wrap' },
	{ id: '402989fca75569810fd685499235ba69fb5724e2-1880x1253', fx: 0.54, fy: 0.45, alt: 'Man in an embroidered black and white sombrero' },
	{ id: 'b97662a208363f9d75672796365b1511748fd2b1-1880x1253', fx: 0.47, fy: 0.45, alt: 'Father holding his young son close' },
	{ id: '097af4c0b2833edf176afe5de42f01850e9e47b0-1625x1300', fx: 0.49, fy: 0.5, alt: 'Young man in a colorful woven cap' },
	{ id: '59c51a44a4c06371f743249efc2ce4026e25c81a-1880x1253', fx: 0.68, fy: 0.5, alt: 'Mother in white smiling in the sunlight' },
	{ id: 'dc2033cc238db7531f8e95e644d5a9da2f759463-1880x1253', fx: 0.57, fy: 0.45, alt: 'Man in a denim shirt looking across a bay at dusk' },
	{ id: 'a36e54a9419703eac8ee089da49b9ce35c655960-1880x1253', fx: 0.52, fy: 0.4, alt: 'Smiling young woman in a cap among green trees' },
	{ id: '0b1e63ab721eddb3185eaaadcbfaa655637f460f-1733x1300', fx: 0.63, fy: 0.4, alt: 'Woman in a patterned head scarf in her garden' },
	{ id: '1e09ba33c6c4470b70e376a506845d415f51182a-1733x1300', fx: 0.58, fy: 0.45, alt: 'Man in a red plaid shawl on an open plain' },
].map((p) => ({ ...p, src: `${FHB}${p.id}.jpg` }));

/** Calendar cards (Kevin 2026-12-31 notes 64-66): a square around each face, so all faces show at about one size.
 *  [face centre x, face centre y, share of the picture's height the square takes], for the photo in the honoree file. */
const CARD_FACE = {
	'gloria-gaither': [0.46, 0.33, 0.95],
	'cory-asbury': [0.55, 0.33, 0.9],
	'pat-barrett': [0.44, 0.34, 1],
	'jonathan-david-helser': [0.47, 0.3, 0.75],
	'jenn-johnson': [0.52, 0.36, 0.45],
	'cody-carnes': [0.6, 0.34, 0.74],
	'don-moen': [0.54, 0.28, 0.62],
	'ryan-ellis': [0.51, 0.36, 0.72],
	'chandler-moore': [0.57, 0.15, 0.5],
	'stuart-townend': [0.43, 0.24, 0.6],
	'dante-bowe': [0.47, 0.2, 0.5],
	'melissa-helser': [0.43, 0.38, 0.8],
	'elijah-oyelade': [0.49, 0.2, 0.5],
	'mack-brock': [0.55, 0.24, 0.6],
	'brian-johnson': [0.35, 0.22, 0.6],
	'forrest-frank': [0.47, 0.28, 0.85],
	'matt-maher': [0.5, 0.26, 0.4],
	'eddie-james': [0.49, 0.4, 0.95],
	'chris-tomlin': [0.51, 0.22, 0.65],
	'aodhan-king': [0.47, 0.24, 0.6],
	'ethan-hulse': [0.46, 0.33, 0.8],
	'bill-gaither': [0.52, 0.18, 0.55],
	'joth-hunt': [0.52, 0.29, 0.42],
	covie: [0.57, 0.22, 0.75],
	'abbie-gamboa': [0.53, 0.29, 0.62],
	'brooke-ligertwood': [0.52, 0.4, 1],
	'josh-baldwin': [0.51, 0.2, 0.55],
	'dave-kull': [0.47, 0.29, 0.42],
	'don-hamilton': [0.51, 0.21, 0.55],
	'phil-wickham': [0.5, 0.25, 0.75],
};
/** Square card picture, px wide. A new honoree without a line above gets a plain square around photo.focus. */
export function cardSquare(slug, photo, px = 600) {
	const size = /-(\d+)x(\d+)\.\w+$/.exec(photo.src);
	if (!CARD_FACE[slug] || !size) {
		const [x, y] = (photo.focus ?? '50% 42%').split(' ').map((v) => Number.parseFloat(v) / 100);
		return crop(photo.src, px, px, x, y);
	}
	const [w, h] = [Number(size[1]), Number(size[2])];
	const [fx, fy, z] = CARD_FACE[slug];
	const side = Math.min(w, h, Math.round(h * z));
	const at = (v, max) => Math.min(Math.max(0, Math.round(v)), max);
	const left = at(fx * w - side / 2, w - side);
	const top = at(fy * h - side * 0.44, h - side);
	return `${photo.src}?rect=${left},${top},${side},${side}&w=${px}&h=${px}&auto=format&q=75`;
}

/** The wall of photos at the top of the 2027 page (and on its share card): the newest 30 honorees with an own photo.
 *  30 fill every place (6 x 5, 10 x 3, 9 x 4 less the card); with fewer, a "2027" tile takes the last place.
 *  Left out: who has only an embedded photo (Tony Brown). Every photo is credited, linked to its source (Kevin L5714). */
export const WALL_PLACES = 30;
export const wallHonorees = (shown) => shown.filter((h) => h.photo).slice(-WALL_PLACES);

/** Tony Brown has no photo file, only Getty's embed. His card shows this portrait of him alone, cropped to the square
 *  (Kevin note 64: "You can crop Tony Brown photo as needed"); the credit its frame loses is in the Photo credits line. */
export const CARD_EMBED_ID = { 'tony-brown': '614200978' };
export const CARD_CREDIT = {
	'tony-brown': { credit: 'Getty Images Entertainment, Anna Webber', sourceUrl: 'https://www.gettyimages.com/detail/614200978' },
};
