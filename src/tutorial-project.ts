import { App, Modal, Notice, Setting, SuggestModal, TFile, WorkspaceLeaf, normalizePath, stringifyYaml } from 'obsidian';
import type LoomLoomPlugin from './main';
import type { ProjectDef } from './indexer';
import type { ProjectConfig } from './calendar';
import { BOOK_EXTENSION, ENTITY_META, EntityType, FM, SCRIPT_EXTENSION, SCRIPT_NOTES_FOLDER, MAPS_FOLDER, formatTimestamp } from './types';
import { parseProjectConfig, serializeProjectConfig } from './calendar';
import { editVaultFile } from './write-queue';
import { managedEntityFileName } from './naming';
import { normalizeLoomRoot } from './settings';
import { ConfirmModal, ensureFolder, scaffoldProject } from './project';
import { TUTORIAL_KINDS, TutorialKind, isTutorialOf } from './tutorial';
import type { ProjectKind, WriterMode } from './project-kind';
import { activeLocale, t } from './i18n';
import type { LocaleCode, LocaleKey } from './i18n';
import { parseFountain } from './fountain';
import { parseBook } from './prose';
import { syncScenes } from './views/script-view';
import { syncActsChapters } from './views/book-view';
import { recomputeEventLocks } from './gm-lock';
import * as writerScriptEn from './tutorial-content/writer-script-en';
import * as writerProseEn from './tutorial-content/writer-prose-en';
import * as playerEn from './tutorial-content/player-en';
import * as gmEn from './tutorial-content/gm-en';

/**
 * Bundled tutorial projects: a small, ready-made project per project type that
 * the guided tutorial (tutorial.ts) walks through, so the user's own project
 * stays free of practice notes. Installed into `<Loom root>/Tutorials/`, marked
 * `tutorialProject` in its .loom config.
 */
export const TUTORIALS_FOLDER = 'Tutorials';

/** One entity note of a tutorial project, in creation order. */
export interface TutorialEntity {
	type: EntityType;
	name: string;
	/** Sublocations: the parent location's name. */
	parent?: string;
	tags?: string[];
	notes?: string;
	/** Further frontmatter, keyed by `FM` keys. */
	fields?: Record<string, unknown>;
}

export interface TutorialContent {
	/** Writer/Script: the .fountain text. */
	script?: string;
	/** Writer/Prose: the Book text. */
	book?: string;
	entities: TutorialEntity[];
	/** The comment/alternative-text store (script-notes.ts). */
	scriptNotes?: unknown;
	/** The Maps file (map-view.tsx). */
	maps: unknown;
	/** Extra .loom settings (e.g. the Group's name). */
	config?: Partial<ProjectConfig>;
}

/** Builds links to the project's own notes, whose file names embed its name. */
export interface TutorialLinker {
	/** `[[<file name>]]` */
	link(type: EntityType, name: string, parent?: string): string;
	/** `<file name>` — what the Maps file stores. */
	target(type: EntityType, name: string, parent?: string): string;
}

interface TutorialPack {
	name: string;
	build: (L: TutorialLinker) => TutorialContent;
}

/** Each tutorial type: the project it installs, its label, and its content
 *  per language (a missing language falls back to English). */
const TUTORIALS: Record<
	TutorialKind,
	{ kind: ProjectKind; mode: WriterMode; label: LocaleKey; packs: Partial<Record<LocaleCode, TutorialPack>> & { en: TutorialPack } }
> = {
	player: { kind: 'player', mode: 'script', label: 'tutorialProject.kind.player', packs: { en: playerEn } },
	gm: { kind: 'gm', mode: 'script', label: 'tutorialProject.kind.gm', packs: { en: gmEn } },
	'writer-script': { kind: 'writer', mode: 'script', label: 'tutorialProject.kind.writerScript', packs: { en: writerScriptEn } },
	'writer-prose': { kind: 'writer', mode: 'prose', label: 'tutorialProject.kind.writerProse', packs: { en: writerProseEn } },
};

/** Spacing between the notes' creation stamps, so the time-lapse has a history to replay. */
const CREATED_STEP_MS = 7 * 60 * 1000;

/** The content in the interface language when it has one, else English. */
function packFor(kind: TutorialKind): { pack: TutorialPack; lang: LocaleCode } {
	const lang = activeLocale();
	const pack = TUTORIALS[kind].packs[lang];
	return pack ? { pack, lang } : { pack: TUTORIALS[kind].packs.en, lang: 'en' };
}

export function tutorialLabel(kind: TutorialKind): string {
	return t(TUTORIALS[kind].label);
}

/**
 * Opens the `kind` tutorial: installs its project if the vault has none,
 * otherwise asks whether to continue it or start over with a fresh copy.
 * `openAfter` is the user's own project, offered once the tutorial ends.
 */
