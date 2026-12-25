import { Menu, Notice, TFile, ViewStateResult, debounce, normalizePath } from 'obsidian';
import {
	CSSProperties,
	ReactElement,
	ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
	Fragment,
} from 'react';
import {
	defaultMemberRole,
	ENTITY_META,
	ENTITY_TAGS,
	ENTITY_TYPES,
	EntityOrigin,
	EntityRecord,
	EntityType,
	EventKind,
	FM,
	PC_GROUP_NAME,
	PC_GROUP_VALUE,
	PC_TAG,
	QUEST_OUTCOMES,
	eventStatusLabel,
	questOutcomeLabel,
	SPECIAL_CONDITION_TYPES,
	SpecialCondition,
	SpecialConditionGroup,
	SpecialConditionType,
	VIEW_ENTITY,
	VIEW_GROUP,
	VIEW_LIST,
	pcGroupStub,
	bySeq,
	seqKey,
	newEntityTitle,
} from '../types';
import {
	ConfirmModal,
	CreateEntityModal,
	createAction,
	EntityTypeSuggestModal,
	SessionConflictModal,
	TextInputModal,
	createEntity,
	createItemCopy,
	entityNameTaken,
	deleteEntityNote,
	followRenameInScript,
	linkPointsAt,
	linkText,
	rewriteLinks,
	renameEntityRecord,
} from '../project';
import { managedEntityFileName } from '../naming';
import { groupNameOf } from '../calendar';
import { LoomFileReactView } from './react-view';
import {
	EmptyActMessage,
	EntityChip,
	Icon,
	InfoIcon,
	NavRail,
	SearchableSelect,
	SuggestInput,
	Truncated,
	buildEntityLinkNames,
	buildLinkTargetLabels,
	dealOrder,
	moveItem,
	openCreateLinkEntity,
	openEntityLink,
	scrollIntoContainer,
	SectionHeader,
	SearchNav,
	MatchStat,
	PageNav,
	StartCue,
	TutorialSpotlight,
	AddButton,
	Field,
	IconButton,
	MoreButton,
	NameLink,
	QuestCard,
	Section,
	Tabs,
	Tag,
	Toggle,
	WriterTabs,
	cx,
	Grip,
	showUnder,
	TypeFilter,
} from './common';
import { locationLabel, mainLocationFirst, recordLabel, autoGrowTextarea } from '../display';
import { StoryDateChip } from './story-date-field';
import { MarkdownField, type MarkdownFieldHandle } from './markdown-field';
import { FountainField, FountainFieldHandle } from './fountain-field';
import { BranchDraft, BranchOverlay } from './branch-overlay';
import { extractLinkpath, linkTargetOf, memberEntryLinkpath, parseLinkList, type ProjectDef } from '../indexer';
import { evaluateEvent, recomputeEventLocks, resolveFresh, waitForMetadataSync } from '../gm-lock';
import { cascadeDecisionPointSession, decisionPointEventsOf, reconcileSessionBeforeLink } from '../gm-decision-point';
import {
	appendLoomList,
	clearFmKeys,
	editLoomList,
	involveInFirstNote,
	newNoteEntry,
	setLoomKey,
	writeFmAt,
} from '../fm';
import { MiniGraph } from './mini-graph';
import { findMapsFile } from './map-view';
import { useIndexVersion, usePersistedChoice } from './hooks';
import {
	PagesPreviewBody,
	buildNavTree,
	actScriptText,
	pushActTitles,
	renderNavTreeItem,
	liveAltTextInScript,
	replaceAltContentInScript,
	sceneScriptText,
	stripAnnotationMarkerInScript,
	type NavItem,
	type NavNode,
	openSceneAtLine,
	scriptSearchMatches,
	renameEntity,
} from './script-view';
import {
	mutateScriptBuffer,
	mutateScriptBufferAndFlush,
	registerActiveRegion,
	scheduleFlush,
	useScriptBuffer,
} from './script-buffer';
import {
	ActChapterBlocks,
	editBookAndSync,
	openThisChapter,
	useBookAnnotations,
	BookPanel,
	useBookText,
} from './book-view';
import {
	chapterBookText,
	moveBookChapterToAct,
	replaceBookChapterBody,
	reorderBookChaptersInAct,
} from '../prose';
import {
	undecidedAltRows,
	unresolvedCommentRows,
	useAnnotationHandlers,
} from './script-notes';
import { CommentPopover } from './annotation-popover';
import { OutlineLine } from './outline';
import { WriterPanel, WriterPanelKind, WriterPanelToggles } from './writer-panel';
import {
	moveSceneToSection,
	reorderScenesInSection,
	renameSectionTitle,
	replaceSceneBody,
	joinLocationSub,
	setSceneHeadingParts,
	headingPrefixes,
	headingPrefixForKey,
	findAnnotationSpans,
	type AnnotationSpan,
	nextSectionAtLevel,
	nextTopSectionLine,
	parseFountain,
	reorderBranchGroup,
	sceneBodyLineOffset as computeSceneBodyLineOffset,
	sceneEndLine,
	type ParsedScript,
	branchComboKey,
	branchGroupBounds,
	collectLoomIds,
	copyBranchGroup,
	cutBranchGroup,
	freshLoomId,
	insertBranch,
	nextComboNumber,
	pasteBranchGroup,
	removeBranchFromGroup,
	setBranchTagValue,
} from '../fountain';
import { getBranchClipboard, setBranchClipboard } from './branch-clipboard';
import { pageOfLine, pageRange, pdfPages } from '../pdf';
import { features, projectRoleType, projectTypes, roleOf, isInvolvableType } from '../project-kind';
import { TutorialPage, TutorialStep, advanceTutorial, currentTutorialStep, tutorialPageOf } from '../tutorial';
import type LoomLoomPlugin from '../main';
import { LocaleKey, article, t, tn } from '../i18n';
import { entityLabel, entityPlural } from '../types';
import { Connections, type Linking, NoteText } from './connections';
import { attendancePcs, entityMenu, setSessionDate, toggleAttendance } from './entity-menu';

/**
 * Entity page: a structured form over an entity's .md file, opened by every
 * loom-internal click. The file stays a normal markdown note — opening it
 * from the file explorer still gives the raw editor, and [[wikilinks]] typed
 * in any field connect exactly like links in any other note.
 */
export class EntityView extends LoomFileReactView {
	/** The view this entity page was opened from; Back returns there. */
	origin: EntityOrigin | null = null;

	getViewType(): string {
		return VIEW_ENTITY;
	}

	getState(): Record<string, unknown> {
		return { ...super.getState(), origin: this.origin };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const origin = (state as { origin?: unknown } | null)?.origin;
		if (
			typeof origin === 'object' &&
			origin !== null &&
			typeof (origin as EntityOrigin).type === 'string'
		) {
			this.origin = origin as EntityOrigin;
		}
		await super.setState(state, result);
		this.renderNow();
	}

	protected pageTitle(): string {
		if (!this.file) return t('view.entity.tabFallback');
		const record = this.plugin.indexer.get(this.file.path);
		if (!record) return this.file.basename;
		const project = this.plugin.indexer.getProjectByRoot(record.project) ?? null;
		return recordLabel(record, project);
	}

	getIcon(): string {
		const record = this.file ? this.plugin.indexer.get(this.file.path) : undefined;
		return record ? ENTITY_META[record.type].icon : 'file';
	}

	canAcceptExtension(extension: string): boolean {
		return extension === 'md';
	}

	async onRename(file: TFile): Promise<void> {
		await super.onRename(file);
		this.renderNow();
	}

	protected renderReact(): ReactElement {
		return <EntityPage key={this.file?.path ?? ''} view={this} />;
	}
}

/** `buildNavTree` only starts grouping branch-tagged sections under a shared
 *  decision-point parent once it has seen a real 'scene' item (`lastScene` in
 *  its own merge loop) — so a tree bounded to just ONE scene's own span has
 *  to include that scene's own heading line in the build, or every branch
 *  section it contains falls through as a flush top-level sibling instead of
 *  nesting under its `DP-xx` identifier. But the Scene page's own mini nav
 *  panel and Outline don't want the scene repeating itself as a row — so
 *  this builds WITH the heading included, then unwraps the single resulting
 *  'scene' item back out, keeping whatever grouping happened inside it. */
function sceneOwnTree(parsed: ParsedScript, headingLine: number, endLine: number): NavNode {
	const tree = buildNavTree(parsed, headingLine, endLine);
	const first = tree.items[0];
	return first && first.kind === 'scene' ? { ...tree, items: first.items } : tree;
}

function useFrontmatterWriter(plugin: LoomLoomPlugin, file: TFile | null) {
	return useMemo(
		() => (apply: (fm: Record<string, unknown>) => void) => {
			if (!file) return;
			plugin.app.fileManager.processFrontMatter(file, apply).catch((e) => {
				console.error('Loom Loom: failed to update frontmatter', e);
				new Notice(t('view.entity.common.saveFailed'));
			});
		},
		[plugin, file]
	);
}

/** A debounced (600ms idle) writer for one frontmatter key — the Description
 *  and Reward fields commit this exact way (no blur-style moment reliably
 *  fires before navigation), differing only in which key to write and what to
 *  log on failure. */
function useDebouncedFrontmatterField(plugin: LoomLoomPlugin, file: TFile | null, key: string, label: string) {
	return useMemo(
		() =>
			debounce(
				(value: string) => {
					if (!file) return;
					plugin.app.fileManager
						.processFrontMatter(file, (fm: Record<string, unknown>) => {
							setLoomKey(fm, key, value);
						})
						.catch((e) => {
							console.error(`Loom Loom: failed to save ${label}`, e);
						});
				},
				600,
				true
			),
		[plugin, file, key, label]
	);
}

interface ObjectiveDraft {
	name: string;
	/** Linkpath of the session it was finished in; '' while still active. */
	finishedOn: string;
}

interface SessionNoteDraft {
	/** Session linkpath; '' while no session is picked yet. */
	session: string;
	text: string;
	/** Locations only: linkpaths of places this note is about. */
	places: string[];
	/** Linkpaths of involved entities (the note is their home). */
	involved: string[];
	/** Virtual-Group snapshot (PCs at pick time) — one "Group" chip, individual
	 *  connections. */
	group: string[];
	/** Creation/reorder stamp — carried through commits so ordering survives. */
	seq: number | null;
	/** Index of the stored frontmatter entry this draft was seeded from, or
	 *  null for a not-yet-saved new note. Commits merge into that entry so
	 *  fields this editor doesn't know about survive the round-trip. */
	idx: number | null;
}

/** Session-graph sections left open, by file path — survives page re-opens
 *  within the session (not persisted to disk). */
const openSessionGraphs = new Set<string>();


/** The browser's own search over what's on the page. */
const findOnPage = (query: string, backwards = false) => {
	if (query.trim() === '') return;
	const win = activeWindow as unknown as {
		find?: (text: string, matchCase: boolean, backwards: boolean, wrap: boolean) => boolean;
	};
	win.find?.(query, false, backwards, true);
};

/** What a scene, a chapter and an act can be looked at as. */
type BeatTab = 'write' | 'pages';
type SceneTab = BeatTab | 'outline';
type ActTab = 'pages' | 'outline';
const BEAT_TABS: readonly BeatTab[] = ['write', 'pages'];
const SCENE_TABS: readonly SceneTab[] = ['write', 'pages', 'outline'];
const ACT_TABS: readonly ActTab[] = ['pages', 'outline'];

/** A text of some other note's, typed over in place: keeps its own value and
 *  saves 600ms after typing stops. */
function HubNoteText({
	linking,
	exclude,
	initial,
	placeholder,
	onCommit,
}: {
	linking: Linking;
	/** The page's own note, which is never suggested as a link. */
	exclude?: string;
	initial: string;
	placeholder?: string;
	onCommit: (value: string) => void;
}) {
	const [value, setValue] = useState(initial);
	const onCommitRef = useRef(onCommit);
	onCommitRef.current = onCommit;
	const commit = useMemo(() => debounce((v: string) => onCommitRef.current(v), 600, true), []);
	useEffect(() => setValue(initial), [initial]);
	return (
		<MarkdownField
			{...linking}
			value={value}
			placeholder={placeholder}
			ambientExcludeTarget={exclude}
			onChange={(v) => {
				setValue(v);
				commit(v);
			}}
		/>
	);
}

/** Owner path of the session page's not-yet-saved event row. */
const DRAFT_EVENT_PATH = 'loom:draft-event';

interface LocNoteEntry {
	owner: EntityRecord;
	idx: number;
	session: string | null;
	text: string;
	seq: number | null;
	involved: string[];
	/** Virtual-Group snapshot on the note — see SessionNoteDecl.group. */
	group: string[];
	places: string[];
}

/** Rewrites every `[[…|oldAlias]]` link that points at `target` to show
 *  `newAlias` — note text, properties and Books. */
async function renameAliasInLinks(
	plugin: LoomLoomPlugin,
	target: TFile,
	oldAlias: string,
	newAlias: string
): Promise<void> {
	await rewriteLinks(plugin, (m, from) =>
		m.alias === oldAlias && linkPointsAt(plugin, m.path, from, target.path) ? linkText(m, m.path, newAlias) : null
	);
}

/** Scrolls a pages preview to what's printed at or after `line` (a section or a
 *  branch prints nothing itself): to the element, since a page is much taller
 *  than its box. */
function scrollToPrinted(container: HTMLElement | null, pages: { line: number }[][], line: number): void {
	const printed = pages.flat();
	const target = printed.find((e) => e.line >= line) ?? printed[printed.length - 1];
	const el = target ? container?.querySelector(`[data-line="${target.line}"]`) : null;
	if (container && el) scrollIntoContainer(container, el, 'smooth');
}

