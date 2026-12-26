import { TFile } from 'obsidian';
import { ComponentProps, ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import {
	BOOK_EXTENSION,
	BOOK_ICON,
	EntityRecord,
	FM,
	VIEW_PROSE,
	bookLabel,
	bySeq,
	newEntityTitle,
	pcGroupStub,
} from '../types';
import {
	ParsedBook,
	appendBookPageBreak,
	chapterBookText,
	ensureBookIds,
	findChapterMentions,
	liveBookActIds,
	liveBookChapterIds,
	moveBookChapterToAct,
	parseBook,
	removeBookAct,
	removeBookChapter,
	removeBookPageBreak,
	reorderBookTopLevelEntries,
} from '../prose';
import { ProjectDef, linkTargetOf } from '../indexer';
import { setEntityName, setLoomKey } from '../fm';
import { editVaultFile, readVaultFile } from '../write-queue';
import {
	CreateEntityModal,
	createEntity,
	deleteEntityNote,
	renameManagedFile,
	syncActNote,
	syncNotes,
} from '../project';
import { projectPath } from '../naming';
import { LoomFileReactView, LoomNavigator } from './react-view';
import { FindBox, useChapterFind } from './find';
import { MarkdownField } from './markdown-field';
import {
	Icon,
	ViewShell,
	buildEntityLinkNames,
	buildLinkTargetLabels,
	openEntityLink,
	scrollIntoContainer,
	EmptyPage,
	StartCue,
	WriterTabs,
	AddButton,
	Field,
	EntityChip,
} from './common';
import { IdeaBoard } from './idea-board';
import { useIndexVersion, usePersistedChoice, useVaultFileText, useWhenBack } from './hooks';
import { t, tn } from '../i18n';
import { advanceTutorial, currentTutorialStep } from '../tutorial';
import { AnnotationSpan, cleanAnnotationMarkers, findAnnotationSpans } from '../fountain';
import {
	undecidedAltRows,
	unresolvedCommentRows,
	useAnnotationHandlers,
	pruneScriptNotes,
} from './script-notes';
import { CommentPopover } from './annotation-popover';
import { Outline, OutlineAct, OutlineBreak } from './outline';
import { PanelRow, WriterPanel, WriterPanelKind, WriterPanelToggles } from './writer-panel';
import type { LinkOption } from './markdown-field';
import type LoomLoomPlugin from '../main';

const BOOK_TABS = ['pages', 'outline', 'ideas'] as const;

/**
 * The project's Book: `<root>/<Project>.loomprose`, registered like the
 * .loom home file rather than stored as markdown — same reason Fountain
 * can't be: the hidden `[[loom:<id>]]` section markers would otherwise
 * pollute Obsidian's wikilink index. Mirrors `scriptFilePath`.
 */
export function bookFilePath(project: ProjectDef): string {
	return projectPath(project, `${project.name}.${BOOK_EXTENSION}`);
}

/** The project's Book file, or null when it hasn't been created yet. */
export function findBookFile(plugin: LoomLoomPlugin, project: ProjectDef): TFile | null {
	return plugin.app.vault.getFileByPath(bookFilePath(project));
}

/** Creates an empty Book, seeded with nothing but a blank line — unlike
 *  Fountain's title page, prose has no per-project front matter of its own
 *  to seed. */
export async function createBookFile(plugin: LoomLoomPlugin, project: ProjectDef): Promise<TFile> {
	const existing = findBookFile(plugin, project);
	if (existing) return existing;
	return plugin.app.vault.create(bookFilePath(project), '');
}

/** Opens the page of the chapter with this id at `offset`, a character offset in its
 *  text: the right-click "Open this chapter" of the Book's and an act's Pages. The
 *  place is handed over in the `localStorage` key the Chapter page reads when it mounts
 *  (`pendingChapterScrollLineRef`, entity-view.tsx). Both fields show `chapterBookText`
 *  as is, so the offset needs no translating. */
export function openThisChapter(
	plugin: LoomLoomPlugin,
	project: ProjectDef | null | undefined,
	view: LoomNavigator,
	chapterId: string,
	offset: number
): void {
	if (!project) return;
	const record = plugin.indexer.getAll('chapter', project.root).find((r) => r.chapterId === chapterId);
	if (!record) return;
	window.localStorage.setItem(`loom-chapter-script-line:${record.path}`, String(offset));
	view.openEntity(record.path);
}

/**
 * Applies a change to the project's Book file. Mirrors `editScript`.
 *
 * Serialized per path (`queueWrite`): `replaceAltContentInBook`/
 * `stripAnnotationMarkerInBook` call this straight from an icon click, so
 * overlapping calls would otherwise each read before the other's write and
 * lose one (rapid alt-text clicks turned two options into the same text).
 * project.ts's `editBookFile` (the Act/Chapter creation modals) shares the
 * same queue.
 */
export async function editBook(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null
): Promise<boolean | null> {
	return editVaultFile(plugin.app, bookFilePath(project), apply, 'book');
}

/**
 * Mirrors the Book's Acts/Chapters into Act/Chapter entity notes.
 *
 * Matching is by each heading's `[[loom:<id>]]` marker, never by title —
 * exactly `syncScenes`'s own reasoning. Deliberately additive: creates
 * missing notes and updates existing ones, but never deletes — a heading
 * removed from the Book leaves its note behind as an orphan rather than
 * silently destroying whatever was written on it.
 */
export function syncActsChapters(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	parsed: ParsedBook,
	text: string
): Promise<void> {
	return syncNotes(plugin, project, (made) => syncActsChaptersNow(plugin, project, parsed, text, made));
}

async function syncActsChaptersNow(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	parsed: ParsedBook,
	text: string,
	made: Map<string, string>
): Promise<void> {
	// The book file itself is the resolve() source path for every chapter's
	// own `[[...]]` mentions below — any real file in the vault works as
	// context for `getFirstLinkpathDest`, and every chapter's mentions live
	// in this one file regardless of which chapter holds them.
	const bookPath = findBookFile(plugin, project)?.path ?? '';
	const dedupeRecords = (records: EntityRecord[]) => [...new Map(records.map((r) => [r.path, r])).values()];
	const sameLinks = (existingLinks: string[], records: EntityRecord[]) =>
		existingLinks.length === records.length && records.every((r, i) => existingLinks[i] === linkTargetOf(r));
	const existingActs = new Map<string, EntityRecord>();
	for (const record of plugin.indexer.getAll('act', project.root)) {
		if (record.actId !== '') existingActs.set(record.actId, record);
	}

	// Acts are structural — the Book owns them, created automatically exactly
	// like Fountain's own Act sync. The Book owns the title: the note is
	// renamed to follow its `#` line, mirroring `syncScenes`'s Act loop.
	const actById = new Map<string, EntityRecord>();
	const actsWithIds = parsed.acts.filter((a): a is typeof a & { loomId: string } => a.loomId !== null);
	for (let i = 0; i < actsWithIds.length; i++) {
		const act = actsWithIds[i];
		const seq = i + 1;
		const found = existingActs.get(act.loomId);
		if (found) {
			actById.set(act.loomId, await syncActNote(plugin, project, found, act.title, seq));
			continue;
		}
		if (plugin.holdsNoteRecreate(project.root, act.loomId)) continue;
		const created = await createEntity(plugin, project, 'act', {
			name: act.title,
			tag: '',
			date: '',
			notes: '',
		});
		made.set(created.path, act.loomId);
		await plugin.app.fileManager.processFrontMatter(created, (fm: Record<string, unknown>) => {
			setLoomKey(fm, FM.actId, act.loomId);
			setLoomKey(fm, FM.seq, seq);
		});
		actById.set(act.loomId, { ...pcGroupStub(project.root), path: created.path, name: act.title, type: 'act' });
	}

	const existingChapters = new Map<string, EntityRecord>();
	for (const record of plugin.indexer.getAll('chapter', project.root)) {
		if (record.chapterId !== '') existingChapters.set(record.chapterId, record);
	}

	const chaptersWithIds = parsed.chapters.filter((c): c is typeof c & { loomId: string } => c.loomId !== null);
	for (let i = 0; i < chaptersWithIds.length; i++) {
		const chapter = chaptersWithIds[i];
		const seq = i + 1;
		const act = chapter.actId !== null ? actById.get(chapter.actId) : undefined;

		// Entities named via a plain `[[...]]` wikilink anywhere in the
		// chapter's own body text — resolution-only, same as Fountain's
		// `@[...]` scene mentions (an unresolved name is just inert text,
		// never auto-created).
		const body = chapterBookText(text, chapter.loomId) ?? '';
		const resolved = findChapterMentions(body)
			.map((target) => plugin.indexer.resolve(target, bookPath))
			.filter((r): r is EntityRecord => r !== null);
		const cast = dedupeRecords(resolved.filter((r) => r.type === 'character'));
		const factionsHere = dedupeRecords(resolved.filter((r) => r.type === 'faction'));
		const itemsHere = dedupeRecords(resolved.filter((r) => r.type === 'item'));
		const mentionedLocations = dedupeRecords(resolved.filter((r) => r.type === 'location'));

		const found = existingChapters.get(chapter.loomId);
		if (found) {
			const sameAct = found.chapterAct === (act ? linkTargetOf(act) : '');
			const clean =
				found.name === chapter.title &&
				sameAct &&
				found.seq === seq &&
				sameLinks(found.chapterCast, cast) &&
				sameLinks(found.chapterFactions, factionsHere) &&
				sameLinks(found.chapterItems, itemsHere) &&
				sameLinks(found.chapterMentionedLocations, mentionedLocations);
			if (clean) continue;
			const file = plugin.app.vault.getFileByPath(found.path);
			if (!file) continue;
			const renamed = found.name !== chapter.title;
			await plugin.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				setLoomKey(fm, FM.chapterAct, act ? `[[${linkTargetOf(act)}]]` : '');
				setLoomKey(fm, FM.seq, seq);
				setLoomKey(
					fm,
					FM.chapterCast,
					cast.map((c) => `[[${linkTargetOf(c)}]]`)
				);
				setLoomKey(
					fm,
					FM.chapterFactions,
					factionsHere.map((f) => `[[${linkTargetOf(f)}]]`)
				);
				setLoomKey(
					fm,
					FM.chapterItems,
					itemsHere.map((it) => `[[${linkTargetOf(it)}]]`)
				);
				setLoomKey(
					fm,
					FM.chapterMentionedLocations,
					mentionedLocations.map((l) => `[[${linkTargetOf(l)}]]`)
				);
				if (renamed) setEntityName(fm, found.name, chapter.title);
			});
			if (renamed) await renameManagedFile(plugin, project, file, 'chapter', chapter.title);
			continue;
		}
		if (plugin.holdsNoteRecreate(project.root, chapter.loomId)) continue;
		const created = await createEntity(plugin, project, 'chapter', {
			name: chapter.title,
			tag: '',
			date: '',
			notes: '',
		});
		made.set(created.path, chapter.loomId);
		await plugin.app.fileManager.processFrontMatter(created, (fm: Record<string, unknown>) => {
			setLoomKey(fm, FM.chapterId, chapter.loomId);
			setLoomKey(fm, FM.chapterAct, act ? `[[${linkTargetOf(act)}]]` : '');
			setLoomKey(fm, FM.seq, seq);
			setLoomKey(
				fm,
				FM.chapterCast,
				cast.map((c) => `[[${linkTargetOf(c)}]]`)
			);
			setLoomKey(
				fm,
				FM.chapterFactions,
				factionsHere.map((f) => `[[${linkTargetOf(f)}]]`)
			);
			setLoomKey(
				fm,
				FM.chapterItems,
				itemsHere.map((it) => `[[${linkTargetOf(it)}]]`)
			);
			setLoomKey(
				fm,
				FM.chapterMentionedLocations,
				mentionedLocations.map((l) => `[[${linkTargetOf(l)}]]`)
			);
		});
	}
}

