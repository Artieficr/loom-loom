import { EditorSelection, EditorState, TransactionSpec } from '@codemirror/state';
import {
	Decoration,
	DecorationSet,
	EditorView,
	ViewPlugin,
	ViewUpdate,
	WidgetType,
	keymap,
	placeholder as cmPlaceholder,
	tooltips,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
	CompletionContext,
	CompletionResult,
	autocompletion,
	completionKeymap,
	completionStatus,
	currentCompletions,
	selectedCompletionIndex,
	startCompletion,
} from '@codemirror/autocomplete';
import { Menu, Notice, setIcon } from 'obsidian';
import { ForwardedRef, forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { t } from '../i18n';
import {
	ElementType,
	ParsedScript,
	applyBranchLabels,
	branchGroupAtLine,
	branchGroupBounds,
	branchLabelEndLine,
	decomposeBranchValue,
	findAnnotationSpans,
	findEntityLinks,
	findOrphanPairs,
	insertBranch,
	isCapitals,
	nextComboNumber,
	parseFountain,
	parseSceneHeading,
	promoteTypedBranch,
	readLoomId,
	renameSectionTitle,
	scenePrefixOf,
	setBranchTagValue,
} from '../fountain';
import { AltTextEntry, CommentEntry } from './script-notes';
import { CLICK_TO_OPEN_ATTRS, EntityType, entityLabel } from '../types';
import {
	annotationSpanDecorations,
	changesTo,
	commentHandles,
	hiddenMarks,
	insertMarkerPair,
	makeAnnotationGutter,
	partiallyOverlaps,
	protectHidden,
	refreshAnnotations,
	scrollWithinEditor,
	searchHit,
	showHit,
} from './annotation-cm6';
import { branchCards, goToBranchText, hiddenRows, openBranchCard } from './branch-card';
import { LinkSuggestEntry, buildLinkSuggestExtension } from './link-suggest-cm6';

/**
 * Live-preview editor for the Fountain script. Deliberately NOT
 * `markdown-field.tsx`'s "raw only at the cursor, rendered everywhere else"
 * model: `.`/`@`/`>` force marks and `**`/`*`/`_` emphasis delimiters stay
 * visible and styled AT THE SAME TIME (see `scanEmphasis`) — the point of a
 * screenwriting editor is seeing which literal characters are producing the
 * formatting without having to park the cursor on them. Element TYPE gets
 * its screenplay styling (scene headings bold+uppercase, character cues
 * indented, dialogue/parenthetical indented, transitions right-aligned, …)
 * computed from `parseFountain` and painted as CM6 line decorations.
 *
 * The one thing genuinely HIDDEN (not just styled) is the `[[loom:<id>]]`
 * scene/act identity marker — it's not user content, and showing it
 * would just be noise on every heading.
 */

const LOOM_ID_RE = /\s*\[\[loom:[A-Za-z0-9]+\]\]/;

/** The two `LinkSuggestConfig` checks specific to `@[Name|Display]` syntax —
 *  module-level, no per-instance state needed (see link-suggest-cm6.ts's own
 *  doc comment for why that module never assumes any particular syntax). */
function isInsideEntityLinkOpen(line: string, ch: number): boolean {
	const open = line.lastIndexOf('@[', ch);
	if (open === -1) return false;
	const close = line.indexOf(']', open);
	return close === -1 || close >= ch;
}

function overlapsClosedEntityLink(line: string, from: number, to: number): boolean {
	for (const link of findEntityLinks(line)) {
		if (from < link.to && to > link.from) return true;
	}
	return false;
}

/** Cheap heuristic — skip ambient suggestions on scene-heading/character-cue/
 *  transition lines, which already have their own dedicated autocomplete
 *  (`characterCompletion`, below) or aren't prose to hyperlink inline at all.
 *  Deliberately NOT a full `parseFountain` classification — cheap enough to
 *  run on every trigger, and a false positive/negative here is low-stakes
 *  (worst case: a suggestion shows up somewhere slightly redundant, never a
 *  correctness bug). */
function looksLikeNonProseLine(lineText: string): boolean {
	return scenePrefixOf(lineText) !== null || isCapitals(lineText);
}

const ELEMENT_CLASS: Partial<Record<ElementType, string>> = {
	'scene-heading': 'loom-fountain-scene-heading',
	character: 'loom-fountain-character',
	dialogue: 'loom-fountain-dialogue',
	parenthetical: 'loom-fountain-parenthetical',
	transition: 'loom-fountain-transition',
	section: 'loom-fountain-section',
	synopsis: 'loom-fountain-synopsis',
	centered: 'loom-fountain-centered',
	lyrics: 'loom-fountain-lyrics',
	'page-break': 'loom-fountain-page-break',
};

/**
 * Finds `**bold**`/`*italic*`/`***bold+italic***`/`_underline_` spans and
 * returns mark decorations covering the WHOLE span, delimiters included —
 * unlike `renderInline` (fountain.ts), which strips them for the exported
 * page preview, this editor deliberately leaves the raw asterisks/
 * underscores visible (so what applies the formatting is never hidden), it
 * just paints the styling over them too.
 *
 * Escaped delimiters (`\*`, `\_`, `\\`) are masked to same-length
 * placeholders first — same technique as `renderInline` — so a real
 * backslash-escaped character can't be mistaken for a real delimiter while
 * every match index still lines up with the original, unmasked text.
 */
function scanEmphasis(text: string): { from: number; to: number; deco: Decoration }[] {
	const masked = text.replace(/\\[*_\\]/g, () => '');
	const claimed = new Uint8Array(masked.length);
	const claim = (from: number, to: number) => claimed.fill(1, from, to);
	const overlaps = (from: number, to: number) => claimed.subarray(from, to).includes(1);
	const spans: { from: number; to: number; deco: Decoration }[] = [];

	const passes: [RegExp, string][] = [
		[/\*\*\*([^*\n]+?)\*\*\*/g, 'loom-fountain-bold-italic'],
		[/\*\*([^*\n]+?)\*\*/g, 'loom-fountain-bold'],
		[/\*([^*\n]+?)\*/g, 'loom-fountain-italic'],
		[/_([^_\n]+?)_/g, 'loom-fountain-underline'],
	];
	for (const [re, cls] of passes) {
		for (const m of masked.matchAll(re)) {
			const from = m.index;
			const to = from + m[0].length;
			if (overlaps(from, to)) continue;
			claim(from, to);
			spans.push({ from, to, deco: Decoration.mark({ class: cls }) });
		}
	}
	return spans;
}

/** One name an `@[…]` mention can use: an entity's own, or an alias of it. */
export interface ScriptEntityOption {
	name: string;
	type: EntityType;
	path: string;
	/** The entity's own name, when `name` is an alias. */
	aliasOf?: string;
}

/** What goes between a mention's brackets — an alias keeps pointing at the
 *  entity's own name, which a rename rewrites. */
function mentionText(e: ScriptEntityOption): string {
	return e.aliasOf === undefined ? e.name : `${e.aliasOf}|${e.name}`;
}

/**
 * Finds `@[Name|Display]` inline entity links and returns their decorations —
 * deliberately the OPPOSITE of `scanEmphasis` above: raw-at-cursor, like
 * `markdown-field.tsx`'s wikilinks, not always-visible. When the selection
 * doesn't touch a link, the `@[`/`|Name`/`]` punctuation is hidden (kept as
 * `Decoration.replace({})`) and only `@Display` (or `@Name` with no
 * `|Display`) renders, marked as a click target; when the cursor IS on it,
 * every hide decoration is skipped and the raw `@[Name|Display]` shows
 * unstyled, exactly as typed.
 */
function scanEntityLinks(
	text: string,
	selection: EditorSelection,
	hasFocus: boolean,
	entityOptions: ScriptEntityOption[]
): { from: number; to: number; deco: Decoration }[] {
	const revealRaw = hasFocus;
	const touches = (from: number, to: number) => revealRaw && selection.ranges.some((r) => r.from <= to && r.to >= from);
	const byName = new Map<string, string>();
	for (const e of entityOptions) {
		const key = e.name.trim().toLowerCase();
		if (!byName.has(key)) byName.set(key, e.path);
	}
	const spans: { from: number; to: number; deco: Decoration }[] = [];
	for (const link of findEntityLinks(text)) {
		if (touches(link.from, link.to)) continue;
		const path = byName.get(link.name.toLowerCase());
		const attributes = path
			? { 'data-loom-fountain-entity': path, ...CLICK_TO_OPEN_ATTRS }
			: undefined;
		// The visible "@" (kept, not hidden) and the visible display text are
		// two separate mark ranges around the hidden `[`/`Name|`/`]` pieces.
		spans.push({ from: link.from, to: link.from + 1, deco: Decoration.mark({ class: 'loom-fountain-entity-link', attributes }) });
		spans.push({ from: link.from + 1, to: link.displayFrom, deco: Decoration.replace({}) });
		spans.push({ from: link.displayFrom, to: link.displayTo, deco: Decoration.mark({ class: 'loom-fountain-entity-link', attributes }) });
		spans.push({ from: link.displayTo, to: link.to, deco: Decoration.replace({}) });
	}
	return spans;
}

export interface FountainFieldHandle {
	/** Selects `[from, to)` and scrolls it into view — what the Script
	 *  view's search jumps to a match with, instead of a raw textarea's
	 *  `setSelectionRange`/`scrollTop`. */
	selectRange: (from: number, to: number) => void;
	/** Marks what a search found and brings it in sight; `null` takes the mark away. */
	showHit: (hit: { from: number; to: number } | null) => void;
	focus: () => void;
	/** The CURRENT live document text, read straight from the `EditorView`
	 *  rather than through React's own `text`/`value` state — for a caller
	 *  that just dispatched a document change THROUGH this handle (alt-text
	 *  cycling/drafting/accepting/deleting, all triggered from `AltTextModal`,
	 *  which never focuses this editor) and needs to `commit()` the result
	 *  immediately: `onChange` fires synchronously as part of that same
	 *  `dispatch`, but whether the CALLER's own React `text` state has
	 *  actually re-rendered by the time execution returns to it is not
	 *  something to rely on, and the write-on-blur path this editor normally
	 *  uses to persist typing never fires at all here, since nothing ever put
	 *  focus on it in the first place — a change applied this way that never
	 *  gets an explicit `commit()` sits in the live CM6 document only, lost
	 *  the moment the file is reloaded from disk. */
	getValue: () => string;
	/** The 0-based line nearest the top of the visible viewport — what the
	 *  Script/Pages mode switch reads to figure out "where was I" before
	 *  handing off to the other pane. */
	getTopLine: () => number;
	/** Scrolls (without selecting or focusing) so the given 0-based line
	 *  sits near the top — the other half of the Script/Pages scroll sync. */
	scrollToLine: (line: number) => void;
	/** Replaces the text currently between an alt-text span's markers (found
	 *  fresh from the live document by id) with `text` — the one thing a
	 *  caller building its own UI around alt-text (a right-click "jump to
	 *  this option" menu, "Add + activate") needs done, since only this
	 *  component holds the live `EditorView`. A no-op if the id no longer
	 *  resolves to a live span (the marker was deleted from under the caller). */
	replaceAltContent: (id: string, text: string) => void;
	/** Strips just the marker TOKENS of one comment/alt-text span (found fresh
	 *  from the live document by id), leaving the wrapped content untouched —
	 *  the document-side half of deleting a comment thread down to zero
	 *  replies: removing the sidecar entry alone left an ORPHANED marker pair
	 *  with no data behind it, which kept rendering as a live (and, with no
	 *  entries to check "all resolved" against, PERMANENTLY unresolved-tinted)
	 *  span even though the popover now showed nothing. A no-op if the id no
	 *  longer resolves to a live span. */
	removeAnnotationMarkers: (id: string) => void;
	/** Replaces the ENTIRE document with `newValue` and places the cursor at
	 *  `cursorLine` (0-based) — unconditionally, bypassing the focus-gated
	 *  external-value sync (not tagged `loom.externalSync`, so it fires
	 *  `onChange` like a real edit). For a caller that already knows exactly
	 *  what the body should show (Scene's "Paste branch group"): a disk round
	 *  trip would go through `sceneScriptText`, which strips trailing
	 *  whitespace and so erases the blank landing line before it can be used. */
	replaceBody: (newValue: string, cursorLine: number) => void;
}

/**
 * The rows of written branches (`embeddedBranchCards`). The text stays the
 * script's own: only a branch's `###`, `= branch:` and `>**Title**<` lines and
 * the choice's `= gather` are drawn over, each by a row of fields inside its
 * line, and `protectHidden` keeps the cursor out of them. What's written in a
 * branch is ordinary text. `eq` compares what's in the script, so a row that
 * didn't change keeps its element, with whatever is being typed in it.
 */
interface BranchActions {
	rename: (sectionId: string, title: string) => void;
	setName: (groupId: string, value: string) => void;
	remove: (sectionId: string) => void;
	add: (groupId: string) => void;
	/** Puts the cursor in the branch's text. */
	write: (sectionId: string) => void;
}

/** A row over a line of the text. CM6 puts it among the line's letters, where a
 *  block would split the line and add empty height around itself, so it's an
 *  inline box as wide as the line (styles.css). */
function branchRow(cls: string, display: 'inline-flex' | 'inline-block'): HTMLElement {
	const row = createDiv({ cls: `${cls} loom-fountain-branch-row-${display}` });
	row.contentEditable = 'false';
	return row;
}

/** A field in a branch's row: it changes the script when it's left. Enter leaves
 *  it for the branch's text, Escape too, without what was typed. */
function branchField(
	parent: HTMLElement,
	value: string,
	opts: { cls?: string; placeholder?: string; commit: () => void; done: () => void }
): HTMLInputElement {
	const input = parent.createEl('input', {
		type: 'text',
		cls: `loom-branch-input ${opts.cls ?? ''}`,
		placeholder: opts.placeholder,
		attr: { value },
	});
	input.addEventListener('blur', opts.commit);
	input.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter' && event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape') input.value = value;
		opts.done();
	});
	return input;
}

