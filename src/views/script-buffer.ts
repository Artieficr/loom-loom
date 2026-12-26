import { useCallback, useSyncExternalStore } from 'react';
import { TFile } from 'obsidian';
import type LoomLoomPlugin from '../main';
import type { ProjectDef } from '../indexer';
import { SCRIPT_EXTENSION } from '../types';
import { t } from '../i18n';
import { editVaultFile, readVaultFile } from '../write-queue';
import {
	applyBranchLabels,
	cleanAnnotationMarkers,
	collapseBranchBlankLines,
	reconcileScriptText,
	renumberBranchGroups,
	renumberScenes,
} from '../fountain';
import { projectPath } from '../naming';

/**
 * One project's whole `.fountain` script, held live in memory and edited
 * DIRECTLY by every UI operation — disk is a background persistence target,
 * not something an operation reads fresh to be correct. (Reading disk per
 * operation raced the live editor: offsets computed against stale content,
 * an undo revived by a paste that read pre-undo text.)
 *
 * **No dependency on `script-view.tsx`** — script-view.tsx imports from
 * here. The one piece of script-view.tsx logic this module needs (the
 * post-flush `syncScenes` + sidecar prune) is registered via
 * `registerPostFlushHook` at script-view.tsx's module load.
 *
 * Keyed by `scriptFilePath(project)` — the same key `queueWrite` uses, so
 * `flushScriptBufferNow` reuses `editScript`'s serialization.
 *
 * A buffer lives for the rest of the plugin session, or until its script is
 * renamed: its `vault.on('modify'|
 * 'create')` listener is registered with `plugin.registerEvent` (cleaned up
 * on unload), so an external change while no view is open is still
 * reconciled when one opens.
 */
interface ScriptBufferState {
	loaded: boolean;
	/** Current in-memory canonical text — what every reader/writer actually
	 *  operates against. */
	text: string;
	/** What the file holds, as far as this buffer knows: the echo baseline
	 *  (`reconcileScriptText`'s own doc comment, fountain.ts, has the full
	 *  reasoning) and the merge base. */
	lastFlushedText: string;
	/** See `changedElsewhere`. */
	elsewhere: number;
	version: number;
	subscribers: Set<() => void>;
	activeRegion: { sceneId: string } | null;
	debounceTimer: number | null;
	flushing: Promise<boolean> | null;
	/** Resolves once the buffer's first disk read has landed (or resolves
	 *  immediately if the project has no script file yet) — see
	 *  `ensureScriptBufferLoaded`'s own doc comment for why this exists. */
	loadPromise: Promise<void>;
}

const buffers = new Map<string, ScriptBufferState>();

/** What runs after a successful flush, alongside re-reading the confirmed
 *  disk text — `syncScenes` + the sidecar prune (`pruneOrphanedAnnotations`,
 *  script-view.tsx), registered at that module's load. `undefined` only
 *  before script-view.tsx loads, before anything can flush. */
type PostFlushHook = (plugin: LoomLoomPlugin, project: ProjectDef, text: string) => Promise<void>;
let postFlushHook: PostFlushHook | undefined;

/** Registers the post-flush hook — called exactly once, from
 *  script-view.tsx's own module body, immediately after `pruneOrphanedAnnotations`
 *  is defined there. */
export function registerPostFlushHook(hook: PostFlushHook): void {
	postFlushHook = hook;
}

/**
 * The path of the project's script: `<root>/<Project>.fountain`.
 */
export function scriptFilePath(project: ProjectDef): string {
	return projectPath(project, `${project.name}.${SCRIPT_EXTENSION}`);
}

/** The project's script file, or null when it hasn't been created yet. */
export function findScriptFile(plugin: LoomLoomPlugin, project: ProjectDef): TFile | null {
	return plugin.app.vault.getFileByPath(scriptFilePath(project));
}

