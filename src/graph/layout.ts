import { EntityRecord, EntityType, bySeq } from '../types';
import { recordLabel } from '../display';
import { TimelineColumn, buildColumns } from '../columns';
import { LoomIndexer } from '../indexer';
import { EdgeRoute, LANE_EPSILON, RoutedEdge, packLanes } from './routing';
import { roleOf } from '../project-kind';

/** Which row a node sits in. `anchor` = the column-owning row (Sessions /
 *  Acts), `beat` = the row stacked beneath it (Events / Scenes),
 *  `global` = the fixed lower layers. Structural, not an entity type. */
export type NodeKind = 'anchor' | 'beat' | 'global';

export interface LayoutNode {
	id: string;
	record: EntityRecord;
	/** Home position the node springs back to. */
	x: number;
	y: number;
	kind: NodeKind;
	/** Vertical zone: 0 = timeline rows, k ≥ 1 = global layer k−1. */
	zone: number;
}

export interface GraphLayout {
	nodes: LayoutNode[];
	edges: RoutedEdge[];
	neighbors: Map<string, Set<string>>;
	width: number;
	height: number;
}

const COL_WIDTH = 170;
const MARGIN_X = 110;
const SESSION_Y = 80;
const EVENT_Y0 = 180;
const EVENT_DY = 90;
const GLOBAL_MIN_SPACING = 150;
/** Min horizontal distance (px) between a multi-session event and other nodes in its row. */
const MULTI_CLEARANCE = 100;
/** Sublocation grid width: a parent's sublocations sit SUB_COLS wide under
 *  it, wrapping to further rows (the 5th starts row two, the 9th row three…). */
const SUB_COLS = 4;
/** GM projects: horizontal spacing between a session's own Decision Points,
 *  fanned out in a row centered under it (n=1 sits exactly on the session's
 *  own x). Narrower than COL_WIDTH — DPs don't need a full session column's
 *  worth of room, just enough to keep labels from colliding. */
const DP_FAN_SPACING = 110;

/** Default/minimum distance between parallel vertical trunk lanes —
 *  overridable per call via `computeGraphLayout`'s `trunkGap` (settings.graphTrunkGap). */
const LANE_GAP = 10;
/** Default/minimum distance between parallel horizontal lanes in a band —
 *  overridable per call via `computeGraphLayout`'s `lineGap` (settings.graphLineGap). */
const Y_GAP = 10;
/** x padding a corridor keeps around its lane block. */
const CORRIDOR_PAD = 35;
/** Horizontal spread between neighboring diagonal fan entries into one node. */
const FAN_GAP = 14;
/** Half-width of the space one node side offers its fan — wider fans would
 *  reach into row neighbors. */
const FAN_MAX = 55;
/** Connections that fit on one node side without overlapping (spaced FAN_GAP
 *  across the side's 2×FAN_MAX). Beyond this the side is full: the spread
 *  compresses evenly across the available width and overlap is accepted. */
const FAN_CAP = Math.floor((2 * FAN_MAX) / FAN_GAP) + 1;
/** Fan spacing for `n` connections on one side: full FAN_GAP while they fit,
 *  evenly compressed once the side's capacity is exceeded. */
const fanStep = (n: number) => (n <= FAN_CAP ? FAN_GAP : (2 * FAN_MAX) / (n - 1));
/** y drop from a node's center to the top of its outgoing trunks — the exit
 *  diagonals end here (mirror of APPROACH_BOTTOM on the entry side). */
const DEPART_DROP = 36;
/** Average glyph width as a fraction of the label font size — used to
 *  estimate label pixel widths for the checker pass. */
const LABEL_CHAR_W = 0.58;
/** A node's name takes two lines at most, of this many letters each. */
const LABEL_LINE_CHARS = 16;
/** Horizontal breathing room between two neighboring labels (px). */
const LABEL_PAD = 8;
/** x clearance a trunk keeps from any node center it passes. */
const TRUNK_CLEAR = 26;
/** Minimum height of the band between two rows. */
const MIN_BAND = 140;
/** Band top inset before the first U lane (clears the upper row's labels). */
const U_TOP = 48;
/** Band bottom inset from the lower row to the base approach line. */
const APPROACH_BOTTOM = 36;
/** Gap between the U-lane block and the approach-lane block of one band. */
const BAND_MID = 24;

/** A node's name as it's drawn: on one line, or broken in two where the lines
 *  come out most even. What doesn't fit ends in "…". */
export function labelLines(label: string): string[] {
	if (label.length <= LABEL_LINE_CHARS) return [label];
	const words = label.split(' ');
	let lines = [label];
	for (let i = 1; i < words.length; i++) {
		const split = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
		if (lines.length === 1 || Math.max(...split.map((l) => l.length)) < Math.max(...lines.map((l) => l.length))) {
			lines = split;
		}
	}
	return lines.map((l) => (l.length > LABEL_LINE_CHARS ? l.slice(0, LABEL_LINE_CHARS - 1).trimEnd() + '…' : l));
}

interface RawEdge {
	a: string;
	b: string;
	relType: string;
	/** Which endpoint's note declares the relationship (both = mutual). */
	declaredByA: boolean;
	declaredByB: boolean;
}

interface Placement {
	nodes: Map<string, LayoutNode>;
	/** Final x of each timeline column. */
	colX: number[];
	/** Timeline node id → its column index (multi-session events: nearest). */
	colOf: Map<string, number>;
	/** Baseline below the deepest event stack; global bands start here. */
	eventsBottom: number;
	/** Global rows top→bottom (only non-empty layer types). */
	layers: LayoutNode[][];
}

type EdgeKind = 'direct' | 'fan' | 'rowU';

interface CEdge {
	upper: LayoutNode;
	lower: LayoutNode;
	relType: string;
	/** Arrowhead at the upper/lower endpoint (declared by the other one). */
	arrowUpper: boolean;
	arrowLower: boolean;
	kind: EdgeKind;
	/** Band index a rowU belongs to; -1 = the band above the sessions row. */
	uBand: number;
	corridor: number | null;
	laneX: number;
	departY: number;
	approachY: number;
	fanOffset: number;
	uY: number;
	/** rowU turn-point x offsets relative to each endpoint. */
	uOffUpper: number;
	uOffLower: number;
	needsRun: boolean;
}

/**
 * Layered layout with orthogonal edge routing:
 * - row 0: sessions, ordered chronologically (same column order as the
 *   timeline strip — both derive from `buildColumns`);
 * - row 1: events, stacked beneath their linked session's column; events
 *   linked to several sessions centered between them; unlinked events
 *   anchoring their own column;
 * - below: one row per global entity type, order configurable in settings;
 *   x is the barycenter of each node's connections with a min-spacing sweep.
 *
 * Edges are routed orthogonally (see routing.ts): trunk lanes live in the
 * corridors between columns, which widen to fit their lane count (`the
 * "spread branching-heavy columns" rule`); horizontal runs and same-row U
 * shapes get per-edge y-lanes in the bands between rows; both endpoints of
 * every cross-row edge attach with a diagonal fan segment (unified angled
 * style), spread across the node side up to its capacity (FAN_CAP) and
 * compressed into overlap beyond it.
 */
