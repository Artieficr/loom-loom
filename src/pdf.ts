import {
	FountainElement,
	ParsedScript,
	TitlePage,
	elementText,
	escapeHtml,
	hasTitlePage,
	stripAnnotationMarkers,
	stripEntityLinksForDisplay,
	withEscapes,
} from './fountain';

/**
 * A minimal PDF writer, just wide enough for a screenplay.
 *
 * Hand-rolled rather than pulling in a PDF library, and that's affordable here
 * for one specific reason: a screenplay is set entirely in Courier, which is one
 * of PDF's 14 standard fonts. No font has to be embedded, no glyph metrics have
 * to be measured (Courier is monospaced at 0.6 em), and every element is plain
 * left-aligned text at a fixed indent. That turns "generate a PDF" into "emit
 * text at computed coordinates", which is a few hundred lines instead of a
 * megabyte of dependency.
 *
 * That Courier only has Western European letters. A script with any other goes
 * through Obsidian's own browser engine instead (`printHtml`): the same laid-out
 * lines, printed with whatever fonts the computer has for each language.
 *
 * Everything here works from the PARSE, so no `[[loom:…]]` marker can reach the
 * output — scene-heading elements already carry id-stripped display text.
 */

// US Letter at 72 units per inch — the PDF default user space.
const PAGE_W = 612;
const PAGE_H = 792;
const FONT_SIZE = 12;
/** Courier advance width: 0.6 em, so 12pt Courier is exactly 7.2pt per glyph. */
const CHAR_W = FONT_SIZE * 0.6;
const LINE_H = 12;
/** From a line's baseline up to the top of its 12pt line box. */
const ASCENT = 9.2;

const MARGIN_LEFT = 1.5 * 72;
const MARGIN_RIGHT = 1 * 72;
const MARGIN_TOP = 1 * 72;
const MARGIN_BOTTOM = 1 * 72;

const TEXT_W = PAGE_W - MARGIN_LEFT - MARGIN_RIGHT;

/** Indent from the left margin, and text width, per element — in points. */
const LAYOUT: Record<string, { indent: number; width: number; align?: 'right' | 'center' }> = {
	'scene-heading': { indent: 0, width: TEXT_W },
	action: { indent: 0, width: TEXT_W },
	character: { indent: 2.2 * 72, width: TEXT_W - 2.2 * 72 },
	parenthetical: { indent: 1.6 * 72, width: 2 * 72 },
	dialogue: { indent: 1 * 72, width: 3.5 * 72 },
	transition: { indent: 0, width: TEXT_W, align: 'right' },
	centered: { indent: 0, width: TEXT_W, align: 'center' },
	lyrics: { indent: 1 * 72, width: 3.5 * 72 },
	'page-break': { indent: 0, width: TEXT_W },
	section: { indent: 0, width: TEXT_W },
	synopsis: { indent: 0, width: TEXT_W },
};

/** Style bits per character: bold, italic (Courier-Bold/-Oblique/-BoldOblique,
 *  same 0.6 em advance, so wrapping and pagination don't change) and underline
 *  (a drawn line). */
const BOLD = 1;
const ITALIC = 2;
const UNDERLINE = 4;

/** Fountain's emphasis pairs, outermost first, with the style each applies
 *  and its marker length. */
const EMPHASIS: [RegExp, number, number][] = [
	[/\*\*\*(.+?)\*\*\*/g, BOLD | ITALIC, 3],
	[/\*\*(.+?)\*\*/g, BOLD, 2],
	[/\*(.+?)\*/g, ITALIC, 1],
	[/_(.+?)_/g, UNDERLINE, 1],
];

/** A line's printable text with one style value per character. */
interface Styled {
	text: string;
	style: number[];
}

/**
 * The printable text of a source string: comment/alt-text markers and entity
 * links reduced to what they display, emphasis marks turned into per-character
 * styles. A backslash-escaped `\*`, `\_` or `\\` prints as that character
 * (`withEscapes`, shared with `renderInline` in fountain.ts).
 */