/** Creates the script with a title page seeded from the project name. */
export async function createScriptFile(plugin: LoomLoomPlugin, project: ProjectDef): Promise<TFile> {
	const existing = findScriptFile(plugin, project);
	if (existing) return existing;
	const content = [`Title: ${project.name}`, 'Credit: Written by', 'Author:', 'Draft date:', '', ''].join('\n');
	return plugin.app.vault.create(scriptFilePath(project), content);
}

/**
 * Reads the script, applies `apply` and writes it back if that changed anything. Every
 * write of the script goes through here, queued per file (write-queue.ts).
 */
export async function editScript(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null
): Promise<boolean | null> {
	return editVaultFile(plugin.app, scriptFilePath(project), apply, 'script', t('view.script.editWriteFailed'));
}

/**
 * The renumber/label/clean pipeline every structural script edit runs
 * through before it's written to disk. Renumbering rides along with every
 * structural edit: a move/reorder physically relocates a scene's block,
 * number included, so an existing `#N#` numbering scheme is kept
 * sequential rather than traveling with the scene to its new, wrong
 * position. A script with no numbers at all is untouched (`renumberScenes`
 * is a no-op when nothing is numbered). `cleanAnnotationMarkers` rides
 * along too — a structural edit (move, delete, heading rewrite) is exactly
 * the kind of change that can leave a comment/alt-text marker orphaned.
 * `applyBranchLabels` rides along for the identical reason: a branch's
 * printed `>**Title**<` marker is auto-derived from its OWN heading text,
 * with no separate note field the way an Act's `loomDisplayTitle` has — a
 * title rename through `renameSectionTitle` would otherwise leave that
 * printed label stale until the next flush happened to touch it.
 */
export function prepareScriptText(text: string): string {
	return cleanAnnotationMarkers(collapseBranchBlankLines(applyBranchLabels(renumberBranchGroups(renumberScenes(text)))))
		.text;
}

function newState(): ScriptBufferState {
	return {
		loaded: false,
		text: '',
		lastFlushedText: '',
		elsewhere: 0,
		version: 0,
		subscribers: new Set(),
		activeRegion: null,
		debounceTimer: null,
		flushing: null,
		loadPromise: Promise.resolve(),
	};
}

function notify(state: ScriptBufferState): void {
	state.version++;
	for (const cb of state.subscribers) cb();
}

/** Adopts `text` as both the current and last-flushed value (no pending
 *  local edit to protect) — used for the initial disk load and for a
 *  reconciled external change that isn't in conflict with anything. */
function adopt(state: ScriptBufferState, text: string): void {
	state.loaded = true;
	state.text = text;
	state.lastFlushedText = text;
	notify(state);
}

/**
 * Reconciles a fresh disk read against the buffer's in-memory state via
 * `reconcileScriptText` (fountain.ts) and applies the result — where
 * `vault.on('modify')` events land. A `merged`/`local-wins` result differs
 * from what's on disk by construction, so it schedules an immediate flush to
 * push the reconciled text back out (else it would only live in memory).
 */
function reconcile(plugin: LoomLoomPlugin, project: ProjectDef, state: ScriptBufferState, diskText: string): void {
	if (!state.loaded) {
		adopt(state, diskText);
		return;
	}
	const result = reconcileScriptText(state.text, state.lastFlushedText, diskText, state.activeRegion);
	if (result.kind === 'echo') return;
	state.elsewhere++;
	switch (result.kind) {
		case 'adopt':
			adopt(state, result.text);
			return;
		case 'merged':
		case 'local-wins':
			// The merge/fallback result differs from what's now on disk —
			// `lastFlushedText` has to reflect the disk read we just
			// reconciled AGAINST (not the merged text itself), or the next
			// flush's own `diskRaw !== baseline` guard would incorrectly
			// think its own write raced a change that's already accounted
			// for here.
			state.text = result.text;
			state.lastFlushedText = diskText;
			notify(state);
			scheduleFlush(plugin, project);
			return;
	}
}