abstract class BranchRowWidget extends WidgetType {
	ignoreEvent(): boolean {
		return true;
	}
}

class BranchTitleRow extends BranchRowWidget {
	constructor(
		readonly sectionId: string,
		readonly title: string,
		readonly actions: BranchActions
	) {
		super();
	}
	eq(other: BranchTitleRow): boolean {
		return other.sectionId === this.sectionId && other.title === this.title;
	}
	toDOM(view: EditorView): HTMLElement {
		const row = branchRow('loom-fountain-branch-header-row loom-branch-label-row', 'inline-flex');
		row.createSpan({ cls: 'loom-branch-label loom-branch-label-section', text: '###' });
		const input = branchField(row, this.title, {
			cls: 'loom-branch-title-input',
			placeholder: t('view.script.branch.titlePlaceholder'),
			commit: () => {
				const title = input.value.trim();
				if (title !== '' && title !== this.title) this.actions.rename(this.sectionId, title);
				else input.value = this.title;
			},
			done: () => this.actions.write(this.sectionId),
		});
		input.dataset.loomBranch = this.sectionId;
		// The printed title below follows while it's typed.
		input.addEventListener('input', () => {
			const printed = Array.from(view.dom.querySelectorAll<HTMLElement>('[data-loom-branch-preview-for]')).find(
				(el) => el.dataset.loomBranchPreviewFor === this.sectionId
			);
			printed?.querySelector('.loom-branch-title-preview-bold')?.setText(`**${input.value}**`);
		});
		const remove = row.createEl('button', { cls: 'clickable-icon loom-paper-btn loom-danger', attr: { type: 'button' } });
		remove.setAttr('aria-label', t('view.script.branch.deleteBranchAria'));
		setIcon(remove, 'trash-2');
		remove.addEventListener('click', () => this.actions.remove(this.sectionId));
		return row;
	}
}

/** The name all branches of a choice share, in three fields, or in one if it
 *  isn't made of three parts. It's changed at the first branch, the others only
 *  show it: each has its own `= branch:` line with the same text. */
class BranchNameRow extends BranchRowWidget {
	constructor(
		readonly sectionId: string,
		readonly groupId: string,
		readonly isFirst: boolean,
		readonly actions: BranchActions
	) {
		super();
	}
	eq(other: BranchNameRow): boolean {
		return other.sectionId === this.sectionId && other.groupId === this.groupId && other.isFirst === this.isFirst;
	}
	toDOM(): HTMLElement {
		const row = branchRow('loom-fountain-branch-header-row loom-branch-label-row', 'inline-flex');
		row.createSpan({ cls: 'loom-branch-label loom-branch-label-synopsis', text: '= branch:' });
		const combo = row.createDiv({ cls: 'loom-branch-combo-row' });
		const named = decomposeBranchValue(this.groupId);
		const parts: [value: string, placeholder?: string][] = named
			? [
					[named.identifier, t('view.script.branch.identifierPlaceholder')],
					[named.subidentifier, t('view.script.branch.subidentifierPlaceholder')],
					[named.number, t('view.script.branch.numberPlaceholder')],
				]
			: [[this.groupId]];
		const commit = () => {
			const wanted = inputs.map((input, i) => input.value.trim() || parts[i][0]).join('-');
			if (wanted !== this.groupId) this.actions.setName(this.groupId, wanted);
			else inputs.forEach((input, i) => (input.value = parts[i][0]));
		};
		const inputs = parts.map(([value, placeholder], i) => {
			if (i > 0) combo.createSpan({ cls: 'loom-branch-combo-sep', text: '-' });
			const input = branchField(combo, value, { placeholder, commit, done: () => this.actions.write(this.sectionId) });
			input.disabled = !this.isFirst;
			return input;
		});
		return row;
	}
}

/** The `>**Title**<` line that prints: shown only, it follows the title field. */
class BranchPrintedTitle extends BranchRowWidget {
	constructor(
		readonly sectionId: string,
		readonly title: string
	) {
		super();
	}
	eq(other: BranchPrintedTitle): boolean {
		return other.sectionId === this.sectionId && other.title === this.title;
	}
	toDOM(): HTMLElement {
		const row = branchRow('loom-branch-title-preview', 'inline-block');
		row.dataset.loomBranchPreviewFor = this.sectionId;
		row.appendText('>');
		row.createSpan({ cls: 'loom-branch-title-preview-bold', text: `**${this.title}**` });
		row.appendText('<');
		return row;
	}
}

/** The end of a choice, with the button for one more branch: over its
 *  `= gather` line, or after its last line in a script that has none. */
class BranchEndRow extends BranchRowWidget {
	constructor(
		readonly groupId: string,
		readonly gather: boolean,
		readonly actions: BranchActions
	) {
		super();
	}
	eq(other: BranchEndRow): boolean {
		return other.groupId === this.groupId && other.gather === this.gather;
	}
	toDOM(): HTMLElement {
		const row = branchRow('loom-fountain-branch-gather-row', 'inline-block');
		if (this.gather) row.createSpan({ cls: 'loom-branch-gather-label', text: '= gather' });
		const add = row.createEl('button', { cls: 'clickable-icon loom-fountain-branch-add-btn', attr: { type: 'button' } });
		add.setAttr('aria-label', t('view.script.branch.addBranchAria'));
		setIcon(add, 'plus');
		add.addEventListener('click', () => this.actions.add(this.groupId));
		return row;
	}
}