export function computeGraphLayout(
	indexer: LoomIndexer,
	projectRoot: string,
	layerOrder: readonly EntityType[],
	/** Distance (px) between parallel horizontal connection lines — keeps them
	 *  from overlapping. Defaults to the layout's own baseline spacing. */
	lineGap: number = Y_GAP,
	/** Drag-reordered x positions of unconnected global nodes (note path → world
	 *  x). Connected nodes ignore it — their connection forces win. */
	manualX?: ReadonlyMap<string, number>,
	/** Min distance (px) between parallel vertical trunk lines. */
	trunkGap: number = LANE_GAP,
	/** Node-label font size (px) under the current text-size setting — label
	 *  overlap estimates (the checker pass) scale with it. */
	labelFontPx: number = 12.8,
	/** Drag-dropped y positions — honored for fully-unconnected nodes only,
	 *  so they can sit anywhere within their layer's space. */
	manualY?: ReadonlyMap<string, number>,
	/** When set, only these entity paths are laid out (the graph filter's
	 *  "separate graph" mode) — the rest are dropped entirely. */
	restrictTo?: ReadonlySet<string>,
	/** GM projects only (`features(config).eventPlanning`) — whether an
	 *  Event's status (`eventKind`) drives its edge line style
	 *  (dashed/locked). Player events have no status (`eventKind === ''`) and
	 *  must stay solid, so callers pass this explicitly; default `false`. */
	gmEventStyling: boolean = false
): GraphLayout {
	const { raw, neighbors } = collectEdges(indexer, projectRoot, restrictTo);

	// Round 1: provisional placement with default corridors, only to learn how
	// many trunk lanes each corridor must fit.
	const prelim = placeNodes(indexer, projectRoot, layerOrder, null, neighbors, manualX, 0, restrictTo);
	const demand = corridorDemand(classifyEdges(raw, prelim), trunkGap);

	// Leading pad: how far the widest global row overhangs the timeline span,
	// halved. Pushing the timeline right by that much lets the widest row (still
	// clamped to the real left margin) center under the timeline rather than
	// left-aligning; narrower rows and the sessions center on the same axis. Row
	// widths are intrinsic in the prelim, so measuring them there is exact.
	const rowWidth = (ns: LayoutNode[]) =>
		ns.length > 0 ? Math.max(...ns.map((n) => n.x)) - Math.min(...ns.map((n) => n.x)) : 0;
	const widestRow = prelim.layers.reduce((m, row) => Math.max(m, rowWidth(row)), 0);
	const timelineSpan =
		prelim.colX.length > 0 ? prelim.colX[prelim.colX.length - 1] - prelim.colX[0] : 0;
	const leftPad = Math.max(0, (widestRow - timelineSpan) / 2);

	// Round 2: final placement with widened corridors, then full routing.
	const placed = placeNodes(indexer, projectRoot, layerOrder, demand, neighbors, manualX, leftPad, restrictTo);
	const classified = classifyEdges(raw, placed);
	const bottom = routeEdges(classified, placed, lineGap, trunkGap);

	// Free y-placement: a fully-unconnected node holds its dropped vertical spot,
	// clamped to its LAYER band (accurate to the real layout — not a flat ±55).
	// An unconnected event roams the whole event stack (EVENT_Y0…eventsBottom) and
	// into the gap below; an unconnected global roams half-way to the adjacent
	// layer rows above/below it. Applied after routing so the row Ys are final.
	if (manualY) {
		const globalYs = placed.layers
			.map((layer) => layer[0]?.y)
			.filter((y): y is number => y !== undefined)
			.sort((a, b) => a - b);
		const firstGlobalY = globalYs[0];
		for (const [path, y] of manualY) {
			const node = placed.nodes.get(path);
			if (!node || (neighbors.get(path)?.size ?? 0) > 0) continue;
			const home = node.y;
			let lo: number;
			let hi: number;
			if (home <= placed.eventsBottom + 1) {
				// Event stack (home at the top of it): roam it and into the gap below.
				lo = EVENT_Y0 - MIN_BAND / 2;
				hi =
					firstGlobalY !== undefined
						? (placed.eventsBottom + firstGlobalY) / 2
						: placed.eventsBottom + MIN_BAND / 2;
			} else {
				const idx = globalYs.indexOf(home);
				const above = idx > 0 ? globalYs[idx - 1] : placed.eventsBottom;
				const below = idx >= 0 && idx < globalYs.length - 1 ? globalYs[idx + 1] : undefined;
				lo = (above + home) / 2;
				hi = below !== undefined ? (home + below) / 2 : home + MIN_BAND / 2;
			}
			node.y = Math.max(lo, Math.min(hi, y));
		}
	}

	// Checker pass (after routing, so row membership and bands were computed
	// from the flat rows): row neighbors whose labels would overlap alternate
	// slightly above/below their row; nodes with enough room stay put.
	const projectDef = indexer.getProjectByRoot(projectRoot) ?? null;
	applyLabelChecker([...placed.nodes.values()], (r) => recordLabel(r, projectDef), labelFontPx);
	// Exit diagonals follow their node onto its staggered y.
	for (const e of classified) {
		if (e.kind === 'fan') e.departY = e.upper.y + DEPART_DROP;
	}

	const allNodes = [...placed.nodes.values()];
	const width = allNodes.reduce((m, n) => Math.max(m, n.x), 0) + MARGIN_X;
	const edges: RoutedEdge[] = classified.map((e) => ({
		a: e.upper.id,
		b: e.lower.id,
		relType: e.relType,
		arrowA: e.arrowUpper,
		arrowB: e.arrowLower,
		route: toRoute(e),
		lineStyle: eventLineStyle(
			e.upper.record.type === 'event' ? e.upper.record : e.lower.record,
			gmEventStyling
		),
	}));
	return { nodes: allNodes, edges, neighbors, width, height: bottom };
}

/** GM projects only (`gmEventStyling`): the line style an edge touching
 *  `record` should carry — `undefined` (plain solid) unless `record` is
 *  itself an Event, and then only for Planned/Locked (Happened/Lore stay
 *  plain solid too). Always `undefined` when `gmEventStyling` is false —
 *  Player/Writer events have no status concept, so their connections must
 *  never pick up this styling regardless of what `eventKind` happens to
 *  read as. See `RoutedEdge.lineStyle`'s own doc comment. */
function eventLineStyle(record: EntityRecord, gmEventStyling: boolean): 'dashed' | 'locked' | undefined {
	if (!gmEventStyling) return undefined;
	if (record.type !== 'event') return undefined;
	if (record.eventKind === 'locked') return 'locked';
	if (record.eventKind === 'planned' || record.eventKind === '') return 'dashed';
	return undefined;
}

function toRoute(e: CEdge): EdgeRoute {
	switch (e.kind) {
		case 'direct':
			return { kind: 'direct' };
		case 'fan':
			return {
				kind: 'fan',
				laneX: e.laneX,
				departY: e.departY,
				approachY: e.approachY,
				fanOffset: e.fanOffset,
			};
		case 'rowU':
			return { kind: 'rowU', uY: e.uY, offA: e.uOffUpper, offB: e.uOffLower };
	}
}

