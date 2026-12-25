import { Menu, Notice, normalizePath } from 'obsidian';
import { ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { t, tn } from '../i18n';
import { advanceTutorial, currentTutorialStep } from '../tutorial';
import {
	EntityRecord,
	EntityType,
	FM,
	SCRIPT_EXTENSION,
	SCRIPT_ICON,
	VIEW_SCRIPT,
	newEntityTitle,
	pcGroupStub,
	scriptLabel,
} from '../types';
import {
	AnnotationSpan,
	FountainElement,
	ParsedScene,
	ParsedScript,
	TitlePage,
	appendPageBreak,
	applyDisplayTitles,
	elementText,
	ensureSceneIds,
	findAnnotationSpans,
	findEntityLinks,
	hasTitlePage,
	liveSceneIds,
	moveSceneToSection,
	nextTopSectionLine,
	parseFountain,
	preventOrphans,
	reattachSceneIds,
	reattachSectionIds,
	removeAct,
	removePageBreak,
	removeScene,
	renderInline,
	sceneAtLine,
	sceneBodyLineOffset,
	sceneEndLine,
	reorderTopLevelEntries,
	stripAnnotationMarkers,
	stripEntityLinksForDisplay,
	stripLoomIds,
	renderTitlePage,
	splitLocationSub,
	splitTitlePage,
	wrapAnnotationMarkersForDisplay,
	renameSectionTitle,
} from '../fountain';
import {
	AltTextEntry,
	ScriptNotesFile,
	AnnotationIO,
	CommentEntry,
	useAnnotationHandlers,
	undecidedAltRows,
	unresolvedCommentRows,
	pruneScriptNotes,
} from './script-notes';
import { pageOfLine as pageOfLineIn, pageRange, pdfPages, renderScreenplayPdf } from '../pdf';
import { ProjectDef, linkTargetOf } from '../indexer';
import { setEntityName, setLoomKey } from '../fm';
import {
	editScript,
	findScriptFile,
	flushScriptBufferNow,
	mutateScriptBuffer,
	mutateScriptBufferAndFlush,
	prepareScriptText,
	readScriptBuffer,
	registerPostFlushHook,
	scheduleFlush,
	useScriptBuffer,
} from './script-buffer';
import {
	ConfirmModal,
	CreateEntityModal,
	createEntity,
	deleteEntityNote,
	findOrCreateSublocation,
	renameEntityRecord,
} from '../project';
import { managedEntityFileName } from '../naming';
import { features } from '../project-kind';
import { deleteBookEntity, editBookAndSync } from './book-view';
import { renameBookActTitle, renameBookChapterTitle } from '../prose';
import { LoomFileReactView } from './react-view';
import {
	Icon,
	MatchStat,
	SearchNav,
	ViewShell,
	noProjectMessage,
	scrollIntoContainer,
	systemOpen,
	PageNav,
	EmptyPage,
	StartCue,
	WriterTabs,
	AddButton,
	Caret,
	Field,
	EntityChip,
	MoreButton,
} from './common';
import { IdeaBoard } from './idea-board';
import { CommentPopover } from './annotation-popover';
import { Outline, OutlineAct, OutlineBreak, OutlineLine } from './outline';
import { PanelRow, WriterPanel, WriterPanelKind, WriterPanelToggles } from './writer-panel';
import { annotationButtonClass, annotationIcon, annotationLabel, isUnresolvedComment } from './annotation-cm6';
import { useIndexVersion, usePersistedChoice } from './hooks';
import type LoomLoomPlugin from '../main';

const SCRIPT_TABS = ['pages', 'outline', 'ideas'] as const;

export class ScriptView extends LoomFileReactView {
	getViewType(): string {
		return VIEW_SCRIPT;
	}

	protected pageTitle(): string {
		return this.file ? `${this.file.basename} — ${scriptLabel()}` : scriptLabel();
	}

	getIcon(): string {
		return SCRIPT_ICON;
	}

	canAcceptExtension(extension: string): boolean {
		return extension === SCRIPT_EXTENSION;
	}

	protected renderReact(): ReactElement {
		return <Script key={this.file?.path ?? ''} view={this} />;
	}
}

/**
 * Mirrors the script's scenes into Scene entity notes.
 *
 * Matching is by the heading's `[[loom:<id>]]` marker, never by heading text —
 * that is the whole reason the marker exists, since a scene renamed *and* moved
 * in one edit would detach under any text heuristic and take its relationships
 * and notes with it.
 *
 * Deliberately additive: it creates missing notes and updates existing ones, but
 * **never deletes**. A heading removed from the script leaves its note behind as
 * an orphan (surfaced in the view) rather than silently destroying whatever was
 * written on it.
 */
export async function syncScenes(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	parsed: ParsedScript,
	text: string
): Promise<void> {
	const lines = text.split(/\r?\n/);
	const existing = new Map<string, EntityRecord>();
	for (const record of plugin.indexer.getAll('scene', project.root)) {
		const id = record.sceneId;
		if (id !== '') existing.set(id, record);
	}

	const byName = (type: EntityType) => plugin.indexer.byName(type, project.root);
	// A cue or mention may use an alias: `WILLY` is Willy Smallhand.
	const characters = byName('character');
	const factions = byName('faction');
	const items = byName('item');
	// EVERY location, sublocations included — unlike `mainLocations` below, an
	// `@[...]` mention names a specific place directly rather than a heading's
	// "main location" part, so it can legitimately name a sublocation.
	const allLocations = byName('location');
	// Only TOP-LEVEL locations, keyed by name — a heading's "main" location part
	// (see `splitLocationSub`) names a place the same way the modular Scene-page
	// editor does, and matching against every location including sublocations
	// would risk matching an unrelated sublocation that happens to share a name.
	const mainLocations = new Map<string, EntityRecord>();
	for (const r of plugin.indexer.getAll('location', project.root)) {
		if (r.parentLocation === null) mainLocations.set(r.name.trim().toLowerCase(), r);
	}

	// Characters and top-level locations the script names but the project
	// doesn't have yet are created automatically, so importing or writing a
	// script never leaves a cue pointing at nothing. Matching is by name, so an
	// entity that already exists is REFERENCED, never duplicated or
	// overwritten — its page, description and relationships are untouched.
	const ensureNamed = async (type: 'character' | 'location', names: string[], map: Map<string, EntityRecord>) => {
		for (const raw of names) {
			const name = raw.trim();
			const key = name.toLowerCase();
			if (name === '' || map.has(key)) continue;
			const created = await createEntity(plugin, project, type, {
				name,
				tag: type === 'character' ? 'Cast' : '',
				date: '',
				notes: '',
			});
			map.set(key, { ...pcGroupStub(project.root), path: created.path, name, type });
		}
	};
	const mainLocationNames = [
		...new Set(parsed.scenes.map((s) => splitLocationSub(s.location).main).filter((n) => n !== '')),
	];
	await ensureNamed('character', parsed.characters, characters);
	await ensureNamed('location', mainLocationNames, mainLocations);

	/** Resolves the most specific location a scene's heading names — the
	 *  sublocation itself when the heading includes one (`CAFE - COUNTER`),
	 *  else the top-level location — creating the sublocation if it doesn't
	 *  exist yet. Mirrors exactly what the Scene page's modular location editor
	 *  writes, so a heading typed straight into the script (or imported)
	 *  connects the same way a script edited through that editor would. */
	const resolveSceneLocation = async (scene: ParsedScene): Promise<EntityRecord | undefined> => {
		const { main, sub } = splitLocationSub(scene.location);
		if (main === '') return undefined;
		const mainRecord = mainLocations.get(main.toLowerCase());
		if (!mainRecord) return undefined;
		if (sub === '') return mainRecord;
		return findOrCreateSublocation(plugin, project, mainRecord, sub);
	};

	// Acts come from the script's `#` sections — the TOP level of a scene's
	// section path, since `# Act` is what the user writes. Unlike characters
	// and locations (shared entities that may already exist elsewhere), acts
	// are structural: the script owns them, so they're created automatically,
	// exactly like the scenes themselves.
	// Acts are matched by their section's `[[loom:…]]` id, never by title —
	// renaming `# ACT ONE` to `# ACT I` must move the same act, not orphan
	// it and create a second one. The SCRIPT owns the title: the note is renamed
	// to follow its section, while the note owns `loomDisplayTitle`, which is
	// written back into the script (see `applyDisplayTitles`).
	const actsById = new Map<string, EntityRecord>();
	for (const record of plugin.indexer.getAll('act', project.root)) {
		if (record.actId !== '') actsById.set(record.actId, record);
	}
	const sectionsById = new Map<string, { title: string; seq: number }>();
	parsed.sections
		.filter((sec) => sec.level === 1 && sec.loomId !== null)
		.forEach((sec, i) => sectionsById.set(sec.loomId as string, { title: sec.text.trim(), seq: i + 1 }));

	/** Section loom id owning a scene, from the nearest preceding `#` line. */
	const sectionIdOf = (scene: ParsedScene): string => {
		let best = '';
		for (const sec of parsed.sections) {
			if (sec.level === 1 && sec.loomId !== null && sec.line <= scene.line) best = sec.loomId;
		}
		return best;
	};

	const actById = new Map<string, EntityRecord>();
	for (const [id, section] of sectionsById) {
		const found = actsById.get(id);
		if (found) {
			// Acts order by their position in the script, so moving a section
			// reorders them without anyone dragging anything.
			if (found.seq !== section.seq || found.name !== section.title) {
				const actFile = plugin.app.vault.getFileByPath(found.path);
				if (actFile) {
					const renamed = found.name !== section.title;
					await plugin.app.fileManager.processFrontMatter(
						actFile,
						(fm: Record<string, unknown>) => {
							setLoomKey(fm, FM.seq, section.seq);
							if (renamed) setEntityName(fm, found.name, section.title);
						}
					);
					// The managed file name embeds the title too — without this the
					// note's `loomName` and its actual file name silently disagree
					// the moment the title is edited (from the script OR from the
					// Act page's own Title field).
					if (renamed) {
						const base = managedEntityFileName(project.name, 'act', section.title);
						const dir = actFile.parent?.path ?? '';
						let newPath = normalizePath(dir === '' ? `${base}.md` : `${dir}/${base}.md`);
						for (let i = 2; plugin.app.vault.getAbstractFileByPath(newPath) !== null; i++) {
							newPath = normalizePath(dir === '' ? `${base} ${i}.md` : `${dir}/${base} ${i}.md`);
						}
						if (newPath !== actFile.path) {
							try {
								await plugin.app.fileManager.renameFile(actFile, newPath);
							} catch (e) {
								console.error('Loom Loom: act rename failed', e);
							}
						}
					}
				}
			}
			actById.set(id, found);
			continue;
		}
		if (plugin.holdsNoteRecreate(project.root, id)) continue;
		const created = await createEntity(plugin, project, 'act', {
			name: section.title,
			tag: '',
			date: '',
			notes: '',
		});
		await plugin.app.fileManager.processFrontMatter(created, (fm: Record<string, unknown>) => {
			setLoomKey(fm, FM.actId, id);
			setLoomKey(fm, FM.seq, section.seq);
		});
		// The index hasn't caught the new file yet — stand in a record shaped
		// just enough for `linkTargetOf` and the lookups below.
		actById.set(id, {
			...pcGroupStub(project.root),
			path: created.path,
			name: section.title,
			type: 'act',
		});
	}

	for (const scene of parsed.scenes) {
		if (scene.loomId === null) continue;
		const name = sceneName(scene);
		const act = actById.get(sectionIdOf(scene));
		const location = await resolveSceneLocation(scene);

		// Entities named via `@[...]` anywhere in the scene's own text — the
		// scene's own bounded line span (never the next act's), same
		// slicing `sceneScriptText` uses.
		const mentions = findEntityLinks(lines.slice(scene.line, sceneEndLine(parsed, scene)).join('\n'));
		const dedupe = (records: EntityRecord[]) => [...new Map(records.map((r) => [r.path, r])).values()];
		const cast = dedupe([
			...scene.characters.map((c) => characters.get(c.trim().toLowerCase())).filter((c): c is EntityRecord => c !== undefined),
			// A character merely mentioned in action text (never cued to speak)
			// still belongs in the cast — the field means "who's in this scene",
			// not "who has a line".
			...mentions.map((m) => characters.get(m.name.toLowerCase())).filter((c): c is EntityRecord => c !== undefined),
		]);
		const factionsHere = dedupe(
			mentions.map((m) => factions.get(m.name.toLowerCase())).filter((f): f is EntityRecord => f !== undefined)
		);
		const itemsHere = dedupe(
			mentions.map((m) => items.get(m.name.toLowerCase())).filter((i): i is EntityRecord => i !== undefined)
		);
		// Excludes the scene's own heading location — that one is already
		// `sceneLocation`, not a "mention".
		const mentionedLocations = dedupe(
			mentions
				.map((m) => allLocations.get(m.name.toLowerCase()))
				.filter((l): l is EntityRecord => l !== undefined && l.path !== location?.path)
		);

		const apply = (fm: Record<string, unknown>) => {
			setLoomKey(fm, FM.sceneId, scene.loomId);
			setLoomKey(fm, FM.sceneIntExt, scene.intExt);
			setLoomKey(fm, FM.sceneTime, scene.timeOfDay);
			// Visible links, so a scene connects to its place and its cast in the
			// graph without any extra wiring.
			setLoomKey(fm, FM.sceneLocation, location ? `[[${linkTargetOf(location)}]]` : '');
			// The act link is what stacks the scene under it in the graph and
			// timeline — `buildColumns` takes any connection to an anchor.
			setLoomKey(fm, FM.sceneAct, act ? `[[${linkTargetOf(act)}]]` : '');
			// A raw id, not a link — there's no Branch note to point at.
			setLoomKey(fm, FM.sceneBranch, scene.branchLoomId ?? '');
			setLoomKey(
				fm,
				FM.sceneCast,
				cast.map((c) => `[[${linkTargetOf(c)}]]`)
			);
			setLoomKey(
				fm,
				FM.sceneFactions,
				factionsHere.map((f) => `[[${linkTargetOf(f)}]]`)
			);
			setLoomKey(
				fm,
				FM.sceneItems,
				itemsHere.map((i) => `[[${linkTargetOf(i)}]]`)
			);
			setLoomKey(
				fm,
				FM.sceneMentionedLocations,
				mentionedLocations.map((l) => `[[${linkTargetOf(l)}]]`)
			);
			// Scene order follows the script, so the graph and lists read in
			// script order without anyone dragging anything.
			setLoomKey(fm, FM.seq, scene.index);
		};

		const record = existing.get(scene.loomId);
		if (record) {
			// `processFrontMatter` always rewrites the file, so a pass that
			// touched every scene note on every edit would re-upload them
			// through the user's sync client and invite conflict copies.
			// Only write when
			// something actually differs.
			const sameLinks = (existingLinks: string[], records: EntityRecord[]) =>
				existingLinks.length === records.length && records.every((r, i) => existingLinks[i] === linkTargetOf(r));
			const clean =
				record.name === name &&
				record.sceneAct === (act ? linkTargetOf(act) : '') &&
				record.sceneBranch === (scene.branchLoomId ?? '') &&
				record.sceneIntExt === scene.intExt &&
				record.sceneTime === scene.timeOfDay &&
				record.sceneLocation === (location ? linkTargetOf(location) : '') &&
				record.seq === scene.index &&
				sameLinks(record.sceneCast, cast) &&
				sameLinks(record.sceneFactions, factionsHere) &&
				sameLinks(record.sceneItems, itemsHere) &&
				sameLinks(record.sceneMentionedLocations, mentionedLocations);
			if (clean) continue;
			const file = plugin.app.vault.getFileByPath(record.path);
			if (!file) continue;
			await plugin.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				apply(fm);
				if (record.name !== name) setEntityName(fm, record.name, name);
			});
			continue;
		}
		if (plugin.holdsNoteRecreate(project.root, scene.loomId)) continue;
		const file = await createEntity(plugin, project, 'scene', {
			name,
			tag: '',
			date: '',
			notes: '',
		});
		await plugin.app.fileManager.processFrontMatter(file, apply);
	}
}

