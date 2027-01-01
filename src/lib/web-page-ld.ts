// The WebPage node with the publisher (Organization), for pages that carried only breadcrumbs (audit item 19, 2027-01-01).
// Same Organization @id and fields as the other pages.
export const PUBLISHER = {
	'@type': 'Organization',
	'@id': 'https://spiritmediapublishing.com/#organization',
	name: 'Spirit Media Publishing',
	url: 'https://spiritmediapublishing.com',
};

export const webPageLd = (name: string, path: string, description: string) => ({
	'@context': 'https://schema.org',
	'@type': 'WebPage',
	name,
	url: `https://spiritmediapublishing.com${path}`,
	description,
	isPartOf: { '@type': 'WebSite', '@id': 'https://spiritmediapublishing.com/#website' },
	publisher: PUBLISHER,
});
