/**
 * The comment/alt-text CM6 layer shared by `fountain-field.tsx` and
 * `markdown-field.tsx` — the two live-preview editor fields behind Script and
 * Prose. Everything here is format-agnostic; where the two fields differ only
 * by CSS class family, a `prefix` parameter picks it. Each field's own
 * decoration/gutter code for its grammar stays in that field.
 */

import { ChangeSpec, EditorSelection, EditorState, Extension, Prec, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, GutterMarker, RectangleMarker, gutter, keymap, layer } from '@codemirror/view';
import { Notice, setIcon } from 'obsidian';
import { AnnotationSpan, findAnnotationSpans, newSceneId } from '../fountain';
import { t } from '../i18n';
import { CommentEntry } from './script-notes';

/** True when `[from, to)` partially overlaps `[sFrom, sTo)` — neither
 *  disjoint, nested inside it, nor fully surrounding it. The shared "does
 *  this new/relocated span cross an existing one" guard behind both fields'
 *  comment/alt-text creation menu and comment drag-handle relocation. */
export function partiallyOverlaps(from: number, to: number, sFrom: number, sTo: number): boolean {
	const disjoint = to <= sFrom || from >= sTo;
	const nestedIn = from >= sFrom && to <= sTo;
	const surrounds = from <= sFrom && to >= sTo;
	return !(disjoint || nestedIn || surrounds);
}

/** A comment span is "unresolved" (needs attention, gets the persistent
 *  tint/gutter glyph) when its thread has anything not yet checked off, or
 *  no replies at all — alt-text spans have no resolved concept and are
 *  never unresolved. Shared by each field's own content-mark decoration and
 *  its gutter icon. */
export function isUnresolvedComment(kind: 'comment' | 'alt', entries: CommentEntry[]): boolean {
	return kind === 'comment' && !(entries.length > 0 && entries.every((e) => e.resolved));
}

/** Dispatched (as a no-op transaction's sole effect) whenever a field's own
 *  `comments`/`altText`/`highlightedAnnotationId` props change without a
 *  document edit (e.g. a comment's resolved state toggling in the popover) —
 *  both fields' annotation gutters watch for this via their own
 *  `lineMarkerChange`, since a CM6 gutter otherwise only recomputes on a
 *  real doc/viewport change. A single shared `StateEffect` matters here
 *  specifically because `StateEffect` instances are type-identity-based —
 *  two separately-defined effects of the same name would silently be two
 *  different types, a foot-gun this avoids outright rather than just
 *  documenting it. */
export const refreshAnnotations = StateEffect.define<null>();

/** One gutter row's worth of comment/alt-text icons — a line can carry both
 *  (a comment AND an alt-text span both starting there). */
interface AnnotationGutterItem {
	kind: 'comment' | 'alt';
	id: string;
	unresolved: boolean;
	/** A search match currently points at this id — highlight without
	 *  touching the document (an alt-text option match, or a comment while
	 *  its popover is auto-opening). */
	highlighted: boolean;
}

/** The button beside a marked passage: its look, icon and name, the same in the
 *  editors' margins and in the printed pages'. */
export const annotationButtonClass = (highlighted: boolean): string =>
	highlighted ? 'clickable-icon loom-paper-btn is-active' : 'clickable-icon loom-paper-btn';
export const annotationIcon = (kind: AnnotationSpan['kind'], unresolved: boolean): string =>
	kind === 'alt' ? 'arrow-right-left' : unresolved ? 'message-square-dot' : 'message-square';
export const annotationLabel = (kind: AnnotationSpan['kind']): string =>
	t(kind === 'comment' ? 'view.script.comment.open' : 'view.script.nextAlternative');

/** `MarkdownField`'s and `FountainField`'s shared annotation-gutter marker —
 *  same icon choices, same doc-identity comparison, differing only in the
 *  CSS class prefix each field's own gutter uses (`loom-fountain`/`loom-md`),
 *  passed in rather than hardcoded so this one class serves both. */