/**
 * Like `editBook`, but also brings the act and chapter notes in line with the result
 * at once: after a move or a new title they would otherwise go on naming the old act
 * until the Book is opened.
 *
 * While a chapter's text is being typed in (`typing`), headings in it wait for their
 * ids: see `pageEndLine` (prose.ts). They get them when it's left.
 */
export async function editBookAndSync(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	apply: (text: string) => string | null,
	typing = false
): Promise<boolean | null> {
	const changed = await editBook(plugin, project, (raw) => {
		const applied = apply(raw);
		if (applied === null) return null;
		// A comment or alternative that lost one of its two marks loses the other,
		// before both the write and the clean-up of its data.
		const marked = typing ? applied : ensureBookIds(applied, t('project.createEntity.untitledChapter')).text;
		const { text } = cleanAnnotationMarkers(marked);
		if (typing) known.set(bookFilePath(project), { text, elsewhere: bookChangedElsewhere(project) });
		return text;
	});
	if (changed) await syncBook(plugin, project);
	return changed;
}

/** Brings the notes and the comments file in line with the book as it's saved. */
async function syncBook(plugin: LoomLoomPlugin, project: ProjectDef): Promise<void> {
	const file = findBookFile(plugin, project);
	if (!file) return;
	const raw = await plugin.app.vault.read(file);
	await syncActsChapters(plugin, project, parseBook(raw), raw);
	pruneScriptNotes(plugin.app, project, raw);
}