/** Undirected, deduplicated connections between indexed project entities. */
function collectEdges(
	indexer: LoomIndexer,
	projectRoot: string,
	restrictTo?: ReadonlySet<string>
): { raw: RawEdge[]; neighbors: Map<string, Set<string>> } {
	const records = indexer
		.getAll(undefined, projectRoot)
		.filter((r) => restrictTo === undefined || restrictTo.has(r.path));
	const indexed = new Set(records.map((r) => r.path));
	const neighbors = new Map<string, Set<string>>();
	// One edge per PAIR: any mutual declarations (even different relTypes)
	// merge into a single edge with arrowheads on both ends; a typed relType
	// wins over a plain 'link' for the merged edge's label.
	const byKey = new Map<string, RawEdge>();
	for (const record of records) {
		for (const conn of indexer.getOutgoing(record.path)) {
			const a = record.path;
			const b = conn.record.path;
			if (!indexed.has(a) || !indexed.has(b) || a === b) continue;
			const key = a < b ? `${a}\n${b}` : `${b}\n${a}`;
			const existing = byKey.get(key);
			if (existing) {
				if (existing.a === a) existing.declaredByA = true;
				else existing.declaredByB = true;
				if (existing.relType === 'link' && conn.relType !== 'link') existing.relType = conn.relType;
				continue;
			}
			byKey.set(key, { a, b, relType: conn.relType, declaredByA: true, declaredByB: false });
			if (!neighbors.has(a)) neighbors.set(a, new Set());
			if (!neighbors.has(b)) neighbors.set(b, new Set());
			neighbors.get(a)?.add(b);
			neighbors.get(b)?.add(a);
		}
	}
	// GM projects: an event under a Decision Point routes its session
	// connection THROUGH the decision point (which has its own edge to that
	// session via `decisionPointSession`) instead of a second, redundant line —
	// only when the DP actually has a session. Keyed event path -> the DP's
	// session PATH: the event may also carry an unrelated session note of its
	// own, and only the edge to THIS session is redundant.
	const eventDpSessionPath = new Map<string, string>();
	for (const r of records) {
		if (r.type !== 'event' || r.decisionPoint === null) continue;
		const dp = indexer.resolve(r.decisionPoint, r.path);
		if (dp?.type !== 'decisionPoint' || !indexed.has(dp.path) || dp.decisionPointSession === null) continue;
		const dpSession = indexer.resolve(dp.decisionPointSession, dp.path);
		if (dpSession) eventDpSessionPath.set(r.path, dpSession.path);
	}
	if (eventDpSessionPath.size > 0) {
		for (const [key, edge] of [...byKey.entries()]) {
			if (edge.relType !== 'session note') continue;
			const eventPath = eventDpSessionPath.has(edge.a) ? edge.a : eventDpSessionPath.has(edge.b) ? edge.b : null;
			if (eventPath === null) continue;
			const otherPath = eventPath === edge.a ? edge.b : edge.a;
			if (otherPath !== eventDpSessionPath.get(eventPath)) continue;
			byKey.delete(key);
			neighbors.get(edge.a)?.delete(edge.b);
			neighbors.get(edge.b)?.delete(edge.a);
		}
	}
	return { raw: [...byKey.values()], neighbors };
}

