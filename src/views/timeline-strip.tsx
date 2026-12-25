import { Menu, Notice } from 'obsidian';
import {
	CSSProperties,
	MouseEvent as ReactMouseEvent,
	PointerEvent as ReactPointerEvent,
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ENTITY_META, EntityRecord, EntityType, FM, TimelineDef, entityLabel, newEntityTitle, bySeq } from '../types';
import { moveSceneToSection, reorderScenesInSection } from '../fountain';
import { moveBookChapterToAct, reorderBookChaptersInAct } from '../prose';
import { editScriptAndSync, entityBacking } from './script-view';
import { editBookAndSync } from './book-view';
import { projectRoleType, roleOf } from '../project-kind';
import { WorldColumn, WorldDate, buildColumns, buildWorld, sameDateOrder, storyCalendar } from '../columns';
import { dateKey, dateSpot, isSettled, spotBetween, storeSpot } from '../story-date';
import { ProjectDef, extractLinkpath, linkTargetOf } from '../indexer';
import { editLoomList, newNoteEntry, withoutRelationships, writeFmAt } from '../fm';
import { ConfirmModal, CreateEntityModal, CreateEntityOptions, RecordSuggestModal } from '../project';
import { LoomNavigator } from './react-view';
import { AddButton, Icon, Truncated, cx, dealOrder, scrollAtEdges, usePickUp } from './common';
import { EVENT_KIND_ICONS } from './entity-menu';
import { CalendarModal, openStoryDate, storyDateLabel, writeStoryDate } from './story-date-field';
import { notesPreview, recordLabel } from '../display';
import { useIndexVersion } from './hooks';
import { t } from '../i18n';

/** Longest description shown in the hover tooltip, in words. */
const TOOLTIP_MAX_WORDS = 30;

/** What the strip shows: the order things are told in (sessions or acts), or
 *  the order they happened in. */
export type TimelineMode = 'told' | 'world';

/** "Not placed" panel state, remembered across re-mounts within the session.
 *  Until it's opened or closed by hand, it's out while something waits in it. */
let unplacedOpen: boolean | null = null;
let unplacedWidth = 170;
const UNPLACED_MIN = 120;
const UNPLACED_MAX = 400;

/** Drop zones: the side panel, a session or act (its path), a date of the
 *  World timeline (`date:` + its key), or the space before the date at an
 *  index (`gap:` + the index). A date being dragged goes by its zone too. */
const PANEL = 'unplaced';
const DATE = 'date:';
const GAP = 'gap:';

/** One column of the strip: a session or act, or a date of the World timeline. */
interface StripColumn {
	/** Its drop zone. */
	key: string;
	anchor?: EntityRecord;
	date?: WorldColumn;
	bubbles: EntityRecord[];
}

/** The place picked by hand for a date, if any. */
const handPlace = (date: WorldDate): number | null =>
	date.records.find((r) => r.storyPos !== null)?.storyPos ?? null;

/** Fallback slide distance when a list has too few bubbles to measure. */
const DEFAULT_SLOT = 32;
/** CSS geometry of `.loom-col-events`, in unzoomed px (scaled by `zoom` when
 *  estimating positions for columns with too few bubbles to measure). */
const RAIL_INSET = 12; // padding-left: bubble edge → nesting rail
const EVENTS_INDENT = 36; // margin-left(24) + padding-left(12): column edge → bubble
const COL_GAP = 6; // .loom-col gap: header bottom → events top
const EVENTS_GAP = 6; // .loom-col-events gap: between event bubbles

function truncateWords(text: string, max: number): string {
	const words = text.split(/\s+/).filter((w) => w !== '');
	return words.length <= max ? text : words.slice(0, max).join(' ') + ' …';
}

interface TooltipState {
	record: EntityRecord;
	/** Full display label — the tooltip header when the strip cut it off. */
	label: string;
	x: number;
	y: number;
	/** Rendered above the chip when there's no room below it. */
	above: boolean;
	/** Portal target — the chip's own document (supports tabs). */
	body: HTMLElement;
}

/** A pointer drag in progress (state drives the live transforms). */
interface LiveDrag {
	/** The dragged note's path, or a dragged date's zone. */
	path: string;
	/** Zone of the list the bubble came from; null for one outside any
	 *  reorderable list. */
	originKey: string | null;
	originIndex: number;
	dx: number;
	dy: number;
	/** Drop zone under the cursor, if any. */
	overKey: string | null;
	/** Insertion slot in the hovered list (dragged bubble excluded). */
	insertIndex: number;
	/** Slide distance of the hovered list. */
	slot: number;
	/** Slide distance of the origin list (gap closing). */
	originSlot: number;
	/** Viewport spot where the bubble would land — the ghost preview; null
	 *  between two dates, where a line shows it. */
	ghost: { x: number; y: number; width: number } | null;
}

/** What a bubble shows; a GM's locked event shows its lock. */
const bubbleFace = (record: EntityRecord, label: string) => (
	<>
		<Icon name={isLocked(record) ? EVENT_KIND_ICONS.locked : ENTITY_META[record.type].icon} />
		<span className="loom-chip-text">{label}</span>
	</>
);
const isLocked = (record: EntityRecord): boolean => record.type === 'event' && record.eventKind === 'locked';
const bubbleClass = (record: EntityRecord, more?: string): string =>
	cx('loom-chip loom-bubble', isLocked(record) && 'loom-bubble-locked', more);
/** A chip's colour goes by its type. */
const chipColor = (navigator: LoomNavigator, record: EntityRecord): CSSProperties =>
	isLocked(record) ? {} : ({ '--chip': navigator.plugin.settings.nodeColors[record.type] } as CSSProperties);