/** A search match is either a plain text hit, a hit inside a comment's body,
 *  or a hit inside one of an alt-text's OPTIONS (not necessarily the
 *  currently active one) — comment/alt matches come from the sidecar, not
 *  the document text, so they need their own kinds rather than a bare
 *  offset. Shared by the main Script view and the Scene/Act pages' own
 *  search (entity-view.tsx), so all three branch on match kind identically. */
export type ScriptSearchMatch =
	| { kind: 'text'; offset: number }
	| { kind: 'comment'; id: string }
	| { kind: 'altOption'; id: string; optionIndex: number };

/** Every match for `query`: plain hits in `text`, plus comment bodies and
 *  alt-text options from the sidecar — sorted into document order, a
 *  comment/alt-text match by its marker's position in `spans`. */
export function scriptSearchMatches(
	text: string,
	spans: AnnotationSpan[],
	notes: ScriptNotesFile,
	query: string
): ScriptSearchMatch[] {
	const matches: ScriptSearchMatch[] = [];
	if (query.trim() === '') return matches;
	const needle = query.toLowerCase();
	const hay = text.toLowerCase();
	for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
		matches.push({ kind: 'text', offset: at });
	}
	for (const [id, entries] of Object.entries(notes.comments)) {
		if (entries.some((e) => e.text.toLowerCase().includes(needle))) matches.push({ kind: 'comment', id });
	}
	for (const [id, entry] of Object.entries(notes.altText)) {
		entry.options.forEach((opt, optionIndex) => {
			if (opt.toLowerCase().includes(needle)) matches.push({ kind: 'altOption', id, optionIndex });
		});
	}
	const posOf = (m: ScriptSearchMatch) =>
		m.kind === 'text' ? m.offset : (spans.find((sp) => sp.id === m.id)?.from ?? Infinity);
	// The notes are the whole project's: only those on this text count.
	return matches.filter((m) => posOf(m) < Infinity).sort((a, b) => posOf(a) - posOf(b));
}

/** A scene's display name: the heading without its INT./EXT. prefix. */
export function sceneName(scene: ParsedScene): string {
	const place = scene.location.trim() === '' ? t('project.createEntity.untitledScene') : scene.location.trim();
	return scene.timeOfDay.trim() === '' ? place : `${place} — ${scene.timeOfDay.trim()}`;
}

/** Pages preview's right-click "Open this scene": resolves an absolute script
 *  line to its owning scene and opens that Scene page, seeding the
 *  `loom-scene-script-line:<path>` key its mount-time restore already reads
 *  (`pendingSceneScrollLineRef`, entity-view.tsx) so its editor lands there. */
export function openSceneAtLine(
	plugin: LoomLoomPlugin,
	view: { openEntity: (path: string) => void },
	projectRoot: string,
	parsed: ParsedScript,
	text: string | null,
	line: number
): void {
	const scene = sceneAtLine(parsed, line);
	if (!scene || scene.loomId === null) return;
	const note = plugin.indexer.getAll('scene', projectRoot).find((r) => r.sceneId === scene.loomId);
	if (!note) return;
	const excerpt = sceneScriptText(text, scene.loomId);
	if (excerpt === null) return;
	const bodyLine = Math.max(0, line - scene.line - sceneBodyLineOffset(excerpt));
	window.localStorage.setItem(`loom-scene-script-line:${note.path}`, String(bodyLine));
	view.openEntity(note.path);
}

