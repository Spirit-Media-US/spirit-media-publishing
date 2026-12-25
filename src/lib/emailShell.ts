// THE email design standard (Kevin L5674 2026-12-24: "We need 1 standard NOT various standards for our emails."): the
// e-sign email exactly as live. Full logo centred, hairline under it, Arial 15px text column, the corporate signature
// under a second hairline. Used by functions/store-webhook.ts for every Spirit Media Publishing order email.
// NOT a second design: emailHeaderRow = community src/lib/email-header.ts, storeMailHtml = community
// src/lib/esign/publisher-first.ts mailHtml (draft mode: no button is ever added), signature block = community
// src/lib/mailgun-client.ts withSmpSignature. A Pages project cannot import another's files, so the code is copied;
// scripts/email-shell.test.mjs compares it with output recorded from the live e-sign code. Python copy: bin/
// fhb-order-reconcile.py mail_html (same record). Never edit one without the others.
// The words are never touched: the HTML carries exactly the words of the plain-text part.

// 2026-12-25 (Kevin L5677: one shell for every brand, only the logo changes): the markup and the brands now come from
// ./email-shell.json, a copy of the MASTER /home/deploy/claude-config/templates/email-shell/email-shell.json (copied by
// scripts/sync-email-shell.mjs; scripts/email-shell.test.mjs refuses a copy that differs). Python renders the same master.
import SHELL from './email-shell.json' with { type: 'json' };

export type EmailBrand = keyof typeof SHELL.brands;
export const EMAIL_LOGO_URL = SHELL.brands.smp.logo_url;
export const EMAIL_LOGO_ALT = SHELL.brands.smp.logo_alt;
export const EMAIL_LOGO_WIDTH = SHELL.brands.smp.logo_width;
export const EMAIL_HAIRLINE = SHELL.hairline;
export const EMAIL_ACCENT = SHELL.accent;

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The shell's top: the brand's logo centred, hairline under it. An unknown brand throws (never another brand's logo). */
export function emailHead(brand: EmailBrand = 'smp'): string {
	const b = SHELL.brands[brand];
	if (!b) throw new Error(`email shell: unknown brand ${String(brand)}`);
	const row = SHELL.header_row
		.replaceAll('{hairline}', SHELL.hairline)
		.replaceAll('{logo_url}', b.logo_url)
		.replaceAll('{logo_alt}', esc(b.logo_alt))
		.replaceAll('{logo_width}', String(b.logo_width))
		// a brand's name as real text under its logo (fhb, deploy OPS 2026-12-25 01:35Z); other brands: empty slot
		.replaceAll(
			'{logo_text_block}',
			'logo_text' in b && b.logo_text
				? SHELL.logo_text_block.replaceAll('{logo_text}', esc(b.logo_text))
				: '',
		);
	return SHELL.head + row + SHELL.head_end;
}

/** The plain-text part breaks long sentences by hand at ~75 characters. In HTML those breaks would leave ragged half
 *  lines on a phone, so a long line that runs on into the next one is joined. Lists, addresses and links keep theirs. */
const unwrap = (p: string) =>
	p.replace(/^([^\n]{55,}[^\n.!?:])\n(?=[a-z])|^([^\n]{55,},)\n(?=[A-Za-z])/gm, '$1$2 ');

/** The approved plain text as the standard email. `signature` (when the text ends with it) goes under its own hairline. */
export function storeMailHtml(text: string, signature: string, brand: EmailBrand = 'smp'): string {
	const all = text.replace(/\r\n/g, '\n').trimEnd();
	const sig = signature.trimEnd();
	const signed = sig !== '' && all.endsWith(sig);
	const paras = (signed ? all.slice(0, -sig.length) : all)
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => {
			const body = esc(unwrap(p)).replace(/https:\/\/\S+/g, (u) =>
				SHELL.link.replaceAll('{accent}', SHELL.accent).replaceAll('{url}', u),
			);
			return SHELL.paragraph.replace('{body}', () => body.replace(/\n/g, '<br>'));
		})
		.join('');
	const block = signed
		? `${SHELL.signature_open}${sig
				.split('\n')
				.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
				.join('<br>')}${SHELL.signature_close}`
		: '';
	return `${emailHead(brand)}${paras}${block}${SHELL.close}`;
}

/** An email whose words are already HTML (a form notice: heading, table, links) inside the shell, brand logo on top
 *  (Kevin L5677). Only the outer look changes; the words, tables and links stay as the caller wrote them. */
export function wrapMailHtml(inner: string, brand: EmailBrand = 'smp'): string {
	return `${emailHead(brand)}${inner}${SHELL.close}`;
}
