import { type App, Notice, type TFile } from 'obsidian';
import { t } from './i18n';
import { FM } from './types';

/**
 * Frontmatter read/write helpers shared by every surface that edits notes.
 * Reads are case-insensitive (Obsidian's Properties UI can rewrite key
 * casing); writes emit the exact key and delete other casings of it.
 */

/**
 * Runs `work` while Obsidian isn't updating links, and holds its next update
 * back until it's done. That update writes at text positions it noted before
 * the rename, so a note changed in between comes out garbled. Every note write
 * that answers a vault or cache event goes through this.
 *
 * The queue isn't in the public typings. Without it nothing is written: a
 * link left on its old name can be fixed, garbled text can't.
 */
export async function betweenLinkUpdates(app: App, work: () => Promise<void>): Promise<void> {
	const { updateQueue } = app.fileManager as unknown as {
		updateQueue?: { queue(work: () => Promise<void>): Promise<void> };
	};
	await updateQueue?.queue(work);
}

/** Case-insensitive frontmatter read. */
export function fmValue(fm: Record<string, unknown>, key: string): unknown {
	if (fm[key] !== undefined) return fm[key];
	const lower = key.toLowerCase();
	for (const k of Object.keys(fm)) {
		if (k.toLowerCase() === lower) return fm[k];
	}
	return undefined;
}

/** Sets a loom key, deleting other casings of it. */
export function setLoomKey(fm: Record<string, unknown>, key: string, value: unknown) {
	const lower = key.toLowerCase();
	for (const k of Object.keys(fm)) {
		if (k !== key && k.toLowerCase() === lower) delete fm[k];
	}
	fm[key] = value;
}

/** Renames an entity in its frontmatter: `loomName`, and the alias that matches
 *  it. Any other alias is the user's own and stays. */
export function setEntityName(fm: Record<string, unknown>, oldName: string, newName: string): void {
	setLoomKey(fm, FM.name, newName);
	const aliases = Array.isArray(fm.aliases) ? (fm.aliases as unknown[]) : [];
	fm.aliases = [newName, ...aliases.filter((a) => a !== oldName && a !== newName)];
}

/** Deletes a frontmatter key, case-insensitively — several fields clear a relationship by
 *  removing the key entirely rather than writing it empty (detaching a
 *  sublocation, clearing a region, reviving a PC). */
export function clearFmKeys(fm: Record<string, unknown>, ...names: string[]): void {
	const wanted = new Set(names.map((n) => n.toLowerCase()));
	for (const k of Object.keys(fm)) {
		if (wanted.has(k.toLowerCase())) delete fm[k];
	}
}

/** Edits a loom list key: reads it under any casing (a value on its own
 *  counts as a list of one), hands a copy to `apply` — which may mutate it or return a
 *  replacement — and writes the result back under the loom key. */
export function editLoomList(
	fm: Record<string, unknown>,
	key: string,
	apply: (arr: unknown[]) => unknown[] | void
): void {
	const cur = fmValue(fm, key);
	const arr: unknown[] = Array.isArray(cur) ? [...(cur as unknown[])] : cur === undefined || cur === null || cur === '' ? [] : [cur];
	setLoomKey(fm, key, apply(arr) ?? arr);
}

/** Appends one value to a loom list key. */
export function appendLoomList(fm: Record<string, unknown>, key: string, value: unknown): void {
	editLoomList(fm, key, (arr) => {
		arr.push(value);
	});
}

/** An entry of a list of session notes or objectives, as a copy to read or edit.
 *  One written by hand as plain text counts as its `textKey`: every entry has
 *  to be there, since they're edited by their place in the list. */
export function entryObject(raw: unknown, textKey: 'text' | 'name'): Record<string, unknown> {
	return typeof raw === 'object' && raw !== null
		? { ...(raw as Record<string, unknown>) }
		: { [textKey]: typeof raw === 'string' ? raw : '' };
}

/** Edits one entry of a list of session notes or objectives. */
export function editLoomEntry(
	fm: Record<string, unknown>,
	key: string,
	textKey: 'text' | 'name',
	idx: number,
	apply: (entry: Record<string, unknown>) => void
): void {
	editLoomList(fm, key, (arr) => {
		if (idx >= arr.length) return;
		const entry = entryObject(arr[idx], textKey);
		apply(entry);
		arr[idx] = entry;
	});
}

/** A fresh session-note entry: empty text, stamped with the current time
 *  so it sorts last. `session` is the raw link (`''` = no session). */
export function newNoteEntry(session: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return { session, text: '', seq: Date.now(), ...extra };
}

/** Adds `links` to the `key` list of an event's FIRST session note, creating
 *  a session-less note when it has none yet. */
export function involveInFirstNote(
	fm: Record<string, unknown>,
	key: 'involved' | 'places' | 'group',
	...links: string[]
): void {
	editLoomList(fm, FM.sessionNotes, (arr) => {
		if (arr.length === 0) {
			arr.push(newNoteEntry('', { [key]: links }));
			return;
		}
		const note = entryObject(arr[0], 'text');
		note[key] = [...(Array.isArray(note[key]) ? (note[key] as unknown[]) : []), ...links];
		arr[0] = note;
	});
}

/** `processFrontMatter` on the note at `path`. One that fails says so
 *  (`failed`). Resolves false when nothing was written: it failed, or there is
 *  no such file. */
export async function writeFmAt(
	app: App,
	path: string,
	apply: (fm: Record<string, unknown>) => void,
	failed = t('view.entity.common.saveFailed')
): Promise<boolean> {
	const file = app.vault.getFileByPath(path);
	if (!file) return false;
	try {
		await app.fileManager.processFrontMatter(file, apply);
		return true;
	} catch (e) {
		console.error('Loom Loom: could not save a note', e);
		new Notice(failed);
		return false;
	}
}

/** Matches a note's leading frontmatter block with the blank lines after it
 *  (used to split it from the body, which starts at its first word). */
export const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)(?:[ \t]*\r?\n)*/;

/** A note's text without its frontmatter block. */
export function stripFrontmatter(text: string): string {
	return text.replace(FRONTMATTER_RE, '');
}

/** Replaces a note's body, keeping its frontmatter block as-is. Empty lines on top count as
 *  part of that block, as in `stripFrontmatter`. */
export async function writeNoteBody(app: App, file: TFile, body: string): Promise<void> {
	await app.vault.process(file, (data) => {
		const m = FRONTMATTER_RE.exec(data);
		if (!m) return body;
		// The closing `---` may be the last thing in the file, with no line break behind it.
		return m[0] + (m[0].endsWith('\n') ? '' : '\n') + body.replace(/^(?:[ \t]*\r?\n)+/, '');
	});
}

/** `list` (a raw relationships array) without the entries whose `target`
 *  string `drop` matches; entries without a string target always stay. */
export function withoutRelationships(list: unknown[], drop: (target: string) => boolean): unknown[] {
	return list.filter((rel) => {
		if (typeof rel !== 'object' || rel === null) return true;
		const target = (rel as { target?: unknown }).target;
		return typeof target !== 'string' || !drop(target);
	});
}