function Script({ view }: { view: ScriptView }) {
	const plugin = view.plugin;
	useIndexVersion(plugin.indexer);
	const file = view.file;
	const project = file ? plugin.indexer.projectForPath(file.path) : undefined;

	/** The project's canonical, live in-memory script text — `script-buffer.ts`'s
	 *  shared buffer, not a local copy. Every mutation below goes through
	 *  `mutateScriptBuffer`/`write`. */
	const text = useScriptBuffer(plugin, project ?? null);
	/** Which pane the main area shows: the read-only Pages preview, the
	 *  Outline (an act/scene drag-reorder tree) or the idea board. Remembered per file in
	 *  `localStorage` — a UI preference, not vault data — so reopening a
	 *  script comes back to whichever pane was last open rather than always
	 *  resetting to Pages. */
	const [mode, setMode] = usePersistedChoice(
		file ? `loom-script-mode:${file.path}` : null,
		SCRIPT_TABS,
		'pages'
	);
	/** Page shown in the pages preview (1-based) — remembered per file in
	 *  `localStorage`, same UI-preference reasoning as `mode` just below, so
	 *  reopening a script left on Pages mode restores the actual page rather
	 *  than always landing back on page 1 (the scroll-restore effect further
	 *  down is what turns this remembered number into an actual scroll on
	 *  first mount; this state alone only drives the readout/nav math). */
	const [page, setPage] = useState(() => {
		const saved = file ? window.localStorage.getItem(`loom-script-page:${file.path}`) : null;
		const n = saved ? Number(saved) : NaN;
		return Number.isFinite(n) && n >= 1 ? n : 1;
	});
	/** Search across the script; shared by both panes. */
	const [query, setQuery] = useState('');
	/** The panel over the pages' left edge: contents, comments, alternatives. */
	const [panel, setPanel] = useState<WriterPanelKind | null>(null);
	/** The Title page `<details>` — a plain native element (its open/closed
	 *  state isn't otherwise tracked in React), so jumping to it means
	 *  reaching through this ref rather than the line-based `jumpToLine`
	 *  every other nav target uses; it renders above the Script/Pages/Outline
	 *  tabs regardless of mode, so opening it is the same act in all three. */
	const titleDetailsRef = useRef<HTMLDetailsElement | null>(null);
	const [matchIndex, setMatchIndex] = useState(0);
	/** A marker id the CURRENT search match points at — highlights an
	 *  alt-text's icon, or a comment's icon while its popover is being
	 *  auto-opened. Cleared on a plain text match. */
	const [highlightedAnnotationId, setHighlightedAnnotationId] = useState<string | null>(null);
	/** Paths already given their one post-load ensure-ids/sync pass — see the
	 *  effect below. */
	const committedFor = useRef<string | null>(null);
	const pagesRef = useRef<HTMLDivElement | null>(null);
	/** Comment threads + alt-text options (the project's script-notes sidecar)
	 *  and their handlers, written through the shared script buffer. */
	const {
		scriptNotes,
		openComment,
		setOpenComment,
		handleOpenComment,
		handleCloseComment,
		handleSaveCommentEntry,
		handleToggleCommentResolved,
		handleDeleteCommentEntry,
		handleAddCommentReply,
		handleCycleAlt,
		handleOpenAltMenu,
	} = useAnnotationHandlers(plugin, project ?? null, scriptAnnotationIO(plugin, project ?? null));
	/** `openComment.rect` is a one-time snapshot — without this, scrolling
	 *  the editor/pages content left the popover floating in the same screen
	 *  spot while the commented text scrolled out from under it. While a
	 *  comment popover is open, re-measure its icon's rect on every scroll
	 *  and follow it (closing if the icon can no longer be found, e.g. a
	 *  mode switch unmounted it). Capture phase on `document` — 'scroll'
	 *  doesn't bubble, so this is the only way to hear about a scroll on
	 *  some nested scrollable ancestor without knowing which one. */
	useEffect(() => {
		if (!openComment) return;
		const id = openComment.id;
		const track = () => {
			const container = pagesRef.current;
			const icon = container?.querySelector(`[data-loom-annotation-id="${id}"]`);
			if (!(icon instanceof HTMLElement)) {
				setOpenComment(null);
				return;
			}
			// The icon can still be IN THE DOM (and so pass the check above) while
			// scrolled fully outside its own container's visible viewport — e.g.
			// an icon several screens up. Repositioning the popover to that
			// clamped, effectively-arbitrary spot is what put it overlapping the
			// tabs/search bar above the page; closing it instead matches the
			// icon actually leaving view.
			const rect = icon.getBoundingClientRect();
			if (container) {
				const containerRect = container.getBoundingClientRect();
				if (rect.bottom < containerRect.top || rect.top > containerRect.bottom) {
					setOpenComment(null);
					return;
				}
			}
			setOpenComment((prev) => (prev && prev.id === id ? { id, rect } : prev));
		};
		// The popover was just opened by a click, so the active window is its own.
		const ownerDoc = activeDocument;
		ownerDoc.addEventListener('scroll', track, true);
		return () => ownerDoc.removeEventListener('scroll', track, true);
	}, [openComment?.id]);
	/** The Script/Pages/Outline tabs row — clicking any of the three scrolls
	 *  the outer view so this row lands at the top, same as Pages preview
	 *  already did as a side effect of its own internal `scrollIntoView`
	 *  (bringing a page element into view drags every scrollable ancestor,
	 *  the outer shell body included). Script and Outline had no such effect
	 *  of their own, so this makes it deliberate and uniform across all
	 *  three — including a re-click on the pane that's already active. */
	const tabsRef = useRef<HTMLDivElement | null>(null);

	// The read side is entirely `useScriptBuffer`'s job now (above) — its own
	// `vault.on('modify'|'create')` listener keeps `text` current for as long
	// as ANY view/component subscribes to this project's buffer, this one
	// included, so there is no separate per-view read effect left here.

	// Persists the Pages-mode page number the same way — `page` changes both
	// on explicit navigation and on the scroll-tracking effect below, so
	// whichever page the user last actually had on screen is what's saved.
	useEffect(() => {
		if (!file) return;
		window.localStorage.setItem(`loom-script-page:${file.path}`, String(page));
	}, [file?.path, page]);

	// Restores the remembered scroll position ONCE, the first time Pages mode
	// has something rendered to scroll to — covers reopening a file that was
	// left on Pages mode (mode/page both come back from localStorage via their
	// lazy initializers above, but nothing has actually scrolled the container
	// yet). Guarded so it never re-fires on a later, ordinary mode switch.
	const restoredInitialPage = useRef(false);
	useEffect(() => {
		if (restoredInitialPage.current || mode !== 'pages') return;
		const container = pagesRef.current;
		if (!container) return;
		const el = container.querySelector(`[data-page="${page}"]`);
		if (!(el instanceof HTMLElement)) return; // pages not rendered yet this tick
		restoredInitialPage.current = true;
		if (page === 1) return; // already there, nothing to scroll
		scrollIntoContainer(container, el, 'auto');
	}, [mode, page, text]);

	// Pages preview: the page-number readout should track manual scrolling, not
	// just the explicit jump buttons — otherwise it silently goes stale the
	// moment the user scrolls with the wheel instead of clicking Next/Prev.
	useEffect(() => {
		if (mode !== 'pages') return;
		const el = pagesRef.current;
		if (!el) return;
		const onScroll = () => {
			const top = el.getBoundingClientRect().top;
			const threshold = top + el.clientHeight / 3;
			let current = 1;
			for (const node of el.querySelectorAll<HTMLElement>('[data-page]')) {
				if (node.getBoundingClientRect().top <= threshold) current = Number(node.dataset.page);
			}
			setPage(current);
		};
		el.addEventListener('scroll', onScroll, { passive: true });
		onScroll();
		return () => el.removeEventListener('scroll', onScroll);
	}, [mode]);

	// The outline re-parses on every keystroke — that's cheap and needs no ids.
	const parsed = useMemo(() => (text === null ? null : parseFountain(text)), [text]);
	// The PDF's real typeset layout of the whole document — memoized on
	// `parsed` (not recomputed inline in the render body) so unrelated
	// re-renders that never touch the text — outline drag pointer-move, panel
	// toggles, … — don't redo it. Must sit above the early-return guards below
	// so this hook always runs, same reasoning as `parsed` just above.
	const bodyPages = useMemo(() => (parsed === null ? [] : pdfPages(parsed)), [parsed]);

	// Load, then one ensure-ids/sync pass so a script dropped in from elsewhere
	// gets its ids and Scene notes without anyone touching it. The buffer's
	// flush already renumbers/labels/cleans (`prepareScriptText`); this adds
	// `ensureSceneIds` (flushes never assign fresh ids) and `pushActTitles`
	// (needs `syncScenes` to have run so a new/renamed act's record exists).
	useEffect(() => {
		if (!file || !project || text === null) return;
		if (committedFor.current === file.path) return;
		committedFor.current = file.path;
		const path = file.path;
		// `syncScenes` decides "does a note for this id already exist?" from
		// `plugin.indexer`'s CURRENT contents — if this view is restored as part
		// of Obsidian's own workspace-layout restore, that can run before the
		// plugin's startup rebuild has populated anything, so every scene looks
		// new and gets a full set of duplicate Scene/Character/Location notes
		// created for it (their managed file names dodge the collision with a
		// " 2" suffix, but the loom ids are true duplicates). Waiting for a
		// settled index first is the same guard the startup migration already
		// uses for the same reason. `rebuildNow()` coalesces with an in-flight
		// pass, so this is free once the index is already built.
		void plugin.indexer.rebuildNow().then(async () => {
			// The view may have moved on to a different file while this awaited.
			if (committedFor.current !== path) return;
			const withIds = ensureSceneIds(text);
			if (withIds.changed) {
				mutateScriptBuffer(plugin, project, () => withIds.text);
				await flushScriptBufferNow(plugin, project);
			} else {
				// Nothing to write, but still run the sync/prune pass once per
				// open — self-heals e.g. a Scene note deleted out from under an
				// already-id'd heading, matching the old `runCommit`'s own
				// every-open behavior even when the text itself needs no change.
				await pruneOrphanedAnnotations(plugin, project, withIds.text);
			}
			await pushActTitles(plugin, project);
		});
	}, [file?.path, project?.root, text !== null]);

	// Above the early returns below: a hook after them crashes React (#310).
	// Tutorial: the Script is where opening it and its Outline complete.
	const tutorialStep = currentTutorialStep(project?.config);
	useEffect(() => {
		if (!project || !parsed) return;
		if (tutorialStep === 'openDoc') advanceTutorial(plugin, project, 'openDoc');
		else if (tutorialStep === 'openOutline' && mode === 'outline') advanceTutorial(plugin, project, 'openOutline');
	}, [tutorialStep, mode, project, parsed, plugin]);

	if (!file) return <div className="loom-empty">{t('view.script.loading')}</div>;
	if (!project) return <>{noProjectMessage()}</>;
	if (text === null || parsed === null) return <div className="loom-empty">{t('view.script.loading')}</div>;

	/** In-memory mutation + background flush — every structural edit in this
	 *  component calls this with the already-computed next text, or null when
	 *  there's nothing to change. */
	const write = (next: string | null) => {
		if (next === null) return;
		mutateScriptBuffer(plugin, project, () => next);
		scheduleFlush(plugin, project);
	};

	/** Rewrites only the title page, leaving the body byte-identical. */
	const writeTitlePage = (title: TitlePage) => {
		const lines = text.split(/\r?\n/);
		const { bodyStart } = splitTitlePage(lines);
		const rendered = renderTitlePage(title);
		const body = lines.slice(bodyStart);
		write([...rendered, '', ...body].join('\n'));
	};

	const setTitleField = (field: keyof TitlePage, value: string) =>
		writeTitlePage({ ...parsed.titlePage, [field]: value });

	// Scene notes whose heading is gone from the script. Never auto-deleted —
	// they may carry notes and relationships that only a human should discard.
	const orphans = (() => {
		const live = liveSceneIds(parsed);
		return plugin.indexer
			.getAll('scene', project.root)
			.filter((r) => r.sceneId !== '' && !live.has(r.sceneId));
	})();

	// A scene's writing lives inside its act's stretch of the script, so one
	// sitting outside every `#` section has nowhere to belong.
	const actless = parsed.scenes.filter((s) => (s.sectionPath[0]?.trim() ?? '') === '');

	const sceneNotes = plugin.indexer.getAll('scene', project.root);
	const sceneNote = (scene: ParsedScene): EntityRecord | undefined =>
		sceneNotes.find((r) => r.sceneId === scene.loomId);

	const openThisScene = (line: number) => openSceneAtLine(plugin, view, project.root, parsed, text, line);

	// --- Outline panel ----------------------------------------------------
	// Every top-level section already carrying its stable id — `ensureSceneIds`
	// gives one to every level-1 section, so the only way one's missing here is
	// the brief window before the load-time commit pass finishes.
	const actSections = parsed.sections.filter(
		(sec): sec is typeof sec & { loomId: string } => sec.level === 1 && sec.loomId !== null
	);
	const actNoteByLoomId = new Map(
		plugin.indexer.getAll('act', project.root).map((r) => [r.actId, r])
	);
	/** Every scene inside one act's own stretch of the script — the same
	 *  `[act line, next top-level section)` boundary `reorderScenesInSection`
	 *  and `actScriptText` use. */
	const actScenes = (sec: (typeof actSections)[number]): ParsedScene[] => {
		const end = nextTopSectionLine(parsed, sec.line) ?? Infinity;
		return parsed.scenes.filter((s) => s.line > sec.line && s.line < end);
	};
	/** Cues as the names of the characters' notes; one no note has as it's written. */
	const castNotes = plugin.indexer.byName('character', project.root);
	const castNames = (cues: string[]) => [
		...new Set(cues.map((cue) => castNotes.get(cue.trim().toLowerCase())?.name ?? cue)),
	];
	// --- Pagination ---------------------------------------------------------
	// The PDF puts the title page first, so the preview must too — otherwise
	// every page number in the app is one off from the exported file.
	const titleFirst = hasTitlePage(parsed.titlePage);
	const pages = titleFirst ? [[] as typeof bodyPages[number], ...bodyPages] : bodyPages;
	const pageCount = Math.max(1, pages.length);
	const currentPage = Math.min(Math.max(1, page), pageCount);
	/** Real page range of a scene, from the same layout as the PDF. */
	const scenePages = (scene: ParsedScene): string =>
		parsed ? pageRange(bodyPages, scene.line, sceneEndLine(parsed, scene), titleFirst ? 1 : 0) : '—';
	/** The page an act-boundary break shows against — `layoutPages` (pdf.ts)
	 *  drops the break itself from every page's own element list (it only
	 *  ever forces the NEXT one to start fresh), so unlike `scenePages` this
	 *  can't look for its own line among `bodyPages`; it finds the first page
	 *  whose own content starts after the break's line instead, i.e. the page
	 *  the break actually produces. A TRAILING break (nothing left in the
	 *  document to start a next page) falls back to the page it sits at the
	 *  END of — the last page whose own content comes before it — so it still
	 *  reads as a real page instead of a bare dash; only a script with
	 *  nothing in it at all falls through both. */
	const pageBreakPage = (line: number): string => {
		for (let i = 0; i < bodyPages.length; i++) {
			const first = bodyPages[i][0];
			if (first && first.line > line) return String(i + 1 + (titleFirst ? 1 : 0));
		}
		for (let i = bodyPages.length - 1; i >= 0; i--) {
			const pageEls = bodyPages[i];
			if (pageEls.length > 0 && pageEls[pageEls.length - 1].line < line) {
				return String(i + 1 + (titleFirst ? 1 : 0));
			}
		}
		return '—';
	};
	/** The acts and the page breaks between them, in the text's order. Only a
	 *  break between two acts is one: any other is a part of its scene. */
	const outlineRows = (): (OutlineAct | OutlineBreak)[] =>
		[
			...actSections.map((sec) => {
				const scenes = actScenes(sec);
				return {
					line: sec.line,
					id: sec.loomId,
					title: sec.text.trim(),
					note: actNoteByLoomId.get(sec.loomId),
					pages: tn('view.script.sceneCount', scenes.length),
					cast: castNames(scenes.flatMap((scene) => scene.characters)),
					beats: scenes.flatMap((scene) =>
						scene.loomId === null
							? []
							: {
									id: scene.loomId,
									title: scene.heading,
									note: sceneNote(scene),
									pages: t('view.entity.script.pageAbbrev', { range: scenePages(scene) }),
									cast: castNames(scene.characters),
								}
					),
				};
			}),
			...parsed.pageBreaks.flatMap(({ line, loomId }) =>
				loomId === null
					? []
					: { line, id: loomId, pages: t('view.entity.script.pageAbbrev', { range: pageBreakPage(line) }) }
			),
		].sort((a, b) => a.line - b.line);
	const moveScene = (id: string, act: string, before: string | null) =>
		write(moveSceneToSection(text, id, act, before));

	// --- Search -------------------------------------------------------------
	const annotationSpans = findAnnotationSpans(text);
	const matches = scriptSearchMatches(text, annotationSpans, scriptNotes, query);
	/** Line index a character offset falls on. */
	const lineAt = (offset: number) => text.slice(0, offset).split('\n').length - 1;

	/** The 1-based typeset page a line renders on. */
	const pageOfLine = (line: number) => pageOfLineIn(bodyPages, line, titleFirst ? 1 : 0);

	const gotoMatch = (index: number) => {
		if (matches.length === 0) return;
		const next = ((index % matches.length) + matches.length) % matches.length;
		setMatchIndex(next);
		const m = matches[next];
		if (m.kind === 'text') {
			setOpenComment(null);
			setHighlightedAnnotationId(null);
			scrollToPage(pageOfLine(lineAt(m.offset)));
			return;
		}
		const span = annotationSpans.find((s) => s.id === m.id);
		if (!span) return;
		if (m.kind === 'altOption') {
			setOpenComment(null);
			setHighlightedAnnotationId(m.id);
		} else {
			setHighlightedAnnotationId(null);
		}
		scrollToPage(pageOfLine(lineAt(span.from)));
		if (m.kind === 'comment') {
			window.requestAnimationFrame(() => {
				const icon = pagesRef.current?.querySelector(`[data-loom-annotation-id="${m.id}"]`);
				if (icon instanceof HTMLElement) handleOpenComment(m.id, icon.getBoundingClientRect());
			});
		}
	};

	/** Scrolls the preview to a page (the pages all exist; navigation moves). */
	const scrollToPage = (target: number, behavior: ScrollBehavior = 'smooth') => {
		setPage(target);
		window.requestAnimationFrame(() => {
			const container = pagesRef.current;
			const el = container?.querySelector(`[data-page="${target}"]`);
			// `scrollIntoContainer`, never `Element.scrollIntoView` — the latter
			// cascades through every scrollable ancestor by default, dragging
			// the outer view's own scroll along with it on every search/nav jump.
			if (container && el instanceof HTMLElement) scrollIntoContainer(container, el, behavior);
		});
	};

	const jumpToLine = (line: number) => scrollToPage(pageOfLine(line));

	/** Jumps to the title page: page 1 of the preview once anything is on it,
	 *  otherwise its form above the tabs, opened. */
	const jumpToTitlePage = () => {
		if (mode === 'pages' && titleFirst) {
			scrollToPage(1);
			return;
		}
		const el = titleDetailsRef.current;
		if (!el) return;
		el.open = true;
		el.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	/** Scrolls the outer view so the tabs row lands at the top — called on
	 *  every tab click, independent of whether the mode actually changes
	 *  (a re-click on the already-active tab still scrolls). */
	const scrollTabsIntoView = () => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	const clickTab = (next: typeof mode) => {
		scrollTabsIntoView();
		setMode(next);
	};

	// --- Menus --------------------------------------------------------------

	/**
	 * Saves an export wherever the user says.
	 *
	 * Prefers the browser's native save dialog (`showSaveFilePicker`), which is
	 * a real OS file chooser and can write anywhere — including outside the
	 * vault, which is the point of an export. Falls back to a download, and
	 * finally to writing beside the script, so the action always completes.
	 *
	 * `data` may still be on its way: the dialog has to open right on the click,
	 * so a slow export is awaited behind it.
	 */
	const saveExport = async (name: string, data: Promise<Uint8Array> | string, mime: string) => {
		const getBytes = async () => (typeof data === 'string' ? new TextEncoder().encode(data) : await data);
		const picker = (
			window as unknown as {
				showSaveFilePicker?: (options: unknown) => Promise<{
					createWritable: () => Promise<{ write: (d: BlobPart) => Promise<void>; close: () => Promise<void> }>;
				}>;
			}
		).showSaveFilePicker;
		const ext = name.slice(name.lastIndexOf('.'));
		if (typeof picker === 'function') {
			try {
				const handle = await picker({
					suggestedName: name,
					types: [{ description: ext.toUpperCase().slice(1), accept: { [mime]: [ext] } }],
				});
				const bytes = await getBytes();
				const writable = await handle.createWritable();
				await writable.write(new Blob([bytes as BlobPart], { type: mime }));
				await writable.close();
				new Notice(t('view.script.exportedNotice', { name }));
				return;
			} catch (err) {
				// A cancelled dialog throws AbortError — that's a choice, not a
				// failure, so it must not fall through to writing a file anyway.
				if ((err as { name?: string }).name === 'AbortError') return;
				console.error('Loom Loom: save dialog failed, falling back', err);
			}
		}
		const bytes = await getBytes();
		try {
			const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
			const link = createEl('a');
			link.href = url;
			link.download = name;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
			new Notice(t('view.script.exportedNotice', { name }));
		} catch (err) {
			console.error('Loom Loom: export download failed, writing into the vault', err);
			const folder = file.parent?.path ?? '';
			const path = normalizePath(folder === '' ? name : `${folder}/${name}`);
			try {
				const existing = plugin.app.vault.getFileByPath(path);
				if (existing) await plugin.app.vault.modifyBinary(existing, bytes.buffer as ArrayBuffer);
				else await plugin.app.vault.createBinary(path, bytes.buffer as ArrayBuffer);
				new Notice(t('view.script.exportedToPath', { path }));
			} catch (err2) {
				console.error('Loom Loom: export failed', err2);
				new Notice(t('view.script.exportWriteFailed'));
			}
		}
	};

	/**
	 * Imports an external .fountain over this project's script.
	 *
	 * Destructive to the SCRIPT and only to the script: the current text is
	 * replaced wholesale. Entities are never touched — characters and locations
	 * already in the project keep their pages, descriptions and relationships,
	 * and the incoming script simply references them by name. Anything it names
	 * that doesn't exist yet is created.
	 *
	 * Scene notes are the subtle part, so the confirmation spells it out. An
	 * incoming file that still carries its `[[loom:…]]` markers re-attaches
	 * exactly. One that lost them (the export → edit elsewhere → import round
	 * trip) is matched back by heading text — see `reattachSceneIds`, the one
	 * place heuristics are the right answer. Whatever stays unmatched leaves its
	 * old Scene note behind as an orphan; nothing is deleted.
	 */
	const importScript = (raw: string, sourceName: string) => {
		// Matched against the CURRENT script rather than the Scene notes: it
		// carries the exact ids and the exact heading text, where a note's name
		// is a derived label the user may since have edited.
		const known = parsed.scenes
			.filter((sc): sc is ParsedScene & { loomId: string } => sc.loomId !== null)
			.map((sc) => ({ id: sc.loomId, heading: sc.heading }));
		// Top-level sections (acts) need the same recovery: an export → edit
		// elsewhere → import round trip strips their `[[loom:…]]` markers too, and
		// without reattaching them every reimport orphaned the old Act notes
		// (silently losing their display titles).
		const knownSections = parsed.sections
			.filter((sec): sec is typeof sec & { loomId: string } => sec.level === 1 && sec.loomId !== null)
			.map((sec) => ({ id: sec.loomId, title: sec.text }));
		const incoming = parseFountain(raw);
		const sceneResult = reattachSceneIds(raw, known);
		const sectionResult = reattachSectionIds(sceneResult.text, knownSections);
		const result = { ...sceneResult, text: sectionResult.text };

		const cast = plugin.indexer.byName('character', project.root);
		const newCast = incoming.characters.filter((c) => !cast.has(c.trim().toLowerCase()));

		const lines = [
			t('view.script.replaceSummary', {
				name: sourceName,
				scenes: parsed.scenes.length,
				pages: pageCount,
				newScenes: incoming.scenes.length,
			}),
			'',
			t('view.script.replaceTextWarning'),
			'',
			t('view.script.replaceEntitiesNote'),
		];
		if (newCast.length > 0) lines.push('', t('view.script.newCharactersToCreate', { list: newCast.join(', ') }));
		if (known.length > 0 || knownSections.length > 0) {
			lines.push(
				'',
				result.matched > 0
					? tn('view.script.scenesReattached', result.matched)
					: t('view.script.noScenesReattached'),
				sectionResult.matched > 0
					? tn('view.script.actsReattached', sectionResult.matched)
					: t('view.script.noActsReattached'),
				t('view.script.orphanNote')
			);
		}

		new ConfirmModal(
			plugin.app,
			t('view.script.replaceScriptTitle'),
			lines.join('\n'),
			() =>
				void (async () => {
					try {
						// One buffer mutation + flush replaces the old two-write
						// sequence (a direct `vault.modify` immediately followed by
						// `commit`'s own renumber/clean/sync pass) — `ensureSceneIds`
						// here covers any newly-imported heading `reattachSceneIds`
						// didn't match against a known scene, `flushScriptBufferNow`'s
						// own `prepareScriptText` pipeline covers the rest.
						const withIds = ensureSceneIds(result.text);
						mutateScriptBuffer(plugin, project, () => withIds.text);
						await flushScriptBufferNow(plugin, project);
						await pushActTitles(plugin, project);
						new Notice(tn('view.script.importedNotice', incoming.scenes.length, { name: sourceName }));
					} catch (err) {
						console.error('Loom Loom: import failed', err);
						new Notice(t('view.script.importFailed'));
					}
				})(),
			t('view.script.replaceScriptCta')
		).open();
	};

	/** Opens the OS file picker for a Fountain file and imports what comes back. */
	const pickImport = () => {
		const input = createEl('input', { type: 'file' });
		input.accept = '.fountain,.spmd,.txt';
		input.addEventListener('change', () => {
			const picked = input.files?.[0];
			if (!picked) return;
			void picked.text().then((raw) => importScript(raw, picked.name));
		});
		input.click();
	};

	/**
	 * The script's single action menu. One button rather than a row of icons:
	 * these are all "what to do with the file", and an "Export" label over a
	 * menu that also imports and opens externally was actively misleading.
	 *
	 * Note there is no "Open with…" entry: Electron exposes no cross-platform
	 * app-chooser dialog, so the honest options are the OS default app, or
	 * revealing the file so the system's own file manager can offer its "Open
	 * with" menu. Both hand over the LIVE file, which an external editor writes
	 * back to in place — so the loom ids are never stripped there. Stripping
	 * belongs to export, which produces a copy.
	 */
	const actionMenu = () => {
		const stem = file.basename;
		const menu = new Menu();
		menu.addItem((i) =>
			i
				.setTitle(t('view.script.openInDefaultApp'))
				.setIcon('external-link')
				.onClick(() => systemOpen(plugin.app, 'openWithDefaultApp', file.path))
		);
		menu.addItem((i) =>
			i
				.setTitle(t('common.showInSystemExplorer'))
				.setIcon('folder-open')
				.onClick(() => systemOpen(plugin.app, 'showInFolder', file.path))
		);
		menu.addSeparator();
		menu.addItem((i) =>
			i
				.setTitle(t('view.script.exportAsPdf'))
				.setIcon('file-text')
				.onClick(() => {
					const pdf = renderScreenplayPdf(parsed).then(({ bytes, complete }) => {
						if (!complete) new Notice(t('view.script.pdfLettersMissing'), 10_000);
						return bytes;
					});
					void saveExport(`${stem}.pdf`, pdf, 'application/pdf');
				})
		);
		menu.addItem((i) =>
			i
				.setTitle(t('view.script.exportAsFountain'))
				.setIcon('file-down')
				.onClick(() =>
					void saveExport(
						`${stem}.fountain`,
						stripAnnotationMarkers(stripEntityLinksForDisplay(stripLoomIds(text))),
						'text/plain'
					)
				)
		);
		menu.addSeparator();
		menu.addItem((i) => i.setTitle(t('view.script.importScriptAction')).setIcon('file-up').onClick(pickImport));
		return menu;
	};

	const titleField = (label: string, field: keyof TitlePage, placeholder = '') => (
		<label className="loom-field">
			<span className="loom-field-label">{label}</span>
			<input
				type="text"
				placeholder={placeholder}
				defaultValue={parsed.titlePage[field] as string}
				onBlur={(e) => {
					if (e.target.value !== parsed.titlePage[field]) setTitleField(field, e.target.value);
				}}
			/>
		</label>
	);

	/** Nothing written yet but, maybe, the title page. */
	const scriptEmpty = parsed.scenes.length === 0 && !parsed.sections.some((sec) => sec.level === 1);
	/** Opens what was made, except for an act made on the idea board, which
	 *  keeps the writer there. */
	const create = (type: 'scene' | 'act') =>
		new CreateEntityModal(plugin, type, project, {
			onCreated: mode === 'ideas' ? () => {} : (file) => view.openEntity(file.path),
		}).open();

	// The tutorial lights the Outline with "+ New scene".
	const tutBeat = tutorialStep === 'openBeat' && mode === 'outline';

	// The navigation panel's own tree, built by `buildNavTree` (below) from
	// the whole script; the Scene page's own mini nav panel calls the same
	// function bounded to just one scene's line range.
	const navTree: NavNode = buildNavTree(parsed);

	const unresolvedCommentRowsList = unresolvedCommentRows(text, scriptNotes.comments);
	const undecidedAltRowsList = undecidedAltRows(text, scriptNotes.altText);

	/** Both browser panels' own "jump to this text" action — closes whichever
	 *  side panel is open, switches to Pages if Outline is active, and
	 *  scrolls to the span's page. A comment span also opens its popover
	 *  (same "wait a frame, then find the rendered icon" lookup `gotoMatch`
	 *  uses); an alt-text span just highlights its icon — there's no popover
	 *  for alt-text, only the right-click picker. */
	const jumpToAnnotation = (span: AnnotationSpan) => {
		setPanel(null);
		setMode('pages');
		scrollToPage(pageOfLine(lineAt(span.from)));
		if (span.kind === 'comment') {
			setHighlightedAnnotationId(null);
			window.requestAnimationFrame(() => {
				const icon = pagesRef.current?.querySelector(`[data-loom-annotation-id="${span.id}"]`);
				if (icon instanceof HTMLElement) handleOpenComment(span.id, icon.getBoundingClientRect());
			});
		} else {
			setOpenComment(null);
			setHighlightedAnnotationId(span.id);
		}
	};

	const sidePanel = (
		<WriterPanel
			open={panel}
			onClose={() => setPanel(null)}
			comments={unresolvedCommentRowsList}
			alternatives={undecidedAltRowsList}
			onJump={jumpToAnnotation}
			scrollKey={file ? `loom-script-nav-scroll:${file.path}` : undefined}
		>
			{/* The title page has no line in the script to go to: it's a form of
			    its own above the pages (`jumpToTitlePage`). */}
			<PanelRow
				level="act"
				text={t('view.script.titlePage')}
				onOpen={jumpToTitlePage}
			/>
			{parsed.scenes.length === 0 ? <div className="loom-none">{t('view.script.noScenesYet')}</div> : null}
			{renderNavTreeNode(navTree, 0, jumpToLine)}
		</WriterPanel>
	);

	return (
		<ViewShell
			view={view}
			project={project}
			title={scriptLabel()}
			railActive="script"
			tutorialPage="doc"
			titleExtra={
				<div className="loom-script-actions">
					{scriptEmpty ? null : (
						<span className="loom-writer-stat">
							{tn('view.script.sceneCount', parsed.scenes.length)} · {tn('view.script.pageCountLabel', pageCount)}
						</span>
					)}
					<MoreButton menu={actionMenu} />
				</div>
			}
		>
			<div className="loom-writer-main">
					<details className="loom-script-section" ref={titleDetailsRef}>
						<summary>
							<Caret open={false} />
							{t('view.script.titlePage')}
						</summary>
						<div className="loom-field-group">
							{titleField(t('project.createEntity.titleLabel'), 'title', project.name)}
							{titleField(t('view.script.titlePageField.credit'), 'credit', t('view.script.creditDefault'))}
							{titleField(t('view.script.titlePageField.author'), 'author')}
							{titleField(t('view.script.titlePageField.draftDate'), 'draftDate')}
							{titleField(t('view.script.titlePageField.source'), 'source')}
							{titleField(t('view.script.titlePageField.contact'), 'contact')}
							{titleField(t('view.script.titlePageField.copyright'), 'copyright')}
							{/* `Notes:` is a real Fountain title-page key, so it stays —
							    but it's an author's note ABOUT the script, which no
							    renderer prints on the title page. That's why it never
							    shows up in the preview or the PDF. */}
							{titleField(t('project.notes'), 'notes')}
						</div>
					</details>

					<div className="loom-writer-tabs" ref={tabsRef}>
						<WriterTabs value={mode} tabs={SCRIPT_TABS} onPick={clickTab} step={tutorialStep} />
						{mode === 'pages' && !scriptEmpty ? (
							<>
								{/* Pages only: nothing else shows what they lead to. */}
								<WriterPanelToggles open={panel} onToggle={setPanel} nav />
								<SearchNav
									placeholder={t('view.script.searchPlaceholder')}
									query={query}
									onQuery={(q) => {
										setQuery(q);
										setMatchIndex(0);
									}}
									onEnter={(e) => {
										e.preventDefault();
										gotoMatch(e.shiftKey ? matchIndex - 1 : matchIndex + 1);
									}}
									matchCount={matches.length}
									onPrev={() => gotoMatch(matchIndex - 1)}
									onNext={() => gotoMatch(matchIndex + 1)}
								/>
								<MatchStat query={query} count={matches.length} index={matchIndex} />
							</>
						) : null}
						<div className="loom-shell-spacer" />
						{scriptEmpty && mode !== 'ideas' ? null : mode === 'pages' ? (
							<PageNav current={currentPage} count={pageCount} onGo={scrollToPage} />
						) : (
							// The same dialogs the entity list's "New scene"/"New act" open.
							// A scene starts from a card on the idea board, and an act made
							// there keeps the writer on it.
							<>
								{mode === 'outline' ? (
									<AddButton
										label={newEntityTitle('scene')}
										onClick={() => create('scene')}
										lit={tutBeat}
									/>
								) : null}
								<AddButton
									label={newEntityTitle('act')}
									onClick={() => create('act')}
								/>
								{mode === 'outline' ? (
									<AddButton label={t('view.script.newPageBreakAction')} onClick={() => write(appendPageBreak(text))} />
								) : null}
							</>
						)}
					</div>

					{tutBeat ? <StartCue inline text={t('tutorial.openScene')} /> : null}
					{mode === 'ideas' ? (
						<IdeaBoard
							view={view}
							project={project}
							acts={outlineRows().filter((row): row is OutlineAct => 'beats' in row)}
							saved={scriptNotes.ideas}
							onMoveBeat={moveScene}
						/>
					) : scriptEmpty ? (
						<EmptyPage icon={SCRIPT_ICON} color={plugin.settings.groupColor} text={t('view.script.empty')}>
							<button className="mod-cta" onClick={() => create('scene')}>
								{newEntityTitle('scene')}
							</button>
							<AddButton icon="file-up" label={t('view.script.importScriptAction')} onClick={pickImport} />
						</EmptyPage>
					) : mode === 'outline' ? (
						<Outline
							view={view}
							project={project}
							rows={outlineRows()}
							type="scene"
							first={
								<OutlineLine
									caret={null}
									name={t('view.script.titlePage')}
									onOpen={jumpToTitlePage}
									end={titleFirst ? t('view.entity.script.pageAbbrev', { range: '1' }) : '—'}
								/>
							}
							lit={tutBeat}
							onOrder={(ids) => write(reorderTopLevelEntries(text, ids))}
							onMoveBeat={moveScene}
							onRemoveBreak={(id) => write(removePageBreak(text, id))}
						/>
					) : (
						// Every page in one scroller, like a PDF viewer: the page box
						// navigates by scrolling to a page rather than swapping which
						// one exists, so reading straight through still works.
						<div className="loom-screenplay" ref={pagesRef}>
							{sidePanel}
							{titleFirst ? (
								// Mirrors the PDF's title page: title a third down,
								// credits under it, contact and draft date lower-left.
								<div className="loom-screenplay-page loom-sp-titlepage" data-page={1}>
									<div className="loom-sp-title">{parsed.titlePage.title}</div>
									{[parsed.titlePage.credit, parsed.titlePage.author, parsed.titlePage.source]
										.filter((v) => v.trim() !== '')
										.map((v, j) => (
											<div key={j} className="loom-sp-byline">
												{v}
											</div>
										))}
									<div className="loom-sp-lowerleft">
										{[parsed.titlePage.draftDate, parsed.titlePage.contact, parsed.titlePage.copyright]
											.filter((v) => v.trim() !== '')
											.map((v, j) => (
												<div key={j}>{v}</div>
											))}
									</div>
								</div>
							) : null}
							<PagesPreviewBody
								pages={bodyPages}
								startPageNumber={titleFirst ? 2 : 1}
								query={query}
								rawText={text}
								comments={scriptNotes.comments}
								altText={scriptNotes.altText}
								onOpenComment={handleOpenComment}
								onCycleAlt={handleCycleAlt}
								onOpenAltMenu={handleOpenAltMenu}
								onOpenScene={openThisScene}
								highlightedAnnotationId={highlightedAnnotationId}
							/>
						</div>
					)}
					{openComment ? (
						<CommentPopover
							anchorRect={openComment.rect}
							entries={scriptNotes.comments[openComment.id] ?? []}
							onSaveEntry={(index, text) => handleSaveCommentEntry(openComment.id, index, text)}
							onToggleResolvedEntry={(index) => handleToggleCommentResolved(openComment.id, index)}
							onDeleteEntry={(index) => handleDeleteCommentEntry(openComment.id, index)}
							onAddEntry={(text) => handleAddCommentReply(openComment.id, text)}
							onClose={handleCloseComment}
						/>
					) : null}


					{actless.length > 0 ? (
						<Field label={t('view.script.scenesWithoutAct')} count={actless.length} className="loom-writer-strip">
							<div className="loom-chips">
								{actless.map((s) => {
									const note = sceneNote(s);
									return (
										<EntityChip
											key={s.loomId ?? s.line}
											plugin={plugin}
											record={note ?? null}
											label={s.heading}
											onOpen={note ? () => view.openEntity(note.path) : undefined}
										/>
									);
								})}
							</div>
							<span className="loom-none">
								{t('view.script.scenesWithoutActHint')}
							</span>
						</Field>
					) : null}
					{orphans.length > 0 ? (
						<Field
							label={t('view.script.scenesNoLongerInScript')}
							count={orphans.length}
							className="loom-writer-strip"
						>
							<div className="loom-chips">
								{orphans.map((o) => (
									<EntityChip key={o.path} plugin={plugin} record={o} onOpen={() => view.openEntity(o.path)} />
								))}
							</div>
							<span className="loom-none">{t('view.script.scenesNoLongerHint')}</span>
						</Field>
					) : null}
			</div>
		</ViewShell>
	);
}

/**
 * Wraps search matches in `<mark>` inside already-rendered HTML.
 *
 * Splits on tags first so a query like "strong" can't match inside `<strong>`
 * and corrupt the markup.
 */
export function highlight(html: string, query: string): string {
	const needle = query.trim();
	if (needle === '') return html;
	const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(escaped, 'gi');
	return html
		.split(/(<[^>]*>)/)
		.map((part) => (part.startsWith('<') ? part : part.replace(re, (m) => `<mark>${m}</mark>`)))
		.join('');
}

/**
 * The Pages-preview page-rendering loop, shared by the main Script view and
 * the Act/Scene pages' Script sections (entity-view.tsx). Owns `data-line` on
 * every element (margin-icon placement and exact-line search scrolling use
 * it) and the comment/alt-text margin icons in the page's unused 1in right
 * margin (`.loom-sp-annotation-icons`) — a sibling of each `<p>`, not a child
 * (that would collide with `dangerouslySetInnerHTML`), both inside one
 * `.loom-sp-line-wrap`, which has no margin/padding so the `<p>` margins
 * still collapse through it.
 */
export function PagesPreviewBody({
	pages,
	startPageNumber,
	query,
	rawText,
	comments,
	altText,
	onOpenComment,
	onCycleAlt,
	onOpenAltMenu,
	onOpenScene,
	highlightedAnnotationId,
}: {
	pages: FountainElement[][];
	/** Page number to label the FIRST entry of `pages` with (the main Script
	 *  view's own pagination — 2 when a title page precedes it, else 1).
	 *  `null` suppresses page-number rendering — the Scene/Act excerpt
	 *  previews have no real page number of their own to show. */
	startPageNumber: number | null;
	query: string;
	/** The full raw document/excerpt text these `pages` were laid out from —
	 *  needed to resolve each element's line to whichever annotation spans
	 *  START there (`findAnnotationSpans` works in character-offset space,
	 *  not per-element). */
	rawText: string;
	comments: Record<string, CommentEntry[]>;
	altText: Record<string, AltTextEntry>;
	onOpenComment: (id: string, anchorRect: DOMRect) => void;
	onCycleAlt: (id: string) => void;
	onOpenAltMenu: (id: string) => void;
	/** Right-click "Open this scene" on a line — `line` is whatever line
	 *  numbering `rawText` itself uses (the main Script view's own Pages
	 *  passes absolute script lines; Act's own Pages passes lines relative
	 *  to its own excerpt) — the caller resolves it, this component only
	 *  ever hands back the clicked element's own `el.line`. Optional: the
	 *  Scene page's own excerpt preview never passes it — a right-click
	 *  there would only ever resolve back to the scene already being read. */
	onOpenScene?: (line: number) => void;
	/** A marker id a search match currently points at — its icon gets a
	 *  highlight class (an alt-text match's icon, or a comment's icon while
	 *  its popover is being auto-opened) without touching the document. */
	highlightedAnnotationId?: string | null;
}): ReactElement {
	const spansByLine = new Map<number, AnnotationSpan[]>();
	for (const s of findAnnotationSpans(rawText)) {
		const ln = rawText.slice(0, s.from).split('\n').length - 1;
		const list = spansByLine.get(ln);
		if (list) list.push(s);
		else spansByLine.set(ln, [s]);
	}
	// Comment ids still needing attention — fed to `wrapAnnotationMarkersForDisplay`
	// so its span-box class matches the live editor's own persistent tint.
	const unresolvedCommentIds = new Set(
		Object.entries(comments)
			.filter(([, entries]) => isUnresolvedComment('comment', entries))
			.map(([id]) => id)
	);
	return (
		<>
			{pages.map((elements, i) => {
				const number = startPageNumber === null ? null : i + startPageNumber;
				return (
					<div key={i} className="loom-screenplay-page" data-page={number ?? i + 1}>
						{number !== null ? <div className="loom-screenplay-pagenum">{number}.</div> : null}
						{elements.map((el, j) => {
							const html = highlight(
								wrapAnnotationMarkersForDisplay(
									renderInline(preventOrphans(stripEntityLinksForDisplay(elementText(el)))),
									highlightedAnnotationId ?? null,
									unresolvedCommentIds
								),
								query
							);
							const lineSpans = spansByLine.get(el.line) ?? [];
							return (
								<div
									key={j}
									className="loom-sp-line-wrap"
									data-line={el.line}
									onContextMenu={
										onOpenScene
											? (e) => {
													e.preventDefault();
													const menu = new Menu();
													menu.addItem((i) =>
														i
															.setTitle(t('view.script.openThisSceneAction'))
															.setIcon('corner-up-right')
															.onClick(() => onOpenScene(el.line))
													);
													menu.showAtMouseEvent(e.nativeEvent);
												}
											: undefined
									}
								>
									{onOpenScene && el.type === 'scene-heading' ? (
										<button
											className="clickable-icon loom-paper-btn loom-paper-open"
											aria-label={t('view.script.openThisSceneAction')}
											onClick={() => onOpenScene(el.line)}
										>
											<Icon name="square-pen" />
										</button>
									) : null}
									{el.type === 'scene-heading' ? (
										<p className="loom-sp-scene-heading">
											<span dangerouslySetInnerHTML={{ __html: html }} />
											{el.sceneNumber ? <span className="loom-sp-scene-num">{el.sceneNumber}</span> : null}
										</p>
									) : (
										<p className={`loom-sp-${el.type}`} dangerouslySetInnerHTML={{ __html: html }} />
									)}
									{lineSpans.length > 0 ? (
										<span className="loom-sp-annotation-icons">
											{lineSpans.map((s) => {
												const entries = comments[s.id] ?? [];
												const unresolved = isUnresolvedComment(s.kind, entries);
												return (
													<button
														key={s.id}
														data-loom-annotation-id={s.id}
														data-loom-annotation-kind={s.kind}
														className={annotationButtonClass(highlightedAnnotationId === s.id)}
														aria-label={annotationLabel(s.kind)}
														onClick={(e) => {
															if (s.kind === 'comment') onOpenComment(s.id, e.currentTarget.getBoundingClientRect());
															else onCycleAlt(s.id);
														}}
														onContextMenu={(e) => {
															// Or the line's own "Open this scene" menu opens too.
															e.stopPropagation();
															if (s.kind !== 'alt') return;
															e.preventDefault();
															onOpenAltMenu(s.id);
														}}
													>
														<Icon name={annotationIcon(s.kind, unresolved)} />
													</button>
												);
											})}
										</span>
									) : null}
								</div>
							);
						})}
					</div>
				);
			})}
		</>
	);
}

/** One node in the script navigation tree — an act or a nested `##`/`###`
 *  section (a branch-tagged one carries its own `branchGroup`). */
export interface NavNode {
	title: string;
	line: number;
	branchGroup: string | null;
	/** The section's own hidden `[[loom:…]]` id — `null` for the synthetic
	 *  root node (`line: -1`) and for the brief window before a freshly
	 *  typed section gets one. Reordering a branch group needs this. */
	loomId: string | null;
	items: NavItem[];
}
export type NavItem =
	| { kind: 'scene'; scene: ParsedScene; items: NavItem[] }
	| { kind: 'section'; node: NavNode }
	| { kind: 'branchPoint'; id: string; items: NavItem[] };

/**
 * Builds the script navigation tree — every section LEVEL, not just the
 * top-level acts, and (optionally) bounded to `[startLine, endLine)` so
 * the Scene page's own mini nav panel can ask for just one scene's own
 * branching, reusing the exact same algorithm as the main Script view's full
 * tree.
 *
 * Walks sections and scenes together in document order (merged and
 * line-sorted) with a stack of currently-open sections, so a scene that
 * falls between two sibling `##` subsections stays attached to whichever one
 * actually precedes it, and content keeps its real reading order instead of
 * "every scene, then every child section" (which separate scenes/children
 * arrays would have produced).
 *
 * A branch-tagged section (`= branch: <id>`, see fountain.ts) is the one
 * exception to plain level-based nesting: it attaches under the nearest
 * SCENE seen so far (in document order, not just the current stack frame —
 * a run of several branch groups in a row, e.g. a reaction choice then an
 * item choice, all belong to the SAME preceding scene even though each
 * branch section's own frame gets pushed and popped in between), not the
 * enclosing act/section. Without this a `## Branch A` after a scene
 * heading rendered as a flush sibling of the act instead of nested under
 * that scene. An ordinary (untagged) nested section is unaffected — it still
 * nests by level exactly as before. A scene heading always belongs to the
 * nearest REAL (non-branch) section in turn — a branch holds prose, never a
 * further scene heading of its own — so hitting one closes any currently
 * open branch frame first (same reasoning as `parseFountain`'s own
 * `sectionStack` in fountain.ts), which is what keeps a scene written AFTER
 * a resolved choice point from staying nested inside the last branch.
 */
export function buildNavTree(parsed: ParsedScript, startLine = 0, endLine = Infinity): NavNode {
	const root: NavNode = { title: '', line: -1, branchGroup: null, loomId: null, items: [] };
	type SceneItem = Extract<NavItem, { kind: 'scene' }>;
	const stack: { node: NavNode; level: number }[] = [{ node: root, level: 0 }];
	let lastScene: SceneItem | null = null;
	const merged = [
		...parsed.sections
			.filter((s) => s.line >= startLine && s.line < endLine)
			.map((s) => ({
				line: s.line,
				kind: 'section' as const,
				level: s.level,
				title: s.text,
				branchGroup: s.branchGroup,
				loomId: s.loomId,
			})),
		...parsed.scenes
			.filter((s) => s.line >= startLine && s.line < endLine)
			.map((s) => ({ line: s.line, kind: 'scene' as const, scene: s })),
	].sort((a, b) => a.line - b.line);
	for (const m of merged) {
		if (m.kind === 'section') {
			while (stack.length > 1 && stack[stack.length - 1].level >= m.level) stack.pop();
			const top = stack[stack.length - 1];
			const node: NavNode = {
				title: m.title,
				line: m.line,
				branchGroup: m.branchGroup,
				loomId: m.loomId,
				items: [],
			};
			if (m.branchGroup !== null && lastScene) {
				// Every sibling sharing this decision point's identifier nests
				// under ONE shared parent (rather than sitting as flush siblings
				// under the scene), so the nav panel shows the decision point
				// itself — and how many of them a scene has — not just its
				// branches. Several groups in a row (a reaction choice, then an
				// item choice) each get their own parent; find-by-id rather than
				// "reuse the last one" copes with that even if they aren't
				// perfectly contiguous.
				let group = lastScene.items.find(
					(it): it is Extract<NavItem, { kind: 'branchPoint' }> =>
						it.kind === 'branchPoint' && it.id === m.branchGroup
				);
				if (!group) {
					group = { kind: 'branchPoint', id: m.branchGroup, items: [] };
					lastScene.items.push(group);
				}
				group.items.push({ kind: 'section', node });
			} else {
				top.node.items.push({ kind: 'section', node });
			}
			if (m.branchGroup === null) lastScene = null;
			stack.push({ node, level: m.level });
		} else {
			while (stack.length > 1 && stack[stack.length - 1].node.branchGroup !== null) stack.pop();
			const item: SceneItem = { kind: 'scene', scene: m.scene, items: [] };
			stack[stack.length - 1].node.items.push(item);
			lastScene = item;
		}
	}
	return root;
}

/**
 * Renders one nav item — a scene (its own button, plus any branch children
 * nested beneath it) or a section (recurses via `renderNavTreeNode`).
 *
 * Shared across all three nav panels — the main Script view's full tree, the
 * Act page's (bounded to that act), and the Scene page's (bounded to
 * that scene) — so they're genuinely the SAME navigation at different
 * scopes, not three separate implementations that could drift. `jump` is the
 * caller's own line-to-position logic (different for Script vs Pages mode,
 * and for how a bounded panel's absolute script line maps back to its own
 * excerpt's line numbering).
 */
export function renderNavTreeItem(item: NavItem, depth: number, jump: (line: number) => void): ReactElement {
	if (item.kind === 'section') return renderNavTreeNode(item.node, depth, jump);
	if (item.kind === 'branchPoint') {
		return (
			<div key={`branch-${item.id}`}>
				{/* Not clickable: a decision point has no line of its own, it's the
				    name its branches share (`= branch: <id>`). */}
				<div className="loom-field-label loom-panel-point">{item.id}</div>
				<div className="loom-panel-nest">
					{item.items.map((child) => renderNavTreeItem(child, depth + 1, jump))}
				</div>
			</div>
		);
	}
	return (
		<div key={item.scene.loomId ?? item.scene.line}>
			<PanelRow num={item.scene.index} text={item.scene.heading} onOpen={() => jump(item.scene.line)} />
			{item.items.length > 0 ? (
				<div className="loom-panel-nest">
					{item.items.map((child) => renderNavTreeItem(child, depth + 1, jump))}
				</div>
			) : null}
		</div>
	);
}

/** Renders one nav tree level, recursing into nested sections. `depth` 1 is
 *  a top-level act (styled like today); 2+ is a nested `##`/`###`
 *  section, indented and lighter-weight so it reads as a sub-level. A
 *  branch-tagged section gets its own modifier class too. */
export function renderNavTreeNode(node: NavNode, depth: number, jump: (line: number) => void): ReactElement {
	return (
		<div key={`${node.line}-${node.title}`}>
			{node.title !== '' ? (
				<PanelRow
					level={node.branchGroup !== null ? 'branch' : depth > 1 ? 'part' : 'act'}
					text={node.title}
					onOpen={() => jump(node.line)}
				/>
			) : null}
			<div className={depth > 0 ? 'loom-panel-nest' : undefined}>
				{node.items.map((item) => renderNavTreeItem(item, depth + 1, jump))}
			</div>
		</div>
	);
}

/** The lines of the script belonging to one scene, by its loom id. Trailing
 *  whitespace is kept: blank lines the user left at the end of a scene
 *  (including the one `insertBranch` writes after a `= gather`) are real
 *  landing lines for the Scene page, and `sceneEndLine` already finds the
 *  structural boundary however many blank lines separate scenes. */
export function sceneScriptText(script: string | null, sceneId: string): string | null {
	if (script === null || sceneId === '') return null;
	const parsed = parseFountain(script);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	if (!scene) return null;
	return script.split(/\r?\n/).slice(scene.line, sceneEndLine(parsed, scene)).join('\n');
}

/** The lines of the script belonging to one act (its `#` section line
 *  through every scene under it), by the section's loom id — the Act
 *  page's own Script section excerpt, mirroring `sceneScriptText`. */
export function actScriptText(script: string | null, actId: string): string | null {
	if (script === null || actId === '') return null;
	const parsed = parseFountain(script);
	const section = parsed.sections.find((sec) => sec.level === 1 && sec.loomId === actId);
	if (!section) return null;
	const lines = script.split(/\r?\n/);
	const endLine = nextTopSectionLine(parsed, section.line) ?? lines.length;
	return lines
		.slice(section.line, endLine)
		.join('\n')
		.replace(/\s+$/, '');
}

/**
 * Re-writes the script's centered act-title lines from the Act notes.
 *
 * Called when a display title is edited on an Act page, where the script
 * view may not even be open — without it the note and the script would silently
 * disagree until the script was next touched.
 */
export async function pushActTitles(plugin: LoomLoomPlugin, project: ProjectDef): Promise<void> {
	const scriptFile = findScriptFile(plugin, project);
	if (!scriptFile) return;
	const titles = new Map<string, string>();
	for (const act of plugin.indexer.getAll('act', project.root)) {
		if (act.actId !== '') {
			titles.set(act.actId, act.displayTitle.trim() !== '' ? act.displayTitle : act.name);
		}
	}
	if (titles.size === 0) return;
	try {
		const raw = await plugin.app.vault.read(scriptFile);
		const next = applyDisplayTitles(raw, titles);
		if (next !== raw) await plugin.app.vault.modify(scriptFile, next);
	} catch (e) {
		console.error('Loom Loom: could not write act titles into the script', e);
	}
}

/**
 * Re-syncs Scene/Act notes from `raw` (`syncScenes`) and prunes the
 * comment/alt-text sidecar of any marker id no longer live in it — the
 * post-write half of `editScriptAndSync`, pulled out for the same reuse
 * reason as `prepareScriptText` above.
 */
export async function pruneOrphanedAnnotations(plugin: LoomLoomPlugin, project: ProjectDef, raw: string): Promise<void> {
	await syncScenes(plugin, project, parseFountain(raw), raw);
	pruneScriptNotes(plugin.app, project, raw);
}

// Registered once at module load so `script-buffer.ts` can run this same
// sync/prune pass after a flush without importing this module back (which
// would cycle — this file already imports `editScript`/`findScriptFile`/
// `prepareScriptText` FROM script-buffer.ts, above).
registerPostFlushHook(pruneOrphanedAnnotations);

/**
 * Like `editScript`, but also re-syncs Scene/Act notes from the result.
 *
 * `editScript` alone only rewrites the .fountain file — the notes' derived
 * fields (act link, location, cast, script order, …) are otherwise
 * re-synced only when the Script view itself is open and commits. Structural
 * edits made from elsewhere (the Act/Scene pages' own move/reorder/
 * delete/heading actions) need that sync to happen immediately, or the note
 * silently disagrees with the script until the Script view is next opened —
 * which is what made "move to another act" look broken from the Scene
 * page: the script moved, but the note's own act link never updated.
 */
export async function editScriptAndSync(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null
): Promise<boolean> {
	const changed = await editScript(plugin, project, (raw) => {
		const applied = apply(raw);
		return applied === null ? null : prepareScriptText(applied);
	});
	if (changed) {
		const scriptFile = findScriptFile(plugin, project);
		if (scriptFile) {
			const raw = await plugin.app.vault.read(scriptFile);
			await pruneOrphanedAnnotations(plugin, project, raw);
		}
	}
	return changed;
}

/** Replaces an alt-text span's wrapped content, wherever in the script it
 *  lives — used by every alt-text mutation handler above (cycling/drafting/
 *  accepting/editing an option): find the span in the whole buffer text and
 *  write it back via `mutateScriptBufferAndFlush`, like book-view.tsx's
 *  `replaceAltContentInBook`. */
export async function replaceAltContentInScript(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	id: string,
	text: string
): Promise<void> {
	await mutateScriptBufferAndFlush(plugin, project, (raw) => {
		const span = findAnnotationSpans(raw).find((s) => s.kind === 'alt' && s.id === id);
		if (!span) {
			console.error('Loom Loom: no text to put this wording in', id);
			return null;
		}
		return raw.slice(0, span.contentFrom) + text + raw.slice(span.contentTo);
	});
}

/** An alt-text span's current text in the shared script buffer — what every
 *  Fountain surface's `AnnotationIO.liveAltText` reads (the buffer takes
 *  every keystroke synchronously, so it's never behind the document). */
export function liveAltTextInScript(project: ProjectDef, id: string): string | null {
	const raw = readScriptBuffer(project);
	const span = raw === null ? undefined : findAnnotationSpans(raw).find((s) => s.kind === 'alt' && s.id === id);
	return raw !== null && span ? raw.slice(span.contentFrom, span.contentTo) : null;
}

/** Returns the `AnnotationIO` for the whole-script raw-text path. */
function scriptAnnotationIO(plugin: LoomLoomPlugin, project: ProjectDef | null): AnnotationIO {
	return {
		liveAltText: (id) => (project ? liveAltTextInScript(project, id) : null),
		replaceAlt: (id, text) => (project ? replaceAltContentInScript(plugin, project, id, text) : undefined),
		stripMarkers: (id) => (project ? stripAnnotationMarkerInScript(plugin, project, id) : undefined),
	};
}

/** Strips ONE marker pair by id, leaving its wrapped content untouched — the
 *  whole-script-text counterpart of `fountain-field.tsx`'s imperative
 *  `removeAnnotationMarkers` (a CM6 transaction dispatched through a live
 *  view), for the same reason `replaceAltContentInScript` above needs one:
 *  no live field to dispatch through, so this finds the span across the
 *  whole buffer text via `mutateScriptBufferAndFlush` instead. Mirrors
 *  `book-view.tsx`'s `stripAnnotationMarkerInBook`. */
export async function stripAnnotationMarkerInScript(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	id: string
): Promise<void> {
	await mutateScriptBufferAndFlush(plugin, project, (raw) => {
		const span = findAnnotationSpans(raw).find((s) => s.id === id);
		if (!span) return null;
		return raw.slice(0, span.from) + raw.slice(span.contentFrom, span.contentTo) + raw.slice(span.to);
	});
}

/** The confirmation detail for deleting `record` — Scene/Act/Chapter notes
 *  warn that their script or book text goes with them. */
export function deleteEntityMessage(project: ProjectDef, record: EntityRecord): string {
	switch (entityBacking(project, record)) {
		case 'script':
			return record.type === 'act' ? t('view.list.deleteMessageAct') : t('view.list.deleteMessageScene');
		case 'book':
			return record.type === 'act' ? t('view.list.deleteMessageBookAct') : t('view.list.deleteMessageBookChapter');
		default:
			return t('view.list.deleteMessageGeneral');
	}
}

/** Deletes an entity note — a script- or book-backed Scene/Act/Chapter takes
 *  its stretch of text (and, for an Act, its member notes) along with it. */
export async function deleteEntity(plugin: LoomLoomPlugin, project: ProjectDef, record: EntityRecord): Promise<void> {
	switch (entityBacking(project, record)) {
		case 'script':
			return deleteScriptEntity(plugin, project, record);
		case 'book':
			return deleteBookEntity(plugin, project, record);
		default:
			return deleteEntityNote(plugin, record);
	}
}

/** Renames a note. An act's or a chapter's name is its heading in the script or
 *  the book: it's written there, and the sync renames the note after it. False
 *  when nothing was renamed. */
export async function renameEntity(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	record: EntityRecord,
	rawName: string
): Promise<boolean> {
	const name = rawName.trim();
	if (name === '' || name === record.name) return false;
	switch (entityBacking(project, record)) {
		case 'script':
			// A scene is named by the parts of its heading, on its own page.
			if (record.type !== 'act') return false;
			await mutateScriptBufferAndFlush(plugin, project, (raw) => renameSectionTitle(raw, record.actId, name));
			return true;
		case 'book':
			await editBookAndSync(plugin, project, (raw) =>
				record.type === 'act'
					? renameBookActTitle(raw, record.actId, name)
					: renameBookChapterTitle(raw, record.chapterId, name)
			);
			return true;
		default:
			return renameEntityRecord(plugin, project, record, name);
	}
}

/** Which file backs a Scene/Act/Chapter note in this project, if any. Gated
 *  on the project's own kind, not just the record's ids — an Act carries an
 *  `actId` in both Writer sub-modes. */
export function entityBacking(project: ProjectDef, record: EntityRecord): 'script' | 'book' | null {
	if (
		features(project.config).script &&
		((record.type === 'act' && record.actId !== '') || (record.type === 'scene' && record.sceneId !== ''))
	) {
		return 'script';
	}
	if (
		features(project.config).book &&
		((record.type === 'act' && record.actId !== '') || (record.type === 'chapter' && record.chapterId !== ''))
	) {
		return 'book';
	}
	return null;
}

/**
 * Trashes a Scene or Act note AND removes its backing block from the
 * script — a scene/act note that survives a script removal (or vice
 * versa) just resurrects itself on the next `syncScenes` pass, so the two
 * have to go together. Deleting an Act cascades onto every Scene note
 * that pointed at it (`sceneAct`): the act's script block held their
 * headings too, so once it's gone those notes have nothing left to reflect
 * and are trashed rather than left as permanent orphans.
 */
export async function deleteScriptEntity(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	record: EntityRecord
): Promise<void> {
	if (record.type === 'scene' && record.sceneId !== '') {
		const sceneId = record.sceneId;
		// Deliberately `editScript`, not the shared-buffer path — there's
		// nothing useful to sync after a pure removal (no new heading to
		// create/update a note from, and the note being removed is trashed
		// a few lines down regardless), matching `removeBookAct`/
		// `removeBookChapter`'s identical choice of plain `editBook` over
		// `editBookAndSync` in book-view.tsx. `mutateScriptBufferAndFlush`
		// has no way to opt out of its own always-runs `pruneOrphanedAnnotations`
		// post-flush pass, so keeping this on the low-level primitive is what
		// preserves that choice rather than silently reversing it.
		await editScript(plugin, project, (raw) => removeScene(raw, sceneId));
	} else if (record.type === 'act' && record.actId !== '') {
		const actId = record.actId;
		const scenes = plugin.indexer.membersOfAct(record, 'scene');
		await editScript(plugin, project, (raw) => removeAct(raw, actId));
		for (const sc of scenes) await deleteEntityNote(plugin, sc);
	}
	await deleteEntityNote(plugin, record);
}