function styledText(rawText: string): Styled {
	// Only whichever text currently sits between an alt-text pair's markers
	// exports (that IS the active option); a comment's markers print nothing.
	const src = stripAnnotationMarkers(stripEntityLinksForDisplay(rawText));
	let parsed: Styled = { text: '', style: [] };
	const text = withEscapes(src, (t) => {
		let chars = t.split('');
		let style = chars.map(() => 0);
		for (const [re, bits, mark] of EMPHASIS) {
			const keep = chars.map(() => true);
			for (const m of chars.join('').matchAll(re)) {
				const end = m.index + m[0].length;
				for (let k = 0; k < mark; k++) keep[m.index + k] = keep[end - 1 - k] = false;
				for (let k = m.index + mark; k < end - mark; k++) style[k] |= bits;
			}
			style = style.filter((_, k) => keep[k]);
			chars = chars.filter((_, k) => keep[k]);
		}
		parsed = { text: chars.join(''), style };
		return parsed.text;
	});
	// Each escape placeholder became one character again.
	const style = [...parsed.text.matchAll(/\uE000\d+\uE000|[\s\S]/g)].map((m) => parsed.style[m.index]);
	return { text, style };
}

/** Upper-cases styled text, keeping the styles when the length allows. */
function upperStyled(s: Styled): Styled {
	const text = s.text.toUpperCase();
	return { text, style: text.length === s.text.length ? s.style : text.split('').map(() => 0) };
}

/** The characters WinAnsiEncoding places at 0x80–0x9F (dashes, curly quotes,
 *  ellipsis, …), where Latin-1 has only control codes. */
const WIN_ANSI: Record<string, number> = {
	'€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
	'‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93,
	'”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b,
	'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

/** Any character the standard Courier has no glyph for. */
const NOT_COURIER = new RegExp(`[^\\x00-\\x7f\\xa0-\\xff${Object.keys(WIN_ANSI).join('')}]`);

/** Escapes a string for a PDF literal in WinAnsiEncoding; a character the
 *  standard Courier has no glyph for prints as `?`. */
function pdfString(text: string): string {
	let out = '';
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 32;
		if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
		else if (code < 32) out += ' ';
		else if (code < 0x80 || (code >= 0xa0 && code < 0x100)) out += ch;
		else if (WIN_ANSI[ch] !== undefined) out += String.fromCharCode(WIN_ANSI[ch]);
		else out += '?';
	}
	return out;
}

const MARK = /\p{M}/u;
const WIDE_LETTERS =
	'\\p{Script=Han}\\p{Script=Hangul}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff01-\\uff60';
const WIDE = new RegExp(`[${WIDE_LETTERS}]`, 'u');

/** How many Courier columns text takes up: a combining mark adds none, and an
 *  East Asian character is a full em wide.
 *  ponytail: letters from other proportional fonts (Arabic, Hindi, Thai) count
 *  as one column each; measure them if their lines come out ragged. */
function columns(text: string): number {
	if (!MARK.test(text) && !WIDE.test(text)) return text.length;
	let n = 0;
	for (const ch of text) n += MARK.test(ch) ? 0 : WIDE.test(ch) ? FONT_SIZE / CHAR_W : 1;
	return n;
}

/** How much of a word fits in `cols` columns, in code units (at least one
 *  whole character). */
function fitting(word: string, cols: number): number {
	let end = 0;
	let used = 0;
	for (const ch of word) {
		used += columns(ch);
		if (end > 0 && used > cols) break;
		end += ch.length;
	}
	return end;
}

/** Wraps to a column count, breaking on words and never mid-word unless the
 *  word alone is longer than the line. A joining space takes the style of the
 *  whitespace it replaces, so an underline runs across it. */