class AnnotationGutterMarker extends GutterMarker {
	constructor(
		private classPrefix: string,
		private items: AnnotationGutterItem[]
	) {
		super();
	}
	eq(other: GutterMarker): boolean {
		if (!(other instanceof AnnotationGutterMarker)) return false;
		if (other.classPrefix !== this.classPrefix) return false;
		if (other.items.length !== this.items.length) return false;
		return this.items.every((it, i) => {
			const o = other.items[i];
			return o.kind === it.kind && o.id === it.id && o.unresolved === it.unresolved && o.highlighted === it.highlighted;
		});
	}
	toDOM(view: EditorView): Node {
		// `view.dom.doc.body` (not the bare global `document`) — pop-out-window
		// safe; detached before returning since it's never meant to live under
		// `<body>` itself.
		const wrap = view.dom.doc.body.createSpan({ cls: `${this.classPrefix}-gutter-icons` });
		wrap.detach();
		for (const it of this.items) {
			const btn = wrap.createEl('button', {
				cls: annotationButtonClass(it.highlighted),
				attr: { 'aria-label': annotationLabel(it.kind) },
			});
			btn.dataset.loomAnnotationId = it.id;
			btn.dataset.loomAnnotationKind = it.kind;
			setIcon(btn, annotationIcon(it.kind, it.unresolved));
		}
		return wrap;
	}
}

/** The box a field's text scrolls in: its own, that of the printed pages, or the
 *  page around a note. A writing box never moves the page it's on. */
function scrollBoxOf(view: EditorView): HTMLElement {
	for (let el: HTMLElement | null = view.scrollDOM; el && !el.hasClass('loom-scene-script'); el = el.parentElement) {
		const scrolls = el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(el.win.getComputedStyle(el).overflowY);
		if (scrolls || el.hasClass('loom-screenplay')) return el;
	}
	return view.scrollDOM;
}

/** Keeps the cursor, or a place that was asked for, in sight. By itself CM6 would
 *  scroll every box around the field too, and carry the tabs and tools away. */
export const scrollWithinEditor = EditorView.scrollHandler.of((view, range, { y, yMargin }) => {
	/** Where a place is on screen. CM6 is still measuring here and `coordsAtPos`
	 *  would throw, so the page is asked. The whole paragraph won't do: one taller
	 *  than the box would take the cursor out of sight with every letter. */
	const placeOf = (pos: number, side: number): { top: number; bottom: number } => {
		const { node, offset } = view.domAtPos(pos, side < 0 ? -1 : 1);
		const spot = view.dom.doc.createRange();
		spot.setStart(node, offset);
		const rects = spot.getClientRects();
		if (rects.length > 0) return rects[side < 0 ? 0 : rects.length - 1];
		// No letter next to it: an empty line.
		const line = view.lineBlockAt(pos);
		return { top: view.documentTop + line.top, bottom: view.documentTop + line.bottom };
	};
	const head = placeOf(range.head, range.assoc || (range.head > range.anchor ? -1 : 1));
	const anchor = range.empty ? head : placeOf(range.anchor, range.anchor > range.head ? -1 : 1);
	const box = scrollBoxOf(view);
	const boxTop = box.getBoundingClientRect().top + box.clientTop;
	// How far it is from the box's upper and lower edge, less than 0 being above them.
	const top = Math.min(head.top, anchor.top) - boxTop;
	const bottom = Math.max(head.bottom, anchor.bottom) - boxTop - box.clientHeight;
	const move =
		y === 'center'
			? (top + bottom) / 2
			: y === 'start' || (y === 'nearest' && top < yMargin)
				? top - yMargin
				: y === 'end' || bottom > -yMargin
					? bottom + yMargin
					: 0;
	// The heights further on are only known once they're drawn, so no gliding there.
	if (move) box.scrollBy({ top: move, behavior: 'instant' });
	return true;
});

