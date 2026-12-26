import { App, Notice, TFile } from 'obsidian';
import { t } from './i18n';

/**
 * Per-key promise queues: async operations on the same key (a file's vault
 * path) run one after another in request order instead of racing on a stale
 * read. Imports nothing that could import it, so `project.ts`, which views
 * import, can share the same queue as `editBook`/`editScript` for the same file.
 */
const queues = new Map<string, Promise<unknown>>();

export function queueWrite<T>(key: string, run: () => Promise<T>): Promise<T> {
	const started = (queues.get(key) ?? Promise.resolve()).then(run);
	queues.set(
		key,
		started.catch(() => {})
	);
	return started;
}

/** Reads a file between the queue's own writes: what it finds is what the last of them left,
 *  or a change made elsewhere. */
export const readVaultFile = (app: App, file: TFile): Promise<string> =>
	queueWrite(file.path, () => app.vault.read(file));

let failure: Notice | null = null;

/** Says that a file couldn't be saved. One at a time: a text tries again with
 *  every key. */
export function tellNotSaved(what: string, error: unknown, text = t('view.entity.common.saveFailed')): void {
	console.error(`Loom Loom: could not edit the ${what}`, error);
	failure?.hide();
	failure = new Notice(text);
}

/** Queued read → `apply` → write of the vault file at `path`. Resolves false
 *  when the file is missing or `apply` returns null or unchanged text, null
 *  when the write fails (which `failed` tells the user). */
export function editVaultFile(
	app: App,
	path: string,
	apply: (text: string) => string | null,
	what: string,
	failed?: string
): Promise<boolean | null> {
	return queueWrite(path, async () => {
		const file = app.vault.getFileByPath(path);
		if (!file) return false;
		try {
			let changed = false;
			await app.vault.process(file, (raw) => {
				const next = apply(raw) ?? raw;
				changed = next !== raw;
				return next;
			});
			return changed;
		} catch (e) {
			tellNotSaved(what, e, failed);
			return null;
		}
	});
}