function wrap(s: Styled, widthPt: number): Styled[] {
	const cols = Math.max(1, Math.floor(widthPt / CHAR_W));
	const out: Styled[] = [];
	let offset = 0;
	for (const paragraph of s.text.split('\n')) {
		const base = offset;
		offset += paragraph.length + 1;
		let line: Styled = { text: '', style: [] };
		let gap = 0;
		let any = false;
		for (const m of paragraph.matchAll(/\S+/g)) {
			any = true;
			const at = base + m.index;
			let word: Styled = { text: m[0], style: s.style.slice(at, at + m[0].length) };
			if (line.text !== '' && columns(line.text) + 1 + columns(word.text) <= cols) {
				line = { text: `${line.text} ${word.text}`, style: [...line.style, gap, ...word.style] };
			} else {
				if (line.text !== '') out.push(line);
				// A single word longer than the column: hard-split it.
				while (columns(word.text) > cols) {
					const cut = fitting(word.text, cols);
					out.push({ text: word.text.slice(0, cut), style: word.style.slice(0, cut) });
					word = { text: word.text.slice(cut), style: word.style.slice(cut) };
				}
				line = word;
			}
			gap = s.style[at + m[0].length] ?? 0;
		}
		out.push(any ? line : { text: '', style: [] });
	}
	return out;
}

/** One positioned line of text on a page. */
interface PdfLine {
	x: number;
	y: number;
	text: string;
	style?: number[];
}

/** A laid-out page: the positioned text, plus which elements landed on it. */
interface PdfPage {
	lines: PdfLine[];
	elements: FountainElement[];
}

/** An element's lines, counted down from the element's own top. */
interface Laid {
	element: FountainElement;
	lines: PdfLine[];
	height: number;
}

function layoutElement(element: FountainElement): Laid {
	const spec = LAYOUT[element.type] ?? LAYOUT.action;
	const text = styledText(elementText(element));
	const upper = element.type === 'scene-heading' || element.type === 'character' || element.type === 'transition';
	const wrapped = wrap(upper ? upperStyled(text) : text, spec.width);
	const lines: PdfLine[] = [];
	wrapped.forEach((line, i) => {
		let x = MARGIN_LEFT + spec.indent;
		if (spec.align === 'right') x = MARGIN_LEFT + TEXT_W - columns(line.text) * CHAR_W;
		else if (spec.align === 'center') x = MARGIN_LEFT + (TEXT_W - columns(line.text) * CHAR_W) / 2;
		lines.push({ x, y: -i * LINE_H, ...line });
	});
	// Production scene number: right margin, same row as the heading — never
	// part of the wrapped heading text itself. Shown as a plain number (the
	// `#…#` in the source is Fountain markup, not print convention).
	if (element.type === 'scene-heading' && element.sceneNumber) {
		const label = element.sceneNumber;
		lines.push({ x: MARGIN_LEFT + TEXT_W - label.length * CHAR_W, y: 0, text: label });
	}
	return { element, lines, height: wrapped.length * LINE_H };
}

/** Elements that hug the one below them (a cue must not be orphaned from its dialogue). */
function isTight(type: string): boolean {
	return type === 'character' || type === 'parenthetical';
}

/** A mention counts as one word; writing without spaces is cut between letters. */
const WORD = new RegExp(`(?:@\\[[^\\]]*\\]|[^\\s${WIDE_LETTERS}])+|[${WIDE_LETTERS}]`, 'gu');

/** Cuts a passage after the last word that still fits into `height`.
 *  ponytail: bold or italics running over the cut print their marks. */
function cutElement(element: FountainElement, height: number): [FountainElement, FountainElement] | null {
	const { text } = element;
	const words = [...text.matchAll(WORD)].map((m) => m.index);
	if (words.length < 2) return null;
	const upTo = (word: number) => ({ ...element, text: text.slice(0, words[word]).trimEnd() });
	let fits = 1;
	let over = words.length;
	while (over - fits > 1) {
		const middle = (fits + over) >> 1;
		if (layoutElement(upTo(middle)).height <= height) fits = middle;
		else over = middle;
	}
	const line = element.line + text.slice(0, words[fits]).split('\n').length - 1;
	return [upTo(fits), { ...element, text: text.slice(words[fits]), line }];
}

/**
 * Lays the script out into pages of positioned lines.
 *
 * Re-flowed here rather than reusing the parser's page numbers: those are an
 * estimate from a line budget, while this is the real typeset geometry, and the
 * two must not disagree inside the file the user actually sends out.
 *
 * A `===` line forces a real page break here (the parser's estimate skips it).
 */
