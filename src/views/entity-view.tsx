import { Menu, Notice, TFile, ViewStateResult } from 'obsidian';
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
	type SessionNoteDecl,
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
	setLink,
} from '../project';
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
import { extractLinkpath, linkTargetOf, memberEntryLinkpath, parseLinkList, type ProjectDef } from '../indexer';
import { evaluateEvent, recheckLocks, resolveFresh, waitForMetadataSync } from '../gm-lock';
import { cascadeDecisionPointSession, decisionPointEventsOf, reconcileSessionBeforeLink } from '../gm-decision-point';
import {
	appendLoomList,
	clearFmKeys,
	editLoomList,
	editLoomEntry,
	involveInFirstNote,
	newNoteEntry,
	setLoomKey,
	writeFmAt,
} from '../fm';
import { MiniGraph } from './mini-graph';
import { useIndexVersion, usePersistedChoice } from './hooks';
import {
	PagesPreviewBody,
	buildNavTree,
	actScriptText,
	pushActTitles,
	renderNavTreeItem,
	liveAltTextInScript,
	replaceAltContentInScript,
	sceneName,
	settleScript,
	stripAnnotationMarkerInScript,
	type NavItem,
	type NavNode,
	openSceneAtLine,
	renameEntity,
} from './script-view';
import {
	changedElsewhere,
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
	bookChangedElsewhere,
	useBookText,
} from './book-view';
import { FindBox, openWhenDrawn, printedHits, printedNote, showPrinted, textHits, useChapterFind } from './find';
import {
	chapterBookText,
	moveBookChapterToAct,
	parseBook,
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
	firstInText,
	moveSceneToSection,
	reorderScenesInSection,
	replaceSceneBody,
	joinLocationSub,
	setSceneHeadingParts,
	headingPrefixes,
	headingPrefixForKey,
	type AnnotationSpan,
	branchEndLine,
	nextTopSectionLine,
	parseFountain,
	reorderBranchGroup,
	sceneBodyLineOffset as computeSceneBodyLineOffset,
	sceneEndLine,
	sceneScriptText,
	type ParsedScript,
} from '../fountain';
import { pageOfLine, pageRange, pdfPages } from '../pdf';
import { features, projectRoleType, projectTypes, questAnchorType, roleOf, isInvolvableType } from '../project-kind';
import { TutorialPage, TutorialStep, advanceTutorial, currentTutorialStep, tutorialPageOf } from '../tutorial';
import type LoomLoomPlugin from '../main';
import { LocaleKey, article, t, tn } from '../i18n';
import { entityLabel, entityPlural } from '../types';
import { Connections, type Linking, NoteText, SavedText } from './connections';
import {
	EVENT_KIND_ICONS,
	attendancePcs,
	entityMenu,
	makeSublocation,
	setParentLocation,
	setSessionDate,
	toggleAttendance,
	toggleTag,
} from './entity-menu';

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

/** Session-graph sections left open, by file path — survives page re-opens
 *  within the session (not persisted to disk). */
const openSessionGraphs = new Set<string>();

/** What a scene, a chapter and an act can be looked at as. */
type BeatTab = 'write' | 'pages';
type SceneTab = BeatTab | 'outline';
type ActTab = 'pages' | 'outline';
const BEAT_TABS: readonly BeatTab[] = ['write', 'pages'];
const SCENE_TABS: readonly SceneTab[] = ['write', 'pages', 'outline'];
const ACT_TABS: readonly ActTab[] = ['pages', 'outline'];

/** Owner path of the session page's not-yet-saved event row. */
const DRAFT_EVENT_PATH = 'loom:draft-event';