const markHit = StateEffect.define<{ from: number; to: number } | null>();

/** What `showHit` marks in a field. Innermost, so its color wins over a link's. */
export const searchHit: Extension = Prec.highest(
	StateField.define<DecorationSet>({
		create: () => Decoration.none,
		update: (marks, tr) => {
			const asked = tr.effects.find((e) => e.is(markHit));
			if (!asked) return marks.map(tr.changes);
			const hit = asked.value;
			return hit && hit.from < hit.to
				? Decoration.set(Decoration.mark({ class: 'loom-found' }).range(hit.from, hit.to))
				: Decoration.none;
		},
		provide: (field) => EditorView.decorations.from(field),
	})
);

/** Shows what a search found, or takes the mark away. The focus stays in the search
 *  box: with the words selected in the text, the next Enter would type over them. */
export function showHit(view: EditorView | null, hit: { from: number; to: number } | null): void {
	view?.dispatch({
		effects: hit ? [markHit.of(hit), EditorView.scrollIntoView(hit.from, { y: 'center' })] : markHit.of(null),
	});
}

/**
 * The ends of the comment the cursor is in, to drag. Drawn in a layer of the
 * editor itself, so they scroll with the text, are covered by whatever covers
 * it and go when its tab does. A widget inside the text would take room there
 * and break where a click lands.
 */
export function commentHandles(): Extension {
	/** The end being dragged and where it would land. */
	let drag: { edge: 'start' | 'end'; pos: number } | null = null;

	const commentAtCursor = (state: EditorState) => {
		const { from, to } = state.selection.main;
		return findAnnotationSpans(state.doc.toString())
			.filter((s) => s.kind === 'comment' && s.contentFrom < s.contentTo && s.contentFrom <= from && s.contentTo >= to)
			.sort((a, b) => a.contentTo - a.contentFrom - (b.contentTo - b.contentFrom))[0];
	};

	const startDrag = (view: EditorView, event: PointerEvent) => {
		const handle = event.target as HTMLElement;
		const span = commentAtCursor(view.state);
		if (!span || !handle.hasClass('loom-comment-handle')) return;
		event.preventDefault();
		event.stopPropagation();
		handle.setPointerCapture(event.pointerId);
		const edge = handle.hasClass('is-start') ? 'start' : 'end';
		const home = edge === 'start' ? span.contentFrom : span.contentTo;
		drag = { edge, pos: home };

		const onMove = (e: PointerEvent) => {
			const at = view.posAtCoords({ x: e.clientX, y: e.clientY });
			if (at === null || !drag) return;
			const pos = edge === 'start' ? Math.min(at, span.contentTo - 1) : Math.max(at, span.contentFrom + 1);
			let hidden = false;
			for (const ranges of view.state.facet(EditorView.atomicRanges)) {
				ranges(view).between(pos, pos, (from, to) => {
					if (from < pos && to > pos) hidden = true;
				});
			}
			if (hidden || pos === drag.pos) return;
			drag.pos = pos;
			view.dispatch({ effects: refreshAnnotations.of(null) });
		};
		const finish = (e: PointerEvent) => {
			handle.removeEventListener('pointermove', onMove);
			handle.removeEventListener('pointerup', finish);
			handle.removeEventListener('pointercancel', finish);
			const target = e.type === 'pointerup' && drag ? drag.pos : home;
			drag = null;
			const [from, to] = edge === 'start' ? [span.from, span.contentFrom] : [span.contentTo, span.to];
			const others = findAnnotationSpans(view.state.doc.toString()).filter((s) => s.id !== span.id);
			const [start, end] = edge === 'start' ? [target, span.contentTo] : [span.contentFrom, target];
			if (others.some((s) => partiallyOverlaps(start, end, s.contentFrom, s.contentTo))) {
				new Notice(t('view.script.overlapNotice.resize'));
			} else if (target !== home) {
				view.dispatch({
					changes: [
						{ from, to },
						{ from: target, insert: view.state.sliceDoc(from, to) },
					],
					filter: false,
				});
			}
			const moved = findAnnotationSpans(view.state.doc.toString()).find((s) => s.id === span.id);
			if (moved) view.dispatch({ selection: { anchor: edge === 'start' ? moved.contentFrom : moved.contentTo } });
			view.focus();
		};
		handle.addEventListener('pointermove', onMove);
		handle.addEventListener('pointerup', finish);
		handle.addEventListener('pointercancel', finish);
	};

	return layer({
		above: true,
		class: 'loom-comment-handles',
		mount: (dom, view) => dom.addEventListener('pointerdown', (e) => startDrag(view, e)),
		update: (update) =>
			update.docChanged ||
			update.selectionSet ||
			update.focusChanged ||
			update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshAnnotations))),
		markers: (view) => {
			const span = view.hasFocus || drag ? commentAtCursor(view.state) : undefined;
			if (!span) return [];
			return (['start', 'end'] as const).flatMap((edge) => {
				const pos = drag?.edge === edge ? drag.pos : edge === 'start' ? span.contentFrom : span.contentTo;
				const at = EditorSelection.cursor(pos, edge === 'start' ? 1 : -1);
				return RectangleMarker.forRange(view, `loom-comment-handle is-${edge}`, at);
			});
		},
	});
}

