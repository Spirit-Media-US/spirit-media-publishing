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
	year: z.number().int().optional(),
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
	/** CHECKED stanzas around the Father line (pm2027, Kevin 2026-12-30 lyrics lead): a SECTION of the song, one string per
	 *  lyric line, shown as poetry under the lead (src/components/yoof/LyricsLead.astro). Absent = the checked `line` alone. */
	lyrics: z
		.array(z.array(z.string().min(1)).min(1))
		.max(4)
		.optional(),
	youtubeId: z
		.string()
		.regex(/^[A-Za-z0-9_-]{11}$/)
		.optional(),
	youtubeTitle: z.string().optional(),
	lyricsUrl: z.string().url().optional(),
	lyricsLabel: z.string().optional(),
	sources: z.array(link).default([]),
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
		role: z.string().default('Worship leader and songwriter'),
		summary: z.string(),
		why: z.string(),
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
		photo: z
			.object({
				src: z.string().startsWith('https://cdn.sanity.io/', 'photos live in Sanity only'),
				alt: z.string(),
				credit: z.string(),
				license: z.string(),
				sourceUrl: z.string().url().optional(),
			})
			.optional(),
	}),
});

export const collections = { honorees };