/**
 * Trashes an Act or Chapter note and removes its part of the book, like
 * `deleteScriptEntity` (script-view.tsx) does for a script: the note stands for that
 * stretch of the file, so one can't stay without the other: nothing goes when the book
 * can't be written. Deleting an Act also trashes the notes of the chapters it held, since
 * their text is gone with it.
 */
export async function deleteBookEntity(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	record: EntityRecord
): Promise<void> {
	if (record.type === 'chapter' && record.chapterId !== '') {
		const chapterId = record.chapterId;
		if ((await editBook(plugin, project, (raw) => removeBookChapter(raw, chapterId))) === null) return;
	} else if (record.type === 'act' && record.actId !== '') {
		const actId = record.actId;
		const chapters = plugin.indexer.membersOfAct(record, 'chapter');
		if ((await editBook(plugin, project, (raw) => removeBookAct(raw, actId))) === null) return;
		for (const ch of chapters) await deleteEntityNote(plugin, ch);
	}
	await deleteEntityNote(plugin, record);
}

/** Act/Chapter loom ids currently orphaned — backed by a note but no
 *  matching heading in the Book any more. Never auto-deleted, surfaced to
 *  the caller only. Mirrors the orphan surfacing `script-view.tsx` does for
 *  Scene/Act. */
export function orphanedBookEntities(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	parsed: ParsedBook
): { acts: EntityRecord[]; chapters: EntityRecord[] } {
	const liveActs = liveBookActIds(parsed);
	const liveChapters = liveBookChapterIds(parsed);
	return {
		acts: plugin.indexer.getAll('act', project.root).filter((r) => r.actId !== '' && !liveActs.has(r.actId)),
		chapters: plugin.indexer
			.getAll('chapter', project.root)
			.filter((r) => r.chapterId !== '' && !liveChapters.has(r.chapterId)),
	};
}