/** A stretch of the text that's hidden, or drawn over by a widget. */
export interface HiddenText {
	from: number;
	to: number;
	/** Deleting all of this takes the hidden part along; anything less leaves it. */
	whole: { from: number; to: number };
	/** Deleting stops in front of it, where a mark inside a line is stepped over. */
	stop?: boolean;
}

/** Keeps the cursor, typing and deleting out of hidden text: nobody sees what
 *  they'd break there. A change made by a button passes `filter: false`. */
export function protectHidden(find: (doc: Text) => HiddenText[]): Extension {
	const atom = Decoration.mark({});
	const hidden = StateField.define<{ list: HiddenText[]; atoms: DecorationSet }>({
		create: (state) => read(state.doc),
		update: (value, tr) => (tr.docChanged ? read(tr.newDoc) : value),
	});
	const read = (doc: Text) => {
		const list = find(doc).sort((a, b) => a.from - b.from);
		return { list, atoms: Decoration.set(list.map((h) => atom.range(h.from, h.to))) };
	};
	/** Backspace and Delete next to a mark inside a line take the letter behind it:
	 *  the cursor goes past the mark first, then the key does what it does. */
	const pastMarks = (view: EditorView, event: KeyboardEvent): boolean => {
		const forward = event.key === 'Delete';
		const { main } = view.state.selection;
		if ((!forward && event.key !== 'Backspace') || !main.empty) return false;
		const marks = view.state.field(hidden).list.filter((h) => !h.stop);
		let pos = main.head;
		for (const h of forward ? marks : marks.reverse()) if (pos === (forward ? h.from : h.to)) pos = forward ? h.to : h.from;
		if (pos !== main.head) view.dispatch({ selection: { anchor: pos } });
		return false;
	};
	return [
		hidden,
		keymap.of([{ any: pastMarks }]),
		EditorView.atomicRanges.of((view) => view.state.field(hidden).atoms),
		EditorState.changeFilter.of((tr) => {
			const { list } = tr.startState.field(hidden);
			if (!tr.docChanged || list.length === 0) return true;
			const changed: { from: number; to: number; text: boolean }[] = [];
			tr.changes.iterChanges((from, to, _from, _to, inserted) => changed.push({ from, to, text: inserted.length > 0 }));
			const kept = list.filter((h) => !changed.some((c) => c.from <= h.whole.from && c.to >= h.whole.to));
			// New text that would land in there is refused with all that belongs to it,
			// or moving a passage could delete it here without putting it there.
			const lost = changed.some(
				(c) => c.text && kept.some((h) => c.from < h.to && (c.from > h.from || (c.from === h.from && c.to > c.from)))
			);
			return lost ? false : kept.flatMap((h) => [h.from, h.to]);
		}),
		EditorState.transactionFilter.of((tr) => {
			if (tr.docChanged || !tr.isUserEvent('delete')) return tr;
			const a = tr.startState.selection.main.head;
			const b = tr.newSelection.main.head;
			const crosses = tr.startState.field(hidden).list.some((h) => h.stop && h.from < Math.max(a, b) && h.to > Math.min(a, b));
			return crosses ? [] : tr;
		}),
	];
}

