/**
 * Search on the writing pages: the box, what counts as a hit, and going to one.
 * The focus always stays in the box, so Enter never types over the text.
 */
import { ReactElement, useEffect, useRef, useState } from 'react';
import { AnnotationSpan, escapeHtml, findAnnotationSpans } from '../fountain';
import { chapterBookText } from '../prose';
import { t } from '../i18n';
import { scrollIntoContainer } from './common';
import { MarkdownFieldHandle } from './markdown-field';
import { NO_SCRIPT_NOTES, ScriptNotesFile } from './script-notes';
import { IconButton, SearchField } from './ui';

/** The words asked for, in any case and with any spaces between them. What a reader
 *  doesn't see (`hidden`: what `textHits` blanks out) may stand anywhere among the letters. */
function needle(
	query: string,
	flags: string,
	encode: (text: string) => string = (text) => text,
	hidden = '\\0'
): RegExp | null {
	const words = query.trim().split(/\s+/).filter((word) => word !== '');
	if (words.length === 0) return null;
	const letters = (word: string) =>
		Array.from(encode(word), (letter) => letter.replace(/[.*+?^${}()|[\]\\]/, '\\$&')).join(`(?:${hidden})*`);
	return new RegExp(words.map(letters).join(`(?:\\s|${hidden})+`), flags);
}

/** Whether a comment, or a wording that isn't in the text now, has the words. */
function noteHas(notes: ScriptNotesFile, id: string, words: RegExp): boolean {
	const alt = notes.altText[id];
	return (
		(notes.comments[id] ?? []).some((entry) => words.test(entry.text)) ||
		(alt?.options.some((option, i) => i !== alt.activeIndex && words.test(option)) ?? false)
	);
}

/** Wraps the hits of a search in `<mark>` inside ready HTML, leaving tags and
 *  entities whole. One that runs across a tag is marked on each side of it: the
 *  first piece stands for the hit, the others have `data-more`. */
export function highlight(html: string, query: string): string {
	const words = needle(query, '', escapeHtml, '<[^>]*>');
	if (!words) return html;
	return html.replace(new RegExp(`(${words.source})|<[^>]*>|&#?\\w+;`, 'giu'), (all: string, hit?: string) => {
		if (hit === undefined) return all;
		let more = '';
		return hit.replace(/<[^>]*>|[^<]+/g, (piece) => {
			if (piece.startsWith('<')) return piece;
			const marked = `<mark${more}>${piece}</mark>`;
			more = ' data-more=""';
			return marked;
		});
	});
}

export interface TextHit {
	from: number;
	to: number;
	/** The comment to open, for a hit inside one. */
	comment?: string;
}

/** Every hit in an editor's text, in its order: the words a reader sees, and the
 *  passages whose comments or other wordings have them. */
