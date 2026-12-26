/**
 * The comment/alt-text CM6 layer shared by `fountain-field.tsx` and
 * `markdown-field.tsx` — the two live-preview editor fields behind Script and
 * Prose. Everything here is format-agnostic; where the two fields differ only
 * by CSS class family, a `prefix` parameter picks it. Each field's own
 * decoration/gutter code for its grammar stays in that field.
 */

import {
	ChangeSpec,
	EditorSelection,
	EditorState,
	Extension,
	Prec,
	StateEffect,
	StateField,
	Text,
	TransactionSpec,
} from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, GutterMarker, RectangleMarker, gutter, keymap, layer } from '@codemirror/view';
import { Notice, setIcon } from 'obsidian';
import { AnnotationSpan, findAnnotationSpans, findStrayAnnotationMarkers, newSceneId } from '../fountain';
import { t } from '../i18n';
import { AltTextEntry, CommentEntry } from './script-notes';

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
 *  `comments`/`altText` props change without a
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
}

/** The button beside a marked passage: its look, icon and name, the same in the
 *  editors' margins and in the printed pages'. */
export const ANNOTATION_BUTTON = 'clickable-icon loom-paper-btn';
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
			return o.kind === it.kind && o.id === it.id && o.unresolved === it.unresolved;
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
				cls: ANNOTATION_BUTTON,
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
	view?.dispatch({ effects: markHit.of(hit) });
	if (view && hit) scrollToPos(view, hit.from);
}

/** Brings a place in the text to the middle of the box it scrolls in. */
export function scrollToPos(view: EditorView, pos: number): void {
	// CM6 doesn't go to a place in a field that is out of sight as a whole.
	const box = scrollBoxOf(view);
	const field = view.dom.getBoundingClientRect();
	const seen = box.getBoundingClientRect();
	if (box !== view.scrollDOM && (field.top >= seen.bottom || field.bottom <= seen.top)) {
		box.scrollBy({ top: field.top - seen.top, behavior: 'instant' });
	}
	view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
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
export const hiddenMarks = (doc: Text): HiddenText[] => {
	const text = doc.toString();
	return [
		...findAnnotationSpans(text).flatMap((s) => [
			{ from: s.from, to: s.contentFrom, whole: { from: s.from, to: s.to } },
			{ from: s.contentTo, to: s.to, whole: { from: s.from, to: s.to } },
		]),
		...findStrayAnnotationMarkers(text).map((stray) => ({ ...stray, whole: stray })),
	];
};

/** Tells when an undo or redo puts another of a passage's wordings into the text. */
export const watchUndoneAlts = (
	altText: () => Record<string, AltTextEntry>,
	onUndone: (id: string, text: string) => void
): Extension =>
	EditorView.updateListener.of((update) => {
		if (!update.docChanged || !update.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))) return;
		const text = update.state.doc.toString();
		for (const span of findAnnotationSpans(text)) {
			const entry = span.kind === 'alt' ? altText()[span.id] : undefined;
			const live = text.slice(span.contentFrom, span.contentTo);
			if (entry && live !== entry.options[entry.activeIndex] && entry.options.includes(live)) onUndone(span.id, live);
		}
	});

/** Calls `onBlur` whenever the cursor goes from the field and everything in it. `left` is
 *  false when only another window came in front: the cursor is still there then, perhaps
 *  in the middle of a word. */
export function watchLeaving(view: EditorView, onBlur: (left: boolean) => void): void {
	view.dom.addEventListener('focusout', (e) => {
		if (view.dom.contains(e.relatedTarget as Node | null)) return;
		// Once what moved the focus is through: a field in the text that's drawn anew loses it
		// in the middle of an update, and has it back right after.
		queueMicrotask(() => {
			const inside = view.dom.contains(view.dom.doc.activeElement);
			if (!inside || !view.dom.doc.hasFocus()) onBlur(!inside);
		});
	});
}

/** The changes that turn the editor's text into `wanted`, line by line. Whatever is the same
 *  in both keeps its place, a cursor or a field being typed in included. */