/** Each book as it was last read, or left by typing in a chapter. A read that finds
 *  something else found a change made elsewhere; `elsewhere` counts those. */
const known = new Map<string, { text: string; elsewhere: number }>();

/** `changedElsewhere` (script-buffer.ts) for a book. */
export const bookChangedElsewhere = (project: ProjectDef): number => known.get(bookFilePath(project))?.elsewhere ?? 0;

/** The text of the project's book, re-read whenever the file changes. Shared by the
 *  Book and the Chapter and Act pages. */
export function useBookText(plugin: LoomLoomPlugin, project: ProjectDef | null): string | null {
	const path = project ? bookFilePath(project) : null;
	return useVaultFileText(plugin.app, path, (text) => {
		const last = path === null ? undefined : known.get(path);
		if (path !== null && last?.text !== text) known.set(path, { text, elsewhere: (last?.elsewhere ?? 0) + 1 });
	});
}

/** Replaces an alt-text span's wrapped content, wherever in the Book it
 *  lives — used by `useBookAnnotations`' `AltTextModal` callbacks
 *  (Draft/Accept/edit an option), which have no specific chapter's live CM6
 *  view to dispatch through (unlike `fountain-field.tsx`'s
 *  `replaceAltContent`, called through one known field's own ref): finding
 *  the span across the whole Book text and writing it back via
 *  `editBookAndSync` works regardless of which chapter holds it, and is
 *  exactly as current as any chapter's own `MarkdownField`, since every
 *  keystroke there already commits straight to the Book file (no separate
 *  live buffer to fall behind — see `Book`'s own doc comment). */
async function replaceAltContentInBook(plugin: LoomLoomPlugin, project: ProjectDef, id: string, text: string): Promise<void> {
	await editBookAndSync(plugin, project, (raw) => {
		const span = findAnnotationSpans(raw).find((s) => s.kind === 'alt' && s.id === id);
		if (!span) return null;
		return raw.slice(0, span.contentFrom) + text + raw.slice(span.contentTo);
	});
}

/** Strips ONE marker pair by id, leaving its wrapped content untouched —
 *  the whole-Book-text counterpart of `fountain-field.tsx`'s imperative
 *  `removeAnnotationMarkers` (a CM6 transaction dispatched through one known
 *  live view). `useBookAnnotations` has no such single view to dispatch
 *  through — same reasoning `replaceAltContentInBook` above already
 *  documents — so this works the same way that one does: find the span
 *  across the WHOLE Book text via `editBookAndSync`, regardless of which
 *  chapter holds it. */
async function stripAnnotationMarkerInBook(plugin: LoomLoomPlugin, project: ProjectDef, id: string): Promise<void> {
	await editBookAndSync(plugin, project, (raw) => {
		const span = findAnnotationSpans(raw).find((s) => s.id === id);
		if (!span) return null;
		return raw.slice(0, span.from) + raw.slice(span.contentFrom, span.contentTo) + raw.slice(span.to);
	});
}

/** Reads an alt-text span's CURRENT text straight off disk — the Book's
 *  `AnnotationIO.liveAltText` (Book has no in-memory buffer). */
async function liveBookAltSpanText(plugin: LoomLoomPlugin, project: ProjectDef, id: string): Promise<string | null> {
	const file = findBookFile(plugin, project);
	if (!file) return null;
	try {
		const raw = await readVaultFile(plugin.app, file);
		const span = findAnnotationSpans(raw).find((s) => s.kind === 'alt' && s.id === id);
		return span ? raw.slice(span.contentFrom, span.contentTo) : null;
	} catch (e) {
		console.error('Loom Loom: could not read the book to sync an alt-text span', e);
		return null;
	}
}

/**
 * Comments/alternative-text data + handlers for the Book, shared by the
 * Chapter/Act entity page sections and `BookView` itself: `useAnnotationHandlers`
 * over the Book file, plus popover scroll-tracking.
 *
 * Reuses `script-notes.ts`'s sidecar AS-IS, same file
 * (`Entities/Script Notes/<Project> Script Notes.json`) a Script project
 * would use — keyed only by project + marker-id strings, and Script/Prose are
 * mutually exclusive per project, so there's no collision risk.
 */