export function textHits(
	text: string,
	notes: ScriptNotesFile,
	query: string,
	/** What a link without a text of its own shows, by its target. */
	labels?: Map<string, string>
): TextHit[] {
	const words = needle(query, 'giu');
	const inNote = needle(query, 'iu');
	if (!words || !inNote) return [];
	const blank = (hidden = '') => '\0'.repeat(hidden.length);
	// Links that show a name which isn't in them.
	const named: TextHit[] = [];
	// The text as it's read, with every letter in its place.
	let seen = text
		.replace(/\[\[\/?loom(?:-comment|-alt)?:\w+\]\]/g, blank)
		.replace(
			/(@\[|\[\[)([^[\]|\n]+\|)?([^[\]|\n]+)(\]\]?)/g,
			(link, open: string, target: string | undefined, shown: string, close: string, from: number) => {
				const label = target === undefined ? labels?.get(shown) : undefined;
				if (label !== undefined) named.push({ from, to: from + link.length });
				const word = label === undefined ? shown : label.slice(0, shown.length).padStart(shown.length, '\0');
				return blank(open) + blank(target) + word + blank(close);
			}
		);
	// The signs for bold and the like count when they're asked for.
	if (!/[*_~=]/.test(query)) seen = seen.replace(/[*_~=]+/g, blank);
	const hits = Array.from(seen.matchAll(words), (m): TextHit => {
		const hit = { from: m.index, to: m.index + m[0].length };
		for (const link of named) {
			if (link.from >= hit.to || link.to <= hit.from) continue;
			hit.from = Math.min(hit.from, link.from);
			hit.to = Math.max(hit.to, link.to);
		}
		return hit;
	});
	for (const span of findAnnotationSpans(text)) {
		if (noteHas(notes, span.id, inNote)) hits.push(spanHit(span));
	}
	return hits.sort((a, b) => a.from - b.from);
}

const spanHit = (span: AnnotationSpan): TextHit => ({
	from: span.contentFrom,
	to: span.contentTo,
	comment: span.kind === 'comment' ? span.id : undefined,
});

// --- The script's printed pages ----------------------------------------------

/** The hits on printed pages: what `highlight` marked, and the buttons of the
 *  comments and alternatives that have the words. */
export function printedHits(pages: HTMLElement | null, notes: ScriptNotesFile, query: string): HTMLElement[] {
	const words = needle(query, 'iu');
	if (!words || !pages) return [];
	return Array.from(pages.querySelectorAll<HTMLElement>('mark:not([data-more]), [data-loom-annotation-id]')).filter(
		(el) => el.dataset.loomAnnotationId === undefined || noteHas(notes, el.dataset.loomAnnotationId, words)
	);
}

type OpenComment = (id: string, anchor: DOMRect) => void;

/** Marks one hit on printed pages and goes to it; `null` takes the mark away. */
export function showPrinted(pages: HTMLElement | null, el: HTMLElement | null, onComment?: OpenComment): void {
	pages?.querySelectorAll('.loom-found').forEach((old) => old.removeClass('loom-found'));
	if (!pages || !el) return;
	el.addClass('loom-found');
	const marks = Array.from(pages.querySelectorAll('mark'));
	for (let i = marks.indexOf(el) + 1; i > 0 && marks[i]?.dataset.more !== undefined; i++) marks[i].addClass('loom-found');
	const id = el.dataset.loomAnnotationId;
	if (id !== undefined) pages.querySelector(`[data-loom-annotation-content="${id}"]`)?.addClass('loom-found');
	scrollIntoContainer(pages, el, 'instant', 'center');
	if (el.dataset.loomAnnotationKind === 'comment') openWhenDrawn(pages, id, onComment);
}

/** A comment or an alternative's place on printed pages. */
export const printedNote = (pages: HTMLElement | null, id: string): HTMLElement | null =>
	pages?.querySelector<HTMLElement>(`[data-loom-annotation-id="${id}"]`) ?? null;

/** Opens a comment beside its button. An editor draws only what's near, so the
 *  button of a far one comes some frames after the jump. */
export function openWhenDrawn(root: HTMLElement, id: string | undefined, onComment?: OpenComment, tries = 20): void {
	if (id === undefined || !onComment || tries === 0) return;
	root.win.requestAnimationFrame(() => {
		const button = printedNote(root, id);
		if (button) onComment(id, button.getBoundingClientRect());
		else openWhenDrawn(root, id, onComment, tries - 1);
	});
}

// --- Texts in fields of their own ------------------------------------------------

/** One of a page's texts, by what its field is known by. */
interface FieldText {
	id: string;
	text: string;
}

/** Search over texts that each have a field of their own. */
export function useFieldFind() {
	const fields = useRef(new Map<string, MarkdownFieldHandle>());
	return {
		/** Where a text's field reports itself. */
		field: (id: string) => (handle: MarkdownFieldHandle | null) => {
			if (handle) fields.current.set(id, handle);
			else fields.current.delete(id);
		},
		hits: (
			texts: FieldText[],
			query: string,
			labels: Map<string, string>,
			notes: ScriptNotesFile = NO_SCRIPT_NOTES
		): (TextHit & { id: string })[] =>
			query.trim() === ''
				? []
				: texts.flatMap(({ id, text }) => textHits(text, notes, query, labels).map((hit) => ({ ...hit, id }))),
		/** Marks a hit and goes to it; `null` takes the mark away. */
		show: (hit: (TextHit & { id: string }) | null) => {
			for (const [id, field] of fields.current) field.showHit(id === hit?.id ? hit : null);
		},
		/** Goes to a place in one of the texts. */
		goTo: (id: string, pos: number) => fields.current.get(id)?.scrollToPos(pos),
	};
}

/** The same over chapters of the book, by their ids, with their comments and alternatives. */
export function useChapterFind(root: HTMLElement, onComment: OpenComment) {
	const find = useFieldFind();
	const texts = (book: string | null, chapters: string[]): FieldText[] =>
		chapters.flatMap((id) => {
			const text = book === null || id === '' ? null : chapterBookText(book, id);
			return text === null ? [] : { id, text };
		});
	const show = (hit: (TextHit & { id: string }) | null, open = false) => {
		find.show(hit);
		if (open) openWhenDrawn(root, hit?.comment, onComment);
	};
	return {
		field: find.field,
		hits: (
			book: string | null,
			chapters: string[],
			notes: ScriptNotesFile,
			query: string,
			labels: Map<string, string>
		) => find.hits(texts(book, chapters), query, labels, notes),
		show,
		/** Goes to a comment or an alternative. */
		jump: (book: string | null, chapters: string[], id: string) => {
			for (const { id: chapter, text } of texts(book, chapters)) {
				const span = findAnnotationSpans(text).find((s) => s.id === id);
				if (span) return show({ ...spanHit(span), id: chapter }, true);
			}
		},
	};
}

/** The search box with its arrows and count. Typing goes to the first hit; Enter
 *  and the arrows go on from there, around the end. */
export function FindBox({
	placeholder,
	query,
	onQuery,
	count,
	onGo,
}: {
	placeholder: string;
	query: string;
	onQuery: (query: string) => void;
	/** Asked after every draw, so the hits can be counted on the page itself. */
	count: () => number;
	/** Shows a hit, or takes the mark away (`null`). `open` is false while the
	 *  words are still being typed: a comment would cover what's being read. */
	onGo: (index: number | null, open: boolean) => void;
}): ReactElement {
	const [total, setTotal] = useState(0);
	const [index, setIndex] = useState(0);
	const asked = useRef(query);
	useEffect(() => {
		const found = count();
		setTotal(found);
		if (asked.current === query) return;
		asked.current = query;
		setIndex(0);
		onGo(found > 0 ? 0 : null, false);
	});
	const go = (step: number) => {
		if (total === 0) return;
		const next = (((index + step) % total) + total) % total;
		setIndex(next);
		onGo(next, true);
	};
	const empty = query.trim() === '';
	return (
		<>
			<SearchField
				placeholder={placeholder}
				value={query}
				onChange={onQuery}
				onEnter={(e) => {
					e.preventDefault();
					go(e.shiftKey ? -1 : 1);
				}}
			/>
			{empty ? null : (
				<>
					<IconButton
						icon="chevron-up"
						label={t('view.entity.script.previousMatch')}
						disabled={total === 0}
						onClick={() => go(-1)}
					/>
					<IconButton
						icon="chevron-down"
						label={t('view.entity.script.nextMatch')}
						disabled={total === 0}
						onClick={() => go(1)}
					/>
				</>
			)}
			<span className="loom-writer-stat">
				{empty
					? ''
					: total === 0
						? t('view.entity.script.noMatches')
						: t('view.entity.script.matchCount', { current: (index % total) + 1, total })}
			</span>
		</>
	);
}