function Bubble({
	record,
	label,
	navigator,
	setTooltip,
	suppressTooltip,
	className,
	style,
	onDragDown,
}: {
	record: EntityRecord;
	label: string;
	navigator: LoomNavigator;
	setTooltip: (t: TooltipState | null) => void;
	suppressTooltip: boolean;
	className?: string;
	style?: CSSProperties;
	onDragDown?: (e: ReactPointerEvent<HTMLButtonElement>) => void;
}) {
	return (
		<button
			className={cx('clickable-icon', bubbleClass(record, className))}
			style={{ ...chipColor(navigator, record), ...style }}
			data-bubble-path={record.path}
			onPointerDown={onDragDown}
			onClick={() => navigator.openEntity(record.path)}
			onAuxClick={(e) => {
				// Middle click opens the node in a new tab.
				if (e.button === 1) {
					e.preventDefault();
					navigator.openEntity(record.path, true);
				}
			}}
			onMouseEnter={(e) => {
				if (suppressTooltip) return;
				const el = e.currentTarget;
				const rect = el.getBoundingClientRect();
				// Flip above the chip when a below-tooltip would leave the window
				// (the drawer sits at the bottom of the screen).
				const above = rect.bottom + 200 > el.win.innerHeight;
				setTooltip({
					record,
					label,
					x: rect.left + rect.width / 2,
					y: above ? rect.top : rect.bottom,
					above,
					body: el.doc.body,
				});
			}}
			onMouseLeave={() => setTooltip(null)}
		>
			{bubbleFace(record, label)}
		</button>
	);
}

/** The tutorial ghosts' mouse pointer (graph and timeline hints). */
export function GhostCursor() {
	return (
		<svg className="loom-graph-ghost-cursor" viewBox="0 0 24 24">
			<path d="M5 3 L5 19 L9 15 L12 21 L14.5 20 L11.5 14 L17 14 Z" />
		</svg>
	);
}

/** The tutorial's looping hint over a column's first bubble: a cursor
 *  presses it and carries it into the next column. Pure CSS keyframes. */
function TimelineGhost() {
	return (
		<div className="loom-timeline-ghost" aria-hidden="true">
			<div className="loom-timeline-ghost-bubble" />
			<div className="loom-graph-ghost-pointer loom-timeline-ghost-pointer">
				<GhostCursor />
			</div>
		</div>
	);
}

/**
 * The chronological strip — the timeline drawer's whole body.
 *
 * Its columns are the sessions or acts in the order they're told, with their
 * events or scenes beneath; or, on the World timeline (`mode`), the dates of
 * the story's world from past to future, with Now holding the sessions or acts.
 *
 * Layout: [Not placed panel][vertical toggle bar][scrolling strip], all full
 * height. The panel slides out of the strip's left edge exactly like the
 * timeline drawer slides out of the workspace bottom — the bar is the toggle
 * (chevron), its edge strip resizes the panel.
 *
 * Bubbles drag with the pointer (no native DnD): inside their own list the
 * bubble rides a vertical rail stuck to the cursor while siblings slide out of
 * the way in real time; leaving the list frees both axes. Dropping an event on
 * a session column pins it there, on the panel unpins it. On the World
 * timeline a drop gives a note that date, or a place between two dates, and
 * the dates themselves drag between each other. Left-button drag on empty
 * space pans within the scroll bounds; plain wheel scrolls vertically,
 * Ctrl+wheel horizontally; right-click opens the create menu.
 */
