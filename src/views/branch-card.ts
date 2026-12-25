import { EditorState, Extension, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { setIcon } from 'obsidian';
import { branchComboKey, branchLabelEndLine, branchRowRuns, insertBranch } from '../fountain';
import { t } from '../i18n';
import { HiddenText, changesTo } from './annotation-cm6';

/**
 * Branches in the script's editor: the card for one that isn't written yet, and
 * what keeps the lines under a written one whole (its rows are drawn by
 * fountain-field.tsx).
 */

class CardWidget extends WidgetType {
	constructor(readonly card: HTMLElement) {
		super();
	}
	eq(other: CardWidget): boolean {
		return other.card === this.card;
	}
	toDOM(): HTMLElement {
		return this.card;
	}
	ignoreEvent(): boolean {
		return true;
	}
}

const setCard = StateEffect.define<{ pos: number; widget: CardWidget } | null>();

/** The open card, standing in the text below the line at `pos`. The position is
 *  kept apart from the decoration, which would go with its line. */
const branchCard = StateField.define<{ pos: number; widget: CardWidget } | null>({
	create: () => null,
	update(open, tr) {
		for (const effect of tr.effects) if (effect.is(setCard)) return effect.value;
		return open && tr.docChanged ? { ...open, pos: tr.newDoc.lineAt(tr.changes.mapPos(open.pos)).to } : open;
	},
	provide: (field) =>
		EditorView.decorations.from(field, (open) =>
			open
				? Decoration.set(Decoration.widget({ widget: open.widget, block: true, side: 1 }).range(open.pos))
				: Decoration.none
		),
});

/**
 * Opens the card below the line at `pos`; an open one moves there with what's
 * typed in it. Nothing is written before Create. Escape and ✕ drop it, a click
 * elsewhere only while it's empty.
 */
export function openBranchCard(view: EditorView, pos: number, nextNumber: (comboKey: string) => string): void {
	const at = view.state.doc.lineAt(pos).to;
	const open = view.state.field(branchCard);
	const widget = open?.widget ?? new CardWidget(buildCard(view, nextNumber));
	view.dispatch({ effects: setCard.of({ pos: at, widget }) });
	view.dom.win.setTimeout(() => widget.card.querySelector('input')?.focus(), 0);
}

function buildCard(view: EditorView, nextNumber: (comboKey: string) => string): HTMLElement {
	const card = createDiv({ cls: 'loom-branch-card' });
	const field = (parent: HTMLElement, placeholder: string, cls = '') =>
		parent.createEl('input', { type: 'text', cls: `loom-branch-input ${cls}`, placeholder });

	const head = card.createDiv({ cls: 'loom-fountain-branch-header-row loom-branch-label-row' });
	head.createSpan({ cls: 'loom-branch-label loom-branch-label-section', text: '###' });
	const title = field(head, t('view.script.branch.titlePlaceholder'), 'loom-branch-title-input');
	// Out of the Tab order, between the title and the rest: Escape does the same.
	const drop = head.createEl('button', { cls: 'clickable-icon loom-paper-btn', attr: { type: 'button', tabindex: '-1' } });
	setIcon(drop, 'x');
	drop.setAttr('aria-label', t('project.common.cancel'));

	const row = card.createDiv({ cls: 'loom-fountain-branch-header-row loom-branch-label-row' });
	row.createSpan({ cls: 'loom-branch-label loom-branch-label-synopsis', text: '= branch:' });
	const combo = row.createDiv({ cls: 'loom-branch-combo-row' });
	const choice = field(combo, t('view.script.branch.identifierPlaceholder'));
	combo.createSpan({ cls: 'loom-branch-combo-sep', text: '-' });
	const part = field(combo, t('view.script.branch.subidentifierPlaceholder'));
	combo.createSpan({ cls: 'loom-branch-combo-sep', text: '-' });
	const number = field(combo, t('view.script.branch.numberPlaceholder'));

	const foot = card.createDiv({ cls: 'loom-branch-card-foot' });
	foot.createSpan({ cls: 'loom-none', text: t('view.script.branch.hint') });
	const create = foot.createEl('button', { cls: 'mod-cta', text: t('view.script.branch.createButton'), attr: { type: 'button' } });

	const inputs = [title, choice, part, number];
	const needed = [title, choice, part];
	const free = () => nextNumber(branchComboKey(`${choice.value.trim()}-${part.value.trim()}-1`));
	const refresh = () => {
		create.disabled = needed.some((input) => input.value.trim() === '');
		const named = choice.value.trim() !== '' && part.value.trim() !== '';
		number.placeholder = named ? free() : t('view.script.branch.numberPlaceholder');
	};
	refresh();
	card.addEventListener('input', refresh);

	const close = () => {
		if (view.state.field(branchCard)?.widget.card === card) view.dispatch({ effects: setCard.of(null) });
	};
	const write = () => {
		const open = view.state.field(branchCard);
		if (!open) return;
		const line = view.state.doc.lineAt(open.pos).number - 1;
		const current = view.state.doc.toString();
		const branchValue = `${choice.value.trim()}-${part.value.trim()}-${number.value.trim() || free()}`;
		const text = insertBranch(current, { line }, { title: title.value, branchValue });
		if (text === null) return;
		view.dispatch({ changes: changesTo(current, text), effects: setCard.of(null), filter: false });
		goToBranchText(view, text.split('\n').findIndex((l, i) => i > line && l.startsWith('###')));
	};

	create.addEventListener('click', write);
	drop.addEventListener('click', () => {
		close();
		view.focus();
	});
	card.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			close();
			view.focus();
		} else if (event.key === 'Enter' && event.target !== create) {
			const missing = needed.find((input) => input.value.trim() === '');
			if (missing) missing.focus();
			else write();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	});
	card.addEventListener('focusout', () => {
		// Deferred: the next element has no focus yet, and the editor may be redrawing.
		card.win.setTimeout(() => {
			const left = card.doc.hasFocus() && !card.contains(card.doc.activeElement);
			if (left && inputs.every((input) => input.value.trim() === '')) close();
		}, 0);
	});
	return card;
}