export function useBookAnnotations(plugin: LoomLoomPlugin, project: ProjectDef | null) {
	const handlers = useAnnotationHandlers(plugin, project, {
		liveAltText: (id) => (project ? liveBookAltSpanText(plugin, project, id) : null),
		replaceAlt: (id, text) => (project ? replaceAltContentInBook(plugin, project, id, text) : undefined),
		stripMarkers: (id) => (project ? stripAnnotationMarkerInBook(plugin, project, id) : undefined),
	});
	const { openComment, setOpenComment } = handlers;

	/** `openComment.rect` is a one-time snapshot — without this, scrolling
	 *  whichever Book/Act/Chapter surface is open left the popover floating
	 *  in the same screen spot while the commented text scrolled out from
	 *  under it. This hook is shared by Book and the Act/Chapter sections,
	 *  each with their own wrapper DOM, so it queries `document` for the icon
	 *  and checks plain viewport visibility instead of one container's bounds. */
	useEffect(() => {
		if (!openComment) return;
		const id = openComment.id;
		// The popover was just opened by a click, so the active window is its own.
		const ownerDoc = activeDocument;
		const track = () => {
			const icon = ownerDoc.querySelector(`[data-loom-annotation-id="${id}"]`);
			if (!icon?.instanceOf(HTMLElement)) {
				setOpenComment(null);
				return;
			}
			const rect = icon.getBoundingClientRect();
			if (rect.bottom < 0 || rect.top > ownerDoc.win.innerHeight) {
				setOpenComment(null);
				return;
			}
			setOpenComment((prev) => (prev && prev.id === id ? { id, rect } : prev));
		};
		ownerDoc.addEventListener('scroll', track, true);
		return () => ownerDoc.removeEventListener('scroll', track, true);
	}, [openComment?.id]);

	return {
		...handlers,
		comments: handlers.scriptNotes.comments,
		altText: handlers.scriptNotes.altText,
		/** `ActChapterBlocks`' read-only fields never swap the document
		 *  themselves, so the outgoing text they report is dropped and the
		 *  hook writes the swap (`handleCycleAlt` with no `outgoing`). */
		handleCycleAltReadOnly: (id: string) => handlers.handleCycleAlt(id),
	};
}

/**
 * The Pages of one act: its chapters one after another, each a heading and a read-only
 * `MarkdownField` over its text (prose isn't split into pages by length, only at page
 * breaks). The Act page shows one act, the Book calls this for each.
 */
export function ActChapterBlocks({
	plugin,
	bookText,
	chapters,
	names,
	linkLabels,
	onOpenLink,
	annotations,
	field,
	onOpenChapter,
}: {
	plugin: LoomLoomPlugin;
	bookText: string | null;
	chapters: EntityRecord[];
	names: LinkOption[];
	linkLabels?: Map<string, string>;
	onOpenLink: (target: string, newTab?: boolean) => void;
	/** Comments/alternative-text — optional, same as `MarkdownField`'s own
	 *  props (omitting it leaves every chapter's field exactly as before).
	 *  Alt-text cycling/picking uses `handleCycleAltReadOnly` (not
	 *  `handleCycleAlt`, which assumes the caller's own field already
	 *  committed the swap to disk — never true for these read-only
	 *  fields). */
	annotations?: ReturnType<typeof useBookAnnotations>;
	/** Where each chapter's field reports itself, for the search. */
	field: ReturnType<typeof useChapterFind>['field'];
	/** Right-click "Open this chapter" somewhere in a chapter. Not passed on the
	 *  Chapter page itself, which has nowhere further to go. */
	onOpenChapter?: (chapterId: string, offset: number) => void;
}): ReactElement {
	return (
		<>
			{chapters.map((ch) => {
				const excerpt = bookText !== null && ch.chapterId !== '' ? chapterBookText(bookText, ch.chapterId) : null;
				if (excerpt === null) return null;
				return (
					<div key={ch.path} className="loom-book-chapter" data-chapter-id={ch.chapterId}>
						<h3 className="loom-book-heading">
							{onOpenChapter ? (
								<button
									className="clickable-icon loom-paper-btn loom-paper-open"
									aria-label={t('view.script.openThisChapterAction')}
									onClick={() => onOpenChapter(ch.chapterId, 0)}
								>
									<Icon name="square-pen" />
								</button>
							) : null}
							{ch.name}
						</h3>
						<MarkdownField
							ref={field(ch.chapterId)}
							app={plugin.app}
							value={excerpt}
							names={names}
							linkLabels={linkLabels}
							onOpenLink={onOpenLink}
							readOnly
							plainLinks
							onChange={() => {}}
							comments={annotations?.comments}
							altText={annotations?.altText}
							onOpenComment={annotations?.handleOpenComment}
							onCycleAlt={annotations?.handleCycleAltReadOnly}
							onOpenAltMenu={annotations?.handleOpenAltMenu}
							annotationGutter
							onOpenChapter={onOpenChapter ? (offset) => onOpenChapter(ch.chapterId, offset) : undefined}
						/>
					</div>
				);
			})}
		</>
	);
}

export class BookView extends LoomFileReactView {
	getViewType(): string {
		return VIEW_PROSE;
	}

	protected pageTitle(): string {
		return this.file ? `${this.file.basename} — ${bookLabel()}` : bookLabel();
	}

	getIcon(): string {
		return BOOK_ICON;
	}

	canAcceptExtension(extension: string): boolean {
		return extension === BOOK_EXTENSION;
	}

	protected renderReact(): ReactElement {
		return <Book key={this.file?.path ?? ''} view={this} />;
	}
}

/** The writing panel of the book and of an act's page: its contents are the
 *  acts with their chapters, found in the pages by `data-book-act` and
 *  `data-chapter-id`. */