function placeNodes(
	indexer: LoomIndexer,
	projectRoot: string,
	layerOrder: readonly EntityType[],
	corridorWidths: Map<number, number> | null,
	neighbors: Map<string, Set<string>>,
	manualX?: ReadonlyMap<string, number>,
	/** Leading space before the first timeline column: pushes the whole timeline
	 *  right so wide global rows (which stay clamped to the real left margin) can
	 *  center under it instead of left-aligning. */
	leftPad = 0,
	/** When set, only entities whose path is in it are laid out (subgraph mode). */
	restrictTo?: ReadonlySet<string>
): Placement {
	const nodes = new Map<string, LayoutNode>();
	const colOf = new Map<string, number>();
	const inSet = (r: EntityRecord) => restrictTo === undefined || restrictTo.has(r.path);
	const allColumns = buildColumns(indexer, null, projectRoot, restrictTo);

	// Unconnected events don't need a chronological slot or edge
	// corridors — pull them out of the column flow and let them float freely
	// in the events row (drag-reorderable via manualX, like loose globals).
	const isFreeEvent = (c: TimelineColumn) =>
		roleOf(c.anchor.type) === 'beat' &&
		c.events.length === 0 &&
		(neighbors.get(c.anchor.path)?.size ?? 0) === 0;
	const freeEvents = allColumns.filter(isFreeEvent).map((c) => c.anchor);
	const columns = allColumns.filter((c) => !isFreeEvent(c));

	// GM projects: a session's Decision Points fan out centered on it and can
	// extend past COL_WIDTH's half, so inter-session spacing is measured from
	// the OUTERMOST Decision Point on each side, or adjacent fans overlap.
	// Computed from column ORDER (`colIndexOf`; `colOf` only exists once `colX`
	// does); `dpsBySessionCol` is reused for the placement below.
	const colIndexOf = new Map<string, number>();
	columns.forEach((col, i) => colIndexOf.set(col.anchor.path, i));
	const dpsBySessionCol = new Map<number, EntityRecord[]>();
	for (const dp of indexer.getAll('decisionPoint', projectRoot)) {
		if (!inSet(dp) || dp.decisionPointSession === null) continue;
		const session = indexer.resolve(dp.decisionPointSession, dp.path);
		if (!session) continue;
		const ci = colIndexOf.get(session.path);
		if (ci === undefined) continue;
		(dpsBySessionCol.get(ci) ?? dpsBySessionCol.set(ci, []).get(ci))?.push(dp);
	}
	/** Half-width (px) of a session's own DP fan, symmetric around its
	 *  center — mirrors the `(k - (n-1)/2) * DP_FAN_SPACING` placement
	 *  formula below; 0/1 DP needs none (n=1 sits exactly on the session's
	 *  own x). */
	const dpFanHalfWidth = (ci: number): number => {
		const n = dpsBySessionCol.get(ci)?.length ?? 0;
		return n > 1 ? ((n - 1) / 2) * DP_FAN_SPACING : 0;
	};

	// Column x positions: corridor i is the gap left of column i; a corridor
	// holding many trunk lanes widens beyond the default so lanes stay
	// LANE_GAP apart (inconsistent date spacing is the accepted price).
	const colX: number[] = [];
	for (let i = 0; i < columns.length; i++) {
		const dpPad = i === 0 ? dpFanHalfWidth(0) : dpFanHalfWidth(i - 1) + dpFanHalfWidth(i);
		const base = (i === 0 ? MARGIN_X + leftPad : COL_WIDTH) + dpPad;
		const gap = Math.max(base, corridorWidths?.get(i) ?? 0);
		colX.push(i === 0 ? gap : colX[i - 1] + gap);
	}

	let maxStack = 0;
	/** Occupied x positions per event stack row, for collision-free free-event placement. */
	const rows: number[][] = [];
	const occupy = (row: number, x: number) => {
		(rows[row] ??= []).push(x);
		maxStack = Math.max(maxStack, row + 1);
	};

	// Events stack under sessions in the SAME top-to-bottom order as the session
	// notes / timeline — by `loomSeq` (falling back to ctime) — laid out in a
	// shared grid: an event's row is one below the deepest event that precedes it
	// in ANY session's ordered list. A session with fewer events above a shared
	// event just leaves a gap in that column, so the shared event (one node,
	// centered between its sessions) lines up across every session it's in.
	const orderedCols = columns.map((col) => ({
		col,
		events: [...col.events].sort(bySeq),
	}));
	// Column indices each event stacks under (a multi-session event has several).
	const eventCols = new Map<string, number[]>();
	// The event(s) directly above each event in the columns it belongs to.
	const preds = new Map<string, string[]>();
	const subEvents = new Map<string, EntityRecord>();
	orderedCols.forEach(({ events }, i) => {
		events.forEach((ev, j) => {
			subEvents.set(ev.path, ev);
			(eventCols.get(ev.path) ?? eventCols.set(ev.path, []).get(ev.path))?.push(i);
			if (j > 0) (preds.get(ev.path) ?? preds.set(ev.path, []).get(ev.path))?.push(events[j - 1].path);
		});
	});
	// Longest predecessor chain = the row. Processed in global seq order, so an
	// event's predecessors (always smaller seq) are resolved before it.
	const rowOf = new Map<string, number>();
	const orderedEvents = [...subEvents.values()].sort(bySeq);
	for (const ev of orderedEvents) {
		const ps = preds.get(ev.path) ?? [];
		rowOf.set(ev.path, ps.length > 0 ? Math.max(...ps.map((p) => (rowOf.get(p) ?? 0) + 1)) : 0);
	}

	// Session anchors + standalone event columns (an event with no session sits
	// alone at its own column, row 0).
	orderedCols.forEach(({ col }, i) => {
		const x = colX[i];
		const anchorKind: NodeKind = roleOf(col.anchor.type) === 'anchor' ? 'anchor' : 'beat';
		nodes.set(col.anchor.path, {
			id: col.anchor.path,
			record: col.anchor,
			x,
			y: anchorKind === 'anchor' ? SESSION_Y : EVENT_Y0,
			kind: anchorKind,
			zone: 0,
		});
		colOf.set(col.anchor.path, i);
		if (anchorKind === 'beat') occupy(0, x);
	});
	// GM projects: a Decision Point sits in its own row directly under its OWN
	// session (`decisionPointSession` — several under one session fan out
	// left-to-right, centered on it), and an event under that Decision Point
	// clusters beneath IT instead of directly under the session. A Decision
	// Point with no session set yet isn't placed here at all (it has nothing
	// to anchor a column position to — it still exists in the index and can
	// be found/edited normally, just not drawn until it has one). Only takes
	// effect when this graph actually has at least one PLACED Decision Point
	// — every other project, and a GM project that hasn't set one up yet,
	// lays out events exactly as it always did. `dpsBySessionCol` itself was
	// already built above, before `colX` — reused here rather than
	// recomputed, since `colOf`'s session entries (just now populated by the
	// loop above) hold the exact same indices `colIndexOf` did.
	const dpPlaced = new Map<string, { x: number; nextRow: number }>();
	for (const [ci, dps] of dpsBySessionCol) {
		const x = colX[ci];
		dps.sort((a, b) => a.name.localeCompare(b.name));
		const n = dps.length;
		dps.forEach((dp, k) => {
			const dpX = x + (k - (n - 1) / 2) * DP_FAN_SPACING;
			nodes.set(dp.path, {
				id: dp.path,
				record: dp,
				x: dpX,
				y: EVENT_Y0,
				kind: 'beat',
				zone: 0,
			});
			colOf.set(dp.path, nearestColumn(colX, dpX));
			occupy(0, dpX);
			dpPlaced.set(dp.path, { x: dpX, nextRow: 1 });
		});
	}
	// Every event's row shifts down by one when this graph has any placed
	// Decision Point row at all, so a plain (no-DP, or DP-with-no-session)
	// event never lands on top of it.
	const eventRowShift = dpPlaced.size > 0 ? 1 : 0;
	const dpOf = new Map<string, EntityRecord>();
	for (const ev of orderedEvents) {
		if (ev.decisionPoint === null) continue;
		const dp = indexer.resolve(ev.decisionPoint, ev.path);
		if (dp?.type === 'decisionPoint' && dpPlaced.has(dp.path)) dpOf.set(ev.path, dp);
	}

	// Sub-events: DP'd events stack under their own Decision Point's x, at a
	// row local to that DP; everything else is single-session at their
	// column's x, multi-session centered between the columns they span, at
	// the shared grid row (`rowOf`, shifted per `eventRowShift` above). The DP
	// stacks go first: the shared grid doesn't know their rows, so a plain
	// event in a graph with DPs then drops to the first free row under both
	// what's already there and the events before it.
	const placedRow = new Map<string, number>();
	for (const ev of [...orderedEvents].sort((a, b) => Number(dpOf.has(b.path)) - Number(dpOf.has(a.path)))) {
		const dp = dpOf.get(ev.path);
		const placedDp = dp ? dpPlaced.get(dp.path) : undefined;
		let x: number;
		let row: number;
		let col: number;
		if (placedDp) {
			x = placedDp.x;
			row = placedDp.nextRow;
			placedDp.nextRow += 1;
			col = nearestColumn(colX, x);
		} else {
			const cols = eventCols.get(ev.path) ?? [];
			const xs = cols.map((ci) => colX[ci]);
			x = cols.length > 1 ? (Math.min(...xs) + Math.max(...xs)) / 2 : xs[0] ?? MARGIN_X;
			row = (rowOf.get(ev.path) ?? 0) + eventRowShift;
			if (dpPlaced.size > 0) {
				for (const p of preds.get(ev.path) ?? []) row = Math.max(row, (placedRow.get(p) ?? -1) + 1);
				while ((rows[row] ?? []).some((ox) => Math.abs(ox - x) < MULTI_CLEARANCE)) row++;
				placedRow.set(ev.path, row);
			}
			col = cols.length > 1 ? nearestColumn(colX, x) : (cols[0] ?? 0);
		}
		nodes.set(ev.path, {
			id: ev.path,
			record: ev,
			x,
			y: EVENT_Y0 + row * EVENT_DY,
			kind: 'beat',
			zone: 0,
		});
		colOf.set(ev.path, col);
		occupy(row, x);
	}

	// Free events: manual spot if dragged there, otherwise packed after the
	// last column so they group at the row's right edge. Either way they are
	// repelled out of overlaps — a dragged spot can land on a column anchor,
	// a stacked event, or another free event.
	const lastColX = colX.length > 0 ? colX[colX.length - 1] : MARGIN_X - COL_WIDTH;
	const placedFree = freeEvents
		.map((record, i) => ({
			record,
			x: manualX?.get(record.path) ?? lastColX + COL_WIDTH * (i + 1),
		}))
		.sort((a, b) => a.x - b.x);
	for (const { record, x: desired } of placedFree) {
		let x = desired;
		let dir = 0;
		const taken = rows[0] ?? [];
		for (let guard = 0; guard < 40; guard++) {
			const hit = taken.find((ox) => Math.abs(ox - x) < MULTI_CLEARANCE);
			if (hit === undefined) break;
			// The push side comes from the node's ORIGINAL spot and stays
			// locked: comparing against the already-pushed position made the
			// direction flip between rounds, so a repelled node chased away
			// from an approaching drag endlessly (or oscillated between two
			// obstacles). Now it settles just beside the intruder and swaps
			// sides only once the intruder actually crosses its center.
			if (dir === 0) dir = desired >= hit ? 1 : -1;
			x = hit + dir * MULTI_CLEARANCE;
		}
		nodes.set(record.path, {
			id: record.path,
			record,
			x,
			y: EVENT_Y0,
			kind: 'beat',
			zone: 0,
		});
		colOf.set(record.path, nearestColumn(colX, x));
		occupy(0, x);
	}

	const eventsBottom = EVENT_Y0 + Math.max(maxStack, 1) * EVENT_DY;

	// Global layers: one row per (non-empty) type in the configured order.
	// Sublocations — locations carrying a `parentLocation` link to another
	// location — leave the locations row: they form a grid of rows right
	// under it, built after the relaxation once parents have an x.
	const parentOf = new Map<string, string>();
	for (const loc of indexer.getAll('location', projectRoot)) {
		if (loc.parentLocation === null || !inSet(loc)) continue;
		const target = indexer.resolve(loc.parentLocation, loc.path);
		if (
			target?.type === 'location' &&
			target.path !== loc.path &&
			target.project === projectRoot &&
			inSet(target)
		) {
			parentOf.set(loc.path, target.path);
		}
	}
	// Each sublocation clusters under its nearest ancestor that sits in the
	// locations row itself (nested sublocations flatten into one grid); parent
	// cycles fall back to the ordinary row.
	const subRoot = new Map<string, string>();
	for (const path of parentOf.keys()) {
		let cur = path;
		for (let guard = 0; guard < 20 && parentOf.has(cur); guard++) {
			cur = parentOf.get(cur) ?? cur;
		}
		if (!parentOf.has(cur)) subRoot.set(path, cur);
	}
	const layerRows = layerOrder
		.map((type) => ({
			type,
			records: indexer
				.getAll(type, projectRoot)
				// A Decision Point already placed under its own session (above)
				// stays out of the generic bottom row — the OTHER kind (no
				// session set yet) still falls through to it, so it stays
				// visible/findable in the graph rather than not drawn at all.
				.filter((r) => !subRoot.has(r.path) && !dpPlaced.has(r.path) && inSet(r))
				.sort((a, b) => a.name.localeCompare(b.name)),
		}))
		.filter((row) => row.records.length > 0);
	const layerRecords = layerRows.map((row) => row.records);

	// Per-row 1D force relaxation. Connected globals are pulled to the mean x
	// of their neighbors (timeline nodes are fixed anchors, other globals use
	// the current estimate); unconnected globals hold their drag-reordered
	// manual x, or their initial alphabetical slot. Each pass ends with a
	// collision resolve so the next pass pulls from separated positions —
	// without it, a globals-only project collapses every estimate onto one
	// point and the tie-break degenerates to alphabetical order.
	const timelineMinX = colX.length > 0 ? colX[0] : MARGIN_X + leftPad;
	const timelineMaxX = colX.length > 0 ? colX[colX.length - 1] : MARGIN_X + leftPad;
	const centerX = (timelineMinX + timelineMaxX) / 2;
	const allGlobals = layerRecords.flat();
	const est = new Map<string, number>();
	const isConnected = (path: string) => (neighbors.get(path)?.size ?? 0) > 0;

	// Quests respect their session fields above all other connections: a quest
	// sits under the session (or scene) it was received in; once it has ended,
	// it centers between that one and the one it ended in. Anchored
	// quests are re-pinned every pass, so other connections and manual drags
	// never pull them away (the row's min-spacing sweep still applies).
	const questAnchor = new Map<string, number>();
	for (const g of allGlobals) {
		if (g.type !== 'quest') continue;
		const sessionX = (lp: string | null): number | undefined => {
			const target = lp !== null ? indexer.resolve(lp, g.path) : null;
			return target ? nodes.get(target.path)?.x : undefined;
		};
		const received = sessionX(g.questReceived);
		const outcome = sessionX(g.questOutcomeSession);
		const anchor =
			received !== undefined && outcome !== undefined
				? (received + outcome) / 2
				: received ?? outcome;
		if (anchor !== undefined) questAnchor.set(g.path, anchor);
	}

	// Connected components over globals. A component is "anchored" when any
	// member links to a placed timeline node. Manual (drag-reorder) positions
	// act as pseudo-edges for FREE components only: dragging one node of an
	// isolated pair/cluster tows the whole group, while anchored components
	// keep following their timeline pull (forces win).
	const globalSet = new Set(allGlobals.map((g) => g.path));
	const compOf = new Map<string, number>();
	const anchoredComps = new Set<number>();
	let compCount = 0;
	for (const g of allGlobals) {
		if (compOf.has(g.path)) continue;
		const id = compCount++;
		const queue = [g.path];
		compOf.set(g.path, id);
		let anchored = false;
		while (queue.length > 0) {
			const cur = queue.pop();
			if (cur === undefined) break;
			for (const n of neighbors.get(cur) ?? []) {
				if (nodes.has(n)) anchored = true;
				else if (globalSet.has(n) && !compOf.has(n)) {
					compOf.set(n, id);
					queue.push(n);
				}
			}
		}
		if (anchored) anchoredComps.add(id);
	}
	// Manual x only positions fully-unconnected nodes: a node with real
	// neighbors follows its connections (a stale drag spot would otherwise
	// act as a permanent pseudo-edge).
	const manualPull = (path: string): number | undefined =>
		manualX !== undefined && !anchoredComps.has(compOf.get(path) ?? -1) && !isConnected(path)
			? manualX.get(path)
			: undefined;

	for (const rs of layerRecords) {
		const spread = (rs.length - 1) * GLOBAL_MIN_SPACING;
		rs.forEach((g, i) => {
			est.set(
				g.path,
				questAnchor.get(g.path) ??
					manualX?.get(g.path) ??
					centerX - spread / 2 + i * GLOBAL_MIN_SPACING
			);
		});
	}
	for (let pass = 0; pass < 40; pass++) {
		for (const g of allGlobals) {
			const anchor = questAnchor.get(g.path);
			if (anchor !== undefined) {
				est.set(g.path, anchor);
				continue;
			}
			if (!isConnected(g.path)) continue;
			const xs: number[] = [];
			for (const n of neighbors.get(g.path) ?? []) {
				const fixed = nodes.get(n);
				if (fixed) xs.push(fixed.x);
				else if (est.has(n)) xs.push(est.get(n) ?? 0);
			}
			const manual = manualPull(g.path);
			if (manual !== undefined) xs.push(manual);
			if (xs.length > 0) est.set(g.path, xs.reduce((s, v) => s + v, 0) / xs.length);
		}
		// Loose nodes (no connections, no manual spot) pack alphabetically to
		// the right of their row's cluster instead of holding their initial
		// slots — rows stay grouped rather than sprawling across the canvas.
		for (const rs of layerRecords) {
			const held = rs.filter((g) => isConnected(g.path) || manualX?.has(g.path));
			const loose = rs.filter((g) => !isConnected(g.path) && !manualX?.has(g.path));
			if (held.length === 0 || loose.length === 0) continue;
			const right = Math.max(...held.map((g) => est.get(g.path) ?? centerX));
			loose.forEach((g, i) => est.set(g.path, right + GLOBAL_MIN_SPACING * (i + 1)));
		}
		// Quests keep their session anchor x (overlaps are resolved by stacking
		// them vertically below, like events) — so they're spared the horizontal
		// spread every other layer gets.
		for (const { type, records } of layerRows) {
			if (type === 'quest') continue;
			resolveRowOverlaps(records, est);
		}
	}

	// Sublocation grid: hierarchical — each location's direct children sit
	// one grid row below it, clustered under it SUB_COLS wide (wrapping
	// pushes deeper levels further down), so a sublocation's own sublocations
	// always land beneath it. Each child list follows the parent's
	// drag-reordered `sublocationOrder` (then name); rows sweep right so
	// entries sharing a grid row never overlap.
	const subRowEntries: { record: EntityRecord; x: number }[][] = [];
	if (subRoot.size > 0) {
		const childrenOf = new Map<string, EntityRecord[]>();
		for (const path of subRoot.keys()) {
			const rec = indexer.get(path);
			const parent = parentOf.get(path);
			if (!rec || parent === undefined) continue;
			if (!childrenOf.has(parent)) childrenOf.set(parent, []);
			childrenOf.get(parent)?.push(rec);
		}
		for (const [parentPath, kids] of childrenOf) {
			const orderIdx = new Map<string, number>();
			indexer.get(parentPath)?.sublocationOrder.forEach((lp, i) => {
				const target = indexer.resolve(lp, parentPath);
				if (target) orderIdx.set(target.path, i);
			});
			kids.sort(
				(a, b) =>
					(orderIdx.get(a.path) ?? Number.MAX_SAFE_INTEGER) -
						(orderIdx.get(b.path) ?? Number.MAX_SAFE_INTEGER) ||
					a.name.localeCompare(b.name)
			);
		}
		const place = (parentPath: string, parentX: number, row: number) => {
			const kids = childrenOf.get(parentPath) ?? [];
			const w = Math.min(kids.length, SUB_COLS);
			kids.forEach((kid, i) => {
				const col = i % SUB_COLS;
				const wrap = Math.floor(i / SUB_COLS);
				const x = parentX + (col - (w - 1) / 2) * GLOBAL_MIN_SPACING;
				(subRowEntries[row + wrap] ??= []).push({ record: kid, x });
				place(kid.path, x, row + wrap + 1);
			});
		};
		for (const rootPath of new Set(subRoot.values())) {
			place(rootPath, est.get(rootPath) ?? centerX, 0);
		}
		for (const row of subRowEntries) {
			row.sort((a, b) => a.x - b.x);
			let cursor = MARGIN_X;
			for (const entry of row) {
				entry.x = Math.max(entry.x, cursor);
				cursor = entry.x + GLOBAL_MIN_SPACING;
			}
		}
	}

	const finalRows: { record: EntityRecord; x: number }[][] = [];
	for (const { type, records: rs } of layerRows) {
		const entries = [...rs]
			.sort((a, b) => (est.get(a.path) ?? 0) - (est.get(b.path) ?? 0))
			.map((g) => ({ record: g, x: est.get(g.path) ?? centerX }));
		if (type === 'quest') {
			// Quests sharing (or crowding) a session's x stack into sub-rows
			// instead of spreading sideways — each sub-row is its own layer band,
			// so quests read as a vertical stack under their session, like events.
			const subRows: { record: EntityRecord; x: number }[][] = [];
			for (const entry of entries) {
				let r = 0;
				while ((subRows[r] ?? []).some((e) => Math.abs(e.x - entry.x) < GLOBAL_MIN_SPACING)) r++;
				(subRows[r] ??= []).push(entry);
			}
			finalRows.push(...(subRows.length > 0 ? subRows : [[]]));
			continue;
		}
		finalRows.push(entries);
		if (type === 'location') finalRows.push(...subRowEntries);
	}
	// Safety net: grid rows still need a home if the locations row vanished.
	if (subRowEntries.length > 0 && !layerRows.some((r) => r.type === 'location')) {
		finalRows.push(...subRowEntries);
	}

	const layers: LayoutNode[][] = finalRows.map((entries, layerIdx) =>
		entries.map(({ record, x }) => {
			// y is provisional; routeEdges sizes the bands and sets the real row y.
			const node: LayoutNode = {
				id: record.path,
				record,
				x,
				y: eventsBottom + MIN_BAND * (layerIdx + 1),
				kind: 'global',
				zone: layerIdx + 1,
			};
			nodes.set(record.path, node);
			return node;
		})
	);

	return { nodes, colX, colOf, eventsBottom, layers };
}

