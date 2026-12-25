// THE email design standard (Kevin L5674 2026-12-24: "We need 1 standard NOT various standards for our emails."): the
// e-sign email exactly as live. Full logo centred, hairline under it, Arial 15px text column, the corporate signature
// under a second hairline. Used by functions/store-webhook.ts for every Spirit Media Publishing order email.
// NOT a second design: emailHeaderRow = community src/lib/email-header.ts, storeMailHtml = community
// src/lib/esign/publisher-first.ts mailHtml (draft mode: no button is ever added), signature block = community
// src/lib/mailgun-client.ts withSmpSignature. A Pages project cannot import another's files, so the code is copied;
// scripts/email-shell.test.mjs compares it with output recorded from the live e-sign code. Python copy: bin/
// fhb-order-reconcile.py mail_html (same record). Never edit one without the others.
// The words are never touched: the HTML carries exactly the words of the plain-text part.

export const EMAIL_LOGO_URL =
	'https://assets.spiritmediapublishing.com/spirit-media-publishing/smp-logo.png';
export const EMAIL_LOGO_ALT = 'Spirit Media Publishing';
export const EMAIL_LOGO_WIDTH = 330;
export const EMAIL_HAIRLINE = '#e7e2dd';
export const EMAIL_ACCENT = '#c0392b';

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One table row: centred logo, hairline under it. `alt` is what a reader sees when images are off. */
function emailHeaderRow(): string {
	return `<tr><td align="center" style="padding:28px 16px 18px;background:#ffffff;border-radius:11px 11px 0 0;border-bottom:1px solid ${EMAIL_HAIRLINE};text-align:center;"><img src="${EMAIL_LOGO_URL}" alt="${EMAIL_LOGO_ALT}" width="${EMAIL_LOGO_WIDTH}" style="display:block;margin:0 auto;width:${EMAIL_LOGO_WIDTH}px;max-width:100%;height:auto;border:0;"></td></tr>`;
}

/** The plain-text part breaks long sentences by hand at ~75 characters. In HTML those breaks would leave ragged half
 *  lines on a phone, so a long line that runs on into the next one is joined. Lists, addresses and links keep theirs. */
const unwrap = (p: string) =>
	p.replace(/^([^\n]{55,}[^\n.!?:])\n(?=[a-z])|^([^\n]{55,},)\n(?=[A-Za-z])/gm, '$1$2 ');

/** The approved plain text as the standard email. `signature` (when the text ends with it) goes under its own hairline. */
export function storeMailHtml(text: string, signature: string): string {
	const all = text.replace(/\r\n/g, '\n').trimEnd();
	const sig = signature.trimEnd();
	const signed = sig !== '' && all.endsWith(sig);
	const paras = (signed ? all.slice(0, -sig.length) : all)
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => {
			const body = esc(unwrap(p)).replace(
				/https:\/\/\S+/g,
				(u) => `<a href="${u}" style="color:${EMAIL_ACCENT};word-break:break-all">${u}</a>`,
			);
			return `<p style="margin:0 0 14px;line-height:1.55">${body.replace(/\n/g, '<br>')}</p>`;
		})
		.join('');
	const block = signed
		? `<div style="margin:24px 0 0;padding:16px 0 0;border-top:1px solid #e4e4e4;font:12px/1.5 Arial,Helvetica,sans-serif;color:#6b6b6b;">${sig
				.split('\n')
				.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
				.join('<br>')}</div>`
		: '';
	return `<div style="font-family:Arial,Helvetica,sans-serif;color:#1a1714;font-size:15px;max-width:600px;margin:0 auto;padding:0 24px 24px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 22px">${emailHeaderRow()}</table>${paras}${block}</div>`;
}