function ensureBuffer(plugin: LoomLoomPlugin, project: ProjectDef): ScriptBufferState {
	const path = scriptFilePath(project);
	let state = buffers.get(path);
	if (state) return state;
	state = newState();
	buffers.set(path, state);

	const read = () => {
		const file = findScriptFile(plugin, project);
		if (!file) return Promise.resolve();
		return readVaultFile(plugin.app, file).then((raw) => reconcile(plugin, project, state, raw));
	};
	state.loadPromise = read();
	const touched = (f: { path: string }) => {
		if (f.path === path) void read();
	};
	plugin.registerEvent(plugin.app.vault.on('modify', touched));
	plugin.registerEvent(plugin.app.vault.on('create', touched));
	// A script renamed away from this path, or to it, isn't the text held here.
	plugin.registerEvent(
		plugin.app.vault.on('rename', (f, oldPath) => {
			if (oldPath === path || f.path === path) buffers.delete(path);
		})
	);
	return state;
}

/**
 * Waits for the buffer's first read of the file. Call it before `mutateScriptBuffer`
 * anywhere outside a component that uses `useScriptBuffer`: with no page of the
 * project open yet the buffer is empty, and the change would be dropped.
 */
export async function ensureScriptBufferLoaded(plugin: LoomLoomPlugin, project: ProjectDef): Promise<void> {
	await ensureBuffer(plugin, project).loadPromise;
}

/** The script's current text, kept fresh for a component. Null until the first read. */
export function useScriptBuffer(plugin: LoomLoomPlugin, project: ProjectDef | null): string | null {
	const path = project ? scriptFilePath(project) : null;
	const subscribe = useCallback(
		(onChange: () => void) => {
			if (!project) return () => {};
			const state = ensureBuffer(plugin, project);
			state.subscribers.add(onChange);
			return () => {
				state.subscribers.delete(onChange);
			};
		},
		// `path` (not `project`) is the real identity here — `project` itself
		// is a fresh object most renders, which would otherwise resubscribe
		// on every render for no reason.
		[plugin, path]
	);
	const getSnapshot = useCallback(() => {
		if (!project) return null;
		const state = buffers.get(scriptFilePath(project));
		return state?.loaded ? state.text : null;
	}, [plugin, path]);
	return useSyncExternalStore(subscribe, getSnapshot);
}

/** The buffer's current text, or null before its first disk read lands. */
export function readScriptBuffer(project: ProjectDef): string | null {
	const state = buffers.get(scriptFilePath(project));
	return state?.loaded ? state.text : null;
}

/** How often the script was changed other than by typing in a scene's field: in another
 *  app, or by anything else Loom does. That field takes such a change in even while the
 *  cursor is in it (`useStoredText`, hooks.ts). */
export function changedElsewhere(project: ProjectDef): number {
	return buffers.get(scriptFilePath(project))?.elsewhere ?? 0;
}

/** Changes the text in memory only; `scheduleFlush` or `flushScriptBufferNow` puts it
 *  on disk. Returns whether anything changed: false (with a warning) while the buffer
 *  isn't loaded. `typed`: it's what a scene's field holds. */
export function mutateScriptBuffer(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null,
	typed = false
): boolean {
	const state = ensureBuffer(plugin, project);
	if (!state.loaded) {
		console.warn('Loom Loom: mutateScriptBuffer called before the script buffer finished loading');
		return false;
	}
	const next = apply(state.text);
	if (next === null || next === state.text) return false;
	state.text = next;
	if (!typed) state.elsewhere++;
	notify(state);
	return true;
}

/**
 * Changes the text and writes it to disk right away; the notes follow. Typing goes
 * through `mutateScriptBuffer` and a delayed `scheduleFlush` instead. The change shows at
 * once, unless no page has read the script yet: then the file is read first.
 */
