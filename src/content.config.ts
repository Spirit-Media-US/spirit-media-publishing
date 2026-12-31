// Content collections (Astro 5 content layer). First collection: 2027 The Year of Our Father honorees
// (pmbuilder 2026-12-23, T-20261223-YOOF-PAGES). One file per honoree in src/content/honorees/<date>-<slug>.md.
// BUILD-CHECK: searched nomination form turnstile / content collection honoree (tool-inventory.py) + src/
// NEAREST: NONE (SMP had no content collection; book data lives in Sanity/src/data JSON)
// NOT-REUSED-BECAUSE: the brief specifies a content collection, one file per honoree, fed by pmseoaeo dossiers
// APPROVED-BY: Kevin L5589-L5593 via pmsmp brief jobs/year-of-our-father/brief-pmbuilder-pages-20261223.md (step 2)
//
// Rules enforced by this schema (plan s2/s3): photos come from Sanity only (cdn.sanity.io) with credit + licence;
// a quoted lyric is at most two lines with a credit; YouTube is an 11-char video id (rendered as an iframe);
// the slug never collides with a reserved path (nominate, receive). Nothing about nominators or addresses lives here.

import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import { RESERVED_SLUGS } from './lib/yoof.mjs';

const link = z.object({ label: z.string(), url: z.string().url() });

const song = z.object({
	title: z.string(),
	/** Release year (shown on the art and timeline). */
	year: z.number().int().optional(),
	/** The © year from the CCLI/publisher record, only when it differs from the release year (pm2027 17:08Z). */
	copyright: z.number().int().optional(),
	/** Empty only when no writer credit is published (the page then shows the song without a Words/Music line). */
	lyricists: z.array(z.string()).default([]),
	composers: z.array(z.string()).default([]),
	publisher: z.string().optional(),
	/** One or two lines at most (plan s2.7). */
	line: z
		.string()
		.max(220)
		.refine((s) => s.split('\n').length <= 2, 'a quoted lyric is at most two lines')
		.optional(),
	lineCredit: z.string().optional(),
	youtubeId: z
		.string()
		.regex(/^[A-Za-z0-9_-]{11}$/)
		.optional(),
	youtubeTitle: z.string().optional(),
	/** The one plain line under the video (default: the video's own title). */
	videoLine: z.string().optional(),
	lyricsUrl: z.string().url().optional(),
	lyricsLabel: z.string().optional(),
	sources: z.array(link).default([]),
});

/** A photo of the real person: Sanity only. Credit + a link to the source page are REQUIRED; the licence is optional
 * (Kevin 2026-12-26 L5714: "use credit links to the source like 'Image from Getty'"). Crop and resize only, faces
 * whole, never displayed above its real size, never a watermark or credit touched. */
const photo = z.object({
	src: z.string().startsWith('https://cdn.sanity.io/', 'photos live in Sanity only'),
	alt: z.string(),
	credit: z.string().min(1),
	license: z.string().optional(),
	sourceUrl: z.string().url(),
	/** CSS object-position that keeps the face in view when a layout crops, e.g. "45% 20%". */
	focus: z.string().optional(),
	/** Hero background that matches the photo's own background, so its edge can fade out. */
	tone: z
		.string()
		.regex(/^#[0-9a-f]{6}$/i)
		.optional(),
	/** Only what the photo record confirms. Give a year only when the record dates the photo. */
	caption: z.string().optional(),
});

/** One dated moment. thread = whose history it belongs to; the art is drawn, and a photo is its own dated entry. */
/** An official embed shown through the owner's own player (YouTube, Getty's free embed, an official social post).
 * Its credit is left as the embed prints it. html = the owner's embed code, verbatim; only these hosts may appear. */
const EMBED_HOSTS =
	/^(?:https?:)?\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com|embed\.gettyimages\.com|embed-cdn\.gettyimages\.com|gettyimages\.com|instagram\.com|platform\.instagram\.com|twitter\.com|x\.com|platform\.twitter\.com|facebook\.com|connect\.facebook\.net)\//i;
const embed = z.union([
	z.object({
		youtubeId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
		title: z.string(),
	}),
	z.object({
		provider: z.enum(['getty', 'instagram', 'x', 'facebook']),
		html: z
			.string()
			.refine(
				(s) =>
					[...s.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].every((m) => EMBED_HOSTS.test(m[1])),
				"embed links only to the owner's own host",
			),
		title: z.string(),
		/** A plain line under the embed (e.g. who is who); the embed's own credit bar stays as printed. */
		caption: z.string().optional(),
	}),
]);
/** Getty-style embed used IN PLACE of a card photo when no file can be used (brief D, Tony Brown). */
const ownerEmbed = z.object({
	provider: z.enum(['getty', 'instagram', 'x', 'facebook']),
	html: z
		.string()
		.refine(
			(s) =>
				[...s.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].every((m) => EMBED_HOSTS.test(m[1])),
			"embed links only to the owner's own host",
		),
	title: z.string(),
	caption: z.string().optional(),
});