function EntityPage({ view }: { view: EntityView }) {
	const plugin = view.plugin;
	const version = useIndexVersion(plugin.indexer);
	const file = view.file;
	const record = file ? plugin.indexer.get(file.path) : undefined;
	const project = record ? plugin.indexer.getProjectByRoot(record.project) ?? null : null;
	// The project's script, for a Scene page's read-only excerpt. Read here (a
	// hook, so it can't sit behind the early returns below) and unused by every
	// other entity type.
	const scriptText = useScriptBuffer(plugin, project);
	/** Marks this scene as the buffer's one actively-protected region while
	 *  its page is open — `reconcileScriptText` (fountain.ts) uses this to
	 *  merge an external change against JUST this scene's own body instead
	 *  of falling back to "local wins wholesale" when both sides changed at
	 *  once. Cleared on unmount/navigating to a different record so a closed
	 *  Scene page never keeps protecting a region nobody's looking at (and a
	 *  DIFFERENT scene's page, opened next, correctly takes over). A hook, so
	 *  it can't sit behind the early return below — mirrors `scriptText`/
	 *  `bookText`'s own reasoning just above/below it, no-ops for every
	 *  other entity type via the `sceneId`-empty guard inside. */
	useEffect(() => {
		if (!project || !record || record.type !== 'scene' || record.sceneId === '') return;
		registerActiveRegion(plugin, project, { sceneId: record.sceneId });
		return () => registerActiveRegion(plugin, project, null);
	}, [plugin, project, record?.type, record?.sceneId]);
	/** The project's Book, for a Chapter/Act page's Editor section — same
	 *  role `scriptText` plays for Script mode, unused by every other
	 *  entity type. */
	const bookText = useBookText(plugin, project);
	/** Comments/alternative-text for the Book — shared by the Chapter and Act
	 *  (Prose) sections below via `useBookAnnotations` (book-view.tsx), same
	 *  hook `BookView` itself uses, so an id resolves identically wherever
	 *  it's opened from. */
	const bookAnnotations = useBookAnnotations(plugin, project);
	/** Guards `commitName`/`commitActTitle` against firing twice concurrently
	 *  (Enter then blur). Declared up here, before the early return below
	 *  (`!file || !record`): a hook past it would be called on some renders
	 *  and not others once a cold index delivers `record` late (React #310). */
	const commitNameInFlightRef = useRef(false);
	/** Session page's own event hub: the bottom "+ Add" button (mirrors the
	 *  top one, added so a long play session doesn't need scrolling back up
	 *  every time) only shows once the TOP button has scrolled out of view —
	 *  otherwise both would be on screen at once, redundant. Tracked via
	 *  IntersectionObserver rather than a scroll listener, so it costs
	 *  nothing while the top button is in view (the common case). */
	const topAddEventBtnRef = useRef<HTMLElement | null>(null);
	const [topAddEventBtnVisible, setTopAddEventBtnVisible] = useState(true);
	useEffect(() => {
		const el = topAddEventBtnRef.current;
		if (!el) return;
		const observer = new IntersectionObserver(([entry]) => setTopAddEventBtnVisible(entry.isIntersecting), {
			threshold: 0,
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [record?.path]);
	/** Session page: the session note of the unnamed event row "+ Add event"
	 *  opens. It becomes an event once its name field is left with text in it;
	 *  left unnamed, it's dropped when the page changes. */
	const [draftNote, setDraftNote] = useState<Record<string, unknown> | null>(null);
	useEffect(() => setDraftNote(null), [record?.path]);
	const [chapterEditorMode, setChapterEditorMode] = useState<BeatTab>('write');
	const [chapterSearchQuery, setChapterSearchQuery] = useState('');
	/** Scrolls the tabs row into view on every click — mirrors Script-mode's
	 *  own `clickActTab`/`scrollTabsIntoView`, even a re-click of the pane
	 *  already active. */
	const chapterTabsRef = useRef<HTMLDivElement | null>(null);
	const clickChapterTab = (next: BeatTab) => {
		setChapterEditorMode(next);
		window.requestAnimationFrame(() => {
			chapterTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	};
	const chapterEditorRef = useRef<MarkdownFieldHandle | null>(null);
	/** A character offset to land on once the chapter's own Editor field is
	 *  back — same "stash it, apply once mounted" pattern as the Scene
	 *  section's `pendingSceneScrollLineRef`. Seeded from
	 *  `loom-chapter-script-line:<path>`, written by the "Open this chapter"
	 *  right-click action (`ActChapterBlocks`/`Book`'s own `openThisChapter`)
	 *  before navigating here — an offset, not a line, since `MarkdownField`
	 *  exposes only `scrollToPos`. */
	const pendingChapterScrollLineRef = useRef<number | null>(
		(() => {
			if (!record) return null;
			const saved = window.localStorage.getItem(`loom-chapter-script-line:${record.path}`);
			const n = saved ? Number(saved) : NaN;
			return Number.isFinite(n) && n >= 0 ? n : null;
		})()
	);
	/** Scopes the browse panel's "jump to this text" DOM lookup to just
	 *  Chapter's own rendered Preview — mirrors `sceneScriptEditorWrapRef`'s
	 *  own reasoning (never accidentally match a DIFFERENT field mounted
	 *  elsewhere in the same window). */
	const chapterPreviewWrapRef = useRef<HTMLDivElement | null>(null);
	/** Act (Prose) page's own Preview/Outline pill + search — sibling of the
	 *  Chapter section's own state just above, kept separate from
	 *  `actScriptMode`/`actScriptQuery` (Script-mode Act, a different feature
	 *  entirely) even though the two never render at once (a writer project
	 *  has either a script or a book). No Editor mode —
	 *  Act lost its own editable field, so only Preview/Outline remain. */
	const [actBookMode, setActBookMode] = useState<ActTab>('pages');
	const [actBookQuery, setActBookQuery] = useState('');
	const actBookTabsRef = useRef<HTMLDivElement | null>(null);
	const clickActBookTab = (next: ActTab) => {
		setActBookMode(next);
		window.requestAnimationFrame(() => {
			actBookTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	};
	const actBookPreviewWrapRef = useRef<HTMLDivElement | null>(null);
	const actBookCommitQueueRef = useRef<Promise<unknown>>(Promise.resolve());
	/** Serializes this Act page's Outline chapter-reorder edits; a failed run's
	 *  rejection is swallowed on the queue itself so it can't wedge every edit
	 *  queued after it (same as book-view.tsx's `queueBookEdit`). */
	const queueActBookEdit = (apply: (text: string) => string | null) => {
		if (!project) return;
		const run = actBookCommitQueueRef.current.then(() => editBookAndSync(plugin, project, apply));
		actBookCommitQueueRef.current = run.catch((e) => {
			console.error('Loom Loom: could not commit an act book edit', e);
		});
	};
	/** Comment threads + alt-text options for the Scene/Act Script sections
	 *  (a page is only ever one or the other, so they share this). Writes go
	 *  through Scene's live field when it's mounted, else the shared buffer
	 *  (`applyAltContentChange`/`applyRemoveMarkers` below). */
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
		handleCreateAlt,
		handleCycleAlt,
		handleOpenAltMenu,
	} = useAnnotationHandlers(plugin, project, {
		liveAltText: (id) => (project ? liveAltTextInScript(project, id) : null),
		replaceAlt: (id, text) => applyAltContentChange(id, text),
		stripMarkers: (id) => applyRemoveMarkers(id),
	});
	/** A marker id the current Act/Scene search match points at — same
	 *  role as the main Script view's own `highlightedAnnotationId`. */
	const [highlightedAnnotationId, setHighlightedAnnotationId] = useState<string | null>(null);
	/** Comment/alt-text handlers — identical logic to the main Script view's
	 *  own (script-view.tsx's `Script` component), just guarded on `project`
	 *  being resolved here rather than gated behind an early return. Shared
	 *  by both the Act and Scene Script sections below. */
	/** `wrapRef`/`pagesRefArg` are whichever of the Act/Scene section's own
	 *  wrapper refs is currently mounted — same "take the caller's own ref as
	 *  a parameter" pattern as `handleCycleAlt`/`handleOpenAltMenu` below,
	 *  since this one handler is shared by both and only one is ever live.
	 *  Opens the popover immediately (see script-view.tsx's own
	 *  `handleCreateComment` for why a frame's delay is defensive, not load-
	 *  bearing — CM6 updates its gutter synchronously as part of dispatch).
	 *  Deliberately does NOT pre-create a sidecar entry — same reasoning as
	 *  script-view.tsx's own copy of this handler: `entries: []` is what
	 *  lands the user in the popover's always-available reply box instead of
	 *  a pre-created blank row. */
	const handleCreateComment = (
		wrapRef: { current: HTMLDivElement | null },
		pagesRefArg: { current: HTMLDivElement | null },
		id: string,
		_selectedText: string
	) => {
		window.requestAnimationFrame(() => {
			const icon =
				wrapRef.current?.querySelector(`[data-loom-annotation-id="${id}"]`) ??
				pagesRefArg.current?.querySelector(`[data-loom-annotation-id="${id}"]`);
			if (icon instanceof HTMLElement) handleOpenComment(id, icon.getBoundingClientRect());
		});
	};
	/** Persists whatever the Scene section's own live CM6 instance currently
	 *  holds — same reasoning as script-view.tsx's own (now-deleted, raw-text
	 *  based) `commitFieldEdit`: alt-text cycling/drafting/accepting/deleting,
	 *  all reachable from a gutter/margin icon or `AltTextModal`, apply their
	 *  edit straight through the ref without ever putting real EDITOR FOCUS
	 *  on it, so the normal write-on-blur path never fires and the change
	 *  would otherwise sit in the live document only, lost on reload. Reads
	 *  the fresh EXCERPT text off the ref (`getValue`), then writes it back
	 *  into the full script via `replaceSceneBody`. Act has no live ref any
	 *  more (its own Script section lost its editable field) — its own
	 *  mutations go through `applyAltContentChange`/`applyRemoveMarkers`
	 *  below instead, which call this only for Scene. */
	const commitFieldEdit = (fieldRef: { current: FountainFieldHandle | null }) => {
		if (!project || !record || record.type !== 'scene') return;
		const fresh = fieldRef.current?.getValue();
		if (fresh === undefined) return;
		mutateScriptBuffer(plugin, project, (raw) => replaceSceneBody(raw, record.sceneId, fresh));
		scheduleFlush(plugin, project);
	};
	/** The single write path every alt-text mutation below goes through:
	 *  Scene's live field when it's mounted (`sceneScriptEditorRef.current` —
	 *  Scene's Script mode), else the raw-text `replaceAltContentInScript`
	 *  (script-view.tsx) — for Act, and for Scene's own Pages/Outline modes,
	 *  where the field isn't mounted. Same raw-text approach as book-view.tsx's
	 *  `replaceAltContentInBook`. */
	const applyAltContentChange = (id: string, text: string) => {
		if (sceneScriptEditorRef.current) {
			sceneScriptEditorRef.current.replaceAltContent(id, text);
			commitFieldEdit(sceneScriptEditorRef);
		} else if (project) {
			void replaceAltContentInScript(plugin, project, id, text);
		}
	};
	/** Mirrors `applyAltContentChange` for stripping an orphaned marker pair
	 *  (a comment thread emptied down to zero replies, or a just-created
	 *  alt-text span cancelled) — same fix, same reasoning: falls to the
	 *  raw-text path whenever the ref is null, not just for Act. */
	const applyRemoveMarkers = (id: string) => {
		if (sceneScriptEditorRef.current) {
			sceneScriptEditorRef.current.removeAnnotationMarkers(id);
			commitFieldEdit(sceneScriptEditorRef);
		} else if (project) {
			void stripAnnotationMarkerInScript(plugin, project, id);
		}
	};
	/** Feeds the scene excerpt's live-preview autocomplete the same known
	 *  names as the main Script view — parsed from the WHOLE script, not
	 *  just this scene's own slice, so it offers every character/location
	 *  in the project, not only ones already mentioned in this scene. */
	const scriptParsed = useMemo(() => (scriptText === null ? null : parseFountain(scriptText)), [scriptText]);
	/** What the `@[` inline entity-link autocomplete offers in the Scene page's
	 *  Script section — never auto-created, so only what already exists. */
	const entityOptions = project
		? (['character', 'faction', 'location', 'item'] as const).flatMap((t) =>
				plugin.indexer.getAll(t, project.root).flatMap((r) => [
					{ name: r.name, type: r.type, path: r.path },
					...r.aliases.map((name) => ({ name, type: r.type, path: r.path, aliasOf: r.name })),
				])
			)
		: [];
	/** What a cue line offers: whoever speaks in the script already, then every
	 *  other character, by name and by alias. */
	const cueNames = [
		...new Set(
			[
				...(scriptParsed?.characters ?? []),
				...entityOptions.filter((e) => e.type === 'character').map((e) => e.name),
			].map((name) => name.toUpperCase())
		),
	];
	/** Writes a keystroke straight into the project's shared in-memory script
	 *  buffer (`script-buffer.ts`) — synchronous, so `sceneDraft` reads it back
	 *  immediately — then schedules the background flush: debounced while
	 *  typing, immediate for an `urgent` change (undo/redo — see
	 *  `FountainField`'s `onChange` doc: a later action reading pre-undo text
	 *  back from disk would revive what was undone). */
	const writeSceneScript = (sceneId: string, proj: ProjectDef, value: string, urgent: boolean) => {
		mutateScriptBuffer(plugin, proj, (raw) => replaceSceneBody(raw, sceneId, value));
		scheduleFlush(plugin, proj, urgent ? undefined : { debounceMs: 600 });
	};
	/** Scene page's Script section: same Script/Pages preview + search pattern
	 *  as the main Script view, scoped to just this scene's own excerpt.
	 *  Remembered per-note in `localStorage` — same "which pane was open last
	 *  time" preference the main Script view keeps under `loom-script-mode:`,
	 *  just keyed separately since a Scene note's own excerpt view is a
	 *  distinct surface from the whole-script one. */
	const [sceneScriptMode, setSceneScriptMode] = usePersistedChoice(
		record ? `loom-scene-script-mode:${record.path}` : null,
		SCENE_TABS,
		'write'
	);
	const [sceneScriptQuery, setSceneScriptQuery] = useState('');
	const [sceneScriptMatchIndex, setSceneScriptMatchIndex] = useState(0);
	const sceneScriptEditorRef = useRef<FountainFieldHandle | null>(null);
	/** The Script-mode wrapper div (`.loom-scene-script`) — scoped lookups for
	 *  a comment's rendered gutter icon (search-driven auto-open) read from
	 *  here rather than the whole document, in case more than one script
	 *  editor happens to be mounted at once across different open panes. */
	const sceneScriptEditorWrapRef = useRef<HTMLDivElement | null>(null);
	const sceneScriptPagesRef = useRef<HTMLDivElement | null>(null);
	/** Bumped on every CM6 update where the field's own viewport/geometry
	 *  actually changed (`FountainField`'s `onGeometryChange`) — the one
	 *  signal `BranchOverlay` has no other way to see, since it's a plain
	 *  React component with no access to CM6's own update stream. Passed
	 *  down as a prop so a change re-triggers its positioning effect, same
	 *  as `text` changing. */
	const [sceneScriptGeometryVersion, setSceneScriptGeometryVersion] = useState(0);
	/** The modular branch editor's still-open drafts (`BranchOverlay.tsx`) —
	 *  co-located with the Script section's own refs above, same reasoning:
	 *  a page is only ever showing one Scene at a time, so there's no
	 *  cross-component coordination to do. Cleared to `[]` on record change
	 *  via the same reset the Scene page's other per-record state already
	 *  gets (see the effect below) — a draft's CM6 anchor lives in the OTHER
	 *  Scene's own `FountainField` instance and would be meaningless here. */
	const [branchDrafts, setBranchDrafts] = useState<BranchDraft[]>([]);
	useEffect(() => {
		setBranchDrafts([]);
	}, [record?.path]);
	/** The section id of a branch just created via `handleAddBranch`, still
	 *  waiting for its own Title field to claim the one-shot "show blank,
	 *  not the underlying `'Untitled'` placeholder" treatment — see that
	 *  function's own doc comment. Reset alongside `branchDrafts` for the
	 *  same reason (meaningless once the page moves to a different Scene). */
	const [pendingBranchTitleFocusId, setPendingBranchTitleFocusId] = useState<string | null>(null);
	useEffect(() => {
		setPendingBranchTitleFocusId(null);
	}, [record?.path]);
	/** A draft field changed — updates state only, never commits; committing
	 *  is `handleCommitBranchDraft`'s job (the draft's explicit "Create"
	 *  button), so a branch is never written mid-keystroke. */
	const handleBranchDraftField = (id: string, patch: Partial<BranchDraft>) => {
		setBranchDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
	};
	/** The draft's own "Create" button — the one place a `new-group` draft
	 *  becomes a real branch. A no-op unless title/identifier/subidentifier are
	 *  all filled (the button is disabled then too; this guards a stale click). */
	const handleCommitBranchDraft = (id: string) => {
		const draft = branchDrafts.find((d) => d.id === id);
		if (!draft) return;
		const title = draft.title.trim();
		const ready = title !== '' && draft.identifier.trim() !== '' && draft.subidentifier.trim() !== '';
		if (!ready || !project) return;
		setBranchDrafts((prev) => prev.filter((d) => d.id !== id));
		const anchorLine = sceneScriptEditorRef.current?.getDraftAnchorLine(id);
		sceneScriptEditorRef.current?.clearDraftAnchor(id);
		if (anchorLine === null || anchorLine === undefined) return;
		void mutateScriptBufferAndFlush(plugin, project, (raw) => {
			const parsed = parseFountain(raw);
			// The draft's anchor line is relative to `sceneDraft` (the SCENE'S
			// OWN excerpt, heading stripped) — `mutateScriptBufferAndFlush` hands
			// `apply` the FULL script text, so the anchor has to be
			// re-expressed as a whole-document line before `insertBranch` can
			// use it. `sceneBodyLineOffset` (this component's own shared
			// helper) is the exact same "how many lines does the scene's own
			// heading/body-start occupy" math every other excerpt-relative-to-
			// whole-document translation here uses.
			const scene = parsed.scenes.find((s) => s.loomId === record?.sceneId);
			if (!scene) return null;
			const wholeDocLine = scene.line + computeSceneBodyLineOffset(sceneExcerpt ?? '') + anchorLine;
			const numberOrOverride =
				draft.numberOverride.trim() ||
				String(nextComboNumber(parsed, branchComboKey(`${draft.identifier.trim()}-${draft.subidentifier.trim()}-1`)));
			const branchValue = `${draft.identifier.trim()}-${draft.subidentifier.trim()}-${numberOrOverride}`;
			return insertBranch(raw, { line: wholeDocLine }, { title, branchValue });
		});
	};
	const handleDismissBranchDraft = (id: string) => {
		sceneScriptEditorRef.current?.clearDraftAnchor(id);
		setBranchDrafts((prev) => prev.filter((d) => d.id !== id));
	};
	const handleCreateBranchDraft = (pos: number) => {
		const id = sceneScriptEditorRef.current?.createDraftAnchor(pos);
		if (!id) return;
		setBranchDrafts((prev) => [...prev, { id, title: '', identifier: '', subidentifier: '', numberOverride: '' }]);
	};
	/** The group's own "+" — writes a real new branch IMMEDIATELY (no draft),
	 *  titled with a literal `'Untitled'` placeholder, then focuses its Title
	 *  field (`pendingBranchTitleFocusId`, claimed by `BranchHeaderRowWidget`'s
	 *  `autoFocusEmpty`, which shows the field blank until something is typed).
	 *  A join-existing-group branch inherits identifier/subidentifier/number
	 *  from the group, so there's nothing to fill in first.
	 *
	 *  **The new section's id is rolled HERE, synchronously.**
	 *  `mutateScriptBufferAndFlush` notifies buffer subscribers before any disk
	 *  I/O, so the Scene page can re-render and mount the new card before this
	 *  function's `await` returns; setting the pending-focus id first means the
	 *  widget never seeds from a `null` id and shows the literal 'Untitled'.
	 *  `insertBranch` still re-validates the id against `parsed`. */
	const handleAddBranch = async (groupId: string) => {
		if (!project || !scriptParsed) return;
		const newId = freshLoomId(collectLoomIds(scriptParsed.scenes, scriptParsed.sections, scriptParsed.pageBreaks));
		setPendingBranchTitleFocusId(newId);
		const ok = await mutateScriptBufferAndFlush(plugin, project, (raw) =>
			insertBranch(raw, { afterGroupId: groupId }, { title: 'Untitled', branchValue: groupId, id: newId })
		);
		if (!ok) setPendingBranchTitleFocusId(null);
	};
	const handleRenameBranchTitle = (sectionId: string, newTitle: string) => {
		if (!project) return;
		void mutateScriptBufferAndFlush(plugin, project, (raw) => renameSectionTitle(raw, sectionId, newTitle));
	};
	const handleSetBranchCombo = (groupId: string, identifier: string, subidentifier: string, numberOrOverride: string) => {
		if (!project) return;
		void mutateScriptBufferAndFlush(plugin, project, (raw) =>
			setBranchTagValue(raw, groupId, `${identifier}-${subidentifier}-${numberOrOverride}`)
		);
	};
	const handleSetBranchRaw = (groupId: string, newValue: string) => {
		if (!project) return;
		void mutateScriptBufferAndFlush(plugin, project, (raw) => setBranchTagValue(raw, groupId, newValue));
	};
	/** Cuts a whole decision point, then hands the field's new body straight to
	 *  `replaceBody` (fountain-field.tsx) once the write lands, like
	 *  `handlePasteBranchGroupInScene` below: it's triggered from a right-click
	 *  menu item, which never blurs the field, so the focus-gated external
	 *  sync wouldn't run until some later blur. The cursor lands roughly where
	 *  the removed group started (`bounds.start` from the pre-cut parse, in the
	 *  scene's body-relative lines); `replaceBody` clamps it. */
	const handleCutBranchGroupInScene = (groupId: string) => {
		if (!project) return;
		let newBody: string | null = null;
		let cursorLine: number | null = null;
		void mutateScriptBufferAndFlush(plugin, project, (raw) => {
			const parsed = parseFountain(raw);
			const bounds = branchGroupBounds(parsed, groupId);
			const oldScene = parsed.scenes.find((s) => s.loomId === record?.sceneId);
			const result = cutBranchGroup(raw, groupId);
			if (!result) return null;
			setBranchClipboard(result.cut);
			if (bounds && oldScene) {
				const oldExcerptUntrimmed = raw.split('\n').slice(oldScene.line, sceneEndLine(parsed, oldScene)).join('\n');
				const bodyOffset = oldScene.line + computeSceneBodyLineOffset(oldExcerptUntrimmed);
				cursorLine = Math.max(0, bounds.start - bodyOffset);
			}
			const newParsed = parseFountain(result.text);
			const newScene = newParsed.scenes.find((s) => s.loomId === record?.sceneId);
			if (newScene) {
				const newExcerptUntrimmed = result.text
					.split('\n')
					.slice(newScene.line, sceneEndLine(newParsed, newScene))
					.join('\n');
				newBody = sceneBodyOf(newExcerptUntrimmed);
			}
			return result.text;
		}).then((ok) => {
			if (ok && newBody !== null && cursorLine !== null) {
				sceneScriptEditorRef.current?.replaceBody(newBody, cursorLine);
			}
		});
	};
	/** The read-only sibling of the above — leaves the group in the document.
	 *  Never wrote anything, so it never needed `editScriptAndSync`'s own
	 *  disk round trip to begin with — reads straight off the live buffer
	 *  (`scriptText`, already kept current via `useScriptBuffer` above) now
	 *  that one's available. A later paste of what this stashes renumbers/
	 *  re-ids itself automatically if the source is still around by then
	 *  (`pasteBranchGroup`, fountain.ts) — nothing extra to do here. */
	const handleCopyBranchGroupInScene = (groupId: string) => {
		if (!project || scriptText === null) return;
		const block = copyBranchGroup(scriptText, groupId);
		if (block) setBranchClipboard(block);
	};
	/** The trash icon on a branch card's own `###` row — deletes just THIS
	 *  branch, unlike "Cut branch group" (which keeps the whole group
	 *  recoverable via paste): real prose is genuinely lost, so this confirms
	 *  first (`confirmDialog`, defined further down this component but
	 *  already safe to reference here — it's only actually read once this
	 *  handler is CALLED, by which point the whole component body, including
	 *  that declaration, has already run). */
	const handleDeleteBranchInScene = (sectionId: string) => {
		if (!project) return;
		void confirmDialog(
			t('view.script.branch.deleteBranchConfirmTitle'),
			t('view.script.branch.deleteBranchConfirmDetail'),
			t('view.script.branch.deleteBranchConfirmButton')
		).then((confirmed) => {
			if (!confirmed) return;
			void mutateScriptBufferAndFlush(plugin, project, (raw) => removeBranchFromGroup(raw, sectionId)).then((ok) => {
				if (!ok) new Notice(t('view.script.editWriteFailed'));
			});
		});
	};
	/** Pastes a cut-or-copied decision point, then pushes the field's new body
	 *  (computed from `result.text` inside `apply`) straight into `replaceBody`
	 *  — the menu item never blurs the field, so the focus-gated external sync
	 *  wouldn't show the pasted group until some later blur. */
	const handlePasteBranchGroupInScene = (line: number) => {
		if (!project) return;
		const block = getBranchClipboard();
		if (!block) return;
		let pastedBody: string | null = null;
		let pastedCursorLine: number | null = null;
		void mutateScriptBufferAndFlush(plugin, project, (raw) => {
			const parsed = parseFountain(raw);
			const scene = parsed.scenes.find((s) => s.loomId === record?.sceneId);
			if (!scene) return null;
			const bodyOffset = scene.line + computeSceneBodyLineOffset(sceneExcerpt ?? '');
			const result = pasteBranchGroup(raw, bodyOffset + line, block);
			if (result === null) {
				new Notice(t('view.script.branch.pasteRejected'));
				return null;
			}
			const newParsed = parseFountain(result.text);
			const newScene = newParsed.scenes.find((s) => s.loomId === record?.sceneId);
			if (newScene) {
				const newExcerptUntrimmed = result.text
					.split('\n')
					.slice(newScene.line, sceneEndLine(newParsed, newScene))
					.join('\n');
				pastedBody = sceneBodyOf(newExcerptUntrimmed);
				pastedCursorLine = result.cursorLine - newScene.line - computeSceneBodyLineOffset(newExcerptUntrimmed);
			}
			return result.text;
		}).then((ok) => {
			if (ok && pastedBody !== null && pastedCursorLine !== null) {
				sceneScriptEditorRef.current?.replaceBody(pastedBody, pastedCursorLine);
			}
		});
	};
	/** Scrolled into view on every tab click (mirrors the main Script view's
	 *  `tabsRef`/`scrollTabsIntoView`) so switching Script/Pages always lands
	 *  the section in a convenient spot to work in, not wherever the page
	 *  happened to be scrolled. */
	const sceneScriptTabsRef = useRef<HTMLDivElement | null>(null);
	/** A body line to land on once the scene's Script pane is back — same
	 *  "stash it, apply once FountainField remounts" pattern as the main
	 *  Script view's `pendingScrollLineRef`. Also doubles as the initial-open
	 *  restore, seeded from `loom-scene-script-line:<path>` in `localStorage`
	 *  (persisted on the field's own `onBlur` below) — same reasoning as the
	 *  main Script view's identical seeding of its own `pendingScrollLineRef`. */
	const pendingSceneScrollLineRef = useRef<number | null>(
		(() => {
			if (!record) return null;
			const saved = window.localStorage.getItem(`loom-scene-script-line:${record.path}`);
			const n = saved ? Number(saved) : NaN;
			return Number.isFinite(n) && n >= 0 ? n : null;
		})()
	);
	/** Same per-note pane memory as `sceneScriptMode` above, own key since a
	 *  Act note's excerpt is its own separate surface too. No Script mode —
	 *  Act lost its own editable field, so only Pages/Outline remain. */
	const [actScriptMode, setActScriptMode] = usePersistedChoice(
		record ? `loom-act-script-mode:${record.path}` : null,
		ACT_TABS,
		'pages'
	);
	const [actScriptQuery, setActScriptQuery] = useState('');
	const [actScriptMatchIndex, setActScriptMatchIndex] = useState(0);
	const actScriptPagesRef = useRef<HTMLDivElement | null>(null);
	/** The Act preview's current page — its own pages, counted from 1. */
	const [actPage, setActPage] = useState(1);
	/** Same as `sceneScriptTabsRef`, for the Act page's own Script section. */
	const actScriptTabsRef = useRef<HTMLDivElement | null>(null);
	/** `openComment.rect` is a one-time snapshot: re-measure the icon on every
	 *  scroll and follow it, closing if it's gone (same as the main Script
	 *  view). Only one of the Scene/Act sections is mounted at a time, so
	 *  trying every container is safe. */
	useEffect(() => {
		if (!openComment) return;
		const id = openComment.id;
		const containers = [sceneScriptEditorWrapRef.current, sceneScriptPagesRef.current, actScriptPagesRef.current].filter(
			(c): c is HTMLDivElement => c !== null
		);
		const track = () => {
			let icon: Element | null = null;
			let container: HTMLDivElement | null = null;
			for (const c of containers) {
				const found = c.querySelector(`[data-loom-annotation-id="${id}"]`);
				if (found) {
					icon = found;
					container = c;
					break;
				}
			}
			if (!(icon instanceof HTMLElement)) {
				setOpenComment(null);
				return;
			}
			// The icon can still be IN THE DOM (passing the check above) while
			// scrolled fully outside its own container's visible viewport — see
			// script-view.tsx's own copy of this effect for why that matters:
			// repositioning the popover to that clamped spot overlapped the tabs/
			// search bar above the editor instead of tracking the actual text.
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
	/** The panel over the left edge of the page's script or book section: a
	 *  page only ever has one. */
	const [panel, setPanel] = useState<WriterPanelKind | null>(null);
	const writeFm = useFrontmatterWriter(plugin, file);

	// `scriptText` is in the dependency list for the same reason the main
	// Script view's identical effect needs `text`: on the initial-open restore
	// (the ref seeded straight from `localStorage` above, not from a mode
	// switch), this can fire before `scriptText` — and so `sceneExcerpt` and
	// the `FountainField` mounted from it — has actually loaded; guarding on
	// the ref instead of unconditionally clearing it lets the effect retry
	// once `scriptText` arrives, rather than silently dropping the restore.
	useEffect(() => {
		if (sceneScriptMode !== 'write') return;
		const line = pendingSceneScrollLineRef.current;
		if (line === null) return;
		const field = sceneScriptEditorRef.current;
		if (!field) return;
		pendingSceneScrollLineRef.current = null;
		field.scrollToLine(line);
	}, [sceneScriptMode, scriptText]);

	// Same reasoning as the scene effect just above, `bookText` in place of
	// `scriptText` — the "Open this chapter" right-click action (Book/Act's
	// own Preview) navigates here having already seeded
	// `pendingChapterScrollLineRef` from `localStorage`.
	useEffect(() => {
		if (chapterEditorMode !== 'write') return;
		const offset = pendingChapterScrollLineRef.current;
		if (offset === null) return;
		const field = chapterEditorRef.current;
		if (!field) return;
		pendingChapterScrollLineRef.current = null;
		field.scrollToPos(offset);
	}, [chapterEditorMode, bookText]);

	/** Same idea as `pendingSceneScrollLineRef` just above, for the Comments/
	 *  Alternatives browser panels' own "jump to this text" action
	 *  (script-view.tsx's own copy of this pattern) — needs a real
	 *  SELECTION, not just a scroll position. Scene-only: Act has no live
	 *  field to select into any more (see `jumpToActAnnotation`, which opens
	 *  the popover/highlights the icon directly in Pages instead). */
	const pendingSceneSelectRangeRef = useRef<{ from: number; to: number } | null>(null);
	useEffect(() => {
		if (sceneScriptMode !== 'write') return;
		const range = pendingSceneSelectRangeRef.current;
		if (!range) return;
		pendingSceneSelectRangeRef.current = null;
		sceneScriptEditorRef.current?.selectRange(range.from, range.to);
	}, [sceneScriptMode]);


	// Drafts are seeded once per file (component is keyed by path) so index
	// updates triggered by our own saves never clobber what's being typed.
	const [name, setName] = useState(record?.name ?? '');
	const [reward, setReward] = useState(record?.reward ?? '');
	const [date, setDate] = useState(record?.date?.raw ?? '');
	/** Acts: the title emitted into the exported script. */
	const [displayTitle, setDisplayTitle] = useState(record?.displayTitle ?? '');
	/** Scenes: step 2 of "move to another act" — the act picked in step
	 *  1, whose scene list is then shown for drag placement. Null = step 1
	 *  (just the act picker). */
	const [moveTargetAct, setMoveTargetAct] = useState<EntityRecord | null>(null);
	/** Step 2's pending drop position among the target act's scenes (index
	 *  into its sibling list, 0 = the very top) — dragging only updates this;
	 *  nothing actually moves until "Move the scene" commits it. */
	const [movePlaceAt, setMovePlaceAt] = useState(0);
	/** Scenes: the modular heading editor's four parts, seeded from the
	 *  resolved `sceneLocation` entity (not the raw heading text) — that's what
	 *  lets Location/Sublocation reuse the app's normal rename-in-place
	 *  semantics instead of re-parsing a hyphen-joined string every render. */
	const initialSceneLocation =
		record?.type === 'scene' && record.sceneLocation !== ''
			? plugin.indexer.resolve(record.sceneLocation, record.path)
			: null;
	const initialSceneLocationParent =
		initialSceneLocation?.parentLocation != null
			? plugin.indexer.resolve(initialSceneLocation.parentLocation, initialSceneLocation.path)
			: null;
	const [sceneIntExt, setSceneIntExt] = useState(record?.sceneIntExt ?? '');
	const [sceneMain, setSceneMain] = useState(
		initialSceneLocationParent?.name ?? initialSceneLocation?.name ?? ''
	);
	const [sceneSub, setSceneSub] = useState(
		initialSceneLocationParent ? (initialSceneLocation?.name ?? '') : ''
	);
	const [sceneTime, setSceneTime] = useState(record?.sceneTime ?? '');
	// Follow the note: the page can mount before its record is indexed (a
	// restored tab on startup), and a commit lands back here through the
	// index. Typing doesn't change the note until a commit, so this never
	// overwrites a field mid-edit.
	const sceneMainName = initialSceneLocationParent?.name ?? initialSceneLocation?.name ?? '';
	const sceneSubName = initialSceneLocationParent ? (initialSceneLocation?.name ?? '') : '';
	useEffect(() => {
		if (record?.type !== 'scene') return;
		setSceneIntExt(record.sceneIntExt);
		setSceneMain(sceneMainName);
		setSceneSub(sceneSubName);
		setSceneTime(record.sceneTime);
	}, [record?.path, record?.type, record?.sceneIntExt, record?.sceneTime, sceneMainName, sceneSubName]);
	const [sessionNotes, setSessionNotes] = useState<SessionNoteDraft[]>(
		record?.sessionNotes.map((n, idx) => ({ session: n.session ?? '', text: n.text, places: n.places, involved: n.involved, group: n.group, seq: n.seq, idx })) ?? []
	);
	const [objectives, setObjectives] = useState<ObjectiveDraft[]>(
		record?.objectives.map((o) => ({ name: o.name, finishedOn: o.finishedSession ?? '' })) ?? []
	);
	/** Events (GM projects): the "+ Add a condition" builder — OR'd groups of
	 *  AND'd conditions, each a `{ type, target }` linkpath pick. */
	const [specialConditions, setSpecialConditions] = useState<SpecialConditionGroup[]>(
		record?.specialConditions ?? []
	);
	/** Pending alias text (committed via + / Enter into native `aliases`). */
	const [aliasDraft, setAliasDraft] = useState('');
	/** Session graph section, collapsed by default; remembered per file. */
	const [graphOpen, setGraphOpenState] = useState(() => openSessionGraphs.has(file?.path ?? ''));
	const setGraphOpen = (open: boolean) => {
		setGraphOpenState(open);
		if (!file) return;
		if (open) openSessionGraphs.add(file.path);
		else openSessionGraphs.delete(file.path);
	};
	const graphSectionRef = useRef<HTMLDivElement | null>(null);
	const [questsOpen, setQuestsOpen] = useState<{
		active: boolean;
		resolvedThis: boolean;
		resolvedPrev: boolean;
	}>({
		active: true,
		resolvedThis: true,
		resolvedPrev: false,
	});
	/** Per-hub-row entity-type filter for the Involve picker. */
	const [hubFilter, setHubFilter] = useState<Record<string, EntityType | null>>({});
	// A freshly created note opens before metadataCache has indexed it, so the
	// record can arrive one tick after mount — seed the drafts then.
	const seeded = useRef(record !== undefined);
	useEffect(() => {
		if (!record || seeded.current) return;
		seeded.current = true;
		setName(record.name);
		setReward(record.reward);
		setDate(record.date?.raw ?? '');
		setDisplayTitle(record.displayTitle);
		setSessionNotes(record.sessionNotes.map((n, idx) => ({ session: n.session ?? '', text: n.text, places: n.places, involved: n.involved, group: n.group, seq: n.seq, idx })));
		setObjectives(record.objectives.map((o) => ({ name: o.name, finishedOn: o.finishedSession ?? '' })));
		setSpecialConditions(record.specialConditions);
	}, [record]);

	// Link completions offer only this project's entities, searched by their
	// short (user-entered) name — sessions by their date. Inserted as
	// `target|short name` so the raw link resolves AND reads well.
	const linkNames = useMemo(
		() => (project ? buildEntityLinkNames(plugin, project) : []),
		[plugin, project, version]
	);
	const linkLabels = useMemo(
		() => (project ? buildLinkTargetLabels(plugin, project) : new Map<string, string>()),
		[plugin, project, version]
	);

	// Reward supports markdown (links, multiple lines); commits on idle (the
	// markdown field has no blur-style moment that reliably fires before
	// navigation).
	const saveReward = useDebouncedFrontmatterField(plugin, file, FM.reward, 'reward');

	/** Opens a wikilink target from the markdown fields: loom entities get
	 *  their entity page, anything else Obsidian's normal link opening. */
	const openLinkTarget = (target: string, newTab = false) => {
		if (!record) return;
		openEntityLink(plugin, view, record.path, target, newTab);
	};

	/** Act's own Preview's right-click "Open this chapter" (`ActChapterBlocks`'s
	 *  `onOpenChapter`) — book-view.tsx's `openThisChapter`. */
	const openThisChapterFromAct = (chapterId: string, offset: number) =>
		openThisChapter(plugin, project, view, chapterId, offset);

	/** "+ Create …" from a [[ completion: type picker → creation modal with
	 *  the short name prefilled; the finished entity links back in place. */
	const createLinkEntity = (entered: string, insert: (linkInsert: string) => void) => {
		if (!project) return;
		openCreateLinkEntity(plugin, project, entered, insert);
	};

	// Tutorial: the steps done just by arriving on this page.
	const tutorialStep = currentTutorialStep(project?.config);
	const tutorialPage = tutorialPageOf(record?.type);
	const eventKind = record?.eventKind;
	// Back to the graph: any entity page is where that step happens.
	const tutorialPageNow: TutorialPage = tutorialStep === 'graphBack' ? 'entity' : tutorialPage;
	useEffect(() => {
		if (!project) return;
		// The graph's side-panel step ends on a node's page (opened by a
		// double-click there).
		if (tutorialStep === 'graphPanel') {
			advanceTutorial(plugin, project, 'graphPanel');
			return;
		}
		if (tutorialPage === 'scene' && tutorialStep === 'openBeat') {
			advanceTutorial(plugin, project, 'openBeat');
		} else if (tutorialPage === 'location' && tutorialStep === 'openLocations') {
			advanceTutorial(plugin, project, 'openLocations');
		} else if (tutorialPage === 'session' && tutorialStep === 'openSession') {
			advanceTutorial(plugin, project, 'openSession');
		} else if (tutorialPage === 'event' && tutorialStep === 'openEvent') {
			advanceTutorial(plugin, project, 'openEvent');
		} else if (
			tutorialPage === 'event' &&
			eventKind === 'lore' &&
			(tutorialStep === 'eventDecisionPoint' || tutorialStep === 'eventConditions')
		) {
			// A lore event has neither section: nothing to show, move on.
			advanceTutorial(plugin, project, tutorialStep);
		}
	}, [tutorialStep, tutorialPage, eventKind, project, plugin]);

	if (!file || !record) {
		return (
			<div className="loom-entity loom-empty">
				<p>{t('view.entity.notEntity.loading')}</p>
				<button onClick={() => view.navigateTo('markdown', { file: file?.path })}>{t('view.entity.notEntity.openAsMarkdown')}</button>
			</div>
		);
	}

	// The page shell is role-based: `isSession` means "this is the project's
	// chronological anchor" (a Session, or an Act in a writer project), and
	// the parts that really are session-only (dates, attendance) gate on the
	// kind's features instead.
	const anchorType = projectRoleType(project?.config, 'anchor');
	const beatType = projectRoleType(project?.config, 'beat');
	const anchorLabel = entityLabel(anchorType).toLowerCase();
	const beatLabel = entityLabel(beatType).toLowerCase();
	const kindFeatures = features(project?.config);
	/** Writer/Script: the writing lives in the script, not in note fields. */
	const scriptMode = kindFeatures.script;
	// The tutorial takes this page one section at a time, each with a cue to
	// read and move on from.
	const tutSectionStep = tutorialPage === 'other' ? null : tutorialStep;
	const tutLit = (step: TutorialStep) => (tutSectionStep === step ? '' : undefined);
	const tutCue = (step: TutorialStep, text: string, matchLit = false) =>
		tutSectionStep === step && project ? (
			<StartCue key={step} inline matchLit={matchLit} text={text} onNext={() => advanceTutorial(plugin, project, step)} />
		) : null;
	/** Writer, either sub-mode — both resolve quests against their beat type
	 *  (Scene/Chapter) rather than directly against the anchor (Act), unlike
	 *  Player/GM (Session). See `questAnchorRole` below. */
	const isWriterProject = kindFeatures.script || kindFeatures.book;
	/** True for BOTH Writer sub-modes (Script's Acts and Prose's Chapters are
	 *  both manually ordered, `loomSeq`, not dated) — distinct from
	 *  `scriptMode`, which is Script-only. Chronology math (quest resolution
	 *  position, anchor numbering) should key off this, not `scriptMode` —
	 *  a Chapter has no date to fall back to, so using `scriptMode` there
	 *  would silently misorder/misresolve everything against Prose. */
	const seqOrdered = kindFeatures.anchorOrder === 'sequence';
	/** Named by the script rather than here — see the Name field. */
	const scriptNamed =
		scriptMode && (record.type === 'act' ? record.actId !== '' : record.sceneId !== '');
	const sceneActRecord =
		record.sceneAct !== '' ? plugin.indexer.resolve(record.sceneAct, record.path) : null;
	const chapterActRecord =
		record.type === 'chapter' && record.chapterAct !== ''
			? plugin.indexer.resolve(record.chapterAct, record.path)
			: null;
	/** This chapter's own stretch of the Book — heading-stripped, mirrors
	 *  `sceneExcerpt`. Null while the Book/heading doesn't exist yet (an
	 *  orphan, or before the first sync has run). */
	const chapterExcerpt =
		record.type === 'chapter' && bookText !== null && record.chapterId !== ''
			? chapterBookText(bookText, record.chapterId)
			: null;
	/** Chapter's own browse-all panel row data — same shared
	 *  `unresolvedCommentRows`/`undecidedAltRows` (script-notes.ts) Book uses,
	 *  scoped to just `chapterExcerpt` (see `chapterSidePanel`'s own doc
	 *  comment for why that scope, not the whole book). */
	const chapterUnresolvedCommentRowsList =
		chapterExcerpt !== null ? unresolvedCommentRows(chapterExcerpt, bookAnnotations.comments) : [];
	const chapterUndecidedAltRowsList =
		chapterExcerpt !== null ? undecidedAltRows(chapterExcerpt, bookAnnotations.altText) : [];
	/** Always lands in Preview before scrolling — mirrors `Book`'s own
	 *  `jumpToAnnotation` exactly (force the reading surface, not
	 *  `MarkdownFieldHandle`'s narrower `scrollToPos`-only API, which has no
	 *  selection/range concept the way Scene's live `FountainField` does). */
	const jumpToChapterAnnotation = (span: AnnotationSpan) => {
		setPanel(null);
		setChapterEditorMode('pages');
		window.requestAnimationFrame(() => {
			const el = chapterPreviewWrapRef.current?.querySelector(`[data-loom-annotation-content="${span.id}"]`);
			if (!(el instanceof HTMLElement)) return;
			el.scrollIntoView({ behavior: 'smooth', block: 'center' });
			if (span.kind === 'comment') bookAnnotations.handleOpenComment(span.id, el.getBoundingClientRect());
		});
	};
	/** Script-recognized cast — `loomSceneCast`, derived from the script's own
	 *  character cues by `syncScenes`, shown read-only (editing a scene's cast
	 *  means writing the dialogue that names them, not this list). */
	const sceneCastRecords = plugin.indexer.resolveAll(record.sceneCast, record.path);
	/** Factions/Items/other-Locations named via `@[...]` in this scene's
	 *  text — same read-only, script-derived shape as `sceneCastRecords`. */
	const sceneFactionRecords = plugin.indexer.resolveAll(record.sceneFactions, record.path);
	const sceneItemRecords = plugin.indexer.resolveAll(record.sceneItems, record.path);
	const sceneMentionedLocationRecords = plugin.indexer.resolveAll(record.sceneMentionedLocations, record.path);
	/** Book-recognized cast/factions/items/mentioned-locations — `loomChapterCast`
	 *  etc., derived from a plain `[[...]]` wikilink anywhere in the chapter's
	 *  own text by `syncActsChapters`, shown read-only (same "the writing
	 *  itself is the source" reasoning as `sceneCastRecords`, just reading
	 *  Prose's native wikilink syntax instead of Fountain's `@[...]`). */
	const chapterCastRecords = plugin.indexer.resolveAll(record.chapterCast, record.path);
	const chapterFactionRecords = plugin.indexer.resolveAll(record.chapterFactions, record.path);
	const chapterItemRecords = plugin.indexer.resolveAll(record.chapterItems, record.path);
	const chapterMentionedLocationRecords = plugin.indexer.resolveAll(record.chapterMentionedLocations, record.path);
	const sceneExcerpt = sceneScriptText(scriptText, record.sceneId);
	/** This scene's own mini nav panel: whatever `##`+ (branch or ordinary)
	 *  sections exist inside its own line span, using the exact same
	 *  algorithm as the main Script view's nav tree (`buildNavTree`), just
	 *  bounded to this one scene instead of the whole document. */
	const sceneNavScene = scriptParsed?.scenes.find((s) => s.loomId === record.sceneId) ?? null;
	// Built FROM the scene's own heading line (`sceneOwnTree` unwraps that
	// single 'scene' item back out) rather than excluding it — a branch
	// section right under the heading needs `buildNavTree` to have seen the
	// scene item first, or it can't group under its `DP-xx` identifier.
	const sceneNavTree =
		scriptParsed && sceneNavScene
			? sceneOwnTree(scriptParsed, sceneNavScene.line, sceneEndLine(scriptParsed, sceneNavScene))
			: null;
	// The heading line is the script's, not the note's — only what follows it is
	// editable here, so the title and its hidden id can't be typed over.
	// Leading blanks skipped via `computeSceneBodyLineOffset` (shared with the
	// excerpt-to-whole-document line math everywhere else in this component)
	// rather than a bare `.trim()` — trimming the WHOLE joined string would
	// also eat TRAILING blanks, which `sceneScriptText` deliberately leaves
	// alone (its own doc comment) precisely so they survive here too — real
	// content the user typed at the end of their own scene, branch groups'
	// own trailing `= gather` blank line included.
	const sceneBodyOf = (excerpt: string) => excerpt.split('\n').slice(computeSceneBodyLineOffset(excerpt)).join('\n');
	const sceneDraft = sceneExcerpt === null ? '' : sceneBodyOf(sceneExcerpt);
	/** Same Script/Pages scroll sync as the main Script view, scoped to this
	 *  scene's own pagination (`pdfPages` run on just the excerpt, not the
	 *  whole document — a scene's own "page 1" isn't its real position in the
	 *  script). The editor edits `sceneDraft` (body only, heading stripped),
	 *  but `sceneBodyPages` is paginated against the full `sceneExcerpt`
	 *  (heading included, since that's what's actually rendered) — the two
	 *  don't share a line-numbering origin, so `sceneBodyLineOffset` is
	 *  computed once to translate between them. `sceneBodyOf`'s `.trim()`
	 *  means that offset isn't a fixed constant (it eats however many blank
	 *  lines separate the heading from the body), hence computing it instead
	 *  of assuming "heading line + 1". */
	const sceneBodyPages = sceneExcerpt !== null ? pdfPages(parseFountain(sceneExcerpt)) : [];
	const sceneBodyLineOffset = sceneExcerpt !== null ? computeSceneBodyLineOffset(sceneExcerpt) : 0;
	/** A fresh, EXCERPT-relative parse — `sceneNavTree` above uses `scriptParsed`
	 *  (absolute line numbers), which don't line up with `sceneBodyPages`
	 *  (paginated from `sceneExcerpt` alone, line 0 = the scene's own heading).
	 *  The Outline tab needs both a nav tree AND page ranges built from the
	 *  SAME numbering, so it gets its own tree from this parse instead of
	 *  reusing `sceneNavTree`. */
	const sceneExcerptParsed = sceneExcerpt !== null ? parseFountain(sceneExcerpt) : null;
	// Line 0 of the excerpt IS the scene's own heading — built from there
	// (not line 1) via `sceneOwnTree` for the same reason `sceneNavTree`
	// above now is: a branch section needs `buildNavTree` to see the scene
	// item first to group under its decision-point identifier.
	const sceneOutlineTree = sceneExcerptParsed ? sceneOwnTree(sceneExcerptParsed, 0, Infinity) : null;
	/** A branch/section's own page range, same idea as `actScenePageRange`
	 *  — its block is `[section.line, nextSectionAtLevel)`, at whatever level
	 *  it's nested to, since a branch can sit at any depth. */
	const sceneOutlinePageRange = (node: NavNode): string => {
		if (!sceneExcerptParsed) return '—';
		const section = sceneExcerptParsed.sections.find((s) => s.line === node.line);
		if (!section) return '—';
		const end = nextSectionAtLevel(sceneExcerptParsed, section.line, section.level) ?? Infinity;
		return pageRange(sceneBodyPages, section.line, end);
	};
	/** `bodyLine` is 0-based against `sceneDraft` (what `FountainField.getTopLine`
	 *  returns); translated to the excerpt's own line numbering before matching
	 *  against `sceneBodyPages`. */
	const scenePageOfLine = (bodyLine: number) => pageOfLine(sceneBodyPages, bodyLine + sceneBodyLineOffset);
	const sceneLineOfPage = (page: number) => {
		const idx = page - 1;
		if (idx < 0 || idx >= sceneBodyPages.length) return 0;
		const first = sceneBodyPages[idx][0];
		return first ? first.line - sceneBodyLineOffset : 0;
	};
	/** Act page's own Script section — same shape as the Scene page's
	 *  `sceneExcerpt`/`sceneDraft`/`sceneBodyPages`, but spanning every scene
	 *  under this act rather than one heading's worth. The `#` section
	 *  line is stripped from the editable body the same way a scene's heading
	 *  is — the Act page's own Title field is where that line's text is
	 *  actually edited, so the Script section doesn't show a rival copy. */
	const actExcerpt = record.type === 'act' ? actScriptText(scriptText, record.actId) : null;
	/** This act's own nav panel — every scene/branch/sub-section between
	 *  its `#` line and the next top-level one, same `buildNavTree` bounded
	 *  call the Scene page's mini nav uses. */
	const actNavSection =
		record.type === 'act' && scriptParsed
			? (scriptParsed.sections.find((s) => s.level === 1 && s.loomId === record.actId) ?? null)
			: null;
	const actNavTree =
		scriptParsed && actNavSection
			? buildNavTree(
					scriptParsed,
					actNavSection.line + 1,
					nextTopSectionLine(scriptParsed, actNavSection.line) ?? Infinity
				)
			: null;
	const actBodyOf = (excerpt: string) => excerpt.split('\n').slice(1).join('\n').trim();
	const actDraft = actExcerpt === null ? '' : actBodyOf(actExcerpt);
	const actBodyPages = actExcerpt !== null ? pdfPages(parseFountain(actExcerpt)) : [];
	/** Re-parsed straight from the excerpt (its own line numbers, not the whole
	 *  script's), so a scene's page range can be read the same way the main
	 *  Script view's Outline reads `scenePages` — `actScenes[i]` and
	 *  `actExcerptParsed.scenes[i]` line up 1:1 in document order, same
	 *  `seq`-sorted order `syncScenes` already guarantees between the two. */
	const actExcerptParsed = actExcerpt !== null ? parseFountain(actExcerpt) : null;
	const actScenePageRange = (index: number): string => {
		if (!actExcerptParsed) return '—';
		const scene = actExcerptParsed.scenes[index];
		if (!scene) return '—';
		return pageRange(actBodyPages, scene.line, sceneEndLine(actExcerptParsed, scene));
	};
	/** Act pages: the scenes pointing at this act, in script order. */
	const actScenes = plugin.indexer.membersOfAct(record, 'scene').sort(bySeq);
	/** Prose Act page: the chapters pointing at this act, in book order —
	 *  mirrors `actScenes` above. */
	const actChapters = plugin.indexer.membersOfAct(record, 'chapter').sort(bySeq);
	/** Act's own browse-all panel row data — computed PER CHAPTER (each via
	 *  its own `chapterBookText` slice, the same text `ActChapterBlocks`
	 *  itself renders from) and concatenated, rather than run once over the
	 *  whole book: this scopes the panel to just this act's own chapters,
	 *  and avoids feeding `unresolvedCommentRows`/`undecidedAltRows` a
	 *  synthetic concatenation of unrelated chapters' text (their own
	 *  `excerpt` field slices a context window around each match, which
	 *  only makes sense within one real chapter's own prose). Ids are
	 *  globally unique, so concatenating the RESULT lists is safe even
	 *  though each call only sees one chapter's own text. */
	const actChapterExcerpts =
		bookText !== null
			? (() => {
					const book = bookText;
					return actChapters
						.map((ch) => (ch.chapterId !== '' ? chapterBookText(book, ch.chapterId) : null))
						.filter((excerpt): excerpt is string => excerpt !== null);
				})()
			: [];
	const actUnresolvedCommentRowsList = actChapterExcerpts.flatMap((excerpt) =>
		unresolvedCommentRows(excerpt, bookAnnotations.comments)
	);
	const actUndecidedAltRowsList = actChapterExcerpts.flatMap((excerpt) =>
		undecidedAltRows(excerpt, bookAnnotations.altText)
	);
	/** Always lands in Preview before scrolling — mirrors `Book`'s own
	 *  `jumpToAnnotation`/Chapter's own `jumpToChapterAnnotation` exactly. */
	const jumpToActBookAnnotation = (span: AnnotationSpan) => {
		setPanel(null);
		setActBookMode('pages');
		window.requestAnimationFrame(() => {
			const el = actBookPreviewWrapRef.current?.querySelector(`[data-loom-annotation-content="${span.id}"]`);
			if (!(el instanceof HTMLElement)) return;
			el.scrollIntoView({ behavior: 'smooth', block: 'center' });
			if (span.kind === 'comment') bookAnnotations.handleOpenComment(span.id, el.getBoundingClientRect());
		});
	};
	const isSession = roleOf(record.type) === 'anchor';
	const isBeat = roleOf(record.type) === 'beat';
	const vocab = ENTITY_TAGS[record.type];
	const allTags = [...new Set([...vocab, ...record.loomTags])];
	const sessions = project ? plugin.indexer.getAll(anchorType, project.root) : [];

	// This anchor's chronological number: its 1-based position among all the
	// project's anchors — sessions ordered by date, acts by their manual
	// sequence. Computed live (never stored), so it self-corrects when one is
	// deleted or reordered. Ties fall back to creation time, then path.
	const anchorKey = (r: EntityRecord) =>
		kindFeatures.anchorOrder === 'sequence' ? seqKey(r) : r.date?.sortKey ?? 0;
	const sessionNumber = isSession
		? [...sessions]
				.sort(
					(a, b) =>
						anchorKey(a) - anchorKey(b) || a.created - b.created || a.path.localeCompare(b.path)
				)
				.findIndex((s) => s.path === record.path) + 1
		: 0;

	/**
	 * THE write path for a loom frontmatter list on any file: reads the raw
	 * array (legacy spellings included), hands it to `apply`, writes the loom
	 * key back. `apply` may mutate in place or return a replacement. All
	 * cross-file edits (members, other notes' session notes/relationships) go
	 * through here so unknown fields survive and legacy keys get cleaned up.
	 */
	const editFmList = (
		path: string,
		key: string,
		apply: (arr: unknown[]) => unknown[] | void
	) => {
		writeFmAt(plugin.app, path, (fm) => editLoomList(fm, key, apply)).catch((e) => {
			console.error(`Loom Loom: failed to update ${key}`, e);
			new Notice(t('view.entity.common.saveFailed'));
		});
	};

	/** The title, typed over: renames the note, or the heading it stands for in
	 *  the script or the book. Enter and leaving the field both get here, and two
	 *  runs at once could race over the same files, so one waits out the other. */
	const commitName = async () => {
		if (commitNameInFlightRef.current) return;
		commitNameInFlightRef.current = true;
		try {
			if (!project || !(await renameEntity(plugin, project, record, name))) setName(record.name);
		} finally {
			commitNameInFlightRef.current = false;
		}
	};

	// Aliases live in Obsidian's native `aliases` frontmatter — that's what
	// link suggestions read — so edits here go straight to that key. The alias
	// equal to the display name is plugin-managed (kept in sync by renames)
	// and left out of `record.aliases`.
	const addAlias = () => {
		const alias = aliasDraft.trim();
		setAliasDraft('');
		if (alias === '' || alias === record.name || record.aliases.includes(alias)) return;
		writeFm((fm) => {
			const cur: unknown[] = Array.isArray(fm.aliases) ? (fm.aliases as unknown[]) : [];
			fm.aliases = [...cur, alias];
		});
	};
	const removeAlias = (alias: string) => {
		writeFm((fm) => {
			const cur: unknown[] = Array.isArray(fm.aliases) ? (fm.aliases as unknown[]) : [];
			fm.aliases = cur.filter((a) => a !== alias);
		});
	};
	// Renaming an alias in place (not remove + add) is the one moment both the
	// old and new wording are known, so links written with the old alias are
	// rewritten to the new one.
	const renameAlias = (alias: string) => {
		new TextInputModal(plugin.app, {
			title: t('view.entity.common.renameAliasTitle', { alias }),
			initial: alias,
			cta: t('view.list.rename'),
			onSubmit: (value) => {
				const next = value.trim();
				if (next === '' || next === alias) return;
				if (record.aliases.includes(next) || next === record.name) {
					new Notice(t('view.entity.common.aliasTaken'));
					return;
				}
				writeFm((fm) => {
					const cur: unknown[] = Array.isArray(fm.aliases) ? (fm.aliases as unknown[]) : [];
					fm.aliases = cur.map((a) => (a === alias ? next : a));
				});
				void renameAliasInLinks(plugin, file, alias, next);
				if (project) void followRenameInScript(plugin, project, record, alias, next);
			},
		}).open();
	};

	const commitDate = async (raw: string) => {
		if (!(await setSessionDate(plugin, project, record, raw))) setDate(record.date?.raw ?? '');
	};

	const commitDisplayTitle = (raw: string = displayTitle) => {
		const value = raw.trim();
		if (value === record.displayTitle) return;
		writeFm((fm) => {
			setLoomKey(fm, FM.displayTitle, value);
		});
		// A section never exports, so the title has to reach the script as its
		// own centered-bold line — otherwise editing this field changed nothing
		// anyone would ever see in the output.
		if (project) void pushActTitles(plugin, project);
	};

	/** Scene page: INT./EXT. and time-of-day are plain script-heading text —
	 *  no entity behind them, so a commit is just a heading rewrite. INT./EXT.
	 *  is a dropdown of the project's `headingPrefixes` only: free text there would stop
	 *  the line being a scene heading at all. */
	const scriptLanguage = project?.config.scriptLanguage ?? 'en';
	const commitSceneIntExt = (value: string) => {
		if (!project || record.type !== 'scene') return;
		setSceneIntExt(value);
		if (value === record.sceneIntExt) return;
		void mutateScriptBufferAndFlush(plugin, project, (r) => setSceneHeadingParts(r, record.sceneId, { intExt: value }));
	};
	const commitSceneTime = (raw: string = sceneTime) => {
		if (!project || record.type !== 'scene') return;
		const value = raw.trim().toUpperCase();
		if (value === record.sceneTime) return;
		void mutateScriptBufferAndFlush(plugin, project, (r) => setSceneHeadingParts(r, record.sceneId, { timeOfDay: value }));
	};

	/** A confirm dialog that resolves to whether the user actually confirmed —
	 *  `ConfirmModal` only takes an onConfirm callback, so this wraps its
	 *  close in a Promise for call sites that need to branch on the answer
	 *  (aborting an in-flight commit on Cancel) rather than fire-and-forget. */
	const confirmDialog = (heading: string, detail: string, confirmText: string, danger = true): Promise<boolean> =>
		new Promise((resolve) => {
			let confirmed = false;
			const modal = new ConfirmModal(
				plugin.app,
				heading,
				detail,
				() => {
					confirmed = true;
				},
				confirmText,
				undefined,
				danger
			);
			const close = modal.onClose.bind(modal);
			modal.onClose = () => {
				close();
				resolve(confirmed);
			};
			modal.open();
		});

	/**
	 * Scene page: commits the Location + Sublocation fields together (they're
	 * interdependent — changing one can mean reparenting the other).
	 *
	 * Location/Sublocation ARE the linked entity's Name field, same as
	 * everywhere else in the app: if a location/sublocation is already linked
	 * to this scene, editing the text renames THAT entity rather than
	 * creating a differently-named duplicate and silently detaching the old
	 * one. Only when nothing is linked yet does it fall back to matching an
	 * existing location by name, or creating a new one.
	 *
	 * A rename that would land on an ALREADY-linked entity's own name asks
	 * first (`resolveOrRename`'s confirm step, below) — that entity may be
	 * referenced by other scenes too, so silently renaming it everywhere off
	 * one scene's heading edit was a trap. Cancelling reverts the field(s)
	 * that would have been renamed and aborts the whole commit rather than
	 * leaving Location and Sublocation half-applied against each other.
	 */
	/** Takes the values explicitly where the caller just set them — the
	 *  state here is still the previous render's. */
	const commitSceneLocation = async (main: string = sceneMain, sub: string = sceneSub) => {
		if (!project || record.type !== 'scene') return;
		const mainName = main.trim();
		if (mainName === '') return;
		const subName = sub.trim();
		const mainKey = mainName.toLowerCase();
		if (mainKey === sceneMainName.trim().toLowerCase() && subName.toLowerCase() === sceneSubName.trim().toLowerCase()) return;
		const topLevel = plugin.indexer.getAll('location', record.project).filter((r) => r.parentLocation === null);

		/** Null return means the user cancelled a rename confirmation — the
		 *  caller aborts rather than proceeding with a half-decided commit. */
		const resolveOrRename = async (
			name: string,
			key: string,
			current: EntityRecord | null,
			candidates: EntityRecord[],
			onCreate: () => Promise<EntityRecord>,
			kind: string
		): Promise<EntityRecord | null> => {
			if (current) {
				if (current.name.trim().toLowerCase() === key) return current;
				const other = candidates.find((r) => r.name.trim().toLowerCase() === key && r.path !== current.path);
				if (other) return other;
				const ok = await confirmDialog(
					t('view.entity.scene.renameConfirmTitle', { name: current.name, newName: name }),
					kind === 'sublocation'
						? t('view.entity.scene.renameSublocationDetail')
						: t('view.entity.scene.renameLocationDetail'),
					t('view.list.rename'),
					false
				);
				if (!ok) return null;
				await renameEntityRecord(plugin, project, current, name);
				return { ...current, name };
			}
			const existing = candidates.find((r) => r.name.trim().toLowerCase() === key);
			return existing ?? (await onCreate());
		};

		const currentSub = initialSceneLocationParent ? initialSceneLocation : null;
		const currentMain = initialSceneLocationParent ?? initialSceneLocation;
		const mainRecord = await resolveOrRename(
			mainName,
			mainKey,
			currentMain,
			topLevel,
			async () => {
				const created = await createEntity(plugin, project, 'location', {
					name: mainName,
					tag: '',
					date: '',
					notes: '',
				});
				return { ...pcGroupStub(record.project), path: created.path, name: mainName, type: 'location' };
			},
			'location'
		);
		if (!mainRecord) {
			setSceneMain(currentMain?.name ?? '');
			return;
		}

		let target = mainRecord;
		if (subName !== '') {
			const subKey = subName.toLowerCase();
			const siblings = plugin.indexer
				.getAll('location', record.project)
				.filter(
					(r) =>
						r.parentLocation !== null &&
						plugin.indexer.resolve(r.parentLocation, r.path)?.path === mainRecord.path
				);
			const subUnderSameParent =
				currentSub &&
				currentSub.parentLocation != null &&
				plugin.indexer.resolve(currentSub.parentLocation, currentSub.path)?.path === mainRecord.path;
			if (subUnderSameParent) {
				const resolved = await resolveOrRename(
					subName,
					subKey,
					currentSub,
					siblings,
					async () => {
						const created = await createEntity(plugin, project, 'location', {
							name: subName,
							tag: '',
							date: '',
							notes: '',
							parentLocation: linkTargetOf(mainRecord),
						});
						return {
							...pcGroupStub(record.project),
							path: created.path,
							name: subName,
							type: 'location',
							parentLocation: linkTargetOf(mainRecord),
						};
					},
					'sublocation'
				);
				if (!resolved) {
					setSceneSub(currentSub?.name ?? '');
					return;
				}
				target = resolved;
			} else if (currentSub) {
				// The main location changed while a sublocation was already
				// linked — follow it onto the new parent instead of spawning a
				// second sublocation with the same name.
				const other = siblings.find((r) => r.name.trim().toLowerCase() === subKey);
				if (other) target = other;
				else {
					if (currentSub.name.trim().toLowerCase() !== subKey) {
						const ok = await confirmDialog(
							t('view.entity.scene.renameConfirmTitle', { name: currentSub.name, newName: subName }),
							t('view.entity.scene.renameSublocationDetail'),
							t('view.list.rename'),
							false
						);
						if (!ok) {
							setSceneSub(currentSub.name);
							return;
						}
					}
					await reparentLocation(currentSub, mainRecord);
					target = { ...currentSub, name: subName, parentLocation: linkTargetOf(mainRecord) };
					if (currentSub.name.trim().toLowerCase() !== subKey) {
						await renameEntityRecord(plugin, project, target, subName);
					}
				}
			} else {
				const existing = siblings.find((r) => r.name.trim().toLowerCase() === subKey);
				target =
					existing ??
					(await (async () => {
						const created = await createEntity(plugin, project, 'location', {
							name: subName,
							tag: '',
							date: '',
							notes: '',
							parentLocation: linkTargetOf(mainRecord),
						});
						return {
							...pcGroupStub(record.project),
							path: created.path,
							name: subName,
							type: 'location',
							parentLocation: linkTargetOf(mainRecord),
						};
					})());
			}
		}

		writeFm((fm) => setLoomKey(fm, FM.sceneLocation, `[[${linkTargetOf(target)}]]`));
		void mutateScriptBufferAndFlush(plugin, project, (raw) =>
			setSceneHeadingParts(raw, record.sceneId, { location: joinLocationSub(mainRecord.name, subName) })
		);
	};

	/**
	 * The Sublocation field's own blur handler. Clearing a linked sublocation
	 * asks first — "clear the field" reads as "I don't want this sublocation",
	 * so confirming deletes its note. The field reverts immediately and is
	 * only actually cleared on confirm.
	 */
	const commitSceneSubBlur = () => {
		const currentSub = initialSceneLocationParent ? initialSceneLocation : null;
		if (sceneSub.trim() === '' && currentSub) {
			const subName = currentSub.name;
			setSceneSub(subName);
			void confirmDialog(
				t('view.entity.scene.deleteSublocationTitle', { name: subName }),
				t('view.entity.scene.deleteSublocationDetail'),
				t('project.common.delete')
			).then((ok) => {
				if (!ok) return;
				setSceneSub('');
				void commitSceneLocation(sceneMain, '').then(() => deleteEntityNote(plugin, currentSub));
			});
			return;
		}
		void commitSceneLocation();
	};

	const commitSessionNotes = (next: SessionNoteDraft[]) => {
		setSessionNotes(next);
		const asLink = (v: string) => (v.startsWith('[[') ? v : `[[${v}]]`);
		editFmList(record.path, FM.sessionNotes, (arr) =>
			next
				.filter(
					(n) =>
						n.session.trim() !== '' ||
						n.text.trim() !== '' ||
						n.involved.length > 0 ||
						n.group.length > 0 ||
						n.places.length > 0
				)
				.map((n) => {
					// Merge over the stored entry (matched by seeded index) so
					// fields this editor doesn't know about survive; every field
					// it does know is written — dropping one silently erases it.
					const prev =
						n.idx !== null && typeof arr[n.idx] === 'object' && arr[n.idx] !== null
							? { ...(arr[n.idx] as Record<string, unknown>) }
							: {};
					const out: Record<string, unknown> = {
						...prev,
						session: n.session.trim() === '' ? '' : `[[${n.session.trim()}]]`,
						text: n.text,
					};
					if (n.places.length > 0) out.places = n.places.map(asLink);
					else delete out.places;
					if (n.involved.length > 0) out.involved = n.involved.map(asLink);
					else delete out.involved;
					if (n.group.length > 0) out.group = n.group.map(asLink);
					else delete out.group;
					if (n.seq !== null) out.seq = n.seq;
					return out;
				})
		);
	};

	// Quest objectives: written to `loomObjectives` as `{ name, finishedOn? }`.
	// Empty rows (no name, no session) are dropped on commit.
	const commitObjectives = (next: ObjectiveDraft[]) => {
		setObjectives(next);
		editFmList(record.path, FM.objectives, () =>
			next
				.filter((o) => o.name.trim() !== '' || o.finishedOn !== '')
				.map((o) => {
					const out: Record<string, unknown> = { name: o.name };
					if (o.finishedOn !== '') out.finishedOn = `[[${o.finishedOn}]]`;
					return out;
				})
		);
	};

	const pcs = isSession && project ? attendancePcs(plugin, project, record) : [];
	const attendingPaths = new Set(
		record.attendance
			.map((lp) => plugin.indexer.resolve(lp, record.path)?.path)
			.filter((p): p is string => p !== undefined)
	);

	// Quest fields: giver characters (several), received/outcome sessions, reward.
	const isQuest = record.type === 'quest';
	const questGiverRecords = isQuest
		? record.questGivers
				.map((lp) => plugin.indexer.resolve(lp, record.path))
				.filter((r): r is EntityRecord => r !== null && r !== undefined)
		: [];
	const characters = isQuest && project ? plugin.indexer.getAll('character', project.root) : [];
	const writeQuestGivers = (targets: string[]) => {
		writeFm((fm) => {
			setLoomKey(fm, FM.questGiver, targets.map((n) => `[[${n}]]`));
		});
	};
	const questReceived =
		isQuest && record.questReceived !== null
			? plugin.indexer.resolve(record.questReceived, record.path)
			: null;
	const questOutcomeSession =
		isQuest && record.questOutcomeSession !== null
			? plugin.indexer.resolve(record.questOutcomeSession, record.path)
			: null;
	const setQuestSession = (key: 'questReceived' | 'questOutcomeSession', target: string | null) => {
		writeFm((fm) => {
			setLoomKey(fm, key === 'questReceived' ? FM.questReceived : FM.questOutcomeSession, target === null ? '' : `[[${target}]]`);
		});
	};
	const setQuestOutcome = (outcome: string) => {
		writeFm((fm) => {
			setLoomKey(fm, FM.questOutcome, outcome);
			if (outcome === '') setLoomKey(fm, FM.questOutcomeSession, '');
		});
	};
	const sessionsNewestFirst = [...sessions].sort((a, b) => (b.date?.sortKey ?? 0) - (a.date?.sortKey ?? 0));
	// A quest resolves against whatever unit play/writing actually happens
	// in: Sessions in a Player/GM project (acts/chapters have no date or
	// single sitting of their own) — but a Scene in Writer/Script or a
	// Chapter in Writer/Prose, both of which resolve against their beat
	// type rather than the anchor, unlike Player/GM. `questAnchorRole` is
	// what a resolved link must be to count as valid.
	const questAnchorType = isWriterProject ? beatType : anchorType;
	const questAnchorRole = isWriterProject ? 'beat' : 'anchor';
	const questAnchorsSorted = (project ? plugin.indexer.getAll(questAnchorType, project.root) : [])
		.slice()
		.sort((a, b) =>
			seqOrdered ? (seqKey(a)) - (seqKey(b)) : (b.date?.sortKey ?? 0) - (a.date?.sortKey ?? 0)
		);
	// --- What the page's fields are made of --------------------------------------
	/** What this page's own note is linked by. */
	const selfTarget = linkTargetOf(record);
	const linking: Linking = {
		app: plugin.app,
		names: linkNames,
		linkLabels,
		ambientSuggestDismissMs: plugin.settings.ambientLinkSuggestDismissMs,
		onOpenLink: openLinkTarget,
		onCreateEntity: createLinkEntity,
	};
	const byName = (records: EntityRecord[]) => [...records].sort((a, b) => a.name.localeCompare(b.name));
	const labelOf = (r: EntityRecord) => (r.type === 'location' ? locationLabel(r, plugin) : recordLabel(r, project));
	const tagLabel = (tag: string) =>
		record.type === 'quest' ? t(`settings.entities.questTagNames.${tag}` as LocaleKey) : tag;
	const plainChip = (r: EntityRecord) => (
		<EntityChip key={r.path} plugin={plugin} record={r} onOpen={() => view.openEntity(r.path)} />
	);
	/** Chips that can be taken off, then the field that adds more. */
	const chipRow = (
		records: EntityRecord[],
		o: { onRemove: (r: EntityRecord) => void; removeLabel: string; add?: ReactNode }
	) => (
		<div className="loom-chips">
			{records.map((r) => (
				<EntityChip
					key={r.path}
					plugin={plugin}
					record={r}
					label={labelOf(r)}
					onOpen={() => view.openEntity(r.path)}
					onRemove={() => o.onRemove(r)}
					removeLabel={o.removeLabel}
				/>
			))}
			{o.add}
		</div>
	);
	/** Chips under the chip they belong to, on a thread of their own. */
	const nested = (parent: EntityRecord, children: ReactNode) => (
		<div key={parent.path} className="loom-nest">
			{plainChip(parent)}
			<div className="loom-nest-items">{children}</div>
		</div>
	);
	/** One note, picked: its chip, or until there is one a field to pick or make it. */
	const anchorPicker = (
		current: EntityRecord | null,
		onPick: (target: string) => void,
		onClear: () => void,
		placeholder: string,
		options: EntityRecord[],
		createType: EntityType,
		removeLabel = t('view.entity.common.clearSession'),
		icon?: string
	) =>
		current ? (
			chipRow([current], { onRemove: onClear, removeLabel })
		) : (
			<SearchableSelect
				quiet
				icon={icon}
				placeholder={placeholder}
				options={options.map((r) => ({ value: linkTargetOf(r), label: labelOf(r) }))}
				onPick={onPick}
				action={createAction(plugin, createType, project, { onCreated: (created) => onPick(created.basename) })}
			/>
		);
	// Locations: `parentLocation` makes this a sublocation — dedicated logic,
	// deliberately not a relationship. Any location can hold sublocations of
	// its own (nesting); the parent picker excludes the location itself and
	// its descendants so a cycle can't be built.
	const isLocation = record.type === 'location';
	const projectLocations =
		isLocation && project ? plugin.indexer.getAll('location', project.root) : [];
	const resolveParentOf = (l: EntityRecord) =>
		l.parentLocation !== null ? plugin.indexer.resolve(l.parentLocation, l.path) : null;
	const parentLocation = isLocation ? resolveParentOf(record) : null;
	// Children follow the parent's drag-reordered `sublocationOrder`; entries
	// not (yet) in it append alphabetically.
	const sublocOrderIdx = new Map<string, number>(
		record.sublocationOrder
			.map((lp, i) => [plugin.indexer.resolve(lp, record.path)?.path, i] as const)
			.filter((e): e is [string, number] => e[0] !== undefined)
	);
	const sublocations = projectLocations
		.filter((l) => l.path !== record.path && resolveParentOf(l)?.path === record.path)
		.sort(
			(a, b) =>
				(sublocOrderIdx.get(a.path) ?? Number.MAX_SAFE_INTEGER) -
					(sublocOrderIdx.get(b.path) ?? Number.MAX_SAFE_INTEGER) ||
				a.name.localeCompare(b.name)
		);
	const writeSublocationOrder = (ordered: EntityRecord[]) => {
		plugin.indexer.patchRecord(record.path, { sublocationOrder: ordered.map(linkTargetOf) });
		writeFm((fm) => {
			setLoomKey(fm, FM.sublocationOrder, ordered.map((s) => `[[${linkTargetOf(s)}]]`));
		});
	};
	/** Makes a sublocation a main location of its own — the ✕ on its parent's
	 *  Sublocations list or on its own "Sublocation of" chip. */
	const releaseSublocation = (s: EntityRecord) => {
		const childFile = plugin.app.vault.getFileByPath(s.path);
		if (!childFile) return;
		void (async () => {
			try {
				await plugin.app.fileManager.processFrontMatter(childFile, (fm: Record<string, unknown>) => {
					clearFmKeys(fm, 'loomparentlocation', 'parentlocation');
				});
				// Back to the top-level name (no parent).
				await renameLocationFile(s, undefined);
			} catch (e) {
				console.error('Loom Loom: failed to detach sublocation', e);
				new Notice(t('view.entity.location.detachFailed'));
			}
		})();
	};
	const detachSublocation = (s: EntityRecord) => {
		releaseSublocation(s);
		writeSublocationOrder(sublocations.filter((o) => o.path !== s.path));
	};
	const descendsFromThis = (l: EntityRecord): boolean =>
		plugin.indexer.locationAncestors(l).some((p) => p.path === record.path);

	// --- Regions: a grouping layer above locations (item "Part of region"). -----
	const isRegion = record.type === 'region';
	// Regions available to pick as a location's "Part of region".
	const regions = (isLocation || isRegion) && project ? plugin.indexer.getAll('region', project.root) : [];
	// A sublocation never owns its own `region` — it's inherited from
	// whichever main (top-level) location it ultimately sits under, walking
	// the `parentLocation` chain. `region` is only ever WRITTEN on a main
	// location's own frontmatter (both here and the creation modal) — never
	// on a sublocation's — which is also what keeps a sublocation from ever
	// drawing its own region graph edge (only location->region and
	// sublocation->location edges are wanted; see `FM.region`'s own doc
	// comment for the full reasoning).
	const isSublocationPage = isLocation && record.parentLocation !== null;
	const effectiveRegionOwner = isLocation
		? ([record, ...plugin.indexer.locationAncestors(record)].pop() ?? record)
		: null;
	const currentRegion =
		effectiveRegionOwner?.region && effectiveRegionOwner.region !== ''
			? plugin.indexer.resolve(effectiveRegionOwner.region, effectiveRegionOwner.path)
			: null;
	const setLocationRegion = (target: string) =>
		void writeFmAt(plugin.app, record.path, (fm) => setLoomKey(fm, FM.region, `[[${target}]]`));
	const clearLocationRegion = () =>
		void writeFmAt(plugin.app, record.path, (fm) => clearFmKeys(fm, 'loomregion', 'region'));
	// Region page: its member locations, ordered by the region's `regionOrder`.
	const regionLocations = (() => {
		if (!isRegion || !project) return [];
		const orderIdx = new Map<string, number>(
			record.regionOrder
				.map((lp, i) => [plugin.indexer.resolve(lp, record.path)?.path, i] as const)
				.filter((e): e is [string, number] => e[0] !== undefined)
		);
		return plugin.indexer
			.getAll('location', project.root)
			.filter((l) => l.region !== null && plugin.indexer.resolve(l.region, l.path)?.path === record.path)
			.sort(
				(a, b) =>
					(orderIdx.get(a.path) ?? Number.MAX_SAFE_INTEGER) -
						(orderIdx.get(b.path) ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name)
			);
	})();
	const writeRegionOrder = (ordered: EntityRecord[]) => {
		writeFm((fm) => setLoomKey(fm, FM.regionOrder, ordered.map((s) => `[[${linkTargetOf(s)}]]`)));
	};
	/** Sets a location's region to this region (region page "Add location"). */
	const addRegionLocation = (target: string) => {
		void (async () => {
			// A location just made via this field's own "+ Create new" action
			// isn't indexed yet the instant `onCreated` fires — Obsidian's
			// metadataCache re-parses a write on its own later tick, not
			// synchronously (see `waitForMetadataSync`'s doc comment). Resolve
			// immediately first (the common case: an already-existing pick,
			// where waiting would just be a pointless delay); only fall back to
			// waiting when that comes up empty.
			const rec = await resolveFresh(plugin.app, plugin.indexer, target, record.path);
			if (!rec) return;
			if (!(await writeFmAt(plugin.app, rec.path, (fm) => setLoomKey(fm, FM.region, `[[${linkTargetOf(record)}]]`)))) {
				return;
			}
			writeRegionOrder([...regionLocations, rec]);
		})();
	};
	/** Removes a location from this region (clears its `region`). */
	const removeRegionLocation = (l: EntityRecord) => {
		if (!plugin.app.vault.getFileByPath(l.path)) return;
		void writeFmAt(plugin.app, l.path, (fm) => clearFmKeys(fm, 'loomregion', 'region'));
		writeRegionOrder(regionLocations.filter((o) => o.path !== l.path));
	};
	/** Whether a place location falls under this region (it or an ancestor is a
	 *  member) — mirrors the location `places` ancestor-propagation, one layer up. */
	const placeInThisRegion = (place: EntityRecord): boolean =>
		[place, ...plugin.indexer.locationAncestors(place)].some(
			(cur) =>
				cur.type === 'location' &&
				cur.region !== null &&
				plugin.indexer.resolve(cur.region, cur.path)?.path === record.path
		);

	// --- Decision Points (GM projects): a grouping layer above events, --------
	// --- mirroring Regions above locations exactly. ---------------------------
	const isDecisionPoint = record.type === 'decisionPoint';
	const isEvent = record.type === 'event';
	// Decision points available to pick as an event's own field, GM projects only.
	const decisionPoints =
		isEvent && kindFeatures.eventPlanning && project ? plugin.indexer.getAll('decisionPoint', project.root) : [];
	const currentDecisionPoint =
		record.decisionPoint !== null ? plugin.indexer.resolve(record.decisionPoint, record.path) : null;
	/** Runs the lock evaluator over the whole project. `justWritten`, when
	 *  given, is awaited via `waitForMetadataSync` first — the ONE record at
	 *  risk of being stale is whichever file a caller just wrote, so
	 *  targeting that file specifically is both correct AND cheap (no
	 *  project-wide rescan the way `rebuildNow` would be, which doesn't even
	 *  fix the staleness — it just re-reads metadataCache exactly as it
	 *  currently stands, same race). Called after any edit that can affect
	 *  an event's lock state; a no-op outside GM projects. */
	const triggerEventLockRecompute = (justWritten?: TFile | null) => {
		if (!project || !kindFeatures.eventPlanning) return;
		void (async () => {
			if (justWritten) await waitForMetadataSync(plugin.app, justWritten);
			await recomputeEventLocks(plugin.app, plugin.indexer, project.root);
		})();
	};
	/** Awaitable sibling of `writeFm` — same target file, same error handling,
	 *  just exposes the write's completion so a lock recompute can be chained
	 *  after it lands rather than firing on a stale index. */
	const writeFmAwait = async (apply: (fm: Record<string, unknown>) => void) => {
		if (!file) return;
		try {
			await plugin.app.fileManager.processFrontMatter(file, apply);
		} catch (e) {
			console.error('Loom Loom: failed to update frontmatter', e);
			new Notice(t('view.entity.common.saveFailed'));
		}
	};
	const setEventDecisionPoint = (target: string | null) => {
		void (async () => {
			if (target === null) {
				await writeFmAwait((fm) => clearFmKeys(fm, 'loomdecisionpoint', 'decisionpoint'));
				triggerEventLockRecompute(file);
				return;
			}
			// Same fast-path-then-wait resolve as `addDecisionPointEvent` — a
			// Decision Point just made via this field's own "+ Create new"
			// action isn't indexed yet the instant `onCreated` fires.
			const dp = await resolveFresh(plugin.app, plugin.indexer, target, record.path);
			if (!dp) return;
			// A brand-new Decision Point has no session of its own yet, so this
			// always auto-adopts THIS event's session with no conflict (see
			// `reconcileSessionBeforeLink`) — the same call handles "picked an
			// existing Decision Point" and "just created one" identically.
			if (project) {
				const conflict = await reconcileSessionBeforeLink(plugin.app, plugin.indexer, dp, record);
				if (conflict) {
					const linked = await new SessionConflictModal(plugin.app, conflict, plugin, project).openAndWait();
					if (!linked) return;
				}
			}
			await writeFmAwait((fm) => setLoomKey(fm, FM.decisionPoint, `[[${target}]]`));
			triggerEventLockRecompute(file);
		})();
	};
	// Decision Point page: its own session — a direct link, not a full
	// `sessionNotes` array (see `FM.decisionPointSession`'s doc comment).
	// Changing it cascades onto every member event's own session.
	const currentDpSession =
		record.decisionPointSession !== null ? plugin.indexer.resolve(record.decisionPointSession, record.path) : null;
	const setDecisionPointSession = (target: string | null) => {
		void (async () => {
			const ok = await cascadeDecisionPointSession(plugin.app, plugin.indexer, record, target);
			if (!ok) new Notice(t('view.entity.common.saveFailed'));
		})();
	};
	// Decision Point page: its member events, ordered by `decisionPointOrder`.
	const decisionPointEvents = (() => {
		if (!isDecisionPoint || !project) return [];
		const orderIdx = new Map<string, number>(
			record.decisionPointOrder
				.map((lp, i) => [plugin.indexer.resolve(lp, record.path)?.path, i] as const)
				.filter((e): e is [string, number] => e[0] !== undefined)
		);
		return decisionPointEventsOf(record, plugin.indexer).sort(
				(a, b) =>
					(orderIdx.get(a.path) ?? Number.MAX_SAFE_INTEGER) -
						(orderIdx.get(b.path) ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name)
			);
	})();
	const writeDecisionPointOrder = (ordered: EntityRecord[]) => {
		writeFm((fm) => setLoomKey(fm, FM.decisionPointOrder, ordered.map((s) => `[[${linkTargetOf(s)}]]`)));
	};
	/** Sets an event's decision point to this one (decision point page "Add event"). */
	const addDecisionPointEvent = (target: string) => {
		void (async () => {
			// Same fast-path-then-wait pattern as `addRegionLocation` above — an
			// event just made via this field's own "+ New event" action isn't
			// indexed yet the instant `onCreated` fires.
			const rec = await resolveFresh(plugin.app, plugin.indexer, target, record.path);
			if (!rec) return;
			// A brand-new event has no session of its own yet, so this always
			// auto-adopts THIS decision point's session with no conflict (see
			// `reconcileSessionBeforeLink`) — the same call handles "picked an
			// existing event" and "just created one" identically.
			if (project) {
				const conflict = await reconcileSessionBeforeLink(plugin.app, plugin.indexer, record, rec);
				if (conflict) {
					const linked = await new SessionConflictModal(plugin.app, conflict, plugin, project).openAndWait();
					if (!linked) return;
				}
			}
			const f = plugin.app.vault.getFileByPath(rec.path);
			if (!f) return;
			try {
				await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) =>
					setLoomKey(fm, FM.decisionPoint, `[[${linkTargetOf(record)}]]`)
				);
			} catch (e) {
				console.error('Loom Loom: failed to update frontmatter', e);
				new Notice(t('view.entity.common.saveFailed'));
				return;
			}
			writeDecisionPointOrder([...decisionPointEvents, rec]);
			triggerEventLockRecompute(f);
		})();
	};
	/** Removes an event from this decision point (clears its `decisionPoint`). */
	const removeDecisionPointEvent = (e: EntityRecord) => {
		const f = plugin.app.vault.getFileByPath(e.path);
		if (!f) return;
		void (async () => {
			await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
				clearFmKeys(fm, 'loomdecisionpoint', 'decisionpoint');
			});
			writeDecisionPointOrder(decisionPointEvents.filter((o) => o.path !== e.path));
			triggerEventLockRecompute(f);
		})();
	};

	// Events (GM projects): status pill + Improvised tick. The pill only ever
	// writes `planned`/`happened`/`lore` directly — `locked` is written solely
	// by the lock-recompute pass (`recomputeEventLocks`, gm-lock.ts), never
	// picked here.
	const setEventStatus = (kind: EventKind) => {
		void (async () => {
			await writeFmAwait((fm) => setLoomKey(fm, FM.eventKind, kind));
			triggerEventLockRecompute(file);
		})();
	};
	const setImprovised = (v: boolean) => {
		writeFm((fm) => setLoomKey(fm, FM.improvised, v));
	};
	const commitSpecialConditions = (next: SpecialConditionGroup[]) => {
		setSpecialConditions(next);
		void (async () => {
			// Compute the new lock state synchronously against the EDITED
			// conditions and write it in the same transaction as the edit, so
			// deleting a condition unlocks the event immediately rather than
			// after `triggerEventLockRecompute` catches up. A frozen
			// (`happened`/`lore`) event is never touched, matching
			// `recomputeEventLocks`.
			const stillFrozen = record.eventKind === 'happened' || record.eventKind === 'lore';
			const result =
				!stillFrozen && project && kindFeatures.eventPlanning
					? evaluateEvent({ ...record, specialConditions: next }, plugin.indexer, project.root)
					: null;
			await writeFmAwait((fm) => {
				setLoomKey(
					fm,
					FM.specialConditions,
					next.map((g) => ({
						conditions: g.conditions.map((c) => ({
							type: c.type,
							target: c.target === '' ? '' : `[[${c.target}]]`,
						})),
					}))
				);
				if (result) {
					setLoomKey(fm, FM.eventKind, result.eventKind);
					setLoomKey(fm, FM.eventLockReasons, result.reasons);
				}
			});
			// Backstop only now — the write above already applied this event's
			// own new lock state, so this pass has nothing left to do for IT,
			// but still catches any knock-on effect on OTHER events (e.g. this
			// event just became the last one needed to unblock a sibling's own
			// `eventHappened` condition — never true here since editing
			// conditions can't change THIS event's own `happened` status, but
			// kept for the same defense-in-depth every other lock-affecting
			// write in this file already has).
			triggerEventLockRecompute(file);
		})();
	};
	/** Which entity type a condition's target search picks from. */
	const conditionTargetType = (type: SpecialConditionType): EntityType =>
		type === 'characterAlive'
			? 'character'
			: type === 'groupCarriesItem'
				? 'item'
				: type === 'eventHappened'
					? 'event'
					: 'decisionPoint';
	const conditionTypeLabel = (type: SpecialConditionType): string =>
		t(`view.entity.event.condition${type.charAt(0).toUpperCase()}${type.slice(1)}` as LocaleKey);
	/** The target-search list + placeholder for one condition row, scoped to
	 *  this project and excluding the event's own page as a target. */
	const conditionPickerFor = (type: SpecialConditionType): { list: EntityRecord[]; placeholder: string } => {
		const targetType = conditionTargetType(type);
		const list = project
			? plugin.indexer.getAll(targetType, project.root).filter((r) => r.path !== record.path)
			: [];
		const placeholderKey =
			targetType === 'character'
				? 'view.entity.event.pickCharacterPlaceholder'
				: targetType === 'item'
					? 'view.entity.event.pickItemPlaceholder'
					: targetType === 'event'
						? 'view.entity.event.pickEventPlaceholder'
						: 'view.entity.event.pickDecisionPointConditionPlaceholder';
		return { list, placeholder: t(placeholderKey) };
	};
	/** Opens the "+ Add a condition"/"+ Add an alternative set" type-pick menu. */
	const openConditionTypeMenu = (button: HTMLElement, onPick: (type: SpecialConditionType) => void) => {
		const menu = new Menu();
		for (const type of SPECIAL_CONDITION_TYPES) {
			menu.addItem((item) => item.setTitle(conditionTypeLabel(type)).onClick(() => onPick(type)));
		}
		showUnder(menu, button);
	};
	/** Human-readable text for one `loomEventLockReasons` entry — resolves a
	 *  condition reason's target name fresh from the index rather than storing
	 *  display text, so a later character/item rename never leaves a stale
	 *  blocker label behind. */
	const lockReasonLabel = (reason: string): string => {
		if (reason === 'cascade') return t('view.entity.event.lockedReasonCascade');
		const m = /^condition:(\d+):(\d+)$/.exec(reason);
		if (!m) return reason;
		const cond: SpecialCondition | undefined = record.specialConditions[Number(m[1])]?.conditions[Number(m[2])];
		if (!cond) return t('view.entity.event.lockedReasonConditionPrefix');
		const targetRec = plugin.indexer.resolve(cond.target, record.path);
		return `${t('view.entity.event.lockedReasonConditionPrefix')} ${conditionTypeLabel(cond.type)} — ${targetRec?.name ?? cond.target}`;
	};

	/** Renames a location's file to its managed name for `parentName` (undefined
	 *  = top-level). Obsidian updates the links. */
	const renameLocationFile = async (rec: EntityRecord, parentName: string | undefined) => {
		if (!project) return;
		const f = plugin.app.vault.getFileByPath(rec.path);
		if (!f) return;
		const base = managedEntityFileName(project.name, 'location', rec.name, parentName);
		if (f.basename === base) return;
		const dir = f.parent?.path ?? '';
		const newPath = normalizePath(dir === '' ? `${base}.md` : `${dir}/${base}.md`);
		// A same-named sublocation already sits under that parent: keep this
		// file's name rather than numbering it.
		if (plugin.app.vault.getAbstractFileByPath(newPath) !== null) {
			new Notice(t('project.common.nameExists'));
			return;
		}
		try {
			await plugin.app.fileManager.renameFile(f, newPath);
		} catch (e) {
			console.error('Loom Loom: location rename failed', e);
		}
	};
	const setParentLocation = (target: string) => {
		const f = plugin.app.vault.getFileByPath(record.path);
		if (!f) return;
		void (async () => {
			await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
				setLoomKey(fm, FM.parentLocation, `[[${target}]]`);
			});
			const parent = plugin.indexer.resolve(target, record.path);
			await renameLocationFile(record, parent?.type === 'location' ? parent.name : undefined);
		})();
	};
	/** Reparents an ARBITRARY location entity onto a new parent (unlike
	 *  `setParentLocation`, which always acts on this page's own `record`) —
	 *  used by the Scene page's modular location editor when a scene's main
	 *  location changes while a sublocation stays linked, so that same
	 *  sublocation note follows rather than a second one being created. */
	const reparentLocation = async (rec: EntityRecord, parent: EntityRecord) => {
		const f = plugin.app.vault.getFileByPath(rec.path);
		if (!f) return;
		await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
			setLoomKey(fm, FM.parentLocation, `[[${linkTargetOf(parent)}]]`);
		});
		await renameLocationFile(rec, parent.name);
	};
	/** The project's Maps store (`Entities/Maps/<Project> Maps.json`), or null. */
	const mapFileFor = (): TFile | null => (project ? findMapsFile(plugin.app, project) : null);
	const zoneIsThisLocation = (z: unknown): boolean => {
		const loc = (z as { location?: unknown })?.location;
		if (typeof loc !== 'string' || loc === '') return false;
		return plugin.indexer.resolve(loc, record.path)?.path === record.path;
	};
	const zonesOf = (m: unknown): unknown[] => {
		const zs = (m as { zones?: unknown })?.zones;
		return Array.isArray(zs) ? zs : [];
	};
	const readMapData = async (): Promise<{ file: TFile; data: { maps?: unknown[]; zones?: unknown[] } } | null> => {
		const file = mapFileFor();
		if (!file) return null;
		try {
			const data = JSON.parse(await plugin.app.vault.read(file)) as { maps?: unknown[]; zones?: unknown[] };
			return { file, data };
		} catch {
			return null;
		}
	};
	/** Whether this location has a zone on any of the project's maps. */
	const locationHasZone = async (): Promise<boolean> => {
		const r = await readMapData();
		if (!r) return false;
		const all = Array.isArray(r.data.maps)
			? r.data.maps.flatMap(zonesOf)
			: Array.isArray(r.data.zones)
				? r.data.zones
				: [];
		return all.some(zoneIsThisLocation);
	};
	/** Removes this location's zones from every map, returning whether any existed.
	 *  A location becoming a sublocation can't own a map zone (zones associate a
	 *  main location only). */
	const dropMapZonesForThisLocation = async (): Promise<boolean> => {
		const r = await readMapData();
		if (!r) return false;
		const { file, data } = r;
		if (Array.isArray(data.maps)) {
			let changed = false;
			const maps = data.maps.map((m) => {
				const zs = zonesOf(m);
				const kept = zs.filter((z) => !zoneIsThisLocation(z));
				if (kept.length !== zs.length) changed = true;
				return { ...(m as Record<string, unknown>), zones: kept };
			});
			if (!changed) return false;
			await plugin.app.vault.modify(file, JSON.stringify({ ...data, maps }, null, '\t'));
			return true;
		}
		if (Array.isArray(data.zones)) {
			const kept = data.zones.filter((z) => !zoneIsThisLocation(z));
			if (kept.length === data.zones.length) return false;
			await plugin.app.vault.modify(file, JSON.stringify({ ...data, zones: kept }, null, '\t'));
			return true;
		}
		return false;
	};
	/** "Sublocation of" candidates: every other location (sublocations
	 *  included — the whole child hierarchy moves along), minus this location's
	 *  own descendants so a cycle can't be built. */
	const parentCandidates = isLocation
		? projectLocations
				.filter((l) => l.path !== record.path && !descendsFromThis(l))
				.sort((a, b) => a.name.localeCompare(b.name))
		: [];
	/** Nests this location under `target` — warning first when it has a zone on
	 *  the map, since a sublocation can't own one and the zone is deleted. */
	const makeSublocationOf = (target: string) => {
		void (async () => {
			if (!(await locationHasZone())) {
				setParentLocation(target);
				return;
			}
			new ConfirmModal(
				plugin.app,
				t('view.entity.location.turnIntoSublocationTitle'),
				t('view.entity.location.turnIntoSublocationDetail'),
				() => {
					void (async () => {
						await dropMapZonesForThisLocation();
						setParentLocation(target);
					})();
				},
				t('view.entity.location.turnIntoSublocationCta')
			).open();
		})();
	};

	// Faction members: dedicated character list, not relationships. The faction's
	// `members` frontmatter is the membership's only home — the character page's
	// "Member of" section edits the same entries, so both pages always agree.
	// Edits work on the raw list (plain links or { character, role } objects) so
	// roles survive adds/removes made from either side.
	const memberRecords =
		record.type === 'faction'
			? record.members
					.map((m) => plugin.indexer.resolve(m.linkpath, record.path))
					.filter((r): r is EntityRecord => r != null && r.type === 'character')
			: [];
	const projectCharacters =
		record.type === 'faction' && project ? plugin.indexer.getAll('character', project.root) : [];
	const editMembersOf = (faction: EntityRecord, apply: (arr: unknown[]) => unknown[]) =>
		editFmList(faction.path, FM.members, apply);
	/** Drops every raw entry that resolves to the given character. */
	const removeMemberEntry = (faction: EntityRecord, character: EntityRecord) =>
		editMembersOf(faction, (arr) =>
			arr.filter((item) => {
				const lp = memberEntryLinkpath(item);
				return !(lp !== null && plugin.indexer.resolve(lp, faction.path)?.path === character.path);
			})
		);

	// Character memberships, one row per faction whose members list holds this
	// character. Edits rewrite that faction's entry: a default "Member" with no
	// location stays a plain link; anything else becomes
	// { character, role?, location? } (only the non-default keys are written).
	const projectFactions =
		record.type === 'character' ? plugin.indexer.getAll('faction', record.project) : [];
	const membershipRows = projectFactions
		.flatMap((faction) =>
			faction.members
				.filter((m) => plugin.indexer.resolve(m.linkpath, faction.path)?.path === record.path)
				.map((m) => ({
					faction,
					role: m.role,
					location: m.location !== null ? plugin.indexer.resolve(m.location, faction.path) : null,
				}))
		)
		.sort((a, b) => a.faction.name.localeCompare(b.faction.name));
	const membershipLocations =
		record.type === 'character' || record.type === 'faction' ? plugin.indexer.getAll('location', record.project) : [];
	/** A faction page's members as rows — character, role, location. */
	const factionMemberRows =
		record.type === 'faction'
			? record.members
					.map((m) => ({
						character: plugin.indexer.resolve(m.linkpath, record.path),
						role: m.role,
						location: m.location !== null ? plugin.indexer.resolve(m.location, record.path) : null,
					}))
					.filter(
						(m): m is { character: EntityRecord; role: string; location: EntityRecord | null } =>
							m.character != null && m.character.type === 'character'
					)
			: [];
	// Location page: the characters serving a faction AT this location — read
	// from every faction's `members` whose per-membership `location` is this one.
	const locationFactionRows =
		record.type === 'location'
			? plugin.indexer
					.getAll('faction', record.project)
					.flatMap((faction) =>
						faction.members
							.filter(
								(m) =>
									m.location !== null &&
									plugin.indexer.resolve(m.location, faction.path)?.path === record.path
							)
							.map((m) => ({
								faction,
								role: m.role,
								character: plugin.indexer.resolve(m.linkpath, faction.path),
							}))
					)
					.filter((r): r is { faction: EntityRecord; role: string; character: EntityRecord } =>
						r.character != null && r.character.type === 'character'
					)
					.sort(
						(a, b) =>
							a.faction.name.localeCompare(b.faction.name) ||
							a.character.name.localeCompare(b.character.name)
					)
			: [];
	// Events shown on this page. For a location: every event placed here OR in
	// any descendant location (ancestor propagation) — via the note's `places`.
	// For other entities (character, item, faction): events whose `involved`
	// resolves to it. Newest session first, lore events last; hub-row rendered.
	const showsEvents =
		record.type === 'character' ||
		record.type === 'item' ||
		record.type === 'faction' ||
		record.type === 'location' ||
		record.type === 'region' ||
		record.type === 'quest';
	const pageEventEntries: LocNoteEntry[] = showsEvents
		? plugin.indexer
				.getAll(beatType, record.project)
				.flatMap((owner) =>
					owner.sessionNotes
						.map((n, idx) => ({ owner, idx, session: n.session, text: n.text, seq: n.seq, involved: n.involved, group: n.group, places: n.places }))
						.filter((e) =>
							isLocation
								? e.places.some((lp) => {
										const p = plugin.indexer.resolve(lp, owner.path);
										return p?.type === 'location' && (p.path === record.path || descendsFromThis(p));
									})
								: isRegion
									? e.places.some((lp) => {
											const p = plugin.indexer.resolve(lp, owner.path);
											return p?.type === 'location' && placeInThisRegion(p);
										})
									: [...e.involved, ...e.group].some(
											(lp) => plugin.indexer.resolve(lp, owner.path)?.path === record.path
										)
						)
				)
			: [];
		// Grouped under one session chip per session; groups sort by session date
		// (newest/oldest first per the global setting, lore events always last),
		// and within a group events follow their loomSeq — the manual order shared
		// with the timeline and session page.
		const newestFirst = plugin.settings.notesNewestFirst;
		const pageEventGroups = (() => {
			const map = new Map<string, { session: EntityRecord | null; entries: LocNoteEntry[] }>();
			for (const e of pageEventEntries) {
				const ses = e.session !== null ? plugin.indexer.resolve(e.session, e.owner.path) : null;
				const session = ses && roleOf(ses.type) === 'anchor' ? ses : null;
				const key = session?.path ?? 'none';
				if (!map.has(key)) map.set(key, { session, entries: [] });
				map.get(key)?.entries.push(e);
			}
			for (const g of map.values())
				g.entries.sort((a, b) => bySeq(a.owner, b.owner));
			return [...map.values()].sort((a, b) => {
				const ka = a.session?.date?.sortKey;
				const kb = b.session?.date?.sortKey;
				if (ka === undefined && kb === undefined) return 0;
				if (ka === undefined) return 1; // lore last
				if (kb === undefined) return -1;
				return newestFirst ? kb - ka : ka - kb;
			});
		})();
		/** Flips the global newest/oldest-first order and refreshes open views. */
		const toggleNotesOrder = () => {
			plugin.settings.notesNewestFirst = !plugin.settings.notesNewestFirst;
			void plugin.saveSettings();
			plugin.indexer.refreshViews();
		};

		// Items section (character/location): an ordered `loomItems` list of item
		// links, each editable inline (name renames the item, description writes
		// its own file) and drag-reorderable here.
		const showsItems = record.type === 'character' || record.type === 'location';
		const itemRecords = showsItems
			? plugin.indexer.resolveAll(record.items, record.path)
					.filter((r) => r.type === 'item')
			: [];
		// "Items in sublocations": every descendant sublocation's items, grouped by
		// the holding sublocation (persistent — shown even if the same item is also
		// on this location directly), like events propagate up via `places`.
		const inheritedGroups: { holder: EntityRecord; items: EntityRecord[] }[] = isLocation
			? projectLocations
					.filter((l) => descendsFromThis(l))
					.map((subloc) => ({
						holder: subloc,
						items: plugin.indexer.resolveAll(subloc.items, subloc.path)
							.filter((r) => r.type === 'item')
							.sort((a, b) => a.name.localeCompare(b.name)),
					}))
					.filter((g) => g.items.length > 0)
					.sort((a, b) => recordLabel(a.holder, project).localeCompare(recordLabel(b.holder, project)))
			: [];
		// A writer project's Scenes section: this location page never authored
		// these — they're read-only, following straight from `sceneLocation`
		// (the scene's own most-specific place) the same way Items-in-
		// sublocations follows `loomItems`.
		const locationScenes: EntityRecord[] = isLocation
			? plugin.indexer
					.getAll('scene', record.project)
					.filter((sc) => sc.sceneLocation !== '' && plugin.indexer.resolve(sc.sceneLocation, sc.path)?.path === record.path)
					.sort(bySeq)
			: [];
		const inheritedSceneGroups: { holder: EntityRecord; scenes: EntityRecord[] }[] = isLocation
			? projectLocations
					.filter((l) => descendsFromThis(l))
					.map((subloc) => ({
						holder: subloc,
						scenes: plugin.indexer
							.getAll('scene', record.project)
							.filter(
								(sc) =>
									sc.sceneLocation !== '' &&
									plugin.indexer.resolve(sc.sceneLocation, sc.path)?.path === subloc.path
							)
							.sort(bySeq),
					}))
					.filter((g) => g.scenes.length > 0)
					.sort((a, b) => recordLabel(a.holder, project).localeCompare(recordLabel(b.holder, project)))
			: [];
		const currentItemLinks = () => itemRecords.map((r) => `[[${linkTargetOf(r)}]]`);
		// A GM "Group carries an item" condition reads a PC's own `loomItems`,
		// so any change here can flip which events are locked.
		const setItemLinks = (links: string[]) => {
			void (async () => {
				await writeFmAwait((fm) => setLoomKey(fm, FM.items, links));
				triggerEventLockRecompute(file);
			})();
		};
		const addItemLink = (linkTarget: string) => {
			if (currentItemLinks().includes(`[[${linkTarget}]]`)) return;
			setItemLinks([...currentItemLinks(), `[[${linkTarget}]]`]);
		};
		const removeItem = (item: EntityRecord) =>
			setItemLinks(itemRecords.filter((r) => r.path !== item.path).map((r) => `[[${linkTargetOf(r)}]]`));
		/** Gives `owner` a copy of `item` of their own, in its place among what
		 *  they carry, and opens it. A copy of a copy is of the original. */
		const makeItemCopy = async (item: EntityRecord, owner: EntityRecord) => {
			if (!project) return;
			const original = item.itemOrigin ? plugin.indexer.resolve(item.itemOrigin, item.path) ?? item : item;
			try {
				const copy = await createItemCopy(plugin, project, original, owner);
				const link = `[[${copy.basename}]]`;
				await writeFmAt(plugin.app, owner.path, (fm) =>
					editLoomList(fm, FM.items, (arr) => {
						const isItem = (x: unknown) =>
							typeof x === 'string' && plugin.indexer.resolve(extractLinkpath(x) ?? '', owner.path)?.path === item.path;
						return arr.some(isItem) ? arr.map((x) => (isItem(x) ? link : x)) : [...arr, link];
					})
				);
				const ownerFile = plugin.app.vault.getFileByPath(owner.path);
				if (ownerFile) triggerEventLockRecompute(ownerFile);
				view.openEntity(copy.path);
			} catch (e) {
				console.error('Loom Loom: failed to create character-specific item', e);
				new Notice(t('view.entity.items.copyCreateFailed'));
			}
		};
		// Reverse of the Items section: on an item page, the characters and
		// locations that carry this item (via their `loomItems`). Chips + an
		// "Add to …" search; adding/removing rewrites the holder's `loomItems`.
		const showsItemHolders = record.type === 'item';
		const holderCharacters =
			showsItemHolders && project
				? plugin.indexer
						.getAll('character', project.root)
						.filter((c) => c.items.some((lp) => plugin.indexer.resolve(lp, c.path)?.path === record.path))
				: [];
		const holderLocations =
			showsItemHolders && project
				? plugin.indexer
						.getAll('location', project.root)
						.filter((l) => l.items.some((lp) => plugin.indexer.resolve(lp, l.path)?.path === record.path))
				: [];
		const addItemToHolder = (holder: EntityRecord) => {
			const f = plugin.app.vault.getFileByPath(holder.path);
			if (!f) return;
			void (async () => {
				await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) =>
					editLoomList(fm, FM.items, (arr) => {
						const present = arr.some(
							(x) =>
								typeof x === 'string' &&
								plugin.indexer.resolve(extractLinkpath(x) ?? '', holder.path)?.path === record.path
						);
						if (!present) arr.push(`[[${linkTargetOf(record)}]]`);
					})
				);
				// A GM "Group carries an item" condition reads a PC's own
				// `loomItems`, so a new holder can flip which events are locked.
				triggerEventLockRecompute(f);
			})();
		};
		const removeItemFromHolder = (holder: EntityRecord) => {
			const f = plugin.app.vault.getFileByPath(holder.path);
			if (!f) return;
			void (async () => {
				await plugin.app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) =>
					editLoomList(fm, FM.items, (arr) =>
						arr.filter(
							(x) =>
								!(
									typeof x === 'string' &&
									plugin.indexer.resolve(extractLinkpath(x) ?? '', holder.path)?.path === record.path
								)
						)
					)
				);
				triggerEventLockRecompute(f);
			})();
		};
		// A character-specific item copy: original + owning-character links.
		const isItemCopy =
			record.type === 'item' && record.itemOrigin !== null && record.itemOwner !== null;
		const copyOriginal =
			isItemCopy && record.itemOrigin ? plugin.indexer.resolve(record.itemOrigin, record.path) : null;
		const copyOwner =
			isItemCopy && record.itemOwner ? plugin.indexer.resolve(record.itemOwner, record.path) : null;
		// Add an existing event to this page: involve this entity in the event's
		// first note (or, for a location page, add it to that note's places),
		// creating a session-less note if the event has none yet.
		const addExistingEventToPage = (event: EntityRecord) => {
			const key = isLocation ? 'places' : 'involved';
			writeFmAt(plugin.app, event.path, (fm) => involveInFirstNote(fm, key, `[[${linkTargetOf(record)}]]`)).catch(
				(e) => {
					console.error('Loom Loom: failed to add event to page', e);
					new Notice(t('view.entity.events.addFailed'));
				}
			);
		};
	/** Rewrites `member`'s entry in `faction`'s members list (role/location). */
	const setMembershipField = (
		faction: EntityRecord,
		member: EntityRecord,
		patch: { role?: string; location?: string | null }
	) => {
		editMembersOf(faction, (arr) =>
			arr.map((item) => {
				const lp = memberEntryLinkpath(item);
				if (lp === null || plugin.indexer.resolve(lp, faction.path)?.path !== member.path) return item;
				const obj = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : null;
				const rawCharacter = typeof item === 'string' ? item : obj?.character;
				const character = typeof rawCharacter === 'string' ? rawCharacter : `[[${linkTargetOf(member)}]]`;
				const role = (
					patch.role ??
					(typeof obj?.role === 'string' ? obj.role : defaultMemberRole())
				).trim();
				const location =
					patch.location !== undefined
						? patch.location === null
							? ''
							: `[[${patch.location}]]`
						: typeof obj?.location === 'string'
							? obj.location
							: '';
				const roleIsDefault = role === '' || role === defaultMemberRole();
				if (roleIsDefault && location === '') return character;
				const next: Record<string, unknown> = { character };
				if (!roleIsDefault) next.role = role;
				if (location !== '') next.location = location;
				return next;
			})
		);
	};
	const writeOwnerNotes = (owner: EntityRecord, apply: (arr: unknown[]) => void) => {
		if (owner.path === DRAFT_EVENT_PATH) {
			setDraftNote((n) => {
				if (!n) return n;
				const arr = [structuredClone(n)];
				apply(arr);
				return arr[0];
			});
			return;
		}
		editFmList(owner.path, FM.sessionNotes, (arr) => {
			apply(arr);
		});
	};


	// --- loomSeq drag-reorder (session-page events + quests) ------------------
	// Order lives in each entity's `loomSeq`, shared with the timeline.
	const writeRecordSeq = (path: string, seq: number) => {
		plugin.indexer.patchRecord(path, { seq });
		writeFmAt(plugin.app, path, (fm) => setLoomKey(fm, FM.seq, seq)).catch((e) => {
			console.error('Loom Loom: failed to save order', e);
			new Notice(t('view.entity.common.orderSaveFailed'));
		});
	};
	const writeOrder = (next: EntityRecord[]) => {
		if (!next.some((r) => r.path === DRAFT_EVENT_PATH)) {
			dealOrder(plugin, next);
			return;
		}
		// The event being named has no stamp to deal yet: all get new ones.
		const base = Date.now();
		next.forEach((r, i) => {
			if (r.path === DRAFT_EVENT_PATH) setDraftNote((n) => n && { ...n, seq: base + i });
			else writeRecordSeq(r.path, base + i);
		});
	};
	/** The handle of a row of `records`, which are kept in the timeline's order
	 *  unless `onCommit` says otherwise. */
	const seqGrip = (records: EntityRecord[], onCommit: (reordered: EntityRecord[]) => void = writeOrder) => (
		<Grip onMove={(from, to) => onCommit(moveItem(records, from, to))} />
	);
	/** A line of a scene's Outline: a choice, with its branches under it, or a
	 *  part of the scene, with its own parts. Only branches move, and only among
	 *  those of the same choice. */
	const sceneOutlineLine = (item: NavItem): ReactElement | null => {
		if (item.kind === 'scene') return null;
		const part = (node: NavNode, grip?: ReactElement, num?: number) => (
			<div key={node.loomId ?? node.line} data-seq-row={grip && ''}>
				<OutlineLine
					grip={grip}
					num={num}
					name={node.title}
					end={t('view.entity.script.pageAbbrev', { range: sceneOutlinePageRange(node) })}
				/>
				{node.items.length > 0 ? (
					<div className="loom-writer-outline-children">{node.items.map(sceneOutlineLine)}</div>
				) : null}
			</div>
		);
		if (item.kind === 'section') return part(item.node);
		const branches = item.items.flatMap((x) => (x.kind === 'section' ? x.node : []));
		const grip = (
			<Grip
				onMove={(from, to) => {
					const ids = moveItem(branches, from, to).flatMap((node) => node.loomId ?? []);
					if (project) void mutateScriptBufferAndFlush(plugin, project, (raw) => reorderBranchGroup(raw, item.id, ids));
				}}
			/>
		);
		return (
			<div key={`choice-${item.id}`}>
				<OutlineLine icon="git-branch" name={item.id} end={tn('view.entity.script.branchCount', branches.length)} />
				<div className="loom-writer-outline-children">{branches.map((node, i) => part(node, grip, i + 1))}</div>
			</div>
		);
	};

	// Session pages are hubs: every note in the project pinned to this session,
	// editable here (writes go to the owning note's file), plus quest states
	// AS OF this session's date.
	const hubEntries: LocNoteEntry[] = isSession
		? plugin.indexer
				.getAll(undefined, record.project)
				// Quests don't author session notes — they take part in events and
				// have their own Quests section below.
				.filter((owner) => owner.type !== 'quest')
				.flatMap((owner) =>
					owner.sessionNotes
						.map((n, idx) => ({ owner, idx, session: n.session, text: n.text, seq: n.seq, involved: n.involved, group: n.group, places: n.places }))
						.filter(
							(e) =>
								e.session !== null &&
								plugin.indexer.resolve(e.session, owner.path)?.path === record.path
						)
				)
				.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
				.concat(
					draftNote
						? [
								{
									owner: {
										...pcGroupStub(record.project, ''),
										path: DRAFT_EVENT_PATH,
										type: beatType,
										seq: typeof draftNote.seq === 'number' ? draftNote.seq : null,
										created: Number.MAX_SAFE_INTEGER,
									},
									idx: 0,
									session: linkTargetOf(record),
									text: draftNote.text as string,
									seq: null,
									involved: parseLinkList(draftNote.involved),
									group: parseLinkList(draftNote.group),
									places: parseLinkList(draftNote.places),
								},
							]
						: []
				)
		: [];
	/** Rewrites one list field on a note entry's frontmatter object (`involved`/
	 *  `group`/`places` are the same shape, differing only in the key and
	 *  whether an emptied-out list drops the key entirely — a `group` snapshot
	 *  cleared down to nothing means "no Group here", not "an empty array"). */
	const writeEntryField = (
		en: LocNoteEntry,
		key: 'involved' | 'group' | 'places',
		apply: (list: unknown[]) => unknown[],
		dropIfEmpty = false
	) => {
		writeOwnerNotes(en.owner, (arr) => {
			const item = arr[en.idx];
			if (typeof item !== 'object' || item === null) return;
			const obj = item as Record<string, unknown>;
			const cur = obj[key];
			const next = apply(Array.isArray(cur) ? cur : []);
			if (dropIfEmpty && next.length === 0) delete obj[key];
			else obj[key] = next;
		});
	};
	const writeEntryInvolved = (en: LocNoteEntry, apply: (list: unknown[]) => unknown[]) =>
		writeEntryField(en, 'involved', apply);
	const writeEntryGroup = (en: LocNoteEntry, apply: (list: unknown[]) => unknown[]) =>
		writeEntryField(en, 'group', apply, true);
	const writeEntryPlaces = (en: LocNoteEntry, apply: (list: unknown[]) => unknown[]) =>
		writeEntryField(en, 'places', apply);
	const involveTargets = project
		? plugin.indexer
				.getAll(undefined, project.root)
				// Locations can be involved (a place discussed/featured in the event)
				// as well as a `places` entry (where it happened) — both are allowed.
				.filter((r) => isInvolvableType(r.type) && r.path !== record.path)
				.sort((a, b) => a.name.localeCompare(b.name))
		: [];
	/** The current party (alive + active PCs, minus this page's own entity) —
	 *  what the virtual "Group" picker entry snapshots in one pick. */
	const groupPcs = project
		? plugin.indexer.getGroupMembers(project.root).filter((c) => c.path !== record.path)
		: [];
	/** The project's (possibly custom) display name of the virtual Group. */
	const groupName = project ? groupNameOf(project.config) : PC_GROUP_NAME;
	/** The virtual "Group" option row, hidden when it wouldn't add anyone or
	 *  the active type filter excludes characters. */
	const groupOption = (missing: number, filter: EntityType | null | undefined) =>
		missing > 0 && (filter == null || filter === 'character' || filter === 'faction')
			? [{ value: PC_GROUP_VALUE, label: groupName }]
			: [];
	/** Group chips link to the Group page, like entity chips link to theirs
	 *  (recording this page as the origin for the Group page's Back button). */
	const openGroupPage = project
		? () =>
				view.navigateTo(VIEW_GROUP, {
					project: project.root,
					origin: { type: view.getViewType(), state: view.getState() },
				})
		: undefined;
	/** Saves the session page's draft event row, with whatever was already
	 *  filled in on it. A name that's already an event pins that existing
	 *  event to this session. */
	const commitDraftEvent = async (raw: string) => {
		const name = raw.trim();
		const note = draftNote;
		if (!project || !note || name === '') return;
		setDraftNote(null);
		const fields = {
			name,
			tag: '',
			date: '',
			notes: note.text as string,
			noteSession: linkTargetOf(record),
			involved: parseLinkList(note.involved),
			group: parseLinkList(note.group),
			places: parseLinkList(note.places),
			...(kindFeatures.eventPlanning ? { eventKind: 'planned' as const } : {}),
		};
		const taken = entityNameTaken(plugin, project, beatType, fields);
		try {
			const file = await createEntity(plugin, project, beatType, fields);
			if (taken) {
				if (hubEntries.some((e) => e.owner.path === file.path)) {
					new Notice(t('project.createEntity.alreadyInSession', { name }));
					return;
				}
				await writeFmAt(plugin.app, file.path, (fm) =>
					appendLoomList(fm, FM.sessionNotes, newNoteEntry(`[[${linkTargetOf(record)}]]`, note))
				);
			}
			if (typeof note.seq === 'number') writeRecordSeq(file.path, note.seq);
		} catch (e) {
			console.error('Loom Loom: failed to add event', e);
			new Notice(t('view.entity.events.addFailed'));
		}
	};
	// Writer/Script projects: quests resolve against Scenes (`seq`);
	// Writer/Prose ones resolve against Chapters (`seq` too — neither has a
	// date). A quest's own `questReceived`/`questOutcomeSession` is always
	// the beat type in a Writer project (Scene or Chapter, never the Act) —
	// `anchorPositionKey` covers that leaf case, plus Session's own anchor
	// case for Player/GM, uniformly by keying on `seqOrdered`; an Act page's
	// OWN position is the one special case, since "as of this act" means "as
	// of its last scene" (`actScenes` is already sorted ascending by `seq`).
	const anchorPositionKey = (r: EntityRecord): number | null =>
		seqOrdered ? seqKey(r) : (r.date?.sortKey ?? null);
	const showsQuestSection = (isSession || record.type === 'scene' || record.type === 'chapter') && project;
	const lastActScene = actScenes.length > 0 ? actScenes[actScenes.length - 1] : null;
	const asOf = seqOrdered
		? record.type === 'act'
			? (lastActScene ? seqKey(lastActScene) : seqKey(record))
			: (seqKey(record))
		: (record.date?.sortKey ?? Number.MAX_SAFE_INTEGER);
	const sessionQuests = (showsQuestSection ? plugin.indexer.getAll('quest', project.root) : [])
		.map((q) => {
			const rec = q.questReceived !== null ? plugin.indexer.resolve(q.questReceived, q.path) : null;
			const recKey = rec ? anchorPositionKey(rec) : null;
			if (recKey !== null && recKey > asOf) return null; // not yet received then
			const out =
				q.questOutcomeSession !== null
					? plugin.indexer.resolve(q.questOutcomeSession, q.path)
					: null;
			const outKey = out ? anchorPositionKey(out) : null;
			const finished = q.questOutcome !== '' && outKey !== null && outKey <= asOf;
			// Three buckets: still active as of this session/scene, resolved on
			// THIS page (an Act counts any of its own scenes too), or resolved
			// on an earlier one ("Resolved previously").
			const resolvedHere =
				record.type === 'act'
					? out !== null && actScenes.some((sc) => sc.path === out.path)
					: out?.path === record.path;
			const state = !finished ? 'active' : resolvedHere ? 'resolvedThis' : 'resolvedPrev';
			return { quest: q, state };
		})
		.filter((e): e is { quest: EntityRecord; state: string } => e !== null)
		// Manual order (drag-reorderable), then chronological for the unstamped.
		.sort((a, b) => bySeq(a.quest, b.quest));
	// Scene/Act/Chapter pages hide the whole Quests block when nothing
	// resolves against them yet — Session pages keep showing it empty (a
	// session's quest involvement is worth surfacing as an invitation to add
	// one; a scene/act/chapter's isn't, since most of them will never touch
	// a quest).
	const questSectionVisible =
		showsQuestSection &&
		((record.type !== 'scene' && record.type !== 'act' && record.type !== 'chapter') ||
			sessionQuests.length > 0);

	// Away-from-the-party ("Active") is always PC-only — an NPC/Cast member
	// was never "in the party" to begin with. Gated on the kind: a writer
	// project's cast has no party to be away from.
	const isPc =
		record.type === 'character' && record.loomTags.includes(PC_TAG) && kindFeatures.pcLifecycle;
	// Alive + death-session: every character, not just PCs, in both Player and
	// GM projects (`characterLifecycleScope`) — tracking any character's fate
	// is useful on its own, and a GM's Special Conditions additionally read it
	// for NPCs. Unticking Alive reveals the death-session picker.
	const showsLifecycle =
		record.type === 'character' &&
		kindFeatures.pcLifecycle &&
		(kindFeatures.characterLifecycleScope === 'all' || record.loomTags.includes(PC_TAG));
	const deathSession =
		record.deathSession !== null ? plugin.indexer.resolve(record.deathSession, record.path) : null;
	const clearDeathKey = (fm: Record<string, unknown>) => clearFmKeys(fm, 'loomdeathsession', 'deathsession');
	const setAlive = (alive: boolean) => {
		void (async () => {
			await writeFmAwait((fm) => {
				setLoomKey(fm, FM.alive, alive);
				if (alive) clearDeathKey(fm);
			});
			// A GM Special Condition can name any character's fate — a death (or
			// an undone one) can flip which events are locked.
			triggerEventLockRecompute(file);
		})();
	};
	const setDeathSession = (target: string | null) => {
		void (async () => {
			await writeFmAwait((fm) => {
				if (target === null) clearDeathKey(fm);
				else setLoomKey(fm, FM.deathSession, `[[${target}]]`);
			});
			// Mirrors `setAlive` above — a Special Condition naming this
			// character could depend on it, and whichever session they died in
			// is part of that fate even though `characterAlive` itself only
			// reads the flat `alive` flag today; keeping this in sync now
			// avoids a silent gap if that condition ever grows session-aware.
			triggerEventLockRecompute(file);
		})();
	};
	/** Away from the party: inactive PCs are skipped by new virtual-Group picks
	 *  (existing group snapshots keep them — history stays as it was). */
	const setActive = (active: boolean) => {
		writeFm((fm) => {
			setLoomKey(fm, FM.active, active);
		});
	};

	const toggleTag = (tag: string) => {
		const next = record.loomTags.includes(tag)
			? record.loomTags.filter((t) => t !== tag)
			: [...record.loomTags, tag];
		writeFm((fm) => {
			// Also migrates notes still carrying the key's pre-rename spelling.
			setLoomKey(fm, FM.tags, next);
		});
	};

	// --- The page's head: where it belongs, its name and its other names --------
	const asPlainNote = (menu: Menu) =>
		menu.addItem((i) =>
			i
				.setTitle(t('view.entity.notEntity.openAsMarkdown'))
				.setIcon('file-type')
				.onClick(() => view.navigateTo('markdown', { file: file.path }))
		);
	const leave = () => {
		if (view.origin) view.navigateTo(view.origin.type, view.origin.state);
		else if (project) view.navigateTo(VIEW_LIST, { project: project.root, entityType: record.type });
	};
	const header = (
		<div className="loom-page-head">
			{view.origin ? (
				<button
					className="clickable-icon loom-link"
					onClick={leave}
					data-tutorial-target={tutorialStep === 'graphBack' ? '' : undefined}
				>
					<Icon name="arrow-left" />
					{t('view.entity.common.back')}
				</button>
			) : null}
			{tutorialStep === 'graphBack' && view.origin ? <StartCue side="left" text={t('tutorial.graphBack')} /> : null}
			<button
				className="clickable-icon loom-link loom-page-type"
				style={{ '--chip': plugin.settings.nodeColors[record.type] } as CSSProperties}
				disabled={!project}
				onClick={() => {
					if (project) view.navigateTo(VIEW_LIST, { project: project.root, entityType: record.type });
				}}
			>
				<Icon name={ENTITY_META[record.type].icon} />
				{entityPlural(record.type)}
			</button>
			<div className="loom-shell-spacer" />
			{project ? <MoreButton menu={() => entityMenu(plugin, project, record, asPlainNote, leave)} /> : null}
		</div>
	);

	/** The name, typed over where it stands. An act's or a chapter's is its
	 *  heading in the script or book, and is written there. */
	const nameTitle = (
		<textarea
			className="loom-quiet loom-title"
			rows={1}
			ref={(el) => autoGrowTextarea(el)}
			aria-label={t(
				scriptNamed
					? 'view.entity.common.titleLabel'
					: record.type === 'character'
						? 'view.entity.common.characterNameLabel'
						: 'view.entity.common.nameLabel'
			)}
			value={name}
			onChange={(e) => setName(e.target.value.replace(/\s*\n\s*/g, ' '))}
			onBlur={() => void commitName()}
			onKeyDown={(e) => {
				if (e.key !== 'Enter') return;
				e.preventDefault();
				e.currentTarget.blur();
			}}
		/>
	);
	/** A scene's heading in its parts, always in capitals and written straight
	 *  into the script: these fields ARE the heading. INT./EXT. takes only a
	 *  prefix, with the new-scene dialog's keys, and keeps a heading's own odd
	 *  one listed until it's changed. Retyping a linked location's name renames
	 *  that place everywhere; a name nothing has makes a new one. */
	const sceneHeadingTitle = () => (
		<>
			<div className="loom-scene-heading-fields">
				{/* The same dropdown as the new-scene dialog, with the same
				    keys (the project's script language's prefixes). A heading
				    with some other prefix (or none) keeps it listed until
				    changed. */}
				<select
					className="dropdown loom-scene-heading-intext"
					aria-label={t('view.entity.scene.prefixLabel')}
					value={sceneIntExt}
					onChange={(e) => commitSceneIntExt(e.target.value)}
					onKeyDown={(e) => {
						const prefix = e.ctrlKey || e.metaKey || e.altKey ? null : headingPrefixForKey(e.key, scriptLanguage);
						if (!prefix) return;
						e.preventDefault();
						commitSceneIntExt(prefix);
					}}
					data-tutorial-target={tutLit('sceneHeading')}
				>
					{headingPrefixes(scriptLanguage).includes(sceneIntExt) ? null : (
						<option value={sceneIntExt}>{sceneIntExt || '—'}</option>
					)}
					{headingPrefixes(scriptLanguage).map((p) => (
						<option key={p} value={p}>
							{p}
						</option>
					))}
				</select>
				<SuggestInput
					className="loom-scene-heading-location"
					placeholder={entityLabel('location')}
					value={sceneMain}
					freeText
					upperCase
					tutorialTarget={tutSectionStep === 'sceneHeading'}
					options={plugin.indexer
						.getAll('location', record.project)
						.filter((r) => r.parentLocation === null)
						.map((r) => r.name)}
					onChange={setSceneMain}
					onPick={(v) => {
						setSceneMain(v);
						void commitSceneLocation(v, sceneSub);
					}}
					onBlur={() => void commitSceneLocation()}
				/>
				<SuggestInput
					className="loom-scene-heading-location"
					placeholder={t('project.createEntity.sublocationOptional')}
					value={sceneSub}
					freeText
					upperCase
					tutorialTarget={tutSectionStep === 'sceneHeading'}
					options={(() => {
						const mainRecord = plugin.indexer
							.getAll('location', record.project)
							.find((r) => r.parentLocation === null && r.name.trim().toLowerCase() === sceneMain.trim().toLowerCase());
						if (!mainRecord) return [];
						return plugin.indexer
							.getAll('location', record.project)
							.filter(
								(r) =>
									r.parentLocation !== null &&
									plugin.indexer.resolve(r.parentLocation, r.path)?.path === mainRecord.path
							)
							.map((r) => r.name);
					})()}
					onChange={setSceneSub}
					onPick={(v) => {
						setSceneSub(v);
						void commitSceneLocation(sceneMain, v);
					}}
					onBlur={commitSceneSubBlur}
				/>
				<input
					type="text"
					className="loom-scene-heading-time"
					data-tutorial-target={tutLit('sceneHeading')}
					placeholder={t('project.createEntity.timePlaceholder')}
					value={sceneTime.toUpperCase()}
					onChange={(e) => setSceneTime(e.target.value.toUpperCase())}
					onBlur={() => commitSceneTime()}
					onKeyDown={(e) => {
						if (e.key === 'Enter') commitSceneTime();
					}}
				/>
			</div>
			{tutCue('sceneHeading', t('tutorial.sceneHeading'), true)}
		</>
	);

	/** A session's day: the picker lies over the whole of it. */
	const dateTitle = () => (
		<div className="loom-title-date">
			<span className="loom-title">{recordLabel(record, project)}</span>
			<Icon name="calendar" />
			<input
				type="date"
				aria-label={t('view.list.changeDate')}
				value={date}
				onClick={(e) => e.currentTarget.showPicker()}
				onChange={(e) => {
					setDate(e.target.value);
					void commitDate(e.target.value);
				}}
			/>
		</div>
	);
	const takesAliases = !isSession && !isItemCopy && record.type !== 'scene';
	const titleBlock = (
		<div className="loom-page-title">
			<div className="loom-title-row">
				{record.type === 'scene' ? (
					sceneHeadingTitle()
				) : record.type === 'session' ? (
					dateTitle()
				) : isItemCopy ? (
					<span className="loom-title">{record.name}</span>
				) : (
					nameTitle
				)}
				{isSession && sessionNumber > 0 ? (
					<span className="loom-title-aside">
						{t(record.type === 'act' ? 'view.entity.common.actNumber' : 'view.entity.common.sessionNumber', {
							n: sessionNumber,
						})}
					</span>
				) : null}
			</div>
			<div className="loom-chips loom-page-meta">
				{project && (isSession || isBeat) ? (
					<StoryDateChip key={record.path} plugin={plugin} project={project} record={record} />
				) : null}
				{takesAliases ? (
					<>
						{record.aliases.map((alias) => (
							<EntityChip
								key={alias}
								plugin={plugin}
								record={null}
								label={alias}
								onOpen={() => renameAlias(alias)}
								onRemove={() => removeAlias(alias)}
								removeLabel={t('view.entity.common.removeAlias')}
							/>
						))}
						<div className="loom-combo loom-quiet">
							<Icon name="plus" />
							<input
								type="text"
								placeholder={t('view.entity.common.addAliasPlaceholder')}
								value={aliasDraft}
								onChange={(e) => setAliasDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') addAlias();
								}}
								onBlur={addAlias}
							/>
						</div>
					</>
				) : null}
			</div>
		</div>
	);

	// --- Fields every type of page picks from ----------------------------------
	const parentField = isLocation ? (
		<Field label={t('project.createEntity.sublocationOf')}>
			{anchorPicker(
				parentLocation,
				makeSublocationOf,
				() => releaseSublocation(record),
				t('view.entity.location.pickParentPlaceholder'),
				parentCandidates,
				'location',
				t('view.entity.location.detachSublocation')
			)}
		</Field>
	) : null;
	/** A sublocation is in its parent's region: shown here, set there. */
	const regionField =
		isLocation && (!isSublocationPage || currentRegion) ? (
			<Field label={t('project.createEntity.partOfRegion')}>
				{isSublocationPage || (record.region && !currentRegion) ? (
					<div className="loom-chips">
						<EntityChip
							plugin={plugin}
							record={currentRegion}
							label={currentRegion?.name ?? record.region ?? ''}
							onOpen={currentRegion ? () => view.openEntity(currentRegion.path) : undefined}
							onRemove={isSublocationPage ? undefined : clearLocationRegion}
						/>
					</div>
				) : (
					anchorPicker(
						currentRegion,
						setLocationRegion,
						clearLocationRegion,
						t('view.list.pickRegion'),
						byName(regions),
						'region',
						t('view.entity.location.clearRegion')
					)
				)}
			</Field>
		) : null;
	/** A character's own copy of an item: what it's a copy of, and whose. */
	const copyFields = isItemCopy ? (
		<>
			<Field label={t('view.entity.items.copyOf')}>
				<div className="loom-chips">
					<EntityChip
						plugin={plugin}
						record={copyOriginal}
						label={copyOriginal?.name ?? record.itemOrigin ?? ''}
						onOpen={copyOriginal ? () => view.openEntity(copyOriginal.path) : undefined}
					/>
				</div>
			</Field>
			{copyOwner ? (
				<Field label={t('view.entity.items.madeFor')}>
					<div className="loom-chips">{plainChip(copyOwner)}</div>
				</Field>
			) : null}
		</>
	) : null;
	/** The act's title as it's printed: the exported PDF centres it. */
	const displayTitleField =
		record.type === 'act' && scriptMode ? (
			<Field label={t('project.createEntity.displayTitle.name')} info={t('project.createEntity.displayTitle.desc')}>
				<input
					type="text"
					aria-label={t('project.createEntity.displayTitle.name')}
					placeholder={record.name}
					value={displayTitle}
					onChange={(e) => setDisplayTitle(e.target.value)}
					onBlur={() => void commitDisplayTitle()}
					onKeyDown={(e) => {
						if (e.key === 'Enter') void commitDisplayTitle();
					}}
				/>
			</Field>
		) : null;
	const attendanceField =
		isSession && kindFeatures.attendance ? (
			<Field label={t('view.entity.common.attendance')} lit={tutLit('sessionAttendance')}>
				{pcs.length > 0 ? (
					<div className="loom-chips">
						{pcs.map((c) => (
							<Toggle
								key={c.path}
								label={c.name}
								on={attendingPaths.has(c.path)}
								onClick={() => toggleAttendance(plugin, record, c)}
							/>
						))}
					</div>
				) : (
					<>
						<div className="loom-none">{t('view.entity.common.noPcCharacters')}</div>
						<div className="loom-chips">
							<SearchableSelect
								quiet
								placeholder={t('view.group.addPlaceholder')}
								options={byName(plugin.indexer.getAll('character', record.project)).map((c) => ({
									value: c.path,
									label: c.name,
								}))}
								onPick={(path) => {
									const c = plugin.indexer.get(path);
									if (!c) return;
									void writeFmAt(plugin.app, path, (fm) => setLoomKey(fm, FM.tags, [...c.loomTags, PC_TAG]));
									toggleAttendance(plugin, record, c);
								}}
								action={createAction(plugin, 'character', project, { tag: PC_TAG, onCreated: () => undefined })}
							/>
						</div>
					</>
				)}
				{tutCue('sessionAttendance', t('tutorial.sessionAttendance'))}
			</Field>
		) : null;
	const notesSection = (
		<Section title={t('project.notes')} className="loom-page-notes" lit={tutLit('locationNotes')}>
			<NoteText plugin={plugin} path={record.path} linking={linking} />
			{/* A character's copy of an item keeps the original's Notes to
			    hand, folded away under its own. */}
			{isItemCopy && copyOriginal && copyOriginal.notes !== '' ? (
				<details className="loom-orig-desc">
					<summary>{t('view.entity.items.originalNotes')}</summary>
					<MarkdownField {...linking} value={copyOriginal.notes} onChange={() => undefined} readOnly />
				</details>
			) : null}
			{tutCue('locationNotes', t('tutorial.locationNotes'))}
		</Section>
	);
	const tagsField =
		allTags.length > 0 ? (
			<Field label={t('view.entity.common.tags')}>
				<div className="loom-chips">
					{allTags.map((tag) => (
						<Toggle key={tag} label={tagLabel(tag)} on={record.loomTags.includes(tag)} onClick={() => toggleTag(tag)} />
					))}
				</div>
			</Field>
		) : null;

	// --- Quests as they stood then, on a session's, scene's or chapter's page --
	const questPageLabel = isBeat ? beatLabel : anchorLabel;
	const questGroups = (['active', 'resolvedThis', 'resolvedPrev'] as const).map((state) => {
		const endedAt = (q: EntityRecord) => {
			const out = q.questOutcomeSession ? plugin.indexer.resolve(q.questOutcomeSession, q.path) : null;
			return (out ? anchorPositionKey(out) : null) ?? 0;
		};
		const all = sessionQuests.filter((q) => q.state === state).map((q) => q.quest);
		// Active ones stand in their own order; finished ones newest first, the
		// earlier of them only as far as the setting goes.
		if (state === 'active') return { state, quests: all, total: all.length };
		const limit = plugin.settings.sessionResolvedQuests;
		const sorted = all.sort((a, b) => endedAt(b) - endedAt(a));
		return {
			state,
			quests: state === 'resolvedPrev' && limit > 0 ? sorted.slice(0, limit) : sorted,
			total: sorted.length,
		};
	});
	const questsSection =
		questSectionVisible && project ? (
			<Section
				title={entityPlural('quest')}
				action={
					// Only what a quest is received in can hand it over: an act can't.
					roleOf(record.type) === questAnchorRole ? (
						<AddButton
							label={newEntityTitle('quest')}
							onClick={() =>
								new CreateEntityModal(plugin, 'quest', project, {
									receivedSession: record,
									onCreated: () => undefined,
								}).open()
							}
						/>
					) : null
				}
			>
				{questGroups.map(({ state, quests, total }) =>
					quests.length === 0 ? null : (
						<div key={state} className="loom-group">
							<SectionHeader
								open={questsOpen[state]}
								onToggle={() => setQuestsOpen({ ...questsOpen, [state]: !questsOpen[state] })}
								label={
									state === 'active'
										? t('view.list.active')
										: state === 'resolvedThis'
											? t('view.entity.quests.resolvedThis', { page: questPageLabel.toLowerCase() })
											: t('view.entity.quests.resolvedPreviously')
								}
								count={
									total > quests.length
										? t('view.entity.quests.countOfTotal', { count: quests.length, total })
										: quests.length
								}
							/>
							{questsOpen[state] ? (
								<div className="loom-cards">
									{quests.map((quest) => (
										<QuestCard
											key={quest.path}
											plugin={plugin}
											project={project}
											quest={quest}
											onOpen={(path) => view.openEntity(path)}
											here={{ path: record.path, label: questPageLabel.toLowerCase() }}
											status={state !== 'active'}
											grip={state === 'active' && quests.length > 1 ? seqGrip(quests) : null}
											menu={() => entityMenu(plugin, project, quest)}
											data-seq-row=""
										/>
									))}
								</div>
							) : null}
						</div>
					)
				)}
				{sessionQuests.length === 0 ? <div className="loom-none">{t('view.entity.quests.none')}</div> : null}
			</Section>
		) : null;

	// --- A quest's own fields ---------------------------------------------------
	const questAnchorLabel = (questAnchorRole === 'beat' ? beatLabel : anchorLabel).toLowerCase();
	const questSessionPicker = (current: EntityRecord | null, key: 'questReceived' | 'questOutcomeSession') =>
		anchorPicker(
			current && roleOf(current.type) === questAnchorRole ? current : null,
			(name) => setQuestSession(key, name),
			() => setQuestSession(key, null),
			t('project.createEntity.pickAnchor', { anchor: questAnchorLabel }),
			questAnchorsSorted,
			questAnchorType
		);
	const questGiverNames = questGiverRecords.map((g) => linkTargetOf(g));
	const questFields =
		isQuest && project ? (
			<>
				<Field label={t('view.entity.quests.outcomeSelectLabel')}>
					<Tabs
						label={t('view.entity.quests.outcomeSelectLabel')}
						value={record.questOutcome}
						options={[
							{ id: '', label: t('view.list.active') },
							...QUEST_OUTCOMES.map((id) => ({ id, label: questOutcomeLabel(id) })),
						]}
						onPick={setQuestOutcome}
					/>
				</Field>
				{record.questOutcome !== '' ? (
					<Field
						label={t('view.entity.quests.outcomeInAnchor', {
							outcome: questOutcomeLabel(record.questOutcome),
							anchor: questAnchorLabel,
						})}
					>
						{questSessionPicker(questOutcomeSession, 'questOutcomeSession')}
					</Field>
				) : null}
				<Field label={t('view.entity.quests.receivedIn', { anchor: questAnchorLabel })}>
					{questSessionPicker(questReceived, 'questReceived')}
				</Field>
				<Field label={t('view.entity.quests.questGiversLabel')}>
					{chipRow(questGiverRecords, {
						onRemove: (c) => writeQuestGivers(questGiverNames.filter((n) => n !== linkTargetOf(c))),
						removeLabel: t('view.entity.quests.removeQuestGiver'),
						add: (
							<SearchableSelect
								quiet
								placeholder={t('project.createEntity.addQuestGiver')}
								options={byName(characters)
									.filter((c) => !questGiverRecords.some((g) => g.path === c.path))
									.map((c) => ({ value: linkTargetOf(c), label: c.name }))}
								onPick={(target) => writeQuestGivers([...questGiverNames, target])}
								action={createAction(plugin, 'character', project, {
									onCreated: (created) => writeQuestGivers([...questGiverNames, created.basename]),
								})}
							/>
						),
					})}
				</Field>
				<Field label={t('project.createEntity.reward')} className="loom-quiet-text">
					<MarkdownField
						{...linking}
						value={reward}
						ambientExcludeTarget={selfTarget}
						placeholder={t('view.entity.quests.rewardPlaceholder')}
						onChange={(v) => {
							setReward(v);
							saveReward(v);
						}}
					/>
				</Field>
			</>
		) : null;

	// --- A character's fate -----------------------------------------------------
	const lifecycleField =
		showsLifecycle || isPc ? (
			<Field label={t('view.entity.event.statusLabel')}>
				<div className="loom-chips">
					{showsLifecycle ? (
						<Toggle label={t('view.entity.common.alive')} on={record.alive} onClick={() => setAlive(!record.alive)} />
					) : null}
					{isPc ? (
						<>
							<Toggle label={t('view.list.active')} on={record.active} onClick={() => setActive(!record.active)} />
							<InfoIcon text={t('view.entity.common.activeTooltip')} />
						</>
					) : null}
				</div>
			</Field>
		) : null;
	const deathField =
		showsLifecycle && !record.alive ? (
			<Field label={t('view.entity.common.deathSession')}>
				{anchorPicker(
					deathSession && roleOf(deathSession.type) === 'anchor' ? deathSession : null,
					setDeathSession,
					() => setDeathSession(null),
					t('project.createEntity.pickSession'),
					sessionsNewestFirst,
					anchorType,
					t('view.entity.common.clearDeathSession')
				)}
			</Field>
		) : null;

	// --- The session's or act's own corner of the graph -------------------------
	const graphSection =
		isSession && project && plugin.indexer.getConnections(record.path).length > 0 ? (
			<Section
				title={t('view.entity.common.anchorGraph', { anchor: entityLabel(anchorType) })}
				innerRef={graphSectionRef}
				open={graphOpen}
				onToggle={() => {
					setGraphOpen(!graphOpen);
					if (graphOpen) return;
					// Opened, it goes to the top of the page: the graph needs the room.
					window.setTimeout(() => {
						const el = graphSectionRef.current;
						const scroller = el?.closest('.loom-entity');
						if (el && scroller instanceof HTMLElement) scrollIntoContainer(scroller, el, 'smooth');
					});
				}}
			>
				<MiniGraph
					plugin={plugin}
					project={project}
					focusId={record.path}
					version={version}
					onOpen={(path) => view.openEntity(path)}
					onCollapse={() => setGraphOpen(false)}
				/>
			</Section>
		) : null;

	// --- What a quest asks for, who is in a faction, what someone carries ------
	const objectivesSection = (() => {
		if (!isQuest) return null;
		const rows = objectives.map((o, idx) => ({ o, idx }));
		const active = rows.filter((r) => r.o.finishedOn === '');
		const resolved = rows.filter((r) => r.o.finishedOn !== '');
		const change = (idx: number, patch: Partial<ObjectiveDraft>) =>
			commitObjectives(objectives.map((o, j) => (j === idx ? { ...o, ...patch } : o)));
		const row = ({ o, idx }: (typeof rows)[number]) => {
			const done = o.finishedOn !== '';
			const finished = done ? plugin.indexer.resolve(o.finishedOn, record.path) : null;
			return (
				<div key={idx} className="loom-obj-row" data-seq-row="">
					{done ? (
						<Icon name="circle-check" />
					) : (
						// Kept as the active ones in their order, then the finished ones.
						<Grip
							onMove={(from, to) =>
								commitObjectives([...moveItem(active, from, to), ...resolved].map((r) => r.o))
							}
						/>
					)}
					<div className="loom-obj-name loom-quiet-text">
						<HubNoteText
							linking={linking}
							exclude={selfTarget}
							placeholder={t('view.entity.quests.objectivePlaceholder')}
							initial={o.name}
							onCommit={(name) => change(idx, { name })}
						/>
					</div>
					{anchorPicker(
						finished && roleOf(finished.type) === questAnchorRole ? finished : null,
						(finishedOn) => change(idx, { finishedOn }),
						() => change(idx, { finishedOn: '' }),
						// "in" a scene, "on" a session's day.
						t(isWriterProject ? 'view.entity.quests.finishedIn' : 'view.entity.quests.finishedOn'),
						questAnchorsSorted,
						questAnchorType,
						undefined,
						'circle-check'
					)}
					<IconButton
						icon="x"
						label={t('view.entity.quests.removeObjective')}
						onClick={() => commitObjectives(objectives.filter((_, j) => j !== idx))}
					/>
				</div>
			);
		};
		return (
			<Section
				title={t('view.entity.quests.objectives')}
				count={active.length}
				action={
					<AddButton
						label={t('view.entity.quests.addObjective')}
						onClick={() => setObjectives([...objectives, { name: '', finishedOn: '' }])}
					/>
				}
			>
				{active.length > 0 ? (
					<div className="loom-obj-list">{active.map(row)}</div>
				) : null}
				{resolved.length > 0 ? (
					<div className="loom-group">
						<SectionHeader label={t('view.entity.quests.resolvedHeading')} count={resolved.length} />
						<div className="loom-obj-list">{resolved.map(row)}</div>
					</div>
				) : null}
				{rows.length === 0 ? <div className="loom-none">{t('view.entity.quests.noObjectives')}</div> : null}
			</Section>
		);
	})();

	// A membership reads as a sentence from both sides: "[who] is [role] at
	// [place]" on the faction's page, "[role] of [faction] at [place]" on the
	// character's.
	const memberRole = (faction: EntityRecord, member: EntityRecord, role: string) => (
		<input
			type="text"
			className="loom-quiet loom-role"
			aria-label={t('view.entity.faction.role')}
			placeholder={t('project.createEntity.memberPlaceholder')}
			defaultValue={role}
			onBlur={(e) => {
				if (e.target.value.trim() !== role) setMembershipField(faction, member, { role: e.target.value });
			}}
			onKeyDown={(e) => {
				if (e.key === 'Enter') e.currentTarget.blur();
			}}
		/>
	);
	const memberPlace = (faction: EntityRecord, member: EntityRecord, location: EntityRecord | null) =>
		location ? (
			<>
				<span className="loom-none">{t('project.createEntity.atLabel')}</span>
				<EntityChip
					plugin={plugin}
					record={location}
					onOpen={() => view.openEntity(location.path)}
					onRemove={() => setMembershipField(faction, member, { location: null })}
					removeLabel={t('view.entity.faction.clearLocation')}
				/>
			</>
		) : (
			<SearchableSelect
				quiet
				placeholder={t('view.entity.common.addPlacePlaceholder')}
				options={byName(membershipLocations).map((l) => ({ value: linkTargetOf(l), label: locationLabel(l, plugin) }))}
				onPick={(name) => setMembershipField(faction, member, { location: name })}
				action={createAction(plugin, 'location', project, {
					onCreated: (created) => setMembershipField(faction, member, { location: created.basename }),
				})}
			/>
		);
	const endMembership = (faction: EntityRecord, member: EntityRecord) =>
		new ConfirmModal(
			plugin.app,
			t('view.entity.faction.removeMembershipTitle'),
			t('view.entity.faction.removeMembershipDetail', { name: member.name, faction: faction.name }),
			() => removeMemberEntry(faction, member),
			t('common.remove')
		).open();
	const newMembers = projectCharacters.filter((c) => !memberRecords.some((m) => m.path === c.path));
	const newGroupMembers = groupPcs.filter((c) => !memberRecords.some((m) => m.path === c.path));
	const addMembers = (targets: string[]) =>
		editMembersOf(record, (arr) => [...arr, ...targets.map((n) => `[[${n}]]`)]);
	const membersSection =
		record.type === 'faction' ? (
			<Section
				title={t('view.entity.faction.members')}
				count={factionMemberRows.length}
				action={
					<SearchableSelect
						quiet
						placeholder={`${t('view.list.addMember')}…`}
						options={[
							...groupOption(newGroupMembers.length, null),
							...byName(newMembers).map((c) => ({ value: linkTargetOf(c), label: c.name })),
						]}
						onPick={(name) => addMembers(name === PC_GROUP_VALUE ? newGroupMembers.map(linkTargetOf) : [name])}
						action={createAction(plugin, 'character', project, {
							onCreated: (created) => addMembers([created.basename]),
						})}
					/>
				}
			>
				{factionMemberRows.map((m) => (
					<div key={`${m.character.path}:${m.role}`} className="loom-chips">
						<EntityChip
							plugin={plugin}
							record={m.character}
							onOpen={() => view.openEntity(m.character.path)}
							onRemove={() => endMembership(record, m.character)}
							removeLabel={t('view.entity.faction.removeMember')}
						/>
						<span className="loom-none">{t('project.createEntity.isLabel')}</span>
						{memberRole(record, m.character, m.role)}
						{memberPlace(record, m.character, m.location)}
					</div>
				))}
				{factionMemberRows.length === 0 ? (
					<div className="loom-none">{t('view.entity.faction.noMembers')}</div>
				) : null}
			</Section>
		) : null;
	const factionsField =
		record.type === 'character' ? (
			<Field label={membershipRows.length > 1 ? entityPlural('faction') : entityLabel('faction')}>
				{membershipRows.map((m) => (
					<div key={`${m.faction.path}:${m.role}`} className="loom-chips">
						{memberRole(m.faction, record, m.role)}
						<span className="loom-none">{t('project.createEntity.ofLabel')}</span>
						<EntityChip
							plugin={plugin}
							record={m.faction}
							onOpen={() => view.openEntity(m.faction.path)}
							onRemove={() => endMembership(m.faction, record)}
							removeLabel={t('view.entity.faction.removeMembership')}
						/>
						{memberPlace(m.faction, record, m.location)}
					</div>
				))}
				<SearchableSelect
					quiet
					placeholder={`${t('view.list.addFaction')}…`}
					options={byName(projectFactions)
						.filter((f) => !membershipRows.some((m) => m.faction.path === f.path))
						.map((f) => ({ value: f.path, label: f.name }))}
					onPick={(path) => editFmList(path, FM.members, (arr) => [...arr, `[[${selfTarget}]]`])}
					action={createAction(plugin, 'faction', project, {
						// By its path: a fresh faction isn't in the index yet.
						onCreated: (created) => editFmList(created.path, FM.members, (arr) => [...arr, `[[${selfTarget}]]`]),
					})}
				/>
			</Field>
		) : null;

	const itemsField =
		showsItems && project ? (
			<Field label={entityPlural('item')}>
				<div className="loom-chips">
					{itemRecords.map((item) => (
						<EntityChip
							key={item.path}
							plugin={plugin}
							record={item}
							onOpen={() => view.openEntity(item.path)}
							onRemove={() => removeItem(item)}
							removeLabel={t('view.entity.items.removeFromPage')}
							here={
								record.type === 'character' && item.itemOrigin === null
									? (menu) =>
											menu.addItem((i) =>
												i
													.setTitle(t('view.entity.items.replaceWithCopy'))
													.setIcon('layers-2')
													.onClick(() => void makeItemCopy(item, record))
											)
									: undefined
							}
						/>
					))}
					<SearchableSelect
						quiet
						placeholder={t('view.entity.items.addItemPlaceholder')}
						options={byName(plugin.indexer.getAll('item', project.root))
							.filter((it) => !itemRecords.some((r) => r.path === it.path))
							.map((it) => ({ value: linkTargetOf(it), label: it.name }))}
						onPick={addItemLink}
						action={createAction(plugin, 'item', project, {
							onCreated: (created) => addItemLink(created.basename),
						})}
					/>
				</div>
				{inheritedGroups.length > 0 ? (
					<Field label={t('view.entity.items.itemsInSublocations')}>
						{inheritedGroups.map((g) =>
							nested(g.holder, <div className="loom-chips">{g.items.map(plainChip)}</div>)
						)}
					</Field>
				) : null}
			</Field>
		) : null;
	/** An item someone carries can be told apart from everyone else's: a copy of
	 *  its own, with its own Notes. */
	const ownCopyField =
		record.type === 'item' && !isItemCopy && holderCharacters.length > 0 ? (
			<Field label={t('view.entity.items.ownCopy')} info={t('view.entity.items.ownCopyInfo')}>
				<SearchableSelect
					quiet
					icon="layers-2"
					placeholder={t('view.entity.items.ownCopyPlaceholder')}
					options={byName(holderCharacters).map((c) => ({ value: c.path, label: c.name }))}
					onPick={(path) => {
						const owner = holderCharacters.find((c) => c.path === path);
						if (owner) void makeItemCopy(record, owner);
					}}
				/>
			</Field>
		) : null;

	// --- What happened: an event's card, wherever it's listed -------------------
	/** Who's in a note, and a field that adds more. "Already in it" compares the
	 *  notes links lead to, so a path or another spelling still counts; `add`
	 *  gets bare names, each caller stores links its own way. */
	const involvedChips = (o: {
		filterKey: string;
		sourcePath: string;
		involved: string[];
		group: string[];
		session: EntityRecord | null;
		add: (names: string[], toGroup: boolean) => void;
		clearGroup: () => void;
		remove: (lp: string, target: EntityRecord | null) => void;
	}) => {
		const typeRank = (r: EntityRecord | null) => (r ? ENTITY_TYPES.indexOf(r.type) : ENTITY_TYPES.length);
		const chips = o.involved
			.map((lp) => ({ lp, target: plugin.indexer.resolve(lp, o.sourcePath) }))
			.sort(
				(a, b) =>
					typeRank(a.target) - typeRank(b.target) || (a.target?.name ?? a.lp).localeCompare(b.target?.name ?? b.lp)
			);
		const taken = new Set([...o.involved, ...o.group].map((lp) => plugin.indexer.resolve(lp, o.sourcePath)?.path));
		const missingPcs = groupPcs.filter((c) => !taken.has(c.path));
		const filter = hubFilter[o.filterKey] ?? null;
		return (
			<div className="loom-chips">
				{o.group.length > 0 ? (
					<EntityChip
						plugin={plugin}
						record={project ? pcGroupStub(project.root, groupName) : null}
						label={groupName}
						onOpen={openGroupPage}
						onRemove={o.clearGroup}
						removeLabel={t('view.entity.common.removeTheGroup')}
					/>
				) : null}
				{chips.map(({ lp, target }, i) => (
					<EntityChip
						key={lp + String(i)}
						plugin={plugin}
						record={target}
						label={target?.name ?? lp}
						onOpen={target ? () => view.openEntity(target.path) : undefined}
						onRemove={() => o.remove(lp, target)}
						removeLabel={t('view.entity.common.removeInvolvedEntity')}
					/>
				))}
				<div className="loom-sec-add">
					<SearchableSelect
						quiet
						placeholder={t('view.entity.sessionNotes.involvePlaceholder')}
						options={[
							...groupOption(missingPcs.length, filter),
							...involveTargets
								.filter((c) => !taken.has(c.path) && (!filter || c.type === filter))
								.map((c) => ({ value: linkTargetOf(c), label: c.name, hint: entityLabel(c.type) })),
						]}
						// The Group stands for the party as it is today.
						onPick={(name) =>
							name === PC_GROUP_VALUE ? o.add(missingPcs.map(linkTargetOf), true) : o.add([name], false)
						}
						action={
							project
								? {
										label: t('view.entity.sessionNotes.createNewEntityAction'),
										named: true,
										onPick: (typed) =>
											new EntityTypeSuggestModal(
												plugin,
												(type) =>
													new CreateEntityModal(plugin, type, project, {
														initialName: typed,
														// A quest made here was received in this session.
														...(o.session && roleOf(o.session.type) === 'anchor' ? { receivedSession: o.session } : {}),
														onCreated: (created) => o.add([created.basename], false),
													}).open(),
												project,
												['decisionPoint']
											).open(),
									}
								: undefined
						}
					/>
					<TypeFilter
						types={projectTypes(project?.config).filter(isInvolvableType)}
						current={filter}
						among={involveTargets.length}
						onPick={(type) => setHubFilter({ ...hubFilter, [o.filterKey]: type })}
					/>
				</div>
			</div>
		);
	};
	/** Where a note happened. */
	const placeChips = (
		sourcePath: string,
		places: string[],
		add: (name: string) => void,
		remove: (lp: string, target: EntityRecord | null) => void
	) => {
		const set = places.map((lp) => ({ lp, target: plugin.indexer.resolve(lp, sourcePath) }));
		return (
			<div className="loom-chips">
				{set.map(({ lp, target }) => (
					<EntityChip
						key={lp}
						plugin={plugin}
						record={target}
						label={target ? locationLabel(target, plugin) : lp}
						onOpen={target ? () => view.openEntity(target.path) : undefined}
						onRemove={() => remove(lp, target)}
						removeLabel={t('view.entity.common.removeLocation')}
					/>
				))}
				<SearchableSelect
					quiet
					placeholder={t('view.entity.common.addPlacePlaceholder')}
					options={(project ? plugin.indexer.getAll('location', project.root) : [])
						.filter((l) => !set.some((p) => p.target?.path === l.path))
						.sort(mainLocationFirst)
						.map((l) => ({ value: linkTargetOf(l), label: locationLabel(l, plugin) }))}
					onPick={add}
					action={createAction(plugin, 'location', project, { onCreated: (created) => add(created.basename) })}
				/>
			</div>
		);
	};
	const whoAndWhere = (who: ReactNode, where: ReactNode) => (
		<dl className="loom-facts">
			<dt>{t('view.entity.events.involved')}</dt>
			<dd>{who}</dd>
			<dt>{t('view.entity.events.where')}</dt>
			<dd>{where}</dd>
		</dl>
	);
	const confirmRemoval = (title: LocaleKey, detail: string, remove: () => void) =>
		new ConfirmModal(plugin.app, t(title), detail, remove, t('common.remove')).open();
	/** Takes the event off this page: unpinned from the session, or without this
	 *  page's own entity. The event itself stays. */
	const removeFromPage = (en: LocNoteEntry) => {
		if (isSession) {
			confirmRemoval('view.entity.events.removeFromSessionTitle', t('view.entity.events.removeFromSessionDetail'), () =>
				writeOwnerNotes(en.owner, (arr) => {
					const item = arr[en.idx];
					if (typeof item === 'object' && item !== null) (item as { session?: unknown }).session = '';
				})
			);
			return;
		}
		const isHere = (x: unknown) => {
			const target = typeof x === 'string' ? plugin.indexer.resolve(extractLinkpath(x) ?? '', en.owner.path) : null;
			return target != null && (target.path === record.path || (isLocation && descendsFromThis(target)));
		};
		confirmRemoval(
			'view.entity.events.removeFromNoteTitle',
			t('view.entity.events.removeFromNoteDetail', { name: record.name, owner: en.owner.name }),
			() =>
				writeOwnerNotes(en.owner, (arr) => {
					const item = arr[en.idx];
					if (typeof item !== 'object' || item === null) return;
					const note = item as Record<string, unknown>;
					// It can be in the note by itself or with the Group: one write for both.
					for (const key of isLocation ? ['places'] : ['involved', 'group']) {
						const list = note[key];
						if (!Array.isArray(list)) continue;
						const rest = list.filter((x) => !isHere(x));
						if (key === 'group' && rest.length === 0) delete note.group;
						else note[key] = rest;
					}
				})
		);
	};
	/** `list`: the cards it can be dragged among. */
	const eventCard = (en: LocNoteEntry, list?: EntityRecord[]) => {
		if (!project) return null;
		const { owner } = en;
		const key = owner.path + String(en.idx);
		const draft = owner.path === DRAFT_EVENT_PATH;
		const menu = () =>
			entityMenu(plugin, project, owner, (m) => {
				// A region has its places' events: they leave with the place.
				if (isRegion) return;
				m.addItem((i) =>
					i
						.setTitle(t(isSession ? 'view.entity.events.removeFromSession' : 'view.entity.items.removeFromPage'))
						.setIcon('x')
						.onClick(() => removeFromPage(en))
				);
			});
		return (
			<div key={key} className="loom-card loom-event" data-seq-row="">
				<div
					className="loom-card-head"
					onContextMenu={(e) => {
						if (draft) return;
						e.preventDefault();
						menu().showAtMouseEvent(e.nativeEvent);
					}}
				>
					{list && list.length > 1 ? seqGrip(list) : null}
					{draft ? (
						<input
							type="text"
							className="loom-card-name"
							aria-label={t('view.entity.common.nameLabel')}
							placeholder={t('view.entity.events.namePlaceholder')}
							autoFocus
							onBlur={(e) => void commitDraftEvent(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === 'Enter') e.currentTarget.blur();
							}}
						/>
					) : (
						<NameLink text={recordLabel(owner, project)} onOpen={(newTab) => view.openEntity(owner.path, newTab)} />
					)}
					<div className="loom-shell-spacer" />
					{!draft && owner.type === 'event' && kindFeatures.eventPlanning ? (
						<Tag icon={owner.eventKind === 'locked' ? 'lock' : undefined} label={eventStatusLabel(owner.eventKind)} />
					) : null}
					{draft ? (
						<IconButton icon="x" label={t('project.common.cancel')} onClick={() => setDraftNote(null)} />
					) : (
						<MoreButton menu={menu} />
					)}
				</div>
				<div className="loom-quiet-text">
					<HubNoteText
						linking={linking}
						exclude={selfTarget}
						placeholder={t('view.entity.events.textPlaceholder')}
						initial={en.text}
						onCommit={(v) =>
							writeOwnerNotes(owner, (arr) => {
								const item = arr[en.idx];
								if (typeof item === 'object' && item !== null) (item as { text?: unknown }).text = v;
							})
						}
					/>
				</div>
				{whoAndWhere(
					involvedChips({
						filterKey: key,
						sourcePath: owner.path,
						involved: en.involved,
						group: en.group,
						session: en.session ? plugin.indexer.resolve(en.session, owner.path) : null,
						add: (names, toGroup) =>
							(toGroup ? writeEntryGroup : writeEntryInvolved)(en, (list) => [...list, ...names.map((n) => `[[${n}]]`)]),
						clearGroup: () => writeEntryGroup(en, () => []),
						remove: (lp, target) => {
							const remove = () =>
								writeEntryInvolved(en, (list) => {
									const at = list.findIndex((x) => typeof x === 'string' && extractLinkpath(x) === lp);
									return list.filter((_, i) => i !== at);
								});
							// Without this page's own entity the event leaves the page.
							if (target?.path !== record.path) remove();
							else {
								confirmRemoval(
									'view.entity.events.removeFromInvolvedTitle',
									t('view.entity.events.removeFromNoteDetail', { name: target.name, owner: owner.name }),
									remove
								);
							}
						},
					}),
					placeChips(
						owner.path,
						en.places,
						(name) => writeEntryPlaces(en, (list) => [...list, `[[${name}]]`]),
						(lp, target) => {
							const remove = () =>
								writeEntryPlaces(en, (list) => list.filter((x) => !(typeof x === 'string' && extractLinkpath(x) === lp)));
							// The same goes for the place that brings it here.
							if (!isLocation || !target || !(target.path === record.path || descendsFromThis(target))) remove();
							else {
								confirmRemoval(
									'view.entity.events.removeFromLocationTitle',
									t('view.entity.events.removeFromNoteDetail', { name: target.name, owner: owner.name }),
									remove
								);
							}
						}
					)
				)}
			</div>
		);
	};
	const orderButton = (
		<IconButton
			icon={newestFirst ? 'arrow-down-wide-narrow' : 'arrow-up-narrow-wide'}
			label={t(newestFirst ? 'view.entity.events.newOnTop' : 'view.entity.events.newOnBottom')}
			onClick={toggleNotesOrder}
		/>
	);
	const addBeatLabel = t('view.list.addBeatTitle', { article: article(beatLabel), beat: beatLabel });

	/** Everything this page's entity took part in, session by session. Not in a
	 *  writer project: there, who and what a scene involves is read from the
	 *  script. */
	const eventsSection =
		showsEvents && project && !isWriterProject ? (
			<Section
				title={entityPlural(beatType)}
				count={pageEventEntries.length}
				action={
					<>
						{isRegion ? null : (
							<SearchableSelect
								quiet
								placeholder={`${addBeatLabel}…`}
								options={byName(plugin.indexer.getAll(beatType, record.project))
									.filter((ev) => !pageEventEntries.some((e) => e.owner.path === ev.path))
									.map((ev) => ({ value: ev.path, label: ev.name }))}
								onPick={(path) => {
									const ev = plugin.indexer.get(path);
									if (ev) addExistingEventToPage(ev);
								}}
								action={createAction(plugin, beatType, project, {
									...(isLocation ? { defaultPlace: selfTarget } : { defaultInvolved: [selfTarget] }),
									onCreated: () => undefined,
								})}
							/>
						)}
						{pageEventGroups.length > 1 ? orderButton : null}
					</>
				}
			>
				{pageEventGroups.length > 0 ? (
					<div className="loom-thread">
						{pageEventGroups.map((g) => {
							// Cards are dragged within their session, never across.
							const owners = g.entries.map((e) => e.owner);
							return (
								<div key={g.session?.path ?? 'none'} className="loom-thread-knot">
									<div className="loom-thread-head">
										{g.session ? (
											<EntityChip
												plugin={plugin}
												record={g.session}
												label={recordLabel(g.session, project)}
												onOpen={() => g.session && view.openEntity(g.session.path)}
											/>
										) : (
											<span className="loom-none">{t('view.entity.events.noSession')}</span>
										)}
									</div>
									<div className="loom-thread-items">
										{g.entries.map((en) => eventCard(en, owners))}
									</div>
								</div>
							);
						})}
					</div>
				) : (
					<div className="loom-none">{t('view.entity.events.none')}</div>
				)}
			</Section>
		) : null;

	/** A session's page is where what happened is written down: a new event is
	 *  typed straight into the list. */
	const sessionEventsSection = (() => {
		if (!isSession || isWriterProject || !project) return null;
		const addEvent = (
			<AddButton label={addBeatLabel} onClick={() => setDraftNote((n) => n ?? { text: '' })} />
		);
		const hubTypes = ENTITY_TYPES.filter((et) => hubEntries.some((e) => e.owner.type === et));
		return (
			<Section
				title={entityPlural(beatType)}
				count={hubEntries.length}
				lit={tutLit('sessionEvents')}
				action={<span ref={(el) => void (topAddEventBtnRef.current = el)}>{addEvent}</span>}
			>
				{tutCue('sessionEvents', t('tutorial.sessionEvents'))}
				{hubTypes.map((et) => {
					// Events stand in their own order, shared with the timeline; what
					// other notes say about this session, in the order it was noted.
					const ordered = roleOf(et) === 'beat';
					const entries = hubEntries.filter((e) => e.owner.type === et);
					if (ordered) entries.sort((a, b) => bySeq(a.owner, b.owner));
					const owners = entries.map((e) => e.owner);
					return (
						<div key={et} className="loom-group">
							{hubTypes.length > 1 || et !== beatType ? <SectionHeader label={entityPlural(et)} /> : null}
							<div className="loom-cards-list">
								{entries.map((en) => eventCard(en, ordered ? owners : undefined))}
							</div>
						</div>
					);
				})}
				{hubEntries.length === 0 ? <div className="loom-none">{t('view.entity.events.noneInSession')}</div> : null}
				{/* Written down as it's played: the button is at hand at the
				    bottom too once the one at the top has scrolled away. */}
				{hubEntries.length > 0 && !topAddEventBtnVisible ? addEvent : null}
			</Section>
		);
	})();

	/** An event's own page: what happened in it, session by session. */
	const ownNotesSection = (() => {
		if (!isBeat || isWriterProject || !project) return null;
		const sessionOf = (n: SessionNoteDraft) =>
			n.session.trim() !== '' ? plugin.indexer.resolve(n.session.trim(), record.path) : null;
		const at = (n: SessionNoteDraft) => sessionOf(n)?.date?.sortKey ?? null;
		const rows = sessionNotes
			.map((note, i) => ({ note, i, at: at(note) }))
			.sort((a, b) => {
				if (a.at === null || b.at === null) return Number(a.at === null) - Number(b.at === null);
				return newestFirst ? b.at - a.at : a.at - b.at;
			});
		return (
			<Section
				title={t('view.entity.common.anchorNotes', { anchor: entityLabel(anchorType) })}
				count={rows.length}
				action={
					<>
						<AddButton
							label={t('view.list.addAnchorNote', { anchor: anchorLabel })}
							onClick={() =>
								setSessionNotes([
									...sessionNotes,
									{ session: '', text: '', places: [], involved: [], group: [], seq: Date.now(), idx: null },
								])
							}
						/>
						{rows.length > 1 ? orderButton : null}
					</>
				}
			>
				{rows.map(({ note, i }) => {
					const session = sessionOf(note);
					const setNote = (patch: Partial<SessionNoteDraft>, commit = true) =>
						(commit ? commitSessionNotes : setSessionNotes)(
							sessionNotes.map((n, j) => (j === i ? { ...note, ...patch } : n))
						);
					const remove = () => commitSessionNotes(sessionNotes.filter((_, j) => j !== i));
					return (
						<div key={i} className="loom-card loom-event" onBlur={() => commitSessionNotes(sessionNotes)}>
							<div className="loom-card-head">
								{anchorPicker(
									session && roleOf(session.type) === 'anchor' ? session : null,
									(name) => setNote({ session: name }),
									() => setNote({ session: '' }),
									t('view.entity.sessionNotes.pickSession'),
									// A session has one note at most.
									sessionsNewestFirst.filter((s) => !sessionNotes.some((n, j) => j !== i && sessionOf(n)?.path === s.path)),
									anchorType
								)}
								<div className="loom-shell-spacer" />
								<IconButton
									icon="trash-2"
									danger
									label={t('view.entity.sessionNotes.deleteNote')}
									onClick={() => {
										if (note.text.trim() === '') remove();
										else {
											new ConfirmModal(
												plugin.app,
												t('view.entity.sessionNotes.deleteConfirmTitle'),
												t('view.entity.sessionNotes.deleteConfirmDetail'),
												remove,
												t('project.common.delete')
											).open();
										}
									}}
								/>
							</div>
							<div className="loom-quiet-text">
								<MarkdownField
									{...linking}
									ambientExcludeTarget={selfTarget}
									placeholder={t('view.entity.events.textPlaceholder')}
									value={note.text}
									onChange={(text) => setNote({ text }, false)}
								/>
							</div>
							{whoAndWhere(
								involvedChips({
									filterKey: `row:${i}`,
									sourcePath: record.path,
									involved: note.involved,
									group: note.group,
									session,
									add: (names, toGroup) =>
										setNote(
											toGroup ? { group: [...note.group, ...names] } : { involved: [...note.involved, ...names] }
										),
									clearGroup: () => setNote({ group: [] }),
									remove: (lp) => setNote({ involved: note.involved.filter((v) => v !== lp) }),
								}),
								placeChips(
									record.path,
									note.places,
									(name) => setNote({ places: [...note.places, name] }),
									(lp) => setNote({ places: note.places.filter((v) => v !== lp) })
								)
							)}
						</div>
					);
				})}
				{rows.length === 0 ? <div className="loom-none">{t('view.entity.events.noNotes')}</div> : null}
			</Section>
		);
	})();

	/** Searches what's on the page, with the browser's own find. */
	const pageSearch = (placeholder: string, query: string, setQuery: (q: string) => void) => (
		<SearchNav
			placeholder={placeholder}
			query={query}
			onQuery={setQuery}
			onEnter={(e) => {
				e.preventDefault();
				findOnPage(query, e.shiftKey);
			}}
			onPrev={() => findOnPage(query, true)}
			onNext={() => findOnPage(query)}
		/>
	);

	const chapterPanel = (
		<WriterPanel
			open={panel}
			onClose={() => setPanel(null)}
			comments={chapterUnresolvedCommentRowsList}
			alternatives={chapterUndecidedAltRowsList}
			onJump={jumpToChapterAnnotation}
		/>
	);
	const chapterEditor = () => (
		<>
			<div className="loom-writer-tabs" ref={chapterTabsRef}>
				<WriterTabs
					value={chapterEditorMode}
					tabs={BEAT_TABS}
					onPick={clickChapterTab}
					lit={tutLit('beatWrite') === ''}
				/>
				<WriterPanelToggles open={panel} onToggle={setPanel} nav={false} />
				{pageSearch(t('view.entity.script.searchThisChapter'), chapterSearchQuery, setChapterSearchQuery)}
			</div>
			{tutCue('beatWrite', t('tutorial.chapterWrite'))}
			{chapterExcerpt === null ? (
				<div className="loom-none">{t('view.entity.script.chapterNotInBook')}</div>
			) : chapterEditorMode === 'write' ? (
				<div className="loom-scene-script" data-tutorial-target={tutLit('beatWrite')}>
					{chapterPanel}
					<MarkdownField
						{...linking}
						ref={chapterEditorRef}
						value={chapterExcerpt}
						placeholder={t('view.entity.script.writeChapter')}
						ambientExcludeTarget={selfTarget}
						onChange={(v) => {
							if (!project) return;
							void editBookAndSync(plugin, project, (raw) => replaceBookChapterBody(raw, record.chapterId, v));
						}}
						comments={bookAnnotations.comments}
						altText={bookAnnotations.altText}
						onCreateComment={bookAnnotations.handleCreateComment}
						onCreateAlt={bookAnnotations.handleCreateAlt}
						onOpenComment={bookAnnotations.handleOpenComment}
						onCycleAlt={bookAnnotations.handleCycleAlt}
						onOpenAltMenu={bookAnnotations.handleOpenAltMenu}
						annotationGutter
					/>
				</div>
			) : (
				<div className="loom-screenplay loom-scene-pages" ref={chapterPreviewWrapRef}>
					{chapterPanel}
					<div className="loom-book-page">
						<MarkdownField
							{...linking}
							value={chapterExcerpt}
							readOnly
							plainLinks
							onChange={() => {}}
							comments={bookAnnotations.comments}
							altText={bookAnnotations.altText}
							onOpenComment={bookAnnotations.handleOpenComment}
							onCycleAlt={bookAnnotations.handleCycleAltReadOnly}
							onOpenAltMenu={bookAnnotations.handleOpenAltMenu}
							annotationGutter
						/>
					</div>
				</div>
			)}
		</>
	);

	// --- Writer: the act's text, read-only: it's written in its scenes or chapters
	const actScript = () => {
		if (!project) return null;
		if (actExcerpt === null) return <div className="loom-none">{t('view.entity.script.actNotInScript')}</div>;
		/** Goes to a line of the SCRIPT (what the contents are numbered by). */
		const goToActLine = (line: number) =>
			scrollToPrinted(actScriptPagesRef.current, actBodyPages, line - (actNavSection?.line ?? 0));
		const actAnnotationSpans = findAnnotationSpans(actExcerpt);
		const actMatches = scriptSearchMatches(actDraft, actAnnotationSpans, scriptNotes, actScriptQuery);
		const gotoActMatch = (index: number) => {
			if (actMatches.length === 0) return;
			const next =
				((index % actMatches.length) + actMatches.length) % actMatches.length;
			setActScriptMatchIndex(next);
			const m = actMatches[next];
			if (m.kind === 'text') {
				setOpenComment(null);
				setHighlightedAnnotationId(null);
				// Only TEXT matches render as a `<mark>` — the Nth one in
				// DOM order is the Nth TEXT match strictly, not the Nth
				// match overall (comment/alt matches interleaved before it
				// in document order don't produce a mark at all).
				const textIndex = actMatches.slice(0, next).filter((x) => x.kind === 'text').length;
				window.requestAnimationFrame(() => {
					const container = actScriptPagesRef.current;
					const mark = container?.querySelectorAll('mark')[textIndex];
					if (!container || !mark) return;
					scrollIntoContainer(container, mark, 'smooth', 'center');
				});
				return;
			}
			const span = actAnnotationSpans.find((s) => s.id === m.id);
			if (!span) return;
			setHighlightedAnnotationId(m.kind === 'altOption' ? m.id : null);
			window.requestAnimationFrame(() => {
				const container = actScriptPagesRef.current;
				const icon = container?.querySelector(`[data-loom-annotation-id="${m.id}"]`);
				if (!container || !(icon instanceof HTMLElement)) return;
				scrollIntoContainer(container, icon, 'smooth');
				if (m.kind === 'comment') handleOpenComment(m.id, icon.getBoundingClientRect());
			});
		};
		/** Outline is a plain swap either direction — a management
		 *  list, not a reading position to preserve — mirroring the
		 *  main Script view's own `switchMode`. */
		const switchActMode = (next: ActTab) => {
			if (next !== actScriptMode) setActScriptMode(next);
		};
		/** Comments/Alternatives browser panels, scoped to just this
		 *  act's own excerpt — `findAnnotationSpans(actDraft)` rather
		 *  than the whole script, since `actDraft` (heading stripped) is
		 *  the same disk-derived excerpt `PagesPreviewBody` renders
		 *  below, so a span's offsets already line up with its own
		 *  `data-loom-annotation-id` lookup with no line-math conversion
		 *  needed (unlike the nav tree above, which is built from the
		 *  whole document and has to convert absolute lines back to
		 *  excerpt-relative ones). Marker ids are globally unique
		 *  regardless of which slice of the script they're scanned from,
		 *  so `scriptNotes` lookups by id still resolve correctly. */
		const actUnresolvedCommentRows = unresolvedCommentRows(actDraft, scriptNotes.comments);
		const actUndecidedAltRows = undecidedAltRows(actDraft, scriptNotes.altText);
		const jumpToActAnnotation = (span: AnnotationSpan) => {
			setPanel(null);
			switchActMode('pages');
			window.requestAnimationFrame(() => {
				const container = actScriptPagesRef.current;
				const icon = container?.querySelector(`[data-loom-annotation-id="${span.id}"]`);
				if (!container || !(icon instanceof HTMLElement)) return;
				scrollIntoContainer(container, icon, 'smooth');
				if (span.kind === 'comment') {
					setOpenComment(null);
					handleOpenComment(span.id, icon.getBoundingClientRect());
				} else {
					setOpenComment(null);
					setHighlightedAnnotationId(span.id);
				}
			});
		};
		const actHasContents = (actNavTree?.items.length ?? 0) > 0;
		const actPanel = (
			<WriterPanel
				open={panel}
				onClose={() => setPanel(null)}
				comments={actUnresolvedCommentRows}
				alternatives={actUndecidedAltRows}
				onJump={jumpToActAnnotation}
			>
				{actNavTree?.items.map((item) => renderNavTreeItem(item, 1, goToActLine))}
			</WriterPanel>
		);
		/** Scrolls the section into view on every tab click, even a
		 *  re-click of the pane already active — mirrors the main
		 *  Script view's `clickTab`/`scrollTabsIntoView`, so working
		 *  in this section from wherever the page happens to be
		 *  scrolled is one click away. Switches mode FIRST and scrolls
		 *  on the next frame, after the new pane has actually laid
		 *  out — scrolling before the switch used the OLD content's
		 *  height, and Outline is usually much shorter than Script/
		 *  Pages, so the browser clamped the resulting out-of-range
		 *  scroll position back up the page once the content shrank,
		 *  landing well above the tabs instead of on them. */
		const clickActTab = (next: ActTab) => {
			switchActMode(next);
			window.requestAnimationFrame(() => {
				actScriptTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			});
		};
		/** Pages preview's right-click "Open this scene" — `line` is
		 *  relative to THIS ACT's own excerpt (`actExcerpt`, fed as
		 *  `PagesPreviewBody`'s `rawText`), so it's converted to an
		 *  absolute script line first (the inverse of the nav panel's
		 *  own conversion above) before resolving via `sceneAtLine`
		 *  and handing off to the target Scene page — mirrors
		 *  script-view.tsx's own `openThisScene` exactly, just with
		 *  this extra excerpt-to-absolute step. */
		const openThisSceneFromAct = (line: number) => {
			if (!scriptParsed || !actNavSection) return;
			openSceneAtLine(plugin, view, record.project, scriptParsed, scriptText, line + actNavSection.line);
		};
		return (
			<>
				<div className="loom-writer-tabs" ref={actScriptTabsRef}>
					<WriterTabs value={actScriptMode} tabs={ACT_TABS} onPick={clickActTab} />
					{actScriptMode === 'outline' ? (
						<>
							<div className="loom-shell-spacer" />
							<AddButton
								label={newEntityTitle('scene')}
								onClick={() => new CreateEntityModal(plugin, 'scene', project, { defaultAct: record }).open()}
							/>
						</>
					) : (
						<>
							<WriterPanelToggles open={panel} onToggle={setPanel} nav={actHasContents} />
							<SearchNav
								placeholder={t('view.entity.script.searchThisAct')}
								query={actScriptQuery}
								onQuery={(q) => {
									setActScriptQuery(q);
									setActScriptMatchIndex(0);
								}}
								onEnter={(e) => {
									e.preventDefault();
									gotoActMatch(e.shiftKey ? actScriptMatchIndex - 1 : actScriptMatchIndex + 1);
								}}
								matchCount={actMatches.length}
								onPrev={() => gotoActMatch(actScriptMatchIndex - 1)}
								onNext={() => gotoActMatch(actScriptMatchIndex + 1)}
							/>
							<MatchStat query={actScriptQuery} count={actMatches.length} index={actScriptMatchIndex} />
							<div className="loom-shell-spacer" />
							{actScenes.length > 0 && actBodyPages.length > 0 ? (
								<PageNav
									current={Math.min(actPage, actBodyPages.length)}
									count={actBodyPages.length}
									onGo={(target) => {
										setActPage(target);
										const container = actScriptPagesRef.current;
										const el = container?.querySelector(`[data-page="${target}"]`);
										if (container && el instanceof HTMLElement) scrollIntoContainer(container, el, 'smooth');
									}}
								/>
							) : null}
						</>
					)}
				</div>
				{actScenes.length === 0 ? (
					<EmptyActMessage view={view} project={project} act={record} type="scene" />
				) : actScriptMode !== 'outline' ? (
					<div
						className="loom-screenplay loom-scene-pages"
						ref={actScriptPagesRef}
						// The page readout follows manual scrolling too: the page
						// whose top has passed a third of the way down is current.
						onScroll={(e) => {
							const el = e.currentTarget;
							const threshold = el.getBoundingClientRect().top + el.clientHeight / 3;
							let current = 1;
							for (const node of el.querySelectorAll<HTMLElement>('[data-page]')) {
								if (node.getBoundingClientRect().top <= threshold) current = Number(node.dataset.page);
							}
							if (current !== actPage) setActPage(current);
						}}
					>
						{actPanel}
						<PagesPreviewBody
							pages={actBodyPages}
							startPageNumber={null}
							query={actScriptQuery}
							rawText={actExcerpt}
							comments={scriptNotes.comments}
							altText={scriptNotes.altText}
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
							onOpenScene={openThisSceneFromAct}
							highlightedAnnotationId={highlightedAnnotationId}
						/>
					</div>
				) : (
					<div className="loom-writer-outline">
						{actScenes.map((sc, i) => (
							<OutlineLine
								key={sc.path}
								id={sc.path}
								grip={seqGrip(actScenes, (reordered) => {
									dealOrder(plugin, reordered);
									void mutateScriptBufferAndFlush(plugin, project, (raw) =>
										reorderScenesInSection(
											raw,
											record.actId,
											reordered.map((r) => r.sceneId)
										)
									);
								})}
								num={i + 1}
								name={actExcerptParsed?.scenes[i]?.heading ?? sc.name}
								onOpen={(newTab) => view.openEntity(sc.path, newTab)}
								end={t('view.entity.script.pageAbbrev', { range: actScenePageRange(i) })}
							/>
						))}
					</div>
				)}
			</>
		);
	};

	const actBook = () =>
		project ? (
			<>
				<div className="loom-writer-tabs" ref={actBookTabsRef}>
					<WriterTabs value={actBookMode} tabs={ACT_TABS} onPick={clickActBookTab} />
					{actBookMode === 'outline' ? (
						<>
							<div className="loom-shell-spacer" />
							<AddButton
								label={newEntityTitle('chapter')}
								onClick={() => new CreateEntityModal(plugin, 'chapter', project, { defaultAct: record }).open()}
							/>
						</>
					) : (
						<>
							<WriterPanelToggles open={panel} onToggle={setPanel} nav={actChapters.length > 0} />
							{pageSearch(t('view.entity.script.searchThisAct'), actBookQuery, setActBookQuery)}
						</>
					)}
				</div>
				{actChapters.length === 0 ? (
					<EmptyActMessage view={view} project={project} act={record} type="chapter" />
				) : actBookMode === 'outline' ? (
					<div className="loom-writer-outline">
						{actChapters.map((ch, i) => (
							<OutlineLine
								key={ch.path}
								id={ch.path}
								grip={seqGrip(actChapters, (reordered) => {
									dealOrder(plugin, reordered);
									queueActBookEdit((raw) =>
										reorderBookChaptersInAct(
											raw,
											record.actId,
											reordered.map((r) => r.chapterId)
										)
									);
								})}
								num={i + 1}
								name={ch.name}
								onOpen={(newTab) => view.openEntity(ch.path, newTab)}
							/>
						))}
					</div>
				) : (
					<div className="loom-screenplay loom-scene-pages" ref={actBookPreviewWrapRef}>
						<BookPanel
							open={panel}
							onClose={() => setPanel(null)}
							acts={[record]}
							chaptersOf={() => actChapters}
							scroller={actBookPreviewWrapRef}
							comments={actUnresolvedCommentRowsList}
							alternatives={actUndecidedAltRowsList}
							onJump={jumpToActBookAnnotation}
						/>
						<div className="loom-book-page" data-book-act={record.actId}>
							<ActChapterBlocks
								plugin={plugin}
								bookText={bookText}
								chapters={actChapters}
								names={linkNames}
								linkLabels={linkLabels}
								onOpenLink={openLinkTarget}
								annotations={bookAnnotations}
								onOpenChapter={openThisChapterFromAct}
							/>
						</div>
					</div>
				)}
			</>
		) : null;

	// --- Writer: the scene's own text --------------------------------------------
	/** A focused window onto this scene's stretch of the script. The heading (and
	 *  the hidden id on it) stays owned by the script: the page's title edits it,
	 *  and only the writing beneath it is edited here. */
	const sceneHasOutline = (sceneOutlineTree?.items.length ?? 0) > 0;
	const sceneMode = sceneScriptMode === 'outline' && !sceneHasOutline ? 'write' : sceneScriptMode;
	const sceneEditor = () => {
		if (sceneExcerpt === null) return <div className="loom-none">{t('view.entity.script.sceneNotInScript')}</div>;
		const sceneAnnotationSpans = findAnnotationSpans(sceneExcerpt);
		const sceneMatches = scriptSearchMatches(sceneDraft, sceneAnnotationSpans, scriptNotes, sceneScriptQuery);
		const gotoSceneMatch = (index: number) => {
			if (sceneMatches.length === 0) return;
			const next = ((index % sceneMatches.length) + sceneMatches.length) % sceneMatches.length;
			setSceneScriptMatchIndex(next);
			const m = sceneMatches[next];
			if (m.kind === 'text') {
				setOpenComment(null);
				setHighlightedAnnotationId(null);
				if (sceneMode === 'write') {
					sceneScriptEditorRef.current?.selectRange(m.offset, m.offset + sceneScriptQuery.length);
				} else {
					// Pages mode has no offset-to-page mapping to scroll by (this
					// excerpt isn't laid out against the whole document) — the
					// `<mark>`s render in the same reading order as the TEXT
					// matches, so the Nth text match is the Nth `<mark>` in the
					// DOM (comment/alt matches interleaved before it don't
					// render as a mark at all, so they're excluded from this
					// count); wait a frame for the highlight to actually be in
					// the DOM before finding it. Scrolled manually via scrollTop
					// rather than the mark's own `scrollIntoView`, which scrolls
					// EVERY scrollable ancestor needed to bring it into view —
					// including the whole entity page behind this one small
					// preview box, not just the box.
					const textIndex = sceneMatches.slice(0, next).filter((x) => x.kind === 'text').length;
					window.requestAnimationFrame(() => {
						const container = sceneScriptPagesRef.current;
						const mark = container?.querySelectorAll('mark')[textIndex];
						if (!container || !mark) return;
						scrollIntoContainer(container, mark, 'smooth', 'center');
					});
				}
				return;
			}
			const span = sceneAnnotationSpans.find((s) => s.id === m.id);
			if (!span) return;
			setHighlightedAnnotationId(m.kind === 'altOption' ? m.id : null);
			if (sceneMode === 'write') {
				sceneScriptEditorRef.current?.selectRange(span.contentFrom, span.contentFrom);
				if (m.kind === 'comment') {
					window.requestAnimationFrame(() => {
						const icon = sceneScriptEditorWrapRef.current?.querySelector(
							`[data-loom-annotation-id="${m.id}"]`
						);
						if (icon instanceof HTMLElement) handleOpenComment(m.id, icon.getBoundingClientRect());
					});
				}
			} else {
				window.requestAnimationFrame(() => {
					const container = sceneScriptPagesRef.current;
					const icon = container?.querySelector(`[data-loom-annotation-id="${m.id}"]`);
					if (!container || !(icon instanceof HTMLElement)) return;
					scrollIntoContainer(container, icon, 'smooth');
					if (m.kind === 'comment') handleOpenComment(m.id, icon.getBoundingClientRect());
				});
			}
		};
		/** The page currently at the top of the Pages preview's
		 *  viewport — read on demand from the DOM rather than kept
		 *  as tracked state, since this scene preview (unlike the
		 *  main Script view) has no page-number readout that would
		 *  otherwise need that state anyway. Mirrors the main view's
		 *  scroll-tracking logic exactly (top third of the container
		 *  counts as "current"). */
		const currentScenePage = (): number => {
			const container = sceneScriptPagesRef.current;
			if (!container) return 1;
			const top = container.getBoundingClientRect().top;
			const threshold = top + container.clientHeight / 3;
			let current = 1;
			for (const node of container.querySelectorAll<HTMLElement>('[data-page]')) {
				if (node.getBoundingClientRect().top <= threshold) current = Number(node.dataset.page);
			}
			return current;
		};
		/** Same restore-your-place logic as the main Script view's
		 *  `switchMode`, against this scene's own `sceneBodyPages`
		 *  instead of the whole document's. Leaving Pages scrolls
		 *  immediately ('instant' — no animated jump across the whole
		 *  preview on every toggle, matching the main view's fix for
		 *  the same issue); leaving Script stashes a line for the
		 *  effect above to apply once `FountainField` remounts. */
		/** Outline is a plain swap either direction, same reasoning
		 *  as the Act panel's own `switchActMode`. */
		const switchSceneMode = (next: SceneTab) => {
			if (next === sceneMode) return;
			if (next === 'pages') {
				const topLine =
					sceneMode === 'write' ? sceneScriptEditorRef.current?.getTopLine() : undefined;
				setSceneScriptMode('pages');
				if (topLine !== undefined) {
					const target = scenePageOfLine(topLine);
					window.requestAnimationFrame(() => {
						const container = sceneScriptPagesRef.current;
						const el = container?.querySelector(`[data-page="${target}"]`);
						if (container && el instanceof HTMLElement) {
							scrollIntoContainer(container, el, 'instant');
						}
					});
				}
			} else if (next === 'write' && sceneMode === 'pages') {
				pendingSceneScrollLineRef.current = sceneLineOfPage(currentScenePage());
				setSceneScriptMode('write');
			} else {
				setSceneScriptMode(next);
			}
		};
		/** Same reasoning as the Act panel's own copy of this —
		 *  `findAnnotationSpans(sceneDraft)`, not `sceneExcerpt`, since
		 *  `sceneDraft` (heading stripped) is the EXACT text
		 *  `sceneScriptEditorRef`'s CM6 instance holds, so a span's
		 *  offsets already line up with `selectRange` directly. */
		const sceneUnresolvedCommentRows = unresolvedCommentRows(sceneDraft, scriptNotes.comments);
		const sceneUndecidedAltRows = undecidedAltRows(sceneDraft, scriptNotes.altText);
		const jumpToSceneAnnotation = (span: AnnotationSpan) => {
			setPanel(null);
			if (sceneMode === 'write') {
				sceneScriptEditorRef.current?.selectRange(span.contentFrom, span.contentTo);
			} else {
				pendingSceneSelectRangeRef.current = { from: span.contentFrom, to: span.contentTo };
				switchSceneMode('write');
			}
		};
		/** Same as the Act panel's `clickActTab` (switch first,
		 *  scroll on the next frame — see its comment for why). */
		const clickSceneTab = (next: SceneTab) => {
			switchSceneMode(next);
			window.requestAnimationFrame(() => {
				sceneScriptTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			});
		};
		/** Goes to a line of the SCRIPT (what the contents are numbered by). */
		const goToSceneLine = (line: number) => {
			const excerptLine = line - (sceneNavScene?.line ?? 0);
			if (sceneMode === 'pages') {
				scrollToPrinted(sceneScriptPagesRef.current, sceneBodyPages, excerptLine);
				return;
			}
			const before = sceneDraft.split('\n').slice(0, Math.max(0, excerptLine - sceneBodyLineOffset));
			const offset = before.reduce((sum, l) => sum + l.length + 1, 0);
			sceneScriptEditorRef.current?.selectRange(offset, offset);
		};
		const scenePanel = (
			<WriterPanel
				open={panel}
				onClose={() => setPanel(null)}
				comments={sceneUnresolvedCommentRows}
				alternatives={sceneUndecidedAltRows}
				onJump={jumpToSceneAnnotation}
			>
				{sceneNavTree?.items.map((item) => renderNavTreeItem(item, 1, goToSceneLine))}
			</WriterPanel>
		);
		return (
			<>
				<div className="loom-writer-tabs" ref={sceneScriptTabsRef}>
					<WriterTabs
						value={sceneMode}
						tabs={sceneHasOutline ? SCENE_TABS : BEAT_TABS}
						onPick={clickSceneTab}
						lit={tutLit('beatWrite') === ''}
					/>
					{sceneMode === 'outline' ? null : (
						<>
							<WriterPanelToggles open={panel} onToggle={setPanel} nav={(sceneNavTree?.items.length ?? 0) > 0} />
							<SearchNav
								placeholder={t('view.entity.script.searchThisScene')}
								query={sceneScriptQuery}
								onQuery={(q) => {
									setSceneScriptQuery(q);
									setSceneScriptMatchIndex(0);
								}}
								onEnter={(e) => {
									e.preventDefault();
									gotoSceneMatch(e.shiftKey ? sceneScriptMatchIndex - 1 : sceneScriptMatchIndex + 1);
								}}
								matchCount={sceneMatches.length}
								onPrev={() => gotoSceneMatch(sceneScriptMatchIndex - 1)}
								onNext={() => gotoSceneMatch(sceneScriptMatchIndex + 1)}
							/>
							<MatchStat query={sceneScriptQuery} count={sceneMatches.length} index={sceneScriptMatchIndex} />
						</>
					)}
				</div>
				{tutCue('beatWrite', t('tutorial.sceneWrite'))}
				{sceneMode === 'write' ? (
					<div className="loom-scene-script" ref={sceneScriptEditorWrapRef} data-tutorial-target={tutLit('beatWrite')}>
						{scenePanel}
						<FountainField
							ref={sceneScriptEditorRef}
							value={sceneDraft}
							placeholder={t('view.entity.script.writeScene')}
							onChange={(value, urgent) => {
								if (!project || !record) return;
								writeSceneScript(record.sceneId, project, value, urgent);
							}}
							onBlur={() => {
								// Scroll-position memory — see the identical comment
								// on the Act page's own Script section above.
								const top = sceneScriptEditorRef.current?.getTopLine();
								if (top !== undefined) {
									window.localStorage.setItem(`loom-scene-script-line:${record.path}`, String(top));
								}
								// The buffer already has every keystroke (`onChange`
								// above writes synchronously) — blur just flushes it
								// to disk right away rather than waiting out the
								// idle debounce, a no-op if nothing's pending.
								if (!project) return;
								scheduleFlush(plugin, project);
							}}
							characters={cueNames}
							entityOptions={entityOptions}
							ambientSuggestDismissMs={plugin.settings.ambientLinkSuggestDismissMs}
							onOpenCharacter={(name) => {
								if (!project) return;
								const match = plugin.indexer.byName('character', project.root).get(name.trim().toLowerCase());
								if (match) view.openEntity(match.path);
							}}
							onOpenLocation={() => {
								if (initialSceneLocation) view.openEntity(initialSceneLocation.path);
							}}
							onOpenAct={() => {
								if (sceneActRecord) view.openEntity(sceneActRecord.path);
							}}
							onOpenEntity={(path) => view.openEntity(path)}
							comments={scriptNotes.comments}
							altText={scriptNotes.altText}
							onCreateComment={(id, text) =>
								handleCreateComment(sceneScriptEditorWrapRef, sceneScriptPagesRef, id, text)
							}
							onCreateAlt={handleCreateAlt}
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
							highlightedAnnotationId={highlightedAnnotationId}
							onGeometryChange={() => setSceneScriptGeometryVersion((v) => v + 1)}
							onCreateBranch={handleCreateBranchDraft}
							onPasteBranchGroup={handlePasteBranchGroupInScene}
							branchClipboardAvailable={getBranchClipboard() !== null}
							onCutBranchGroup={handleCutBranchGroupInScene}
							onCopyBranchGroup={handleCopyBranchGroupInScene}
							embeddedBranchCards
							escapeOverflowForTooltips
							onRenameBranchTitle={handleRenameBranchTitle}
							onSetBranchCombo={handleSetBranchCombo}
							onSetBranchRaw={handleSetBranchRaw}
							onDeleteBranch={handleDeleteBranchInScene}
							onAddBranch={(groupId) => void handleAddBranch(groupId)}
							pendingTitleFocusId={pendingBranchTitleFocusId}
							onTitleFocusConsumed={() => setPendingBranchTitleFocusId(null)}
						/>
						<BranchOverlay
							app={plugin.app}
							fieldRef={sceneScriptEditorRef}
							wrapRef={sceneScriptEditorWrapRef}
							text={sceneDraft}
							geometryVersion={sceneScriptGeometryVersion}
							drafts={branchDrafts}
							onDraftField={handleBranchDraftField}
							onDismissDraft={handleDismissBranchDraft}
							onCreateDraft={handleCommitBranchDraft}
						/>
					</div>
				) : sceneMode === 'pages' ? (
					<div className="loom-screenplay loom-scene-pages" ref={sceneScriptPagesRef}>
						{scenePanel}
						<PagesPreviewBody
							pages={sceneBodyPages}
							startPageNumber={null}
							query={sceneScriptQuery}
							rawText={sceneExcerpt}
							comments={scriptNotes.comments}
							altText={scriptNotes.altText}
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
							highlightedAnnotationId={highlightedAnnotationId}
						/>
					</div>
				) : (
					<div className="loom-writer-outline">
						{sceneOutlineTree?.items.map(sceneOutlineLine)}
					</div>
				)}
			</>
		);
	};

	// --- GM event: its status, and what has to be true for it to happen --------
	const isPlannedEvent = isEvent && kindFeatures.eventPlanning;
	const eventStatusField = isPlannedEvent ? (
		<Field label={t('view.entity.event.statusLabel')} lit={tutLit('eventStatus')}>
			{record.eventKind === 'locked' ? (
				<>
					<div className="loom-chips">
						<Tag icon="lock" label={eventStatusLabel('locked')} />
					</div>
					{record.eventLockReasons.length > 0 ? (
						<ul className="loom-lock-reasons">
							{record.eventLockReasons.map((reason, i) => (
								<li key={i}>{lockReasonLabel(reason)}</li>
							))}
						</ul>
					) : null}
				</>
			) : (
				<Tabs
					label={t('view.entity.event.statusLabel')}
					value={record.eventKind === '' ? 'planned' : record.eventKind}
					options={(['planned', 'happened', 'lore'] as const).map((id) => ({ id, label: eventStatusLabel(id) }))}
					onPick={setEventStatus}
				/>
			)}
			<div className="loom-chips">
				<Toggle
					label={t('view.entity.event.improvisedLabel')}
					on={record.improvised}
					onClick={() => setImprovised(!record.improvised)}
				/>
				<InfoIcon text={t('view.entity.event.improvisedTooltip')} />
			</div>
			{tutCue('eventStatus', t('tutorial.eventStatus'))}
		</Field>
	) : null;

	const eventDecisionPointField =
		isPlannedEvent && record.eventKind !== 'lore' ? (
			<Field
				label={t('view.entity.event.decisionPointLabel')}
				info={t('view.entity.event.decisionPointInfo')}
				lit={tutLit('eventDecisionPoint')}
			>
				{anchorPicker(
					currentDecisionPoint,
					setEventDecisionPoint,
					() => setEventDecisionPoint(null),
					t('view.entity.event.pickDecisionPointPlaceholder'),
					byName(decisionPoints),
					'decisionPoint',
					t('view.entity.event.clearDecisionPoint')
				)}
				{tutCue('eventDecisionPoint', t('tutorial.eventDecisionPoint'))}
			</Field>
		) : null;

	/** Rewrites one condition; null drops it, and its box once that's empty. */
	const editCondition = (gi: number, ci: number, to: (c: SpecialCondition) => SpecialCondition | null) =>
		commitSpecialConditions(
			specialConditions
				.map((g, i) => (i !== gi ? g : { conditions: g.conditions.flatMap((c, j) => (j !== ci ? c : (to(c) ?? []))) }))
				.filter((g) => g.conditions.length > 0)
		);
	const eventConditionsField =
		isPlannedEvent && record.eventKind !== 'lore' ? (
			<Field
				label={t('view.entity.event.specialConditionsLabel')}
				info={t('view.entity.event.specialConditionsInfo')}
				lit={tutLit('eventConditions')}
			>
				{specialConditions.map((group, gi) => (
					<Fragment key={gi}>
						{gi > 0 ? <div className="loom-cond-or">{t('view.entity.event.orDivider')}</div> : null}
						<div className="loom-cond-box">
							{group.conditions.map((cond, ci) => {
								const target = cond.target !== '' ? plugin.indexer.resolve(cond.target, record.path) : null;
								const picker = conditionPickerFor(cond.type);
								const drop = () => editCondition(gi, ci, () => null);
								return (
									<div key={ci} className="loom-cond-row">
										<span className="loom-none">{conditionTypeLabel(cond.type)}</span>
										{anchorPicker(
											target,
											(link) => editCondition(gi, ci, (c) => ({ ...c, target: link })),
											drop,
											picker.placeholder,
											byName(picker.list),
											conditionTargetType(cond.type),
											t('view.entity.event.removeCondition')
										)}
										{target ? null : (
											<IconButton icon="x" label={t('view.entity.event.removeCondition')} onClick={drop} />
										)}
									</div>
								);
							})}
							<AddButton
								label={t('view.entity.event.addConditionAction')}
								onClick={(e) =>
									openConditionTypeMenu(e.currentTarget, (type) =>
										commitSpecialConditions(
											specialConditions.map((g, i) =>
												i !== gi ? g : { conditions: [...g.conditions, { type, target: '' }] }
											)
										)
									)
								}
							/>
						</div>
					</Fragment>
				))}
				<AddButton
					label={
						specialConditions.length === 0
							? t('view.entity.event.addConditionAction')
							: t('view.entity.event.addAlternativeSetAction')
					}
					onClick={(e) =>
						openConditionTypeMenu(e.currentTarget, (type) =>
							commitSpecialConditions([...specialConditions, { conditions: [{ type, target: '' }] }])
						)
					}
				/>
				{tutCue('eventConditions', t('tutorial.eventConditions'))}
			</Field>
		) : null;

	// --- Writer: a scene's or chapter's act, and who and what is in it ---------
	const beatAct = record.type === 'scene' ? sceneActRecord : chapterActRecord;
	/** Where the scene would land in the act picked for it. */
	const movePlacement = () => {
		if (!moveTargetAct || !project) return null;
		const siblings = plugin.indexer
			.membersOfAct(moveTargetAct, 'scene')
			.filter((sc) => sc.path !== record.path)
			.sort(bySeq);
		const placeAt = Math.max(0, Math.min(siblings.length, movePlaceAt));
		const display = [...siblings.slice(0, placeAt), record, ...siblings.slice(placeAt)];
		const close = () => {
			setMoveTargetAct(null);
			setMovePlaceAt(0);
		};
		return (
			<div className="loom-card">
				<div className="loom-none">
					{siblings.length === 0
						? t('view.entity.scene.actHasNoScenesYet', { name: moveTargetAct.name })
						: t('view.entity.scene.dragIntoPositionHint', { name: moveTargetAct.name })}
				</div>
				{siblings.length > 0 ? (
					<div className="loom-subloc-list">
						{display.map((sc) => {
							const isSelf = sc.path === record.path;
							return (
								<div key={sc.path} className="loom-move-row" data-seq-row="">
									{isSelf ? (
										<Grip onMove={(_, to) => setMovePlaceAt(to)} />
									) : (
										<span className="loom-grip-static" aria-hidden="true" />
									)}
									<Truncated className={isSelf ? 'loom-move-self' : 'loom-move-name'} text={sc.name} />
								</div>
							);
						})}
					</div>
				) : null}
				<div className="loom-chips">
					{/* Nothing moves in the script before this: a drop that
					    fired at once would leave no chance to readjust. */}
					<button
						className="mod-cta"
						onClick={() =>
							void mutateScriptBufferAndFlush(plugin, project, (raw) =>
								moveSceneToSection(raw, record.sceneId, moveTargetAct.actId, siblings[placeAt]?.sceneId)
							).then(close)
						}
					>
						{t('view.entity.scene.moveTheScene')}
					</button>
					<button onClick={close}>{t('project.common.cancel')}</button>
				</div>
			</div>
		);
	};
	const beatActField =
		isWriterProject && isBeat && project ? (
			<Field label={entityLabel(anchorType)}>
				<div className="loom-chips">
					{beatAct ? (
						<EntityChip plugin={plugin} record={beatAct} onOpen={() => view.openEntity(beatAct.path)} />
					) : null}
					{moveTargetAct ? null : (
						<SearchableSelect
							quiet
							icon={beatAct ? 'arrow-right-left' : undefined}
							placeholder={t(beatAct ? 'view.entity.scene.moveToAnother' : 'project.createEntity.pickAnchor', {
								anchor: anchorLabel,
							})}
							options={plugin.indexer
								.getAll(anchorType, project.root)
								.filter((a) => a.path !== beatAct?.path && a.actId !== '')
								.sort(bySeq)
								.map((a) => ({ value: a.path, label: a.name }))}
							onPick={(path) => {
								const target = plugin.indexer.get(path);
								if (!target) return;
								// Moving it moves the writing itself, so its act and the
								// text can't drift apart.
								if (record.type === 'chapter') {
									void editBookAndSync(plugin, project, (raw) =>
										moveBookChapterToAct(raw, record.chapterId, target.actId)
									);
									return;
								}
								setMoveTargetAct(target);
								setMovePlaceAt(0);
							}}
						/>
					)}
				</div>
				{movePlacement()}
			</Field>
		) : null;
	/** Read from the text itself: its cues, its links and a scene's heading. */
	const beatEntities =
		record.type === 'scene'
			? [
					...(initialSceneLocation ? [initialSceneLocation] : []),
					...sceneMentionedLocationRecords,
					...sceneCastRecords,
					...sceneFactionRecords,
					...sceneItemRecords,
				]
			: [
					...chapterMentionedLocationRecords,
					...chapterCastRecords,
					...chapterFactionRecords,
					...chapterItemRecords,
				];
	const beatEntitiesField =
		isWriterProject && isBeat && beatEntities.length > 0 ? (
			<Field
				label={t(record.type === 'scene' ? 'view.entity.scene.entitiesInScene' : 'view.entity.scene.entitiesInChapter')}
			>
				<div className="loom-chips">
					{beatEntities.map((r) => (
						<EntityChip
							key={r.path}
							plugin={plugin}
							record={r}
							label={r.type === 'location' ? locationLabel(r, plugin) : undefined}
							onOpen={() => view.openEntity(r.path)}
						/>
					))}
				</div>
			</Field>
		) : null;

	// --- Who carries an item, and what a place holds ---------------------------
	const holderFields =
		showsItemHolders && project
			? (
					[
						['character', holderCharacters, 'carriedBy', 'addToCharacterPlaceholder', 'removeFromCharacter'],
						['location', holderLocations, 'foundIn', 'addToLocationPlaceholder', 'removeFromLocation'],
					] as const
				).map(([type, holders, label, placeholder, removeLabel]) => {
					return (
						<Field key={type} label={t(`view.entity.items.${label}`)}>
							{chipRow(holders, {
								onRemove: removeItemFromHolder,
								removeLabel: t(`view.entity.items.${removeLabel}`),
								add: (
									<SearchableSelect
										quiet
										placeholder={t(`view.entity.items.${placeholder}`)}
										options={plugin.indexer
											.getAll(type, project.root)
											.filter((r) => !holders.some((h) => h.path === r.path))
											.map((r) => ({ value: r.path, label: labelOf(r) }))
											.sort((a, b) => a.label.localeCompare(b.label))}
										onPick={(path) => {
											const h = plugin.indexer.get(path);
											if (h) addItemToHolder(h);
										}}
										action={createAction(plugin, type, project, {
											onCreated: (f) => {
												// A fresh holder isn't indexed yet the instant `onCreated`
												// fires: wait for it.
												void waitForMetadataSync(plugin.app, f).then(() => {
													const h = plugin.indexer.resolve(f.basename, project.loomPath);
													if (h) addItemToHolder(h);
												});
											},
										})}
									/>
								),
							})}
						</Field>
					);
				})
			: null;

	/** Read-only: a membership's place is set on the faction's or the
	 *  character's page. */
	const locationFactionsField =
		isLocation && locationFactionRows.length > 0 ? (
			<Field label={entityPlural('faction')}>
				{[...new Map(locationFactionRows.map((r) => [r.faction.path, r.faction])).values()].map((faction) =>
					nested(
						faction,
						locationFactionRows
							.filter((r) => r.faction.path === faction.path)
							.map((r) => (
								<div key={r.character.path} className="loom-chips">
									{plainChip(r.character)}
									{r.role && r.role.toLowerCase() !== 'member' ? <span className="loom-none">{r.role}</span> : null}
								</div>
							))
					)
				)}
			</Field>
		) : null;

	const sublocationsField =
		isLocation && project ? (
			<Field
				label={t('view.entity.location.sublocations')}
				count={sublocations.length}
				lit={tutLit('locationSublocations')}
			>
				{sublocations.length > 0 ? (
					<div className="loom-subloc-list">
						{sublocations.map((s) => (
							<div key={s.path} className="loom-chip-row" data-seq-row="">
								{seqGrip(sublocations, writeSublocationOrder)}
								<EntityChip
									plugin={plugin}
									record={s}
									onOpen={() => view.openEntity(s.path)}
									onRemove={() => detachSublocation(s)}
									removeLabel={t('view.entity.location.detachSublocation')}
								/>
							</div>
						))}
					</div>
				) : null}
				<AddButton
					label={t('project.createEntity.newSublocationTitle')}
					onClick={() =>
						new CreateEntityModal(plugin, 'location', project, {
							parentLocation: record,
							// Added at the end of the order, and this page stays open.
							onCreated: (created) =>
								writeFm((fm) => {
									setLoomKey(fm, FM.sublocationOrder, [
										...sublocations.map((s) => `[[${linkTargetOf(s)}]]`),
										`[[${created.basename}]]`,
									]);
								}),
						}).open()
					}
				/>
				{tutCue('locationSublocations', t('tutorial.locationSublocations'))}
			</Field>
		) : null;

	/** Writer: the scenes set here, in the script's order. The scene's heading
	 *  is what puts it here, so there's nothing to add or remove. */
	const locationScenesSection =
		isLocation && scriptMode && locationScenes.length + inheritedSceneGroups.length > 0 ? (
			<Section title={entityPlural('scene')} count={locationScenes.length}>
				{locationScenes.length > 0 ? <div className="loom-chips">{locationScenes.map(plainChip)}</div> : null}
				{inheritedSceneGroups.length > 0 ? (
					<Field label={t('view.entity.location.scenesInSublocations')}>
						{inheritedSceneGroups.map((g) =>
							nested(g.holder, <div className="loom-chips">{g.scenes.map(plainChip)}</div>)
						)}
					</Field>
				) : null}
			</Section>
		) : null;

	const regionLocationsSection =
		isRegion && project ? (
			<Section title={entityPlural('location')} count={regionLocations.length}>
				{chipRow(regionLocations, {
					onRemove: removeRegionLocation,
					removeLabel: t('view.entity.location.removeFromRegion'),
					add: (
						<SearchableSelect
							quiet
							placeholder={t('view.entity.location.addLocationPlaceholder')}
							options={plugin.indexer
								.getAll('location', project.root)
								// Main locations only: a sublocation is in its parent's region.
								.filter((l) => l.parentLocation === null && !regionLocations.some((m) => m.path === l.path))
								.map((l) => ({ value: linkTargetOf(l), label: l.name }))
								.sort((a, b) => a.label.localeCompare(b.label))}
							action={createAction(plugin, 'location', project, {
								onCreated: (created) => addRegionLocation(created.basename),
							})}
							onPick={addRegionLocation}
						/>
					),
				})}
			</Section>
		) : null;

	// --- Decision Point: its session, and the events it's between --------------
	const decisionPointSessionField =
		isDecisionPoint && project ? (
			<Field label={t('view.entity.decisionPoint.sessionLabel')}>
				{anchorPicker(
					currentDpSession,
					setDecisionPointSession,
					() => setDecisionPointSession(null),
					t('view.entity.decisionPoint.pickSessionPlaceholder'),
					sessionsNewestFirst,
					anchorType,
					t('view.entity.decisionPoint.clearSession')
				)}
			</Field>
		) : null;
	const decisionPointEventsSection =
		isDecisionPoint && project ? (
			<Section title={entityPlural('event')} count={decisionPointEvents.length}>
				{chipRow(decisionPointEvents, {
					onRemove: removeDecisionPointEvent,
					removeLabel: t('view.entity.decisionPoint.removeFromDecisionPoint'),
					add: (
						<SearchableSelect
							quiet
							placeholder={t('view.entity.decisionPoint.addEventPlaceholder')}
							options={plugin.indexer
								.getAll('event', project.root)
								.filter((e) => !decisionPointEvents.some((m) => m.path === e.path))
								.map((e) => ({ value: linkTargetOf(e), label: e.name }))
								.sort((a, b) => a.label.localeCompare(b.label))}
							action={createAction(plugin, 'event', project, {
								onCreated: (created) => addDecisionPointEvent(created.basename),
							})}
							onPick={addDecisionPointEvent}
						/>
					),
				})}
			</Section>
		) : null;

	// --- The page: what it's for first, what describes it beside that, and what
	// --- it's connected to below ------------------------------------------------
	const writing =
		record.type === 'scene'
			? sceneEditor()
			: record.type === 'chapter'
				? chapterEditor()
				: record.type === 'act'
					? scriptMode
						? actScript()
						: actBook()
					: null;
	return (
		<div className="loom-entity-row">
			<TutorialSpotlight plugin={plugin} project={project} />
			{project ? <NavRail navigator={view} project={project} active={record.type} tutorialPage={tutorialPageNow} /> : null}
			<div className="loom-entity">
				<div
					className={cx('loom-page', writing !== null && 'loom-page-wide')}
					style={{ '--thread': plugin.settings.nodeColors[record.type] } as CSSProperties}
				>
					{header}
					{titleBlock}
					<div className="loom-cols">
						<div className="loom-page-top">
							{writing ? <div className="loom-sec">{writing}</div> : notesSection}
							{objectivesSection}
							{membersSection}
							{regionLocationsSection}
						</div>
						<aside className="loom-page-side">
							{eventStatusField}
							{eventDecisionPointField}
							{eventConditionsField}
							{beatActField}
							{beatEntitiesField}
							{displayTitleField}
							{decisionPointSessionField}
							{lifecycleField}
							{deathField}
							{copyFields}
							{questFields}
							{parentField}
							{regionField}
							{tagsField}
							{factionsField}
							{locationFactionsField}
							{holderFields}
							{ownCopyField}
							{itemsField}
							{sublocationsField}
							{attendanceField}
							{questsSection}
							{writing ? notesSection : null}
						</aside>
						<div className="loom-page-rest">
							{locationScenesSection}
							{decisionPointEventsSection}
							{eventsSection}
							{sessionEventsSection}
							{ownNotesSection}
							{graphSection}
							{project ? (
								<Connections
									key={record.path}
									view={view}
									project={project}
									record={record}
									linking={linking}
									lit={tutLit('locationRelationships')}
								/>
							) : null}
							{tutCue('locationRelationships', t('tutorial.locationRelationships'))}
						</div>
					</div>
				</div>
			</div>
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
			{bookAnnotations.openComment ? (
				<CommentPopover
					anchorRect={bookAnnotations.openComment.rect}
					entries={bookAnnotations.comments[bookAnnotations.openComment.id] ?? []}
					onSaveEntry={(index, text) =>
						bookAnnotations.handleSaveCommentEntry(bookAnnotations.openComment!.id, index, text)
					}
					onToggleResolvedEntry={(index) =>
						bookAnnotations.handleToggleCommentResolved(bookAnnotations.openComment!.id, index)
					}
					onDeleteEntry={(index) => bookAnnotations.handleDeleteCommentEntry(bookAnnotations.openComment!.id, index)}
					onAddEntry={(text) => bookAnnotations.handleAddCommentReply(bookAnnotations.openComment!.id, text)}
					onClose={bookAnnotations.handleCloseComment}
				/>
			) : null}
		</div>
	);
}