/** The marks around commented passages and alternatives, for `protectHidden`. */
export const hiddenMarks = (doc: Text): HiddenText[] =>
	findAnnotationSpans(doc.toString()).flatMap((s) => [
		{ from: s.from, to: s.contentFrom, whole: { from: s.from, to: s.to } },
		{ from: s.contentTo, to: s.to, whole: { from: s.from, to: s.to } },
	]);

/** The smallest change that turns the editor's text into `wanted`: line by line
 *  when there are as many, else the stretch that differs. Whatever stands in
 *  the rest keeps its place, a cursor or a field being typed in included. */
export function changesTo(current: string, wanted: string): ChangeSpec[] {
	const text = wanted.replace(/\r\n?/g, '\n');
	const a = current.split('\n');
	const b = text.split('\n');
	const changes: ChangeSpec[] = [];
	if (a.length === b.length) {
		let pos = 0;
		a.forEach((line, i) => {
			if (line !== b[i]) changes.push({ from: pos, to: pos + line.length, insert: b[i] });
			pos += line.length + 1;
		});
		return changes;
	}
	const shorter = Math.min(current.length, text.length);
	let start = 0;
	while (start < shorter && current[start] === text[start]) start++;
	let end = 0;
	while (end < shorter - start && current[current.length - 1 - end] === text[text.length - 1 - end]) end++;
	return [{ from: start, to: current.length - end, insert: text.slice(start, text.length - end) }];
}

/** The right-side gutter for comment/alt-text icons — `side: 'after'` puts it
 *  past the content. One marker per LINE a span STARTS on (not every line it
 *  covers). Getters are read at event/recompute time, so callers pass their
 *  refs' `.current` through them. */
export function makeAnnotationGutter(
	prefix: 'loom-fountain' | 'loom-md',
	opts: {
		comments: () => Record<string, CommentEntry[]>;
		highlightedId: () => string | null;
		onOpenComment: (id: string, rect: DOMRect) => void;
		onAltClick: (view: EditorView, id: string) => void;
		onOpenAltMenu: (id: string) => void;
	}
) {
	// `lineMarker` runs once per VISIBLE line every recompute, so the span
	// parse is cached on the (immutable, shared-by-reference) doc `Text`.
	let cache: { doc: Text; spans: ReturnType<typeof findAnnotationSpans> } | null = null;
	const spansFor = (view: EditorView) => {
		if (cache?.doc !== view.state.doc) {
			cache = { doc: view.state.doc, spans: findAnnotationSpans(view.state.doc.toString()) };
		}
		return cache.spans;
	};
	return gutter({
		class: `${prefix}-annotation-gutter`,
		side: 'after',
		lineMarker: (gutterView, line) => {
			const spans = spansFor(gutterView);
			const lineNo = gutterView.state.doc.lineAt(line.from).number;
			const onThisLine = spans.filter((s) => gutterView.state.doc.lineAt(s.from).number === lineNo);
			if (onThisLine.length === 0) return null;
			const comments = opts.comments();
			const highlighted = opts.highlightedId();
			const items: AnnotationGutterItem[] = onThisLine.map((s) => ({
				kind: s.kind,
				id: s.id,
				unresolved: isUnresolvedComment(s.kind, s.kind === 'comment' ? (comments[s.id] ?? []) : []),
				highlighted: s.id === highlighted,
			}));
			return new AnnotationGutterMarker(prefix, items);
		},
		lineMarkerChange: (update) =>
			update.docChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshAnnotations))),
		initialSpacer: () => new AnnotationGutterMarker(prefix, []),
		domEventHandlers: {
			click: (gutterView, _line, event) => {
				// The icon glyph is an inline `<svg>` (`setIcon`), which isn't an
				// `HTMLElement` — `Element` covers a click landing on it.
				const target = event.target instanceof Element ? event.target : null;
				const el = target?.closest('[data-loom-annotation-id]');
				if (!(el instanceof HTMLElement) || !el.dataset.loomAnnotationId) return false;
				const id = el.dataset.loomAnnotationId;
				if (el.dataset.loomAnnotationKind === 'comment') opts.onOpenComment(id, el.getBoundingClientRect());
				else opts.onAltClick(gutterView, id);
				return true;
			},
			contextmenu: (_gutterView, _line, event) => {
				const target = event.target instanceof Element ? event.target : null;
				const el = target?.closest('[data-loom-annotation-id][data-loom-annotation-kind="alt"]');
				if (!(el instanceof HTMLElement) || !el.dataset.loomAnnotationId) return false;
				event.preventDefault();
				opts.onOpenAltMenu(el.dataset.loomAnnotationId);
				return true;
			},
		},
	});
}