/**
 * Staggers row neighbors whose labels would overlap into a checkers pattern:
 * within each run of consecutive overlapping labels, nodes alternate slightly
 * above and below the row line, so neighboring names land on different lines.
 * Nodes whose labels fit stay exactly on their row. Label widths are
 * estimated from `labelFontPx`, so the pattern follows the text-size setting;
 * the stagger amplitude scales with it too (two staggered labels must clear
 * one line height between them).
 */
function applyLabelChecker(
	nodes: LayoutNode[],
	labelOf: (record: EntityRecord) => string,
	labelFontPx: number
): void {
	const rows = new Map<number, LayoutNode[]>();
	for (const n of nodes) {
		const key = Math.round(n.y);
		if (!rows.has(key)) rows.set(key, []);
		rows.get(key)?.push(n);
	}
	const halfWidth = (n: LayoutNode) =>
		(Math.max(...labelLines(labelOf(n.record)).map((l) => l.length)) * LABEL_CHAR_W * labelFontPx + LABEL_PAD) / 2;
	const delta = Math.round(labelFontPx * 0.75);
	for (const row of rows.values()) {
		if (row.length < 2) continue;
		row.sort((a, b) => a.x - b.x);
		let runStart = 0;
		for (let i = 1; i <= row.length; i++) {
			const overlapsPrev =
				i < row.length && row[i].x - row[i - 1].x < halfWidth(row[i]) + halfWidth(row[i - 1]);
			if (overlapsPrev) continue;
			// [runStart, i) is a maximal overlap run; stagger it (runs of one stay flat).
			if (i - runStart > 1) {
				for (let j = runStart; j < i; j++) {
					row[j].y += (j - runStart) % 2 === 0 ? -delta : delta;
				}
			}
			runStart = i;
		}
	}
}