export function BookPanel({
	open,
	onClose,
	acts,
	chaptersOf,
	scroller,
	comments,
	alternatives,
	onJump,
	scrollKey,
}: Omit<ComponentProps<typeof WriterPanel>, 'children'> & {
	acts: EntityRecord[];
	chaptersOf: (act: EntityRecord) => EntityRecord[];
	scroller: { current: HTMLElement | null };
}): ReactElement {
	const jump = (selector: string) => {
		const container = scroller.current;
		const el = container?.querySelector(selector);
		if (container && el) scrollIntoContainer(container, el, 'smooth');
	};
	return (
		<WriterPanel {...{ open, onClose, comments, alternatives, onJump, scrollKey }}>
			{acts.map((act) => (
				<div key={act.path}>
					<PanelRow level="act" text={act.name} onOpen={() => jump(`[data-book-act="${act.actId}"]`)} />
					<div className="loom-panel-nest">
						{chaptersOf(act).map((ch, i) => (
							<PanelRow
								key={ch.path}
								num={i + 1}
								text={ch.name}
								onOpen={() => jump(`[data-chapter-id="${ch.chapterId}"]`)}
							/>
						))}
					</div>
				</div>
			))}
		</WriterPanel>
	);
}

/**
 * The Book page: Pages (every act with its chapters, read-only), Outline (acts,
 * chapters and page breaks, moved by dragging, chapters also into another act) and
 * Ideas. Writing happens on a chapter's own page.
 */