/** Changes the text while a field in one of its rows may have the focus: a row
 *  that's drawn anew takes over its focus, cursor and unsaved text. */
function changeUnderFields(view: EditorView, change: TransactionSpec): void {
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

/** Applies `baseClass` (plus `-first`/`-last` boundary modifiers) as a line
 *  decoration across `[fromLine, toLine)` (0-based, exclusive) — the shared
 *  box-chrome primitive behind both the outer (whole group) and inner (one
 *  branch's own body) boxes. A no-op if the range is empty (a branch with no
 *  body typed yet). */
function pushBoxLines(
	state: EditorState,
	entries: { from: number; to: number; deco: Decoration }[],
	fromLine: number,
	toLine: number,
	baseClass: string
): void {
	const docLines = state.doc.lines;
	for (let ln = fromLine; ln < toLine && ln < docLines; ln++) {
		const docLine = state.doc.line(ln + 1);
		let cls = baseClass;
		if (ln === fromLine) cls += ` ${baseClass}-first`;
		if (ln === toLine - 1 || ln === docLines - 1) cls += ` ${baseClass}-last`;
		entries.push({ from: docLine.from, to: docLine.from, deco: Decoration.line({ class: cls }) });
	}
}

/** Hovering a suggestion shows the same highlight as picking it with the
 *  arrow keys (CM6's base-theme `[aria-selected]` colours). A theme
 *  extension, not styles.css, so it also reaches a list mounted on
 *  `document.body` (`escapeOverflowForTooltips`). */
const completionHover = EditorView.baseTheme({
	'&light .cm-tooltip-autocomplete ul li:hover': { background: '#17c', color: 'white' },
	'&dark .cm-tooltip-autocomplete ul li:hover': { background: '#347', color: 'white' },
});

export const FountainField = forwardRef(function FountainField(
	{
		value,
		placeholder,
		onChange,
		onBlur,
		characters,
		entityOptions,
		onOpenCharacter,
		onOpenLocation,
		onOpenAct,
		onOpenEntity,
		comments,
		altText,
		onCreateComment,
		onCreateAlt,
		onOpenComment,
		onCycleAlt,
		onOpenAltMenu,
		highlightedAnnotationId,
		ambientSuggestDismissMs,
		ambientExcludeEntityName,
		script,
		onPasteBranchGroup,
		branchClipboardAvailable,
		onCutBranchGroup,
		onCopyBranchGroup,
		embeddedBranchCards = false,
		onDeleteBranch,
		showAnnotationGutter = true,
		escapeOverflowForTooltips = false,
	}: {
		value: string;
		/** Shown while the text is empty. */
		placeholder?: string;
		/** `urgent` is `true` only for a transaction CM6's `history()` tags
		 *  `userEvent: 'undo'`/`'redo'`. A caller that debounces its disk write
		 *  (the Scene page's idle autosave) flushes those immediately: if the
		 *  user acted again before the debounce fired, that next action would
		 *  read the pre-undo state back from disk and revive what was undone.
		 *  Plain typing gets `urgent: false`. */
		onChange: (value: string, urgent: boolean) => void;
		/** Fires once, on losing focus — mirrors the old textarea's onBlur,
		 *  which is where `ensureSceneIds`/`syncScenes` actually run. */
		onBlur?: () => void;
		/** Existing character names — the character-cue autocomplete only
		 *  offers names that already exist (creating a brand new one is
		 *  still just typing it; the parser doesn't need it pre-declared). */
		characters: string[];
		/** Characters/factions/locations/items offered by the `@[` inline
		 *  entity-link autocomplete and resolved for click-to-navigate — unlike
		 *  `characters` above, an `@[...]` link never auto-creates, so only
		 *  entities that already exist are ever offered. */
		entityOptions?: ScriptEntityOption[];
		/** A character cue line was clicked. */
		onOpenCharacter?: (name: string) => void;
		/** A scene heading was clicked — passed the scene's `[[loom:…]]` id
		 *  so the caller can resolve it to the Scene note's own location
		 *  (sublocation-aware), rather than the raw heading text. */
		onOpenLocation?: (sceneLoomId: string) => void;
		/** A `#` act heading was clicked — passed the section's own
		 *  `[[loom:…]]` id (only ever present on level-1 sections). */
		onOpenAct?: (actLoomId: string) => void;
		/** An `@[...]` inline entity link was clicked — passed the resolved
		 *  entity's file path. */
		onOpenEntity?: (path: string) => void;
		/** Comment bodies keyed by marker id, from `useScriptNotes` — read
		 *  here only to know whether a comment's icon should show as resolved
		 *  or not; the actual text/editing lives in the caller's popover. */
		comments?: Record<string, CommentEntry[]>;
		/** Alt-text entries keyed by marker id — read here only to render the
		 *  gutter/margin icon and to look up an id's live span when cycling. */
		altText?: Record<string, AltTextEntry>;
		/** A new comment marker pair was just inserted around the (former)
		 *  selection — the caller persists the sidecar entry and, typically,
		 *  opens the popover to let the user type it immediately. */
		onCreateComment?: (id: string, selectedText: string) => void;
		/** A new alt-text marker pair was just inserted — the caller persists
		 *  a fresh `AltTextEntry` with the selected text as option 0. */
		onCreateAlt?: (id: string, selectedText: string) => void;
		/** A comment's gutter/margin icon was clicked — open its popover
		 *  anchored to the given screen rect. */
		onOpenComment?: (id: string, anchorRect: DOMRect) => void;
		/** An alt-text icon was LEFT-clicked (cycle) — the caller computes the
		 *  next option, persists the new `activeIndex`, and calls this
		 *  component's own `replaceAltContent` (via its ref) to apply it. */
		onCycleAlt?: (id: string) => void;
		/** An alt-text icon was RIGHT-clicked — the caller opens its own
		 *  option-picker window (`AltTextModal`, project.ts — a real Modal,
		 *  centered, no anchor point needed). */
		onOpenAltMenu?: (id: string) => void;
		/** A marker id a search match currently points at — its gutter icon
		 *  gets a highlight class without touching the document. */
		highlightedAnnotationId?: string | null;
		/** Ambient link suggester (link-suggest-cm6.ts) — always on. */
		ambientSuggestDismissMs?: number;
		/** This project's own current entity's name — suppresses ambient
		 *  suggestions offering to link it to itself. Only meaningful on a
		 *  Character/Faction/Location/Item's own embedded Script section;
		 *  the main Script view (no single "current entity") leaves it unset. */
		ambientExcludeEntityName?: string;
		/** The whole script this text is a part of, for the numbers a new
		 *  branch can't take. */
		script?: ParsedScript | null;
		/** A right-click landed on an EMPTY line and the caller's own
		 *  in-memory branch clipboard (`branchClipboardAvailable`) has
		 *  something in it — offers "Paste branch group", passed the 0-based
		 *  line clicked. The caller re-validates the line is STILL empty at
		 *  paste time (`pasteBranchGroup`, fountain.ts) rather than trusting
		 *  this snapshot, in case a concurrent edit landed in between. */
		onPasteBranchGroup?: (line: number) => void;
		/** Whether the caller's own branch clipboard currently holds a cut
		 *  decision point — gates whether "Paste branch group" is offered at
		 *  all. A plain boolean, not the clipboard's own content: this field
		 *  never needs to read what's IN it, only whether the menu item
		 *  should appear. */
		branchClipboardAvailable?: boolean;
		/** Fires when "Cut branch group" is chosen from the right-click menu on
		 *  a line inside an existing decision point (`embeddedBranchCards` on —
		 *  the group is resolved via `branchGroupAtLine`, below) — removes the
		 *  WHOLE decision point from the document and stashes it in the
		 *  caller's own in-memory branch clipboard. */
		onCutBranchGroup?: (groupId: string) => void;
		/** Fires when "Copy branch group" is chosen — same in-memory branch
		 *  clipboard as `onCutBranchGroup`, but the source stays in the
		 *  document untouched. A later "Paste branch group" of a copy that's
		 *  still present renumbers/re-ids the incoming block automatically
		 *  (`pasteBranchGroup`, fountain.ts) — pasting a cut (whose source is
		 *  already gone) always travels verbatim instead. */
		onCopyBranchGroup?: (groupId: string) => void;
		/** Draws a choice's `###`, `= branch:`, `>**Title**<` and `= gather`
		 *  lines as rows of fields (see `BranchActions`); what's written in a
		 *  branch stays ordinary text. Only a Scene page turns it on. */
		embeddedBranchCards?: boolean;
		/** A branch's own delete (trash) button — `removeBranchFromGroup`
		 *  (fountain.ts) through the caller's own confirm dialog. */
		onDeleteBranch?: (sectionId: string) => void;
		/** Whether to mount the right-side comment/alt-text gutter at all —
		 *  default `true` (every existing caller: the main Script view, the
		 *  Scene/Act pages). Meant for a caller that never wires up
		 *  `comments`/`altText`: the gutter would otherwise render as a
		 *  permanently empty column, and being CM6's own `gutter()`
		 *  extension, it still reserves real horizontal space for that
		 *  column regardless of whether any line ever has a marker,
		 *  narrowing `.cm-content`'s own available width on the side it
		 *  sits on (`side: 'after'`, i.e. the right) relative to a field
		 *  with no gutter at all. */
		showAnnotationGutter?: boolean;
		/** Mounts CM6's `tooltips({ parent: hostRef.current.doc.body })` — default `false`.
		 *  With CM6's default tooltip host, the character-cue autocomplete near
		 *  the bottom of a long scene extended the scroll container instead of
		 *  floating over it (Obsidian's leaf DOM applies CSS `contain`). Hosted
		 *  on `document.body`, CM6 measures real viewport space and flips a
		 *  popup upward on its own when there's no room below. */
		escapeOverflowForTooltips?: boolean;
	},
	ref: ForwardedRef<FountainFieldHandle>
) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const viewRef = useRef<EditorView | null>(null);
	// Live inputs flow through refs: the extensions/closures below are built
	// once at mount (see the empty-deps effect), same reasoning as
	// markdown-field.tsx.
	const onChangeRef = useRef(onChange);
	const onBlurRef = useRef(onBlur);
	const charactersRef = useRef(characters);
	const entityOptionsRef = useRef(entityOptions ?? []);
	const onOpenCharacterRef = useRef(onOpenCharacter);
	const onOpenLocationRef = useRef(onOpenLocation);
	const onOpenActRef = useRef(onOpenAct);
	const onOpenEntityRef = useRef(onOpenEntity);
	const commentsRef = useRef(comments ?? {});
	const altTextRef = useRef(altText ?? {});
	const onCreateCommentRef = useRef(onCreateComment);
	const onCreateAltRef = useRef(onCreateAlt);
	const onOpenCommentRef = useRef(onOpenComment);
	const onCycleAltRef = useRef(onCycleAlt);
	const onOpenAltMenuRef = useRef(onOpenAltMenu);
	const highlightedAnnotationIdRef = useRef(highlightedAnnotationId ?? null);
	const ambientDismissMsRef = useRef(ambientSuggestDismissMs ?? 0);
	const ambientExcludeNameRef = useRef(ambientExcludeEntityName);
	const scriptRef = useRef(script);
	const onPasteBranchGroupRef = useRef(onPasteBranchGroup);
	const branchClipboardAvailableRef = useRef(branchClipboardAvailable ?? false);
	const onCutBranchGroupRef = useRef(onCutBranchGroup);
	const onCopyBranchGroupRef = useRef(onCopyBranchGroup);
	const onDeleteBranchRef = useRef(onDeleteBranch);
	/** An external `value` change that arrived while this field was FOCUSED,
	 *  stashed until blur (the value-sync effect only applies while unfocused
	 *  and only re-runs when `value` changes again). Applied from the update
	 *  listener's blur branch. `null` = nothing pending. */
	const pendingExternalValueRef = useRef<string | null>(null);
	scriptRef.current = script;
	onPasteBranchGroupRef.current = onPasteBranchGroup;
	branchClipboardAvailableRef.current = branchClipboardAvailable ?? false;
	onCutBranchGroupRef.current = onCutBranchGroup;
	onCopyBranchGroupRef.current = onCopyBranchGroup;
	onDeleteBranchRef.current = onDeleteBranch;
	onChangeRef.current = onChange;
	onBlurRef.current = onBlur;
	charactersRef.current = characters;
	entityOptionsRef.current = entityOptions ?? [];
	onOpenCharacterRef.current = onOpenCharacter;
	onOpenLocationRef.current = onOpenLocation;
	onOpenActRef.current = onOpenAct;
	onOpenEntityRef.current = onOpenEntity;
	commentsRef.current = comments ?? {};
	altTextRef.current = altText ?? {};
	onCreateCommentRef.current = onCreateComment;
	onCreateAltRef.current = onCreateAlt;
	onOpenCommentRef.current = onOpenComment;
	onCycleAltRef.current = onCycleAlt;
	onOpenAltMenuRef.current = onOpenAltMenu;
	ambientDismissMsRef.current = ambientSuggestDismissMs ?? 0;
	ambientExcludeNameRef.current = ambientExcludeEntityName;
	highlightedAnnotationIdRef.current = highlightedAnnotationId ?? null;

	useImperativeHandle(ref, () => ({
		selectRange: (from, to) => {
			const view = viewRef.current;
			if (!view) return;
			view.focus();
			// `scrollIntoView: true` uses CM6's "nearest" strategy, which lands a
			// target below the viewport at the BOTTOM edge — every caller here
			// (nav-panel jump, search jump) wants the target visible near the
			// TOP instead, same as `scrollToLine` below.
			view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'start' }) });
		},
		showHit: (hit) => showHit(viewRef.current, hit),
		focus: () => viewRef.current?.focus(),
		getValue: () => viewRef.current?.state.doc.toString() ?? '',
		getTopLine: () => {
			const view = viewRef.current;
			if (!view) return 0;
			const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
			return view.state.doc.lineAt(block.from).number - 1;
		},
		scrollToLine: (line) => {
			const view = viewRef.current;
			if (!view) return;
			const clamped = Math.min(Math.max(line + 1, 1), view.state.doc.lines);
			const pos = view.state.doc.line(clamped).from;
			view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
		},
		replaceAltContent: (id, text) => {
			const view = viewRef.current;
			if (!view) return;
			const span = findAnnotationSpans(view.state.doc.toString()).find((s) => s.kind === 'alt' && s.id === id);
			if (!span) return;
			view.dispatch({ changes: { from: span.contentFrom, to: span.contentTo, insert: text } });
		},
		replaceBody: (newValue, cursorLine) => {
			const view = viewRef.current;
			if (!view) return;
			const lines = newValue.split('\n');
			const target = Math.min(Math.max(cursorLine, 0), lines.length - 1);
			let offset = 0;
			for (let i = 0; i < target; i++) offset += lines[i].length + 1;
			view.dispatch({
				changes: changesTo(view.state.doc.toString(), newValue),
				selection: { anchor: offset },
				filter: false,
			});
			view.focus();
		},
		removeAnnotationMarkers: (id) => {
			const view = viewRef.current;
			if (!view) return;
			const span = findAnnotationSpans(view.state.doc.toString()).find((s) => s.id === id);
			if (!span) return;
			view.dispatch({
				changes: [
					{ from: span.contentTo, to: span.to, insert: '' },
					{ from: span.from, to: span.contentFrom, insert: '' },
				],
				filter: false,
			});
		},
	}));

	useEffect(() => {
		if (!hostRef.current) return;

		/** A row was used: an edit of this text like any other. Deferred, since a
		 *  row also loses the focus while CM6 is redrawing it; once the field is
		 *  gone, the change is still handed on. */
		const editRow = (apply: (text: string) => string | null, then?: () => void) => {
			view.dom.win.setTimeout(() => {
				const current = view.state.doc.toString();
				const text = apply(current) ?? current;
				if (viewRef.current !== view) {
					if (text !== current) onChangeRef.current(text, true);
					return;
				}
				if (text !== current) changeUnderFields(view, { changes: changesTo(current, text), filter: false });
				then?.();
			}, 0);
		};

		/** Selects what's in a branch's title, or in the field `next` after it. */
		const pickField = (sectionId: string, next = 0) => {
			const inputs = Array.from(view.contentDOM.querySelectorAll<HTMLInputElement>('.loom-branch-input'));
			const title = inputs.findIndex((input) => input.dataset.loomBranch === sectionId);
			const input = title < 0 ? undefined : inputs[title + next];
			input?.focus();
			input?.select();
		};

		const branchActions: BranchActions = {
			// The printed title goes with it, so one undo takes both back.
			rename: (id, title) =>
				editRow((text) => {
					const renamed = renameSectionTitle(text, id, title);
					return renamed === null ? null : applyBranchLabels(renamed);
				}),
			setName: (group, value) => editRow((text) => setBranchTagValue(text, group, value)),
			remove: (id) => onDeleteBranchRef.current?.(id),
			add: (group) =>
				editRow(
					(text) => insertBranch(text, { afterGroupId: group }, { title: 'Untitled', branchValue: group }),
					() => {
						const added = branchGroupBounds(parseFountain(view.state.doc.toString()), group)?.branches.pop();
						if (added) pickField(added.loomId);
					}
				),
			write: (id) => {
				const heading = parseFountain(view.state.doc.toString()).sections.find((s) => s.loomId === id);
				if (heading) goToBranchText(view, heading.line);
			},
		};

		/** The rows and frames of every choice in the text (see `BranchActions`
		 *  above): the decorations, and the lines `replaced` by a row. The caller
		 *  drops every other decoration on those lines, since one
		 *  `Decoration.replace` can't hold another. */
		function buildBranchGroupDecorations(
			view: EditorView,
			parsed: ParsedScript
		): { decos: { from: number; to: number; deco: Decoration }[]; replaced: { from: number; to: number }[] } {
			const docLines = view.state.doc.lines;
			const lines = view.state.doc.toString().split(/\r?\n/);
			const decos: { from: number; to: number; deco: Decoration }[] = [];
			const replaced: { from: number; to: number }[] = [];
			const replaceLine = (line0: number, widget: WidgetType) => {
				if (line0 >= docLines) return;
				const docLine = view.state.doc.line(line0 + 1);
				decos.push({ from: docLine.from, to: docLine.to, deco: Decoration.replace({ widget }) });
				if (docLine.to > docLine.from) replaced.push({ from: docLine.from, to: docLine.to });
			};

			const seenGroups = new Set<string>();
			for (const sec of parsed.sections) {
				if (sec.branchGroup === null || seenGroups.has(sec.branchGroup)) continue;
				seenGroups.add(sec.branchGroup);
				const bounds = branchGroupBounds(parsed, sec.branchGroup);
				if (!bounds || bounds.branches.length === 0) continue;
				const groupId = sec.branchGroup;

				// Each sibling's own [startLine, endLine) — 0-based, exclusive —
				// up to its next sibling, or the group's own gather line/overall
				// end for the last one.
				const spans = bounds.branches.map((branchSection, i) => ({
					section: branchSection,
					startLine: branchSection.line,
					endLine:
						i + 1 < bounds.branches.length ? bounds.branches[i + 1].line : (bounds.gatherLine ?? bounds.end),
				}));

				// Outer box across the WHOLE group — every branch, the gather
				// line, all of it.
				pushBoxLines(view.state, decos, bounds.start, bounds.end, 'loom-fountain-branch-group-line');

				for (const { section: branchSection, startLine, endLine } of spans) {
					const isFirst = branchSection.loomId === bounds.branches[0].loomId;
					const tagLine = startLine + 1;

					replaceLine(
						startLine,
						new BranchTitleRow(branchSection.loomId, branchSection.text, branchActions)
					);
					replaceLine(
						tagLine,
						new BranchNameRow(branchSection.loomId, groupId, isFirst, branchActions)
					);

					// The printed title is the line right before the branch's
					// text, if it's there: a branch typed by hand has none
					// until its first save.
					const bodyStart = Math.min(branchLabelEndLine(lines, startLine), endLine);
					const labelLine = bodyStart - 1;
					const labelFound = labelLine > tagLine && /^>.*<$/.test(lines[labelLine]?.trim() ?? '');
					if (labelFound) {
						replaceLine(labelLine, new BranchPrintedTitle(branchSection.loomId, branchSection.text));
					}
					// Empty lines between the tag and the printed title go with
					// the next save (`collapseBranchBlankLines`, fountain.ts);
					// until then they're drawn thin. They stay ordinary lines:
					// hiding them would take a decoration over a line break.
					if (labelFound) {
						for (let ln = tagLine + 1; ln < labelLine; ln++) {
							if (ln >= docLines) break;
							const spacerLine = view.state.doc.line(ln + 1);
							decos.push({
								from: spacerLine.from,
								to: spacerLine.from,
								deco: Decoration.line({ class: 'loom-fountain-branch-spacer-line' }),
							});
						}
					}

					// The branch's own real prose body — box chrome only, the
					// text itself untouched, so native cut/copy/paste on it is
					// just ordinary CM6 editing.
					pushBoxLines(view.state, decos, bodyStart, endLine, 'loom-fountain-branch-body-line');
				}

				if (bounds.gatherLine !== null) {
					replaceLine(bounds.gatherLine, new BranchEndRow(groupId, true, branchActions));
				} else {
					// No gather to attach to (a hand-typed/imported script only —
					// every group created through the app has one from birth) —
					// append the "+" as its own row right after the last
					// branch's own last line instead.
					const lastSpan = spans[spans.length - 1];
					const lastLine = Math.max(lastSpan.endLine - 1, lastSpan.startLine);
					if (lastLine < docLines) {
						const lastDocLine = view.state.doc.line(lastLine + 1);
						decos.push({
							from: lastDocLine.to,
							to: lastDocLine.to,
							deco: Decoration.widget({ widget: new BranchEndRow(groupId, false, branchActions), side: 1 }),
						});
					}
				}
			}
			return { decos, replaced };
		}

		/** A scene/section's own raw line, decorated once per physical line a
		 *  merged multi-line element (dialogue can span several) actually
		 *  occupies — `element.line` is only the block's FIRST line. */
		function buildDecorations(view: EditorView): DecorationSet {
			const text = view.state.doc.toString();
			const parsed = parseFountain(text);
			const docLines = view.state.doc.lines;
			const entries: { from: number; to: number; deco: Decoration }[] = [];

			for (const element of parsed.elements) {
				// Sections get a level modifier class too (`-level-1/2/3`) so
				// "Follow theme text coloring" can map each depth to the
				// matching `--h1-color`/`--h2-color`/`--h3-color` the active
				// theme defines, instead of one flat color for every depth.
				const cls =
					element.type === 'section'
						? `${ELEMENT_CLASS[element.type]} loom-fountain-section-level-${element.level ?? 1}`
						: ELEMENT_CLASS[element.type];
				const span = element.type === 'dialogue' ? element.text.split('\n').length : 1;
				for (let i = 0; i < span; i++) {
					const lineNo = element.line + i + 1; // CM6 lines are 1-based
					if (lineNo > docLines) break;
					const docLine = view.state.doc.line(lineNo);
					if (cls) entries.push({ from: docLine.from, to: docLine.from, deco: Decoration.line({ class: cls }) });
				}

				// The hidden identity marker — never shown, on scene headings
				// (level-1 sections' loom id sits on their own `#` line, which
				// is a section element here too).
				let loomId: string | null = null;
				if (element.type === 'scene-heading' || element.type === 'section') {
					const docLine = view.state.doc.line(element.line + 1);
					loomId = readLoomId(docLine.text);
					const m = LOOM_ID_RE.exec(docLine.text);
					if (m) {
						const from = docLine.from + m.index;
						entries.push({ from, to: from + m[0].length, deco: Decoration.replace({}) });
					}
					// The forcing `.` in front of a prefix Fountain doesn't know
					// (ИНТ., НАТ.) is file syntax only; a bare forced heading keeps it.
					const dot = /^\s*\.(?!\.)/.exec(docLine.text);
					if (element.type === 'scene-heading' && dot && parseSceneHeading(docLine.text).intExt !== '') {
						const from = docLine.from + dot[0].length - 1;
						entries.push({ from, to: from + 1, deco: Decoration.replace({}) });
					}
				}

				// Character cues are Ctrl/Cmd-clickable — the whole line, not
				// just the name substring (extensions like `(V.O.)` and the `^`
				// dual marker make carving out just the name fragile for no
				// real benefit; the line IS the cue). Modifier-gated in
				// `openLinkOnMousedown`, since a plain click has to stay free
				// to place the caret on the ONLY line that is this cue.
				if (element.type === 'character' && onOpenCharacterRef.current) {
					const docLine = view.state.doc.line(element.line + 1);
					if (docLine.text.trim() !== '') {
						entries.push({
							from: docLine.from,
							to: docLine.to,
							deco: Decoration.mark({
								class: 'loom-fountain-char-link',
								attributes: { 'data-loom-fountain-char': element.text, ...CLICK_TO_OPEN_ATTRS },
							}),
						});
					}
				}

				// Scene headings resolve to the SCENE note's own location
				// field (sublocation-aware), not the raw heading text — a
				// heading's location segment doesn't map 1:1 to one entity.
				if (element.type === 'scene-heading' && loomId && onOpenLocationRef.current) {
					const docLine = view.state.doc.line(element.line + 1);
					entries.push({
						from: docLine.from,
						to: docLine.to,
						deco: Decoration.mark({
							class: 'loom-fountain-scene-link',
							attributes: { 'data-loom-fountain-scene': loomId, ...CLICK_TO_OPEN_ATTRS },
						}),
					});
				}

				// Only level-1 sections are Acts — a nested `##`/`###`
				// carries no act identity to open.
				if (element.type === 'section' && (element.level ?? 1) === 1 && loomId && onOpenActRef.current) {
					const docLine = view.state.doc.line(element.line + 1);
					entries.push({
						from: docLine.from,
						to: docLine.to,
						deco: Decoration.mark({
							class: 'loom-fountain-act-link',
							attributes: { 'data-loom-fountain-act': loomId, ...CLICK_TO_OPEN_ATTRS },
						}),
					});
				}
			}

			for (const span of scanEmphasis(text)) entries.push(span);
			for (const span of scanEntityLinks(text, view.state.selection, view.hasFocus, entityOptionsRef.current)) {
				entries.push(span);
			}

			entries.push(
				...annotationSpanDecorations(text, 'loom-fountain', commentsRef.current, highlightedAnnotationIdRef.current, false)
			);

			// Orphan prevention (fountain.ts `ORPHAN_WORDS`/`findOrphanPairs`,
			// shared with the Pages-preview renderer): glues a short word to
			// whatever follows it via `white-space: nowrap` on the pair, since
			// this editor can't insert a real non-breaking space into the
			// document the way the throwaway preview HTML can.
			for (const { from, to } of findOrphanPairs(text)) {
				entries.push({ from, to, deco: Decoration.mark({ class: 'loom-fountain-nowrap' }) });
			}

			let finalEntries = entries;
			if (embeddedBranchCards) {
				const { decos: branchDecos, replaced } = buildBranchGroupDecorations(view, parsed);
				// Drop EVERY entry on a line this pass fully replaces, zero-width
				// `Decoration.line` classes included: the widget is that line's
				// whole visual representation, and a leftover element class (e.g.
				// `loom-fountain-synopsis`) would fight the widget's own classes
				// for specificity. A zero-width point counts as inside
				// `[r.from, r.to)` when `r.from <= e.from < r.to`.
				const overlapsReplaced = (e: { from: number; to: number }) =>
					replaced.some((r) => (e.to === e.from ? e.from >= r.from && e.from < r.to : e.from < r.to && e.to > r.from));
				finalEntries = entries.filter((e) => !overlapsReplaced(e));
				finalEntries.push(...branchDecos);
			}

			finalEntries.sort((a, b) => a.from - b.from || a.to - b.to);
			return Decoration.set(
				finalEntries.map((e) => e.deco.range(e.from, e.to)),
				true
			);
		}

		const fountainDecorations = ViewPlugin.fromClass(
			class {
				decorations: DecorationSet;
				constructor(view: EditorView) {
					this.decorations = buildDecorations(view);
				}
				update(update: ViewUpdate) {
					// The loom id and the bold/italic/element-class passes stay
					// selection-independent (they never read `view.state.selection`),
					// but `scanEntityLinks` is deliberately raw-at-cursor, so a
					// selection/focus change can change what it hides — same
					// rebuild triggers as markdown-field.tsx. The annotation-span
					// mark also reads `highlightedAnnotationIdRef`, which a search
					// match can change with no document edit at all — same
					// `refreshAnnotations` effect the gutter's own `lineMarkerChange`
					// already watches for.
					if (
						update.docChanged ||
						update.selectionSet ||
						update.focusChanged ||
						update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshAnnotations)))
					) {
						this.decorations = buildDecorations(update.view);
					}
				}
			},
			{ decorations: (v) => v.decorations }
		);

		/** An existing character's name, offered while starting a line right
		 *  after a blank one (a real character-cue position) — the full known
		 *  list shows immediately on landing there (empty `trimmed`), same as
		 *  the INT./EXT. list above. Still gated on the line actually being a
		 *  cue position rather than "looks all-caps", so it doesn't pop up
		 *  over every new paragraph of ordinary action text (which also
		 *  always starts after a blank line). */
		const characterCompletion = (ctx: CompletionContext): CompletionResult | null => {
			const line = ctx.state.doc.lineAt(ctx.pos);
			const before = ctx.state.sliceDoc(line.from, ctx.pos);
			const trimmed = before.trim();
			if (trimmed.length > 24 || /^[.@>#=~!]/.test(before)) return null;
			const prevBlank = line.number <= 1 || ctx.state.doc.line(line.number - 1).text.trim() === '';
			if (!prevBlank) return null;
			const query = trimmed.toLowerCase();
			const options = charactersRef.current
				.filter((n) => n.toLowerCase().startsWith(query))
				.slice(0, 8)
				.map((name) => ({
					label: name.toUpperCase(),
					apply: (v: EditorView, _c: unknown, from: number, to: number) => {
						const label = name.toUpperCase();
						// Without an explicit `selection`, CM6 maps the OLD cursor
						// (sitting exactly at the insertion point) through the
						// change using its default assoc, which sticks it BEFORE
						// the inserted text rather than after — landing back at
						// the start of the line instead of where typing dialogue
						// should begin. A cue is followed immediately by its
						// dialogue, so the cursor goes to the START OF THE NEXT
						// LINE, not just past the name — adding one if this cue
						// is the last line in the document.
						const hasNextLine = line.number < v.state.doc.lines;
						const insert = hasNextLine ? label : `${label}\n`;
						v.dispatch({
							changes: { from: line.from, to, insert },
							selection: { anchor: line.from + insert.length + (hasNextLine ? 1 : 0) },
						});
					},
				}));
			if (options.length === 0) return null;
			return { from: line.from, options, filter: false };
		};

		/** An existing character/faction/location/item, offered while typing
		 *  inside an `@[` just opened by `entityBracketPairing` below. Never
		 *  offers to create — an unresolved name is just left as inert text,
		 *  same as an unrecognized wikilink target elsewhere in the app. */
		const entityLinkCompletion = (ctx: CompletionContext): CompletionResult | null => {
			const m = ctx.matchBefore(/@\[[^\]|]*/);
			if (!m) return null;
			const from = m.from + 2;
			const query = ctx.state.sliceDoc(from, ctx.pos).toLowerCase();
			const options = entityOptionsRef.current
				.filter((e) => e.name.toLowerCase().includes(query))
				.slice(0, 8)
				.map((e) => ({
					label: e.name,
					detail: entityLabel(e.type),
					apply: (v: EditorView, _c: unknown, _from: number, applyTo: number) => {
						const insert = mentionText(e);
						// Adds the closing `]` when it isn't there yet (`entityBracketPairing`
						// pairs it, but not every way of typing `@[` goes through it).
						const closed = v.state.sliceDoc(applyTo, applyTo + 1) === ']';
						v.dispatch({
							changes: { from, to: applyTo, insert: closed ? insert : `${insert}]` },
							// Past the closing `]`, not just past the name — accepting a
							// suggestion means "done with this link", ready to keep
							// typing ordinary prose right after it.
							selection: { anchor: from + insert.length + 1 },
						});
					},
				}));
			if (options.length === 0) return null;
			return { from, options, filter: false };
		};

		/** Enter/Tab inside `@[`: accepts the highlighted suggestion, or the first
		 *  one when none is highlighted. The list opens with nothing selected
		 *  (`selectOnOpen: false`, so Enter on an empty cue line still makes a
		 *  newline), and CM6's own accept also ignores a press within 75ms of
		 *  the list updating — both made Enter after typing a name do nothing. */
		const acceptEntityLink = (v: EditorView): boolean => {
			if (completionStatus(v.state) !== 'active') return false;
			const head = v.state.selection.main.head;
			const line = v.state.doc.lineAt(head);
			if (!/@\[[^\]|]*$/.test(v.state.sliceDoc(line.from, head))) return false;
			const option = currentCompletions(v.state)[selectedCompletionIndex(v.state) ?? 0];
			if (typeof option?.apply !== 'function') return false;
			option.apply(v, option, head, head);
			return true;
		};

		/** A landing spot for `characterCompletion` to offer its FULL list on,
		 *  before anything's typed: an empty line right after a blank one (or
		 *  the document's first line). Doc changes only need checking on the
		 *  cursor's own line, but a same-line selection move (arrow keys, a
		 *  click) needs it too — CM6's built-in "activate on typing" never
		 *  fires for either, since neither types a character. */
		const emptyCueLine = (state: EditorState): boolean => {
			const pos = state.selection.main.head;
			const line = state.doc.lineAt(pos);
			if (line.text.trim() !== '') return false;
			return line.number <= 1 || state.doc.line(line.number - 1).text.trim() === '';
		};

		/** Opens the page a click is on the link of, if it's on one. */
		const linkAt = (event: MouseEvent): (() => void) | null => {
			for (const [kind, open] of [
				['char', onOpenCharacterRef.current],
				['scene', onOpenLocationRef.current],
				['act', onOpenActRef.current],
				['entity', onOpenEntityRef.current],
			] as const) {
				const attr = `data-loom-fountain-${kind}`;
				const value = (event.target as Element).closest(`[${attr}]`)?.getAttribute(attr);
				if (value && open) return () => open(value);
			}
			return null;
		};

		const openLinkOnMousedown = (event: MouseEvent): boolean => {
			if (event.button !== 0) return false;
			// Ctrl/Cmd-gated, unlike markdown-field.tsx's plain-click wikilinks —
			// there, the rendered link is only ever a SHORT span with ordinary
			// editable text around it on the same line, so clicking just past it
			// still places a cursor normally. A character cue or an act's `#`
			// line is marked end-to-end (see the comment below on why it can't be
			// carved down to just the name), so a plain click ANYWHERE on that
			// line's actual text had no way to fall through to the default
			// caret-placement behavior — every click meant to edit the name
			// instead navigated away (and, since `preventDefault` also blocks the
			// browser from moving native selection, a follow-up arrow-key press
			// then moved relative to wherever the caret silently still was,
			// reading as "arrow keys skip this line").
			if (!(event.ctrlKey || event.metaKey)) return false;
			const open = linkAt(event);
			if (!open) return false;
			event.preventDefault();
			open();
			return true;
		};

		const insertAnnotation = (view: EditorView, kind: 'comment' | 'alt', from: number, to: number) => {
			const { id, selectedText } = insertMarkerPair(view, kind, from, to);
			if (kind === 'comment') onCreateCommentRef.current?.(id, selectedText);
			else onCreateAltRef.current?.(id, selectedText);
		};

		/** Reads the real OS clipboard — the one thing genuinely new here:
		 *  nothing else in this codebase touches `navigator.clipboard` (the
		 *  "branch clipboard", branch-clipboard.ts, is a separate in-memory,
		 *  plugin-only mechanism for moving a whole decision point, kept
		 *  deliberately off the OS clipboard). Returns `null` on an empty
		 *  clipboard (silently — an empty native paste is a no-op, not an
		 *  error) or a genuine read failure (permission denied — surfaced
		 *  with a Notice, since that's not something the user can fix by
		 *  just trying again). */
		const readClipboardText = async (): Promise<string | null> => {
			try {
				const text = await navigator.clipboard.readText();
				return text.length > 0 ? text : null;
			} catch {
				new Notice(t('view.script.contextMenu.clipboardReadFailed'));
				return null;
			}
		};

		/** Writes to the real OS clipboard, surfacing a Notice on failure
		 *  (mirrors `readClipboardText` above) rather than a silent no-op —
		 *  a failed Cut/Copy with no feedback would look like it worked. */
		const writeClipboardText = async (text: string): Promise<void> => {
			try {
				await navigator.clipboard.writeText(text);
			} catch {
				new Notice(t('view.script.contextMenu.clipboardWriteFailed'));
			}
		};

		/** Shared eligibility check behind "Create branch"/"Paste branch
		 *  group" — a bare caret on a blank line not already inside a
		 *  decision point. Used by both `openContextMenu` (below) and the
		 *  `paste` DOM event interception further down, so a cut-or-copied
		 *  branch group can be pasted either through the right-click menu OR
		 *  a plain Ctrl/Cmd+V, with the identical rule for where it's
		 *  allowed to land. */
		const branchSlotEligibleAt = (view: EditorView, line0: number): boolean => {
			const doc = view.state.doc;
			const isEmptyLine = doc.line(line0 + 1).text.trim() === '';
			if (!isEmptyLine) return false;
			const parsed = parseFountain(doc.toString());
			return branchGroupAtLine(parsed, line0) === null;
		};

		/** The ONE contextmenu handler for this editor, replacing Electron's
		 *  native menu — Open page (a link's Ctrl/Cmd+click, for a finger),
		 *  Cut/Copy/Paste, Comment/Alternative text, Create branch/Paste
		 *  branch group, in that order. Every item is always
		 *  present, enabled or disabled by context, so the menu never changes
		 *  shape. The click is resolved with `posAtCoords(…, false)`: a precise
		 *  lookup returns `null` for a line outside CM6's rendered viewport
		 *  (the first/last visible line), and returning `false` there would let
		 *  the native menu show through. */
		const openContextMenu = (view: EditorView, event: MouseEvent): boolean => {
			event.preventDefault();
			event.stopPropagation();
			const sel = view.state.selection.main;
			const hasSelection = !sel.empty;
			const doc = view.state.doc;
			const pos = hasSelection
				? sel.head
				: (view.posAtCoords({ x: event.clientX, y: event.clientY }, false) ?? doc.length);
			const line0 = doc.lineAt(pos).number - 1;
			// A branch's own PROSE BODY is real, unreplaced document text
			// (`embeddedBranchCards`'s own doc comment) — a right-click landing
			// there reaches this handler exactly like any other line, so
			// "Cut/Copy branch group" has to be derived from WHERE the click
			// landed rather than an explicit prop: whichever group (if any)
			// the click/selection's own line currently sits inside.
			const branchGroupId = embeddedBranchCards ? branchGroupAtLine(parseFountain(doc.toString()), line0) : null;

			// A selection that partially crosses an existing marked span
			// (nesting fully inside or sitting fully outside one is fine)
			// can't host a NEW comment/alt-text span — surfaced once, right
			// when the menu opens, same as before this menu was unified.
			const spans = hasSelection ? findAnnotationSpans(doc.toString()) : [];
			const overlapsSpan = hasSelection && spans.some((s) => partiallyOverlaps(sel.from, sel.to, s.from, s.to));
			if (overlapsSpan) new Notice(t('view.script.overlapNotice.create'));

			// Create branch / Paste branch group share the identical
			// eligibility (a bare caret on a blank line not already inside
			// a decision point). A right-click on a branch's own metadata
			// lines (heading/tag/preview/gather) never reaches this handler
			// at all — those are widget-replaced content, intercepted by the
			// widget's own DOM — but a right-click inside its real, unreplaced
			// PROSE BODY does, which is exactly what `branchGroupAtLine`
			// guards against here (that's a Cut/Copy-branch-group click, per
			// `branchGroupId` above, not a Create/Paste one). A disabled item
			// explains why with the one shared reason rather than each
			// re-deriving its own text.
			const branchSlotEligible = !hasSelection && branchSlotEligibleAt(view, line0);
			const branchSlotSuffix = branchSlotEligible ? '' : ` ${t('view.script.contextMenu.branchSlotDisabledReason')}`;

			// Obsidian's own `.menu-item.is-disabled` colors both text and
			// icon with `--text-faint` (confirmed against the extracted
			// app.css) — legible on Obsidian's own chrome, but reads as
			// barely dimmed against some themes' menu background, reported
			// directly against this menu. `MenuItem.dom` is a stable
			// (undocumented) internal — every `MenuItem` is built with
			// `this.dom = createDiv('menu-item tappable')` — used here only
			// to add one scoped class (styles.css) so a disabled item in
			// THIS menu specifically reads clearly paler, without touching
			// Obsidian's own menu styling everywhere else.
			const addMenuItem = (
				m: Menu,
				opts: { title: string; icon: string; disabled: boolean; onClick: () => void | Promise<void> }
			) => {
				m.addItem((item) => {
					item.setTitle(opts.title).setIcon(opts.icon).setDisabled(opts.disabled).onClick(opts.onClick);
					if (opts.disabled) {
						(item as unknown as { dom?: HTMLElement }).dom?.addClass('loom-fountain-menu-item-dim');
					}
				});
			};

			const menu = new Menu();

			const openLink = linkAt(event);
			addMenuItem(menu, {
				title: t('view.entity.common.openPage'),
				icon: 'square-arrow-out-up-right',
				disabled: !openLink,
				onClick: () => openLink?.(),
			});

			menu.addSeparator();

			addMenuItem(menu, {
				title: branchGroupId ? t('view.script.contextMenu.cutBranchGroup') : t('view.script.contextMenu.cut'),
				icon: 'scissors',
				disabled: branchGroupId ? !onCutBranchGroupRef.current : !hasSelection,
				onClick: branchGroupId
					? () => onCutBranchGroupRef.current?.(branchGroupId)
					: async () => {
							await writeClipboardText(view.state.sliceDoc(sel.from, sel.to));
							view.dispatch({ changes: { from: sel.from, to: sel.to } });
							view.focus();
						},
			});
			addMenuItem(menu, {
				title: branchGroupId ? t('view.script.contextMenu.copyBranchGroup') : t('view.script.contextMenu.copy'),
				icon: 'copy',
				disabled: branchGroupId ? !onCopyBranchGroupRef.current : !hasSelection,
				onClick: branchGroupId
					? () => onCopyBranchGroupRef.current?.(branchGroupId)
					: async () => {
							await writeClipboardText(view.state.sliceDoc(sel.from, sel.to));
						},
			});
			addMenuItem(menu, {
				title: t('view.script.contextMenu.paste'),
				icon: 'clipboard-paste',
				disabled: false,
				onClick: async () => {
					const text = await readClipboardText();
					if (text === null) return;
					const target = view.state.selection.main;
					view.dispatch({
						changes: { from: target.from, to: target.to, insert: text },
						selection: { anchor: target.from + text.length },
					});
					view.focus();
				},
			});
			addMenuItem(menu, {
				title: t('view.script.contextMenu.pasteBranchGroup') + branchSlotSuffix,
				icon: 'clipboard-paste',
				disabled: !branchSlotEligible || !branchClipboardAvailableRef.current || !onPasteBranchGroupRef.current,
				// The caller (`handlePasteBranchGroupInScene`, entity-view.tsx)
				// resyncs this field via `replaceBody` once its write lands,
				// bypassing the focus-gated sync — Obsidian's menu items never
				// blur the editor.
				onClick: () => onPasteBranchGroupRef.current?.(line0),
			});

			menu.addSeparator();

			addMenuItem(menu, {
				title: t('view.script.contextMenu.comment'),
				icon: 'message-square',
				disabled: !hasSelection || overlapsSpan,
				onClick: () => insertAnnotation(view, 'comment', sel.from, sel.to),
			});
			addMenuItem(menu, {
				title: t('view.script.contextMenu.altText'),
				icon: 'arrow-right-left',
				disabled: !hasSelection || overlapsSpan,
				onClick: () => insertAnnotation(view, 'alt', sel.from, sel.to),
			});

			menu.addSeparator();

			addMenuItem(menu, {
				title: t('view.script.contextMenu.createBranch') + branchSlotSuffix,
				icon: 'git-branch-plus',
				disabled: !branchSlotEligible || !embeddedBranchCards,
				onClick: () =>
					openBranchCard(view, pos, (key) =>
						nextComboNumber(scriptRef.current ?? parseFountain(view.state.doc.toString()), key)
					),
			});

			menu.showAtMouseEvent(event);
			return true;
		};

		/** A plain Ctrl/Cmd+V (native `paste` event) redirects to "Paste
		 *  branch group" when there's one to paste AND the caret sits
		 *  somewhere it could actually land (`branchSlotEligibleAt`, shared
		 *  with the right-click menu item above) — so a cut-or-copied
		 *  decision point can be pasted the ordinary keyboard way, not just
		 *  through the menu. Deliberately takes over the WHOLE paste in that
		 *  case, never falling through to also insert the OS clipboard's own
		 *  text: the two clipboards are separate (branch-clipboard.ts's own
		 *  doc comment), and there's no sane way to do both against the same
		 *  single caret position. Every other case (no branch clipboard, a
		 *  real selection, an ineligible line) returns `false` and lets CM6's
		 *  own default paste handling run exactly as before. */
		const handleBranchPasteShortcut = (view: EditorView, event: ClipboardEvent): boolean => {
			if (!onPasteBranchGroupRef.current || !branchClipboardAvailableRef.current) return false;
			const sel = view.state.selection.main;
			if (!sel.empty) return false;
			const line0 = view.state.doc.lineAt(sel.head).number - 1;
			if (!branchSlotEligibleAt(view, line0)) return false;
			event.preventDefault();
			onPasteBranchGroupRef.current(line0);
			return true;
		};

		const annotationGutter = makeAnnotationGutter('loom-fountain', {
			comments: () => commentsRef.current,
			highlightedId: () => highlightedAnnotationIdRef.current,
			onOpenComment: (id, rect) => onOpenCommentRef.current?.(id, rect),
			onAltClick: (_view, id) => onCycleAltRef.current?.(id),
			onOpenAltMenu: (id) => onOpenAltMenuRef.current?.(id),
		});

		// Typing `@` opens the pair immediately (like `[[` does for wikilinks
		// in markdown-field.tsx), inserting `@[]` with the cursor between the
		// brackets — EXCEPT at a forced-character-cue-eligible position
		// (start of a blank-gated line, e.g. `@JOHN`), where a bare `@` must
		// stay exactly what's typed so Fountain's own convention still works.
		const entityBracketPairing = EditorView.inputHandler.of((v, from, to, text) => {
			if (text === '@' && from === to) {
				const line = v.state.doc.lineAt(from);
				const before = v.state.sliceDoc(line.from, from).trim();
				const prevBlank = line.number <= 1 || v.state.doc.line(line.number - 1).text.trim() === '';
				const isForcedCuePosition = before === '' && prevBlank;
				if (!isForcedCuePosition && v.state.sliceDoc(from, from + 1) !== '[') {
					v.dispatch({ changes: { from, to, insert: '@[]' }, selection: { anchor: from + 2 } });
					startCompletion(v);
					return true;
				}
			}
			if (text === '[' && from === to) {
				// `[` right after an auto-paired `@[]` — already there, step over nothing.
				if (v.state.sliceDoc(from - 2, from) === '@[' && v.state.sliceDoc(from, from + 1) === ']') return true;
				// `[` after a bare `@` (a line start, where `@` alone stays a forced
				// cue): pair it now that it's a link.
				if (v.state.sliceDoc(from - 1, from) === '@') {
					v.dispatch({ changes: { from, to, insert: '[]' }, selection: { anchor: from + 1 } });
					startCompletion(v);
					return true;
				}
			}
			if (text === ']' && from === to && v.state.sliceDoc(from, from + 1) === ']') {
				v.dispatch({ selection: { anchor: from + 1 } });
				return true;
			}
			return false;
		});

		/** Typing `:` completing a bare `= branch:` line directly beneath an
		 *  untagged section heading — the "last evidence" that the user just
		 *  hand-typed a branch into existence, an alternative to the
		 *  right-click "Create new branch" menu item that needs no menu at
		 *  all. `promoteTypedBranch` (fountain.ts) does the actual text
		 *  transform, in memory, no disk write — this has to land as ONE
		 *  synchronous CM6 transaction, not a round-trip through React state/
		 *  `mutateScriptBufferAndFlush` the way every OTHER branch mutation in
		 *  this codebase works: this fires while the field is still focused
		 *  (the user is mid-keystroke), and the external-value-sync effect
		 *  further down only ever applies a changed `value` prop while
		 *  UNFOCUSED (its own `pendingExternalValueRef` stash notwithstanding
		 *  — that only closes the gap until the NEXT blur, not "instantly") —
		 *  a change routed through React would sit invisible in the live
		 *  buffer until then, defeating "the instant `:` is typed."
		 *  Everything here reads/simulates against `v.state`, the state
		 *  BEFORE this pending keystroke lands (same convention
		 *  `entityBracketPairing` above already uses), never the actual
		 *  post-insertion document — there isn't one yet at this point. */
		const branchAutoCreate = EditorView.inputHandler.of((v, from, to, text) => {
			if (text !== ':' || from !== to) return false;
			const line = v.state.doc.lineAt(from);
			const resultingLine = `${v.state.sliceDoc(line.from, from)}:${v.state.sliceDoc(from, line.to)}`;
			// Same shape/tolerance as `BRANCH_TAG_RE` above (whitespace around
			// `=`, case-insensitive "branch"), just requiring an EMPTY tail
			// instead of `BRANCH_TAG_RE`'s own required non-empty one — this
			// bare shape is exactly what a real, already-tagged `= branch:`
			// line looks like BEFORE it has a value yet.
			if (!/^=\s*branch:\s*$/i.test(resultingLine.trim()) || line.number <= 1) return false;
			const headingLine0 = line.number - 2; // 0-based — the line directly above this one
			const headingLine = v.state.doc.line(headingLine0 + 1);
			const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(headingLine.text);
			if (!headingMatch) return false;
			// Confirm the heading is a genuine, untagged Fountain section —
			// `parseFountain` is what actually knows the grammar (a raw regex
			// match alone can't tell a real section from incidental text that
			// happens to start with `#`s), and confirms it isn't ALREADY part
			// of some other group (defensive; shouldn't be reachable in
			// ordinary typing, since a tagged section's `= branch:` line
			// already holds a real value, not this bare trigger shape).
			const parsed = parseFountain(v.state.doc.toString());
			const sec = parsed.sections.find((s) => s.line === headingLine0);
			if (!sec || sec.loomId !== null || sec.branchGroup !== null) return false;
			const fullTextAfter = `${v.state.sliceDoc(0, from)}:${v.state.sliceDoc(to)}`;
			const result = promoteTypedBranch(fullTextAfter, headingLine0, headingMatch[1].length, headingMatch[2]);
			if (!result) return false;
			v.dispatch({ changes: changesTo(v.state.doc.toString(), result.text), filter: false });
			v.dom.win.setTimeout(() => pickField(result.id, 1), 0);
			return true;
		});

		// Ambient link suggester (link-suggest-cm6.ts) — no caching here (unlike
		// markdown-field.tsx): `entityOptions` isn't memoized by its one real
		// caller (script-view.tsx builds it fresh every render), so a cache
		// keyed on reference identity would falsely invalidate constantly.
		// Rebuilding a plain Map from a project's own cast/location/item list
		// (realistically dozens to low hundreds of entries) on each ~150ms
		// debounced trigger is cheap enough to not need caching at all.
		const linkSuggestExt = buildLinkSuggestExtension({
			getCorpus: () => {
				const map = new Map<string, LinkSuggestEntry>();
				const exclude = ambientExcludeNameRef.current;
				for (const opt of entityOptionsRef.current) {
					if (exclude !== undefined && opt.name === exclude) continue;
					const key = opt.name.toLowerCase();
					if (!map.has(key)) map.set(key, { insert: `@[${mentionText(opt)}]`, displayLabel: opt.name });
				}
				return map;
			},
			getDismissMs: () => ambientDismissMsRef.current,
			maxPhraseWords: 5,
			isInsideOpenMarker: isInsideEntityLinkOpen,
			overlapsClosedLink: overlapsClosedEntityLink,
			shouldSkipLine: looksLikeNonProseLine,
			pillClass: 'loom-link-suggest-pill',
			ariaLabel: (entry) => t('common.linkSuggestAccept', { insert: entry.displayLabel }),
		});

		const view = new EditorView({
			parent: hostRef.current,
			state: EditorState.create({
				doc: value,
				extensions: [
					history(),
					EditorView.lineWrapping,
					...(placeholder ? [cmPlaceholder(placeholder)] : []),
					scrollWithinEditor,
					searchHit,
					fountainDecorations,
					...(showAnnotationGutter ? [annotationGutter] : []),
					...(escapeOverflowForTooltips ? [tooltips({ parent: hostRef.current.doc.body })] : []),
					commentHandles(),
					protectHidden((doc) => [...hiddenMarks(doc), ...(embeddedBranchCards ? hiddenRows(doc) : [])]),
					linkSuggestExt,
					entityBracketPairing,
					...(embeddedBranchCards ? [branchAutoCreate, branchCards] : []),
					completionHover,
					autocompletion({
						override: [characterCompletion, entityLinkCompletion],
						icons: false,
						// Nothing selected on open: Enter on an empty cue-eligible line
						// then falls through `acceptCompletion` to a plain newline;
						// it only accepts an option the user has moved to.
						selectOnOpen: false,
					}),
					keymap.of([
						{ key: 'Enter', run: acceptEntityLink },
						{ key: 'Tab', run: acceptEntityLink },
						...completionKeymap,
						...historyKeymap,
						...defaultKeymap,
						indentWithTab,
					]),
					EditorView.updateListener.of((update) => {
						// Excludes the external-value-sync's own dispatch
						// (`userEvent: 'loom.externalSync'`) — it isn't an edit.
						if (update.docChanged && !update.transactions.some((tr) => tr.isUserEvent('loom.externalSync'))) {
							const urgent = update.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'));
							onChangeRef.current(update.state.doc.toString(), urgent);
						}
						if (update.focusChanged && !update.view.hasFocus) {
							onBlurRef.current?.();
							// Apply a stashed external change now that it's actually
							// safe to — a real content change, so it can't be done
							// synchronously from inside this same update listener
							// (CM6 throws "Calls to EditorView.update are not allowed
							// while an update is in progress" for a nested dispatch);
							// deferred a genuine macrotask out, same reasoning as
							// `onAnyScroll`'s own `setTimeout` further down this
							// file. `viewRef.current !== view` guards against the
							// field having unmounted by the time this fires.
							if (pendingExternalValueRef.current !== null) {
								const blurredView = update.view;
								blurredView.dom.win.setTimeout(() => {
									if (viewRef.current !== blurredView) return;
									const pending = pendingExternalValueRef.current;
									if (pending === null) return;
									pendingExternalValueRef.current = null;
									const current = blurredView.state.doc.toString();
									if (current !== pending) {
										blurredView.dispatch({
											changes: changesTo(current, pending),
											filter: false,
											userEvent: 'loom.externalSync',
										});
									}
								}, 0);
							}
						}
						// A bare `selectionSet` also fires for Up/Down-arrow motion
						// ("select", vs. a click's "select.pointer"); opening the list
						// there would make the next arrow press navigate the popup
						// instead of the cursor. Only a click or typing opens it.
						if (
							update.view.hasFocus &&
							emptyCueLine(update.state) &&
							(update.docChanged || update.transactions.some((tr) => tr.isUserEvent('select.pointer')))
						) {
							startCompletion(update.view);
						}
					}),
					EditorView.domEventHandlers({
						mousedown: openLinkOnMousedown,
						contextmenu: (event, cmView) => openContextMenu(cmView, event),
					paste: (event, cmView) => handleBranchPasteShortcut(cmView, event),
					}),
				],
			}),
		});
		viewRef.current = view;
		return () => {
			// Explicit, rather than relying on `destroy()`'s native blur: a
			// caller that commits only on blur must still flush on unmount.
			if (view.hasFocus) onBlurRef.current?.();
			view.destroy();
			viewRef.current = null;
		};
	}, []);

	// External value changes (loaded from disk, `ensureSceneIds`/`syncScenes`
	// rewrites, another open pane's edit to this scene via the shared script
	// buffer) apply only while unfocused, so a live edit's cursor is never
	// disturbed by our own echo. While focused, a different `value` is stashed
	// in `pendingExternalValueRef` and applied on blur (update listener).
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const current = view.state.doc.toString();
		// Cleared once the text has caught up: a stale one would undo on leaving
		// the field what was typed since.
		pendingExternalValueRef.current = view.hasFocus && current !== value ? value : null;
		if (view.hasFocus || current === value) return;
		// Tagged so the update listener doesn't take it for typing and write it
		// back as if it was.
		changeUnderFields(view, { changes: changesTo(current, value), filter: false, userEvent: 'loom.externalSync' });
	}, [value]);

	// A comment's resolved state (or an alt-text's option list, or which id a
	// search match currently highlights) can change from the caller's own
	// popover/search pass without any document edit — the gutter's icon
	// still needs to redraw, so a no-op transaction carrying
	// `refreshAnnotations` nudges it (see the gutter's own `lineMarkerChange`,
	// inside the mount effect).
	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({ effects: refreshAnnotations.of(null) });
	}, [comments, altText, highlightedAnnotationId]);

	return <div className="loom-fountain-field" ref={hostRef} />;
});