/**
 * Enforces GLOBAL_MIN_SPACING within one row while moving estimates as little
 * as possible: nodes are sorted by estimate, overlapping neighbors merge into
 * pools, and each pool is laid out consecutively around the mean of its
 * members' estimates (then clamped to the left margin).
 */
function resolveRowOverlaps(rs: EntityRecord[], est: Map<string, number>): void {
	const order = [...rs].sort((a, b) => (est.get(a.path) ?? 0) - (est.get(b.path) ?? 0));
	interface Pool {
		sum: number;
		paths: string[];
	}
	const half = (p: Pool) => ((p.paths.length - 1) / 2) * GLOBAL_MIN_SPACING;
	const center = (p: Pool) => p.sum / p.paths.length;
	const pools: Pool[] = [];
	for (const g of order) {
		pools.push({ sum: est.get(g.path) ?? 0, paths: [g.path] });
		while (pools.length > 1) {
			const cur = pools[pools.length - 1];
			const prev = pools[pools.length - 2];
			if (center(cur) - half(cur) >= center(prev) + half(prev) + GLOBAL_MIN_SPACING) break;
			prev.sum += cur.sum;
			prev.paths.push(...cur.paths);
			pools.pop();
		}
	}
	// The left-margin clamp can push a pool right into its successor — keep a
	// running cursor so pools never re-overlap.
	let cursor = -Infinity;
	for (const pool of pools) {
		const start = Math.max(center(pool) - half(pool), MARGIN_X, cursor);
		pool.paths.forEach((path, i) => est.set(path, start + i * GLOBAL_MIN_SPACING));
		cursor = start + pool.paths.length * GLOBAL_MIN_SPACING;
	}
}

function nearestColumn(colX: number[], x: number): number {
	let best = 0;
	for (let i = 1; i < colX.length; i++) {
		if (Math.abs(colX[i] - x) < Math.abs(colX[best] - x)) best = i;
	}
	return best;
}

function classifyEdges(raw: RawEdge[], placement: Placement): CEdge[] {
	const { nodes, colOf } = placement;
	const out: CEdge[] = [];
	for (const { a, b, relType, declaredByA, declaredByB } of raw) {
		const na = nodes.get(a);
		const nb = nodes.get(b);
		if (!na || !nb) continue;
		const e: CEdge = {
			upper: na,
			lower: nb,
			relType,
			// The arrow sits at the endpoint the declaration points AT.
			arrowUpper: declaredByB,
			arrowLower: declaredByA,
			kind: 'direct',
			uBand: 0,
			corridor: null,
			laneX: 0,
			departY: 0,
			approachY: 0,
			fanOffset: 0,
			uY: 0,
			uOffUpper: 0,
			uOffLower: 0,
			needsRun: false,
		};
		const swapEnds = () => {
			[e.upper, e.lower] = [e.lower, e.upper];
			[e.arrowUpper, e.arrowLower] = [e.arrowLower, e.arrowUpper];
		};
		// GM projects: an edge touching a Decision Point (event↔DP, or
		// session↔DP) keeps the same diagonal-exit/vertical-trunk/diagonal-
		// entry "fan" look every other edge uses, but its trunk lane is
		// pinned directly to the Decision Point's OWN x rather than resolved
		// through the shared corridor system. Decision Points are fanned x
		// positions WITHIN one session's column, not real columns of their
		// own — the corridor math (`colOf`, `corridorDemand`) has no way to
		// tell two different Decision Points under the same session apart
		// (they all resolve to the same "nearest real column"), which is what
		// let an edge's trunk bend through a DIFFERENT Decision Point's own
		// lane. Pinning `laneX` to the DP's exact x sidesteps that entirely —
		// `corridor: null` keeps `routeEdges`'s corridor packer from ever
		// touching it — and since an event under a Decision Point is always
		// placed at that same x (`placeNodes`), this also self-selects a
		// perfectly vertical trunk for event↔DP edges, with no horizontal run.
		if (
			relType === 'decisionPoint' ||
			(relType === 'session note' && (na.record.type === 'decisionPoint' || nb.record.type === 'decisionPoint'))
		) {
			const dpNode = na.record.type === 'decisionPoint' ? na : nb;
			if (na.y > nb.y) swapEnds();
			e.kind = 'fan';
			e.corridor = null;
			e.laneX = dpNode.x;
			out.push(e);
			continue;
		}
		if (na.zone === nb.zone) {
			if (na.zone > 0) {
				// Same global layer: U through the band below that row.
				e.kind = 'rowU';
				e.uBand = na.zone;
			} else if (Math.abs(na.y - nb.y) < 1) {
				// Same timeline row: sessions U above their row, events below
				// the event zone (band 0).
				e.kind = 'rowU';
				e.uBand = na.kind === 'anchor' ? -1 : 0;
			} else {
				if (na.y > nb.y) swapEnds();
				e.kind =
					Math.abs(na.x - nb.x) < 1 && !blockedBetween(placement, e.upper, e.lower)
						? 'direct'
						: 'fan';
			}
		} else {
			if (na.zone > nb.zone) swapEnds();
			e.kind = 'fan';
		}
		if (e.kind === 'fan') {
			// Trunks from timeline nodes live in the corridor beside the source
			// column, on the side facing the target; trunks from global nodes
			// hug the node instead (assigned in routeEdges).
			if (e.upper.zone === 0) {
				const col = colOf.get(e.upper.id) ?? nearestColumn(placement.colX, e.upper.x);
				e.corridor = e.lower.x >= e.upper.x ? col + 1 : col;
			}
		}
		out.push(e);
	}
	return out;
}