function layoutPages(parsed: ParsedScript): PdfPage[] {
	const pages: PdfPage[] = [];
	let current: PdfPage = { lines: [], elements: [] };
	let y = PAGE_H - MARGIN_TOP;
	const newPage = () => {
		pages.push(current);
		current = { lines: [], elements: [] };
		y = PAGE_H - MARGIN_TOP;
	};
	const room = () => y - MARGIN_BOTTOM;
	const place = ({ element, lines, height }: Laid): void => {
		const cut = height > room() ? cutElement(element, room()) : null;
		if (cut) {
			place(layoutElement(cut[0]));
			newPage();
			place(layoutElement(cut[1]));
			return;
		}
		for (const line of lines) current.lines.push({ ...line, y: y + line.y });
		current.elements.push(element);
		y -= height + (isTight(element.type) ? 0 : LINE_H);
	};

	const flat = parsed.elements.filter((e) => e.type !== 'section' && e.type !== 'synopsis');
	for (let i = 0; i < flat.length; i++) {
		if (flat[i].type === 'page-break') {
			// Forces a break even mid-page; an empty resulting page is dropped
			// by the filter below, same as a page with no content ever gets one.
			if (current.lines.length > 0) newPage();
			continue;
		}
		// A heading stays with what follows it, a cue and its aside with the speech.
		const block = [layoutElement(flat[i])];
		let last = block[0].height;
		let need = last;
		for (let next = flat[i + 1]; next && next.type !== 'page-break'; next = flat[i + block.length]) {
			const before = block[block.length - 1].element.type;
			if (before !== 'scene-heading' && !isTight(before)) break;
			block.push(layoutElement(next));
			last = block[block.length - 1].height;
			need += last + (isTight(before) ? 0 : LINE_H);
		}
		// What no page can hold starts right here, given room for its first lines.
		if (need > PAGE_H - MARGIN_TOP - MARGIN_BOTTOM) need += Math.min(last, 3 * LINE_H) - last;
		if (need > room() && current.lines.length > 0) newPage();
		block.forEach(place);
		i += block.length - 1;
	}
	pages.push(current);
	return pages.filter((p, i) => p.lines.length > 0 || i === 0);
}

/** The title page: title centred a third of the way down, credits below it,
 *  contact and draft date in the lower left, exactly as a script is submitted. */
function titlePageLines(title: TitlePage): PdfLine[] {
	const lines: PdfLine[] = [];
	let y = PAGE_H - 3.5 * 72;
	const centre = (s: Styled) => {
		for (const line of wrap(s, TEXT_W)) {
			lines.push({ x: (PAGE_W - columns(line.text) * CHAR_W) / 2, y, ...line });
			y -= LINE_H;
		}
	};
	centre(upperStyled(styledText(title.title)));
	y -= LINE_H * 2;
	for (const field of [title.credit, title.author, title.source]) {
		if (field.trim() === '') continue;
		centre(styledText(field));
		y -= LINE_H;
	}
	// Written from the bottom up.
	let low = MARGIN_BOTTOM + LINE_H * 3;
	for (const field of [title.copyright, title.contact, title.draftDate]) {
		if (field.trim() === '') continue;
		for (const line of wrap(styledText(field), TEXT_W).reverse()) {
			lines.push({ x: MARGIN_LEFT, y: low, ...line });
			low += LINE_H;
		}
		low += LINE_H;
	}
	return lines;
}

/** Everything the file prints, page by page: the title page, then the body with
 *  its page numbers — the first body page goes unnumbered, as screenplays do. */
function printedPages(parsed: ParsedScript): PdfLine[][] {
	const pages = layoutPages(parsed).map(({ lines }, i) => {
		if (i === 0) return lines;
		const text = `${i + 1}.`;
		return [{ x: PAGE_W - MARGIN_RIGHT - text.length * CHAR_W, y: PAGE_H - MARGIN_TOP + 24, text }, ...lines];
	});
	return hasTitlePage(parsed.titlePage) ? [titlePageLines(parsed.titlePage), ...pages] : pages;
}