export async function mutateScriptBufferAndFlush(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null
): Promise<boolean> {
	if (readScriptBuffer(project) === null) await ensureScriptBufferLoaded(plugin, project);
	const applied = mutateScriptBuffer(plugin, project, apply);
	if (applied) await flushScriptBufferNow(plugin, project);
	return applied;
}

/** Marks which scene (if any) is the currently-open Scene page's own body —
 *  the ONE region `reconcileScriptText` protects with a real merge instead
 *  of falling back to "local wins wholesale." Called from the Scene page's
 *  own mount/`record.sceneId`-change effect, `null` on unmount. */
export function registerActiveRegion(plugin: LoomLoomPlugin, project: ProjectDef, region: { sceneId: string } | null): void {
	const state = ensureBuffer(plugin, project);
	state.activeRegion = region;
}

export async function flushAllScripts(plugin: LoomLoomPlugin): Promise<void> {
	for (const project of plugin.indexer.getProjects()) {
		if (buffers.has(scriptFilePath(project))) await flushScriptBufferNow(plugin, project);
	}
}

/** Writes the text to disk soon: on the next tick, or after `debounceMs` without
 *  another call (a scene being typed in uses 600). */
export function scheduleFlush(plugin: LoomLoomPlugin, project: ProjectDef, opts?: { debounceMs?: number }): void {
	const state = ensureBuffer(plugin, project);
	if (state.debounceTimer !== null) window.clearTimeout(state.debounceTimer);
	const ms = opts?.debounceMs ?? 0;
	state.debounceTimer = window.setTimeout(() => {
		state.debounceTimer = null;
		void flushScriptBufferNow(plugin, project);
	}, ms);
}

/** Writes the CURRENT in-memory text to disk immediately (bypassing any
 *  pending debounce — callers that need to know persistence actually
 *  landed, e.g. before showing a `Notice`, should `await` this directly
 *  instead of `scheduleFlush`), then runs the registered post-flush hook
 *  (`syncScenes` + the sidecar prune, script-view.tsx's
 *  `pruneOrphanedAnnotations`) against the confirmed disk text. A
 *  flush asked for while one is in flight waits for it, then writes whatever
 *  changed in between, so awaiting it always means the caller's own edit is
 *  on disk. Resolves true when it wrote, and so brought the notes in line. */
export async function flushScriptBufferNow(plugin: LoomLoomPlugin, project: ProjectDef): Promise<boolean> {
	const state = ensureBuffer(plugin, project);
	while (state.flushing) await state.flushing.catch(() => undefined);
	const run = (async () => {
		if (!state.loaded || state.text === state.lastFlushedText) return false;
		const baseline = state.lastFlushedText;
		const desired = state.text;
		let saved = null as string | null;
		const changed = await editScript(plugin, project, (diskRaw) => {
			if (diskRaw !== baseline) return null;
			saved = prepareScriptText(desired);
			// Set before the write lands: its own 'modify' event comes back first, and is
			// told from a change made elsewhere by this.
			state.lastFlushedText = saved;
			return saved;
		});
		if (changed === null) {
			// The write failed: what's typed still waits for the next one.
			if (state.lastFlushedText === saved) state.lastFlushedText = baseline;
			return false;
		}
		// The disk moved out from under `baseline` between this flush's own turn in
		// `write-queue.ts`'s queue and now — a genuine external write racing in. That
		// write's own `vault.on('modify')` event has already reconciled (or is about
		// to), which re-set `lastFlushedText` and scheduled its own flush.
		if (saved === null) return false;
		if (state.text === desired) {
			// No newer local edit arrived while this flush was in flight —
			// fold in whatever `prepareScriptText` itself changed (renumbering,
			// label sync, marker cleanup) so the buffer matches disk exactly.
			state.text = saved;
		}
		notify(state);
		if (changed) await postFlushHook?.(plugin, project, saved);
		return changed;
	})();
	state.flushing = run;
	try {
		return await run;
	} finally {
		state.flushing = null;
	}
}