function Book({ view }: { view: BookView }): ReactElement {
	const plugin = view.plugin;
	const version = useIndexVersion(plugin.indexer);
	const file = view.file;
	const project = file ? plugin.indexer.projectForPath(file.path) : undefined;
	const fileText = useBookText(plugin, project ?? null);
	/** A queued edit's result, shown until its file write lands, so an
	 *  Outline drop shows in its new place at once. */
	const [pendingText, setPendingText] = useState<string | null>(null);
	useEffect(() => setPendingText(null), [fileText]);
	const bookText = pendingText ?? fileText;
	const parsed = useMemo(() => (bookText !== null ? parseBook(bookText) : null), [bookText]);
	const annotations = useBookAnnotations(plugin, project ?? null);
	// One sync per open: a book changed outside Loom gets its ids and its notes.
	// It waits for the index, or every chapter would look new and get a second
	// note.
	useEffect(() => {
		if (!project) return;
		void plugin.indexer
			.rebuildNow()
			.then(async () => (await editBookAndSync(plugin, project, (raw) => raw)) || syncBook(plugin, project));
	}, [file?.path, project?.root]);
	// A book worked on in another app while it's open here.
	const waiting = parsed ? [...parsed.acts, ...parsed.chapters, ...parsed.pageBreaks].some((h) => h.loomId === null) : false;
	useWhenBack(waiting && project !== undefined, view.contentEl, () => {
		if (project) void editBookAndSync(plugin, project, (raw) => raw);
	});

	/** Edits of the book, one after another: two moves in flight at once would each
	 *  start from the same text and the later write would undo the earlier one. */
	const bookCommitQueueRef = useRef<Promise<unknown>>(Promise.resolve());
	const queueBookEdit = (apply: (text: string) => string | null) => {
		if (!project) return;
		const preview = bookText !== null ? apply(bookText) : null;
		if (preview !== null) setPendingText(preview);
		const run = bookCommitQueueRef.current.then(() => editBookAndSync(plugin, project, apply));
		bookCommitQueueRef.current = run
			.catch((e) => console.error('Loom Loom: could not commit a book edit', e))
			// Nothing was written, so no new text comes in to take its place.
			.then((saved) => saved !== true && setPendingText(null));
	};

	const [mode, setMode] = usePersistedChoice(
		file ? `loom-book-mode:${file.path}` : null,
		BOOK_TABS,
		'pages'
	);
	const [query, setQuery] = useState('');
	const find = useChapterFind(view.contentEl, annotations.handleOpenComment);
	const contentRef = useRef<HTMLDivElement | null>(null);
	/** The panel over the pages' left edge. */
	const [sidePanel, setSidePanel] = useState<WriterPanelKind | null>(null);

	/** The box the Pages scroll in. */
	const previewWrapperRef = useRef<HTMLDivElement | null>(null);

	/** Scrolls the tabs row into view on every click — mirrors Script's own
	 *  `clickTab`/`clickActTab` (`scrollTabsIntoView`), even a re-click of the
	 *  pane already active, so working in BookView from wherever the page
	 *  happens to be scrolled is one click away. */
	const tabsRef = useRef<HTMLDivElement | null>(null);
	const scrollTabsIntoView = () => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	const switchMode = (next: typeof mode) => {
		if (next !== mode) setMode(next);
		window.requestAnimationFrame(scrollTabsIntoView);
	};

	const linkNames = useMemo<LinkOption[]>(
		() => (project ? buildEntityLinkNames(plugin, project) : []),
		[plugin, project, version]
	);
	const linkLabels = useMemo(
		() => (project ? buildLinkTargetLabels(plugin, project) : new Map<string, string>()),
		[plugin, project, version]
	);

	const openLinkTarget = (target: string, newTab = false) => {
		if (!file) return;
		openEntityLink(plugin, view, file.path, target, newTab);
	};

	const openThisChapterFromBook = (chapterId: string, offset: number) =>
		openThisChapter(plugin, project, view, chapterId, offset);

	// Tutorial: the Book is where opening it and its Outline complete.
	const tutorialStep = currentTutorialStep(project?.config);
	useEffect(() => {
		if (!project) return;
		if (tutorialStep === 'openDoc') advanceTutorial(plugin, project, 'openDoc');
		else if (tutorialStep === 'openOutline' && mode === 'outline') advanceTutorial(plugin, project, 'openOutline');
	}, [tutorialStep, mode, project, plugin]);

	if (!project) {
		return <div className="loom-view loom-book-view loom-empty">{t('view.home.loadingProject')}</div>;
	}

	const acts = plugin.indexer
		.getAll('act', project.root)
		.sort(bySeq);
	// In the book's own order: the notes' follows only once a move is written.
	const chapterNotes = new Map(plugin.indexer.getAll('chapter', project.root).map((c) => [c.chapterId, c]));
	const chaptersUnder = (actId: string | null): EntityRecord[] =>
		(parsed?.chapters ?? []).flatMap((c) => (c.actId === actId ? (chapterNotes.get(c.loomId ?? '') ?? []) : []));
	const chaptersOf = (act: EntityRecord): EntityRecord[] => chaptersUnder(act.actId);
	const actlessChapters = chaptersUnder(null);
	const bookEmpty = acts.length === 0 && (parsed?.chapters.length ?? 0) === 0;
	/** Opens what was made, except for an act made on the idea board, which
	 *  keeps the writer there. */
	const create = (type: 'chapter' | 'act') =>
		new CreateEntityModal(plugin, type, project, {
			onCreated: mode === 'ideas' ? () => {} : (file) => view.openEntity(file.path),
		}).open();
	const orphans = parsed ? orphanedBookEntities(plugin, project, parsed) : { acts: [], chapters: [] };

	// The tutorial lights the Outline with "+ New chapter".
	const tutBeat = tutorialStep === 'openBeat' && mode === 'outline';
	/** The sheet a line is on. The book isn't laid out page by page, so that's
	 *  one more with every page break before it. */
	const pageLabel = (line: number): string =>
		t('view.entity.script.pageAbbrev', {
			range: String(1 + (parsed?.pageBreaks.filter((pb) => pb.line < line).length ?? 0)),
		});
	/** The acts and the page breaks between them, in the text's order. */
	const rows: ((OutlineAct & { line: number }) | (OutlineBreak & { line: number }))[] = [
		...(parsed?.acts ?? []).flatMap(({ line, loomId, title }) =>
			loomId === null
				? []
				: {
						line,
						id: loomId,
						title,
						note: acts.find((act) => act.actId === loomId),
						pages: pageLabel(line),
						beats: (parsed?.chapters ?? []).flatMap((ch) =>
							ch.actId !== loomId || ch.loomId === null
								? []
								: { id: ch.loomId, title: ch.title, note: chapterNotes.get(ch.loomId), pages: pageLabel(ch.line) }
						),
					}
		),
		...(parsed?.pageBreaks ?? []).flatMap(({ line, loomId }) =>
			loomId === null ? [] : { line, id: loomId, pages: pageLabel(line + 1) }
		),
	].sort((a, b) => a.line - b.line);
	/** The sheets of the Pages: a new one after every page break. */
	const previewPageGroups = rows
		.reduce<EntityRecord[][]>(
			(sheets, row) => {
				if (!('beats' in row)) sheets.push([]);
				else if (row.note) sheets[sheets.length - 1].push(row.note);
				return sheets;
			},
			[[]]
		)
		.filter((sheet) => sheet.length > 0);
	const moveChapter = (id: string, act: string, before: string | null) =>
		queueBookEdit((raw) => moveBookChapterToAct(raw, id, act, before));

	const readOrder = acts.flatMap((act) => chaptersOf(act).map((ch) => ch.chapterId));
	const hits = find.hits(bookText, readOrder, annotations.scriptNotes, query, linkLabels);

	// Rows of the Comments and Alternatives panels (script-notes.ts), looked for in
	// the whole book: ids are unique, so the page finds each by its id whichever
	// chapter holds it.
	const unresolvedCommentRowsList = bookText !== null ? unresolvedCommentRows(bookText, annotations.comments) : [];
	const undecidedAltRowsList = bookText !== null ? undecidedAltRows(bookText, annotations.altText) : [];

	const jumpToAnnotation = (span: AnnotationSpan) => {
		setSidePanel(null);
		find.jump(bookText, readOrder, span.id);
	};

	return (
		<ViewShell
			view={view}
			project={project}
			title={bookLabel()}
			railActive="book"
			tutorialPage="doc"
			titleExtra={
				parsed && !bookEmpty ? (
					<span className="loom-writer-stat">
						{tn('view.script.actCount', parsed.acts.length)} · {tn('view.script.chapterCount', parsed.chapters.length)}
					</span>
				) : null
			}
		>
			<div className="loom-writer-main" ref={contentRef}>
				<div className="loom-writer-tabs" ref={tabsRef}>
					<WriterTabs value={mode} tabs={BOOK_TABS} onPick={switchMode} step={tutorialStep} />
					{mode === 'pages' && !bookEmpty ? (
						<>
							<WriterPanelToggles open={sidePanel} onToggle={setSidePanel} nav />
							<FindBox
								placeholder={t('view.script.searchBookPlaceholder')}
								query={query}
								onQuery={setQuery}
								count={() => hits.length}
								onGo={(i, open) => find.show(i === null ? null : hits[i], open)}
							/>
						</>
					) : null}
					<div className="loom-shell-spacer" />
					{mode === 'pages' || (bookEmpty && mode !== 'ideas') ? null : (
						// A chapter starts from a card on the idea board, and an act made
						// there keeps the writer on it.
						<>
							{mode === 'outline' ? (
								<AddButton
									label={newEntityTitle('chapter')}
									onClick={() => create('chapter')}
									lit={tutBeat}
								/>
							) : null}
							<AddButton
								label={newEntityTitle('act')}
								onClick={() => create('act')}
							/>
							{mode === 'outline' ? (
								<AddButton
									label={t('view.script.newPageBreakAction')}
									onClick={() => queueBookEdit((raw) => appendBookPageBreak(raw))}
								/>
							) : null}
						</>
					)}
				</div>
				{tutBeat ? <StartCue inline text={t('tutorial.openChapter')} /> : null}
				{mode === 'ideas' ? (
					<IdeaBoard
						view={view}
						project={project}
						acts={rows.filter((row): row is OutlineAct & { line: number } => 'beats' in row)}
						saved={annotations.scriptNotes.ideas}
						onMoveBeat={moveChapter}
					/>
				) : bookEmpty ? (
					<EmptyPage icon={BOOK_ICON} color={plugin.settings.groupColor} text={t('view.script.emptyBook')}>
						<button className="mod-cta" onClick={() => create('chapter')}>
							{newEntityTitle('chapter')}
						</button>
					</EmptyPage>
				) : mode === 'outline' ? (
					<Outline
						view={view}
						project={project}
						rows={rows}
						type="chapter"
						lit={tutBeat}
						onOrder={(ids) => queueBookEdit((raw) => reorderBookTopLevelEntries(raw, ids))}
						onMoveBeat={moveChapter}
						onRemoveBreak={(id) => queueBookEdit((raw) => removeBookPageBreak(raw, id))}
					/>
				) : (
					<div className="loom-screenplay" ref={previewWrapperRef}>
						<BookPanel
							open={sidePanel}
							onClose={() => setSidePanel(null)}
							scrollKey={file ? `loom-book-nav-scroll:${file.path}` : undefined}
							acts={acts}
							chaptersOf={chaptersOf}
							scroller={previewWrapperRef}
							comments={unresolvedCommentRowsList}
							alternatives={undecidedAltRowsList}
							onJump={jumpToAnnotation}
						/>
						{previewPageGroups.map((group, gi) => (
								<div className="loom-book-page" key={gi}>
									{group.map((act) => (
										<div key={act.path} className="loom-book-act" data-book-act={act.actId}>
											<h2 className="loom-book-heading">{act.name}</h2>
											<ActChapterBlocks
												plugin={plugin}
												bookText={bookText}
												chapters={chaptersOf(act)}
												names={linkNames}
												linkLabels={linkLabels}
												onOpenLink={openLinkTarget}
												annotations={annotations}
												field={find.field}
												onOpenChapter={openThisChapterFromBook}
											/>
										</div>
									))}
								</div>
							))}
					</div>
				)}
				{actlessChapters.length > 0 ? (
					<Field
						label={t('view.script.chaptersWithoutAct')}
						count={actlessChapters.length}
						className="loom-writer-strip"
					>
						<div className="loom-chips">
							{actlessChapters.map((ch) => (
								<EntityChip key={ch.path} plugin={plugin} record={ch} onOpen={() => view.openEntity(ch.path)} />
							))}
						</div>
						<span className="loom-none">{t('view.script.chaptersWithoutActHint')}</span>
					</Field>
				) : null}
				{orphans.acts.length > 0 || orphans.chapters.length > 0 ? (
					<Field
						label={t('view.script.chaptersNoLongerInBook')}
						count={orphans.acts.length + orphans.chapters.length}
						className="loom-writer-strip"
					>
						<div className="loom-chips">
							{[...orphans.acts, ...orphans.chapters].map((r) => (
								<EntityChip key={r.path} plugin={plugin} record={r} onOpen={() => view.openEntity(r.path)} />
							))}
						</div>
						<span className="loom-none">{t('view.script.chaptersNoLongerHint')}</span>
					</Field>
				) : null}
			</div>
			{annotations.openComment ? (
				<CommentPopover
					anchorRect={annotations.openComment.rect}
					entries={annotations.comments[annotations.openComment.id] ?? []}
					onSaveEntry={(index, text) => annotations.handleSaveCommentEntry(annotations.openComment!.id, index, text)}
					onToggleResolvedEntry={(index) => annotations.handleToggleCommentResolved(annotations.openComment!.id, index)}
					onDeleteEntry={(index) => annotations.handleDeleteCommentEntry(annotations.openComment!.id, index)}
					onAddEntry={(text) => annotations.handleAddCommentReply(annotations.openComment!.id, text)}
					onClose={annotations.handleCloseComment}
				/>
			) : null}
		</ViewShell>
	);
}
