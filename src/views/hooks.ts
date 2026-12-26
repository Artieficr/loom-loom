import { Dispatch, Fragment, type ReactNode, SetStateAction, createElement, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type App, Scope, type View, type WorkspaceLeaf } from 'obsidian';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { LoomIndexer, ProjectDef } from '../indexer';
import { readVaultFile } from '../write-queue';
import { changeUnderFields, changesTo } from './annotation-cm6';

/**
 * Subscribes a component to index changes; returns the index version so any
 * data read from the indexer during render stays fresh.
 */
export function useIndexVersion(indexer: LoomIndexer): number {
	const subscribe = useCallback(
		(onChange: () => void) => {
			const ref = indexer.events.on('changed', onChange);
			return () => indexer.events.offref(ref);
		},
		[indexer]
	);
	return useSyncExternalStore(subscribe, () => indexer.version);
}

/** Remounts a page once its project turns up: a tab can open before the project
 *  is there (still syncing), and effects that ran without it never run again. */
export function PerProject({ indexer, root, children }: { indexer: LoomIndexer; root: string | null; children: ReactNode }) {
	useIndexVersion(indexer);
	return createElement(Fragment, { key: `${root ?? ''}:${resolveProject(indexer, root) !== null}` }, children);
}

/** Keys for a whole page, as Obsidian hands them out: only while the page is in
 *  front, and not those a menu or a dialog takes; keys typed in a field are left
 *  out here. A listener on the document would hear the keys of every other tab
 *  too, since pages in the background stay mounted. */