export async function startTutorial(plugin: LoomLoomPlugin, kind: TutorialKind, openAfter?: string): Promise<void> {
	await plugin.indexReady;
	const existing = plugin.indexer.getProjects().find((p) => isTutorialOf(p.config, kind));
	if (!existing) {
		await installAndOpen(plugin, kind, openAfter);
		return;
	}
	const option = { label: t('tutorialProject.startOver'), value: false };
	new ConfirmModal(
		plugin.app,
		t('tutorialProject.continueTitle'),
		t('tutorialProject.continueBody', { name: existing.name }),
		async () => {
			// Installing replaces the existing folder.
			if (option.value) {
				await installAndOpen(plugin, kind, openAfter ?? existing.config.tutorial?.openAfter);
				return;
			}
			await restartIfFinished(plugin, existing, openAfter);
			await openProject(plugin, existing.loomPath);
		},
		t('tutorialProject.continue'),
		option,
		false
	).open();
}

/** A finished tutorial starts again from its first step; a running one keeps its place. */
async function restartIfFinished(plugin: LoomLoomPlugin, project: ProjectDef, openAfter?: string): Promise<void> {
	await editVaultFile(
		plugin.app,
		project.loomPath,
		(text) => {
			const config = parseProjectConfig(text);
			const tutorial = config.tutorial ?? { step: null, paused: false };
			config.tutorial = { ...tutorial, paused: false, ...(openAfter ? { openAfter } : {}) };
			return serializeProjectConfig(config);
		},
		'project file'
	);
}

async function installAndOpen(plugin: LoomLoomPlugin, kind: TutorialKind, openAfter?: string): Promise<void> {
	const notice = new Notice(t('tutorialProject.installing'), 0);
	try {
		const loom = await installTutorial(plugin, kind, openAfter);
		plugin.indexer.rebuild();
		await openProject(plugin, loom.path);
		const own = openAfter ? plugin.indexer.getProjects().find((p) => p.root === openAfter) : undefined;
		new TutorialIntroModal(plugin.app, own?.name).open();
	} catch (e) {
		console.error('Loom Loom: failed to install the tutorial project', e);
		new Notice(t('tutorialProject.installFailed'));
	} finally {
		notice.hide();
	}
}

async function openProject(plugin: LoomLoomPlugin, loomPath: string): Promise<void> {
	const file = plugin.app.vault.getFileByPath(loomPath);
	if (!file) return;
	await plugin.app.workspace.getLeaf('tab').openFile(file);
}

/** Writes every file of the tutorial project; the .loom file goes last, so the
 *  project appears only once all of its notes exist. */
async function installTutorial(plugin: LoomLoomPlugin, kind: TutorialKind, openAfter?: string): Promise<TFile> {
	const app = plugin.app;
	const { pack, lang } = packFor(kind);
	const root = normalizePath(`${normalizeLoomRoot(plugin.settings.loomRoot)}/${TUTORIALS_FOLDER}/${pack.name}`);
	const target = (type: EntityType, name: string, parent?: string) =>
		managedEntityFileName(pack.name, type, name, parent);
	const content = pack.build({ link: (...a) => `[[${target(...a)}]]`, target });

	// The previous copy (Start over), or a folder left by an interrupted install.
	const stale = app.vault.getFolderByPath(root);
	if (stale) {
		// Tabs that aren't a file's (graph, maps, lists) outlive the copy and would
		// save its cameras and filters again.
		const tabs: WorkspaceLeaf[] = [];
		app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.getViewState().state?.project === root) tabs.push(leaf);
		});
		for (const leaf of tabs) leaf.detach();
		plugin.deletePromptPause++;
		try {
			await app.fileManager.trashFile(stale);
			// Drives without a system trash refuse without an error; the vault's
			// own .trash folder always works.
			if (await app.vault.adapter.exists(root)) await app.vault.adapter.trashLocal(root);
		} finally {
			plugin.deletePromptPause--;
		}
		await plugin.forgetProjectViews(root);
	}

	const write = async (path: string, text: string) => {
		const full = normalizePath(`${root}/${path}`);
		await ensureFolder(app, full.slice(0, full.lastIndexOf('/')));
		await app.vault.create(full, text);
	};

	if (content.script !== undefined) await write(`${pack.name}.${SCRIPT_EXTENSION}`, content.script);
	if (content.book !== undefined) await write(`${pack.name}.${BOOK_EXTENSION}`, content.book);
	const start = Date.now() - content.entities.length * CREATED_STEP_MS;
	for (const [i, e] of content.entities.entries()) {
		const stamp = formatTimestamp(start + i * CREATED_STEP_MS);
		const fm: Record<string, unknown> = {
			[FM.type]: e.type,
			// A session has no name of its own: it shows (and is named by) its date.
			...(e.type === 'session' ? { [FM.date]: e.name, [FM.attendance]: [] } : { [FM.name]: e.name, aliases: [e.name] }),
			[FM.tags]: e.tags ?? [],
			[FM.relationships]: [],
			...(e.parent ? { [FM.parentLocation]: `[[${target('location', e.parent)}]]` } : {}),
			...e.fields,
			[FM.created]: stamp,
			[FM.modified]: stamp,
		};
		const body = e.notes ? `\n${e.notes}\n` : '';
		await write(`${ENTITY_META[e.type].folder}/${target(e.type, e.name, e.parent)}.md`, `---\n${stringifyYaml(fm)}---\n${body}`);
	}
	if (content.scriptNotes !== undefined) {
		await write(`${SCRIPT_NOTES_FOLDER}/${pack.name} Script Notes.json`, JSON.stringify(content.scriptNotes, null, '\t'));
	}
	await write(`${MAPS_FOLDER}/${pack.name} Maps.json`, JSON.stringify(content.maps, null, '\t'));

	const { kind: projectKind, mode } = TUTORIALS[kind];
	const loom = await scaffoldProject(app, root, projectKind, mode, lang === 'ru' ? 'ru' : 'en', {
		...content.config,
		tutorialProject: true,
		tutorial: { step: null, paused: false, ...(openAfter ? { openAfter } : {}) },
	});
	void settleWhenIndexed(plugin, root, content.entities.length);
	return loom;
}