/** Wraps `[from, to)` in a fresh comment/alt-text marker pair, keeping the
 *  wrapped text selected. The caller persists the sidecar entry — this only
 *  touches the document. */
export function insertMarkerPair(
	view: EditorView,
	kind: 'comment' | 'alt',
	from: number,
	to: number
): { id: string; selectedText: string } {
	const id = newSceneId();
	const open = `[[loom-${kind}:${id}]]`;
	const close = `[[/loom-${kind}:${id}]]`;
	const selectedText = view.state.sliceDoc(from, to);
	view.dispatch({
		changes: [
			{ from, insert: open },
			{ from: to, insert: close },
		],
		selection: { anchor: from + open.length, head: to + open.length },
	});
	return { id, selectedText };
}

/** Comment/alt-text markers are hidden UNCONDITIONALLY (nobody ever wants the
 *  literal `[[loom-comment:…]]` text); the wrapped content gets a persistent
 *  dashed-underline mark — plus the `-unresolved` tint while a comment thread
 *  has anything unchecked, and `-highlight` while a search match points here.
 *  `kindAttr` also stamps `data-loom-annotation-kind` on the content mark. */
export function annotationSpanDecorations(
	text: string,
	prefix: 'loom-fountain' | 'loom-md',
	comments: Record<string, CommentEntry[]>,
	highlightedId: string | null,
	kindAttr: boolean
): { from: number; to: number; deco: Decoration }[] {
	const entries: { from: number; to: number; deco: Decoration }[] = [];
	for (const span of findAnnotationSpans(text)) {
		entries.push({ from: span.from, to: span.contentFrom, deco: Decoration.replace({}) });
		entries.push({ from: span.contentTo, to: span.to, deco: Decoration.replace({}) });
		if (span.contentFrom < span.contentTo) {
			const unresolved = isUnresolvedComment(span.kind, span.kind === 'comment' ? (comments[span.id] ?? []) : []);
			const cls =
				`${prefix}-annotation-span ${prefix}-annotation-span-${span.kind}` +
				(unresolved ? ` ${prefix}-annotation-span-unresolved` : '') +
				(span.id === highlightedId ? ` ${prefix}-annotation-span-highlight` : '');
			const attributes: Record<string, string> = { 'data-loom-annotation-content': span.id };
			if (kindAttr) attributes['data-loom-annotation-kind'] = span.kind;
			entries.push({ from: span.contentFrom, to: span.contentTo, deco: Decoration.mark({ class: cls, attributes }) });
		}
	}
	return entries;
}
