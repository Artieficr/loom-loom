import { EntityRecord, TimelineDef, seqKey } from './types';
import type { LoomIndexer, ProjectDef } from './indexer';
import { features, projectRoleType, projectTypes, roleOf } from './project-kind';
import { StoryCalendar, StorySpot, dateKey, dateSpot, storedSpot } from './story-date';

/**
 * One column of the chronological layout: an anchor (a Session in a player/GM
 * project, an Act in a writer one — or a stray beat connected to no anchor)
 * owning the column, with its connected beats (Events / Scenes) stacked
 * beneath. Both the timeline view and the graph view derive horizontal
 * ordering from this, so the two stay consistent by construction. Membership
 * is any connection between the beat and the anchor — a typed relationship
 * (declared on either side) or a plain [[wikilink]]; beats respect their
 * anchor above all other connections. This is the order things are TOLD in;
 * `buildWorld` below is the order they happened in.
 *
 * Which types play those roles comes from the project's kind, never from a
 * literal here — see project-kind.ts.
 */
export interface TimelineColumn {
	anchor: EntityRecord;
	events: EntityRecord[];
}

export function bySortKey(a: EntityRecord, b: EntityRecord): number {
	const ka = a.date?.sortKey ?? Number.POSITIVE_INFINITY;
	const kb = b.date?.sortKey ?? Number.POSITIVE_INFINITY;
	return ka === kb ? a.name.localeCompare(b.name) : ka - kb;
}

/** Anchors that aren't dated (acts) order by their manual `loomSeq` stamp,
 *  falling back to creation order so an unstamped one still lands sensibly. */
function bySequence(a: EntityRecord, b: EntityRecord): number {
	const ka = seqKey(a);
	const kb = seqKey(b);
	return ka === kb ? a.name.localeCompare(b.name) : ka - kb;
}

function matchesDef(record: EntityRecord, def: TimelineDef | null): boolean {
	if (!def) return true;
	if (!def.types.includes(record.type)) return false;
	if (def.tags.length > 0 && !def.tags.some((t) => record.loomTags.includes(t))) return false;
	return true;
}

export function buildColumns(
	indexer: LoomIndexer,
	def: TimelineDef | null,
	projectRoot: string,
	/** When set, only sessions/events whose path is in it are placed — used by
	 *  the graph's "separate graph" filter to lay out a hand-picked subgraph. */
	restrictTo?: ReadonlySet<string>
): TimelineColumn[] {
	const allow = (r: EntityRecord) => restrictTo === undefined || restrictTo.has(r.path);
	const config = indexer.getProjectByRoot(projectRoot)?.config;
	const anchorType = projectRoleType(config, 'anchor');
	const sessions = indexer
		.getAll(anchorType, projectRoot)
		.filter((r) => matchesDef(r, def) && allow(r));
	// Every beat type the project holds: a writer's background events come along
	// with its scenes.
	const events = projectTypes(config)
		.filter((type) => roleOf(type) === 'beat')
		.flatMap((type) => indexer.getAll(type, projectRoot))
		.filter((r) => matchesDef(r, def) && allow(r));

	const columns = new Map<string, TimelineColumn>();
	for (const session of sessions) {
		columns.set(session.path, { anchor: session, events: [] });
	}

	const strays: EntityRecord[] = [];
	for (const event of events) {
		// A beat can span several anchors — it stacks in every matching column
		// (the def filter may exclude some of them).
		const seen = new Set<string>();
		const eventColumns = indexer
			.getConnections(event.path)
			.filter((c) => c.record.type === anchorType)
			.filter((c) => (seen.has(c.record.path) ? false : (seen.add(c.record.path), true)))
			.map((c) => columns.get(c.record.path))
			.filter((c): c is TimelineColumn => c !== undefined);
		if (eventColumns.length > 0) {
			for (const column of eventColumns) column.events.push(event);
		} else {
			strays.push(event);
		}
	}

	return [
		...sessions.sort(anchorOrder(config)).flatMap((s) => columns.get(s.path) ?? []),
		// Told nowhere, so after everything that is.
		...strays.sort(bySequence).map((anchor) => ({ anchor, events: [] })),
	];
}

/** Sessions order by the day they were played, acts by their place in the script. */
function anchorOrder(config: ProjectDef['config'] | undefined): (a: EntityRecord, b: EntityRecord) => number {
	return features(config).anchorOrder === 'sequence' ? bySequence : bySortKey;
}

/** The project's calendar with the story's present filled in: when none is
 *  set, it's the furthest date a session or act carries. */
