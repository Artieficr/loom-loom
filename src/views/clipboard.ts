import { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Notice } from 'obsidian';
import { cleanAnnotationMarkers, cutBranchGroup, pasteIntoScript, stripMarks } from '../fountain';
import { t } from '../i18n';
import { changesTo } from './annotation-cm6';

/**
 * Cut, copy, paste and drag in both editors. Only plain text goes to the system's clipboard:
 * Loom's hidden marks mean nothing elsewhere, and twice in a script they'd belong to two
 * passages. They're kept here, and the same text pasted again gets back those that are gone
 * from the script. So a passage that's cut keeps its comments, a copy of it has none.
 */

/** A text as it went out, and with its marks. */
interface Taken {
	plain: string;
	marked: string;
}

let taken: Taken | null = null;
/** The last whole choice, for "Paste branch group", whatever was copied since. */
let choice: Taken | null = null;

/** `text` as it goes to the clipboard. */
export function toClipboard(text: string): string {
	const marked = cleanAnnotationMarkers(text).text;
	taken = { plain: stripMarks(marked), marked };
	return taken.plain;
}

/** Whether a choice was cut or copied since Obsidian started. */
export const hasChoice = (): boolean => choice !== null;

/** Cuts or copies the choice of the branch `branchId`. Nothing is taken out before it's
 *  safely on the clipboard. */
export async function takeChoice(view: EditorView, branchId: string, cut: boolean): Promise<void> {
	const text = view.state.doc.toString();
	const result = cutBranchGroup(text, branchId);
	if (!result || !(await writeClipboard(view, result.cut))) return;
	choice = taken;
	if (!cut || view.state.doc.toString() !== text) return;
	view.dispatch({ changes: changesTo(text, result.text), filter: false, userEvent: 'delete.cut', scrollIntoView: true });
	view.focus();
}

/** Pastes the last choice on the line at `pos`. */
export function pasteChoice(view: EditorView, pos: number): void {
	if (!choice) return;
	const at = Math.min(pos, view.state.doc.length);
	view.dispatch({ changes: { from: at, insert: choice.plain }, userEvent: 'input.paste', scrollIntoView: true });
	view.focus();
}

/** Puts a text on the clipboard of the window it's in: a clipboard only works for the
 *  one in front. False, with a notice, when that's refused. */
export async function copyText(win: Window, text: string): Promise<boolean> {
	try {
		await win.navigator.clipboard.writeText(text);
		return true;
	} catch {
		new Notice(t('view.script.contextMenu.clipboardWriteFailed'));
		return false;
	}
}

/** Puts a text of the field on the clipboard. */
export const writeClipboard = (view: EditorView, text: string): Promise<boolean> =>
	copyText(view.dom.win, toClipboard(text));

/** Pastes from the menu, which works like the keys. */
export async function pasteFromClipboard(view: EditorView): Promise<void> {
	let text: string;
	try {
		text = await view.dom.win.navigator.clipboard.readText();
	} catch {
		new Notice(t('view.script.contextMenu.clipboardReadFailed'));
		return;
	}
	if (text === '') return;
	view.dispatch(view.state.replaceSelection(stripMarks(text)), { userEvent: 'input.paste', scrollIntoView: true });
	view.focus();
}

/**
 * The clipboard of a field that shows a part of a script or book. `whole` is all of it:
 * a mark that's still somewhere in there isn't put back. `known` says whether the project
 * has the comment or the wordings of a mark. `script` fits a pasted choice into its place.
 */
export function clipboardMarks(opts: {
	whole: () => string | null;
	known: (id: string) => boolean;
	script?: boolean;
}): Extension {
	return [
		EditorView.clipboardOutputFilter.of(toClipboard),
		EditorView.clipboardInputFilter.of((text) => stripMarks(text)),
		EditorState.transactionFilter.of((tr) => {
			if (!['input.paste', 'input.drop', 'move.drop'].some((event) => tr.isUserEvent(event))) return tr;
			const put: [from: number, to: number][] = [];
			tr.changes.iterChanges((_a, _b, from, to, text) => text.length > 0 && put.push([from, to]));
			if (put.length !== 1) return tr;
			const [[from, to]] = put;
			const doc = tr.newDoc.toString();
			const before = doc.slice(0, from);
			const after = doc.slice(to);
			const plain = doc.slice(from, to);

			const whole = opts.whole();
			const old = tr.startState.doc.toString();
			const isLive = (id: string) => {
				const mark = `:${id}]]`;
				return before.includes(mark) || after.includes(mark) || (!!whole?.includes(mark) && !old.includes(mark));
			};
			const own = [taken, choice].find((c) => c?.plain && plain.startsWith(c.plain) && plain.slice(c.plain.length).trim() === '');
			let text: string | null = plain;
			if (own && whole !== null) {
				const back = stripMarks(own.marked, (id, kind) => isLive(id) || (kind !== null && !opts.known(id)));
				text = back + plain.slice(own.plain.length);
			}
			if (opts.script) text = pasteIntoScript(before, text, after);
			if (text === null) {
				new Notice(t('view.script.branch.pasteRejected'));
				return [];
			}
			if (text === plain) return tr;
			return [tr, { changes: { from, to, insert: text }, sequential: true, selection: { anchor: from + text.length } }];
		}),
	];
}