/** Things by where they stand along the x axis, in slots `width` wide: what's less
 *  than `width` away from a spot is found without a look at everything else. */
class Slots<T> {
	private slots = new Map<number, Set<T>>();
	constructor(private width: number) {}
	private slot(x: number): number {
		return Math.floor(x / this.width);
	}
	add(item: T, x: number): void {
		const slot = this.slots.get(this.slot(x));
		if (slot) slot.add(item);
		else this.slots.set(this.slot(x), new Set([item]));
	}
	delete(item: T, x: number): void {
		this.slots.get(this.slot(x))?.delete(item);
	}
	/** All of those, and a few from a little farther. */
	near(x: number): T[] {
		const out: T[] = [];
		for (let slot = this.slot(x) - 1; slot <= this.slot(x) + 1; slot++) {
			for (const item of this.slots.get(slot) ?? []) out.push(item);
		}
		return out;
	}
}

/** A straight vertical would pass through another node between the two. */
function blockedBetween(placement: Placement, upper: LayoutNode, lower: LayoutNode): boolean {
	for (const n of placement.nodes.values()) {
		if (n.id === upper.id || n.id === lower.id) continue;
		if (Math.abs(n.x - upper.x) < 1 && n.y > upper.y + 1 && n.y < lower.y - 1) return true;
	}
	return false;
}

/** Lane demand per corridor → extra width for round 2. */
function corridorDemand(edges: CEdge[], trunkGap: number): Map<number, number> {
	const counts = new Map<number, number>();
	for (const e of edges) {
		if (e.corridor !== null) counts.set(e.corridor, (counts.get(e.corridor) ?? 0) + 1);
	}
	const widths = new Map<number, number>();
	for (const [corridor, count] of counts) {
		widths.set(corridor, count * trunkGap + 2 * CORRIDOR_PAD);
	}
	return widths;
}

/**
 * Assigns concrete geometry: trunk lane x positions, diagonal fan offsets,
 * approach/U y-lanes, band heights (which fix the global rows' y), and a
 * final pass nudging trunks off any node they'd pass through.
 * Returns the layout's bottom y.
 */