const moment = z.object({
	year: z.string(),
	thread: z.enum(['person', 'song']),
	title: z.string(),
	text: z.string(),
	art: z
		.enum(['church', 'school', 'mics', 'laurel', 'medals', 'hymnal', 'stage', 'play'])
		.optional(),
	artAlt: z.string().optional(),
	photo: photo.optional(),
	/** Full-width moment (the year the song was written). */
	feature: z.boolean().default(false),
	source: link.optional(),
});

const honorees = defineCollection({
	loader: glob({ pattern: '*.md', base: './src/content/honorees' }),
	schema: z.object({
		date: z.string().regex(/^2027-\d{2}-\d{2}$/),
		name: z.string(),
		/** Another verified name the person is credited under (e.g. "Anthony Brown"). */
		alternateName: z.string().optional(),
		slug: z
			.string()
			.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
			.refine((s) => !RESERVED_SLUGS.includes(s), 'reserved slug'),
		/** true = placeholder content: page is noindex and carries a SAMPLE banner. */
		sample: z.boolean().default(false),
		/** Drawn song art chosen by hand (songart.mjs PALETTES key), when the song/role rule picks the wrong one. */
		art: z.string().optional(),
		role: z.string().default('Worship leader and songwriter'),
		summary: z.string(),
		/** One line under the name at the top: why this person is honored (default: the role). */
		heroLine: z.string().optional(),
		/** Blank lines split it into short paragraphs, the first one large. */
		why: z.string(),
		/** Heading of the honor section (default: "Why we honor <name>"). */
		whyHeading: z.string().optional(),
		/** Kevin's own lyric lines, set as poetry after the second paragraph of `why`. */
		whyLyric: z.array(z.string()).optional(),
		/** Leave out Life and Work when the story already tells them; awards stay. */
		hideLifeWork: z.boolean().default(false),
		life: z.string(),
		work: z
			.array(
				z.object({
					title: z.string(),
					year: z.number().int().optional(),
					note: z.string().optional(),
				}),
			)
			.default([]),
		songs: z.array(song).min(1),
		awards: z
			.array(
				z.object({
					name: z.string(),
					year: z.number().int().optional(),
					url: z.string().url().optional(),
				}),
			)
			.default([]),
		sameAs: z.array(z.string().url()).default([]),
		officialLinks: z.array(link).default([]),
		sources: z.array(link).default([]),
		/**
		 * "On Behalf of Spirit Media Publishing" (Kevin L5597): Kevin's personal comment for this honoree,
		 * APPROVED text only, verbatim. Omitted = the section is not rendered (never invent text).
		 */
		onBehalf: z
			.object({
				paragraphs: z.array(z.string().min(1)).min(1),
				signature: z.string(),
			})
			.optional(),
		/** "More songs of the Father by <name>" (Kevin L5714-L5718): first song may carry a two-line lyric; the rest are
		 * titles with credits only. Every credit links to its source. */
		moreSongs: z
			.object({
				heading: z.string(),
				songs: z
					.array(
						z.object({
							title: z.string(),
							line: z
								.string()
								.refine((s) => s.split('\n').length <= 2, 'a quoted lyric is at most two lines')
								.optional(),
							credit: z.string(),
							sourceUrl: z.string().url().optional(),
						}),
					)
					.min(1)
					.refine((a) => a.slice(1).every((s) => !s.line), 'only the first song may quote words'),
			})
			.optional(),
		photo: photo.optional(),
		/** Optional, for the illustrated page: a second photo, the dated history, and a photo gallery. */
		whyPhoto: photo.optional(),
		timelineHeading: z.string().optional(),
		timeline: z.array(moment).default([]),
		galleryHeading: z.string().optional(),
		/** 3 to 6 photos of the person, each with its own visible credit linked to its source (Kevin L5714). */
		gallery: z.array(photo).max(6).default([]),
		/** true = the Q&A shows no photo (every photo left is too small for its 520px frame); the photo stays in the gallery. */
		faqNoPhoto: z.boolean().optional(),
		/** Official embeds of the person (credit as the embed prints it). Not counted as photos by the checker. */
		embeds: z.array(embed).max(6).default([]),
		/** No usable photo file: the owner's embed shown whole as the card picture (hub card + page top). */
		cardEmbed: ownerEmbed.optional(),
	}),
});

export const collections = { honorees };