/** A note of an event, and its place among the event's notes. */
interface LocNoteEntry extends SessionNoteDecl {
	owner: EntityRecord;
	idx: number;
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
	/** The project's book, for a Chapter or Act page. Null for every other type. */
	const bookText = useBookText(plugin, project);
	/** Comments/alternative-text for the Book — shared by the Chapter and Act
	 *  (Prose) sections below via `useBookAnnotations` (book-view.tsx), same
	 *  hook `BookView` itself uses, so an id resolves identically wherever
	 *  it's opened from. */
	const bookAnnotations = useBookAnnotations(plugin, project);
	/** Keeps a name from being saved twice at once (Enter, then the blur it causes). Up
	 *  here, above the early return: a hook below it would only run on some draws. */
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
	/** Search and the panels' jumps on a chapter's page and on a book act's. */
	const chapterFind = useChapterFind(view.contentEl, bookAnnotations.handleOpenComment);
	/** Switches the tab and scrolls the row of tabs into view. */
	const chapterTabsRef = useRef<HTMLDivElement | null>(null);
	const clickChapterTab = (next: BeatTab) => {
		setChapterEditorMode(next);
		window.requestAnimationFrame(() => {
			chapterTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	};
	const chapterEditorRef = useRef<MarkdownFieldHandle | null>(null);
	/** The character offset to land on once the chapter's Write field is mounted.
	 *  Seeded from `loom-chapter-script-line:<path>`, which `openThisChapter` (book-
	 *  view.tsx) writes before coming here. */
	const pendingChapterScrollLineRef = useRef<number | null>(
		(() => {
			if (!record) return null;
			const saved = window.localStorage.getItem(`loom-chapter-script-line:${record.path}`);
			const n = saved ? Number(saved) : NaN;
			return Number.isFinite(n) && n >= 0 ? n : null;
		})()
	);
	/** Which tab the prose Act page shows, Pages or Outline. Apart from
	 *  `actScriptMode`, the same for a script's act: a writer project has either a
	 *  script or a book. */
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
		handleCommentMarked,
		handleCloseComment,
		handleSaveCommentEntry,
		handleToggleCommentResolved,
		handleDeleteCommentEntry,
		handleAddCommentReply,
		handleCreateAlt,
		handleCycleAlt,
		handleAltUndone,
		handleOpenAltMenu,
	} = useAnnotationHandlers(plugin, project, {
		liveAltText: (id) => (project ? liveAltTextInScript(project, id) : null),
		replaceAlt: (id, text) => applyAltContentChange(id, text),
		stripMarkers: (id) => applyRemoveMarkers(id),
	});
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
		id: string
	) => {
		handleCommentMarked(id);
		window.requestAnimationFrame(() => {
			const icon =
				wrapRef.current?.querySelector(`[data-loom-annotation-id="${id}"]`) ??
				pagesRefArg.current?.querySelector(`[data-loom-annotation-id="${id}"]`);
			if (icon?.instanceOf(HTMLElement)) handleOpenComment(id, icon.getBoundingClientRect());
		});
	};
	/** Saves what the scene's live field holds. Changing alternatives works through the
	 *  field's ref without ever giving it the focus, so nothing would save on blur and
	 *  the change would be gone after a reload. Only for a scene: an act has no field,
	 *  and its changes are written to the script's text directly
	 *  (`applyAltContentChange`, `applyRemoveMarkers`). */
	const commitFieldEdit = (fieldRef: { current: FountainFieldHandle | null }) => {
		if (!project || !record || record.type !== 'scene') return;
		const fresh = fieldRef.current?.getValue();
		if (fresh === undefined) return;
		mutateScriptBuffer(plugin, project, (raw) => replaceSceneBody(raw, record.sceneId, fresh), true);
		scheduleFlush(plugin, project);
	};
	/** How every alternative is changed: through the scene's live field while it's
	 *  mounted (`sceneScriptEditorRef`, its Write tab), else in the script's text
	 *  (`replaceAltContentInScript`, script-view.tsx) for an act's page and a scene's
	 *  Pages and Outline. */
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
		mutateScriptBuffer(plugin, proj, (raw) => replaceSceneBody(raw, sceneId, value), true);
		scheduleFlush(plugin, proj, urgent ? undefined : { debounceMs: 600 });
	};
	/** Which tab the scene page shows: Write, Pages or Outline. Remembered per note in
	 *  `localStorage`, apart from the Script's own choice. */
	const [sceneScriptMode, setSceneScriptMode] = usePersistedChoice(
		record ? `loom-scene-script-mode:${record.path}` : null,
		SCENE_TABS,
		'write'
	);
	const [sceneScriptQuery, setSceneScriptQuery] = useState('');
	const sceneScriptEditorRef = useRef<FountainFieldHandle | null>(null);
	/** The Write tab's box (`.loom-scene-script`). A comment's icon is looked up in
	 *  here, since other tabs of Obsidian can have editors open too. */
	const sceneScriptEditorWrapRef = useRef<HTMLDivElement | null>(null);
	const sceneScriptPagesRef = useRef<HTMLDivElement | null>(null);
	/** Scrolled into view on every tab click, so a switch always lands the section
	 *  where it can be worked in. */
	const sceneScriptTabsRef = useRef<HTMLDivElement | null>(null);
	/** The line to land on once the scene's Write field is mounted. Seeded from `loom-
	 *  scene-script-line:<path>`, written when the field loses the focus and by "Open
	 *  this scene". */
	const pendingSceneScrollLineRef = useRef<number | null>(
		(() => {
			if (!record) return null;
			const saved = window.localStorage.getItem(`loom-scene-script-line:${record.path}`);
			const n = saved ? Number(saved) : NaN;
			return Number.isFinite(n) && n >= 0 ? n : null;
		})()
	);
	/** Which tab a script's act page shows, Pages or Outline, remembered per note like
	 *  `sceneScriptMode`. */
	const [actScriptMode, setActScriptMode] = usePersistedChoice(
		record ? `loom-act-script-mode:${record.path}` : null,
		ACT_TABS,
		'pages'
	);
	const [actScriptQuery, setActScriptQuery] = useState('');
	const actScriptPagesRef = useRef<HTMLDivElement | null>(null);
	/** The page the act's Pages are on, counted from 1. */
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
			if (!icon?.instanceOf(HTMLElement)) {
				setOpenComment(null);
				return;
			}
			// An icon can be scrolled out of its box and still be in the DOM: a
			// popover following it there would cover the tabs.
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

	// Like the scene effect above, for the place "Open this chapter" has left in
	// `pendingChapterScrollLineRef`.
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


	// What's typed in a one-line field, saved when it's left. It follows the
	// note, which can be indexed a moment after its page opens and can change
	// somewhere else.
	const [name, setName] = useState(record?.name ?? '');
	useEffect(() => setName(record?.name ?? ''), [record?.name]);
	const [date, setDate] = useState(record?.date?.raw ?? '');
	useEffect(() => setDate(record?.date?.raw ?? ''), [record?.date?.raw]);
	/** Acts: the title emitted into the exported script. */
	const [displayTitle, setDisplayTitle] = useState(record?.displayTitle ?? '');
	useEffect(() => setDisplayTitle(record?.displayTitle ?? ''), [record?.displayTitle]);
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

	/** Opens a wikilink target from the markdown fields: loom entities get
	 *  their entity page, anything else Obsidian's normal link opening. */
	const openLinkTarget = (target: string, newTab = false) => {
		if (!record) return;
		openEntityLink(plugin, view, record.path, target, newTab);
	};

	/** "Open this chapter" on the act's Pages. */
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
	 *  Player/GM (Session). See `questMoment` below. */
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
	/** Rows of the chapter's Comments and Alternatives panel, from this chapter's text
	 *  only. */
	const chapterUnresolvedCommentRowsList =
		chapterExcerpt !== null ? unresolvedCommentRows(chapterExcerpt, bookAnnotations.comments) : [];
	const chapterUndecidedAltRowsList =
		chapterExcerpt !== null ? undecidedAltRows(chapterExcerpt, bookAnnotations.altText) : [];
	const jumpToChapterAnnotation = (span: AnnotationSpan) => {
		setPanel(null);
		chapterFind.jump(bookText, [record.chapterId], span.id);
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
	/** This scene's Contents: the sections and branches inside it, from the same
	 *  `buildNavTree` as the Script's, bounded to its lines. */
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
	/** Keeps the place when switching between Write and Pages. Write holds the scene
	 *  without its heading (`sceneDraft`), Pages the whole excerpt, and the blank lines
	 *  between heading and text vary, so the difference in lines is worked out from the
	 *  text. */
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
	 *  — its block is `[section.line, branchEndLine)`. */
	const sceneOutlinePageRange = (node: NavNode): string => {
		if (!sceneExcerptParsed) return '—';
		const section = sceneExcerptParsed.sections.find((s) => s.line === node.line);
		if (!section) return '—';
		return pageRange(sceneBodyPages, section.line, branchEndLine(sceneExcerptParsed, section));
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
	const actChapterIds = actChapters.map((ch) => ch.chapterId);
	const jumpToActBookAnnotation = (span: AnnotationSpan) => {
		setPanel(null);
		chapterFind.jump(bookText, actChapterIds, span.id);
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

	const writeFm = (apply: (fm: Record<string, unknown>) => void) => void writeFmAt(plugin.app, record.path, apply);
	/** Edits a list in the frontmatter of any note, as it's stored: what this
	 *  page doesn't show of it stays. */
	const editFmList = (path: string, key: string, apply: (arr: unknown[]) => unknown[] | void) =>
		void writeFmAt(plugin.app, path, (fm) => editLoomList(fm, key, apply));
	/** Edits one entry of a list of session notes or objectives. */
	const editEntry = (
		path: string,
		key: string,
		textKey: 'text' | 'name',
		idx: number,
		apply: (entry: Record<string, unknown>) => void
	) => void writeFmAt(plugin.app, path, (fm) => editLoomEntry(fm, key, textKey, idx, apply));
	const removeEntry = (path: string, key: string, idx: number) =>
		editFmList(path, key, (arr) => {
			arr.splice(idx, 1);
		});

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
	 * Scene page: commits Location and Sublocation together, since changing one can
	 * mean moving the other under a new parent.
	 *
	 * They work like the linked place's Name field: editing the text renames that
	 * place. With nothing linked yet, a known name links that place and an unknown one
	 * makes a new one.
	 *
	 * A rename asks first (`resolveOrRename`), because other scenes may use the same
	 * place. Cancelling puts the fields back and drops the whole commit, so the two
	 * never end up half applied.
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
					await setParentLocation(plugin, project, currentSub, linkTargetOf(mainRecord));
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
	/** What a quest is received and ends in; a link to anything else doesn't count. */
	const questMoment = questAnchorType(project?.config);
	const questAnchorsSorted = (project ? plugin.indexer.getAll(questMoment, project.root) : [])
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
	/** The ✕ on its parent's Sublocations list or on its own "Sublocation of" chip. */
	const releaseSublocation = (s: EntityRecord) => {
		if (project) void setParentLocation(plugin, project, s, null);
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
			// A location just made via this field's own "New …" action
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
	const recheck = (path: string) => void recheckLocks(plugin.app, plugin.indexer, path);
	/** `writeFm` for what a lock can depend on. */
	const writeFmAndRecheck = (apply: (fm: Record<string, unknown>) => void) =>
		void writeFmAt(plugin.app, record.path, apply).then((saved) => saved && recheck(record.path));
	const setEventDecisionPoint = (target: string | null) => {
		void (async () => {
			if (target === null) {
				writeFmAndRecheck((fm) => clearFmKeys(fm, 'loomdecisionpoint', 'decisionpoint'));
				return;
			}
			// Same fast-path-then-wait resolve as `addDecisionPointEvent` — a
			// Decision Point just made via this field's own "New …"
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
			writeFmAndRecheck((fm) => setLoomKey(fm, FM.decisionPoint, `[[${target}]]`));
		})();
	};
	// Decision Point page: its own session — a direct link, not a full
	// `sessionNotes` array (see `FM.decisionPointSession`'s doc comment).
	// Changing it cascades onto every member event's own session.
	const currentDpSession =
		record.decisionPointSession !== null ? plugin.indexer.resolve(record.decisionPointSession, record.path) : null;
	const setDecisionPointSession = (target: string | null) =>
		void cascadeDecisionPointSession(plugin.app, plugin.indexer, record, target);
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
			const link = `[[${linkTargetOf(record)}]]`;
			if (!(await writeFmAt(plugin.app, rec.path, (fm) => setLoomKey(fm, FM.decisionPoint, link)))) return;
			writeDecisionPointOrder([...decisionPointEvents, rec]);
			recheck(rec.path);
		})();
	};
	/** Removes an event from this decision point (clears its `decisionPoint`). */
	const removeDecisionPointEvent = (e: EntityRecord) => {
		void (async () => {
			if (!(await writeFmAt(plugin.app, e.path, (fm) => clearFmKeys(fm, 'loomdecisionpoint', 'decisionpoint')))) return;
			writeDecisionPointOrder(decisionPointEvents.filter((o) => o.path !== e.path));
			recheck(e.path);
		})();
	};

	// Events (GM projects): status pill + Improvised tick. The pill only ever
	// writes `planned`/`happened`/`lore` directly — `locked` is written solely
	// by the lock-recompute pass (`recomputeEventLocks`, gm-lock.ts), never
	// picked here.
	const setEventStatus = (kind: EventKind) => writeFmAndRecheck((fm) => setLoomKey(fm, FM.eventKind, kind));
	const setImprovised = (v: boolean) => {
		writeFm((fm) => setLoomKey(fm, FM.improvised, v));
	};
	const commitSpecialConditions = (next: SpecialConditionGroup[]) => {
		plugin.indexer.patchRecord(record.path, { specialConditions: next });
		// The event's own new lock state is written along with the edit, so that
		// taking a condition out unlocks it at once. The recheck is for the events
		// that depend on this one. A `happened` or `lore` event is never touched,
		// as in `recomputeEventLocks`.
		const settled = record.eventKind === 'happened' || record.eventKind === 'lore';
		const result =
			!settled && project && kindFeatures.eventPlanning
				? evaluateEvent({ ...record, specialConditions: next }, plugin.indexer, project.root)
				: null;
		writeFmAndRecheck((fm) => {
			setLoomKey(
				fm,
				FM.specialConditions,
				next.map((g) => ({
					conditions: g.conditions.map((c) => ({ type: c.type, target: c.target === '' ? '' : `[[${c.target}]]` })),
				}))
			);
			if (result) {
				setLoomKey(fm, FM.eventKind, result.eventKind);
				setLoomKey(fm, FM.eventLockReasons, result.reasons);
			}
		});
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

	/** "Sublocation of" candidates: every other location (sublocations
	 *  included — the whole child hierarchy moves along), minus this location's
	 *  own descendants so a cycle can't be built. */
	const parentCandidates = isLocation
		? projectLocations
				.filter((l) => l.path !== record.path && !descendsFromThis(l))
				.sort((a, b) => a.name.localeCompare(b.name))
		: [];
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
						.map((n, idx) => ({ ...n, owner, idx }))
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
		const setItem = (holder: string, item: string, on: boolean) => void setLink(plugin, holder, FM.items, item, on);
		const addItemLink = (item: string) => setItem(record.path, item, true);
		/** Gives `owner` a copy of `item` of their own, in its place among what
		 *  they carry, and opens it. A copy of a copy is of the original. */
		const makeItemCopy = async (item: EntityRecord, owner: EntityRecord) => {
			if (!project) return;
			const original = item.itemOrigin ? plugin.indexer.resolve(item.itemOrigin, item.path) ?? item : item;
			try {
				const copy = await createItemCopy(plugin, project, original, owner);
				const link = `[[${copy.basename}]]`;
				const saved = await writeFmAt(
					plugin.app,
					owner.path,
					(fm) =>
						editLoomList(fm, FM.items, (arr) => {
							const isItem = (x: unknown) =>
								typeof x === 'string' && plugin.indexer.resolve(extractLinkpath(x) ?? '', owner.path)?.path === item.path;
							return arr.some(isItem) ? arr.map((x) => (isItem(x) ? link : x)) : [...arr, link];
						}),
					t('view.entity.items.copyCreateFailed')
				);
				if (!saved) return;
				recheck(owner.path);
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
			void writeFmAt(
				plugin.app,
				event.path,
				(fm) => involveInFirstNote(fm, key, `[[${linkTargetOf(record)}]]`),
				t('view.entity.events.addFailed')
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
	/** Edits one note of an event, or the event being named on a session's page. */
	const editNote = (en: LocNoteEntry, apply: (note: Record<string, unknown>) => void) => {
		if (en.owner.path !== DRAFT_EVENT_PATH) {
			editEntry(en.owner.path, FM.sessionNotes, 'text', en.idx, apply);
			return;
		}
		setDraftNote((n) => {
			if (!n) return n;
			const note = structuredClone(n);
			apply(note);
			return note;
		});
	};

	// --- loomSeq drag-reorder (session-page events + quests) ------------------
	// Order lives in each entity's `loomSeq`, shared with the timeline.
	const writeRecordSeq = (path: string, seq: number) => {
		plugin.indexer.patchRecord(path, { seq });
		void writeFmAt(plugin.app, path, (fm) => setLoomKey(fm, FM.seq, seq), t('view.entity.common.orderSaveFailed'));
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
					if (project) void mutateScriptBufferAndFlush(plugin, project, (raw) => reorderBranchGroup(raw, ids));
				}}
			/>
		);
		return (
			<div key={`choice-${item.line}`}>
				<OutlineLine icon="git-branch" name={item.name} end={tn('view.entity.script.branchCount', branches.length)} />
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
						.map((n, idx) => ({ ...n, owner, idx }))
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
									notInvolved: [],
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
	) =>
		editNote(en, (note) => {
			const cur = note[key];
			const next = apply(Array.isArray(cur) ? cur : []);
			if (dropIfEmpty && next.length === 0) delete note[key];
			else note[key] = next;
		});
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
				await writeFmAt(
					plugin.app,
					file.path,
					(fm) => appendLoomList(fm, FM.sessionNotes, newNoteEntry(`[[${linkTargetOf(record)}]]`, note)),
					t('view.entity.events.addFailed')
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
	const setAlive = (alive: boolean) =>
		writeFmAndRecheck((fm) => {
			setLoomKey(fm, FM.alive, alive);
			if (alive) clearDeathKey(fm);
		});
	const setDeathSession = (target: string | null) =>
		writeFmAndRecheck((fm) => {
			if (target === null) clearDeathKey(fm);
			else setLoomKey(fm, FM.deathSession, `[[${target}]]`);
		});
	/** Away from the party: inactive PCs are skipped by new virtual-Group picks
	 *  (existing group snapshots keep them — history stays as it was). */
	const setActive = (active: boolean) => writeFmAndRecheck((fm) => setLoomKey(fm, FM.active, active));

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
				(target) => {
					if (project) void makeSublocation(plugin, project, record, target);
				},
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
									void toggleTag(plugin, c, PC_TAG);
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
						<Toggle key={tag} label={tagLabel(tag)} on={record.loomTags.includes(tag)} onClick={() => void toggleTag(plugin, record, tag)} />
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
					record.type === questMoment ? (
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
	const questAnchorLabel = entityLabel(questMoment).toLowerCase();
	const questSessionPicker = (current: EntityRecord | null, key: 'questReceived' | 'questOutcomeSession') =>
		anchorPicker(
			current?.type === questMoment ? current : null,
			(name) => setQuestSession(key, name),
			() => setQuestSession(key, null),
			t('project.createEntity.pickAnchor', { article: article(questAnchorLabel), anchor: questAnchorLabel }),
			questAnchorsSorted,
			questMoment
		);
	const setQuestGiver = (target: string, on: boolean) => void setLink(plugin, record.path, FM.questGiver, target, on);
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
						onRemove: (c) => setQuestGiver(linkTargetOf(c), false),
						removeLabel: t('view.entity.quests.removeQuestGiver'),
						add: (
							<SearchableSelect
								quiet
								placeholder={t('project.createEntity.addQuestGiver')}
								options={byName(characters)
									.filter((c) => !questGiverRecords.some((g) => g.path === c.path))
									.map((c) => ({ value: linkTargetOf(c), label: c.name }))}
								onPick={(target) => setQuestGiver(target, true)}
								action={createAction(plugin, 'character', project, {
									onCreated: (created) => setQuestGiver(created.basename, true),
								})}
							/>
						),
					})}
				</Field>
				<Field label={t('project.createEntity.reward')} className="loom-quiet-text">
					<SavedText
						linking={linking}
						exclude={selfTarget}
						placeholder={t('view.entity.quests.rewardPlaceholder')}
						stored={record.reward}
						onSave={(v) => writeFm((fm) => setLoomKey(fm, FM.reward, v))}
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
						if (el && scroller?.instanceOf(HTMLElement)) scrollIntoContainer(scroller, el, 'smooth');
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
		const rows = record.objectives.map((o, idx) => ({ o, idx }));
		const active = rows.filter((r) => r.o.finishedSession === null);
		const resolved = rows.filter((r) => r.o.finishedSession !== null);
		const change = (idx: number, apply: (entry: Record<string, unknown>) => void) =>
			editEntry(record.path, FM.objectives, 'name', idx, apply);
		const reorder = (next: typeof rows) => {
			plugin.indexer.patchRecord(record.path, { objectives: next.map((r) => r.o) });
			editFmList(record.path, FM.objectives, (arr) => [...next.map((r) => arr[r.idx]), ...arr.slice(next.length)]);
		};
		const row = ({ o, idx }: (typeof rows)[number]) => {
			const done = o.finishedSession !== null;
			const finished = done ? plugin.indexer.resolve(o.finishedSession ?? '', record.path) : null;
			return (
				<div key={idx} className="loom-obj-row" data-seq-row="">
					{done ? (
						<Icon name="circle-check" />
					) : (
						// Kept as the active ones in their order, then the finished ones.
						<Grip onMove={(from, to) => reorder([...moveItem(active, from, to), ...resolved])} />
					)}
					<div className="loom-obj-name loom-quiet-text">
						<SavedText
							linking={linking}
							exclude={selfTarget}
							placeholder={t('view.entity.quests.objectivePlaceholder')}
							stored={o.name}
							onSave={(name) => change(idx, (entry) => (entry.name = name))}
						/>
					</div>
					{anchorPicker(
						finished?.type === questMoment ? finished : null,
						(session) => change(idx, (entry) => (entry.finishedOn = `[[${session}]]`)),
						() => change(idx, (entry) => delete entry.finishedOn),
						// "in" a scene, "on" a session's day.
						t(isWriterProject ? 'view.entity.quests.finishedIn' : 'view.entity.quests.finishedOn'),
						questAnchorsSorted,
						questMoment,
						undefined,
						'circle-check'
					)}
					<IconButton
						icon="x"
						label={t('view.entity.quests.removeObjective')}
						onClick={() => removeEntry(record.path, FM.objectives, idx)}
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
						onClick={() => editFmList(record.path, FM.objectives, (arr) => [...arr, { name: '' }])}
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
			key={role}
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
							onRemove={() => setItem(record.path, linkTargetOf(item), false)}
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
	/** Who and what a note's text names besides those already in it, to add with
	 *  a click: a place to Where when nothing's there yet, everything else to
	 *  Involved. Only where events are written: on a character's page it would be
	 *  a row about others under every one of their events. */
	const namedToo = (en: LocNoteEntry) => {
		const { owner } = en;
		if (!project || owner.path === DRAFT_EVENT_PATH || !(isSession || isEvent)) return null;
		const places = plugin.indexer.resolveAll(en.places, owner.path);
		const known = new Set(
			[
				...plugin.indexer.resolveAll([...en.involved, ...en.group], owner.path),
				...places.flatMap((p) => [p, ...plugin.indexer.locationAncestors(p)]),
			].map((r) => r.path)
		);
		const named = plugin.indexer
			.namedIn(en.text, owner.path, project.root)
			.filter((r) => !known.has(r.path) && !en.notInvolved.includes(r.name));
		if (named.length === 0) return null;
		return (
			<div className="loom-chips">
				{named.map((r) => (
					<AddButton
						key={r.path}
						label={r.type === 'location' ? locationLabel(r, plugin) : r.name}
						note={r.path}
						onClick={(e) => {
							// The next one has slid under the pointer by the second click of a double click.
							if (e.detail > 1) return;
							const write = r.type === 'location' && en.places.length === 0 ? writeEntryPlaces : writeEntryInvolved;
							write(en, (list) => [...list, `[[${linkTargetOf(r)}]]`]);
						}}
					/>
				))}
				<IconButton
					icon="x"
					label={t('view.entity.events.leaveOut')}
					onClick={() => editNote(en, (note) => (note.notInvolved = [...en.notInvolved, ...named.map((r) => r.name)]))}
				/>
			</div>
		);
	};
	const whoAndWhere = (who: ReactNode, where: ReactNode, named: ReactNode) => (
		<dl className="loom-facts">
			<dt>{t('view.entity.events.involved')}</dt>
			<dd>{who}</dd>
			<dt>{t('view.entity.events.where')}</dt>
			<dd>{where}</dd>
			{named ? (
				<>
					<dt>{t('view.entity.events.named')}</dt>
					<dd>{named}</dd>
				</>
			) : null}
		</dl>
	);
	const confirmRemoval = (title: LocaleKey, detail: string, remove: () => void) =>
		new ConfirmModal(plugin.app, t(title), detail, remove, t('common.remove')).open();
	/** Takes the event off this page: unpinned from the session, or without this
	 *  page's own entity. The event itself stays. */
	const removeFromPage = (en: LocNoteEntry) => {
		if (isSession) {
			confirmRemoval('view.entity.events.removeFromSessionTitle', t('view.entity.events.removeFromSessionDetail'), () =>
				editNote(en, (note) => (note.session = ''))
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
				editNote(en, (note) => {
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
	/** What a note says, and who and where it was. */
	const noteFields = (en: LocNoteEntry) => {
		const { owner } = en;
		return (
			<>
				<div className="loom-quiet-text">
					<SavedText
						linking={linking}
						exclude={selfTarget}
						placeholder={t('view.entity.events.textPlaceholder')}
						stored={en.text}
						onSave={(text) => editNote(en, (note) => (note.text = text))}
					/>
				</div>
				{whoAndWhere(
					involvedChips({
						filterKey: owner.path + String(en.idx),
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
					),
					namedToo(en)
				)}
			</>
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
						<Tag icon={EVENT_KIND_ICONS[owner.eventKind]} label={eventStatusLabel(owner.eventKind)} />
					) : null}
					{draft ? (
						<IconButton icon="x" label={t('project.common.cancel')} onClick={() => setDraftNote(null)} />
					) : (
						<MoreButton menu={menu} />
					)}
				</div>
				{noteFields(en)}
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
		const rows = record.sessionNotes
			.map((note, idx) => {
				const session = note.session !== null ? plugin.indexer.resolve(note.session, record.path) : null;
				return { en: { ...note, owner: record, idx }, session, at: session?.date?.sortKey ?? null };
			})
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
							onClick={() => editFmList(record.path, FM.sessionNotes, (arr) => [...arr, newNoteEntry('')])}
						/>
						{rows.length > 1 ? orderButton : null}
					</>
				}
			>
				{rows.map(({ en, session }) => {
					const remove = () => removeEntry(record.path, FM.sessionNotes, en.idx);
					return (
						<div key={en.idx} className="loom-card loom-event">
							<div className="loom-card-head">
								{anchorPicker(
									session && roleOf(session.type) === 'anchor' ? session : null,
									(name) => editNote(en, (note) => (note.session = `[[${name}]]`)),
									() => editNote(en, (note) => (note.session = '')),
									t('view.entity.sessionNotes.pickSession'),
									// A session has one note at most.
									sessionsNewestFirst.filter((s) => !rows.some((r) => r.en !== en && r.session?.path === s.path)),
									anchorType
								)}
								<div className="loom-shell-spacer" />
								<IconButton
									icon="trash-2"
									danger
									label={t('view.entity.sessionNotes.deleteNote')}
									onClick={() => {
										if (en.text.trim() === '') remove();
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
							{noteFields(en)}
						</div>
					);
				})}
				{rows.length === 0 ? <div className="loom-none">{t('view.entity.events.noNotes')}</div> : null}
			</Section>
		);
	})();

	const chapterPanel = (
		<WriterPanel
			open={panel}
			onClose={() => setPanel(null)}
			comments={chapterUnresolvedCommentRowsList}
			alternatives={chapterUndecidedAltRowsList}
			onJump={jumpToChapterAnnotation}
		/>
	);
	const chapterHits = chapterFind.hits(
		bookText,
		[record.chapterId],
		bookAnnotations.scriptNotes,
		chapterSearchQuery,
		linkLabels
	);
	const chapterField = (handle: MarkdownFieldHandle | null) => {
		chapterEditorRef.current = handle;
		chapterFind.field(record.chapterId)(handle);
	};
	/** Headings typed into a text make scenes, acts and chapters of their own once it's
	 *  left, and what follows them goes from this page: says where it went. */
	const announceNewPages = (names: string[]) => {
		if (names.length > 0) new Notice(tn('view.entity.script.newPages', names.length, { names: names.join(', ') }));
	};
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
				<FindBox
					placeholder={t('view.entity.script.searchThisChapter')}
					query={chapterSearchQuery}
					onQuery={setChapterSearchQuery}
					count={() => chapterHits.length}
					onGo={(i, open) => chapterFind.show(i === null ? null : chapterHits[i], open)}
				/>
			</div>
			{tutCue('beatWrite', t('tutorial.chapterWrite'))}
			{chapterExcerpt === null ? (
				<div className="loom-none">{t('view.entity.script.chapterNotInBook')}</div>
			) : chapterEditorMode === 'write' ? (
				<div className="loom-scene-script" data-tutorial-target={tutLit('beatWrite')}>
					{chapterPanel}
					<MarkdownField
						{...linking}
						ref={chapterField}
						value={chapterExcerpt}
						elsewhere={project ? bookChangedElsewhere(project) : 0}
						placeholder={t('view.entity.script.writeChapter')}
						ambientExcludeTarget={selfTarget}
						onChange={(v) => {
							if (!project) return;
							void editBookAndSync(plugin, project, (raw) => replaceBookChapterBody(raw, record.chapterId, v), true);
						}}
						onBlur={(left) => {
							if (!project || !left) return;
							let typed: string[] = [];
							void editBookAndSync(plugin, project, (raw) => {
								const { acts, chapters } = parseBook(raw);
								typed = [...acts, ...chapters].filter((h) => h.loomId === null).map((h) => h.title);
								return raw;
							}).then(() => announceNewPages(typed));
						}}
						comments={bookAnnotations.comments}
						altText={bookAnnotations.altText}
						whole={bookText}
						onCreateComment={bookAnnotations.handleCommentMarked}
						onCreateAlt={bookAnnotations.handleCreateAlt}
						onOpenComment={bookAnnotations.handleOpenComment}
						onCycleAlt={bookAnnotations.handleCycleAlt}
						onOpenAltMenu={bookAnnotations.handleOpenAltMenu}
						onAltUndone={bookAnnotations.handleAltUndone}
						annotationGutter
					/>
				</div>
			) : (
				<div className="loom-screenplay loom-scene-pages">
					{chapterPanel}
					<div className="loom-book-page">
						<MarkdownField
							{...linking}
							ref={chapterField}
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
		/** The Comments and Alternatives panels' rows, from this act's text without its
		 *  heading. */
		const actUnresolvedCommentRows = unresolvedCommentRows(actDraft, scriptNotes.comments);
		const actUndecidedAltRows = undecidedAltRows(actDraft, scriptNotes.altText);
		const jumpToActAnnotation = (span: AnnotationSpan) => {
			setPanel(null);
			setOpenComment(null);
			const pages = actScriptPagesRef.current;
			showPrinted(pages, printedNote(pages, span.id), handleOpenComment);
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
		/** Switches the tab and scrolls the section into view, also when that tab is
		 *  already open. The scrolling waits a frame for the new tab to be laid out:
		 *  measured against the old, usually longer content, the browser would clamp
		 *  the page back up once it shrinks. */
		const clickActTab = (next: ActTab) => {
			setActScriptMode(next);
			window.requestAnimationFrame(() => {
				actScriptTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			});
		};
		/** Right-click "Open this scene" on the act's Pages. `line` counts from the
		 *  start of this act's excerpt, so it's turned into a line of the whole script
		 *  first. */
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
							<FindBox
								placeholder={t('view.entity.script.searchThisAct')}
								query={actScriptQuery}
								onQuery={setActScriptQuery}
								count={() => printedHits(actScriptPagesRef.current, scriptNotes, actScriptQuery).length}
								onGo={(i, open) => {
									setOpenComment(null);
									const pages = actScriptPagesRef.current;
									const hit = i === null ? null : printedHits(pages, scriptNotes, actScriptQuery)[i];
									showPrinted(pages, hit ?? null, open ? handleOpenComment : undefined);
								}}
							/>
							<div className="loom-shell-spacer" />
							{actScenes.length > 0 && actBodyPages.length > 0 ? (
								<PageNav
									current={Math.min(actPage, actBodyPages.length)}
									count={actBodyPages.length}
									onGo={(target) => {
										setActPage(target);
										const container = actScriptPagesRef.current;
										const el = container?.querySelector(`[data-page="${target}"]`);
										if (container && el?.instanceOf(HTMLElement)) scrollIntoContainer(container, el, 'smooth');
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
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
							onOpenScene={openThisSceneFromAct}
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

	const actBookHits = chapterFind.hits(bookText, actChapterIds, bookAnnotations.scriptNotes, actBookQuery, linkLabels);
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
							<FindBox
								placeholder={t('view.entity.script.searchThisAct')}
								query={actBookQuery}
								onQuery={setActBookQuery}
								count={() => actBookHits.length}
								onGo={(i, open) => chapterFind.show(i === null ? null : actBookHits[i], open)}
							/>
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
								field={chapterFind.field}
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
		const sceneHits = textHits(sceneDraft, scriptNotes, sceneScriptQuery);
		const scenePrintedHits = () => printedHits(sceneScriptPagesRef.current, scriptNotes, sceneScriptQuery);
		const gotoSceneHit = (i: number | null, open: boolean) => {
			setOpenComment(null);
			const onComment = open ? handleOpenComment : undefined;
			if (sceneMode === 'pages') {
				showPrinted(sceneScriptPagesRef.current, (i === null ? null : scenePrintedHits()[i]) ?? null, onComment);
				return;
			}
			const hit = i === null ? null : sceneHits[i];
			sceneScriptEditorRef.current?.showHit(hit);
			openWhenDrawn(view.contentEl, hit?.comment, onComment);
		};
		/** The page at the top of the scene's Pages (whatever reaches the top third of
		 *  the box), read from the DOM when asked. */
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
		/** Switches the tab and keeps the place, counted in this scene's own pages.
		 *  Leaving Pages scrolls at once ('instant'); leaving Write notes a line for
		 *  the effect above to go to once the field is back. */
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
						if (container && el?.instanceOf(HTMLElement)) {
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
							<FindBox
								placeholder={t('view.entity.script.searchThisScene')}
								query={sceneScriptQuery}
								onQuery={setSceneScriptQuery}
								count={() => (sceneMode === 'pages' ? scenePrintedHits() : sceneHits).length}
								onGo={gotoSceneHit}
							/>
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
							elsewhere={project ? changedElsewhere(project) : 0}
							placeholder={t('view.entity.script.writeScene')}
							onChange={(value, urgent) => {
								if (!project || !record) return;
								writeSceneScript(record.sceneId, project, value, urgent);
							}}
							onBlur={(left) => {
								const top = sceneScriptEditorRef.current?.getTopLine();
								if (top !== undefined) {
									window.localStorage.setItem(`loom-scene-script-line:${record.path}`, String(top));
								}
								if (!project) return;
								// Every key is in the buffer already; this puts it on disk now.
								if (!left) return scheduleFlush(plugin, project);
								const { scenes = [], sections = [] } = sceneExcerptParsed ?? {};
								announceNewPages([
									...scenes.filter((sc) => sc.loomId === null).map(sceneName),
									...sections.filter((sec) => sec.level === 1 && sec.loomId === null).map((sec) => sec.text),
								]);
								void settleScript(plugin, project);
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
							onCreateComment={(id) => handleCreateComment(sceneScriptEditorWrapRef, sceneScriptPagesRef, id)}
							onCreateAlt={handleCreateAlt}
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
							onAltUndone={handleAltUndone}
							script={scriptText}
							embeddedBranchCards
							escapeOverflowForTooltips
							confirmDeleteBranch={() =>
								confirmDialog(
									t('view.script.branch.deleteBranchConfirmTitle'),
									t('view.script.branch.deleteBranchConfirmDetail'),
									t('view.script.branch.deleteBranchConfirmButton')
								)
							}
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
							onOpenComment={handleOpenComment}
							onCycleAlt={handleCycleAlt}
							onOpenAltMenu={handleOpenAltMenu}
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
	const { specialConditions } = record;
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
								moveSceneToSection(
									raw,
									record.sceneId,
									moveTargetAct.actId,
									firstInText(raw, siblings.slice(placeAt).map((sc) => sc.sceneId))
								)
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
								article: article(anchorLabel),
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
								onRemove: (h) => setItem(h.path, selfTarget, false),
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
											if (h) setItem(h.path, selfTarget, true);
										}}
										action={createAction(plugin, type, project, {
											onCreated: (f) => {
												// A fresh holder isn't indexed yet the instant `onCreated`
												// fires: wait for it.
												void waitForMetadataSync(plugin.app, f).then(() => {
													const h = plugin.indexer.resolve(f.basename, project.loomPath);
													if (h) setItem(h.path, selfTarget, true);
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
			<TutorialSpotlight project={project} />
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