/** Puts the cursor in the text of the branch whose heading is on line `heading`
 *  (0-based): on its first line, below the empty one under the printed title. */
export function goToBranchText(view: EditorView, heading: number): void {
	const { doc } = view.state;
	const first = branchLabelEndLine(doc.toString().split('\n'), heading) + 2;
	view.dispatch({ selection: { anchor: doc.line(Math.min(first, doc.lines)).from }, scrollIntoView: true });
	view.focus();
}

const runsByText = new WeakMap<Text, ReturnType<typeof branchRowRuns>>();
const rowRuns = (doc: Text) => {
	const runs = runsByText.get(doc) ?? branchRowRuns(doc.toString());
	runsByText.set(doc, runs);
	return runs;
};

/** The lines the rows of written branches stand for, with the line breaks on
 *  both sides, for `protectHidden`. */
export const hiddenRows = (doc: Text): HiddenText[] =>
	rowRuns(doc).map(({ first, last, whole }) => ({
		from: first > 0 ? doc.line(first).to : 0,
		to: last + 1 < doc.lines ? doc.line(last + 2).from : doc.length,
		whole: { from: doc.line(whole[0] + 1).from, to: doc.line(Math.min(whole[1] + 1, doc.lines)).to },
		stop: true,
	}));

/** Keeps an empty line above and below a branch's rows: without one the script
 *  reads them as part of what stands there, a speech for example. */
const roomAroundRows = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged) return tr;
	const old = tr.startState.doc;
	const doc = tr.newDoc;
	const filled = (n: number) => n >= 1 && n <= doc.lines && doc.line(n).text.trim() !== '';
	const add: { from: number; insert: string }[] = [];
	for (const { first, last } of rowRuns(old)) {
		const start = tr.changes.mapPos(old.line(first + 1).from, 1);
		const end = tr.changes.mapPos(old.line(last + 1).to, -1);
		if (start >= end) continue;
		const top = doc.lineAt(start);
		const bottom = doc.lineAt(end);
		if (top.from < start) add.push({ from: start, insert: '\n\n' });
		else if (filled(top.number - 1)) add.push({ from: start, insert: '\n' });
		if (bottom.to > end) add.push({ from: end, insert: '\n\n' });
		else if (filled(bottom.number + 1)) add.push({ from: end + 1, insert: '\n' });
	}
	return add.length > 0 ? [tr, { changes: add, sequential: true }] : tr;
});

export const branchCards: Extension = [branchCard, roomAroundRows];
