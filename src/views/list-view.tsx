import { ViewStateResult } from 'obsidian';
import { Fragment, type ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import {
	ENTITY_META,
	ENTITY_TAGS,
	EntityRecord,
	EntityType,
	MAPS_ICON,
	QUEST_OUTCOMES,
	STORY_ICON,
	eventStatusLabel,
	questOutcomeLabel,
	VIEW_LIST,
	VIEW_MAP,
	VIEW_STORY,
	entityLabel,
	newEntityTitle,
	entityPlural,
	isEntityType,
	mapsLabel,
	pcGroupStub,
	seqKey,
	storyLabel,
} from '../types';
import { features, projectRoleType, roleOf } from '../project-kind';
import { CreateEntityModal } from '../project';
import { type LocaleKey, t } from '../i18n';
import { currentTutorialStep, tutorialListPageOf, tutorialRoute } from '../tutorial';
import { LoomReactView } from './react-view';
import {
	AddButton,
	EntityChip,
	Field,
	IconButton,
	MoreButton,
	NameLink,
	QuestCard,
	QuestTagChip,
	SearchField,
	SearchableSelect,
	EmptyPage,
	StartCue,
	Tag,
	ViewShell,
	cx,
	wantsNewTab,
	noProjectMessage,
	useCloseOnOutsideClick,
	CaretButton,
} from './common';
import { locationLabel, noteTexts, notesPreview, recordLabel } from '../display';
import { worldOrder } from '../columns';
import { EVENT_KIND_ICONS, entityMenu } from './entity-menu';
import { resolveProject, useIndexVersion } from './hooks';
import { useScriptBuffer } from './script-buffer';
import { liveActIds, liveSceneIds, parseFountain } from '../fountain';

type SortMode = 'name' | 'created' | 'modified' | 'date' | 'order' | 'appearance';

export class EntityListView extends LoomReactView {
	entityType: EntityType = 'character';
	projectRoot: string | null = null;

	getViewType(): string {
		return VIEW_LIST;
	}

	protected pageTitle(): string {
		return entityPlural(this.entityType);
	}

	getIcon(): string {
		return ENTITY_META[this.entityType].icon;
	}

	getState(): Record<string, unknown> {
		return { entityType: this.entityType, project: this.projectRoot };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const s = state as { entityType?: unknown; project?: unknown } | null;
		if (isEntityType(s?.entityType)) this.entityType = s.entityType;
		if (typeof s?.project === 'string') this.projectRoot = s.project;
		await super.setState(state, result);
		this.renderNow();
	}

	protected renderReact(): ReactElement {
		// key remounts the component (resetting search/sort/filter) when the
		// same leaf is reused for a different entity type or project.
		return (
			<EntityList
				key={`${this.projectRoot ?? ''}:${this.entityType}`}
				view={this}
				type={this.entityType}
				projectRoot={this.projectRoot}
			/>
		);
	}
}

function compare(
	a: EntityRecord,
	b: EntityRecord,
	mode: SortMode,
	/** For 'appearance' and an event list's 'date': where each record comes. */
	place?: Map<string, number> | null
): number {
	switch (mode) {
		case 'created':
			return b.created - a.created;
		case 'modified':
			return b.modified - a.modified;
		case 'date': {
			const key = (r: EntityRecord) => (place ? place.get(r.path) : r.date?.sortKey) ?? Number.POSITIVE_INFINITY;
			const [ka, kb] = [key(a), key(b)];
			return ka === kb ? a.name.localeCompare(b.name) : ka - kb;
		}
		case 'order': {
			// Script order for acts and scenes: `loomSeq` is stamped from the
			// script itself, so this reads the story front to back.
			const ka = seqKey(a);
			const kb = seqKey(b);
			return ka === kb ? a.name.localeCompare(b.name) : ka - kb;
		}
		case 'appearance': {
			// A character's first CUE line in the script — characters never
			// named on a cue (mentioned only in action text, or not in the
			// script at all) sort after every one that appears, then fall back
			// to name so the ordering is still stable.
			const ka = place?.get(a.name.trim().toLowerCase()) ?? Number.POSITIVE_INFINITY;
			const kb = place?.get(b.name.trim().toLowerCase()) ?? Number.POSITIVE_INFINITY;
			return ka === kb ? a.name.localeCompare(b.name) : ka - kb;
		}
		default:
			return a.name.localeCompare(b.name);
	}
}


/** What the tutorial's cue on a list's first row says, per list type. */
const ROW_CUES: Partial<Record<string, LocaleKey>> = {
	scene: 'tutorial.openSceneRow',
	chapter: 'tutorial.openChapterRow',
	location: 'tutorial.openLocation',
	session: 'tutorial.openSessionRow',
	event: 'tutorial.openEventRow',
};
/** Sentinel path of the synthetic "Unspecified Region" group in the location
 *  list — locations with no region nest under it. */
const UNSPEC_REGION = 'loom:unspecified-region';
/** Same idea, one structural tier down: the synthetic "Unspecified Decision
 *  Point" group in the (GM-project) event list. */
const UNSPEC_DECISION_POINT = 'loom:unspecified-decision-point';
const UNSPEC_ACT = 'loom:unspecified-act';

function EntityList({
	view,
	type,
	projectRoot,
}: {
	view: EntityListView;
	type: EntityType;
	projectRoot: string | null;
}) {
	const plugin = view.plugin;
	const version = useIndexVersion(plugin.indexer);
	const project = resolveProject(plugin.indexer, projectRoot);
	const dated = type === 'event' || type === 'session';
	const role = roleOf(type);
	// Scenes share the 'beat' role with Events, but an Act (role 'anchor')
	// still wants the same Involved/Location filters aggregated across its own
	// scenes — so filterability is keyed off `type`, not just `role`. Kept
	// separate from `hasScriptFilter` below (a materially different set of
	// types) so switching to, say, the Characters list can't leave a stale
	// Involved/Location pick from the Scenes list silently filtering it.
	// A writer's background events involve nobody and happen nowhere in
	// particular: nothing to filter by.
	const hasInvolvedLocationFilter =
		(role === 'beat' && (type !== 'event' || projectRoleType(project?.config, 'beat') === 'event')) || type === 'act';
	/** Every type whose "connection to the actual story" is meaningfully
	 *  script-derived gets the "Not in the script" filter/highlight — Scenes
	 *  and Acts check their OWN script presence (`notInScript`); the rest
	 *  check the project-wide `connectivity` graph below. Quests and Maps are
	 *  deliberately excluded — quests track their own resolution lifecycle,
	 *  and maps are a separate workflow entirely. Meaningless outside a
	 *  Writer project (no script to be "in" at all) — without this gate,
	 *  every Character/Location/Faction/Item in a Player/GM project read as
	 *  disconnected, since `connectivity` is built from Scenes that project
	 *  will never have. */
	const hasScriptFilter =
		features(project?.config).script &&
		(type === 'scene' ||
			type === 'act' ||
			type === 'character' ||
			type === 'location' ||
			type === 'faction' ||
			type === 'item');
	const filterable = hasInvolvedLocationFilter || hasScriptFilter;
	// Acts, scenes and chapters carry an order rather than a date, and a story
	// reads front to back — where a campaign log wants the latest session on
	// top, a story wants act one. So they default to that order, oldest
	// first, and everything else keeps its existing default.
	const scripted = type === 'act' || type === 'scene' || type === 'chapter';
	const [query, setQuery] = useState('');
	const [sort, setSort] = useState<SortMode>(
		type === 'session' ? 'date' : scripted ? 'order' : 'name'
	);
	/** Flips the active sort's natural direction. */
	const [sortAsc, setSortAsc] = useState(true);
	const [tagFilter, setTagFilter] = useState('');
	/** Quests only: '' = every status, 'active', or a finished outcome. */
	const [questStatus, setQuestStatus] = useState('');
	/** Quests only: rows or the session-page-style card grid. */
	const [questView, setQuestView] = useState<'list' | 'cards'>('list');
	/** Events/Scenes/Acts only: the involved-entity filter (AND semantics
	 *  across every picked entity) and the single location filter. */
	const [eventInvolvedFilter, setEventInvolvedFilter] = useState<readonly string[]>([]);
	const [eventLocation, setEventLocation] = useState<string | null>(null);
	/** Scenes/Acts only: isolate notes no longer backed by a heading/
	 *  section in the script (see `notInScript` below). */
	const [scriptFilter, setScriptFilter] = useState(false);
	/** Folded behind a filter icon in the toolbar, opening on top (like the
	 *  graph view's own filter popover, `.loom-filter-pop`) rather than a
	 *  panel that pushes the list down. */
	const [filterPanelOpen, setFilterPanelOpen] = useState(false);
	const filterPanelRef = useRef<HTMLDivElement>(null);
	useCloseOnOutsideClick(filterPanelRef, filterPanelOpen, () => setFilterPanelOpen(false));
	/** Explicit per-parent collapse choices; parents absent here auto-collapse
	 *  once they hold more than 5 children. Remembered per project and list on
	 *  this device (a view preference, not vault data). */
	const collapseKey = project ? `loom-list-collapse:${project.root}:${type}` : null;
	const [collapseOverride, setCollapseState] = useState<ReadonlyMap<string, boolean>>(new Map());
	useEffect(() => {
		const raw: unknown = collapseKey ? plugin.app.loadLocalStorage(collapseKey) : null;
		const saved = new Map<string, boolean>();
		if (raw && typeof raw === 'object') {
			for (const [path, v] of Object.entries(raw)) if (typeof v === 'boolean') saved.set(path, v);
		}
		setCollapseState(saved);
	}, [collapseKey, plugin]);
	const setCollapseOverride = (next: ReadonlyMap<string, boolean>) => {
		setCollapseState(next);
		if (collapseKey) plugin.app.saveLocalStorage(collapseKey, Object.fromEntries(next));
	};
	// Only characters offer "Sort: appearance", but the hook has to run
	// unconditionally (React's rules of hooks) — reading the script for every
	// OTHER entity type is wasted work, so it's gated to just that case.
	const scriptTextForSort = useScriptBuffer(plugin, type === 'character' ? project : null);
	/** A character's first CUE line in the script, keyed by lowercased name —
	 *  built once per script change rather than re-parsing on every sort
	 *  comparison. */
	const characterAppearance = useMemo(() => {
		if (type !== 'character' || scriptTextForSort === null) return null;
		const parsed = parseFountain(scriptTextForSort);
		const map = new Map<string, number>();
		for (const el of parsed.elements) {
			if (el.type !== 'character') continue;
			const key = el.text.trim().toLowerCase();
			if (!map.has(key)) map.set(key, el.line);
		}
		return map;
	}, [type, scriptTextForSort]);
	// Same gating as the character-appearance read above, for the Scenes/
	// Acts lists' own "Not in the script" filter and row highlighting —
	// a note whose heading was rewritten or deleted directly in the script
	// text (rather than through the Scene/Act page's own fields, which
	// keep the same `[[loom:id]]` across a rename) loses its script backing
	// and never gets cleaned up automatically (`syncScenes` is additive-only).
	const scriptTextForOrphans = useScriptBuffer(plugin, type === 'scene' || type === 'act' ? project : null);
	const liveScriptIds = useMemo(() => {
		if ((type !== 'scene' && type !== 'act') || scriptTextForOrphans === null) return null;
		const parsed = parseFountain(scriptTextForOrphans);
		// Both kinds: the Scenes list also shows acts, as its group headers.
		return new Set([...liveSceneIds(parsed), ...liveActIds(parsed)]);
	}, [type, scriptTextForOrphans]);
	/** A Scene/Act note no longer backed by a heading/section in the
	 *  script — either never synced one (`sceneId`/`actId` empty) or its
	 *  id fell out of the current parse. `null` (script not loaded yet, or
	 *  wrong entity type) never counts as an orphan — only a definite miss
	 *  does, so this can't flash every row red before the script finishes
	 *  loading. */
	const notInScript = (r: EntityRecord): boolean => {
		if (!liveScriptIds) return false;
		const id = r.type === 'scene' ? r.sceneId : r.type === 'act' ? r.actId : '';
		return id === '' || !liveScriptIds.has(id);
	};
	/** Project-wide "is this entity actually connected to the story" graph
	 *  for Characters/Locations/Factions/Items — built from what every Scene
	 *  already carries (`sceneCast`/`sceneFactions`/`sceneItems`/
	 *  `sceneLocation`/`sceneMentionedLocations`, all `syncScenes`-derived),
	 *  so no separate script parse is needed here.
	 *
	 *  - Character: has a cue or is `@[mentioned]` anywhere — that's exactly
	 *    what `sceneCast` already merges into one field (see `syncScenes`).
	 *  - Location: itself is a scene's heading location or `@[mentioned]`,
	 *    OR any descendant sublocation is — a City that's never itself a
	 *    scene heading but whose Tavern constantly is shouldn't be flagged.
	 *  - Faction: connected if ANY resolved member is a connected character —
	 *    factions are a narrative layer over characters, not something the
	 *    script names directly.
	 *  - Item: `@[mentioned]` directly, OR held (`loomItems`) by a connected
	 *    character OR a connected location.
	 *  Only computed when actually viewing one of these lists. */
	const connectivity = useMemo(() => {
		if (!project || !hasScriptFilter || type === 'scene' || type === 'act') return null;
		const resolve = (lp: string, from: string) => plugin.indexer.resolve(lp, from);

		const connectedCharacters = new Set<string>();
		const mentionedFactionsDirect = new Set<string>();
		const mentionedItemsDirect = new Set<string>();
		const mentionedLocationsDirect = new Set<string>();
		for (const sc of plugin.indexer.getAll('scene', project.root)) {
			for (const lp of sc.sceneCast) {
				const r = resolve(lp, sc.path);
				if (r) connectedCharacters.add(r.path);
			}
			for (const lp of sc.sceneFactions) {
				const r = resolve(lp, sc.path);
				if (r) mentionedFactionsDirect.add(r.path);
			}
			for (const lp of sc.sceneItems) {
				const r = resolve(lp, sc.path);
				if (r) mentionedItemsDirect.add(r.path);
			}
			for (const lp of sc.sceneMentionedLocations) {
				const r = resolve(lp, sc.path);
				if (r) mentionedLocationsDirect.add(r.path);
			}
			if (sc.sceneLocation !== '') {
				const r = resolve(sc.sceneLocation, sc.path);
				if (r) mentionedLocationsDirect.add(r.path);
			}
		}

		const allLocations = plugin.indexer.getAll('location', project.root);
		const childrenOf = new Map<string, EntityRecord[]>();
		for (const loc of allLocations) {
			if (loc.parentLocation === null) continue;
			const parent = resolve(loc.parentLocation, loc.path);
			if (!parent) continue;
			const list = childrenOf.get(parent.path);
			if (list) list.push(loc);
			else childrenOf.set(parent.path, [loc]);
		}
		const hasConnectedDescendant = (loc: EntityRecord, seen: Set<string>): boolean => {
			if (seen.has(loc.path)) return false;
			seen.add(loc.path);
			if (mentionedLocationsDirect.has(loc.path)) return true;
			return (childrenOf.get(loc.path) ?? []).some((child) => hasConnectedDescendant(child, seen));
		};
		const connectedLocations = new Set(
			allLocations.filter((loc) => hasConnectedDescendant(loc, new Set())).map((loc) => loc.path)
		);

		const connectedFactions = new Set(
			plugin.indexer
				.getAll('faction', project.root)
				.filter((fac) =>
					fac.members.some((m) => {
						const r = resolve(m.linkpath, fac.path);
						return r !== null && connectedCharacters.has(r.path);
					})
				)
				.map((fac) => fac.path)
		);

		const connectedItems = new Set(mentionedItemsDirect);
		for (const ch of plugin.indexer.getAll('character', project.root)) {
			if (!connectedCharacters.has(ch.path)) continue;
			for (const lp of ch.items) {
				const r = resolve(lp, ch.path);
				if (r) connectedItems.add(r.path);
			}
		}
		for (const loc of allLocations) {
			if (!connectedLocations.has(loc.path)) continue;
			for (const lp of loc.items) {
				const r = resolve(lp, loc.path);
				if (r) connectedItems.add(r.path);
			}
		}

		return { connectedCharacters, connectedLocations, connectedFactions, connectedItems };
	}, [plugin.indexer, version, project, type, hasScriptFilter]);
	/** Unified "should this row be flagged as disconnected from the story"
	 *  check — Scenes/Acts via their own script presence, everything
	 *  else via the `connectivity` graph above. */
	const isOrphan = (r: EntityRecord): boolean => {
		if (r.type === 'scene' || r.type === 'act') return notInScript(r);
		if (!connectivity) return false;
		if (r.type === 'character') return !connectivity.connectedCharacters.has(r.path);
		if (r.type === 'location') return !connectivity.connectedLocations.has(r.path);
		if (r.type === 'faction') return !connectivity.connectedFactions.has(r.path);
		if (r.type === 'item') return !connectivity.connectedItems.has(r.path);
		return false;
	};
	const vocab = ENTITY_TAGS[type];
	/** Multi-select Involved filter: every picked entity must be present. */
	const matchesAllInvolved = (r: EntityRecord, paths: readonly string[]) =>
		paths.every((p) => plugin.indexer.involves(r, p));

	const records = useMemo(() => {
		if (!project) return [];
		const q = query.toLowerCase();
		const dir = sortAsc ? 1 : -1;
		const place = type === 'event' && sort === 'date' ? worldOrder(plugin.indexer, project) : characterAppearance;
		return plugin.indexer
			.getAll(type, project.root)
			.filter(
				(r) =>
					q === '' ||
					recordLabel(r, project).toLowerCase().includes(q) ||
					r.storyDate.toLowerCase().includes(q) ||
					noteTexts(r).some((text) => text.toLowerCase().includes(q))
			)
			.filter((r) => tagFilter === '' || r.loomTags.includes(tagFilter))
			.filter(
				(r) =>
					type !== 'quest' ||
					questStatus === '' ||
					(questStatus === 'active' ? r.questOutcome === '' : r.questOutcome === questStatus)
			)
			.filter(
				(r) => !hasInvolvedLocationFilter || eventInvolvedFilter.length === 0 || matchesAllInvolved(r, eventInvolvedFilter)
			)
			.filter((r) => !hasInvolvedLocationFilter || eventLocation === null || plugin.indexer.happensAt(r, eventLocation))
			.filter((r) => !hasScriptFilter || !scriptFilter || isOrphan(r))
			.sort((a, b) => dir * compare(a, b, sort, place));
	}, [
		plugin.indexer,
		version,
		project,
		type,
		query,
		sort,
		sortAsc,
		tagFilter,
		questStatus,
		eventInvolvedFilter,
		eventLocation,
		hasInvolvedLocationFilter,
		hasScriptFilter,
		scriptFilter,
		liveScriptIds,
		connectivity,
		characterAppearance,
	]);

	/** Scene/Act counter: each one's position in canonical SCRIPT order,
	 *  independent of the on-screen sort/direction, so reversing the sort
	 *  flips which number lands on which row. Built from `records` (the
	 *  current search/filter set), so numbering stays dense under a filter.
	 *  Orphans (no heading/section in the script) have no script position:
	 *  they're left out and their rows show no number. */
	const scriptOrder = useMemo(() => {
		if (type !== 'scene' && type !== 'act') return new Map<string, number>();
		const canonical = [...records]
			.filter((r) => !liveScriptIds || liveScriptIds.has(r.type === 'scene' ? r.sceneId : r.actId))
			.sort((a, b) => compare(a, b, 'order'));
		return new Map(canonical.map((r, i) => [r.path, i + 1]));
	}, [records, type, liveScriptIds]);

	// Locations nest under their parentLocation, items under their original (a
	// character-specific copy under the item it derives from). Searching flattens
	// the list — a match shouldn't hide inside a collapsed parent. Cycles fall
	// back to top level.
	const nested = (type === 'location' || type === 'item') && query === '';
	// GM projects: events group under their Decision Point exactly the same
	// way locations group under their Region — an extra top layer, not a
	// parent/child chain of their own the way sublocations/item-copies are.
	const groupsByDecisionPoint = type === 'event' && query === '';
	// Writer projects: scenes/chapters group under their act, in script/book
	// order — same extra top layer again.
	const groupsByAct = (type === 'scene' || type === 'chapter') && query === '';
	const grouped = nested || groupsByDecisionPoint || groupsByAct;
	/** Everything there is of the type is listed. */
	const unfiltered = project !== null && records.length === plugin.indexer.getAll(type, project.root).length;
	const parentLinkOf = (r: EntityRecord): string | null =>
		type === 'item' ? r.itemOrigin : r.parentLocation;
	const { roots, childrenOf } = useMemo(() => {
		const childrenOf = new Map<string, EntityRecord[]>();
		const roots: EntityRecord[] = [];
		if (!grouped) return { roots: records, childrenOf };
		let topLevel: EntityRecord[];
		if (nested) {
			const byPath = new Map(records.map((r) => [r.path, r]));
			const parentInList = (r: EntityRecord): EntityRecord | null => {
				const link = parentLinkOf(r);
				const parent = link !== null ? plugin.indexer.resolve(link, r.path) : null;
				return parent && parent.path !== r.path && byPath.has(parent.path)
					? byPath.get(parent.path) ?? null
					: null;
			};
			const inCycle = (r: EntityRecord): boolean => {
				const seen = new Set([r.path]);
				let cur: EntityRecord | null = parentInList(r);
				while (cur) {
					if (seen.has(cur.path)) return true;
					seen.add(cur.path);
					cur = parentInList(cur);
				}
				return false;
			};
			// Sublocation (or item-copy) nesting: children hang under their parent;
			// everything else is a top-level record.
			topLevel = [];
			for (const r of records) {
				const parent = !inCycle(r) ? parentInList(r) : null;
				if (parent) {
					if (!childrenOf.has(parent.path)) childrenOf.set(parent.path, []);
					childrenOf.get(parent.path)?.push(r);
				} else {
					topLevel.push(r);
				}
			}
		} else {
			// Events have no self-nesting chain of their own — the whole list is
			// "top level" going into the Decision Point grouping below.
			topLevel = records;
		}
		// One extra top layer over the list: each record nests under its head
		// (a Region, a Decision Point, an act), the rest under an "Unspecified"
		// stub at the end. No head at all → the plain flat list. `empty` are the
		// heads with nothing under them: Regions and Decision Points have no
		// list of their own, so this is where they're found.
		const groupUnder = (
			root: string,
			headOf: (r: EntityRecord) => EntityRecord | null,
			byHead: (a: EntityRecord, b: EntityRecord) => number,
			stub: { path: string; name: string; type: EntityType },
			empty: readonly EntityRecord[] = []
		) => {
			const groups = new Map<string, { head: EntityRecord | null; members: EntityRecord[] }>(
				empty.map((head) => [head.path, { head, members: [] }])
			);
			for (const r of topLevel) {
				const head = headOf(r);
				const key = head?.path ?? stub.path;
				if (!groups.has(key)) groups.set(key, { head, members: [] });
				groups.get(key)?.members.push(r);
			}
			const heads = [...groups.values()]
				.map((g) => g.head)
				.filter((h): h is EntityRecord => h !== null)
				.sort(byHead);
			if (heads.length === 0) return { roots: topLevel, childrenOf };
			for (const head of heads) {
				roots.push(head);
				childrenOf.set(head.path, groups.get(head.path)?.members ?? []);
			}
			const unspec = groups.get(stub.path);
			if (unspec) {
				roots.push({ ...pcGroupStub(root), ...stub });
				childrenOf.set(stub.path, unspec.members);
			}
			return { roots, childrenOf };
		};
		const headOfType = (link: string | null, from: string, headType: EntityType) => {
			const head = link ? plugin.indexer.resolve(link, from) : null;
			return head?.type === headType ? head : null;
		};
		const byName = (a: EntityRecord, b: EntityRecord) => a.name.localeCompare(b.name);
		if (type === 'location' && project) {
			return groupUnder(project.root, (m) => headOfType(m.region, m.path, 'region'), byName, {
				path: UNSPEC_REGION,
				name: t('view.list.unspecifiedRegion'),
				type: 'region',
			}, unfiltered ? plugin.indexer.getAll('region', project.root) : []);
		}
		if (type === 'event' && project) {
			return groupUnder(project.root, (ev) => headOfType(ev.decisionPoint, ev.path, 'decisionPoint'), byName, {
				path: UNSPEC_DECISION_POINT,
				name: t('view.list.unspecifiedDecisionPoint'),
				type: 'decisionPoint',
			}, unfiltered ? plugin.indexer.getAll('decisionPoint', project.root) : []);
		}
		if (groupsByAct && project) {
			return groupUnder(
				project.root,
				(r) => headOfType(type === 'scene' ? r.sceneAct : r.chapterAct, r.path, 'act'),
				(a, b) => compare(a, b, 'order'),
				{ path: UNSPEC_ACT, name: t('view.list.noAct'), type: 'act' }
			);
		}
		return { roots: topLevel, childrenOf };
	}, [plugin.indexer, version, records, nested, groupsByDecisionPoint, groupsByAct, grouped, unfiltered, type, project]);

	const isCollapsed = (path: string) =>
		collapseOverride.get(path) ?? (childrenOf.get(path)?.length ?? 0) > 5;
	const setAllCollapsed = (value: boolean) =>
		setCollapseOverride(new Map([...childrenOf.keys()].map((p) => [p, value])));
	const toggleCollapsed = (path: string) => {
		const next = new Map(collapseOverride);
		next.set(path, !isCollapsed(path));
		setCollapseOverride(next);
	};

	if (!project) {
		return (
			<ViewShell view={view} project={null} title={entityPlural(type)}>
				{noProjectMessage()}
			</ViewShell>
		);
	}

	/** A group's own heading that stands for no note has no menu either. */
	const isStub = (r: EntityRecord) =>
		r.path === UNSPEC_REGION || r.path === UNSPEC_DECISION_POINT || r.path === UNSPEC_ACT;
	const allCollapsed = [...childrenOf.keys()].every((p) => isCollapsed(p));
	const involvedFilterRecords = eventInvolvedFilter
		.map((p) => plugin.indexer.get(p))
		.filter((r): r is EntityRecord => r != null);
	const locationFilterRecord = eventLocation !== null ? plugin.indexer.get(eventLocation) : undefined;

	// Nothing here at all, not just filtered away.
	const noneYet = unfiltered && roots.length === 0;
	// The tutorial: this list leads on to its step when the step happens on
	// one of its records' pages — light the rows.
	const listPage = tutorialListPageOf(type);
	const tutorialStep = currentTutorialStep(project.config);
	const tutOpenRow = tutorialStep !== null && tutorialRoute(tutorialStep, listPage) === 'list';
	// The cue goes on the first row of the list's own type — inside a group
	// when the list groups under headers (scenes under acts, locations under
	// regions, events under Decision Points), never on a header.
	const firstOfType = (rows: readonly EntityRecord[]): EntityRecord | undefined => {
		for (const r of rows) {
			if (r.type === type) return r;
			const inside = firstOfType(childrenOf.get(r.path) ?? []);
			if (inside) return inside;
		}
		return undefined;
	};
	const cueRowPath = firstOfType(roots)?.path;
	const newButton = (
		<button
			className="mod-cta"
			onClick={() =>
				new CreateEntityModal(plugin, type, project, {
					// Open through the view so this list is recorded as the
					// origin — the new entity page's Back returns here.
					onCreated: (file) => view.openEntity(file.path),
				}).open()
			}
		>
			{newEntityTitle(type)}
		</button>
	);
	const toolbar = (
		<>
			<SearchField placeholder={t('project.common.searchPlaceholder')} value={query} onChange={setQuery} />
			<select className="dropdown" value={sort} onChange={(e) => setSort(e.target.value as SortMode)}>
				{scripted ? (
					<option value="order">
						{t(features(project?.config).book ? 'view.list.sort.bookOrder' : 'view.list.sort.scriptOrder')}
					</option>
				) : null}
				{type === 'character' && characterAppearance ? (
					<option value="appearance">{t('view.list.sort.appearance')}</option>
				) : null}
				{type !== 'session' ? <option value="name">{t('view.list.sort.name')}</option> : null}
				<option value="created">{t('view.list.sort.created')}</option>
				<option value="modified">{t('view.list.sort.modified')}</option>
				{dated ? <option value="date">{t('view.list.sort.date')}</option> : null}
			</select>
			<IconButton
				icon={sortAsc ? 'arrow-up-narrow-wide' : 'arrow-down-wide-narrow'}
				label={t('view.list.reverseOrder')}
				onClick={() => setSortAsc(!sortAsc)}
			/>
			{vocab.length > 0 ? (
				<select className="dropdown" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
					<option value="">{t('view.list.allTags')}</option>
					{vocab.map((tag) => (
						<option key={tag} value={tag}>
							{tag}
						</option>
					))}
				</select>
			) : null}
			{type === 'quest' ? (
				<>
					<select
						className="dropdown"
						value={questStatus}
						onChange={(e) => setQuestStatus(e.target.value)}
					>
						<option value="">{t('view.list.allStatuses')}</option>
						<option value="active">{t('view.list.active')}</option>
						{QUEST_OUTCOMES.map((o) => (
							<option key={o} value={o}>
								{questOutcomeLabel(o)}
							</option>
						))}
					</select>
					<IconButton
						icon={questView === 'list' ? 'layout-grid' : 'list'}
						label={questView === 'list' ? t('view.list.cardView') : t('view.list.listViewLabel')}
						onClick={() => setQuestView(questView === 'list' ? 'cards' : 'list')}
					/>
				</>
			) : null}
			{filterable ? (
				<div className="loom-list-filter-anchor" ref={filterPanelRef}>
					<IconButton
						icon="filter"
						label={filterPanelOpen ? t('view.list.hideFilters') : t('view.list.filterLabel')}
						active={filterPanelOpen || eventInvolvedFilter.length > 0 || eventLocation !== null || scriptFilter}
						onClick={() => setFilterPanelOpen(!filterPanelOpen)}
					/>
					{filterPanelOpen ? (
						<div className="loom-filter-pop loom-list-filter-pop">
							{hasInvolvedLocationFilter ? (
								<>
									<Field label={t('view.list.involvedLabel')}>
										<div className="loom-chips">
											{involvedFilterRecords.map((r) => (
												<EntityChip
													key={r.path}
													plugin={plugin}
													record={r}
													onOpen={() => view.openEntity(r.path)}
													onRemove={() => setEventInvolvedFilter(eventInvolvedFilter.filter((p) => p !== r.path))}
													removeLabel={t('view.list.clearInvolvedFilter')}
												/>
											))}
											<SearchableSelect
												quiet
												placeholder={t('view.list.addInvolvedPlaceholder')}
												options={plugin.indexer
													.getAll(undefined, project.root)
													.filter(
														(c) =>
															roleOf(c.type) === null &&
															c.type !== 'location' &&
															c.type !== 'decisionPoint' &&
															!eventInvolvedFilter.includes(c.path)
													)
													.sort((a, b) => a.name.localeCompare(b.name))
													.map((c) => ({ value: c.path, label: c.name }))}
												onPick={(path) => setEventInvolvedFilter([...eventInvolvedFilter, path])}
											/>
										</div>
									</Field>
									<Field label={entityLabel('location')}>
										{locationFilterRecord ? (
											<div className="loom-chips">
												<EntityChip
													plugin={plugin}
													record={locationFilterRecord}
													label={locationLabel(locationFilterRecord, plugin)}
													onOpen={() => view.openEntity(locationFilterRecord.path)}
													onRemove={() => setEventLocation(null)}
													removeLabel={t('view.list.clearLocationFilter')}
												/>
											</div>
										) : (
											<SearchableSelect
												quiet
												placeholder={t('view.list.filterByLocationPlaceholder')}
												options={plugin.indexer
													.getAll('location', project.root)
													.sort((a, b) => a.name.localeCompare(b.name))
													.map((c) => ({ value: c.path, label: locationLabel(c, plugin) }))}
												onPick={(path) => setEventLocation(path)}
											/>
										)}
									</Field>
								</>
							) : null}
							{hasScriptFilter ? (
								<label className="loom-check">
									<input type="checkbox" checked={scriptFilter} onChange={() => setScriptFilter(!scriptFilter)} />
									{t('view.list.notInScript')}
								</label>
							) : null}
						</div>
					) : null}
				</div>
			) : null}
			{grouped && childrenOf.size > 0 ? (
				<IconButton
					icon={allCollapsed ? 'list-chevrons-up-down' : 'list-chevrons-down-up'}
					label={allCollapsed ? t('view.list.expandAll') : t('view.list.collapseAll')}
					onClick={() => setAllCollapsed(!allCollapsed)}
				/>
			) : null}
			<div className="loom-shell-spacer" />
			{type === 'location' ? (
				<AddButton
					icon={MAPS_ICON}
					label={mapsLabel()}
					onClick={() => view.navigateTo(VIEW_MAP, { project: project.root })}
				/>
			) : null}
			{type === 'session' ? (
				<AddButton
					icon={STORY_ICON}
					label={storyLabel()}
					onClick={() => view.navigateTo(VIEW_STORY, { project: project.root })}
				/>
			) : null}
			{newButton}
		</>
	);

	/** A scene's own recognized cast, resolved from `sceneCast`. */
	const sceneCastOf = (r: EntityRecord): EntityRecord[] =>
		plugin.indexer.resolveAll(r.sceneCast, r.path);
	/** An act's cast: the union of every scene's cast under it, in
	 *  first-seen order — acts don't carry their own cast field, this
	 *  reads it straight off the scenes that point at them via `sceneAct`. */
	const actCastOf = (r: EntityRecord): EntityRecord[] => {
		const seen = new Map<string, EntityRecord>();
		for (const sc of plugin.indexer.membersOfAct(r, 'scene')) {
			for (const c of sceneCastOf(sc)) seen.set(c.path, c);
		}
		return [...seen.values()];
	};

	/** One row: what the note is called, how it stands, then what it says. */
	const row = (r: EntityRecord, depth: number) => {
		const hasChildren = grouped && (childrenOf.get(r.path)?.length ?? 0) > 0;
		const stub = isStub(r);
		// An act heading a scene/chapter group is a group header, not a listed act.
		const actHeader = groupsByAct && depth === 0;
		const cast = actHeader ? [] : r.type === 'scene' ? sceneCastOf(r) : r.type === 'act' ? actCastOf(r) : [];
		// A character-specific item copy carries its owner as a chip.
		const owner = r.type === 'item' && r.itemOwner ? plugin.indexer.resolve(r.itemOwner, r.path) : null;
		const chips = owner ? [owner] : cast;
		const open = (newTab: boolean) => (stub ? toggleCollapsed(r.path) : view.openEntity(r.path, newTab));
		return (
			<div
				key={r.path}
				className={cx('loom-row', r.type !== type && 'loom-row-head')}
				onClick={(e) => open(wantsNewTab(e))}
				onAuxClick={(e) => {
					if (e.button === 1) open(true);
				}}
				onContextMenu={(e) => {
					e.preventDefault();
					if (!stub) entityMenu(plugin, project, r).showAtMouseEvent(e.nativeEvent);
				}}
			>
				<div className="loom-row-main">
					{/* Where anything folds, every row keeps the arrow's place: the
					    names line up on each level. */}
					{grouped && childrenOf.size > 0 ? (
						hasChildren ? (
							<CaretButton
								open={!isCollapsed(r.path)}
								label={t(isCollapsed(r.path) ? 'view.list.expandRow' : 'view.list.collapseRow')}
								onClick={() => toggleCollapsed(r.path)}
							/>
						) : (
							<span className="loom-row-caret" aria-hidden="true" />
						)
					) : null}
					{(r.type === 'scene' || r.type === 'act') && !actHeader ? (
						<span className="loom-writer-row-num">{scriptOrder.get(r.path)}</span>
					) : null}
					{/* Always reserved (even blank) so the title's start position
					    doesn't shift for a forced heading with no INT./EXT. */}
					{r.type === 'scene' ? <span className="loom-scene-row-intext">{r.sceneIntExt}</span> : null}
					<NameLink className="loom-row-name" text={recordLabel(r, project)} onOpen={open} />
					{tutOpenRow && r.path === cueRowPath ? (
						<StartCue side="left" text={t(ROW_CUES[type] ?? 'tutorial.continueHere')} />
					) : null}
					{hasChildren ? <span className="loom-count">{childrenOf.get(r.path)?.length}</span> : null}
				</div>
				<div className="loom-row-rest">
					{r.type === 'quest'
						? r.loomTags.map((tag) => <QuestTagChip key={tag} plugin={plugin} tag={tag} />)
						: r.loomTags.map((tag) => <Tag key={tag} label={tag} />)}
					{r.type === 'quest' && r.questOutcome !== '' ? <Tag label={questOutcomeLabel(r.questOutcome)} /> : null}
					{/* Every character's Alive state is tracked, not just PCs. */}
					{r.type === 'character' && !r.alive ? <Tag icon="skull" label={t('view.list.deadChip')} /> : null}
					{r.type === 'event' && features(project.config).eventPlanning ? (
						<Tag icon={EVENT_KIND_ICONS[r.eventKind]} label={eventStatusLabel(r.eventKind)} />
					) : null}
					{hasScriptFilter && isOrphan(r) ? <Tag icon="unlink" label={t('view.list.notInScript')} /> : null}
					{chips.length > 0 ? (
						// Stops a chip click from bubbling into the row's own onClick,
						// which would open THIS scene/act instead of the character.
						<div className="loom-chips loom-row-chips" onClick={(e) => e.stopPropagation()}>
							{chips.map((c) => (
								<EntityChip key={c.path} plugin={plugin} record={c} onOpen={() => view.openEntity(c.path)} />
							))}
						</div>
					) : null}
					{r.storyDate !== '' ? <span className="loom-row-date">{r.storyDate}</span> : null}
					<span className="loom-row-desc">{notesPreview(r, plugin)}</span>
				</div>
				{stub ? (
					<span className="loom-more" aria-hidden="true" />
				) : (
					<MoreButton menu={() => entityMenu(plugin, project, r)} />
				)}
			</div>
		);
	};

	// Each nesting level hangs off its own vertical line: a `.loom-subtree`
	// wraps a parent's children, and each child with children of its own gets a
	// further nested subtree.
	const renderSubtree = (parent: EntityRecord, depth: number): ReactElement | null => {
		if (!grouped || isCollapsed(parent.path)) return null;
		const children = childrenOf.get(parent.path) ?? [];
		if (children.length === 0) return null;
		return (
			<div key={parent.path + ':subtree'} className="loom-subtree">
				{children.map((child) => (
					<Fragment key={child.path}>
						{row(child, depth)}
						{renderSubtree(child, depth + 1)}
					</Fragment>
				))}
			</div>
		);
	};
	const rows: ReactElement[] = [];
	for (const r of roots) {
		rows.push(row(r, 0));
		const sub = renderSubtree(r, 1);
		if (sub) rows.push(sub);
	}

	return (
		<ViewShell
			view={view}
			project={project}
			title={entityPlural(type)}
			railActive={type}
			toolbar={noneYet ? undefined : toolbar}
			tutorialPage={listPage}
		>
			{noneYet ? (
				<EmptyPage
					icon={ENTITY_META[type].icon}
					color={plugin.settings.nodeColors[type]}
					text={
						<>
							{t(`view.list.empty.${type}`, { beats: entityPlural(projectRoleType(project.config, 'beat')).toLowerCase() })}
							{features(project.config).script && (type === 'character' || type === 'location')
								? ` ${t(`view.list.empty.${type}Script`)}`
								: null}
						</>
					}
				>
					{newButton}
				</EmptyPage>
			) : roots.length === 0 ? (
				<div className="loom-empty">{t('common.noMatches')}</div>
			) : type === 'quest' && questView === 'cards' ? (
				<div className="loom-cards">
					{records.map((q) => (
						<QuestCard
							key={q.path}
							plugin={plugin}
							project={project}
							quest={q}
							status
							onOpen={(path) => view.openEntity(path)}
							menu={() => entityMenu(plugin, project, q)}
						/>
					))}
				</div>
			) : (
				<div className="loom-list" data-tutorial-target={tutOpenRow ? '' : undefined}>
					{rows}
				</div>
			)}
		</ViewShell>
	);
}