export function storyCalendar(indexer: LoomIndexer, project: ProjectDef): StoryCalendar {
	const cal = project.config.calendar;
	if (cal.present !== '') return cal;
	let present = '';
	let furthest = Number.NEGATIVE_INFINITY;
	for (const r of indexer.getAll(projectRoleType(project.config, 'anchor'), project.root)) {
		const spot = dateSpot(r.storyDate, cal);
		if (spot?.absolute && spot.pos > furthest) {
			furthest = spot.pos;
			present = r.storyDate;
		}
	}
	return present === '' ? cal : { ...cal, present };
}

/** A date, with everything that happened then. */
export interface WorldDate {
	/** `dateKey` of its text, `#<stored place>` without one, '' for Now. */
	key: string;
	/** As written; '' for Now and for a place picked by hand. */
	date: string;
	records: EntityRecord[];
}

/** A date with a place on the World timeline. */
export interface WorldColumn extends WorldDate {
	spot: StorySpot;
}

export interface World {
	/** Past to future. Now is always one of them, holding the sessions or acts
	 *  without a date: they happen when they're told. */
	columns: WorldColumn[];
	/** Dates Loom can't read, until they're placed by hand. */
	unread: WorldDate[];
	/** Events that are told nowhere and have no date. */
	undated: EntityRecord[];
}

/** The project in the order things happened. Notes with the same date share
 *  one column. */
export function buildWorld(indexer: LoomIndexer, project: ProjectDef): World {
	const cal = storyCalendar(indexer, project);
	const now: WorldColumn = { key: '', date: '', spot: { pos: 0, absolute: false }, records: [] };
	const dates = new Map<string, EntityRecord[]>();
	const undated: EntityRecord[] = [];
	for (const type of projectTypes(project.config)) {
		if (roleOf(type) === null) continue;
		for (const r of indexer.getAll(type, project.root)) {
			if (r.storyDate !== '' || r.storyPos !== null) {
				const key = r.storyDate !== '' ? dateKey(r.storyDate) : `#${r.storyPos}`;
				(dates.get(key) ?? dates.set(key, []).get(key))?.push(r);
			} else if (roleOf(type) === 'anchor') now.records.push(r);
			else if (
				type === 'event' &&
				!indexer.getConnections(r.path).some((c) => roleOf(c.record.type) === 'anchor')
			) {
				undated.push(r);
			}
		}
	}
	const columns = [now];
	const unread: WorldDate[] = [];
	for (const [key, records] of dates) {
		const spot = placeOf(records, cal);
		if (spot?.pos === 0) now.records.push(...records);
		else if (spot) columns.push({ key, date: records[0].storyDate, spot, records });
		else unread.push({ key, date: records[0].storyDate, records });
	}
	const order = sameDateOrder(project);
	for (const { records } of [...columns, ...unread]) records.sort(order);
	columns.sort((a, b) => a.spot.pos - b.spot.pos || a.key.localeCompare(b.key));
	return { columns, unread, undated: undated.sort(order) };
}

/** The order of notes that share a date: sessions or acts as they're told, then
 *  the rest by hand. */
export function sameDateOrder(project: ProjectDef): (a: EntityRecord, b: EntityRecord) => number {
	const anchors = anchorOrder(project.config);
	return (a, b) => {
		const [ra, rb] = [roleOf(a.type), roleOf(b.type)];
		if (ra !== rb) return ra === 'anchor' ? -1 : 1;
		return ra === 'anchor' ? anchors(a, b) : bySequence(a, b);
	};
}

/** Every note of the project's chronology in the order things happened, as path
 *  → rank: what is told in a session or an act comes along with it, unless it
 *  has a date of its own. Notes without a place are left out. */
export function worldOrder(indexer: LoomIndexer, project: ProjectDef): Map<string, number> {
	const order = new Map<string, number>();
	const add = (r: EntityRecord) => {
		if (!order.has(r.path)) order.set(r.path, order.size);
	};
	for (const { records } of buildWorld(indexer, project).columns) {
		for (const r of records) {
			add(r);
			if (roleOf(r.type) !== 'anchor') continue;
			indexer
				.getConnections(r.path)
				.map((c) => c.record)
				.filter((b) => roleOf(b.type) === 'beat' && b.storyDate === '' && b.storyPos === null)
				.sort(bySequence)
				.forEach(add);
		}
	}
	return order;
}

/** Where notes sharing a date sit: a place picked by hand (the latest one, if
 *  a sync left several), else what the date reads as. */
export function placeOf(records: readonly EntityRecord[], cal: StoryCalendar): StorySpot | null {
	let placed: EntityRecord | null = null;
	for (const r of records) if (r.storyPos !== null && (!placed || r.modified > placed.modified)) placed = r;
	return placed?.storyPos != null ? storedSpot(placed.storyPos, cal) : dateSpot(records[0].storyDate, cal);
}