/** Serializes positioned lines into a page content stream. */
function contentStream(lines: PdfLine[]): string {
	const parts = ['BT', `/F1 ${FONT_SIZE} Tf`];
	let font = 0;
	const underlines: string[] = [];
	for (const line of lines) {
		const at = (k: number) => line.style?.[k] ?? 0;
		// One Tj per run of the same font: F1 regular, F2 bold, F3 italic, F4 both.
		for (let i = 0, j = 0; i < line.text.length; i = j) {
			const f = at(i) & (BOLD | ITALIC);
			for (j = i + 1; j < line.text.length && (at(j) & (BOLD | ITALIC)) === f; j++);
			if (f !== font) parts.push(`/F${f + 1} ${FONT_SIZE} Tf`);
			font = f;
			const x = line.x + i * CHAR_W;
			parts.push(`1 0 0 1 ${x.toFixed(2)} ${line.y.toFixed(2)} Tm`, `(${pdfString(line.text.slice(i, j))}) Tj`);
		}
		for (let i = 0, j = 0; i < line.text.length; i = j + 1) {
			for (j = i; j < line.text.length && at(j) & UNDERLINE; j++);
			if (j === i) continue;
			const [x0, x1, y] = [line.x + i * CHAR_W, line.x + j * CHAR_W, line.y - 2];
			underlines.push(`${x0.toFixed(2)} ${y.toFixed(2)} m ${x1.toFixed(2)} ${y.toFixed(2)} l`);
		}
	}
	parts.push('ET');
	if (underlines.length > 0) parts.push('0.6 w', ...underlines, 'S');
	return parts.join('\n');
}

/**
 * Renders the script as a PDF file. `complete` is false when it has letters the
 * standard Courier lacks and there's no browser engine to print them (mobile):
 * those come out as `?`.
 */
export async function renderScreenplayPdf(parsed: ParsedScript): Promise<{ bytes: Uint8Array; complete: boolean }> {
	const pages = printedPages(parsed);
	if (!pages.some((lines) => lines.some((l) => NOT_COURIER.test(l.text)))) {
		return { bytes: courierPdf(pages), complete: true };
	}
	try {
		return { bytes: await printHtml(pagesHtml(pages)), complete: true };
	} catch (err) {
		console.error('Loom Loom: printing the script failed, writing it in plain Courier', err);
		return { bytes: courierPdf(pages), complete: false };
	}
}

/** The parts of Electron's `<webview>` element used here. */
interface PrintFrame extends HTMLElement {
	executeJavaScript: (code: string) => Promise<unknown>;
	printToPDF?: (options: { preferCSSPageSize: boolean }) => Promise<Uint8Array>;
}

/** Prints a page of HTML through the desktop app's browser engine; there is none
 *  on a phone. */
export async function printHtml(html: string): Promise<Uint8Array> {
	const frame = activeDocument.body.createEl('webview' as 'div', {
		cls: 'loom-print-frame',
		attr: { src: 'about:blank' },
	}) as unknown as PrintFrame;
	try {
		if (!frame.printToPDF) throw new Error('No browser engine to print with');
		await new Promise((resolve, reject) => {
			frame.addEventListener('dom-ready', resolve, { once: true });
			window.setTimeout(() => reject(new Error('The print frame did not load')), 10_000);
		});
		await frame.executeJavaScript(`document.documentElement.innerHTML = ${JSON.stringify(html)}; 0`);
		return await frame.printToPDF({ preferCSSPageSize: true });
	} finally {
		frame.remove();
	}
}

/** The laid-out pages as HTML: every line at the spot the Courier file has it.
 *  Nimbus Mono is the Courier most Linux systems have; Windows and macOS have
 *  Courier New. A letter neither holds takes whichever installed font does. */