export function changesTo(current: string, wanted: string): ChangeSpec[] {
	const a = current.split('\n');
	const b = wanted.replace(/\r\n?/g, '\n').split('\n');
	let top = 0;
	while (top < a.length && top < b.length && a[top] === b[top]) top++;
	let end = 0;
	while (end < Math.min(a.length, b.length) - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	const n = a.length - end;
	const m = b.length - end;
	// How many lines the stretches from i and from j on have in common, in this order.
	// Two long texts with nothing alike are one change.
	const alike = (n - top) * (m - top) > 1e6 ? null : Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
	for (let i = n - 1; alike && i >= top; i--) {
		for (let j = m - 1; j >= top; j--) {
			alike[i][j] = a[i] === b[j] ? alike[i + 1][j + 1] + 1 : Math.max(alike[i + 1][j], alike[i][j + 1]);
		}
	}
	const changes: ChangeSpec[] = [];
	const replace = (from: number, old: string, now: string) => {
		let start = 0;
		while (start < old.length && start < now.length && old[start] === now[start]) start++;
		let same = 0;
		while (same < Math.min(old.length, now.length) - start && old[old.length - 1 - same] === now[now.length - 1 - same]) same++;
		const change = { from: from + start, to: from + old.length - same, insert: now.slice(start, now.length - same) };
		// The last line has no line break behind it, only one before it.
		if (change.to > current.length) {
			change.from--;
			change.to--;
			change.insert = '\n'.concat(change.insert).slice(0, -1);
		}
		if (change.from < change.to || change.insert !== '') changes.push(change);
	};
	const lines = (of: string[], from: number, to: number) => of.slice(from, to).map((line) => line + '\n');
	let pos = lines(a, 0, top).join('').length;
	for (let i = top, j = top; i < n || j < m; ) {
		const [i0, j0] = [i, j];
		while (i < n || j < m) {
			if (alike && i < n && j < m && a[i] === b[j]) break;
			if (j === m || (i < n && (!alike || alike[i + 1][j] >= alike[i][j + 1]))) i++;
			else j++;
		}
		const old = lines(a, i0, i);
		const now = lines(b, j0, j);
		if (old.length === now.length) {
			let at = pos;
			old.forEach((line, k) => {
				replace(at, line, now[k]);
				at += line.length;
			});
		} else replace(pos, old.join(''), now.join(''));
		pos += old.join('').length;
		// The lines both have.
		for (; i < n && j < m && a[i] === b[j]; i++, j++) pos += a[i].length + 1;
	}
	return changes;
}

/** Changes the text while a field in one of its rows may have the focus: a row
 *  that's drawn anew takes over its focus, cursor and unsaved text. */
export function changeUnderFields(view: EditorView, change: TransactionSpec): void {
	const controls = () => Array.from(view.contentDOM.querySelectorAll<HTMLElement>('input, button'));
	const focused = () => controls().find((el) => el === view.dom.doc.activeElement);
	const before = focused();
	const index = before ? controls().indexOf(before) : -1;
	const typed = before?.instanceOf(HTMLInputElement) ? before : null;
	view.dispatch(change);
	const after = controls()[index];
	if (!after || focused() === after) return;
	after.focus();
	if (!typed || !after.instanceOf(HTMLInputElement)) return;
	if (typed.value !== typed.defaultValue) after.value = typed.value;
	after.setSelectionRange(typed.selectionStart, typed.selectionEnd);
}

export const asElement = (target: EventTarget | null): Element | null =>
	(target as Node | null)?.instanceOf(Element) ? (target as Element) : null;

/** The right-side gutter for comment/alt-text icons — `side: 'after'` puts it
 *  past the content. One marker per LINE a span STARTS on (not every line it
 *  covers). Getters are read at event/recompute time, so callers pass their
 *  refs' `.current` through them. */
export function makeAnnotationGutter(
	prefix: 'loom-fountain' | 'loom-md',
	opts: {
		comments: () => Record<string, CommentEntry[]>;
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
			const items: AnnotationGutterItem[] = onThisLine.map((s) => ({
				kind: s.kind,
				id: s.id,
				unresolved: isUnresolvedComment(s.kind, s.kind === 'comment' ? (comments[s.id] ?? []) : []),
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
				const target = asElement(event.target);
				const el = target?.closest('[data-loom-annotation-id]');
				if (!el?.instanceOf(HTMLElement) || !el.dataset.loomAnnotationId) return false;
				const id = el.dataset.loomAnnotationId;
				if (el.dataset.loomAnnotationKind === 'comment') opts.onOpenComment(id, el.getBoundingClientRect());
				else opts.onAltClick(gutterView, id);
				return true;
			},
			contextmenu: (_gutterView, _line, event) => {
				const target = asElement(event.target);
				const el = target?.closest('[data-loom-annotation-id][data-loom-annotation-kind="alt"]');
				if (!el?.instanceOf(HTMLElement) || !el.dataset.loomAnnotationId) return false;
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
 *  literal `[[loom-comment:…]]` text), one that lost its partner too until the
 *  next save takes it out; the wrapped content gets a persistent
 *  dashed-underline mark — plus the `-unresolved` tint while a comment thread
 *  has anything unchecked.
 *  `kindAttr` also stamps `data-loom-annotation-kind` on the content mark. */
export function annotationSpanDecorations(
	text: string,
	prefix: 'loom-fountain' | 'loom-md',
	comments: Record<string, CommentEntry[]>,
	kindAttr: boolean
): { from: number; to: number; deco: Decoration }[] {
	const entries: { from: number; to: number; deco: Decoration }[] = findStrayAnnotationMarkers(text).map((stray) => ({
		...stray,
		deco: Decoration.replace({}),
	}));
	for (const span of findAnnotationSpans(text)) {
		entries.push({ from: span.from, to: span.contentFrom, deco: Decoration.replace({}) });
		entries.push({ from: span.contentTo, to: span.to, deco: Decoration.replace({}) });
		if (span.contentFrom < span.contentTo) {
			const unresolved = isUnresolvedComment(span.kind, span.kind === 'comment' ? (comments[span.id] ?? []) : []);
			const cls =
				`${prefix}-annotation-span ${prefix}-annotation-span-${span.kind}` +
				(unresolved ? ` ${prefix}-annotation-span-unresolved` : '');
			const attributes: Record<string, string> = { 'data-loom-annotation-content': span.id };
			if (kindAttr) attributes['data-loom-annotation-kind'] = span.kind;
			entries.push({ from: span.contentFrom, to: span.contentTo, deco: Decoration.mark({ class: cls, attributes }) });
		}
	}
	return entries;
}