export function usePageKeys(view: View, onKey: (e: KeyboardEvent) => void): void {
	const latest = useRef(onKey);
	latest.current = onKey;
	useEffect(() => {
		const scope = (view.scope ??= new Scope(view.app.scope));
		const handler = scope.register(null, null, (e) => {
			const at = e.targetNode;
			if (at?.instanceOf(HTMLElement) && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
			latest.current(e);
		});
		return () => scope.unregister(handler);
	}, [view]);
}

/**
 * Resolves a project from a view-state root path, falling back to the only
 * project in the vault when the state carries none (e.g. opened via command).
 */
export function resolveProject(indexer: LoomIndexer, root: string | null): ProjectDef | null {
	if (root !== null) {
		const byRoot = indexer.getProjectByRoot(root);
		if (byRoot) return byRoot;
	}
	const all = indexer.getProjects();
	return all.length === 1 ? all[0] : null;
}

/** A string-union UI preference remembered per `key` in localStorage (not
 *  vault data); a stored value outside `allowed` reads as `fallback`. A null
 *  key is neither read nor written. */
export function usePersistedChoice<T extends string>(
	key: string | null,
	allowed: readonly T[],
	fallback: T
): [T, Dispatch<SetStateAction<T>>] {
	const [value, setValue] = useState<T>(() => {
		const saved = key ? window.localStorage.getItem(key) : null;
		return saved !== null && (allowed as readonly string[]).includes(saved) ? (saved as T) : fallback;
	});
	useEffect(() => {
		if (key) window.localStorage.setItem(key, value);
	}, [key, value]);
	return [value, setValue];
}

/** A ref for a scrolling panel that's re-created each time it opens (the
 *  Script/Book jump list): restores its scroll position from `key`
 *  (localStorage) when it mounts and saves it as you scroll, so it reopens
 *  where you left it. */
export function useRememberedScroll(key: string | null): (el: HTMLElement | null) => void {
	return useCallback(
		(el: HTMLElement | null) => {
			if (!el || !key) return;
			const saved = Number(window.localStorage.getItem(key));
			if (saved > 0) el.scrollTop = saved;
			let timer: number | undefined;
			el.addEventListener('scroll', () => {
				window.clearTimeout(timer);
				timer = window.setTimeout(() => window.localStorage.setItem(key, String(Math.round(el.scrollTop))), 150);
			});
		},
		[key]
	);
}

const FOCUS_KEY = 'loom-focus';

/** Focus: a page without Obsidian's sidebars beside it. Read from Obsidian
 *  itself, so one opened or closed by hand counts. Leaving it brings back those
 *  that were open. `null` where a page has none beside it: in a window of its
 *  own, or in a sidebar. */
export function useFocus(app: App, leaf: WorkspaceLeaf): { on: boolean; toggle: () => void } | null {
	const { workspace } = app;
	const read = () =>
		leaf.getRoot() === workspace.rootSplit ? workspace.leftSplit.collapsed && workspace.rightSplit.collapsed : null;
	const [on, setOn] = useState(read);
	const latest = useRef(read);
	latest.current = read;
	useEffect(() => {
		const update = () => setOn(latest.current());
		const refs = [workspace.on('resize', update), workspace.on('layout-change', update)];
		return () => refs.forEach((ref) => workspace.offref(ref));
	}, [workspace]);
	if (on === null) return null;
	const toggle = () => {
		const bars = [
			{ side: 'left', bar: workspace.leftSplit },
			{ side: 'right', bar: workspace.rightSplit },
		];
		const open = bars.filter(({ bar }) => !bar.collapsed);
		if (open.length > 0) {
			app.saveLocalStorage(
				FOCUS_KEY,
				open.map(({ side }) => side)
			);
			for (const { bar } of open) bar.collapse();
		} else {
			const were: unknown = app.loadLocalStorage(FOCUS_KEY);
			for (const { side, bar } of bars) if (!Array.isArray(were) || were.includes(side)) bar.expand();
		}
		// At once: Obsidian only tells once they have slid away.
		setOn(read());
	};
	return { on, toggle };
}

/** Whether the cursor stands in the text of a scene or chapter, also while another app
 *  is in front: what's written there may be half a name or half a heading. */
export const isWriting = (): boolean => !!activeDocument.activeElement?.closest('.loom-scene-script .cm-editor');

/** Calls `run` when `needed` and the user is here to see it: at once, or when they come
 *  back to the window of `el`. What another app or a sync brings in is left alone until
 *  then, so of two machines with the project open only one answers it. */
export function useWhenBack(needed: boolean, el: HTMLElement, run: () => void): void {
	const latest = useRef(run);
	latest.current = run;
	useEffect(() => {
		if (!needed) return;
		const { win } = el;
		const check = () => {
			if (win.document.hasFocus() && !isWriting()) latest.current();
		};
		check();
		win.addEventListener('focus', check);
		return () => win.removeEventListener('focus', check);
	}, [needed, el]);
}

/**
 * Keeps an editor in step with `value`. What's typed in it comes back as the file has it (a
 * number put right, an empty line less), and that waits until the cursor has been gone for a
 * moment. A change made anywhere else comes in at once, or the next key would write over it:
 * `elsewhere` goes up with each of those. Without it nothing is typed here.
 */
export function useStoredText(viewRef: { current: EditorView | null }, value: string, elsewhere?: number): void {
	const last = useRef({ value, elsewhere });
	useEffect(() => {
		const view = viewRef.current;
		const typed = elsewhere !== undefined && (elsewhere === last.current.elsewhere || value === last.current.value);
		last.current = { value, elsewhere };
		if (!view) return;
		const take = () => {
			const current = view.state.doc.toString();
			if (current === value) return;
			changeUnderFields(view, {
				changes: changesTo(current, value),
				filter: false,
				// Tells the field's own listener that this isn't typing.
				userEvent: 'loom.externalSync',
				// Tidying up what was typed is no step to undo.
				annotations: typed ? Transaction.addToHistory.of(false) : [],
			});
		};
		if (!typed) return take();
		const { win } = view.dom;
		let timer = 0;
		const wait = () => {
			win.clearTimeout(timer);
			timer = win.setTimeout(() => !view.hasFocus && take(), 500);
		};
		wait();
		view.contentDOM.addEventListener('blur', wait);
		return () => {
			win.clearTimeout(timer);
			view.contentDOM.removeEventListener('blur', wait);
		};
	}, [value, elsewhere]);
}

/** The text of the vault file at `path`, re-read whenever that file is
 *  modified, created or deleted; null while it doesn't exist (or `path` is
 *  null). Reads with `vault.read`, never `cachedRead` — a 'modify' event for
 *  a write this session just made can fire before the read cache catches up. */
export function useVaultFileText(app: App, path: string | null, onRead?: (text: string) => void): string | null {
	const [text, setText] = useState<string | null>(null);
	useEffect(() => {
		if (path === null) {
			setText(null);
			return;
		}
		let cancelled = false;
		const read = () => {
			const file = app.vault.getFileByPath(path);
			if (!file) {
				setText(null);
				return;
			}
			void readVaultFile(app, file).then((raw) => {
				onRead?.(raw);
				if (!cancelled) setText(raw);
			});
		};
		read();
		const touched = (f: { path: string }) => {
			if (f.path === path) read();
		};
		const refs = [app.vault.on('modify', touched), app.vault.on('create', touched), app.vault.on('delete', touched)];
		return () => {
			cancelled = true;
			for (const ref of refs) app.vault.offref(ref);
		};
	}, [app, path]);
	return text;
}