/**
 * Once every new note is indexed, runs what normal use would run next: the
 * script/book sync (a scene's cast, location and mentions; a chapter's
 * mentions) and a Game Master project's event locks — so the graph is right
 * before the user ever opens the script.
 */
async function settleWhenIndexed(plugin: LoomLoomPlugin, root: string, notes: number): Promise<void> {
	for (let waited = 0; waited < 15000; waited += 250) {
		const project = plugin.indexer.getProjects().find((p) => p.root === root);
		if (project && plugin.indexer.getAll(undefined, root).length >= notes) {
			const read = async (ext: string) => {
				const file = plugin.app.vault.getFileByPath(normalizePath(`${root}/${project.name}.${ext}`));
				return file ? plugin.app.vault.read(file) : null;
			};
			const script = await read(SCRIPT_EXTENSION);
			if (script !== null) await syncScenes(plugin, project, parseFountain(script), script);
			const book = await read(BOOK_EXTENSION);
			if (book !== null) await syncActsChapters(plugin, project, parseBook(book), book);
			if (project.config.kind === 'gm') await recomputeEventLocks(plugin.app, plugin.indexer, root);
			return;
		}
		await new Promise((resolve) => window.setTimeout(resolve, 250));
	}
}

/** Shown as a tutorial project opens: what it is, and where the user's own project went. */
class TutorialIntroModal extends Modal {
	constructor(app: App, private ownName?: string) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(t('tutorialProject.introTitle'));
		this.contentEl.createEl('p', { text: t('tutorialProject.introBody') });
		if (this.ownName) this.contentEl.createEl('p', { text: t('tutorialProject.introOwn', { name: this.ownName }) });
		new Setting(this.contentEl).addButton((b) =>
			b
				.setButtonText(t('tutorialProject.introStart'))
				.setCta()
				.onClick(() => this.close())
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Shown once the last step is done: offers the user's own project, and
 *  says the tutorial project can go. */
export class TutorialFinishModal extends Modal {
	constructor(private plugin: LoomLoomPlugin, private own?: ProjectDef) {
		super(plugin.app);
	}

	onOpen(): void {
		this.setTitle(t('tutorialProject.finishTitle'));
		this.contentEl.createEl('p', { text: t('tutorialProject.finishBody') });
		this.contentEl.createEl('p', { text: t('tutorialProject.finishDelete') });
		const row = new Setting(this.contentEl);
		row.addButton((b) => b.setButtonText(t('tutorialProject.finishClose')).onClick(() => this.close()));
		const own = this.own;
		if (own) {
			row.addButton((b) =>
				b
					.setButtonText(t('tutorialProject.finishOpen', { name: own.name }))
					.setCta()
					.onClick(() => {
						this.close();
						const file = this.plugin.app.vault.getFileByPath(own.loomPath);
						if (file) void this.plugin.app.workspace.getLeaf('tab').openFile(file);
					})
			);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** The "Start tutorial" command's picker. */
export class TutorialPickModal extends SuggestModal<TutorialKind> {
	constructor(private plugin: LoomLoomPlugin) {
		super(plugin.app);
		this.setPlaceholder(t('tutorialProject.pickPlaceholder'));
	}

	getSuggestions(query: string): TutorialKind[] {
		const q = query.trim().toLowerCase();
		return TUTORIAL_KINDS.filter((k) => tutorialLabel(k).toLowerCase().includes(q));
	}

	renderSuggestion(kind: TutorialKind, el: HTMLElement): void {
		el.setText(tutorialLabel(kind));
	}

	onChooseSuggestion(kind: TutorialKind): void {
		void startTutorial(this.plugin, kind);
	}
}