function routeEdges(edges: CEdge[], placement: Placement, yGap: number, trunkGap: number): number {
	const { colX, layers, eventsBottom } = placement;

	// --- Trunk lanes -----------------------------------------------------------
	const byCorridor = new Map<number, CEdge[]>();
	for (const e of edges) {
		if (e.corridor === null) continue;
		if (!byCorridor.has(e.corridor)) byCorridor.set(e.corridor, []);
		byCorridor.get(e.corridor)?.push(e);
	}
	const corridorCenter = (i: number): number => {
		if (colX.length === 0) return MARGIN_X;
		if (i <= 0) return colX[0] / 2;
		if (i >= colX.length) return colX[colX.length - 1] + COL_WIDTH / 2;
		return (colX[i - 1] + colX[i]) / 2;
	};
	for (const [corridor, group] of byCorridor) {
		// Ordered by target x so lanes fan out in travel direction (fewer crossings).
		group.sort((p, q) => p.lower.x - q.lower.x);
		const center = corridorCenter(corridor);
		group.forEach((e, j) => {
			e.laneX = center + (j - (group.length - 1) / 2) * trunkGap;
		});
	}
	// Trunks leaving a global node (cross-layer edges): hug the node's side
	// facing the target.
	for (const e of edges) {
		if (e.kind === 'fan' && e.upper.zone > 0) {
			e.laneX = e.upper.x + (e.lower.x >= e.upper.x ? 1 : -1) * (TRUNK_CLEAR + 3);
		}
	}

	// --- Exit diagonals ----------------------------------------------------------
	// Every fan edge leaves its upper node with a diagonal to the trunk top;
	// trunks always sit beside the source column (or hug a global's side), so
	// one node's exits spread naturally across its trunk lanes — no run needed.
	for (const e of edges) {
		if (e.kind === 'fan') e.departY = e.upper.y + DEPART_DROP;
	}

	// --- Entry diagonals (fans) --------------------------------------------------
	const byTarget = new Map<string, CEdge[]>();
	for (const e of edges) {
		if (e.kind !== 'fan') continue;
		if (!byTarget.has(e.lower.id)) byTarget.set(e.lower.id, []);
		byTarget.get(e.lower.id)?.push(e);
	}
	for (const group of byTarget.values()) {
		group.sort((p, q) => p.laneX - q.laneX);
		// The node side's space first, overlap only once it's full: FAN_GAP
		// spacing while the fan fits, evenly compressed across ±FAN_MAX beyond.
		const step = fanStep(group.length);
		group.forEach((e, j) => {
			e.fanOffset = (j - (group.length - 1) / 2) * step;
			e.needsRun = Math.abs(e.lower.x + e.fanOffset - e.laneX) > LANE_EPSILON;
		});
	}

	// Approaches into timeline nodes (cross-column session/event edges): base line
	// just above the target, each run in its own lane; farther trunks first (= lower
	// lane) for the same reason as the band runs below.
	for (const group of byTarget.values()) {
		const target = group[0].lower;
		if (target.zone !== 0) continue;
		for (const e of group) e.approachY = target.y - APPROACH_BOTTOM;
		group
			.filter((e) => e.needsRun)
			.sort((p, q) => Math.abs(q.laneX - q.lower.x) - Math.abs(p.laneX - p.lower.x))
			.forEach((e, j) => {
				e.approachY = target.y - APPROACH_BOTTOM - (j + 1) * yGap;
			});
	}

	// --- Bands & row y ---------------------------------------------------------
	// Band b sits above global layer b (b < layers.length) and holds the U
	// lanes of the row above it plus the approach lanes of the row below it;
	// the last band (below the bottom row) holds only U lanes.
	const uOf = (band: number) => edges.filter((e) => e.kind === 'rowU' && e.uBand === band);
	const approachesOf = (layer: number) =>
		edges.filter((e) => e.kind === 'fan' && e.lower.zone === layer + 1);

	// Lanes are packed: lines whose horizontal extents don't overlap share one
	// (`packLanes`), so a band is only as tall as its most crowded stretch.
	// LANE_PAD keeps two lines on one lane from meeting end to end.
	const LANE_PAD = 16;
	const uSpan = (e: CEdge): [number, number] => [
		Math.min(e.upper.x, e.lower.x) - LANE_PAD,
		Math.max(e.upper.x, e.lower.x) + LANE_PAD,
	];
	const uLanes = (us: CEdge[]) =>
		packLanes(
			us.sort((p, q) => Math.min(p.upper.x, p.lower.x) - Math.min(q.upper.x, q.lower.x)),
			uSpan
		);
	const laneCount = (lanes: Map<CEdge, number>) => Math.max(0, ...[...lanes.values()].map((l) => l + 1));

	// Sessions-row U lanes live above the top row and don't affect band sizing.
	for (const [e, lane] of uLanes(uOf(-1))) e.uY = SESSION_Y - 44 - lane * yGap;

	let bandTop = eventsBottom;
	let bottom = eventsBottom + 60;
	for (let b = 0; b <= layers.length; b++) {
		const us = uLanes(uOf(b));
		for (const [e, lane] of us) e.uY = bandTop + U_TOP + lane * yGap;
		const uCount = laneCount(us);
		if (b === layers.length) {
			bottom = bandTop + (uCount > 0 ? U_TOP + uCount * yGap : 0) + 60;
			break;
		}
		const approaches = approachesOf(b);
		// Runs into the SAME node tie on lower.x — break the tie by trunk
		// distance, farther first (= lower lane): a near trunk's vertical then
		// ends at its high lane before it could cross a far run's low lane,
		// so same-target runs can't loop over each other.
		const runs = approaches
			.filter((e) => e.needsRun)
			.sort(
				(p, q) =>
					p.lower.x - q.lower.x ||
					Math.abs(q.laneX - q.lower.x) - Math.abs(p.laneX - p.lower.x)
			);
		// A run spans its trunk to where it meets its entry diagonal. Runs into
		// one node keep the farther-is-lower order above by flooring each one
		// just above the run placed into that node before it.
		const lastInto = new Map<string, CEdge>();
		const runLanes = packLanes(
			runs,
			(e) => {
				const end = e.lower.x + e.fanOffset;
				return [Math.min(e.laneX, end) - LANE_PAD, Math.max(e.laneX, end) + LANE_PAD];
			},
			(e, placed) => {
				const before = lastInto.get(e.lower.id);
				lastInto.set(e.lower.id, e);
				return before ? (placed.get(before) ?? 0) + 1 : 0;
			}
		);
		const height = Math.max(
			MIN_BAND,
			U_TOP + uCount * yGap + BAND_MID + (laneCount(runLanes) + 1) * yGap + APPROACH_BOTTOM
		);
		const rowY = bandTop + height;
		for (const node of layers[b]) node.y = rowY;
		// Base approach line closest to the row for run-less edges; each
		// horizontal run gets its own lane above it.
		for (const e of approaches) e.approachY = rowY - APPROACH_BOTTOM;
		for (const [e, lane] of runLanes) e.approachY = rowY - APPROACH_BOTTOM - (lane + 1) * yGap;
		bandTop = rowY;
	}

	// --- Angled U ends -----------------------------------------------------------
	// rowU turn points fan across each node's side exactly like entry fans:
	// FAN_GAP apart while the side has room, evenly compressed beyond its
	// capacity. Sorted by the far endpoint so left-bound Us lean left.
	const uEnds = new Map<string, { e: CEdge; upperEnd: boolean; otherX: number }[]>();
	for (const e of edges) {
		if (e.kind !== 'rowU') continue;
		for (const upperEnd of [true, false]) {
			const node = upperEnd ? e.upper : e.lower;
			const other = upperEnd ? e.lower : e.upper;
			if (!uEnds.has(node.id)) uEnds.set(node.id, []);
			uEnds.get(node.id)?.push({ e, upperEnd, otherX: other.x });
		}
	}
	for (const ends of uEnds.values()) {
		ends.sort((p, q) => p.otherX - q.otherX);
		const step = fanStep(ends.length);
		ends.forEach((end, j) => {
			const off = (j - (ends.length - 1) / 2) * step;
			if (end.upperEnd) end.e.uOffUpper = off;
			else end.e.uOffLower = off;
		});
	}

	// --- Trunk collision pass ----------------------------------------------------
	// A trunk spanning several rows must not run through nodes it passes;
	// nudge sideways until clear (labels excluded — only circle bodies count).
	const allNodes = [...placement.nodes.values()];
	const verts = edges.filter((e) => e.kind === 'fan');
	const spanTopOf = (e: CEdge) => e.upper.y + 1;
	const spanBottomOf = (e: CEdge) => e.approachY - 1;
	const spansOverlap = (p: CEdge, q: CEdge) =>
		Math.min(spanBottomOf(p), spanBottomOf(q)) - Math.max(spanTopOf(p), spanTopOf(q)) >= 8;
	const nodeSlots = new Slots<number>(TRUNK_CLEAR);
	allNodes.forEach((n, i) => nodeSlots.add(i, n.x));
	const clearNodes = () => {
		const trunks = new Slots<CEdge>(trunkGap);
		for (const e of verts) trunks.add(e, e.laneX);
		for (const e of verts) {
			const inTheWay = (i: number) => {
				const n = allNodes[i];
				return (
					Math.abs(e.laneX - n.x) < TRUNK_CLEAR &&
					n.y > spanTopOf(e) &&
					n.y < spanBottomOf(e) &&
					n.id !== e.upper.id &&
					n.id !== e.lower.id
				);
			};
			for (let guard = 0; guard < 24; guard++) {
				const hits = nodeSlots.near(e.laneX).filter(inTheWay);
				if (hits.length === 0) break;
				const hit = allNodes[Math.min(...hits)];
				const dir = e.laneX >= hit.x ? 1 : -1;
				let x = hit.x + dir * TRUNK_CLEAR;
				// Step past lanes already taken by trunks sharing this y-span.
				// Clamping every passer-by to exactly node.x ± TRUNK_CLEAR would stack
				// them on one lane, and the separation pass below would push one back
				// into the node's clearance, which clamps it onto the shared lane
				// again, forever.
				for (let step = 0; step < 24; step++) {
					const taken = trunks
						.near(x)
						.some((o) => o !== e && Math.abs(o.laneX - x) < trunkGap && spansOverlap(o, e));
					if (!taken) break;
					x += dir * trunkGap;
				}
				trunks.delete(e, e.laneX);
				trunks.add(e, x);
				e.laneX = x;
			}
		}
	};
	clearNodes();

	// --- Trunk separation pass -----------------------------------------------
	// Corridor groups already fan `trunkGap` apart, but global-origin trunks
	// hug their node's side and can land on top of an unrelated vertical.
	// Push apart any two trunks whose y-spans overlap, re-clearing nodes after
	// each round so the nudges never trade a line overlap for a node overlap.
	for (let round = 0; round < 4; round++) {
		let moved = false;
		// Every pair is looked at, so the positions sit in a plain array.
		const xs = Float64Array.from(verts, (e) => e.laneX);
		for (let i = 0; i < verts.length; i++) {
			for (let j = i + 1; j < verts.length; j++) {
				const dx = xs[j] - xs[i];
				if (Math.abs(dx) >= trunkGap || !spansOverlap(verts[i], verts[j])) continue;
				const push = (trunkGap - Math.abs(dx)) / 2;
				const dir = dx !== 0 ? Math.sign(dx) : verts[i].upper.x <= verts[j].upper.x ? 1 : -1;
				xs[i] -= dir * push;
				xs[j] += dir * push;
				moved = true;
			}
		}
		if (!moved) break;
		verts.forEach((e, i) => (e.laneX = xs[i]));
		clearNodes();
	}

	return bottom;
}