function pagesHtml(pages: PdfLine[][]): string {
	const lineHtml = (line: PdfLine) => {
		let html = '';
		for (let i = 0, j = 0; i < line.text.length; i = j) {
			const style = line.style?.[i] ?? 0;
			for (j = i + 1; j < line.text.length && (line.style?.[j] ?? 0) === style; j++);
			let run = escapeHtml(line.text.slice(i, j));
			if (style & BOLD) run = `<b>${run}</b>`;
			if (style & ITALIC) run = `<i>${run}</i>`;
			if (style & UNDERLINE) run = `<u>${run}</u>`;
			html += run;
		}
		return `<p dir="auto" style="left:${line.x}pt;top:${PAGE_H - line.y - ASCENT}pt">${html}</p>`;
	};
	return `<head><style>
@page { size: ${PAGE_W}pt ${PAGE_H}pt; margin: 0 }
body { margin: 0; font: ${FONT_SIZE}pt/${LINE_H}pt "Nimbus Mono PS", "Courier New", Courier, monospace }
section { position: relative; height: ${PAGE_H}pt; overflow: hidden }
section + section { break-before: page }
p { position: absolute; margin: 0; white-space: pre }
</style></head><body>${pages.map((lines) => `<section>${lines.map(lineHtml).join('')}</section>`).join('')}</body>`;
}

/**
 * Writes laid-out pages as a PDF set in the standard Courier.
 *
 * Returns raw bytes: the xref table records byte offsets, so the document is
 * assembled as Latin-1 text and converted once at the end — building it as a
 * JS string and then UTF-8 encoding would shift every offset and produce a file
 * viewers reject.
 */
function courierPdf(pages: PdfLine[][]): Uint8Array {
	// Object 1 = catalog, 2 = pages tree, 3–6 = fonts, then page/content pairs.
	const objects: string[] = [];
	const pageObjIds: number[] = [];
	const firstPageObj = 7;
	pages.forEach((_, i) => pageObjIds.push(firstPageObj + i * 2));

	objects.push('<< /Type /Catalog /Pages 2 0 R >>');
	objects.push(
		`<< /Type /Pages /Count ${pages.length} /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] >>`
	);
	for (const name of ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique']) {
		objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
	}

	pages.forEach((lines, i) => {
		const contentId = pageObjIds[i] + 1;
		objects.push(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
				`/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentId} 0 R >>`
		);
		const stream = contentStream(lines);
		objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	});

	let pdf = '%PDF-1.4\n';
	const offsets: number[] = [];
	objects.forEach((body, i) => {
		offsets.push(pdf.length);
		pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xrefStart = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) {
		pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

	// Latin-1: one byte per code unit, so the recorded offsets stay correct.
	const bytes = new Uint8Array(pdf.length);
	for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
	return bytes;
}

/**
 * The script's elements grouped into REAL typeset pages.
 *
 * The preview renders from this rather than the parser's line-budget estimate,
 * so what's on screen and what's in the exported PDF are the same pagination —
 * two page numbers for the same scene would make the feature worthless.
 */
export function pdfPages(parsed: ParsedScript): FountainElement[][] {
	return layoutPages(parsed).map((p) => p.elements);
}

/** How many source lines a laid-out element covers — only `dialogue` merges
 *  consecutive lines into one element. */
export function elementSpan(el: FountainElement): number {
	return el.type === 'dialogue' ? el.text.split('\n').length : 1;
}

/** `"3"` / `"3–5"`: the pages holding any element whose line falls in
 *  `[from, to)`, numbered from 1 + `shift`; `—` when none does. */
export function pageRange(pages: FountainElement[][], from: number, to: number, shift = 0): string {
	const hits: number[] = [];
	pages.forEach((els, i) => {
		if (els.some((el) => el.line >= from && el.line < to)) hits.push(i + 1 + shift);
	});
	if (hits.length === 0) return '—';
	const first = hits[0];
	const last = hits[hits.length - 1];
	return first === last ? String(first) : `${first}–${last}`;
}

/** The page (numbered from 1 + `shift`) a source line renders on, matching an
 *  element's whole span. A line nothing renders on (a section heading) lands
 *  on the page holding whatever comes after it. */
export function pageOfLine(pages: FountainElement[][], line: number, shift = 0): number {
	const first = 1 + shift;
	for (let i = 0; i < pages.length; i++) {
		if (pages[i].some((el) => line >= el.line && line < el.line + elementSpan(el))) return i + first;
	}
	for (let i = 0; i < pages.length; i++) {
		if (pages[i].some((el) => el.line > line)) return i + first;
	}
	return Math.max(first, pages.length - 1 + first);
}