// Memoized: the graph re-renders on every drag/spring frame, but the timeline's
// props (navigator, project, def, zoom) don't change then, so this subtree is
// skipped.
export const TimelineStrip = memo(function TimelineStrip({
	navigator,
	project,
	def,
	mode = 'told',
	zoom = 1,
	onBeatMoved,
	moveDemo = false,
}: {
	navigator: LoomNavigator;
	project: ProjectDef;
	/** Which notes the told order holds; the World timeline holds them all. */
	def: TimelineDef | null;
	mode?: TimelineMode;
	/** Camera scale for the whole strip (< 1 zooms out to fit more). */
	zoom?: number;
	/** Called once a dragged event/scene/chapter actually lands somewhere new. */
	onBeatMoved?: () => void;
	/** The tutorial's looping hint: a ghost cursor carrying the first bubble
	 *  into the next column, until the user presses a bubble. */
	moveDemo?: boolean;
}) {
	const plugin = navigator.plugin;
	const indexer = plugin.indexer;
	const version = useIndexVersion(indexer);
	// Sessions/Events here, Acts/Scenes in a writer project — the strip
	// itself is the same either way.
	const anchorType = projectRoleType(project.config, 'anchor');
	const beatType = projectRoleType(project.config, 'beat');
	const anchorLabel = entityLabel(anchorType).toLowerCase();
	const beatLabel = entityLabel(beatType).toLowerCase();
	const [tooltip, setTooltip] = useState<TooltipState | null>(null);
	const [openChoice, setOpenChoice] = useState(unplacedOpen);
	const [panelWidth, setPanelWidthState] = useState(unplacedWidth);
	const setPanelWidth = (w: number) => {
		unplacedWidth = w;
		setPanelWidthState(w);
	};
	const [panelResizing, setPanelResizing] = useState(false);
	const resizeRef = useRef<{ id: number; x: number; w: number } | null>(null);
	/** Left-button pan over empty strip space; scrollLeft/Top clamp for free. */
	const panRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);

	// --- Pointer drag state --------------------------------------------------
	const [drag, setDrag] = useState<LiveDrag | null>(null);
	/** Mirror of the latest computed drag, immune to state-update lag. */
	const dragRef = useRef<LiveDrag | null>(null);
	const pressRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		/** The pointer now. */
		x: number;
		y: number;
		active: boolean;
		path: string;
		originKey: string | null;
		originIndex: number;
		/** Per-list geometry snapshotted at drag start (measuring live rects would
		 *  chase the sliding bubbles): a uniform slot grid — `areaTop` is slot 0's
		 *  top (the topmost bubble incl. the hidden dragged one, or just below an
		 *  empty column's header), `slot` the row pitch, `left` the bubble x,
		 *  `otherCount` the non-dragged bubbles in the list. Every list but the
		 *  side panel's follows the strip's scroll, last seen at `scroll`. */
		snapshot: Map<string, { areaTop: number; left: number; slot: number; otherCount: number }>;
		scroll: { x: number; y: number };
		/** Dragged bubble's own size + start position (viewport coords) so a
		 *  portalled copy can ride the cursor above every clip/stack context. */
		ghostWidth: number;
		ghostHeight: number;
		startLeft: number;
		startTop: number;
		body: HTMLElement;
	} | null>(null);
	const dragRafRef = useRef(0);
	const splitRef = useRef<HTMLDivElement>(null);
	const pickUp = usePickUp(splitRef);

	const world = useMemo(() => buildWorld(indexer, project), [indexer, version, project]);
	/** The strip's columns, and the events waiting in the side panel. */
	const { columns, unplaced } = useMemo((): { columns: StripColumn[]; unplaced: EntityRecord[] } => {
		if (mode === 'world') {
			return {
				columns: world.columns.map((date) => ({ key: DATE + date.key, date, bubbles: date.records })),
				unplaced: world.undated,
			};
		}
		const all = buildColumns(indexer, def, project.root);
		// What happened before the story and is told nowhere is background: only
		// the World timeline shows it, like a writer's events, never in the text.
		const past = new Set(world.columns.filter((c) => c.spot.pos < 0).flatMap((c) => c.records.map((r) => r.path)));
		const told = (list: EntityRecord[]) => list.filter((r) => r.type === beatType).sort(bySeq);
		return {
			columns: all
				.filter((c) => c.anchor.type === anchorType)
				.map((c) => ({ key: c.anchor.path, anchor: c.anchor, bubbles: told(c.events) })),
			unplaced: told(all.map((c) => c.anchor)).filter((r) => !past.has(r.path)),
		};
		// A reorder rewrites loomSeq, bumping the index version → re-sorts here.
	}, [indexer, version, def, project, mode, world, anchorType, beatType]);

	const listByKey = (key: string): EntityRecord[] =>
		key === PANEL ? unplaced : columns.find((c) => c.key === key)?.bubbles ?? [];

	/** Distinct sessions an event is connected to (its current columns). */
	const sessionsOf = (event: EntityRecord): EntityRecord[] => {
		const seen = new Set<string>();
		return indexer
			.getConnections(event.path)
			.filter((c) => c.record.type === anchorType)
			.filter((c) => (seen.has(c.record.path) ? false : (seen.add(c.record.path), true)))
			.map((c) => c.record);
	};

	/** Frontmatter write with the strip's own failure Notice. */
	const writeFm = (path: string, key: string, mutate: (fm: Record<string, unknown>) => void) => {
		writeFmAt(plugin.app, path, mutate).catch((e) => {
			console.error(`Loom Loom: failed to update ${key}`, e);
			new Notice(t('timeline.saveChangeFailed'));
		});
	};
	const editList = (path: string, key: string, apply: (arr: unknown[]) => unknown[] | void) =>
		writeFm(path, key, (fm) => editLoomList(fm, key, apply));

	/**
	 * Rewrites every frontmatter binding between the event and its current
	 * sessions to point at `to` (null = the panel: unpin): session-note pins retarget in place (their text survives), event-side
	 * relationships retarget or drop, session-side relationships move to the
	 * new session's note. A plain [[link]] in body text can't be moved — it
	 * gets a Notice instead.
	 */
	const performMove = (event: EntityRecord, from: EntityRecord[], to: EntityRecord | null) => {
		const fromPaths = new Set(from.map((s) => s.path));
		const pointsAtFrom = (linkpath: string | null): boolean => {
			if (linkpath === null) return false;
			const hit = indexer.resolve(linkpath, event.path);
			return hit !== null && hit !== undefined && fromPaths.has(hit.path);
		};
		const toLink = to ? `[[${linkTargetOf(to)}]]` : '';

		const noteHits = event.sessionNotes.filter((n) => pointsAtFrom(n.session)).length;
		const relHits = event.relationships.filter((r) => pointsAtFrom(r.linkpath)).length;
		const sessionSide = from
			.map((session) => ({
				session,
				rels: session.relationships.filter(
					(r) => indexer.resolve(r.linkpath, session.path)?.path === event.path
				),
			}))
			.filter((e) => e.rels.length > 0);

		if (noteHits > 0) {
			editList(event.path, FM.sessionNotes, (arr) => {
				for (const item of arr) {
					if (typeof item !== 'object' || item === null) continue;
					const note = item as { session?: unknown };
					if (typeof note.session === 'string' && pointsAtFrom(extractLinkpath(note.session))) {
						note.session = toLink;
					}
				}
			});
		}
		if (relHits > 0) {
			editList(event.path, FM.relationships, (arr) =>
				arr.flatMap((item) => {
					if (typeof item !== 'object' || item === null) return [item];
					const rel = item as { target?: unknown };
					if (typeof rel.target === 'string' && pointsAtFrom(extractLinkpath(rel.target))) {
						if (to === null) return []; // unpinned: the typed edge goes
						return [{ ...item, target: toLink }];
					}
					return [item];
				})
			);
		}
		for (const { session, rels } of sessionSide) {
			editList(session.path, FM.relationships, (arr) =>
				withoutRelationships(arr, (target) => {
					const lp = extractLinkpath(target);
					return lp !== null && indexer.resolve(lp, session.path)?.path === event.path;
				})
			);
			if (to !== null) {
				editList(to.path, FM.relationships, (arr) => [
					...arr,
					...rels.map((r) => ({ type: r.type, target: `[[${linkTargetOf(event)}]]` })),
				]);
			}
		}
		// Nothing bound it on the event side and no session-side edge moved
		// (e.g. dragged out of the panel): pin it with a fresh session note.
		if (to !== null && noteHits === 0 && relHits === 0 && sessionSide.length === 0) {
			editList(event.path, FM.sessionNotes, (arr) => {
				arr.push(newNoteEntry(toLink));
			});
		}
		// Body [[links]] to an old session still count as connections and keep
		// the event in that column — they can only be edited in the note text.
		const bodyBound = from.length > 0 && noteHits === 0 && relHits === 0 && sessionSide.length === 0;
		if (bodyBound) {
			new Notice(t('timeline.sessionLinkedInNote', { name: event.name }));
		}
	};

	/**
	 * Writer projects: a scene or chapter is its stretch of the script/book,
	 * and its act is wherever that text sits — so it moves by moving the text
	 * (the sync then updates its note), never by rewriting its links.
	 * `insertIndex` is its slot among the act's other beats.
	 */
	const moveInText = (beat: EntityRecord, act: EntityRecord, insertIndex: number) => {
		const before = listByKey(act.path).filter((r) => r.path !== beat.path)[insertIndex];
		if (entityBacking(project, beat) === 'script') {
			void editScriptAndSync(plugin, project, (raw) =>
				moveSceneToSection(raw, beat.sceneId, act.actId, before?.sceneId)
			);
		} else {
			void editBookAndSync(plugin, project, (raw) =>
				moveBookChapterToAct(raw, beat.chapterId, act.actId, before?.chapterId)
			);
		}
	};

	/** A list with `record` at `index` among its other notes. */
	const withAt = (key: string, record: EntityRecord, index: number): EntityRecord[] => {
		const next = listByKey(key).filter((r) => r.path !== record.path);
		next.splice(Math.max(0, index), 0, record);
		return next;
	};

	/** Asks before a drag changes something, unless asking is off. */
	const confirmMove = (type: EntityType, message: string, apply: () => void) => {
		if (!plugin.settings.confirmTimelineMove) {
			apply();
			return;
		}
		new ConfirmModal(
			plugin.app,
			t('timeline.moveEventTitle', { beat: entityLabel(type).toLowerCase() }),
			message,
			apply,
			t('timeline.moveButton'),
			undefined,
			false
		).open();
	};

	const handleDropPath = (path: string, to: EntityRecord | null, insertIndex = Number.POSITIVE_INFINITY) => {
		const event = indexer.get(path);
		if (!event || roleOf(event.type) !== 'beat') return;
		const from = sessionsOf(event);
		if (to !== null && from.some((s) => s.path === to.path)) return;
		if (to === null && from.length === 0) return;
		const inText = entityBacking(project, event) !== null;
		// A scene/chapter always sits in some act's text.
		if (inText && to === null) return;
		const apply = () => {
			if (inText && to !== null) moveInText(event, to, insertIndex);
			else {
				performMove(event, from, to);
				dealOrder(plugin, withAt(to?.path ?? PANEL, event, insertIndex));
			}
			onBeatMoved?.();
		};
		if (to === null || from.length === 0) {
			apply();
			return;
		}
		const names = { name: event.name, from: from.map((s) => recordLabel(s, project)).join(', ') };
		confirmMove(event.type, t('timeline.moveEventMessage', { ...names, to: recordLabel(to, project) }), apply);
	};

	/** The place before the date at `index` of the World timeline, as a note
	 *  stores it. */
	const placeBefore = (index: number): number =>
		storeSpot(
			spotBetween(world.columns[index - 1]?.spot ?? null, world.columns[index]?.spot ?? null),
			storyCalendar(indexer, project)
		);

	/** What dropping `record` on a zone of the World timeline writes to which
	 *  notes; null = it stays as it is. */
	const worldDrop = (
		record: EntityRecord,
		zone: string
	): { records: EntityRecord[]; date: string; pos: number | null } | null => {
		const text = record.storyDate;
		const at = world.columns.findIndex((c) => c.records.includes(record));
		const own: WorldDate | undefined = world.columns[at] ?? world.unread.find((d) => d.records.includes(record));
		const sharing = own?.records.filter((r) => dateKey(r.storyDate) === dateKey(text)) ?? [];
		const read = dateSpot(text, storyCalendar(indexer, project));
		if (zone === PANEL) {
			if (at < 0) return null;
			return { records: [record], date: read === null && sharing.length === 1 ? text : '', pos: null };
		}
		// A date that can't tell its place comes along to the one picked for it.
		const vague = text !== '' && (read === null || !isSettled(read));
		const place = (pos: number) =>
			vague && (at < 0 || sharing.length === 1)
				? { records: sharing, date: text, pos }
				: { records: [record], date: '', pos };
		if (zone.startsWith(GAP)) {
			const before = Number(zone.slice(GAP.length));
			// Beside its own date, with nothing else on it: the same place.
			if (own?.key && own.records.length === 1 && (before === at || before === at + 1)) return null;
			return place(placeBefore(before));
		}
		const to = columns.find((c) => c.key === zone)?.date;
		if (!to || to === own) return null;
		if (to.date !== '') return { records: [record], date: to.date, pos: handPlace(to) };
		// A session or act with no date is at Now by itself.
		if (to.key === '' && !vague && roleOf(record.type) === 'anchor') return { records: [record], date: '', pos: null };
		return place(to.key === '' ? 0 : handPlace(to) ?? 0);
	};

	const dropInWorld = (record: EntityRecord, zone: string, insertIndex: number) => {
		const drop = worldDrop(record, zone);
		if (!drop) return;
		const apply = () => {
			void writeStoryDate(plugin, drop.records, drop.date, drop.pos);
			if (!zone.startsWith(GAP) && isFreeOrder(zone, record)) dealOrder(plugin, withAt(zone, record, insertIndex));
		};
		const from = record.storyDate;
		if (from === '' || dateKey(drop.date) === dateKey(from)) apply();
		else {
			const name = recordLabel(record, project);
			confirmMove(
				record.type,
				drop.date === ''
					? t('timeline.loseDateMessage', { name, date: from })
					: t('timeline.moveEventMessage', { name, from, to: drop.date }),
				apply
			);
		}
	};

	/** Whether the notes on a date are in an order of their own: only events
	 *  are; the rest go by where they're told. */
	const isFreeOrder = (zone: string, record: EntityRecord): boolean =>
		record.type === 'event' && listByKey(zone).every((r) => r.type === 'event');

	/** Persists a list's order with the dragged bubble at `insertIndex`
	 *  (index within the list excluding the dragged bubble itself). */
	const reorderTo = (key: string, draggedPath: string, insertIndex: number) => {
		const list = listByKey(key);
		const dragged = list.find((r) => r.path === draggedPath);
		if (!dragged || (mode === 'world' && !isFreeOrder(key, dragged))) return;
		const next = withAt(key, dragged, insertIndex);
		if (next.every((r, i) => r === list[i])) return;
		if (mode === 'told') onBeatMoved?.();
		const backing = entityBacking(project, dragged);
		const act = indexer.get(key);
		if (backing !== null && !act) return;
		dealOrder(plugin, next);
		// A scene's or chapter's place is its place in the text.
		if (backing === 'script') {
			void editScriptAndSync(plugin, project, (raw) =>
				reorderScenesInSection(raw, act?.actId ?? '', next.map((r) => r.sceneId))
			);
		} else if (backing === 'book') {
			void editBookAndSync(plugin, project, (raw) =>
				reorderBookChaptersInAct(raw, act?.actId ?? '', next.map((r) => r.chapterId))
			);
		}
	};

	// --- Pointer drag ---------------------------------------------------------

	const onPress = (
		e: ReactPointerEvent<HTMLButtonElement>,
		path: string,
		originKey: string | null,
		originIndex: number
	) => {
		if (e.button !== 0 || !e.isPrimary) return;
		const rect = e.currentTarget.getBoundingClientRect();
		pressRef.current = {
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			x: e.clientX,
			y: e.clientY,
			active: false,
			path,
			originKey,
			originIndex,
			snapshot: new Map(),
			scroll: { x: 0, y: 0 },
			ghostWidth: rect.width,
			ghostHeight: rect.height,
			startLeft: rect.left,
			startTop: rect.top,
			body: e.currentTarget.doc.body,
		};
		pickUp(e, startDrag);
	};

	/** The press has become a drag: the bubble comes up. */
	const startDrag = () => {
		const press = pressRef.current;
		if (!press) return;
		press.active = true;
		setTooltip(null);
		press.scroll = { x: scrollRef.current?.scrollLeft ?? 0, y: scrollRef.current?.scrollTop ?? 0 };
		scrollAtEdges(press.body.win, () => {
			const el = scrollRef.current;
			if (!pressRef.current?.active || !el) return null;
			const { x } = pressRef.current;
			// Not from over the side panel at its left.
			return x > el.getBoundingClientRect().left ? [{ el, x }] : [];
		});
		// Snapshot every list as a uniform slot grid before anything slides.
		for (const zone of press.body.querySelectorAll('[data-dropzone]')) {
			if (!zone.instanceOf(HTMLElement)) continue;
			const key = zone.dataset.dropzone;
			// Between two dates there's no list to land in.
			if (key === undefined || key.startsWith(GAP)) continue;
			const listEl = zone.querySelector('[data-bubble-list]');
			const bubbles = listEl ? [...listEl.querySelectorAll('.loom-bubble')] : [];
			// All bubbles (incl. the hidden dragged one, which keeps its slot)
			// define the grid; only the non-dragged ones are the reorder targets.
			const rects = bubbles.map((el) => el.getBoundingClientRect());
			const otherCount = bubbles.filter(
				(el) => el.getAttribute('data-bubble-path') !== press.path
			).length;
			// Row pitch: measured between the first two bubbles, else the dragged
			// bubble's own height + the gap (covers 0- and 1-bubble columns).
			const slot =
				rects.length >= 2
					? Math.abs(rects[1].top - rects[0].top) || DEFAULT_SLOT
					: press.ghostHeight + EVENTS_GAP * zoom;
			let areaTop: number;
			let left: number;
			if (rects.length > 0) {
				areaTop = Math.min(...rects.map((r) => r.top));
				left = rects[0].left;
			} else {
				// Empty column: no bubbles to go by — place slot 0 just below the
				// header, indented like they would be.
				const header = zone.querySelector('.loom-col-header');
				const base = (header ?? zone).getBoundingClientRect();
				areaTop = (header ? base.bottom : base.top) + COL_GAP * zoom;
				left = zone.getBoundingClientRect().left + EVENTS_INDENT * zoom;
			}
			press.snapshot.set(key, { areaTop, left, slot, otherCount });
		}
		trackDrag();
	};

	const onPressMove = (e: ReactPointerEvent) => {
		const press = pressRef.current;
		if (!press || press.pointerId !== e.pointerId) return;
		press.x = e.clientX;
		press.y = e.clientY;
		if (press.active) trackDrag();
	};

	/** Scrolling under a held bubble carries the lists along. */
	const onStripScroll = () => {
		const press = pressRef.current;
		const el = scrollRef.current;
		if (!press?.active || !el) return;
		press.snapshot.forEach((list, key) => {
			if (key === PANEL) return;
			list.left -= el.scrollLeft - press.scroll.x;
			list.areaTop -= el.scrollTop - press.scroll.y;
		});
		press.scroll = { x: el.scrollLeft, y: el.scrollTop };
		trackDrag();
	};

	/** Works out where the held bubble would land, and shows it. */
	const trackDrag = () => {
		const press = pressRef.current;
		if (!press) return;
		// The dragged bubble is pointer-events:none, so the hit test lands on
		// the column/panel under the cursor — never on the bubble's old home.
		const under = press.body.doc.elementFromPoint(press.x, press.y);
		const zoneEl = under?.closest('[data-dropzone]') ?? null;
		let overKey = zoneEl?.instanceOf(HTMLElement) ? zoneEl.dataset.dropzone ?? null : null;
		if (press.path.startsWith(DATE) && zoneEl && overKey !== null && !overKey.startsWith(GAP)) {
			// A date only goes between others: to the nearer side of the one it's over.
			const at = columns.findIndex((c) => c.key === overKey);
			const { left, width } = zoneEl.getBoundingClientRect();
			overKey = at < 0 ? null : `${GAP}${press.x < left + width / 2 ? at : at + 1}`;
		}
		const overSnap = overKey !== null ? press.snapshot.get(overKey) : undefined;
		// Which slot the cursor sits over, snapped to the grid and clamped to the
		// list's ends; the ghost lands exactly on that slot. Where the order isn't
		// free, the slot is where the note sorts.
		const record = indexer.get(press.path);
		const order = sameDateOrder(project);
		const insertIndex =
			!overSnap || overKey === null
				? 0
				: mode === 'world' && record && !isFreeOrder(overKey, record)
					? listByKey(overKey).filter((r) => r.path !== press.path && order(r, record) < 0).length
					: Math.max(
							0,
							Math.min(overSnap.otherCount, Math.floor((press.y - overSnap.areaTop) / overSnap.slot + 0.5))
						);
		const ghost = overSnap
			? { x: overSnap.left, y: overSnap.areaTop + insertIndex * overSnap.slot, width: press.ghostWidth }
			: null;
		const next: LiveDrag = {
			path: press.path,
			originKey: press.originKey,
			originIndex: press.originIndex,
			// Free on both axes — the bubble can leave its column any direction.
			dx: press.x - press.startX,
			dy: press.y - press.startY,
			overKey,
			insertIndex,
			slot: overSnap?.slot ?? DEFAULT_SLOT,
			originSlot: press.originKey !== null ? press.snapshot.get(press.originKey)?.slot ?? DEFAULT_SLOT : DEFAULT_SLOT,
			ghost,
		};
		dragRef.current = next;
		window.cancelAnimationFrame(dragRafRef.current);
		dragRafRef.current = window.requestAnimationFrame(() => setDrag(dragRef.current));
	};

	const onPressUp = (e: ReactPointerEvent) => {
		const press = pressRef.current;
		if (!press || press.pointerId !== e.pointerId) return;
		const live = dragRef.current;
		pressRef.current = null;
		dragRef.current = null;
		window.cancelAnimationFrame(dragRafRef.current);
		setDrag(null);
		// Cancelled isn't a drop: a finger scrolled, or only rested on it.
		if (e.type === 'pointercancel' || !press.active || !live) return;
		if (live.overKey === null) return; // dropped nowhere
		if (live.overKey === press.originKey) {
			reorderTo(live.overKey, press.path, live.insertIndex);
			return;
		}
		if (press.path.startsWith(DATE)) {
			moveDate(press.path, Number(live.overKey.slice(GAP.length)));
			return;
		}
		const record = indexer.get(press.path);
		if (!record) return;
		if (mode === 'world') dropInWorld(record, live.overKey, live.insertIndex);
		else if (live.overKey === PANEL) handleDropPath(record.path, null, live.insertIndex);
		else handleDropPath(record.path, indexer.get(live.overKey) ?? null, live.insertIndex);
	};

	/** The date a `date:` zone stands for. */
	const dateAt = (zone: string): WorldDate | undefined =>
		[...world.columns, ...world.unread].find((d) => DATE + d.key === zone);

	/** Puts a whole date before the one at `index`, whatever it reads as. */
	const moveDate = (zone: string, index: number) => {
		const date = dateAt(zone);
		const at = world.columns.findIndex((c) => c === date);
		if (!date || (at >= 0 && (index === at || index === at + 1))) return;
		void writeStoryDate(plugin, date.records, date.date, placeBefore(index));
	};

	/**
	 * Live slide of a non-dragged bubble in list `key`, DOM position `index`.
	 * One rule for every case: take the bubble's index in the dragged-excluded
	 * list (`j`, which for the origin list already closes the vacated gap),
	 * then push it one slot down if it sits at/after the insertion point of the
	 * hovered list. Its slide is where it ends up minus where it is now.
	 */
	const shiftFor = (key: string, index: number, path: string): number => {
		if (!drag || drag.path === path) return 0;
		const isOrigin = drag.originKey === key;
		const isOver = drag.overKey === key;
		if (!isOrigin && !isOver) return 0;
		const j = isOrigin && index > drag.originIndex ? index - 1 : index;
		const finalPos = isOver && j >= drag.insertIndex ? j + 1 : j;
		return (finalPos - index) * (isOver ? drag.slot : drag.originSlot);
	};

	const bubbleDragProps = (record: EntityRecord, originKey: string | null, originIndex: number) => {
		const isDragged = drag?.path === record.path;
		const shift = originKey !== null ? shiftFor(originKey, originIndex, record.path) : 0;
		// The dragged bubble keeps its layout slot but goes invisible; a portalled
		// copy (below) rides the cursor above every clip/stack context (so it can
		// float over the side panel instead of vanishing behind it).
		const style: CSSProperties | undefined = isDragged
			? { visibility: 'hidden' }
			: shift !== 0
				? { transform: `translateY(${shift}px)` }
				: undefined;
		return {
			suppressTooltip: drag !== null,
			className: isDragged ? 'loom-bubble-dragging' : drag !== null ? 'loom-bubble-slide' : undefined,
			style,
			onDragDown: (e: ReactPointerEvent<HTMLButtonElement>) => onPress(e, record.path, originKey, originIndex),
		};
	};

	// --- Panel resize (drag the bar's edge strip, like the drawer handle) ---
	const onResizeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		e.stopPropagation();
		e.currentTarget.setPointerCapture(e.pointerId);
		resizeRef.current = { id: e.pointerId, x: e.clientX, w: panelWidth };
		setPanelResizing(true);
	};
	const onResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		const r = resizeRef.current;
		if (!r || r.id !== e.pointerId) return;
		setPanelWidth(Math.max(UNPLACED_MIN, Math.min(UNPLACED_MAX, r.w + (e.clientX - r.x))));
	};
	const onResizeUp = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (resizeRef.current?.id === e.pointerId) {
			resizeRef.current = null;
			setPanelResizing(false);
		}
	};

	// --- Left-button pan over empty strip space -----------------------------
	const onStripPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		const target = e.target as HTMLElement;
		if (target.closest('button')) return; // clicks/drags on bubbles and dates
		e.currentTarget.setPointerCapture(e.pointerId);
		panRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
	};
	const onStripPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		const pan = panRef.current;
		const scroller = scrollRef.current;
		if (!pan || pan.id !== e.pointerId || !scroller) return;
		scroller.scrollLeft -= e.clientX - pan.x;
		scroller.scrollTop -= e.clientY - pan.y;
		if (Math.abs(e.clientX - pan.x) + Math.abs(e.clientY - pan.y) > 2) pan.moved = true;
		pan.x = e.clientX;
		pan.y = e.clientY;
	};
	const onStripPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (panRef.current?.id === e.pointerId) panRef.current = null;
	};

	// Plain wheel scrolls vertically (native); Ctrl+wheel pans horizontally.
	// A native non-passive listener — React registers wheel passively, so a
	// JSX handler couldn't preventDefault the browser zoom.
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			if (!e.ctrlKey) return;
			e.preventDefault();
			el.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
		};
		el.addEventListener('wheel', onWheel, { passive: false });
		return () => el.removeEventListener('wheel', onWheel);
	}, []);

	const create = (type: EntityType, options: CreateEntityOptions = {}) =>
		new CreateEntityModal(plugin, type, project, { onCreated: () => {}, ...options }).open();
	/** A new note told in a session or act. */
	const createIn = (anchor: EntityRecord) => create(beatType, { noteSession: anchor, defaultAct: anchor });
	/** A new event on a date of the World timeline. */
	const createOn = (date?: WorldColumn) =>
		create('event', {
			storyDate: date && { text: date.date, pos: date.key === '' ? 0 : handPlace(date), past: date.spot.pos < 0 },
		});

	/** A right-click: a note's own menu, with "Move to…" for one that's told in
	 *  a session or act; a new note anywhere else. */
	const onStripContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
		e.preventDefault();
		const target = e.target as HTMLElement;
		const bubble = indexer.get(target.closest<HTMLElement>('[data-bubble-path]')?.dataset.bubblePath ?? '');
		if (bubble) {
			plugin
				.noteMenu(bubble, (menu) => {
					if (bubble.type !== beatType) return;
					menu.addItem((item) =>
						item
							.setTitle(t('timeline.moveToMenuItem'))
							.setIcon('move')
							.onClick(() => {
								const sessions = indexer
									.getAll(anchorType, project.root)
									.slice()
									.sort((a, b) => (b.date?.sortKey ?? 0) - (a.date?.sortKey ?? 0) || bySeq(a, b));
								new RecordSuggestModal(
									plugin.app,
									sessions,
									(session) => handleDropPath(bubble.path, session),
									t('timeline.moveToPickerTitle', { beat: beatLabel, anchor: anchorLabel }),
									(s) => recordLabel(s, project)
								).open();
							})
					);
				})
				?.showAtMouseEvent(e.nativeEvent);
			return;
		}
		const menu = new Menu();
		const add = (type: EntityType, title: string, onClick: () => void) =>
			menu.addItem((item) => item.setTitle(title).setIcon(ENTITY_META[type].icon).onClick(onClick));
		if (mode === 'world') {
			const zone = target.closest<HTMLElement>('[data-dropzone]')?.dataset.dropzone;
			const date = world.columns.find((c) => DATE + c.key === zone);
			add('event', date && date.key !== '' ? t('timeline.newEventOnDate') : newEntityTitle('event'), () => createOn(date));
		} else {
			add(anchorType, newEntityTitle(anchorType), () => create(anchorType));
			add(beatType, newEntityTitle(beatType), () => create(beatType));
		}
		menu.showAtMouseEvent(e.nativeEvent);
	};

	const bubbleProps = { navigator, setTooltip };
	// The demo plays over the first column that has a column after it to move into.
	const [demoOff, setDemoOff] = useState(false);
	useEffect(() => setDemoOff(false), [moveDemo]);
	useEffect(() => {
		if (drag !== null) setDemoOff(true);
	}, [drag]);
	const demoColumn =
		moveDemo && !demoOff
			? columns.findIndex((c, i) => c.anchor && c.bubbles.length > 0 && i < columns.length - 1)
			: -1;

	/** Places a copy drawn over the page, at the strip's own scale. */
	const overPage = (left: number, top: number, width: number, height?: number): CSSProperties => ({
		zoom,
		left: left / zoom,
		top: top / zoom,
		width: width / zoom,
		height: height === undefined ? undefined : height / zoom,
	});
	const pickedUp = drag ? indexer.get(drag.path) : undefined;
	const pickedUpDate = drag ? dateAt(drag.path) : undefined;

	/** What a date's box says; '' for a place picked by hand. */
	const dateText = (date: WorldDate): string =>
		date.key === '' ? [t('storyDate.now'), project.config.calendar.present].filter(Boolean).join(' · ') : date.date;
	const dateClass = (date: WorldDate): string =>
		cx('loom-chip loom-date-label', date.key === '' && 'loom-date-now', dateText(date) === '' && 'loom-date-dot');
	/** A date's chip on the World timeline, a dot where it has no words. Now
	 *  opens the calendar, where the story's present is set. */
	const dateLabel = (date: WorldDate) => {
		const key = DATE + date.key;
		const now = date.key === '';
		const text = dateText(date);
		return (
			<button
				className={cx('clickable-icon', dateClass(date), drag?.path === key && 'loom-bubble-dragging')}
				aria-label={text === '' ? t('storyDate.placedByHand') : undefined}
				onPointerDown={now ? undefined : (e) => onPress(e, key, null, 0)}
				onClick={() => {
					if (now) new CalendarModal(plugin, project).open();
					else openStoryDate(plugin, project, date.records);
				}}
			>
				{text === '' ? null : (
					<>
						<Icon name="calendar" />
						<Truncated className="loom-chip-text" text={text} />
					</>
				)}
			</button>
		);
	};
	const gapClass = (index: number, name: string) => cx(name, drag?.overKey === GAP + index && 'loom-gap-active');
	const waiting = unplaced.length + (mode === 'world' ? world.unread.flatMap((d) => d.records).length : 0);
	const open = openChoice ?? waiting > 0;
	const toggleOpen = () => {
		unplacedOpen = !open;
		setOpenChoice(!open);
	};

	return (
		<div
			className={cx('loom-timeline-split', drag !== null && 'loom-timeline-dragging')}
			ref={splitRef}
			onPointerMove={onPressMove}
			onPointerUp={onPressUp}
			onPointerCancel={onPressUp}
			onContextMenu={onStripContextMenu}
		>
			{/* Slides out of the strip's left edge; the bar mirrors the timeline
			    drawer's toggle bar, rotated vertical. Always mounted. */}
			<div
				className={panelResizing ? 'loom-unplaced-panel' : 'loom-unplaced-panel loom-unplaced-anim'}
				style={{ width: open ? panelWidth : 0 }}
				data-dropzone={PANEL}
			>
				<div className="loom-unplaced-inner" style={{ width: panelWidth }}>
					<div className="loom-unplaced-label">{t('timeline.notPlaced')}</div>
					<div className="loom-unplaced-list" data-bubble-list>
						{unplaced.map((ev, i) => (
							<Bubble
								key={ev.path}
								record={ev}
								label={ev.name}
								{...bubbleProps}
								{...bubbleDragProps(ev, PANEL, i)}
							/>
						))}
					</div>
					{/* A date Loom can't read is placed once, with everything on it. */}
					{mode === 'world'
						? world.unread.map((date) => (
								<div key={date.key} className="loom-unplaced-date">
									{dateLabel(date)}
									<div className="loom-col-events">
										{date.records.map((r) => (
											<Bubble
												key={r.path}
												record={r}
												label={recordLabel(r, project)}
												{...bubbleProps}
												{...bubbleDragProps(r, null, 0)}
											/>
										))}
									</div>
								</div>
							))
						: null}
					{waiting === 0 ? (
						<div className="loom-unplaced-empty">
							{mode === 'world'
								? t('timeline.worldEmpty')
								: t('timeline.noDateEmpty', { beat: beatLabel, anchor: anchorLabel })}
						</div>
					) : null}
				</div>
			</div>
			<div className="loom-unplaced-bar">
				<button
					className="clickable-icon loom-edge-tab"
					aria-label={open ? t('timeline.notPlaced') : undefined}
					aria-expanded={open}
					onClick={toggleOpen}
				>
					<Icon name={open ? 'chevron-left' : 'chevron-right'} />
					{open ? null : <span>{t('timeline.notPlaced')}</span>}
					{!open && waiting > 0 ? <span className="loom-count">{waiting}</span> : null}
				</button>
				{open ? (
					<div
						className="loom-unplaced-handle"
						onPointerDown={onResizeDown}
						onPointerMove={onResizeMove}
						onPointerUp={onResizeUp}
						onPointerCancel={onResizeUp}
					/>
				) : null}
			</div>
			<div
				className="loom-timeline-scroll"
				ref={scrollRef}
				onScroll={onStripScroll}
				onPointerDown={onStripPointerDown}
				onPointerMove={onStripPointerMove}
				onPointerUp={onStripPointerUp}
				onPointerCancel={onStripPointerUp}
			>
				<div className="loom-timeline" style={{ zoom }}>
					<div className="loom-timeline-columns">
						{mode === 'world' ? (
							<div className={gapClass(0, 'loom-world-end')} data-dropzone={GAP + 0}>
								<div className="loom-col-header">
									{t('timeline.earlier')}
									<div className="loom-session-connector" />
								</div>
							</div>
						) : null}
						{columns.map((col, ci) => (
							<div key={col.key} className="loom-col" data-dropzone={col.key}>
								{/* Fixed-height header band: sessions and dates share one line, so
								    the bubbles below all start on the same line too. */}
								<div className="loom-col-header">
									{col.anchor ? (
										<Bubble
											record={col.anchor}
											label={recordLabel(col.anchor, project) || t('timeline.noDate')}
											suppressTooltip={drag !== null}
											{...bubbleProps}
										/>
									) : null}
									{col.date ? dateLabel(col.date) : null}
									<div className="loom-session-connector" />
								</div>
								{col.bubbles.length > 0 ? (
									<div
										className={cx('loom-col-events', drag?.overKey === col.key && 'loom-col-events-active')}
										data-bubble-list
									>
										{ci === demoColumn ? <TimelineGhost /> : null}
										{col.bubbles.map((r, i) => (
											<Bubble
												key={r.path}
												record={r}
												label={recordLabel(r, project) || t('timeline.noDate')}
												{...bubbleProps}
												{...bubbleDragProps(r, col.key, i)}
											/>
										))}
									</div>
								) : null}
								<AddButton
									className="loom-col-add"
									label={newEntityTitle(col.anchor ? beatType : 'event')}
									onClick={() => (col.anchor ? createIn(col.anchor) : createOn(col.date))}
								/>
								{/* The space before this date, a drop target while dragging. */}
								{col.date && ci > 0 ? <div className={gapClass(ci, 'loom-gap')} data-dropzone={GAP + ci} /> : null}
							</div>
						))}
						{mode === 'world' ? (
							<div className={gapClass(columns.length, 'loom-world-end')} data-dropzone={GAP + columns.length}>
								<div className="loom-col-header">{t('timeline.later')}</div>
							</div>
						) : (
							<div>
								<div className="loom-col-header">
									<AddButton label={newEntityTitle(anchorType)} onClick={() => create(anchorType)} />
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
			{(() => {
				// Drop-target nesting rail: while an event hovers a session column, a
				// rail spanning that column's events (plus the new slot) animates in,
				// growing to embrace the incoming node. Portalled to the body so it's
				// never clipped; keyed by target so re-entering a column replays the
				// grow. Skips the side panel (no nesting there).
				const press = pressRef.current;
				if (!drag || !press || !drag.ghost || drag.overKey === null || drag.overKey === PANEL) {
					return null;
				}
				// Same column it was picked up from: the real nesting rail already
				// shows there (a pure reorder), so a preview would just double it.
				if (drag.overKey === drag.originKey) return null;
				const snap = press.snapshot.get(drag.overKey);
				if (!snap) return null;
				// Rail spans slot 0 down through the incoming node (the existing
				// others plus one), minus the trailing inter-bubble gap.
				const height = (snap.otherCount + 1) * snap.slot - EVENTS_GAP * zoom;
				return createPortal(
					<div
						key={drag.overKey}
						className="loom-drop-rail"
						style={{ left: drag.ghost.x - RAIL_INSET * zoom, top: snap.areaTop, height }}
					/>,
					press.body
				);
			})()}
			{drag !== null && pressRef.current !== null
				? // The carried bubble: a solid copy stuck to the cursor, portalled to
					// the body so it floats above the scroll clip and the side panel
					// (the in-flow original stays hidden in its slot).
					createPortal(
						<div
							className={cx(
								pickedUp ? bubbleClass(pickedUp) : pickedUpDate && dateClass(pickedUpDate),
								'loom-bubble-carried'
							)}
							style={{
								...overPage(
									pressRef.current.startLeft + drag.dx,
									pressRef.current.startTop + drag.dy,
									pressRef.current.ghostWidth,
									pressRef.current.ghostHeight
								),
								...(pickedUp ? chipColor(navigator, pickedUp) : {}),
							}}
						>
							{pickedUp ? (
								bubbleFace(pickedUp, recordLabel(pickedUp, project))
							) : pickedUpDate?.date ? (
								<>
									<Icon name="calendar" />
									<span className="loom-chip-text">{pickedUpDate.date}</span>
								</>
							) : null}
						</div>,
						pressRef.current.body
					)
				: null}
			{drag !== null && drag.ghost !== null && pressRef.current !== null
				? // Landing preview: a translucent copy of the dragged bubble at the
					// exact slot it would occupy on drop (replaces the old drop-zone
					// dashed outline). Portalled to the body so it's never clipped by
					// the scroll container.
					createPortal(
						<div
							className="loom-chip loom-bubble loom-bubble-ghost"
							style={overPage(drag.ghost.x, drag.ghost.y, drag.ghost.width)}
						>
							{pickedUp ? bubbleFace(pickedUp, recordLabel(pickedUp, project)) : null}
						</div>,
						pressRef.current.body
					)
				: null}
			{tooltip
				? // Always shown (even a full, description-less name), so a missing
					// tooltip always reads as a bug, never as intentional suppression.
					// Portalled to the body: inside the workspace leaf, `contain`
					// re-bases position:fixed and the tooltip lands away from the chip.
					createPortal(
						<div
							className={tooltip.above ? 'loom-tooltip loom-tooltip-above' : 'loom-tooltip'}
							style={{ left: tooltip.x, top: tooltip.y }}
						>
							<div className="loom-tooltip-name">{tooltip.label}</div>
							{mode === 'told' && storyDateLabel(tooltip.record) !== '' ? (
								<div className="loom-tooltip-date">{storyDateLabel(tooltip.record)}</div>
							) : null}
							{tooltip.record.notes !== '' ? (
								<div>{truncateWords(notesPreview(tooltip.record, plugin), TOOLTIP_MAX_WORDS)}</div>
							) : null}
						</div>,
						tooltip.body
					)
				: null}
		</div>
	);
});
