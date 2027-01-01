// "12 Reasons to Publish your Book with SMP in 2027": KEVIN'S WORDS (decisions/kevin-decisions.md 2026-12-31 ~03:35Z,
// Open Decisions doc). Do not reword, reorder or shorten. ONE copy for every page that shows them.
// Reason 6 ending: Kevin 2026-12-31 ~18:46Z (20).
// The two counts that already have one source on this site are read from it; today they print what he typed (650+, over 220).
import { shipsCountText } from '../lib/shipsCount.ts';
import { LIVE_COUNTRIES } from '../store-engine/lib/shipCountries.ts';
import { TITLES_CLAIM } from './catalog-claims.ts';

export const REASONS_HEADING = '12 Reasons to Publish your Book with SMP in 2027';
export const SHIPS_TO = shipsCountText('en', LIVE_COUNTRIES.length);
/** English editions of the Father's Heart Bible (Kevin 2026-11-06: "we have 25 editions not 22"). */
export const FHB_ENGLISH_EDITIONS = 25;
export const REASONS_2027: string[] = [
	"An unstoppable passion to take our Father's message to the nations",
	`${TITLES_CLAIM} titles in less than 5 years`,
	`Translator and publisher of the Father's Heart Bible™ in Divine Voice™ Color: ${FHB_ENGLISH_EDITIONS} English editions, 80 languages`,
	'Exhaustive SEO and AEO positioning, so readers and search agents can find your book',
	`Print books shipped to over ${SHIPS_TO} countries`,
	"The Believer's Library: your book sold beside free Bibles, with your own store link that earns your highest online retail percentage",
	'Your book in paperback, hardback, eBook and audiobook',
	'Your book translated and published in up to 80 languages',
	'50/50 royalties, and you keep 100% of your own direct sales',
	'Published in about 5 months or less',
	"Help with writing, if the book isn't finished yet",
	'10% discount for incorporating FHB translation and Father’s heart languages',
];

/** schema.org ItemList of the 12 reasons for a page that shows them under id="12-reasons". */
export const reasonsList = (page: string) => ({
	'@context': 'https://schema.org',
	'@type': 'ItemList',
	'@id': `${page}#12-reasons`,
	name: REASONS_HEADING,
	numberOfItems: REASONS_2027.length,
	itemListElement: REASONS_2027.map((name, i) => ({ '@type': 'ListItem', position: i + 1, name })),
});
