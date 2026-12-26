import {
	App,
	Menu as ObsidianMenu,
	Modal,
	Notice,
	TFile,
	TFolder,
	ViewStateResult,
	debounce,
	getIcon,
	normalizePath,
	setTooltip,
} from 'obsidian';
import {
	CSSProperties,
	MouseEvent as ReactMouseEvent,
	PointerEvent as ReactPointerEvent,
	ReactElement,
	ReactNode,
	SVGProps,
	useCallback,
	RefObject,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Root, createRoot } from 'react-dom/client';
import { darkenHex } from '../settings';
import {
	EntityRecord,
	MAPS_FOLDER,
	MAPS_ICON,
	MAPS_IMAGES_FOLDER,
	NODE_SIZE_PRESETS,
	NodeSizePreset,
	VIEW_MAP,
	mapsLabel,
} from '../types';
import { linkTargetOf, ProjectDef } from '../indexer';
import { ConfirmModal, TextInputModal, createAction, ensureFolder } from '../project';
import { roleOf } from '../project-kind';
import { IconPickerModal } from './icon-picker';
import type LoomLoomPlugin from '../main';
import { LoomReactView } from './react-view';
import {
	Caret,
	CaretButton,
	EntityChip,
	Icon,
	IconButton,
	MoreButton,
	NameLink,
	SearchField,
	SearchableSelect,
	StartCue,
	ViewShell,
	noProjectMessage,
} from './common';
import { TutorialStep, advanceTutorial, currentTutorialStep } from '../tutorial';
import { recordLabel } from '../display';
import { PerProject, resolveProject, useIndexVersion, usePageKeys } from './hooks';
import {
	Displacement,
	HOLD_MS,
	hasRoom,
	PanState,
	focusCamera,
	focusNeighborhood,
	panMove,
	runSpring,
	useCameraAnimation,
	useCanvasZoom,
	zoomAt,
} from './mini-graph';
import { EdgeRoute, LANE_EPSILON, edgePoints, packLanes, roundedPath } from '../graph/routing';
import { LocaleKey, t } from '../i18n';
import { projectPath } from '../naming';

/** One drawn zone: a polygon associated (optionally) with a location, which
 *  pins a node inside it. */
/** A door's size when it has none of its own. */
const DOOR_SIZE: NodeSizePreset = 'small';
/** The three marker kinds a zone carries, and which list holds each. */
type PinKind = 'door' | 'itempin' | 'subpin';
const PIN_LIST = { door: 'doors', itempin: 'itemPins', subpin: 'subPins' } as const;
const PIN_OPEN_LABEL = {
	door: 'view.map.pinMenu.openMap',
	itempin: 'view.map.pinMenu.openItem',
	subpin: 'view.map.pinMenu.openSublocation',
} as const;

interface MapZone {
	id: string;
	/** A closed polygon ('zone') or an open, width-rendered centerline ('road'). */
	kind: 'zone' | 'road';
	/** Polygon vertices (zone) or the road's intermediate waypoints (road). A
	 *  road's real endpoints are its start/end locations' nodes, not stored here. */
	points: { x: number; y: number }[];
	/** Road only: link targets of the locations the road connects (its two ends). */
	startLoc?: string | null;
	endLoc?: string | null;
	/** Road stroke width in world units (ignored for zones). */
	width: number;
	/** Fill color (hex) — the outline is a darker shade of it. */
	color: string;
	/** Fill opacity 0..1. */
	alpha: number;
	/** Associated location's link target (file basename), or null. */
	location: string | null;
	/** Node world position (movable within the zone), or null when unassociated. */
	node: { x: number; y: number } | null;
	/** Node size preset (the location node's size). */
	nodeSize: NodeSizePreset;
	/** Portal links to other map pages, drawn as door icons inside the zone.
	 *  `size` defaults to small (`DOOR_SIZE`). */
	doors: { page: string; x: number; y: number; size?: NodeSizePreset; dungeon?: boolean }[];
	/** Item markers dropped inside the zone (link target + position). `size`
	 *  overrides the zone-derived size for that one marker. */
	itemPins: { item: string; x: number; y: number; size?: NodeSizePreset }[];
	/** Sublocation nodes shown inside the zone (a sublocation of the zone's
	 *  location, drawn as a smaller node; link target + position). `size` overrides
	 *  the nesting-derived size for that one node. */
	subPins: { loc: string; x: number; y: number; size?: NodeSizePreset; icon?: string }[];
	/** Locked zones can't be moved or reshaped (still selectable). */
	locked: boolean;
	/** Texture: a polygon's terrain (see TERRAINS), a path's surface (see
	 *  PATH_STYLES — 'bricks' for a road, 'water' for a river), or null for plain. */
	terrain: Texture | null;
	/** A name for a zone or path that isn't a location ("the Silverrun"), shown
	 *  on the map and found by the location search while `named` is on. */
	name: string;
	/** Which identity is in use: a linked location (false, the default) or the
	 *  plain `name`. Switching to the name sets the location aside in `savedLoc`,
	 *  so switching back restores it — one is in use at a time, both are kept. */
	named: boolean;
	savedLoc: { location: string; node: Pt | null } | null;
	/** A sub-zone: the id of the zone it's drawn inside, its location one of
	 *  that zone's sublocations (a map-only choice — the locations themselves
	 *  are unchanged). It has a text label instead of a node, shows when the
	 *  parent's markers do, moves with the parent and stays inside its outline. */
	parentZone: string | null;
}

/** A free text label on a map page ("The Shattered Sea"), centred on x/y. */
interface MapLabel {
	id: string;
	x: number;
	y: number;
	text: string;
	/** Font size in world units — a label is part of the map, so it scales with
	 *  it (fading out once too small or too big on screen, LABEL_PX). */
	size: number;
	/** Clockwise turn in degrees, about x/y. */
	rotation: number;
}

/**
 * A background image placed on a map page — always the BOTTOM layer, under every
 * zone, road and marker, so you draw over it.
 *
 * `w`/`h` are world units and always keep the file's aspect ratio: an import
 * starts at the image's natural pixel size (1 image pixel = 1 world unit, so a
 * scanned map can be traced 1:1), and every resize handle scales both axes
 * together.
 */
interface MapImage {
	id: string;
	/** Vault path of the image file (under `Maps/Images`). */
	path: string;
	/** Top-left corner in world coords. */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Natural pixel size, kept so "real size" can be restored without loading. */
	nw: number;
	nh: number;
	/** A locked image is backdrop only: its interior counts as empty space (drag
	 *  pans the camera, right-click gives the global menu), and only its EDGE
	 *  answers a right-click with the image's own menu. */
	locked: boolean;
	opacity: number;
}

/** One named map page inside a project's Maps file. Pages nest via `parentId`
 *  (folder-like) and order among siblings via `order`. */
interface MapPage {
	id: string;
	name: string;
	parentId: string | null;
	order: number;
	zones: MapZone[];
	/** Background images, painted in order under everything else. */
	images: MapImage[];
	labels: MapLabel[];
	/** The canvas colour (hex), or null for the theme's own. */
	bg: string | null;
}

interface MapsFile {
	version: number;
	activeId: string | null;
	maps: MapPage[];
}

const DEFAULT_ALPHA = 0.35;
/** Wheel-zoom limits for an empty page (a page with content derives its own). */
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 4;
const CLOSE_SNAP = 12; // screen px to the first vertex that closes a draft
const VERTEX_R = 5; // handle radius (screen px)
const CLICK_SLOP = 4; // px of movement below which a node press counts as a click
const NODE_DBL_MS = 220; // short double-click window on a node (open its page)
const FINGER_HOLD_MS = 500; // a finger held this long asks for the context menu
const DELETE_SCRUB_MS = 3000; // grace period before a deleted note's map pins are cleared
const DEFAULT_ROAD_WIDTH = 280; // world units — only for a stored road with no valid width
const MIN_VERTEX_DIST = 12; // screen px — clicks nearer than this to the last vertex don't add one
const FINGER_REACH = 2; // both of those for a finger, which aims less precisely
const SUB_NODE_SCALE = 0.72; // an item pin or sublocation node is this fraction of its zone's node size
const MIN_SUB_NODE_SIZE = 6; // px floor — a pin never shrinks past this

/** Smallest world width a background image can be resized to. */
const IMAGE_MIN_W = 8;
/** Screen-px band around a locked image's border that still opens its menu. */
const IMAGE_EDGE_PX = 10;
/** Half-size (screen px) of an image resize grip, and the half-width of the
 *  invisible drag band along each side. */
const IMAGE_GRIP_PX = 7;
/** Opacity of a main location node once its zone fills the view (see-through,
 *  so the focus is on the sublocations within). */
const CLOSEUP_NODE_OPACITY = 0.28;
/** Zoom of an empty page with no saved camera (a page with content opens fitted). */
const DEFAULT_K = 0.5;

/**
 * Semantic zoom — every zone decides how it draws from its OWN on-screen size
 * (area-equivalent radius × zoom, in px), never from a page-wide mode: zooming out
 * folds small towns into their nodes while a continent beside them stays drawn.
 * The bands are screen px, so they hold for a map drawn at any size. Each is
 * [from, to] for a smoothstep; tune here.
 */
const COLLAPSE_PX: [number, number] = [28, 56]; // fully folded into its node below, fully drawn above
const PINS_PX: [number, number] = [80, 140]; // doors, items and sublocations fade in
const NODE_LABEL_PX: [number, number] = [150, 230]; // the main node gives way to its name
const CLOSEUP_PX: [number, number] = [250, 400]; // that name turns see-through
/** A zone's name label is map lettering, world-sized like a free label: a
 *  font this fraction of the zone's radius, shrunk to fit the name inside the
 *  zone, and a sub-zone's at most SUB_LABEL_SCALE of its parent's, so a part
 *  never reads bigger than the whole (`zoneLabelSize`). A sub-zone's name
 *  shows across its own on-screen band — sub-zones are close-up detail. */
const LABEL_FIT_FRAC = 0.15;
const SUB_LABEL_SCALE = 0.7;
/** How far (a fraction of the zone's radius) a zone's own markers keep from
 *  its sub-zones' edges. */
const PIN_CLEAR = 0.04;
/** How close (screen px) a drawn or dragged zone corner snaps onto another
 *  zone's corner or outline. */
const SNAP_PX = 10;
/** Corners (and where two nearby edges meet) snap from this many times
 *  further away than an edge does, so an angle wins over its own edges. */
const CORNER_SNAP = 2;
const CORNER_RELEASE = 3;
const SUB_LABEL_IN_PX: [number, number] = [8, 12];
const SUB_LABEL_OUT_PX: [number, number] = [90, 150];
/** Markers are sized from their own zone: a zone this many px in radius on
 *  screen draws its node/pins at their preset size, scaling with it, clamped to
 *  MARKER_MIN..MAX × preset so they never vanish or balloon. A folded zone's node
 *  is a constant 1× on screen. No per-map setting — the zones are the scale. */
const MARKER_REF_PX = 85;
const MARKER_MIN = 0.6;
const MARKER_MAX = 1.4;
/** A free label shows across this on-screen font-size band (px): fades in once
 *  readable, fades out once it would dwarf the view. */
const LABEL_IN_PX: [number, number] = [7, 11];
const LABEL_OUT_PX: [number, number] = [140, 220];

/**
 * Terrain presets for a polygon zone: the fill a preset sets, and its texture —
 * a screen-px tile (so its density holds at any zoom) stroked in a darker shade
 * of the zone's colour, masked clear around the zone's markers and labels.
 */
type Terrain = 'water' | 'forest' | 'mountains' | 'fields';
const TERRAINS: Record<Terrain, { icon: string; color: string; alpha: number; tile: [number, number]; d: string }> = {
	water: { icon: 'waves', color: '#7fb2d6', alpha: 0.55, tile: [28, 16], d: 'M2 5q3-3 6 0t6 0M16 13q3-3 6 0t6 0' },
	forest: { icon: 'trees', color: '#8fb47a', alpha: 0.5, tile: [26, 26], d: 'M7 3l4 7H3zM7 10v3M20 15l4 7h-8zM20 22v3' },
	mountains: { icon: 'mountain', color: '#a89a86', alpha: 0.5, tile: [30, 24], d: 'M2 11l5-7 5 7M17 22l5-7 5 7' },
	fields: { icon: 'wheat', color: '#d8c779', alpha: 0.5, tile: [18, 10], d: 'M1 3h7M10 8h6' },
};
/** Every texture a zone or path can carry: the polygon terrains, plus 'bricks',
 *  which only a path draws (dashed blocks along its own direction — a tile
 *  pattern can't turn with a winding road). */
type Texture = Terrain | 'bricks';
const isTexture = (v: unknown): v is Texture => v === 'bricks' || (typeof v === 'string' && v in TERRAINS);
/** Path presets (a path is a road, river, wall… — one tool, styled). `null`
 *  colour = the map's own draw colour. */
const PATH_STYLES: Record<'plain' | 'road' | 'river', { icon: string; color: string | null; alpha: number; texture: Texture | null }> = {
	plain: { icon: 'minus', color: null, alpha: DEFAULT_ALPHA, texture: null },
	road: { icon: 'route', color: '#b9a58a', alpha: 0.75, texture: 'bricks' },
	river: { icon: 'waves', color: '#6fa8d6', alpha: 0.8, texture: 'water' },
};

const smoothstep = ([a, b]: [number, number], x: number): number => {
	const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/** Node size dropdown labels. Translated at use (not stored — the locale can
 *  change at runtime). */
const SIZE_OPTIONS: [NodeSizePreset, () => string][] = [
	['small', () => t('view.map.size.s')],
	['regular', () => t('view.map.size.m')],
	['big', () => t('view.map.size.l')],
	['very-big', () => t('view.map.size.xl')],
];

function newId(): string {
	return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Truncates a too-long node title with an ellipsis (SVG text has no auto-clip). */
function clampLabel(name: string, max = 16): string {
	return name.length > max ? name.slice(0, max - 1).trimEnd() + '…' : name;
}

/** A sublocation drawn as a Lucide icon instead of a dot, in the dot's
 *  colour with a halo in the canvas colour; `r` is the dot's radius, and a
 *  see-through disc of that radius keeps the whole spot pressable. */
function MapIcon({ id, x, y, r, color }: { id: string; x: number; y: number; r: number; color: string }) {
	const size = r * 2.4;
	return (
		<g>
			<circle cx={x} cy={y} r={r} fill={color} fillOpacity={0} />
			<g transform={`translate(${x - size / 2},${y - size / 2}) scale(${size / 24})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
				{/* Colour through `color`: a registered icon's own wrapper strokes
				    in currentColor, which would otherwise be the text colour. */}
				<IconPaths id={id} className="loom-map-icon-halo" stroke="currentColor" strokeWidth={3.5} />
				<IconPaths id={id} stroke="currentColor" strokeWidth={1.5} style={{ color }} />
			</g>
		</g>
	);
}

/** An icon's own paths (from `getIcon`) inside the map svg, on a 24-unit
 *  grid: bundled icons are 24 units, registered ones (Tabler) 100. */
function IconPaths({ id, ...attrs }: { id: string } & SVGProps<SVGGElement>) {
	const ref = useRef<SVGGElement>(null);
	useLayoutEffect(() => {
		const g = ref.current;
		const svg = getIcon(id);
		if (!g || !svg) return;
		g.replaceChildren(...Array.from(svg.childNodes));
		g.setAttribute('transform', `scale(${24 / (svg.viewBox.baseVal.width || 24)})`);
	}, [id]);
	return <g ref={ref} {...attrs} />;
}

/** The Maps tutorial steps' cues (tutorial.ts); `next` adds a Next button. */
const MAP_CUES: Partial<Record<TutorialStep, { key: LocaleKey; next?: true }>> = {
	mapsZoom: { key: 'tutorial.mapsZoom', next: true },
	mapsFocus: { key: 'tutorial.mapsFocus' },
	mapsDraw: { key: 'tutorial.mapsDraw' },
	mapsLink: { key: 'tutorial.mapsLink', next: true },
	mapsSnap: { key: 'tutorial.mapsSnap', next: true },
	mapsElements: { key: 'tutorial.mapsElements', next: true },
};

/** A node-size preset, or undefined when the value isn't one. */
function parsePreset(v: unknown): NodeSizePreset | undefined {
	return v === 'small' || v === 'regular' || v === 'big' || v === 'very-big' ? v : undefined;
}

/** Parses a raw zones array tolerantly. */
/** A zone's stored pins of one kind: entries with a string `key` and finite x/y. */
type RawPin<K extends string> = Record<K, string> & { x: number; y: number; size?: unknown; icon?: unknown; dungeon?: unknown };
function pinEntries<K extends string>(raw: unknown, key: K): RawPin<K>[] {
	if (!Array.isArray(raw)) return [];
	return (raw as Record<string, unknown>[]).filter(
		(p) => !!p && typeof p[key] === 'string' && Number.isFinite(p.x) && Number.isFinite(p.y)
	) as RawPin<K>[];
}

function parseZones(raw: unknown): MapZone[] {
	if (!Array.isArray(raw)) return [];
	const zones: MapZone[] = [];
	for (const z of raw as Partial<MapZone>[]) {
		const kind: 'zone' | 'road' = z && z.kind === 'road' ? 'road' : 'zone';
		// Roads need only 2 points (an open line); zones need a closed polygon.
		const minPts = kind === 'road' ? 2 : 3;
		if (!z || !Array.isArray(z.points)) continue;
		const points = z.points
			.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
			.map((p) => ({ x: p.x, y: p.y }));
		if (points.length < minPts) continue;
		zones.push({
			id: typeof z.id === 'string' ? z.id : newId(),
			kind,
			points,
			startLoc: typeof z.startLoc === 'string' ? z.startLoc : null,
			endLoc: typeof z.endLoc === 'string' ? z.endLoc : null,
			width: typeof z.width === 'number' && Number.isFinite(z.width) && z.width > 0 ? z.width : DEFAULT_ROAD_WIDTH,
			color: typeof z.color === 'string' ? z.color : '#c9a36b',
			alpha: typeof z.alpha === 'number' ? Math.max(0, Math.min(1, z.alpha)) : DEFAULT_ALPHA,
			location: typeof z.location === 'string' ? z.location : null,
			node:
				z.node && Number.isFinite(z.node.x) && Number.isFinite(z.node.y)
					? { x: z.node.x, y: z.node.y }
					: null,
			nodeSize: parsePreset(z.nodeSize) ?? 'regular',
			doors: pinEntries(z.doors, 'page').map((dr) => ({
				page: dr.page,
				x: dr.x,
				y: dr.y,
				size: parsePreset(dr.size),
				dungeon: dr.dungeon === true || undefined,
			})),
			itemPins: pinEntries(z.itemPins, 'item').map((it) => ({ item: it.item, x: it.x, y: it.y, size: parsePreset(it.size) })),
			subPins: pinEntries(z.subPins, 'loc').map((sp) => ({
				loc: sp.loc,
				x: sp.x,
				y: sp.y,
				size: parsePreset(sp.size),
				icon: typeof sp.icon === 'string' ? sp.icon : undefined,
			})),
			locked: z.locked === true,
			terrain: isTexture(z.terrain) ? z.terrain : null,
			name: typeof z.name === 'string' ? z.name : '',
			named: z.named === true,
			parentZone: typeof z.parentZone === 'string' ? z.parentZone : null,
			savedLoc:
				z.savedLoc && typeof z.savedLoc.location === 'string'
					? {
							location: z.savedLoc.location,
							node:
								z.savedLoc.node && Number.isFinite(z.savedLoc.node.x) && Number.isFinite(z.savedLoc.node.y)
									? { x: z.savedLoc.node.x, y: z.savedLoc.node.y }
									: null,
						}
					: null,
		});
	}
	// A sub-zone answers clicks through its parent: without one on the map it
	// becomes a zone of its own.
	const ids = new Set(zones.map((z) => z.id));
	for (const z of zones) if (z.parentZone && !ids.has(z.parentZone)) z.parentZone = null;
	return zones;
}

function parseLabels(raw: unknown): MapLabel[] {
	if (!Array.isArray(raw)) return [];
	const out: MapLabel[] = [];
	for (const l of raw as Partial<MapLabel>[]) {
		if (!l || typeof l.text !== 'string' || typeof l.x !== 'number' || typeof l.y !== 'number') continue;
		if (typeof l.size !== 'number' || !(l.size > 0)) continue;
		out.push({
			id: typeof l.id === 'string' ? l.id : newId(),
			x: l.x,
			y: l.y,
			text: l.text,
			size: l.size,
			rotation: typeof l.rotation === 'number' && Number.isFinite(l.rotation) ? l.rotation : 0,
		});
	}
	return out;
}

/** Parses a raw background-image array tolerantly (drops unusable entries). */
function parseImages(raw: unknown): MapImage[] {
	if (!Array.isArray(raw)) return [];
	const out: MapImage[] = [];
	for (const im of raw as Partial<MapImage>[]) {
		if (!im || typeof im.path !== 'string') continue;
		const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
		const nw = Math.max(1, num(im.nw, 100));
		const nh = Math.max(1, num(im.nh, 100));
		const w = Math.max(IMAGE_MIN_W, num(im.w, nw));
		out.push({
			id: typeof im.id === 'string' ? im.id : newId(),
			path: im.path,
			x: num(im.x, 0),
			y: num(im.y, 0),
			w,
			// Height always follows the natural aspect ratio, whatever was stored.
			h: Math.max(1, (w * nh) / nw),
			nw,
			nh,
			locked: im.locked === true,
			opacity: Math.max(0.05, Math.min(1, num(im.opacity, 1))),
		});
	}
	return out;
}

/** Equivalent-circle radius of a polygon in world units (0 when degenerate). */
function polygonRadius(pts: { x: number; y: number }[]): number {
	let a = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
	const area = Math.abs(a) / 2;
	return area > 0 ? Math.sqrt(area / Math.PI) : 0;
}

/** The camera that frames a page's zones and images in a w×h view, or null for
 *  an empty page. */
function fitCamera(zones: MapZone[], images: MapImage[], w: number, h: number): Camera | null {
	const pts = [
		...zones.flatMap((z) => z.points),
		...images.flatMap((im) => [
			{ x: im.x, y: im.y },
			{ x: im.x + im.w, y: im.y + im.h },
		]),
	];
	if (pts.length === 0) return null;
	const x0 = Math.min(...pts.map((p) => p.x));
	const x1 = Math.max(...pts.map((p) => p.x));
	const y0 = Math.min(...pts.map((p) => p.y));
	const y1 = Math.max(...pts.map((p) => p.y));
	const k = 0.9 * Math.min(w / Math.max(1e-6, x1 - x0), h / Math.max(1e-6, y1 - y0));
	return { k, tx: w / 2 - ((x0 + x1) / 2) * k, ty: h / 2 - ((y0 + y1) / 2) * k };
}

/** Wheel-zoom range from the page's own content: out to a quarter of the fit-all
 *  view, in until its smallest zone is about a viewport across. */
function zoomLimits(zones: MapZone[], images: MapImage[], w: number, h: number): [number, number] {
	const fit = fitCamera(zones, images, w, h);
	if (!fit) return [MIN_ZOOM, MAX_ZOOM];
	const radii = zones
		.filter((z) => z.kind === 'zone')
		.map((z) => polygonRadius(z.points))
		.filter((r) => r > 0);
	const inK = radii.length ? Math.min(w, h) / Math.min(...radii) : fit.k * 20;
	return [fit.k / 4, Math.max(fit.k * 4, inK)];
}

type ProjectRef = { root: string; name: string };

/** Path of a project's Maps store — `Entities/Maps/<Project> Maps.json`. */
export function mapsFilePath(project: ProjectRef): string {
	return projectPath(project, `${MAPS_FOLDER}/${project.name} Maps.json`);
}

/** Where a project's background images are copied. */
export function mapsImagesPath(project: ProjectRef): string {
	return projectPath(project, MAPS_IMAGES_FOLDER);
}

/** A project's Maps store, or null when it has none yet (nothing drawn). */
export function findMapsFile(app: App, project: ProjectRef): TFile | null {
	return app.vault.getFileByPath(mapsFilePath(project));
}

/** `zs` with every link to the note `from` (a basename) pointed at `to` — a
 *  zone's location and set-aside location, a path's ends, item and sublocation
 *  pins. `to` null unlinks them (the pins go). Returns `zs` itself when nothing
 *  named `from`. */
function relinkZones(zs: MapZone[], from: string, to: string | null): MapZone[] {
	let changed = false;
	const out = zs.map((z) => {
		const touched =
			z.location === from ||
			z.savedLoc?.location === from ||
			z.startLoc === from ||
			z.endLoc === from ||
			z.subPins.some((sp) => sp.loc === from) ||
			z.itemPins.some((it) => it.item === from);
		if (!touched) return z;
		changed = true;
		const swap = <T extends string | null | undefined>(v: T) => (v === from ? to : v);
		return {
			...z,
			location: swap(z.location),
			startLoc: swap(z.startLoc),
			endLoc: swap(z.endLoc),
			savedLoc: z.savedLoc?.location === from ? (to ? { ...z.savedLoc, location: to } : null) : z.savedLoc,
			subPins: to
				? z.subPins.map((sp) => (sp.loc === from ? { ...sp, loc: to } : sp))
				: z.subPins.filter((sp) => sp.loc !== from),
			itemPins: to
				? z.itemPins.map((it) => (it.item === from ? { ...it, item: to } : it))
				: z.itemPins.filter((it) => it.item !== from),
		};
	});
	return changed ? out : zs;
}

/** Points a renamed note's links in the project's Maps file at its new name,
 *  for a map that isn't open (an open one relinks its own state and saves). */
export async function relinkInMapsFile(app: App, project: ProjectRef, from: string, to: string): Promise<void> {
	const f = findMapsFile(app, project);
	if (!f) return;
	await app.vault.process(f, (text) => {
		const file = parseMapsFile(text);
		if (!file) return text;
		const maps = file.maps.map((m) => {
			const zones = relinkZones(m.zones, from, to);
			return zones === m.zones ? m : { ...m, zones };
		});
		return maps.some((m, i) => m !== file.maps[i]) ? JSON.stringify({ ...file, maps }, null, '\t') : text;
	});
}

/** Whether any map of the project shows a location `isIt` accepts (by link target). */
export async function onAnyMap(app: App, project: ProjectRef, isIt: (location: string) => boolean): Promise<boolean> {
	const f = findMapsFile(app, project);
	const file = f && (await app.vault.read(f).then(parseMapsFile).catch(() => null));
	return !!file && file.maps.some((m) => m.zones.some((z) => !!z.location && isIt(z.location)));
}

/** Takes a location's zones off every map of the project. */
export async function removeFromMaps(app: App, project: ProjectRef, isIt: (location: string) => boolean): Promise<void> {
	const f = findMapsFile(app, project);
	if (!f) return;
	await app.vault.process(f, (text) => {
		const file = parseMapsFile(text);
		if (!file) return text;
		const maps = file.maps.map((m) => ({ ...m, zones: m.zones.filter((z) => !z.location || !isIt(z.location)) }));
		return maps.some((m, i) => m.zones.length !== file.maps[i].zones.length)
			? JSON.stringify({ ...file, maps }, null, '\t')
			: text;
	});
}

/** How many map pages a Maps file's text holds — the count on the home
 *  wheel's Maps entry. 0 for no file (null) or an unreadable one. */
export function mapPageCount(text: string | null): number {
	if (text === null) return 0;
	try {
		return parseMapsFile(text)?.maps.length ?? 0;
	} catch {
		return 0;
	}
}

/** A single default page (used for a brand-new project map). */
function defaultPages(): MapPage[] {
	return [{ id: newId(), name: t('view.map.defaultMapName'), parentId: null, order: 0, zones: [], images: [], labels: [], bg: null }];
}

/**
 * Downscaled thumbnails for the background-image picker, cached per file+mtime
 * for the session.
 *
 * A 28px `<img src={resourcePath}>` still makes the browser decode the WHOLE
 * image: a 4620×7840 map photo is 36 MP, i.e. ~145 MB of bitmap each, ~4.6 GB for
 * a folder of 32 of them. So each file is read once and decoded straight to
 * `THUMB_PX` wide via `createImageBitmap`'s resize (the full-size bitmap is never
 * retained), then kept as a tiny data URL.
 */
const THUMB_PX = 192;
const thumbCache = new Map<string, string>();
/** Thumbnails are built one at a time — a burst of rows decoding in parallel is
 *  what stalls the UI, and the queue keeps the newest scroll position responsive. */
let thumbQueue: Promise<unknown> = Promise.resolve();

const thumbKey = (file: TFile) => `${file.path}:${file.stat.mtime}`;

async function buildThumb(app: App, file: TFile): Promise<string | null> {
	const key = thumbKey(file);
	const cached = thumbCache.get(key);
	if (cached) return cached;
	try {
		const bmp = await createImageBitmap(new Blob([await app.vault.readBinary(file)]), {
			// Width only — the height follows the aspect ratio, and the CSS crops it.
			resizeWidth: THUMB_PX,
			resizeQuality: 'low',
		});
		const canvas = createEl('canvas');
		canvas.width = bmp.width;
		canvas.height = bmp.height;
		canvas.getContext('2d')?.drawImage(bmp, 0, 0);
		bmp.close();
		const url = canvas.toDataURL('image/png');
		thumbCache.set(key, url);
		return url;
	} catch {
		// Undecodable (or an SVG with no intrinsic size) — the row keeps its blank.
		return null;
	}
}

/** One picker tile's thumbnail: blank until it's actually scrolled into view,
 *  then its cached data URL. Nothing off-screen is ever decoded. */
function ImageThumb({ plugin, file }: { plugin: LoomLoomPlugin; file: TFile }) {
	const [url, setUrl] = useState<string | null>(() => thumbCache.get(thumbKey(file)) ?? null);
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (url) return;
		const el = ref.current;
		if (!el) return;
		let cancelled = false;
		const io = new IntersectionObserver(
			(entries) => {
				if (!entries.some((e) => e.isIntersecting)) return;
				io.disconnect();
				thumbQueue = thumbQueue.then(async () => {
					if (cancelled) return;
					const next = await buildThumb(plugin.app, file);
					if (!cancelled && next) setUrl(next);
				});
			},
			{ root: el.closest('.loom-map-image-grid'), rootMargin: '200px' }
		);
		io.observe(el);
		return () => {
			cancelled = true;
			io.disconnect();
		};
	}, [plugin, file, url]);
	if (!url) return <span className="loom-map-image-thumb" ref={ref} />;
	return <img className="loom-map-image-thumb" src={url} alt="" decoding="async" />;
}

/** Keeps a floating menu — and any popover open inside it — within the map
 *  canvas and above its tools: after every render it measures them and nudges
 *  the menu back in by however much they overflow an edge (8px margin). Menus
 *  anchor at the cursor, so near the canvas edge they'd otherwise be clipped. */
function useKeepInMap(ref: RefObject<HTMLElement | null>) {
	useLayoutEffect(() => {
		const el = ref.current;
		const wrap = el?.closest('.loom-map-wrap');
		if (!el || !wrap) return;
		el.setCssProps({ translate: 'none' });
		const box = wrap.getBoundingClientRect();
		const rects = [el, ...Array.from(el.querySelectorAll<HTMLElement>('.loom-map-palette-pop'))].map((e) =>
			e.getBoundingClientRect()
		);
		const l = Math.min(...rects.map((r) => r.left));
		const r = Math.max(...rects.map((r2) => r2.right));
		const tp = Math.min(...rects.map((r2) => r2.top));
		const b = Math.max(...rects.map((r2) => r2.bottom));
		const m = 8;
		const bottom = wrap.querySelector('.loom-map-tools')?.getBoundingClientRect().top ?? box.bottom;
		// Pull back from the right/bottom edge, but never past the left/top one.
		const dx = Math.max(box.left + m - l, Math.min(0, box.right - m - r));
		const dy = Math.max(box.top + m - tp, Math.min(0, bottom - m - b));
		if (dx || dy) el.setCssProps({ translate: `${dx}px ${dy}px` });
	});
}

/** The background-image browser: every image already in the project's Maps
 *  images folder as a searchable thumbnail grid, plus "Import image…". Picking
 *  one (or importing) closes it; the caller places the image. */
class ImagePickerModal extends Modal {
	private root: Root | null = null;

	constructor(
		private plugin: LoomLoomPlugin,
		private files: TFile[],
		private onPickFile: (file: TFile) => void,
		private onImport: () => void
	) {
		super(plugin.app);
	}

	onOpen(): void {
		this.modalEl.addClass('loom-map-image-modal');
		// Top-anchored: the grid's height changes as the search filters it, and a
		// centred modal would move the search bar with every keystroke.
		this.containerEl.addClass('loom-modal-top');
		this.setTitle(t('view.map.backgroundImage'));
		this.root = createRoot(this.contentEl);
		this.root.render(
			<ImagePicker
				plugin={this.plugin}
				files={this.files}
				onPick={(f) => {
					this.close();
					this.onPickFile(f);
				}}
				onImport={() => {
					this.close();
					this.onImport();
				}}
			/>
		);
	}

	onClose(): void {
		this.root?.unmount();
		this.root = null;
		this.contentEl.empty();
	}
}

function ImagePicker({
	plugin,
	files,
	onPick,
	onImport,
}: {
	plugin: LoomLoomPlugin;
	files: TFile[];
	onPick: (file: TFile) => void;
	onImport: () => void;
}) {
	const [query, setQuery] = useState('');
	const q = query.trim().toLowerCase();
	const shown = q ? files.filter((f) => f.basename.toLowerCase().includes(q)) : files;
	return (
		<div className="loom-map-image-browser">
			<div className="loom-map-image-bar">
				{files.length > 0 ? (
					<SearchField
						placeholder={t('view.map.searchImages', { count: files.length })}
						value={query}
						onChange={setQuery}
					/>
				) : (
					<span className="loom-map-image-empty">{t('view.map.nothingImportedYet')}</span>
				)}
				<button className="mod-cta" onClick={onImport}>
					{t('view.map.importImage')}
				</button>
			</div>
			<div className="loom-map-image-grid">
				{shown.map((f) => (
					<button key={f.path} className="loom-map-image-tile" aria-label={f.name} onClick={() => onPick(f)}>
						<ImageThumb plugin={plugin} file={f} />
						<span>{f.basename}</span>
					</button>
				))}
				{shown.length === 0 && files.length > 0 ? (
					<div className="loom-map-image-empty">{t('common.noMatches')}</div>
				) : null}
			</div>
		</div>
	);
}

/** Parses the persisted Maps file. Returns null when nothing usable is found. */
function parseMapsFile(text: string): MapsFile | null {
	try {
		const d = JSON.parse(text) as { maps?: unknown; activeId?: unknown };
		if (Array.isArray(d.maps)) {
			const maps: MapPage[] = (d.maps as Partial<MapPage>[]).map((m, i) => {
				const zones = parseZones(m.zones);
				return {
					id: typeof m.id === 'string' ? m.id : newId(),
					name: typeof m.name === 'string' && m.name.trim() !== '' ? m.name : t('view.map.defaultMapName'),
					parentId: typeof m.parentId === 'string' ? m.parentId : null,
					order: typeof m.order === 'number' ? m.order : i,
					zones,
					images: parseImages(m.images),
					labels: parseLabels(m.labels),
					bg: typeof m.bg === 'string' && /^#[0-9a-f]{6}$/i.test(m.bg) ? m.bg : null,
				};
			});
			if (maps.length === 0) return { version: 2, activeId: null, maps: defaultPages() };
			return { version: 2, activeId: typeof d.activeId === 'string' ? d.activeId : null, maps };
		}
	} catch {
		/* fall through */
	}
	return null;
}

/** Any CSS colour as #rrggbb (a canvas context normalises it), for a colour
 *  input's value; mid-grey if it can't be read. */
function cssColorToHex(color: string): string {
	const ctx = createEl('canvas').getContext('2d');
	if (!ctx || !color) return '#808080';
	ctx.fillStyle = color;
	const out = ctx.fillStyle;
	return /^#[0-9a-f]{6}$/i.test(out) ? out : '#808080';
}

/** A darker shade of a hex color (for zone outlines + nodes). */
const darker = (hex: string, factor = 0.6): string => darkenHex(hex, factor);

/** Ink for a glyph drawn over `hex`: a darker shade of the same hue on a light
 *  fill, a lighter shade on a dark fill — so it always contrasts (chosen by
 *  perceived luminance). */
function glyphInk(hex: string): string {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return '#333333';
	const n = parseInt(m[1], 16);
	const r = (n >> 16) & 0xff;
	const g = (n >> 8) & 0xff;
	const b = n & 0xff;
	const L = 0.2126 * r + 0.7152 * g + 0.0722 * b; // 0..255 perceived
	if (L < 110) {
		// Dark fill → lighten toward white (keep the hue).
		const up = (c: number) => Math.round(c + (255 - c) * 0.72);
		return `#${((1 << 24) | (up(r) << 16) | (up(g) << 8) | up(b)).toString(16).slice(1)}`;
	}
	// Light fill → darken.
	return darker(hex, 0.45);
}

/** Lucide `sparkle` (24-unit), marking main-location nodes. */
const SPARKLE_PATH =
	'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z';

/** The axis-aligned box spanned by two opposite corners. */
function boxOf(a: { x: number; y: number }, b: { x: number; y: number }) {
	return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
}

/** An SVG path `d` through `pts` (open; append ' Z' to close). */
function pathD(pts: { x: number; y: number }[]): string {
	return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
}

/** A zone's node: its placed `node`, else the vertex centroid. */
function nodeOf(z: MapZone): { x: number; y: number } {
	return z.node ?? centroid(z.points);
}

/** Mean of the points; (0, 0) for none. */
function centroid(points: Pt[]): Pt {
	const s = points.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
	const n = points.length || 1;
	return { x: s.x / n, y: s.y / n };
}

/** Area (balance) centroid of a polygon; falls back to the vertex average for a
 *  degenerate (zero-area) shape. */
function polygonCentroid(pts: { x: number; y: number }[]): { x: number; y: number } {
	let a = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const cross = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
		a += cross;
		cx += (pts[j].x + pts[i].x) * cross;
		cy += (pts[j].y + pts[i].y) * cross;
	}
	if (Math.abs(a) < 1e-6) return centroid(pts);
	return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** The point half-way along a polyline's total length (a road's middle). */
function polylineMidpoint(pts: { x: number; y: number }[]): { x: number; y: number } {
	if (pts.length < 2) return pts[0] ?? { x: 0, y: 0 };
	let total = 0;
	for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
	let half = total / 2;
	for (let i = 1; i < pts.length; i++) {
		const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
		if (half <= seg) {
			const t = seg === 0 ? 0 : half / seg;
			return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
		}
		half -= seg;
	}
	return pts[pts.length - 1];
}

function pointInPolygon(px: number, py: number, pts: { x: number; y: number }[]): boolean {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const xi = pts[i].x;
		const yi = pts[i].y;
		const xj = pts[j].x;
		const yj = pts[j].y;
		const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
		if (intersect) inside = !inside;
	}
	return inside;
}

function nearestOnSegment(
	p: { x: number; y: number },
	a: { x: number; y: number },
	b: { x: number; y: number }
): { x: number; y: number } {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len2 = dx * dx + dy * dy || 1;
	let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
	t = Math.max(0, Math.min(1, t));
	return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Nearest point to `p` on the path through `pts` (`closed` adds the
 *  last→first segment): the point `q`, its distance `d`, and `i`, the index of
 *  that segment's start vertex (-1 when there's no segment). The first segment
 *  wins a tie. */
function nearestOnPath(p: Pt, pts: Pt[], closed: boolean): { q: Pt; d: number; i: number } {
	let best = { q: pts[0] ?? p, d: Infinity, i: -1 };
	const last = closed ? pts.length : pts.length - 1;
	for (let i = 0; i < last; i++) {
		const q = nearestOnSegment(p, pts[i], pts[(i + 1) % pts.length]);
		const d = Math.hypot(p.x - q.x, p.y - q.y);
		if (d < best.d) best = { q, d, i };
	}
	return best;
}

function distToPolygon(px: number, py: number, pts: Pt[]): number {
	return nearestOnPath({ x: px, y: py }, pts, true).d;
}

/** Segment/segment intersection parameter `t` along p1→p2 (0..1), or null. */
function segIntersectT(
	p1: { x: number; y: number },
	p2: { x: number; y: number },
	p3: { x: number; y: number },
	p4: { x: number; y: number }
): number | null {
	const d1x = p2.x - p1.x;
	const d1y = p2.y - p1.y;
	const d2x = p4.x - p3.x;
	const d2y = p4.y - p3.y;
	const denom = d1x * d2y - d1y * d2x;
	if (Math.abs(denom) < 1e-9) return null;
	const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / denom;
	const u = ((p3.x - p1.x) * d1y - (p3.y - p1.y) * d1x) / denom;
	return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** Where segment `from`→`to` first crosses a polygon boundary (from inside → the
 *  zone edge). Returns `from` when it never crosses. */
function boundaryExit(
	from: { x: number; y: number },
	to: { x: number; y: number },
	poly: { x: number; y: number }[]
): { x: number; y: number } {
	let bestT = Infinity;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const t = segIntersectT(from, to, poly[j], poly[i]);
		if (t !== null && t > 1e-6 && t < bestT) bestT = t;
	}
	if (bestT === Infinity) return from;
	return { x: from.x + (to.x - from.x) * bestT, y: from.y + (to.y - from.y) * bestT };
}

/** Re-shapes a path to `next` (same number of points) and carries what sits on
 *  it along: its own node, doors, items and sublocation pins keep their spot
 *  ALONG the path — same segment, same fraction, same offset — so moving a knot
 *  moves them with that stretch of path instead of leaving them behind. */
function reshapeRoad(road: MapZone, next: Pt[]): MapZone {
	const old = road.points;
	const carry = <T extends Pt>(p: T): T => {
		let best = { d: Infinity, i: 0, t: 0, q: { x: p.x, y: p.y } };
		for (let i = 0; i < old.length - 1; i++) {
			const a = old[i];
			const b = old[i + 1];
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
			const q = { x: a.x + t * dx, y: a.y + t * dy };
			const d = Math.hypot(p.x - q.x, p.y - q.y);
			if (d < best.d) best = { d, i, t, q };
		}
		const a = next[best.i] ?? p;
		const b = next[best.i + 1] ?? a;
		const moved = { x: a.x + (b.x - a.x) * best.t + p.x - best.q.x, y: a.y + (b.y - a.y) * best.t + p.y - best.q.y };
		return { ...p, ...clampToCapsule(moved, next, road.width / 2) };
	};
	return {
		...road,
		points: next,
		node: road.node ? carry(road.node) : null,
		doors: road.doors.map(carry),
		itemPins: road.itemPins.map(carry),
		subPins: road.subPins.map(carry),
	};
}

/** `list` with zone `id`'s outline set to `next`. What sits on the old
 *  outline is carried along — same edge, same fraction along it (the nearest
 *  point on the new outline when the vertex count changed) — so it stays on
 *  it: path ends attached to the zone and, with `shared`, every other zone's
 *  corners lying on it (neighbours sharing a border, sub-zones built along
 *  it), which in turn carry what lies on theirs. A zone's own parents are
 *  never carried (a sub-zone doesn't reshape the zone it's in), and its
 *  sub-zones' corners the new outline left outside come in onto it.
 *  `stack` is the zones already being reshaped up the call chain. */
function withOutline(
	list: MapZone[],
	id: string,
	next: Pt[],
	shared: boolean | Set<string> = true,
	stack: string[] = []
): MapZone[] {
	const zone = list.find((z) => z.id === id);
	if (!zone) return list;
	const old = zone.points;
	const carry = (p: Pt): Pt => {
		const { i } = nearestOnPath(p, old, true);
		if (next.length !== old.length || i < 0) return nearestOnPath(p, next, true).q;
		const a = old[i];
		const b = old[(i + 1) % old.length];
		const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
		const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len2));
		const na = next[i];
		const nb = next[(i + 1) % next.length];
		return { x: na.x + (nb.x - na.x) * t, y: na.y + (nb.y - na.y) * t };
	};
	const loc = zone.kind === 'zone' ? zone.location : null;
	let result = list.map((z) => {
		if (z.id === id) return { ...z, points: next };
		if (!loc || z.kind !== 'road' || z.points.length < 2) return z;
		const atStart = z.startLoc === loc;
		const atEnd = z.endLoc === loc;
		if (!atStart && !atEnd) return z;
		const last = z.points.length - 1;
		return reshapeRoad(
			z,
			z.points.map((p, i) => ((atStart && i === 0) || (atEnd && i === last) ? carry(p) : p))
		);
	});
	if (zone.kind !== 'zone') return result;
	const inStack = [...stack, id];
	// With a set, only those zones' corners may be carried.
	const may = (zid: string) => shared === true || (shared !== false && shared.has(zid));
	if (shared !== false) {
		const eps = outlineEps(old);
		const onOld = (p: Pt) => nearestOnPath(p, old, true).d <= eps;
		const ancestors = new Set<string>();
		for (let p = zone.parentZone; p && !ancestors.has(p); p = list.find((z) => z.id === p)?.parentZone ?? null)
			ancestors.add(p);
		for (const otherId of result.map((z) => z.id)) {
			const other = result.find((z) => z.id === otherId);
			if (!other || other.kind !== 'zone' || inStack.includes(otherId) || ancestors.has(otherId)) continue;
			if (!may(otherId) || !other.points.some(onOld)) continue;
			result = withOutline(result, otherId, other.points.map((p) => (onOld(p) ? carry(p) : p)), shared, inStack);
		}
	}
	for (const child of result.filter((z) => z.parentZone === id)) {
		const inside = followOutline(
			child.points.map((p) => clampToPolygon(p, next)),
			next
		);
		if (inside.length !== child.points.length || inside.some((p, i) => p !== child.points[i]))
			result = withOutline(result, child.id, inside, shared, inStack);
	}
	return result;
}

/** A tolerance for "lies on this outline": a millionth of its size. */
function outlineEps(pts: Pt[]): number {
	const xs = pts.map((p) => p.x);
	const ys = pts.map((p) => p.y);
	return 1e-6 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 1e-9;
}

/** The zones with a corner on zone `id`'s outline, and on those zones'
 *  outlines in turn — what `withOutline` would carry right now. A drag takes
 *  this once, at its start, so a zone it snaps onto mid-drag isn't mistaken
 *  for one that was sharing the border all along. */
function sharedZones(list: MapZone[], id: string): Set<string> {
	const ids = new Set<string>();
	const queue = [id];
	while (queue.length) {
		const zid = queue.shift();
		const zone = list.find((z) => z.id === zid);
		if (!zone || zone.kind !== 'zone') continue;
		const eps = outlineEps(zone.points);
		const ancestors = new Set<string>();
		for (let p = zone.parentZone; p && !ancestors.has(p); p = list.find((z) => z.id === p)?.parentZone ?? null)
			ancestors.add(p);
		for (const other of list) {
			if (other.kind !== 'zone' || other.id === id || ids.has(other.id) || ancestors.has(other.id)) continue;
			if (!other.points.some((p) => nearestOnPath(p, zone.points, true).d <= eps)) continue;
			ids.add(other.id);
			queue.push(other.id);
		}
	}
	return ids;
}

/** `pts` (a sub-zone inside polygon `outer`) with every edge that runs from
 *  the outline to the outline but leaves `outer` — the outline bent in between
 *  them — made to follow it: the outline's corners between its two ends (the
 *  shorter way round) are added to the sub-zone. */
function followOutline(pts: Pt[], outer: Pt[]): Pt[] {
	const eps = outlineEps(outer);
	const n = outer.length;
	const out: Pt[] = [];
	const leaves = (a: Pt, b: Pt) => {
		for (let k = 1; k < 10; k++) {
			const t = k / 10;
			const q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
			if (!pointInPolygon(q.x, q.y, outer) && nearestOnPath(q, outer, true).d > eps) return true;
		}
		return false;
	};
	const pathLen = (a: Pt, mid: Pt[], b: Pt) =>
		[a, ...mid, b].reduce((sum, p, i, all) => (i ? sum + Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) : 0), 0);
	pts.forEach((a, i) => {
		out.push(a);
		const b = pts[(i + 1) % pts.length];
		const na = nearestOnPath(a, outer, true);
		const nb = nearestOnPath(b, outer, true);
		if (na.d > eps || nb.d > eps || na.i === nb.i || !leaves(a, b)) return;
		// Segment k runs outer[k] -> outer[k + 1]: forward from a's segment the
		// corners are outer[na.i + 1] .. outer[nb.i]; backward outer[na.i] ..
		// outer[nb.i + 1].
		const fwd: Pt[] = [];
		for (let k = (na.i + 1) % n, g = 0; g < n; k = (k + 1) % n, g++) {
			fwd.push(outer[k]);
			if (k === nb.i) break;
		}
		const back: Pt[] = [];
		for (let k = na.i, g = 0; g < n; k = (k - 1 + n) % n, g++) {
			back.push(outer[k]);
			if (k === (nb.i + 1) % n) break;
		}
		const off = (p: Pt) => Math.hypot(p.x - a.x, p.y - a.y) > eps && Math.hypot(p.x - b.x, p.y - b.y) > eps;
		const path = (pathLen(a, fwd, b) <= pathLen(a, back, b) ? fwd : back).filter(off);
		out.push(...path.map((p) => ({ x: p.x, y: p.y })));
	});
	return out;
}

/** The offset that brings `pts` back inside polygon `outer`: each pass shifts
 *  them by the furthest outside point's gap to the outline, so a shape pressed
 *  against an edge slides along it. Zero when already inside. */
function pushInside(pts: Pt[], outer: Pt[]): Pt {
	let ox = 0;
	let oy = 0;
	for (let pass = 0; pass < 8; pass++) {
		let gap = { x: 0, y: 0, d: 1e-9 };
		for (const p of pts) {
			const q = { x: p.x + ox, y: p.y + oy };
			if (pointInPolygon(q.x, q.y, outer)) continue;
			const n = nearestOnPath(q, outer, true);
			if (n.d > gap.d) gap = { x: n.q.x - q.x, y: n.q.y - q.y, d: n.d };
		}
		if (gap.d <= 1e-9) break;
		ox += gap.x;
		oy += gap.y;
	}
	return { x: ox, y: oy };
}

function translateZoneWithRoads(list: MapZone[], movedId: string, dx: number, dy: number): MapZone[] {
	return transformZoneWithRoads(list, movedId, (p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** Turns `p` by `a` radians about `c`. */
function rotateAbout(c: Pt, a: number): (p: Pt) => Pt {
	const cos = Math.cos(a);
	const sin = Math.sin(a);
	return (p) => ({ x: c.x + (p.x - c.x) * cos - (p.y - c.y) * sin, y: c.y + (p.x - c.x) * sin + (p.y - c.y) * cos });
}

/** Scales `p` by `f` about `c`. */
function scaleAbout(c: Pt, f: number): (p: Pt) => Pt {
	return (p) => ({ x: c.x + (p.x - c.x) * f, y: c.y + (p.y - c.y) * f });
}

/** A zone and every sub-zone drawn in it, at any depth, each after its parent. */
function zoneFamily(list: MapZone[], id: string): Set<MapZone> {
	const family = new Set(list.filter((z) => z.id === id));
	// Walking a set also visits what's added on the way.
	for (const at of family) for (const z of list) if (z.parentZone === at.id) family.add(z);
	return family;
}

/** Moves the zone's every point (outline, node, pins), and those of every
 *  sub-zone in it, through `shiftPt` — a translate, rotate or scale. If it's a
 *  location polygon, the matching endpoint
 *  of every road attached to that location goes through it too, so roads stay
 *  connected (a road stores its own endpoints, which otherwise stay frozen and
 *  detach). Roads are matched by location link target. */
function transformZoneWithRoads(list: MapZone[], movedId: string, shiftPt: (p: Pt) => Pt): MapZone[] {
	const moved = list.find((z) => z.id === movedId);
	if (!moved) return list;
	const shiftArr = <T extends Pt>(arr: T[]): T[] => arr.map((p) => ({ ...p, ...shiftPt(p) }));
	const movedLoc = moved.kind !== 'road' ? moved.location : null;
	const zoneIdForLoc = (lp: string | null | undefined): string | null =>
		lp ? list.find((z) => z.kind === 'zone' && z.location === lp)?.id ?? null : null;
	const family = zoneFamily(list, movedId);
	return list.map((z) => {
		if (z.id !== movedId && family.has(z))
			return {
				...z,
				points: z.points.map(shiftPt),
				doors: shiftArr(z.doors),
				itemPins: shiftArr(z.itemPins),
				subPins: shiftArr(z.subPins),
			};
		if (z.id === movedId) {
			const shifted = {
				...z,
				points: z.points.map(shiftPt),
				node: z.node ? shiftPt(z.node) : null,
				doors: shiftArr(z.doors),
				itemPins: shiftArr(z.itemPins),
				subPins: shiftArr(z.subPins),
			};
			if (z.kind !== 'road' || z.points.length < 2) return shifted;
			// A moved path keeps its linked ends exactly where they're connected;
			// only the rest of it moves (its node and pins ride along via reshapeRoad).
			const last = z.points.length - 1;
			const pts = z.points.map((p, i) =>
				(i === 0 && z.startLoc) || (i === last && z.endLoc) ? { ...p } : shiftPt(p)
			);
			return reshapeRoad(z, pts);
		}
		if (movedLoc && z.kind === 'road' && z.points.length > 0) {
			const startHit = zoneIdForLoc(z.startLoc) === movedId;
			const endHit = zoneIdForLoc(z.endLoc) === movedId;
			if (startHit || endHit) {
				const pts = z.points.map((p) => ({ ...p }));
				if (startHit) pts[0] = shiftPt(pts[0]);
				if (endHit) pts[pts.length - 1] = shiftPt(pts[pts.length - 1]);
				return reshapeRoad(z, pts);
			}
		}
		return z;
	});
}

/** Distance from a point to an open polyline (road centerline). */
function distToPolyline(px: number, py: number, pts: Pt[]): number {
	return nearestOnPath({ x: px, y: py }, pts, false).d;
}

/** Inserts a vertex into `pts` on whichever segment is nearest to (px,py),
 *  returning the new points. `closed` wraps the last→first segment (polygons). */
function insertVertexAt(
	pts: { x: number; y: number }[],
	px: number,
	py: number,
	closed: boolean
): { x: number; y: number }[] {
	const { q, i } = nearestOnPath({ x: px, y: py }, pts, closed);
	if (i < 0) return pts;
	const next = pts.slice();
	next.splice(i + 1, 0, { x: q.x, y: q.y });
	return next;
}

/** Constrains a point to the inside of a polygon (nearest boundary point when
 *  outside), so a node can't be dragged out of its zone. */
function clampToPolygon(p: { x: number; y: number }, pts: { x: number; y: number }[]): { x: number; y: number } {
	return pointInPolygon(p.x, p.y, pts) ? p : nearestOnPath(p, pts, true).q;
}

/** Nearest point on an open polyline (road centerline) to p. */
function nearestOnPolyline(
	p: { x: number; y: number },
	pts: { x: number; y: number }[]
): { x: number; y: number } {
	return nearestOnPath(p, pts, false).q;
}

/** Constrains a point to within `half` of a road's centerline (its capsule
 *  body), so a road node can't be dragged off the road. */
function clampToCapsule(
	p: { x: number; y: number },
	pts: { x: number; y: number }[],
	half: number
): { x: number; y: number } {
	const q = nearestOnPolyline(p, pts);
	const dist = Math.hypot(p.x - q.x, p.y - q.y);
	if (dist <= half) return p;
	const t = half / (dist || 1);
	return { x: q.x + (p.x - q.x) * t, y: q.y + (p.y - q.y) * t };
}

/** Clamps a node position inside its zone — polygon interior or road capsule. */
function clampToZone(p: { x: number; y: number }, zone: MapZone): { x: number; y: number } {
	return zone.kind === 'road' ? clampToCapsule(p, zone.points, zone.width / 2) : clampToPolygon(p, zone.points);
}

/** Image file extensions offered for a background. */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);

/** The intrinsic pixel size of an image URL (its "real scale" on the map). */
function naturalSize(url: string): Promise<{ w: number; h: number }> {
	return new Promise((resolve) => {
		const probe = new Image();
		// A backdrop that can't be decoded still gets a usable box to drag.
		probe.onerror = () => resolve({ w: 1000, h: 1000 });
		probe.onload = () => resolve({ w: probe.naturalWidth || 1000, h: probe.naturalHeight || 1000 });
		probe.src = url;
	});
}

/** Separator inside a region-hull cluster key (`<region path><SEP><cx>,<cy>`): a
 *  NUL, the one byte a vault path can never contain, so a path that happens to
 *  prefix another can't be mistaken for it. Written as an escape — a raw control
 *  byte in the source makes grep/rg treat this whole file as binary. */
const SEP = '\0';

/** One undo step: everything drawable on a map page. */
type MapState = { zones: MapZone[]; images: MapImage[]; labels: MapLabel[] };

/** The eight resize grips of a background image, by compass position. */
type ImageHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const IMAGE_HANDLES: ImageHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Where a grip sits on an image's box. */
function imageHandlePos(im: MapImage, h: ImageHandle): { x: number; y: number } {
	const mx = im.x + im.w / 2;
	const my = im.y + im.h / 2;
	const right = im.x + im.w;
	const bottom = im.y + im.h;
	switch (h) {
		case 'nw':
			return { x: im.x, y: im.y };
		case 'n':
			return { x: mx, y: im.y };
		case 'ne':
			return { x: right, y: im.y };
		case 'e':
			return { x: right, y: my };
		case 'se':
			return { x: right, y: bottom };
		case 's':
			return { x: mx, y: bottom };
		case 'sw':
			return { x: im.x, y: bottom };
		case 'w':
			return { x: im.x, y: my };
	}
}

/** The two endpoints of one side of an image's box — the drag band that resizes
 *  from that edge. */
function imageSidePoints(im: MapImage, h: 'n' | 'e' | 's' | 'w'): [{ x: number; y: number }, { x: number; y: number }] {
	const right = im.x + im.w;
	const bottom = im.y + im.h;
	switch (h) {
		case 'n':
			return [{ x: im.x, y: im.y }, { x: right, y: im.y }];
		case 's':
			return [{ x: im.x, y: bottom }, { x: right, y: bottom }];
		case 'w':
			return [{ x: im.x, y: im.y }, { x: im.x, y: bottom }];
		case 'e':
			return [{ x: right, y: im.y }, { x: right, y: bottom }];
	}
}

/** Resize cursor for a grip, so the direction it pulls is obvious. */
const IMAGE_GRIP_CURSOR: Record<ImageHandle, string> = {
	nw: 'loom-map-grip-nwse',
	se: 'loom-map-grip-nwse',
	ne: 'loom-map-grip-nesw',
	sw: 'loom-map-grip-nesw',
	n: 'loom-map-grip-ns',
	s: 'loom-map-grip-ns',
	e: 'loom-map-grip-ew',
	w: 'loom-map-grip-ew',
};

/**
 * An image resized by dragging one grip to `p`. The aspect ratio is NEVER
 * changed — only the size: the width is derived from whichever axis the pointer
 * pulled furthest and the height follows the natural ratio. A corner grip anchors
 * the opposite corner; an edge grip anchors the opposite edge and grows centred on
 * the perpendicular axis.
 */
function resizeImage(orig: MapImage, handle: ImageHandle, p: { x: number; y: number }): MapImage {
	const ar = orig.w / orig.h || 1;
	const right = orig.x + orig.w;
	const bottom = orig.y + orig.h;
	const cx = orig.x + orig.w / 2;
	const cy = orig.y + orig.h / 2;
	let w: number;
	switch (handle) {
		case 'nw':
			w = Math.max(right - p.x, (bottom - p.y) * ar);
			break;
		case 'ne':
			w = Math.max(p.x - orig.x, (bottom - p.y) * ar);
			break;
		case 'se':
			w = Math.max(p.x - orig.x, (p.y - orig.y) * ar);
			break;
		case 'sw':
			w = Math.max(right - p.x, (p.y - orig.y) * ar);
			break;
		case 'e':
			w = p.x - orig.x;
			break;
		case 'w':
			w = right - p.x;
			break;
		case 'n':
			w = (bottom - p.y) * ar;
			break;
		case 's':
			w = (p.y - orig.y) * ar;
			break;
	}
	w = Math.max(IMAGE_MIN_W, w);
	const h = w / ar;
	switch (handle) {
		case 'nw':
			return { ...orig, x: right - w, y: bottom - h, w, h };
		case 'ne':
			return { ...orig, y: bottom - h, w, h };
		case 'se':
			return { ...orig, w, h };
		case 'sw':
			return { ...orig, x: right - w, w, h };
		case 'e':
			return { ...orig, y: cy - h / 2, w, h };
		case 'w':
			return { ...orig, x: right - w, y: cy - h / 2, w, h };
		case 'n':
			return { ...orig, x: cx - w / 2, y: bottom - h, w, h };
		case 's':
			return { ...orig, x: cx - w / 2, w, h };
	}
}

/** A freshly drawn zone/road's shared defaults — the map's own draw color, no
 *  location/pins yet. The three ways to create one (freeform polygon, road,
 *  rectangle) differ only in `kind`, `points`, and (a road only) its
 *  `startLoc`/`endLoc` and `width`. */
function newZone(
	kind: 'zone' | 'road',
	points: { x: number; y: number }[],
	color: string,
	extra?: Partial<Pick<MapZone, 'startLoc' | 'endLoc' | 'width'>>
): MapZone {
	return {
		id: newId(),
		kind,
		points,
		width: DEFAULT_ROAD_WIDTH,
		color,
		alpha: DEFAULT_ALPHA,
		location: null,
		node: null,
		nodeSize: 'regular',
		doors: [],
		itemPins: [],
		subPins: [],
		locked: false,
		terrain: null,
		name: '',
		named: false,
		savedLoc: null,
		parentZone: null,
		...extra,
	};
}

/** Patch re-fitting everything a road carries — its own location node, doors,
 *  item pins and sublocation nodes — into a body of the given width, so
 *  narrowing the road pulls them along with it instead of leaving them outside. */
function reclampToWidth(zone: MapZone, width: number): Partial<MapZone> {
	if (zone.kind !== 'road') return {};
	const fit = (p: { x: number; y: number }) => clampToCapsule(p, zone.points, width / 2);
	return {
		node: zone.node ? fit(zone.node) : null,
		doors: zone.doors.map((d) => ({ ...d, ...fit(d) })),
		itemPins: zone.itemPins.map((p) => ({ ...p, ...fit(p) })),
		subPins: zone.subPins.map((p) => ({ ...p, ...fit(p) })),
	};
}

/** The balance center of a zone — a polygon's area centroid, or a road's middle. */
function zoneCenter(zone: MapZone): { x: number; y: number } {
	return zone.kind === 'road' ? polylineMidpoint(zone.points) : polygonCentroid(zone.points);
}

type Pt = { x: number; y: number };

/** Convex hull (Andrew's monotone chain), CCW. Returns the input for <3 points. */
function convexHull(pts: Pt[]): Pt[] {
	if (pts.length < 3) return pts.slice();
	const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
	const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: Pt[] = [];
	for (const pt of p) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
		lower.push(pt);
	}
	const upper: Pt[] = [];
	for (let i = p.length - 1; i >= 0; i--) {
		const pt = p[i];
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
		upper.push(pt);
	}
	lower.pop();
	upper.pop();
	return lower.concat(upper);
}

/** The gap between two zones' edges (0 when they touch or overlap). Between
 *  two shapes that don't cross, the closest pair always involves a corner of
 *  one of them, so checking each one's corners against the other is exact. A
 *  path counts as its centreline, thickened by half its width. */
function zoneGap(a: MapZone, b: MapZone): number {
	const toShape = (p: Pt, z: MapZone) =>
		z.kind === 'road'
			? Math.max(0, distToPolyline(p.x, p.y, z.points) - z.width / 2)
			: pointInPolygon(p.x, p.y, z.points)
				? 0
				: distToPolygon(p.x, p.y, z.points);
	const pad = (z: MapZone) => (z.kind === 'road' ? z.width / 2 : 0);
	let gap = Infinity;
	for (const p of a.points) gap = Math.min(gap, toShape(p, b) - pad(a));
	for (const p of b.points) gap = Math.min(gap, toShape(p, a) - pad(b));
	return Math.max(0, gap);
}

function regularPolygon(center: Pt, r: number, n = 16): Pt[] {
	const out: Pt[] = [];
	for (let i = 0; i < n; i++) {
		const a = (Math.PI * 2 * i) / n;
		out.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
	}
	return out;
}

/** The padded outline that wraps a cluster of nodes: a convex hull pushed
 *  outward by `pad` (a rounded blob for 1–2 points). */
function regionHull(cluster: Pt[], pad: number): Pt[] {
	if (cluster.length === 0) return [];
	const c = centroid(cluster);
	if (cluster.length === 1) return regularPolygon(cluster[0], pad);
	const hull = convexHull(cluster);
	if (hull.length < 3) {
		const r = Math.max(...cluster.map((p) => Math.hypot(p.x - c.x, p.y - c.y))) + pad;
		return regularPolygon(c, r);
	}
	// Push each hull vertex outward from the cluster centroid.
	return hull.map((v) => {
		const dx = v.x - c.x;
		const dy = v.y - c.y;
		const len = Math.hypot(dx, dy) || 1;
		return { x: v.x + (dx / len) * pad, y: v.y + (dy / len) * pad };
	});
}

/** Resample a closed polygon to exactly `n` points evenly spaced by perimeter, so
 *  two rings with different vertex counts can be morphed index-to-index. */
function resampleRing(poly: Pt[], n: number): Pt[] {
	const m = poly.length;
	if (m === 0) return [];
	if (m === 1) return Array.from({ length: n }, () => ({ ...poly[0] }));
	const seg: number[] = [];
	let total = 0;
	for (let i = 0; i < m; i++) {
		const a = poly[i];
		const b = poly[(i + 1) % m];
		const d = Math.hypot(b.x - a.x, b.y - a.y);
		seg.push(d);
		total += d;
	}
	if (total === 0) return Array.from({ length: n }, () => ({ ...poly[0] }));
	const step = total / n;
	const out: Pt[] = [];
	for (let k = 0; k < n; k++) {
		let rem = k * step;
		let si = 0;
		while (si < m && rem > seg[si]) {
			rem -= seg[si];
			si++;
		}
		if (si >= m) si = m - 1;
		const a = poly[si];
		const b = poly[(si + 1) % m];
		const t = seg[si] > 0 ? rem / seg[si] : 0;
		out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
	}
	return out;
}

interface Camera {
	tx: number;
	ty: number;
	k: number;
}

/** What context panel is open (right-click only). Zone menus anchor to a WORLD
 *  point so they follow the zone when it's moved; the empty-space menu is a
 *  fixed screen point. (A node right-click falls through to its zone menu.) */
type Menu =
	| { kind: 'zone'; id: string; wx: number; wy: number }
	| { kind: 'empty'; sx: number; sy: number }
	/** A free label's panel — anchored to the label itself, so it follows a drag.
	 *  `focus` puts the caret in its text field (double-click opens it that way). */
	| { kind: 'label'; id: string; focus: boolean }
	| null;

export class MapView extends LoomReactView {
	projectRoot: string | null = null;

	getViewType(): string {
		return VIEW_MAP;
	}

	protected pageTitle(): string {
		return mapsLabel();
	}

	getIcon(): string {
		return MAPS_ICON;
	}

	getState(): Record<string, unknown> {
		return { project: this.projectRoot };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const s = state as { project?: unknown } | null;
		if (typeof s?.project === 'string') this.projectRoot = s.project;
		await super.setState(state, result);
		this.renderNow();
	}

	protected renderReact(): ReactElement {
		return (
			<PerProject indexer={this.plugin.indexer} root={this.projectRoot}>
				<MapCanvas view={this} projectRoot={this.projectRoot} />
			</PerProject>
		);
	}
}

function MapCanvas({ view, projectRoot }: { view: MapView; projectRoot: string | null }) {
	const plugin = view.plugin;
	const indexVersion = useIndexVersion(plugin.indexer);
	const project = resolveProject(plugin.indexer, projectRoot);

	const wrapRef = useRef<HTMLDivElement>(null);
	const [camera, setCamera] = useState<Camera>(() => ({ tx: 0, ty: 0, k: DEFAULT_K }));
	const cameraRef = useRef(camera);
	cameraRef.current = camera;
	const camRaf = useRef(0);
	const activeIdRef = useRef('');
	// Remember the camera per map PAGE (debounced) so each page keeps its own view.
	const cameraKey = useCallback(
		(pageId: string) => `${projectRoot ?? ''}::${pageId}`,
		[projectRoot]
	);
	const saveCamera = useMemo(
		() =>
			debounce((key: string, cam: Camera) => {
				plugin.settings.mapCameras[key] = cam;
				void plugin.saveSettings();
			}, 400, true),
		[plugin]
	);
	useEffect(() => {
		// What was framed without room for it isn't worth keeping.
		if (activeIdRef.current && hasRoom(wrapRef.current)) saveCamera(cameraKey(activeIdRef.current), camera);
	}, [camera, saveCamera, cameraKey]);
	/** Restores a map page's remembered camera; a page without one opens framing
	 *  everything on it (an empty page: centered at DEFAULT_K). */
	const restoreCamera = useCallback(
		(pageId: string, page: Pick<MapPage, 'zones' | 'images'> | undefined) => {
			const saved = plugin.settings.mapCameras[cameraKey(pageId)];
			if (saved) {
				setCamera(saved);
				return;
			}
			const el = wrapRef.current;
			const [w, h] = hasRoom(el) ? [el.clientWidth, el.clientHeight] : [900, 600];
			setCamera(
				(page && fitCamera(page.zones, page.images, w, h)) ?? { k: DEFAULT_K, tx: w / 2, ty: h / 2 }
			);
		},
		[plugin, cameraKey]
	);
	useEffect(() => () => window.cancelAnimationFrame(camRaf.current), []);

	// All map pages of the project. The ACTIVE page's zones live in `zones` (the
	// editing working copy); other pages keep their zones in this list. The panel
	// reads page metadata (name / parentId / order) from here.
	const [pages, setPages] = useState<MapPage[]>([]);
	const pagesRef = useRef(pages);
	pagesRef.current = pages;
	const [activeId, setActiveId] = useState<string>('');
	activeIdRef.current = activeId;

	const [zones, setZones] = useState<MapZone[]>([]);
	const zonesRef = useRef(zones);
	zonesRef.current = zones;
	const [tool, setTool] = useState<'select' | 'draw' | 'road' | 'rect' | 'corners'>('select');
	/** Live preview rectangle while dragging with the rectangle tool (world). */
	const [rectPreview, setRectPreview] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
	/** Marquee selection box (Ctrl+drag on empty space), in world coords. */
	const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
	/** Dragging a sublocation, item or door from the zone menu onto the canvas to
	 *  place its marker (a ghost follows the cursor; drop drops it exactly there).
	 *  `zoneId` null: a map page dragged from the maps drawer — it lands as a door
	 *  in whichever zone is under the cursor. */
	const [pinDrag, setPinDrag] = useState<{
		kind: 'sub' | 'item' | 'door';
		target: string;
		zoneId: string | null;
	} | null>(null);
	const [pinDragPos, setPinDragPos] = useState<{ x: number; y: number; zoneId: string } | null>(null);
	/** Multi-selected vertices: keys `${zoneId}:${index}`. Moved together. */
	const [selectedVerts, setSelectedVerts] = useState<Set<string>>(new Set());
	const selectedVertsRef = useRef(selectedVerts);
	selectedVertsRef.current = selectedVerts;
	// Semantic zoom (see COLLAPSE_PX): each polygon zone's area-equivalent world
	// radius (a road's: half its width), times the zoom, is its on-screen size.
	// Refs only, so the pointer handlers installed once still read the live values.
	const zoneRadii = useMemo(
		() => new Map(zones.map((z) => [z.id, z.kind === 'zone' ? polygonRadius(z.points) : z.width / 2])),
		[zones]
	);
	const zoneRadiiRef = useRef(zoneRadii);
	zoneRadiiRef.current = zoneRadii;
	const [, forceTick] = useState(0);
	/** A polygon zone's on-screen radius (px). */
	const screenR = (z: MapZone): number => (zoneRadiiRef.current.get(z.id) ?? 0) * cameraRef.current.k;
	/** How far a zone has folded into its node: 0 drawn, 1 collapsed. A road
	 *  follows the two zones it connects. */
	const parentOf = (z: MapZone): MapZone | null =>
		z.parentZone ? zonesRef.current.find((p) => p.id === z.parentZone) ?? null : null;
	/** Whether a sub-zone has a point outside its parent's outline. */
	const escapesParent = (list: MapZone[], id: string): boolean => {
		const z = list.find((zz) => zz.id === id);
		const parent = z?.parentZone ? list.find((p) => p.id === z.parentZone) : null;
		if (!z || !parent) return false;
		return z.points.some((p) => !pointInPolygon(p.x, p.y, parent.points) && distToPolygon(p.x, p.y, parent.points) > 0.01);
	};
	/** While drawing a sub-zone (see `subZoneFor`), a point is held inside the
	 *  parent's outline. */
	const clampSub = (p: Pt): Pt => {
		const s = subZoneFor.current;
		const parent = s ? zonesRef.current.find((z) => z.id === s.zoneId) : null;
		return parent ? clampToPolygon(p, parent.points) : p;
	};
	/** Snapping a drawn or dragged zone corner (Alt places it freely): onto
	 *  another zone's corner within SNAP_PX on screen, else onto its outline —
	 *  so neighbours and sub-zones share borders exactly, and keep sharing them
	 *  (`withOutline`). Skips `exclude` and zones not drawn right now. */
	const snapHold = useRef<Pt | null>(null);
	const snapPoint = (w: Pt, exclude: Set<string>): Pt | null => {
		const tol = SNAP_PX / cameraRef.current.k;
		const shown = zonesRef.current.filter((z) => {
			if (z.kind !== 'zone' || exclude.has(z.id) || squishOf(z) >= 0.995) return false;
			const parent = parentOf(z);
			return !parent || pinAlpha(parent) >= 0.5;
		});
		// A corner already snapped to holds until the cursor is clearly away from
		// it — taken at CORNER_SNAP, let go only past CORNER_RELEASE — so a cursor
		// resting near the edge of that reach doesn't flick on and off it.
		const held = snapHold.current;
		if (
			held &&
			Math.hypot(held.x - w.x, held.y - w.y) <= tol * CORNER_RELEASE &&
			shown.some((z) => z.points.some((p) => p.x === held.x && p.y === held.y))
		)
			return held;
		snapHold.current = null;
		// Corners first, from further away than edges: near an angle the cursor
		// is close to both of its edges, and would otherwise flick between them.
		let best: Pt | null = null;
		let bestD = tol * CORNER_SNAP;
		for (const z of shown)
			for (const p of z.points) {
				const d = Math.hypot(p.x - w.x, p.y - w.y);
				if (d <= bestD) {
					best = { x: p.x, y: p.y };
					bestD = d;
				}
			}
		if (best) {
			snapHold.current = best;
			return best;
		}
		// Close to two edges that meet (a sharp angle, or one zone's edge crossing
		// another's): their meeting point — again, rather than either edge.
		const near: [Pt, Pt][] = [];
		for (const z of shown)
			z.points.forEach((a, i) => {
				const b = z.points[(i + 1) % z.points.length];
				const q = nearestOnSegment(w, a, b);
				if (Math.hypot(q.x - w.x, q.y - w.y) <= tol) near.push([a, b]);
			});
		for (let i = 0; i < near.length; i++)
			for (let j = i + 1; j < near.length; j++) {
				const t = segIntersectT(near[i][0], near[i][1], near[j][0], near[j][1]);
				if (t === null) continue;
				const [a, b] = near[i];
				const x = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
				const d = Math.hypot(x.x - w.x, x.y - w.y);
				if (d <= tol * CORNER_SNAP && d < (best ? Math.hypot(best.x - w.x, best.y - w.y) : Infinity)) best = x;
			}
		if (best) return best;
		bestD = tol;
		for (const z of shown) {
			const n = nearestOnPath(w, z.points, true);
			if (n.d <= bestD) {
				best = n.q;
				bestD = n.d;
			}
		}
		return best;
	};
	const squishOf = (z: MapZone): number => {
		if (z.kind === 'road') return (endSquish(z.startLoc) + endSquish(z.endLoc)) / 2;
		// A sub-zone folds with its parent, never on its own.
		if (z.parentZone) {
			const parent = parentOf(z);
			return parent ? squishOf(parent) : 0;
		}
		// A zone with no location is terrain (a lake, a forest) — part of the map
		// itself, never folded away.
		if (!z.location) return 0;
		return 1 - smoothstep(COLLAPSE_PX, screenR(z));
	};
	/** Squish of the zone a road end anchors to (its main location's zone). */
	const endSquish = (locLp: string | null | undefined): number => {
		const z = mainLocZone(locLp);
		return z ? squishOf(z) : 0;
	};
	/** The sublocation pin being turned into a sub-zone while its outline is
	 *  drawn — finishing the drawing makes it the sub-zone. */
	const subZoneFor = useRef<{ zoneId: string; loc: string } | null>(null);
	useEffect(() => {
		if (tool === 'select') subZoneFor.current = null;
	}, [tool]);
	const [draft, setDraft] = useState<{ x: number; y: number }[]>([]);
	const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
	/** Whether the path-draw cursor is snapped onto a location zone's outline
	 *  (then a dot previews where the end will go). */
	const cursorSnap = useRef(false);
	/** Road drawing: the start location's link target, picked with the first click
	 *  (a road runs location→location; the drawn `draft` points are the waypoints). */
	const [roadDraft, setRoadDraft] = useState<{ startLoc: string | null } | null>(null);
	/** Zone whose vertices are editable (left-click select), independent of the
	 *  context menu (right-click only). */
	const [selectedZone, setSelectedZone] = useState<string | null>(null);
	/** A main node selected by clicking it (separate from zone selection) — only
	 *  this highlights the node. */
	const [selectedNode, setSelectedNode] = useState<string | null>(null);
	/** Background image selected by clicking it — outlines it (and, unless locked,
	 *  shows its resize grips). */
	const [selectedImage, setSelectedImage] = useState<string | null>(null);
	/** Free label selected by clicking it (Delete removes it). */
	const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
	/** The full name of the hovered marker whose label is cut short. */
	const [nameTip, setNameTip] = useState<{ key: string; text: string; x: number; y: number; body: HTMLElement } | null>(
		null
	);
	/** The marker label its full-name tooltip is showing for fades out, so the
	 *  two don't read twice. */
	const tipFade = (key: string) => (nameTip?.key === key ? { opacity: 0.15 } : undefined);
	// It's placed once, on entering — a pan or zoom under it would leave it behind.
	useEffect(() => setNameTip(null), [camera]);
	/** What's typed in the map search — it also filters the Elements drawer. */
	const [elementQuery, setElementQuery] = useState('');
	// Drawer opening mode per drawer: on hover (default) or on click (the tab or
	// the gap strip toggles it). A per-device UI preference, so it lives in the
	// vault's local storage, not the synced maps file or settings.
	const [drawerClick, setDrawerClick] = useState<Record<Drawer, boolean>>(() => {
		const v: unknown = plugin.app.loadLocalStorage(DRAWER_MODE_KEY);
		const o = v && typeof v === 'object' ? (v as Partial<Record<Drawer, unknown>>) : {};
		return { maps: o.maps === true, elements: o.elements === true };
	});
	const [drawerOpen, setDrawerOpen] = useState<Record<Drawer, boolean>>({ maps: false, elements: false });
	const toggleDrawerMode = (d: Drawer) => {
		const next = { ...drawerClick, [d]: !drawerClick[d] };
		setDrawerClick(next);
		plugin.app.saveLocalStorage(DRAWER_MODE_KEY, next);
		// The button sits inside the open drawer — switching to click mode keeps it
		// out (it was out on hover), instead of snapping it shut under the cursor.
		setDrawerOpen((o) => ({ ...o, [d]: next[d] }));
	};
	const toggleDrawerOpen = (d: Drawer) => {
		if (drawerClick[d]) setDrawerOpen((o) => ({ ...o, [d]: !o[d] }));
	};
	/** The right-click (empty-space) menu, kept inside the canvas. */
	const emptyMenuRef = useRef<HTMLDivElement>(null);
	useKeepInMap(emptyMenuRef);
	// Background images of the active page, and the selected one. A LOCKED image
	// still outlines when clicked — that outline is the only hint that its edge is
	// where its context menu lives — it just has nothing to grab.
	const images = pages.find((p) => p.id === activeId)?.images ?? [];
	const labels = pages.find((p) => p.id === activeId)?.labels ?? [];
	const pageBg = pages.find((p) => p.id === activeId)?.bg ?? null;
	/** Per-view prefix for svg ids (patterns, masks) — two open Maps tabs share a
	 *  document, and each needs its own zoom-dependent pattern tiles. */
	const uid = useMemo(() => newId(), []);
	const selImage = images.find((im) => im.id === selectedImage) ?? null;
	/** The selected image when it can actually be edited (unlocked). */
	const selectedImageObj = selImage && !selImage.locked ? selImage : null;
	/** Zone id whose focus graph is open (a main-node click). */
	const [subGraph, setSubGraph] = useState<string | null>(null);
	const subGraphRef = useRef(subGraph);
	subGraphRef.current = subGraph;
	/** Zone id whose focus graph is playing its closing (reverse) animation, kept
	 *  mounted until the animation finishes. */
	const [focusClosing, setFocusClosing] = useState<string | null>(null);
	/** Last node click for a short manual double-click window (open the page) that
	 *  won't swallow a deliberate open-then-close of the focus graph. */
	const lastNodeClick = useRef<{ id: string; t: number }>({ id: '', t: 0 });
	// Start the closing animation, keeping the graph mounted via `focusClosing`.
	const closeFocus = () => {
		if (subGraphRef.current) setFocusClosing(subGraphRef.current);
		setSubGraph(null);
	};
	// A folded zone has no focus graph — it's already just a node among nodes, so a
	// web on top of it is noise. Zooming out until it folds retracts an open one.
	useEffect(() => {
		const z = subGraphRef.current ? zonesRef.current.find((zz) => zz.id === subGraphRef.current) : null;
		if (!z || squishOf(z) <= 0.5) return;
		setFocusClosing(z.id);
		setSubGraph(null);
	}, [camera.k]);
	const [menu, setMenu] = useState<Menu>(null);

	// --- Tutorial ---------------------------------------------------------------
	// The Maps steps (tutorial.ts): completions here, cues and lit targets in the JSX.
	const tutorialStep = currentTutorialStep(project?.config);
	const tutorialDone = (step: TutorialStep) => {
		if (project && tutorialStep === step) advanceTutorial(plugin, project, step);
	};
	useEffect(() => {
		if (project && tutorialStep === 'openMaps') advanceTutorial(plugin, project, 'openMaps');
		else if (project && tutorialStep === 'mapsElements' && drawerOpen.elements) advanceTutorial(plugin, project, 'mapsElements');
	}, [tutorialStep, subGraph, drawerOpen.elements, project, plugin]);
	// Drawing a zone, then linking one to a location: seen as the page gaining a
	// zone, then a linked one.
	const zoneCounts = useRef<{ page: string; zones: number; linked: number } | null>(null);
	useEffect(() => {
		const now = { page: activeId, zones: zones.length, linked: zones.filter((z) => z.location !== null).length };
		const before = zoneCounts.current;
		zoneCounts.current = now;
		if (!before || before.page !== now.page) return;
		if (now.zones > before.zones) tutorialDone('mapsDraw');
		if (now.linked > before.linked) tutorialDone('mapsLink');
	}, [zones, activeId]);
	// The focus graph's step takes opening it and closing it again: it covers
	// the map the next steps need.
	const focusSeen = useRef(false);
	useEffect(() => {
		if (tutorialStep !== 'mapsFocus') return;
		if (subGraph) focusSeen.current = true;
		else if (focusSeen.current) tutorialDone('mapsFocus');
	}, [subGraph, tutorialStep]);
	/** The cue over the canvas for the current step, with a Next button where
	 *  the step is something to read or try rather than one action that ends it. */
	const cue = tutorialStep ? MAP_CUES[tutorialStep] : undefined;
	const mapCue = cue
		? { text: t(tutorialStep === 'mapsFocus' && subGraph ? 'tutorial.mapsFocusClose' : cue.key), next: cue.next && tutorialStep ? () => tutorialDone(tutorialStep) : undefined }
		: null;
	/** Where the last menu was opened in world space (a new node lands here). */
	const menuWorld = useRef<{ x: number; y: number } | null>(null);
	/** Hidden file picker for a background-image import, and the world point the
	 *  imported image should be centred on (the menu's open point). */
	const fileInputRef = useRef<HTMLInputElement>(null);
	const pendingImageAt = useRef<{ x: number; y: number } | null>(null);

	// --- Persistence (multi-map) ---------------------------------------------
	const mapsPath = useMemo(() => (project ? mapsFilePath(project) : null), [project]);
	const root = project?.root;
	/** The Maps file's text as this view last read or wrote it — a modify event
	 *  carrying anything else came from outside. */
	const lastText = useRef<string | null>(null);
	/** The Maps file is there but can't be read (half synced, edited by hand):
	 *  the page says so, and the file stays as it is. */
	const [unreadable, setUnreadable] = useState(false);

	/** Writes the whole Maps file: `pages` with the active page's zones replaced
	 *  by `activeZones` (the live working copy). */
	const writeMaps = useCallback(
		async (activeZones: MapZone[]) => {
			// Looked up at each save: one can still be waiting when the project
			// gets a new name, and the file with it, or is deleted.
			const now = root === undefined ? undefined : plugin.indexer.getProjectByRoot(root);
			// No pages: nothing was loaded, so there's nothing to save either.
			if (!now || pagesRef.current.length === 0) return;
			const path = mapsFilePath(now);
			const data: MapsFile = {
				version: 2,
				activeId: activeIdRef.current || null,
				maps: pagesRef.current.map((p) => ({
					...p,
					zones: p.id === activeIdRef.current ? activeZones : p.zones,
				})),
			};
			const text = JSON.stringify(data, null, '\t');
			lastText.current = text;
			const existing = plugin.app.vault.getFileByPath(path);
			if (existing) {
				await plugin.app.vault.modify(existing, text);
				return;
			}
			await ensureFolder(plugin.app, path.slice(0, path.lastIndexOf('/')));
			await plugin.app.vault.create(path, text);
		},
		[root, plugin]
	);
	const saveLater = useMemo(
		() =>
			debounce(
				(next: MapZone[]) =>
					void writeMaps(next).catch((e) => {
						console.error('Loom Loom: could not save the maps', e);
						new Notice(t('view.entity.common.saveFailed'));
					}),
				500,
				true
			),
		[writeMaps]
	);
	/** Shows a read Maps file: stays on page `keep` when it still exists (and on
	 *  its camera), else the file's own active page, framed afresh. */
	const showMaps = useCallback(
		(file: MapsFile, keep: string) => {
			const kept = file.maps.some((m) => m.id === keep);
			const active = kept ? keep : (file.maps.find((m) => m.id === file.activeId) ?? file.maps[0]).id;
			activeIdRef.current = active;
			pagesRef.current = file.maps;
			setPages(file.maps);
			setActiveId(active);
			const page = file.maps.find((m) => m.id === active);
			zonesRef.current = page?.zones ?? [];
			setZones(zonesRef.current);
			if (!kept) restoreCamera(active, page);
			setUnreadable(false);
		},
		[restoreCamera]
	);

	// Keyed on the file's path, not the project object: the indexer rebuilds
	// its projects on any rename inside one (making a sublocation renames its
	// note), and reloading then would throw away an edit still waiting to save.
	useEffect(() => {
		if (!mapsPath) return;
		let cancelled = false;
		void (async () => {
			const existing = plugin.app.vault.getFileByPath(mapsPath);
			// No file yet, or an empty one: a fresh map.
			const text = existing ? await plugin.app.vault.cachedRead(existing).catch(() => null) : '';
			if (cancelled) return;
			lastText.current = text;
			const file = text === null ? null : parseMapsFile(text);
			if (file || text?.trim() === '') {
				showMaps(file ?? { version: 2, activeId: null, maps: defaultPages() }, activeIdRef.current);
				return;
			}
			pagesRef.current = [];
			setPages([]);
			setUnreadable(true);
		})();
		return () => {
			cancelled = true;
		};
	}, [mapsPath, plugin, showMaps]);

	// Written from outside (a location page dropping a zone, a rename relink, a
	// sync from another machine): take it, or this view's next save would put
	// back what was removed. Stays on the same page and camera.
	useEffect(() => {
		if (!mapsPath) return;
		const ref = plugin.app.vault.on('modify', (f) => {
			if (f.path !== mapsPath || !(f instanceof TFile)) return;
			void plugin.app.vault.read(f).then((text) => {
				if (text === lastText.current) return;
				const file = parseMapsFile(text);
				// A sync client's half-written file — wait for the whole one.
				if (!file || file.maps.length === 0) return;
				lastText.current = text;
				saveLater.cancel();
				// Undoing past it would bring back what it removed.
				history.current = { undo: [], redo: [] };
				showMaps(file, activeIdRef.current);
			});
		});
		return () => plugin.app.vault.offref(ref);
	}, [mapsPath, plugin, saveLater, showMaps]);

	/** Runs `edit` over every map page's zones (the active page's live ones
	 *  included) and saves when it changed any — `edit` returns its input
	 *  untouched when there's nothing to do. */
	const editAllZones = useCallback(
		(edit: (zs: MapZone[]) => MapZone[]) => {
			const nextActive = edit(zonesRef.current);
			const nextPages = pagesRef.current.map((p) => {
				if (p.id === activeIdRef.current) return p;
				const zs = edit(p.zones);
				return zs === p.zones ? p : { ...p, zones: zs };
			});
			const pagesChanged = nextPages.some((p, i) => p !== pagesRef.current[i]);
			if (nextActive === zonesRef.current && !pagesChanged) return;
			if (pagesChanged) {
				pagesRef.current = nextPages;
				setPages(nextPages);
			}
			if (nextActive !== zonesRef.current) {
				zonesRef.current = nextActive;
				setZones(nextActive);
			}
			saveLater(nextActive);
		},
		[saveLater]
	);

	// Sublocation/item pins whose note was deleted while the map was closed
	// go — once the vault has settled, and only when the file is really gone
	// (not merely missing from a half-built index, which would strip live pins).
	const loomPath = project?.loomPath;
	useEffect(() => {
		if (!loomPath || !activeId) return;
		let cancelled = false;
		const gone = (link: string) => plugin.app.metadataCache.getFirstLinkpathDest(link, loomPath) === null;
		void plugin.vaultReady.then(() => {
			if (cancelled) return;
			editAllZones((zs) => {
				const out = zs.map((z) => {
					const subPins = z.subPins.filter((sp) => !gone(sp.loc));
					const itemPins = z.itemPins.filter((it) => !gone(it.item));
					return subPins.length === z.subPins.length && itemPins.length === z.itemPins.length ? z : { ...z, subPins, itemPins };
				});
				return out.some((z, i) => z !== zs[i]) ? out : zs;
			});
		});
		return () => {
			cancelled = true;
		};
	}, [loomPath, activeId, plugin, editAllZones]);

	// A sublocation pin leaves the map once its location no longer sits under
	// the zone's location (made a main location, or moved under another
	// parent). Only when every link involved resolves — mid-rename, a parent
	// link points at a name that's briefly gone, and that isn't a move.
	useEffect(() => {
		if (!project) return;
		const strayed = (z: MapZone, loc: string): boolean => {
			const main = z.location ? plugin.indexer.resolve(z.location, project.loomPath) : null;
			const sub = plugin.indexer.resolve(loc, project.loomPath);
			if (!main || !sub) return false;
			const chain = plugin.indexer.locationAncestors(sub);
			if ((chain[chain.length - 1] ?? sub).parentLocation !== null) return false;
			return !chain.some((a) => a.path === main.path);
		};
		editAllZones((zs) => {
			let changed = false;
			const out = zs.map((z) => {
				// A sub-zone whose location strayed keeps its drawing, as plain
				// terrain of its own.
				const parent = z.parentZone ? zs.find((p) => p.id === z.parentZone) : null;
				if (parent && z.location && strayed(parent, z.location)) {
					changed = true;
					return { ...z, parentZone: null, location: null };
				}
				const kept = z.subPins.filter((sp) => !strayed(z, sp.loc));
				if (kept.length === z.subPins.length) return z;
				changed = true;
				return { ...z, subPins: kept };
			});
			return changed ? out : zs;
		});
	}, [indexVersion, activeId, project, plugin, editAllZones]);

	// A renamed note's links follow it on every map page; a deleted one's
	// leftovers are scrubbed: its sublocation/item pins go and any zone/road
	// that pointed to it is unassociated (the drawn shape stays; only the
	// dangling link is cleared), so deleting a location can't leave an
	// undeletable node.
	useEffect(() => {
		const relinkAll = (name: string, to: string | null) => editAllZones((zs) => relinkZones(zs, name, to));
		const scrubDeleted = (name: string) => {
			// It came back (or never really left) — leave the maps alone.
			if (plugin.app.metadataCache.getFirstLinkpathDest(name, '') !== null) return;
			relinkAll(name, null);
		};
		// A sync client (Dropbox, iCloud, …) delivers a moved or re-created note as
		// a delete followed by a create, and drops files briefly while it settles.
		// Scrubbing on the delete alone would silently strip zone associations from
		// notes that are about to come straight back — and write the maps file to
		// sync that loss out to every machine. Confirm the note is really gone.
		const pending: number[] = [];
		// While the outside-delete window still offers to put the note back,
		// keep waiting — clearing now would lose the zone links it restores.
		const scrubWhenDecided = (name: string, path: string) => {
			if (plugin.isDeletePending(path)) pending.push(window.setTimeout(() => scrubWhenDecided(name, path), DELETE_SCRUB_MS));
			else scrubDeleted(name);
		};
		const ref = plugin.app.vault.on('delete', (file) => {
			if (!(file instanceof TFile) || file.extension !== 'md') return;
			const { basename, path } = file;
			pending.push(window.setTimeout(() => scrubWhenDecided(basename, path), DELETE_SCRUB_MS));
		});
		const renameRef = plugin.app.vault.on('rename', (file, oldPath) => {
			if (!(file instanceof TFile) || file.extension !== 'md') return;
			const from = oldPath.slice(oldPath.lastIndexOf('/') + 1).replace(/\.md$/, '');
			if (from !== file.basename) relinkAll(from, file.basename);
		});
		return () => {
			plugin.app.vault.offref(ref);
			plugin.app.vault.offref(renameRef);
			pending.forEach((id) => window.clearTimeout(id));
		};
	}, [plugin, editAllZones]);

	const commit = useCallback(
		(next: MapZone[]) => {
			setZones(next);
			saveLater(next);
		},
		[saveLater]
	);
	const updateZone = useCallback(
		(id: string, patch: Partial<MapZone>) => {
			commit(zonesRef.current.map((z) => (z.id === id ? { ...z, ...patch } : z)));
		},
		[commit]
	);

	// --- Background images (live in `pages`, no separate state) ----------------
	/** The active page's background images. */
	const activeImages = useCallback(
		(): MapImage[] => pagesRef.current.find((p) => p.id === activeIdRef.current)?.images ?? [],
		[]
	);
	/** The active page's free labels. */
	const activeLabels = useCallback(
		(): MapLabel[] => pagesRef.current.find((p) => p.id === activeIdRef.current)?.labels ?? [],
		[]
	);
	/** Replaces the active page's images and/or labels. `save` false = a live drag
	 *  frame, which updates the view without queueing a write (the drop saves once). */
	const putActive = useCallback(
		(patch: Partial<Pick<MapPage, 'images' | 'labels' | 'bg'>>, save = true) => {
			const pages2 = pagesRef.current.map((p) => (p.id === activeIdRef.current ? { ...p, ...patch } : p));
			pagesRef.current = pages2;
			setPages(pages2);
			if (save) saveLater(zonesRef.current);
		},
		[saveLater]
	);
	const putImages = useCallback((next: MapImage[], save = true) => putActive({ images: next }, save), [putActive]);
	const putLabels = useCallback((next: MapLabel[], save = true) => putActive({ labels: next }, save), [putActive]);
	const patchImage = useCallback(
		(id: string, patch: Partial<MapImage>, save = true) => {
			putImages(
				activeImages().map((im) => (im.id === id ? { ...im, ...patch } : im)),
				save
			);
		},
		[activeImages, putImages]
	);

	// --- Undo / redo (map-local, Ctrl+Z / Ctrl+Shift+Z) ----------------------
	// One step covers the whole drawable state of the page — zones AND background
	// images — so undoing an image resize doesn't silently roll back a zone edit.
	const cloneState = useCallback(
		(): MapState => ({
			zones: zonesRef.current.map((z) => ({
				...z,
				points: z.points.map((p) => ({ ...p })),
				node: z.node ? { ...z.node } : null,
			})),
			images: activeImages().map((im) => ({ ...im })),
			labels: activeLabels().map((l) => ({ ...l })),
		}),
		[activeImages, activeLabels]
	);
	const history = useRef<{ undo: MapState[]; redo: MapState[] }>({ undo: [], redo: [] });
	const pendingSnap = useRef<MapState | null>(null);
	const HISTORY_CAP = 200;
	/** Records the current state as an undo step (call BEFORE a discrete change). */
	const snapshot = useCallback(() => {
		history.current.undo.push(cloneState());
		if (history.current.undo.length > HISTORY_CAP) history.current.undo.shift();
		history.current.redo = [];
	}, [cloneState]);
	/** Begins a coalesced gesture (drag / slider): captures the pre-change state
	 *  once; committed at pointerup only if something actually changed. */
	const beginPending = useCallback(() => {
		if (!pendingSnap.current) pendingSnap.current = cloneState();
	}, [cloneState]);
	const restoreState = useCallback(
		(s: MapState) => {
			setMenu(null);
			setZones(s.zones);
			putActive({ images: s.images, labels: s.labels }, false);
			saveLater(s.zones);
		},
		[putActive, saveLater]
	);
	/** Ends a coalesced gesture: what it changed becomes one undo step, or, when
	 *  its press was cancelled, is put back. */
	const endPending = useCallback(
		(keep: boolean) => {
			const prev = pendingSnap.current;
			pendingSnap.current = null;
			if (!prev || JSON.stringify(prev) === JSON.stringify(cloneState())) return;
			if (!keep) {
				restoreState(prev);
				return;
			}
			history.current.undo.push(prev);
			if (history.current.undo.length > HISTORY_CAP) history.current.undo.shift();
			history.current.redo = [];
		},
		[cloneState, restoreState]
	);
	const undo = useCallback(() => {
		const h = history.current;
		if (h.undo.length === 0) return;
		h.redo.push(cloneState());
		restoreState(h.undo.pop() as MapState);
	}, [cloneState, restoreState]);
	const redo = useCallback(() => {
		const h = history.current;
		if (h.redo.length === 0) return;
		h.undo.push(cloneState());
		restoreState(h.redo.pop() as MapState);
	}, [cloneState, restoreState]);
	// End any coalesced gesture (drag / panel slider) on pointerup.
	useEffect(() => {
		const onUp = () => endPending(true);
		const ownerWin = wrapRef.current?.win ?? activeWindow;
		ownerWin.addEventListener('pointerup', onUp);
		return () => ownerWin.removeEventListener('pointerup', onUp);
	}, [endPending]);

	// --- Map pages (create / switch / rename / delete / nest) ----------------
	/** Writes a new pages list (metadata change) keeping the live active zones. */
	const commitPages = useCallback(
		(next: MapPage[]) => {
			pagesRef.current = next;
			setPages(next);
			saveLater(zonesRef.current);
		},
		[saveLater]
	);
	/** Snapshots the live active zones back into their page — used before making
	 *  another page active so the current one's edits aren't lost. */
	const foldActiveZones = useCallback(
		(): MapPage[] =>
			pagesRef.current.map((p) => (p.id === activeIdRef.current ? { ...p, zones: zonesRef.current } : p)),
		[]
	);
	const activatePage = useCallback(
		(next: MapPage[], id: string) => {
			const target = next.find((p) => p.id === id);
			if (!target) return;
			// Snapshot the outgoing page's camera now (a debounced save could still be
			// pending and would otherwise be replaced by the incoming page's save).
			const prevId = activeIdRef.current;
			if (prevId && prevId !== id) plugin.settings.mapCameras[cameraKey(prevId)] = cameraRef.current;
			pagesRef.current = next;
			activeIdRef.current = id;
			setPages(next);
			setActiveId(id);
			setZones(target.zones);
			history.current = { undo: [], redo: [] };
			pendingSnap.current = null;
			setMenu(null);
			setSelectedZone(null);
			setSelectedVerts(new Set());
			setDraft([]);
			setTool('select');
			// Each page restores its own remembered camera (a fresh page → fitted).
			restoreCamera(id, target);
			saveLater(target.zones);
		},
		[saveLater, restoreCamera, plugin, cameraKey]
	);
	const switchMap = useCallback(
		(id: string) => {
			if (id === activeIdRef.current) return;
			activatePage(foldActiveZones(), id);
		},
		[activatePage, foldActiveZones]
	);
	const createMap = useCallback(
		(parentId: string | null = null) => {
			const siblings = pagesRef.current.filter((p) => p.parentId === parentId);
			const order = siblings.length ? Math.max(...siblings.map((s) => s.order)) + 1 : 0;
			// Empty name → the panel names it (inline field / auto "New map N").
			const page: MapPage = { id: newId(), name: '', parentId, order, zones: [], images: [], labels: [], bg: null };
			// A brand-new page has no saved camera → activatePage centers it.
			activatePage([...foldActiveZones(), page], page.id);
		},
		[activatePage, foldActiveZones]
	);
	const renameMap = useCallback(
		(id: string, name: string) => {
			commitPages(
				pagesRef.current.map((p) => (p.id === id ? { ...p, name: name.trim() || t('view.map.defaultMapName') } : p))
			);
		},
		[commitPages]
	);
	const deleteMap = useCallback(
		(id: string) => {
			const deleted = pagesRef.current.find((p) => p.id === id);
			// The doors to it on the other maps would lead nowhere.
			editAllZones((zs) =>
				zs.some((z) => z.doors.some((d) => d.page === id))
					? zs.map((z) => ({ ...z, doors: z.doors.filter((d) => d.page !== id) }))
					: zs
			);
			// Re-parent the deleted map's children to its parent (don't orphan them).
			const next = pagesRef.current
				.filter((p) => p.id !== id)
				.map((p) => (p.parentId === id ? { ...p, parentId: deleted?.parentId ?? null } : p));
			const pages2 = next.length ? next : defaultPages();
			if (activeIdRef.current === id) {
				activatePage(pages2, pages2[0].id);
			} else {
				commitPages(pages2);
			}
		},
		[activatePage, commitPages, editAllZones]
	);
	/** Nests `dragId` under `targetId` (null = top level), guarding cycles. */
	const nestMap = useCallback(
		(dragId: string, targetId: string | null) => {
			if (dragId === targetId) return;
			const byId = new Map(pagesRef.current.map((p) => [p.id, p]));
			for (let cur = targetId; cur; cur = byId.get(cur)?.parentId ?? null) {
				if (cur === dragId) return; // target is a descendant of the dragged map
			}
			const siblings = pagesRef.current.filter((p) => p.parentId === targetId && p.id !== dragId);
			const order = siblings.length ? Math.max(...siblings.map((s) => s.order)) + 1 : 0;
			commitPages(
				pagesRef.current.map((p) => (p.id === dragId ? { ...p, parentId: targetId, order } : p))
			);
		},
		[commitPages]
	);

	/** Scales the element being left-dragged by `f`; false when nothing is held.
	 *  Set each render beside the drag machinery. */
	const scaleHeld = useRef<(f: number) => boolean>(() => false);
	// The wheel and two fingers zoom the map — or, while an element is held, the
	// wheel scales that.
	useCanvasZoom(
		wrapRef,
		(by, from, to) => {
			const el = wrapRef.current;
			if (!el || scaleHeld.current(by)) return;
			window.cancelAnimationFrame(camRaf.current);
			const box = el.getBoundingClientRect();
			const [minK, maxK] = zoomLimits(
				zonesRef.current,
				pagesRef.current.find((p) => p.id === activeIdRef.current)?.images ?? [],
				box.width,
				box.height
			);
			setCamera((c) => zoomAt(c, by, from, to, minK, maxK));
		},
		// Menus and panels scroll; the focus graph has a zoom of its own.
		'.loom-map-menu, .loom-combo-menu, .loom-map-panel, .loom-map-elements, .loom-map-focusgraph-layer'
	);

	const toWorld = useCallback((sx: number, sy: number) => {
		const c = cameraRef.current;
		return { x: (sx - c.tx) / c.k, y: (sy - c.ty) / c.k };
	}, []);
	const screenOf = useCallback((wx: number, wy: number) => {
		const c = cameraRef.current;
		return { x: wx * c.k + c.tx, y: wy * c.k + c.ty };
	}, []);
	const localXY = useCallback((clientX: number, clientY: number) => {
		const rect = wrapRef.current?.getBoundingClientRect();
		return { sx: clientX - (rect?.left ?? 0), sy: clientY - (rect?.top ?? 0) };
	}, []);

	// --- Drag machinery (pan / vertex / grip / node) -------------------------
	const drag = useRef<
		| null
		| { kind: 'pan'; startX: number; startY: number; tx0: number; ty0: number }
		| {
				kind: 'vertex';
				id: string;
				index: number;
				orig: { x: number; y: number };
				// When multi-selecting, the starting positions of every moved vertex.
				group?: { id: string; index: number; x: number; y: number }[];
				last: { x: number; y: number };
				/** Taken at the drag's start: the zones sharing this zone's border
				 *  (carried along) and the zones it must not snap onto — those
				 *  sharing ones included, or a corner of theirs snapped onto would
				 *  be dragged along too. */
				shared?: Set<string>;
				skip?: Set<string>;
			}
		| { kind: 'grip'; id: string; last: { x: number; y: number }; lag?: Pt }
		| {
				kind: 'zone-move';
				id: string;
				startX: number;
				startY: number;
				moved: boolean;
				last: { x: number; y: number };
				/** While the right button is also down: the turn's centre, the
				 *  pointer's starting angle and the zones before the turn. */
				rot?: { c: Pt; a0: number; zones: MapZone[] };
				/** How far the pointer has run ahead of a sub-zone held back by
				 *  its parent's outline — it catches up as the pointer returns. */
				lag?: Pt;
			}
		| { kind: 'node'; id: string; startX: number; startY: number; moved: boolean; last: { x: number; y: number } }
		| { kind: 'door'; id: string; index: number; startX: number; startY: number; moved: boolean }
		| { kind: 'itempin'; id: string; index: number; startX: number; startY: number; moved: boolean }
		| { kind: 'subpin'; id: string; index: number; startX: number; startY: number; moved: boolean }
		| { kind: 'rect'; start: { x: number; y: number }; end: { x: number; y: number } }
		| { kind: 'marquee'; start: { x: number; y: number }; end: { x: number; y: number } }
		| { kind: 'image-move'; id: string; startX: number; startY: number; moved: boolean; last: { x: number; y: number } }
		| {
				kind: 'label-move';
				id: string;
				startX: number;
				startY: number;
				moved: boolean;
				last: { x: number; y: number };
				rot?: { a0: number; r0: number };
			}
		/** Resizing a background image: `orig` is its box at gesture start, so the
		 *  aspect-preserving maths always works off a clean baseline. */
		| { kind: 'image-resize'; handle: ImageHandle; orig: MapImage }
	>(null);
	const [dragActive, setDragActive] = useState(false);
	/** The right button went down during a drag (to turn the element): its
	 *  context menu is swallowed. Cleared by the next press. */
	const chorded = useRef(false);
	/** When the press began, to tell a finger's hold from a tap. */
	const pressedAt = useRef(0);
	/** Snapping turned off with its button, for want of an Alt key to hold. */
	const [snapOff, setSnapOff] = useState(false);
	const isFree = (e: { altKey: boolean }) => e.altKey || snapOff;

	scaleHeld.current = (f) => {
		const d = drag.current;
		if (d?.kind === 'zone-move') {
			const z = zonesRef.current.find((zz) => zz.id === d.id);
			if (!z) return true;
			let next = transformZoneWithRoads(zonesRef.current, d.id, scaleAbout(zoneCenter(z), f));
			if (z.kind === 'road') {
				const width = Math.min(SIZE_MAX, z.width * f);
				next = next.map((zz) => (zz.id === d.id ? { ...zz, width } : zz));
			}
			if (escapesParent(next, d.id)) return true;
			zonesRef.current = next;
			setZones(next);
			d.rot = undefined;
		} else if (d?.kind === 'label-move') {
			const [min, max] = labelSizeRange();
			putLabels(
				activeLabels().map((l) => (l.id === d.id ? { ...l, size: Math.min(max, Math.max(min, l.size * f)) } : l)),
				false
			);
		} else if (d?.kind === 'image-move') {
			putImages(
				activeImages().map((im) => {
					if (im.id !== d.id) return im;
					const w = Math.max(IMAGE_MIN_W, im.w * f);
					const h = (w * im.h) / im.w;
					return { ...im, x: im.x + (im.w - w) / 2, y: im.y + (im.h - h) / 2, w, h };
				}),
				false
			);
		} else return false;
		d.moved = true;
		return true;
	};

	useEffect(() => {
		if (!dragActive) return;
		const onMove = (e: PointerEvent) => {
			const d = drag.current;
			if (!d) return;
			if (e.buttons & 2) chorded.current = true;
			if (d.kind === 'pan') {
				setCamera({
					tx: d.tx0 + (e.clientX - d.startX),
					ty: d.ty0 + (e.clientY - d.startY),
					k: cameraRef.current.k,
				});
				return;
			}
			const { sx, sy } = localXY(e.clientX, e.clientY);
			const w = toWorld(sx, sy);
			if (d.kind === 'rect' || d.kind === 'marquee') {
				d.end = d.kind === 'rect' ? clampSub(isFree(e) ? w : snapPoint(w, new Set()) ?? w) : { x: w.x, y: w.y };
				const box = { x0: d.start.x, y0: d.start.y, x1: w.x, y1: w.y };
				if (d.kind === 'rect') setRectPreview(box);
				else setMarquee(box);
				return;
			}
			if (d.kind === 'vertex') {
				// Ctrl locks movement to the dominant axis (from the vertex's origin),
				// for clean horizontal/vertical alignment.
				let tx = w.x;
				let ty = w.y;
				if (e.ctrlKey || e.metaKey) {
					if (Math.abs(w.x - d.orig.x) >= Math.abs(w.y - d.orig.y)) ty = d.orig.y;
					else tx = d.orig.x;
				}
				const dvx = tx - d.last.x;
				const dvy = ty - d.last.y;
				d.last = { x: tx, y: ty };
				if (d.group && d.group.length > 1) {
					// Move every selected vertex by the same delta.
					const byZone = new Map<string, Set<number>>();
					for (const g of d.group) {
						if (!byZone.has(g.id)) byZone.set(g.id, new Set());
						byZone.get(g.id)!.add(g.index);
					}
					let next = zonesRef.current;
					for (const [id, idxs] of byZone) {
						const z = next.find((zz) => zz.id === id);
						if (!z) continue;
						const pts = z.points.map((p, i) => (idxs.has(i) ? { x: p.x + dvx, y: p.y + dvy } : p));
						next = z.kind === 'road' ? next.map((zz) => (zz.id === id ? reshapeRoad(zz, pts) : zz)) : withOutline(next, id, pts, false);
					}
					setZones(next);
				} else {
					let at = { x: tx, y: ty };
					const zz = zonesRef.current.find((z) => z.id === d.id);
					if (zz?.kind === 'road') {
						// A path end attaches to the location zone it's dragged onto or
						// along (sliding on its outline), and comes free anywhere else —
						// or anywhere with Alt held, like when drawing.
						const end = d.index === 0 ? 'startLoc' : d.index === zz.points.length - 1 ? 'endLoc' : null;
						const link: Partial<Pick<MapZone, 'startLoc' | 'endLoc'>> = {};
						if (end) {
							const az = isFree(e) ? null : attachZoneAt(at);
							if (az) at = nearestOnPath(at, az.points, true).q;
							link[end] = az?.location ?? null;
						}
						const pts = zz.points.map((p, i) => (i === d.index ? at : p));
						setZones(zonesRef.current.map((z) => (z.id === d.id ? { ...reshapeRoad(z, pts), ...link } : z)));
					} else {
						const parent = zz?.parentZone ? zonesRef.current.find((p) => p.id === zz.parentZone) : null;
						if (zz && !isFree(e) && !(e.ctrlKey || e.metaKey)) {
							// Snap onto another zone's corner or outline — not onto zones
							// sharing this very corner, which move along with it, and not
							// onto its own sub-zones: they fit the zone, never the reverse.
							if (!d.skip) {
								const here = d.orig;
								d.skip = new Set(
									zonesRef.current
										.filter((z) => z.points.some((p) => Math.hypot(p.x - here.x, p.y - here.y) < 1e-9))
										.map((z) => z.id)
								);
								for (const z of zoneFamily(zonesRef.current, zz.id)) d.skip.add(z.id);
								for (const id of sharedZones(zonesRef.current, d.id)) d.skip.add(id);
							}
							at = snapPoint(at, d.skip) ?? at;
						}
						if (parent) at = clampToPolygon(at, parent.points);
						// Alt moves just this corner; otherwise what shared the border when
						// the drag began comes along.
						d.shared ??= sharedZones(zonesRef.current, d.id);
						if (zz)
							setZones(
								withOutline(
									zonesRef.current,
									d.id,
									zz.points.map((p, i) => (i === d.index ? at : p)),
									isFree(e) ? false : d.shared
								)
							);
					}
				}
			} else if (d.kind === 'grip' || d.kind === 'zone-move') {
				// Right button held too: the pointer's turn about the zone's centre
				// turns the zone. Letting go of it goes back to moving.
				if (d.kind === 'zone-move' && e.buttons & 2) {
					if (!d.rot) {
						const z = zonesRef.current.find((zz) => zz.id === d.id);
						if (!z) return;
						const c = zoneCenter(z);
						d.rot = { c, a0: Math.atan2(w.y - c.y, w.x - c.x), zones: zonesRef.current };
					}
					d.moved = true;
					const { c, a0, zones: base } = d.rot;
					const turned = transformZoneWithRoads(base, d.id, rotateAbout(c, Math.atan2(w.y - c.y, w.x - c.x) - a0));
					if (!escapesParent(turned, d.id)) setZones(turned);
					return;
				}
				if (d.kind === 'zone-move' && d.rot) {
					d.rot = undefined;
					d.lag = undefined;
					d.last = w;
					return;
				}
				if (d.kind === 'zone-move' && !d.moved) {
					if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < CLICK_SLOP) return;
					d.moved = true;
				}
				let dx = w.x - d.last.x + (d.lag?.x ?? 0);
				let dy = w.y - d.last.y + (d.lag?.y ?? 0);
				d.last = { x: w.x, y: w.y };
				// A sub-zone stays inside its parent: pressed against the outline it
				// slides along it, and the part of the move it couldn't make waits
				// in `lag`.
				const sub = zonesRef.current.find((z) => z.id === d.id);
				const parent = sub ? parentOf(sub) : null;
				if (sub && parent) {
					const fix = pushInside(
						sub.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
						parent.points
					);
					dx += fix.x;
					dy += fix.y;
					d.lag = { x: -fix.x, y: -fix.y };
				}
				const moved = translateZoneWithRoads(zonesRef.current, d.id, dx, dy);
				if (escapesParent(moved, d.id)) return;
				setZones(moved);
				// Keep an open zone menu attached to the moving zone.
				setMenu((m) => (m && m.kind === 'zone' && m.id === d.id ? { ...m, wx: m.wx + dx, wy: m.wy + dy } : m));
			} else if (d.kind === 'node') {
				if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < CLICK_SLOP) return;
				d.moved = true;
				const z = zonesRef.current.find((zz) => zz.id === d.id);
				if (!z) return;
				if (squishOf(z) > 0.5) {
					// A folded zone IS its node, so dragging the node moves the whole
					// zone.
					const dx = w.x - d.last.x;
					const dy = w.y - d.last.y;
					d.last = { x: w.x, y: w.y };
					setZones(translateZoneWithRoads(zonesRef.current, d.id, dx, dy));
					setMenu((m) => (m && m.kind === 'zone' && m.id === d.id ? { ...m, wx: m.wx + dx, wy: m.wy + dy } : m));
				} else {
					const clamped = clampToZone(w, z);
					setZones(zonesRef.current.map((zz) => (zz.id === d.id ? { ...zz, node: clamped } : zz)));
				}
			} else if (d.kind === 'image-move') {
				if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < CLICK_SLOP) return;
				d.moved = true;
				const dx = w.x - d.last.x;
				const dy = w.y - d.last.y;
				d.last = { x: w.x, y: w.y };
				putImages(
					activeImages().map((im) => (im.id === d.id ? { ...im, x: im.x + dx, y: im.y + dy } : im)),
					false
				);
			} else if (d.kind === 'label-move') {
				if (e.buttons & 2) {
					const lb = activeLabels().find((l) => l.id === d.id);
					if (!lb) return;
					const angle = Math.atan2(w.y - lb.y, w.x - lb.x);
					if (!d.rot) d.rot = { a0: angle, r0: lb.rotation };
					d.moved = true;
					const rotation = (d.rot.r0 + ((angle - d.rot.a0) * 180) / Math.PI) % 360;
					putLabels(
						activeLabels().map((l) => (l.id === d.id ? { ...l, rotation } : l)),
						false
					);
					return;
				}
				if (d.rot) {
					d.rot = undefined;
					d.last = w;
					return;
				}
				if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < CLICK_SLOP) return;
				d.moved = true;
				const dx = w.x - d.last.x;
				const dy = w.y - d.last.y;
				d.last = { x: w.x, y: w.y };
				putLabels(
					activeLabels().map((l) => (l.id === d.id ? { ...l, x: l.x + dx, y: l.y + dy } : l)),
					false
				);
			} else if (d.kind === 'image-resize') {
				const next = resizeImage(d.orig, d.handle, w);
				putImages(
					activeImages().map((im) => (im.id === d.orig.id ? next : im)),
					false
				);
			} else if (d.kind === 'door' || d.kind === 'itempin' || d.kind === 'subpin') {
				if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < CLICK_SLOP) return;
				d.moved = true;
				const z = zonesRef.current.find((zz) => zz.id === d.id);
				if (!z) return;
				const c = clampPin(w, z);
				const kind = d.kind;
				const idx = d.index;
				setZones(
					zonesRef.current.map((zz) => {
						if (zz.id !== d.id) return zz;
						if (kind === 'door')
							return { ...zz, doors: zz.doors.map((dr, i) => (i === idx ? { ...dr, x: c.x, y: c.y } : dr)) };
						if (kind === 'itempin')
							return { ...zz, itemPins: zz.itemPins.map((it, i) => (i === idx ? { ...it, x: c.x, y: c.y } : it)) };
						return { ...zz, subPins: zz.subPins.map((sp, i) => (i === idx ? { ...sp, x: c.x, y: c.y } : sp)) };
					})
				);
			}
		};
		const onUp = (e: PointerEvent) => {
			const d = drag.current;
			drag.current = null;
			setDragActive(false);
			if (!d) return;
			if (d.kind === 'rect') {
				setRectPreview(null);
				finishRect(d.start, d.end);
				return;
			}
			if (d.kind === 'marquee') {
				setMarquee(null);
				setTool('select');
				selectVertsInBox(d.start, d.end);
				return;
			}
			// A node press without movement is a CLICK. A fast second click on the
			// same node (short window) opens its page; otherwise it toggles the focus
			// graph — so a normal open-then-close pair isn't swallowed as a dblclick.
			// A folded zone has no focus graph (it's already just a node), so a click
			// there only selects.
			if (d.kind === 'node' && !d.moved) {
				// A finger's hold: its menu comes after the release on some systems.
				if (e.pointerType === 'touch' && e.timeStamp - pressedAt.current >= FINGER_HOLD_MS) return;
				const z = zonesRef.current.find((zz) => zz.id === d.id);
				const now = performance.now();
				const isDbl = lastNodeClick.current.id === d.id && now - lastNodeClick.current.t < NODE_DBL_MS;
				lastNodeClick.current = { id: d.id, t: now };
				if (isDbl) {
					setSubGraph(null);
					setFocusClosing(null);
					if (z?.location) openLocation(z.location);
					return;
				}
				setSelectedNode((cur) => (cur === d.id ? null : d.id));
				if (z && squishOf(z) > 0.5) return;
				if (subGraphRef.current === d.id) closeFocus();
				else {
					setFocusClosing(null);
					setSubGraph(z && z.location ? d.id : null);
				}
				return;
			}
			// Image gestures live in `pages`, so they save the maps file rather than
			// the zones list (which `saveLater` writes alongside it anyway).
			if (d.kind === 'image-resize' || ((d.kind === 'image-move' || d.kind === 'label-move') && d.moved)) {
				saveLater(zonesRef.current);
				return;
			}
			// Selection was set on press; only persist if something actually moved.
			if (
				d.kind === 'vertex' ||
				d.kind === 'grip' ||
				(d.kind === 'zone-move' && d.moved) ||
				(d.kind === 'node' && d.moved) ||
				(d.kind === 'door' && d.moved) ||
				(d.kind === 'itempin' && d.moved) ||
				(d.kind === 'subpin' && d.moved)
			) {
				saveLater(zonesRef.current);
			}
		};
		const ownerWin = wrapRef.current?.win ?? activeWindow;
		ownerWin.addEventListener('pointermove', onMove);
		ownerWin.addEventListener('pointerup', onUp);
		return () => {
			ownerWin.removeEventListener('pointermove', onMove);
			ownerWin.removeEventListener('pointerup', onUp);
		};
	}, [dragActive, snapOff, localXY, toWorld, saveLater, activeImages, putImages, activeLabels, putLabels]);

	/** Ends a press on the map that comes to nothing, putting back what it did:
	 *  a second finger zooms instead, or a held one opens a menu. */
	const cancelPress = () => {
		if (!drag.current) return;
		drag.current = null;
		setDragActive(false);
		setRectPreview(null);
		setMarquee(null);
		endPending(false);
	};
	// The context menu of a right button pressed mid-drag (to turn) never opens,
	// wherever it lands — on Linux it fires on the press, elsewhere on release.
	// A held finger's does, except while drawing: it's resting to aim.
	const swallowMenu = (e: ReactMouseEvent) => {
		if ((e.nativeEvent as PointerEvent).pointerType === 'touch') {
			if (tool === 'select') {
				cancelPress();
				return;
			}
		} else if (!drag.current && !chorded.current) return;
		chorded.current = false;
		e.preventDefault();
		e.stopPropagation();
	};

	/** Starts the box that selects every corner inside it. */
	const startMarquee = (w: Pt) => {
		drag.current = { kind: 'marquee', start: w, end: w };
		setMarquee({ x0: w.x, y0: w.y, x1: w.x, y1: w.y });
		setDragActive(true);
	};

	/** Adds a corner to the polygon or path being drawn, or finishes it there. */
	const placeCorner = (e: ReactPointerEvent<SVGSVGElement>) => {
		const { sx, sy } = localXY(e.clientX, e.clientY);
		const w = toWorld(sx, sy);
		const reach = e.pointerType === 'touch' ? FINGER_REACH : 1;
		if (tool === 'draw') {
			// A zone closes when the click lands back on its first vertex.
			if (draft.length >= 3) {
				const first = screenOf(draft[0].x, draft[0].y);
				if (Math.hypot(first.x - sx, first.y - sy) <= CLOSE_SNAP * reach) {
					finishDraft();
					return;
				}
			}
			// Don't stack a near-duplicate vertex right on top of the last one.
			if (draft.length > 0) {
				const lastV = screenOf(draft[draft.length - 1].x, draft[draft.length - 1].y);
				if (Math.hypot(lastV.x - sx, lastV.y - sy) < MIN_VERTEX_DIST * reach) return;
			}
			setDraft((d) => [...d, clampSub(isFree(e) ? w : snapPoint(w, new Set()) ?? w)]);
			return;
		}

		// A path (road, river, wall…): each end either SNAPS to a location — a click
		// inside a location zone attaches it there — or is a free point (anywhere
		// else, or anywhere with Alt held). The clicks between are waypoints; a
		// snapped end finishes it, and so does clicking the last point again (or
		// Enter) for a free end.
		if (tool === 'road') {
			// A snapped end goes on the outline point nearest the click, and stays there.
			const sz = isFree(e) ? null : snapZone(sx, sy);
			const snap = sz?.location ?? null;
			const at = sz ? nearestOnPath(w, sz.points, true).q : { x: w.x, y: w.y };
			if (!roadDraft) {
				setRoadDraft({ startLoc: snap });
				setDraft([at]);
				return;
			}
			if (snap && snap !== roadDraft.startLoc) {
				finishRoad(roadDraft.startLoc, snap, [...draft, at]);
				return;
			}
			if (draft.length > 0) {
				const lastV = screenOf(draft[draft.length - 1].x, draft[draft.length - 1].y);
				if (Math.hypot(lastV.x - sx, lastV.y - sy) < MIN_VERTEX_DIST * reach) {
					if (draft.length >= 2) finishRoad(roadDraft.startLoc, null, draft);
					return;
				}
			}
			setDraft((d) => [...d, { x: w.x, y: w.y }]);
			return;
		}
	};

	// --- Canvas pointer (draw / select / pan) --------------------------------
	const onCanvasPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
		if (e.button === 2) return; // right-click → contextmenu handler
		const { sx, sy } = localXY(e.clientX, e.clientY);
		const w = toWorld(sx, sy);
		setMenu(null);

		// Middle-drag pans in every tool, so a drawing tool never traps the camera.
		if (e.button === 1 && tool !== 'select') {
			drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, tx0: camera.tx, ty0: camera.ty };
			setDragActive(true);
			return;
		}

		// Rectangle tool: press-drag defines the rect.
		if (tool === 'rect') {
			if (e.button !== 0) return;
			const at = clampSub(isFree(e) ? w : snapPoint(w, new Set()) ?? w);
			drag.current = { kind: 'rect', start: at, end: at };
			setRectPreview({ x0: at.x, y0: at.y, x1: at.x, y1: at.y });
			setDragActive(true);
			return;
		}

		if (tool === 'draw' || tool === 'road') {
			if (e.button !== 0) return;
			// A finger first shows where the corner would land.
			if (e.pointerType === 'touch') onCanvasPointerMove(e);
			else placeCorner(e);
			return;
		}

		if (tool === 'corners') {
			if (e.button === 0) startMarquee(w);
			return;
		}

		// A zone: left-drag moves it, a plain click selects it for editing (vertex
		// handles). The context menu is right-click only. Locked zones only select.
		setSelectedLabel(null);
		const hit = hitZone(sx, sy);
		if (hit) {
			// Pressing a zone selects it (deselecting any other) whether it becomes
			// a move-drag or a plain click.
			setSelectedZone(hit.id);
			setSelectedImage(null);
			if (e.button === 0 && !hit.locked) {
				beginPending();
				drag.current = {
					kind: 'zone-move',
					id: hit.id,
					startX: e.clientX,
					startY: e.clientY,
					moved: false,
					last: w,
				};
				setDragActive(true);
			} else if (e.button === 0 || e.button === 1) {
				// Locked zones aren't movable — a drag over them pans the camera
				// instead.
				drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, tx0: camera.tx, ty0: camera.ty };
				setDragActive(true);
			}
			return;
		}
		setSelectedZone(null);
		setSelectedNode(null);
		// A background image, checked only after the zones above it: an unlocked one
		// selects (showing its grips) and left-drags to move. A LOCKED one is pure
		// backdrop — it doesn't even select, and the press falls through to the pan
		// below, exactly like a locked zone.
		const img = hitImage(sx, sy);
		// Clicking ANY image outlines it (a locked one included — that outline is
		// what tells you its edge is where the menu lives); only an unlocked one
		// starts a move, a locked one falls through to the camera pan below.
		setSelectedImage(img ? img.id : null);
		if (img && !img.locked && e.button === 0) {
			beginPending();
			drag.current = {
				kind: 'image-move',
				id: img.id,
				startX: e.clientX,
				startY: e.clientY,
				moved: false,
				last: w,
			};
			setDragActive(true);
			return;
		}
		// Ctrl+drag on empty space draws a marquee to multi-select vertices;
		// otherwise a plain drag pans. A plain empty click clears any selection.
		if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
			startMarquee(w);
			return;
		}
		if (selectedVerts.size > 0) setSelectedVerts(new Set());
		if (e.button === 0 || e.button === 1) {
			drag.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, tx0: camera.tx, ty0: camera.ty };
			setDragActive(true);
		}
	};

	const onCanvasPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
		const { sx, sy } = localXY(e.clientX, e.clientY);
		const el = wrapRef.current;
		if (tool === 'draw' || tool === 'road') {
			el?.classList.remove('loom-map-edge-hover');
			// A path's preview line snaps to the location it would attach to.
			const sz = tool === 'road' && !isFree(e) ? snapZone(sx, sy) : null;
			const w = toWorld(sx, sy);
			// A polygon corner snaps onto other zones' corners and outlines.
			const snapped = tool === 'draw' && !isFree(e) ? snapPoint(w, new Set()) : null;
			cursorSnap.current = !!sz || !!snapped;
			setCursor(sz ? nearestOnPath(w, sz.points, true).q : clampSub(snapped ?? w));
			return;
		}
		// Select mode: over a zone outline / road body, show the same pointer cursor
		// as vertex handles (that's where a double-click adds a vertex). Toggle a
		// class (not an inline style) to avoid a React re-render per mouse move.
		if (!el || drag.current) return;
		const w = toWorld(sx, sy);
		const k = cameraRef.current.k;
		let overEdge = false;
		for (let i = zonesRef.current.length - 1; i >= 0; i--) {
			const z = zonesRef.current[i];
			if (z.kind === 'road') {
				if (distToPolyline(w.x, w.y, z.points) <= z.width / 2 + 6 / k) {
					overEdge = true;
					break;
				}
			} else if (distToPolygon(w.x, w.y, z.points) * k <= 6) {
				overEdge = true;
				break;
			}
		}
		// A locked background image only answers on its border, so mark that band
		// too — otherwise there's nothing telling you where to right-click.
		if (!overEdge) overEdge = hitImage(sx, sy, 'menu') !== null;
		el.classList.toggle('loom-map-edge-hover', overEdge);
	};

	const onContextMenu = (e: ReactPointerEvent<SVGSVGElement>) => {
		e.preventDefault();
		// Right-click cancels an in-progress drawing (road or polygon) and exits
		// the draw tool back to select (so the drawing cursor clears too).
		if (tool === 'road' || tool === 'draw') {
			cancelDraft();
			setTool('select');
			return;
		}
		const { sx, sy } = localXY(e.clientX, e.clientY);
		const w = toWorld(sx, sy);
		menuWorld.current = w;
		const hit = hitZone(sx, sy);
		if (hit) {
			setSelectedZone(hit.id);
			setMenu({ kind: 'zone', id: hit.id, wx: w.x, wy: w.y });
			return;
		}
		setSelectedZone(null);
		// A background image under the cursor gets its own menu — but a LOCKED one
		// only from its edge, so its interior stays usable as empty canvas.
		const img = hitImage(sx, sy, 'menu');
		if (img) {
			setSelectedImage(img.id);
			openImageMenu(e, img);
			return;
		}
		setMenu({ kind: 'empty', sx, sy });
	};

	// --- Background image import ---------------------------------------------
	/** `<root>/Entities/Maps/Images` — where imported backdrops are copied. */
	const imagesFolder = useMemo(() => (project ? mapsImagesPath(project) : null), [project]);
	/** Image files already in that folder (placeable without re-importing). */
	const importedImages = useMemo(() => {
		if (!imagesFolder) return [] as TFile[];
		const folder = plugin.app.vault.getAbstractFileByPath(imagesFolder);
		if (!(folder instanceof TFolder)) return [] as TFile[];
		return folder.children
			.filter((f): f is TFile => f instanceof TFile && IMAGE_EXTS.has(f.extension.toLowerCase()))
			.sort((a, b) => a.name.localeCompare(b.name));
		// `pages` isn't a real dependency, but re-reading the folder after an import
		// (which re-renders through it) is exactly when the list needs refreshing.
	}, [plugin, imagesFolder, pages]);
	/** Places an image file on the map, centred on `at`, at its real pixel size. */
	const placeImage = async (file: TFile, at: { x: number; y: number }) => {
		const natural = await naturalSize(plugin.app.vault.getResourcePath(file));
		snapshot();
		const w = natural.w;
		const h = natural.h;
		putImages([
			...activeImages(),
			{
				id: newId(),
				path: file.path,
				x: at.x - w / 2,
				y: at.y - h / 2,
				w,
				h,
				nw: w,
				nh: h,
				locked: false,
				opacity: 1,
			},
		]);
		setSelectedImage(null);
	};
	/** Copies a picked file into `Maps/Images` (de-duplicating the name) and places it. */
	const importImageFile = async (file: File, at: { x: number; y: number }) => {
		if (!imagesFolder) return;
		await ensureFolder(plugin.app, imagesFolder);
		const dot = file.name.lastIndexOf('.');
		const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
		const ext = dot > 0 ? file.name.slice(dot) : '';
		// Never overwrite an existing file — a same-named different image would
		// silently swap out every map already using it.
		let path = normalizePath(`${imagesFolder}/${stem}${ext}`);
		for (let n = 2; plugin.app.vault.getAbstractFileByPath(path); n++) {
			path = normalizePath(`${imagesFolder}/${stem} ${n}${ext}`);
		}
		const created = await plugin.app.vault.createBinary(path, await file.arrayBuffer());
		await placeImage(created, at);
		new Notice(t('view.map.importedAtRealSize', { name: created.name }));
	};

	/** Begins an aspect-locked resize from one grip (or edge band) of an image. */
	const startImageResize = (e: ReactPointerEvent<SVGElement>, handle: ImageHandle, im: MapImage) => {
		if (tool !== 'select' || e.button !== 0) return;
		e.stopPropagation();
		beginPending();
		drag.current = { kind: 'image-resize', handle, orig: im };
		setDragActive(true);
	};

	/** Right-click menu of a background image. */
	const openImageMenu = (e: ReactMouseEvent, im: MapImage) => {
		const m = new ObsidianMenu();
		m.addItem((i) =>
			i
				.setTitle(im.locked ? t('view.map.imageMenu.unlock') : t('view.map.imageMenu.lockInPlace'))
				.setIcon(im.locked ? 'lock-open' : 'lock')
				.onClick(() => {
					snapshot();
					if (!im.locked) setSelectedImage(null);
					patchImage(im.id, { locked: !im.locked });
				})
		);
		m.addItem((i) =>
			i
				.setTitle(t('view.map.imageMenu.resetToRealSize'))
				.setIcon('scan')
				.onClick(() => {
					snapshot();
					patchImage(im.id, { w: im.nw, h: im.nh });
				})
		);
		m.addSeparator();
		for (const pct of [100, 75, 50, 25]) {
			m.addItem((i) =>
				i
					.setTitle(t('view.map.imageMenu.opacityPercent', { pct }))
					.setChecked(Math.round(im.opacity * 100) === pct)
					.onClick(() => {
						snapshot();
						patchImage(im.id, { opacity: pct / 100 });
					})
			);
		}
		m.addSeparator();
		m.addItem((i) =>
			i
				.setTitle(t('view.map.imageMenu.bringToFront'))
				.setIcon('arrow-up')
				.onClick(() => {
					snapshot();
					putImages([...activeImages().filter((o) => o.id !== im.id), im]);
				})
		);
		m.addItem((i) =>
			i
				.setTitle(t('view.map.imageMenu.sendToBack'))
				.setIcon('arrow-down')
				.onClick(() => {
					snapshot();
					putImages([im, ...activeImages().filter((o) => o.id !== im.id)]);
				})
		);
		m.addSeparator();
		// Only the placement goes — the file stays in Maps/Images (other pages, and
		// a re-place, may still want it).
		m.addItem((i) =>
			i
				.setTitle(t('view.map.imageMenu.removeFromMap'))
				.setIcon('trash-2')
				.onClick(() => {
					snapshot();
					setSelectedImage(null);
					putImages(activeImages().filter((o) => o.id !== im.id));
				})
		);
		m.showAtPosition({ x: e.clientX, y: e.clientY });
	};

	// Double-click a zone outline / road centerline to insert a vertex there.
	const onCanvasDoubleClick = (e: ReactMouseEvent<SVGSVGElement>) => {
		if (tool !== 'select') return;
		const { sx, sy } = localXY(e.clientX, e.clientY);
		const hit = hitZone(sx, sy);
		if (!hit || hit.locked) return;
		const w = toWorld(sx, sy);
		const closed = hit.kind !== 'road';
		const k = cameraRef.current.k;
		const dist = closed ? distToPolygon(w.x, w.y, hit.points) : distToPolyline(w.x, w.y, hit.points);
		// Only near the outline/centerline — a double-click deep inside a big zone
		// shouldn't drop a stray vertex.
		const near = closed ? 14 / k : hit.width / 2 + 8 / k;
		if (dist > near) return;
		snapshot();
		const pts = insertVertexAt(hit.points, w.x, w.y, closed);
		if (!closed) {
			updateZone(hit.id, { points: pts });
			setSelectedZone(hit.id);
			return;
		}
		// A corner added on a border another zone shares is added to that zone
		// too, so bending it later bends both.
		const added = pts.find((p, i) => p !== hit.points[i]) ?? pts[pts.length - 1];
		const eps = outlineEps(hit.points);
		commit(
			zonesRef.current.map((z) => {
				if (z.id === hit.id) return { ...z, points: pts };
				if (z.kind !== 'zone' || z.points.some((p) => Math.hypot(p.x - added.x, p.y - added.y) <= eps)) return z;
				const n = nearestOnPath(added, z.points, true);
				if (n.d > eps || n.i < 0) return z;
				const next = z.points.slice();
				next.splice(n.i + 1, 0, { x: added.x, y: added.y });
				return { ...z, points: next };
			})
		);
		setSelectedZone(hit.id);
	};

	/**
	 * Topmost background image under a screen point, or null.
	 *
	 * `mode: 'menu'` applies the locked rule: a locked image is a backdrop, so only
	 * its EDGE answers (its interior counts as empty space — right-click there gives
	 * the global menu and a drag pans the camera). Unlocked images answer anywhere.
	 */
	const hitImage = (sx: number, sy: number, mode: 'any' | 'menu' = 'any'): MapImage | null => {
		const w = toWorld(sx, sy);
		const band = IMAGE_EDGE_PX / cameraRef.current.k;
		const list = activeImages();
		for (let i = list.length - 1; i >= 0; i--) {
			const im = list[i];
			if (w.x < im.x || w.x > im.x + im.w || w.y < im.y || w.y > im.y + im.h) continue;
			if (mode === 'menu' && im.locked) {
				const onEdge =
					w.x - im.x <= band ||
					im.x + im.w - w.x <= band ||
					w.y - im.y <= band ||
					im.y + im.h - w.y <= band;
				if (!onEdge) continue;
			}
			return im;
		}
		return null;
	};

	/** Topmost zone under a screen point (inside or near its outline). */
	const hitZone = (sx: number, sy: number): MapZone | null => {
		const w = toWorld(sx, sy);
		const k = cameraRef.current.k;
		for (let i = zonesRef.current.length - 1; i >= 0; i--) {
			const z = zonesRef.current[i];
			if (z.kind === 'road') {
				const line = roadCenterline(z);
				if (!line) continue;
				const d = distToPolyline(w.x, w.y, line);
				if (d <= z.width / 2 || d * k <= 6) return z;
				continue;
			}
			// A folded zone is just its node — its invisible area doesn't catch presses.
			if (squishOf(z) >= 0.995) continue;
			if (z.parentZone) {
				const parent = parentOf(z);
				if (!parent || pinAlpha(parent) < 0.5) continue;
			}
			if (pointInPolygon(w.x, w.y, z.points) || distToPolygon(w.x, w.y, z.points) * k <= 6) {
				return z;
			}
		}
		return null;
	};

	/** Adds a newly drawn zone and opens its menu right away so its location
	 *  can be set. */
	const addZoneWithMenu = (zone: MapZone) => {
		snapshot();
		const sub = subZoneFor.current;
		subZoneFor.current = null;
		if (sub) {
			// The sublocation's pin becomes this sub-zone, and the nodes of its own
			// sublocations move inside it.
			const subRec = project ? plugin.indexer.resolve(sub.loc, project.loomPath) : null;
			const inside = (loc: string): boolean => {
				const rec = project ? plugin.indexer.resolve(loc, project.loomPath) : null;
				return !!rec && !!subRec && plugin.indexer.locationAncestors(rec).some((a) => a.path === subRec.path);
			};
			const parent = zonesRef.current.find((z) => z.id === sub.zoneId);
			const moved = (parent?.subPins ?? []).filter((sp) => inside(sp.loc));
			zone = {
				...zone,
				parentZone: sub.zoneId,
				location: sub.loc,
				subPins: moved.map((sp) => ({ ...sp, ...clampToPolygon(sp, zone.points) })),
			};
			commit([
				...zonesRef.current.map((z) =>
					z.id === sub.zoneId
						? { ...z, subPins: z.subPins.filter((sp) => sp.loc !== sub.loc && !inside(sp.loc)) }
						: z
				),
				zone,
			]);
		} else commit([...zonesRef.current, zone]);
		const ctr = centroid(zone.points);
		menuWorld.current = ctr;
		setSelectedZone(zone.id);
		// Above the shape: over its centre the bar would cover a small one's
		// corner handles.
		setMenu({ kind: 'zone', id: zone.id, wx: ctr.x, wy: Math.min(...zone.points.map((p) => p.y)) });
	};
	const finishDraft = () => {
		if (draft.length < 3) return;
		const zone = newZone(
			'zone',
			draft.map((p) => ({ ...p })),
			plugin.settings.mapsColor
		);
		addZoneWithMenu(zone);
		setDraft([]);
		setCursor(null);
		setTool('select');
	};
	/** Creates a road connecting two locations, with the drawn waypoints between. */
	const finishRoad = (startLoc: string | null, endLoc: string | null, waypoints: { x: number; y: number }[]) => {
		const road = newZone(
			'road',
			waypoints.map((p) => ({ ...p })),
			plugin.settings.mapsColor,
			{ startLoc, endLoc, width: defaultRoadWidth(startLoc, endLoc) }
		);
		snapshot();
		commit([...zonesRef.current, road]);
		setRoadDraft(null);
		setDraft([]);
		setCursor(null);
		setTool('select');
		setSelectedZone(road.id);
	};
	const cancelDraft = () => {
		subZoneFor.current = null;
		setRoadDraft(null);
		setDraft([]);
		setCursor(null);
	};
	/** Creates an axis-aligned rectangle zone from two opposite corners. */
	const finishRect = (a: { x: number; y: number }, b: { x: number; y: number }) => {
		setTool('select');
		const { x0, y0, x1, y1 } = boxOf(a, b);
		const k = cameraRef.current.k;
		// Ignore a tiny drag (effectively a click).
		if ((x1 - x0) * k < 6 || (y1 - y0) * k < 6) return;
		const zone = newZone(
			'zone',
			[
				{ x: x0, y: y0 },
				{ x: x1, y: y0 },
				{ x: x1, y: y1 },
				{ x: x0, y: y1 },
			].map(clampSub),
			plugin.settings.mapsColor
		);
		addZoneWithMenu(zone);
	};
	/** Selects every (unlocked) zone vertex inside the marquee box. */
	const selectVertsInBox = (a: { x: number; y: number }, b: { x: number; y: number }) => {
		const { x0, y0, x1, y1 } = boxOf(a, b);
		const sel = new Set<string>();
		for (const z of zonesRef.current) {
			if (z.locked) continue;
			z.points.forEach((p, i) => {
				if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) sel.add(`${z.id}:${i}`);
			});
		}
		setSelectedVerts(sel);
		const zoneIds = new Set([...sel].map((key) => key.split(':')[0]));
		if (zoneIds.size === 1) setSelectedZone([...zoneIds][0]);
	};

	// --- Roads connect two locations -----------------------------------------
	/** The polygon zone on this map associated with a location link target. */
	const zoneForLoc = (locLp: string | null | undefined): MapZone | null =>
		locLp ? zonesRef.current.find((z) => z.kind === 'zone' && z.location === locLp) ?? null : null;
	/** The location zone a dragged path end attaches to at a world point: the
	 *  topmost drawn one it's inside of, or within 12px of the outline of. */
	const attachZoneAt = (p: Pt): MapZone | null => {
		const k = cameraRef.current.k;
		for (let i = zonesRef.current.length - 1; i >= 0; i--) {
			const c = zonesRef.current[i];
			if (c.kind !== 'zone' || !c.location || squishOf(c) >= 0.995) continue;
			if (pointInPolygon(p.x, p.y, c.points) || distToPolygon(p.x, p.y, c.points) * k <= 12) return c;
		}
		return null;
	};
	/** The location zone a path end snaps to at a screen point, if any. */
	const snapZone = (sx: number, sy: number): MapZone | null => attachZoneAt(toWorld(sx, sy));
	/** A new road's width: half the radius of the smaller place it connects, so it
	 *  reads as a road beside them on a map of any size; with neither end placed,
	 *  24 px on screen at the current zoom. */
	const defaultRoadWidth = (startLoc?: string | null, endLoc?: string | null): number => {
		const radii = [zoneForLoc(startLoc), zoneForLoc(endLoc)]
			.map((z) => (z ? polygonRadius(z.points) : 0))
			.filter((r) => r > 0);
		return radii.length ? Math.min(...radii) / 2 : 24 / cameraRef.current.k;
	};
	/** The top (main) location's zone — a sublocation folds into its main
	 *  location, so roads anchor there. Falls back to the location's own zone when
	 *  its main isn't placed on this map. */
	const mainLocZone = (locLp: string | null | undefined): MapZone | null => {
		if (!locLp || !project) return zoneForLoc(locLp);
		const loc = plugin.indexer.resolve(locLp, project.loomPath);
		const top = loc ? ([loc, ...plugin.indexer.locationAncestors(loc)].pop() ?? loc) : null;
		return (top ? zoneForLoc(linkTargetOf(top)) : null) ?? zoneForLoc(locLp);
	};
	/** The road as rendered. A road is its own editable zone — `points` is the
	 *  full centerline. Its two ends only drive the VISUAL: while the end zone is
	 *  drawn the first/last segment is clipped to its edge (so the road doesn't
	 *  overlap the zone); as that zone folds the end slides to the main-location
	 *  node. Null when the road has fewer than 2 points. */
	const roadCenterline = (road: MapZone): { x: number; y: number }[] | null => {
		const pts = road.points;
		if (pts.length < 2) return null;
		const last = pts.length - 1;
		const sZone = zoneForLoc(road.startLoc);
		const eZone = zoneForLoc(road.endLoc);
		// An end still inside its zone is clipped to the outline; one already on it
		// (or outside) stays put.
		// An end strictly inside its zone (a path drawn before ends sat on the
		// outline) is clipped to it; one on the outline or outside stays put.
		const inside = (p: Pt, z: MapZone) => pointInPolygon(p.x, p.y, z.points) && distToPolygon(p.x, p.y, z.points) > 1e-6;
		const sReg = sZone && inside(pts[0], sZone) ? boundaryExit(pts[0], pts[1], sZone.points) : pts[0];
		const eReg = eZone && inside(pts[last], eZone) ? boundaryExit(pts[last], pts[last - 1], eZone.points) : pts[last];
		const sTop = mainLocZone(road.startLoc);
		const eTop = mainLocZone(road.endLoc);
		const sMain = sTop ? nodeOf(sTop) : pts[0];
		const eMain = eTop ? nodeOf(eTop) : pts[last];
		const lerp = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({
			x: a.x + (b.x - a.x) * t,
			y: a.y + (b.y - a.y) * t,
		});
		return [
			lerp(sReg, sMain, endSquish(road.startLoc)),
			...pts.slice(1, -1).map((p) => ({ ...p })),
			lerp(eReg, eMain, endSquish(road.endLoc)),
		];
	};

	usePageKeys(view, (e) => {
		// Undo / redo (map-local).
		// By physical key (`code`), so undo works whatever the keyboard layout —
		// with a Russian layout, Ctrl+Z reports `key` 'я'.
		if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
			e.preventDefault();
			if (e.shiftKey) redo();
			else undo();
			return;
		}
		if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
			e.preventDefault();
			redo();
			return;
		}
		if ((e.key === 'Delete' || e.key === 'Backspace') && draft.length === 0 && !roadDraft) {
			if (selectedLabel) {
				snapshot();
				putLabels(activeLabels().filter((l) => l.id !== selectedLabel));
				setSelectedLabel(null);
				setMenu(null);
				return;
			}
			if (selectedZone) {
				deleteZone(selectedZone);
				return;
			}
			if (selectedImageObj) {
				snapshot();
				setSelectedImage(null);
				putImages(activeImages().filter((im) => im.id !== selectedImageObj.id));
				return;
			}
		}
		if (e.key === 'Enter' && roadDraft && draft.length >= 2) {
			finishRoad(roadDraft.startLoc, null, draft);
			return;
		}
		if (e.key !== 'Escape') return;
		if (roadDraft || draft.length > 0) cancelDraft();
		else if (subGraph) closeFocus();
		else if (menu) setMenu(null);
		else if (selectedVertsRef.current.size > 0) setSelectedVerts(new Set());
		else if (selectedNode) setSelectedNode(null);
		else if (selectedZone) setSelectedZone(null);
		else if (selectedImage) setSelectedImage(null);
		else if (selectedLabel) setSelectedLabel(null);
		else if (tool !== 'select') setTool('select');
	});

	// --- Zone / node actions -------------------------------------------------
	const deleteZone = (id: string) => {
		snapshot();
		const family = zoneFamily(zonesRef.current, id);
		commit(zonesRef.current.filter((z) => !family.has(z)));
		setMenu(null);
		setSelectedZone(null);
	};
	/** Sets/changes a zone's location, keeping an existing node or dropping a new
	 *  one at the menu-open point. */
	const pickLocation = (zone: MapZone, target: string) => {
		// A newly associated location's node lands at the shape's balance center
		// (the middle of a road); an existing node stays put.
		const raw = zone.node ?? zoneCenter(zone);
		updateZone(zone.id, { location: target, node: clampToZone(raw, zone) });
	};
	const locationOptions = useMemo(
		() =>
			plugin.indexer
				.getAll('location', project?.root)
				// Zones associate a MAIN location only — sublocations live inside their
				// parent's zone as nodes, never as their own zone.
				.filter((r) => r.parentLocation === null)
				.map((r) => ({ value: linkTargetOf(r), label: recordLabel(r, project) }))
				.sort((a, b) => a.label.localeCompare(b.label)),
		[plugin, project, indexVersion]
	);
	// Locations already placed on this map — the location picker won't re-offer
	// them (a location gets one zone per map).
	const usedLocations = useMemo(
		() => new Set(zones.filter((z) => z.location).map((z) => z.location as string)),
		[zones]
	);
	// Region wraps (shown as their places fold): each region's placed locations' ZONES are
	// clustered by proximity, and each cluster gets its own padded convex hull
	// around the actual zone areas (not the collapsed nodes) — so a region wraps
	// the land its locations occupy, and far-apart members wrap separately.
	const regionClusters = useMemo(() => {
		if (!project) return [] as { region: EntityRecord; zones: MapZone[] }[];
		const byRegion = new Map<string, { region: EntityRecord; zones: MapZone[] }>();
		for (const z of zones) {
			if (!z.location) continue;
			const loc = plugin.indexer.resolve(z.location, project.loomPath);
			if (loc?.type !== 'location' || !loc.region) continue;
			const region = plugin.indexer.resolve(loc.region, loc.path);
			if (region?.type !== 'region') continue;
			if (!byRegion.has(region.path)) byRegion.set(region.path, { region, zones: [] });
			byRegion.get(region.path)?.zones.push(z);
		}
		// Two zones share a wrap when the gap between their edges is no wider
		// than the two of them together (their radii summed) — neighbours join
		// whatever their size, far lands wrap separately.
		const near = (a: MapZone, b: MapZone) =>
			zoneGap(a, b) <= (zoneRadii.get(a.id) ?? 0) + (zoneRadii.get(b.id) ?? 0);
		const out: { region: EntityRecord; zones: MapZone[] }[] = [];
		for (const { region, zones: rzones } of byRegion.values()) {
			// Cluster the region's zones (union-find).
			const parent = rzones.map((_, i) => i);
			const find = (i: number): number => {
				while (parent[i] !== i) {
					parent[i] = parent[parent[i]];
					i = parent[i];
				}
				return i;
			};
			for (let i = 0; i < rzones.length; i++) {
				for (let j = i + 1; j < rzones.length; j++) {
					if (near(rzones[i], rzones[j])) parent[find(i)] = find(j);
				}
			}
			const groups = new Map<number, MapZone[]>();
			rzones.forEach((z, i) => {
				const r = find(i);
				if (!groups.has(r)) groups.set(r, []);
				groups.get(r)?.push(z);
			});
			// The hull wraps every vertex of the cluster's zones (their real areas).
			for (const clusterZones of groups.values()) {
				out.push({ region, zones: clusterZones });
			}
		}
		return out;
	}, [zones, zoneRadii, project, plugin, indexVersion]);

	// --- Region hull morph ---------------------------------------------------
	// The raw hull recomputes from live positions every frame, so a cluster split
	// (a location dragged far enough to break off) makes the border snap. We keep a
	// per-cluster DISPLAY ring that eases toward the freshly computed target ring;
	// on a split the surviving cluster's border retracts smoothly while a new border
	// grows out of the split-off location's centroid ("rip out + hug back").
	const HULL_N = 48;
	const hullState = useRef<Map<string, { display: Pt[]; region: EntityRecord; alpha: number }>>(new Map());
	const hullTargets = useRef<Map<string, { ring: Pt[]; centroid: Pt; region: EntityRecord }>>(new Map());
	// Recompute targets + match this frame's clusters to existing display rings by
	// nearest centroid (so a moving cluster keeps its key and morphs rather than
	// snapping). New clusters grow from their centroid when the region already had
	// clusters (a split); a region seen for the first time appears at final shape.
	useMemo(() => {
		const perRegion = new Map<string, { region: EntityRecord; centroid: Pt; ring: Pt[]; weight: number }[]>();
		for (const { region, zones: cz } of regionClusters) {
			const vertices = cz.flatMap((z) => z.points);
			const uh = convexHull(vertices);
			const base = uh.length >= 3 ? uh : regionHull(vertices, NODE_SIZE_PRESETS.regular);
			if (base.length < 3) continue;
			const ring = resampleRing(base, HULL_N);
			const list = perRegion.get(region.path) ?? [];
			list.push({ region, centroid: centroid(ring), ring, weight: vertices.length });
			perRegion.set(region.path, list);
		}
		const targets = new Map<string, { ring: Pt[]; centroid: Pt; region: EntityRecord }>();
		const st = hullState.current;
		for (const [regionPath, clustersRaw] of perRegion) {
			const prevKeys = [...st.keys()].filter((k) => k.startsWith(regionPath + SEP));
			const hadPrev = prevKeys.length > 0;
			const used = new Set<string>();
			// Biggest cluster claims its nearest prior key first, so on a split the
			// surviving cluster keeps the border and the split-off piece grows a new one.
			const clusters = clustersRaw.slice().sort((a, b) => b.weight - a.weight);
			for (const cl of clusters) {
				let best: string | null = null;
				let bestD = Infinity;
				for (const pk of prevKeys) {
					if (used.has(pk)) continue;
					const pc = centroid(st.get(pk)!.display);
					const d = Math.hypot(pc.x - cl.centroid.x, pc.y - cl.centroid.y);
					if (d < bestD) {
						bestD = d;
						best = pk;
					}
				}
				let key: string;
				if (best) {
					key = best;
					used.add(best);
					st.get(key)!.region = cl.region;
				} else {
					key = `${regionPath}${SEP}${Math.round(cl.centroid.x)},${Math.round(cl.centroid.y)}`;
					if (!st.has(key))
						st.set(key, {
							display: hadPrev ? cl.ring.map(() => ({ ...cl.centroid })) : cl.ring.map((p) => ({ ...p })),
							region: cl.region,
							alpha: hadPrev ? 0 : 1,
						});
				}
				targets.set(key, cl);
			}
		}
		hullTargets.current = targets;
		return targets;
	}, [regionClusters]);
	// A region's wrap fades in as its places fold — the mean squish of its zones.
	const regionSquish = new Map<string, number>();
	{
		const sums = new Map<string, { sum: number; n: number }>();
		for (const c of regionClusters) {
			const acc = sums.get(c.region.path) ?? { sum: 0, n: 0 };
			for (const z of c.zones) {
				acc.sum += squishOf(z);
				acc.n++;
			}
			sums.set(c.region.path, acc);
		}
		for (const [path, { sum, n }] of sums) regionSquish.set(path, n ? sum / n : 0);
	}
	const anyFolded = [...regionSquish.values()].some((v) => v > 0.02);
	// Ease display rings toward their targets each frame while any wrap shows; drop
	// vanished clusters after they shrink into their centroid.
	useEffect(() => {
		if (!anyFolded) return;
		let raf = 0;
		const step = () => {
			const st = hullState.current;
			const targets = hullTargets.current;
			let changed = false;
			for (const [key, s] of st) {
				const tgt = targets.get(key);
				if (tgt) {
					if (s.alpha < 0.999) {
						s.alpha += (1 - s.alpha) * 0.3;
						changed = true;
					}
					for (let i = 0; i < s.display.length && i < tgt.ring.length; i++) {
						const dx = tgt.ring[i].x - s.display[i].x;
						const dy = tgt.ring[i].y - s.display[i].y;
						if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
							s.display[i] = { x: s.display[i].x + dx * 0.22, y: s.display[i].y + dy * 0.22 };
							changed = true;
						}
					}
				} else {
					// Vanished cluster (merged/removed): fade out while collapsing toward
					// its centroid, then drop — so it shrinks away behind the node instead
					// of leaving a padded circle.
					const c = centroid(s.display);
					s.alpha += (0 - s.alpha) * 0.2;
					for (let i = 0; i < s.display.length; i++) {
						const dx = c.x - s.display[i].x;
						const dy = c.y - s.display[i].y;
						s.display[i] = { x: s.display[i].x + dx * 0.3, y: s.display[i].y + dy * 0.3 };
					}
					changed = true;
					if (s.alpha < 0.03) st.delete(key);
				}
			}
			if (changed) forceTick((x) => x + 1);
			raf = window.requestAnimationFrame(step);
		};
		raf = window.requestAnimationFrame(step);
		return () => window.cancelAnimationFrame(raf);
	}, [anyFolded]);

	const openLocation = (target: string | null, newTab = false) => {
		if (!target) return;
		const rec = plugin.indexer.resolve(target, project?.loomPath ?? '');
		if (rec) view.openEntity(rec.path, newTab);
	};
	// --- Doors (portal links from a zone to another map page) ----------------
	const mapPageOptions = useMemo(
		() =>
			pages
				.filter((p) => p.id !== activeId)
				.map((p) => ({ value: p.id, label: p.name || t('view.map.untitledMap') }))
				.sort((a, b) => a.label.localeCompare(b.label)),
		[pages, activeId]
	);
	const pageName = (id: string): string => pages.find((p) => p.id === id)?.name || t('view.map.untitledMap');
	/** Where the `count`-th new pin goes: offset diagonally from the zone's
	 *  centre (a fifth of its radius per pin) so several don't fully overlap. */
	const nextPinPos = (zone: MapZone, count: number) => {
		const base = zoneCenter(zone);
		const off = 0.2 * count * (zoneRadiiRef.current.get(zone.id) ?? 0);
		return clampPin({ x: base.x + off, y: base.y + off }, zone);
	};
	/** A marker's spot in `zone` — inside it and clear of its sub-zones, which
	 *  are other places (their own markers live in them). Clear means a real
	 *  distance (`PIN_CLEAR` of the zone's radius) from a sub-zone, so a sliver
	 *  where a sub-zone's edge runs along the zone's own outline never counts.
	 *  A spot that isn't clear moves to the nearest one just outside a
	 *  sub-zone edge that's still inside the zone; with none, it stays put. */
	const clampPin = (p: Pt, zone: MapZone): Pt => {
		const subs = zonesRef.current.filter((z) => z.parentZone === zone.id && z.kind === 'zone');
		const margin = PIN_CLEAR * (zoneRadiiRef.current.get(zone.id) ?? 0);
		const clear = (q: Pt) =>
			subs.every((c) => !pointInPolygon(q.x, q.y, c.points) && distToPolygon(q.x, q.y, c.points) >= margin * 0.9);
		const start = clampToZone(p, zone);
		if (clear(start)) return start;
		const inZone = (q: Pt) =>
			zone.kind === 'road' ? distToPolyline(q.x, q.y, zone.points) <= zone.width / 2 : pointInPolygon(q.x, q.y, zone.points);
		let best: Pt | null = null;
		let bestD = Infinity;
		for (const c of subs) {
			for (let i = 0; i < c.points.length; i++) {
				const a = c.points[i];
				const b = c.points[(i + 1) % c.points.length];
				const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
				// The edge's normal, turned to point out of the sub-zone.
				let nx = -(b.y - a.y) / len;
				let ny = (b.x - a.x) / len;
				const mx = (a.x + b.x) / 2;
				const my = (a.y + b.y) / 2;
				if (pointInPolygon(mx + nx * margin * 0.1, my + ny * margin * 0.1, c.points)) {
					nx = -nx;
					ny = -ny;
				}
				const s0 = nearestOnSegment(start, a, b);
				const q = { x: s0.x + nx * margin, y: s0.y + ny * margin };
				if (!inZone(q) || !clear(q)) continue;
				const d = Math.hypot(q.x - start.x, q.y - start.y);
				if (d < bestD) {
					best = q;
					bestD = d;
				}
			}
		}
		return best ?? start;
	};
	/** Whether `p` is crowding one of `zone`'s sub-zones (inside or nearly). */
	const crowdsSubZone = (p: Pt, zone: MapZone): boolean => {
		const margin = PIN_CLEAR * (zoneRadiiRef.current.get(zone.id) ?? 0);
		return zonesRef.current.some(
			(c) =>
				c.parentZone === zone.id &&
				c.kind === 'zone' &&
				(pointInPolygon(p.x, p.y, c.points) || distToPolygon(p.x, p.y, c.points) < margin * 0.5)
		);
	};
	// However a zone's markers ended up outside it or crowding one of its
	// sub-zones (a sub-zone drawn, moved or reshaped over them, the zone's own
	// outline edited, an older map), they're moved back to a clear spot.
	useEffect(() => {
		let changed = false;
		const next = zones.map((z) => {
			if (z.kind !== 'zone') return z;
			const fix = <T extends Pt>(arr: T[]): T[] => {
				let moved = false;
				const out = arr.map((p) => {
					const outside = !pointInPolygon(p.x, p.y, z.points) && distToPolygon(p.x, p.y, z.points) > 1e-6;
					if (!outside && !crowdsSubZone(p, z)) return p;
					const q = clampPin(p, z);
					if (crowdsSubZone(q, z) || Math.hypot(q.x - p.x, q.y - p.y) < 1e-9) return p;
					moved = true;
					return { ...p, x: q.x, y: q.y };
				});
				return moved ? out : arr;
			};
			const doors = fix(z.doors);
			const itemPins = fix(z.itemPins);
			const subPins = fix(z.subPins);
			if (doors === z.doors && itemPins === z.itemPins && subPins === z.subPins) return z;
			changed = true;
			return { ...z, doors, itemPins, subPins };
		});
		if (!changed) return;
		zonesRef.current = next;
		setZones(next);
		saveLater(next);
	}, [zones]);
	const addDoor = (zone: MapZone, pageId: string) => {
		snapshot();
		const pos = nextPinPos(zone, zone.doors.length);
		updateZone(zone.id, { doors: [...zone.doors, { page: pageId, x: pos.x, y: pos.y }] });
	};
	/** Toggle a door to a page: add one at an offset if absent, remove it if present. */
	const toggleDoor = (zone: MapZone, pageId: string) => {
		if (zone.doors.some((d) => d.page === pageId)) {
			snapshot();
			updateZone(zone.id, { doors: zone.doors.filter((d) => d.page !== pageId) });
			return;
		}
		addDoor(zone, pageId);
	};
	/** Places (or repositions) a door at a precise point in the zone
	 *  (drag-and-drop drop) — a zone holds at most one door per page. */
	const placeDoorPin = (zone: MapZone, pageId: string, pos: { x: number; y: number }) => {
		snapshot();
		const clamped = clampPin(pos, zone);
		const idx = zone.doors.findIndex((d) => d.page === pageId);
		updateZone(zone.id, {
			doors:
				idx >= 0
					? zone.doors.map((d, i) => (i === idx ? { ...d, x: clamped.x, y: clamped.y } : d))
					: [...zone.doors, { page: pageId, x: clamped.x, y: clamped.y }],
		});
	};
	/** The zone a pin drag would drop into: the menu's own zone, or — for a
	 *  page dragged from the maps drawer — whichever zone is under the cursor. */
	const pinDragZone = (sx: number, sy: number): MapZone | null =>
		pinDrag?.zoneId ? (zonesRef.current.find((z) => z.id === pinDrag.zoneId) ?? null) : hitZone(sx, sy);
	// --- Item pins (item markers dropped inside a zone) ----------------------
	const itemOptions = useMemo(
		() =>
			plugin.indexer
				.getAll('item', project?.root)
				.filter((r) => r.itemOrigin === null)
				.map((r) => ({ value: linkTargetOf(r), label: r.name }))
				.sort((a, b) => a.label.localeCompare(b.label)),
		[plugin, project, indexVersion]
	);
	/** A pin target's display name (item or sublocation), else the raw target. */
	const targetName = (target: string): string => {
		const rec = plugin.indexer.resolve(target, project?.loomPath ?? '');
		return rec ? rec.name : target;
	};
	const addItemPin = (zone: MapZone, itemTarget: string) => {
		snapshot();
		const pos = nextPinPos(zone, zone.itemPins.length);
		updateZone(zone.id, { itemPins: [...zone.itemPins, { item: itemTarget, x: pos.x, y: pos.y }] });
	};
	const removeItemPin = (zone: MapZone, index: number) => {
		snapshot();
		updateZone(zone.id, { itemPins: zone.itemPins.filter((_, i) => i !== index) });
	};
	/** Toggle an item's pin: add at an offset if absent, remove if present. */
	const toggleItemPin = (zone: MapZone, itemTarget: string) => {
		const idx = zone.itemPins.findIndex((p) => p.item === itemTarget);
		if (idx >= 0) {
			removeItemPin(zone, idx);
			return;
		}
		addItemPin(zone, itemTarget);
	};
	/** Places (or repositions) an item pin at a precise point in the zone. */
	const placeItemPin = (zone: MapZone, itemTarget: string, pos: { x: number; y: number }) => {
		snapshot();
		const clamped = clampPin(pos, zone);
		const idx = zone.itemPins.findIndex((p) => p.item === itemTarget);
		if (idx >= 0) {
			updateZone(zone.id, {
				itemPins: zone.itemPins.map((p, i) => (i === idx ? { ...p, x: clamped.x, y: clamped.y } : p)),
			});
		} else {
			updateZone(zone.id, { itemPins: [...zone.itemPins, { item: itemTarget, x: clamped.x, y: clamped.y }] });
		}
	};
	/** An item pin's or sublocation node's radius in size units — the zone's
	 *  node size one step down, unless the pin carries its own `size`. */
	const markerRadius = (zone: MapZone, size?: NodeSizePreset): number =>
		size
			? NODE_SIZE_PRESETS[size]
			: Math.max(MIN_SUB_NODE_SIZE, NODE_SIZE_PRESETS[rootZoneOf(zone).nodeSize] * SUB_NODE_SCALE);
	/** Opens the entity a pin targets (item or sublocation). */
	const openTarget = (target: string) => {
		const rec = plugin.indexer.resolve(target, project?.loomPath ?? '');
		if (rec) view.openEntity(rec.path);
	};
	// --- Sublocation nodes (a zone's location's sublocations, shown inside) ----
	const sublocationsOf = (zone: MapZone): EntityRecord[] => {
		if (!zone.location || !project) return [];
		const loc = plugin.indexer.resolve(zone.location, project.loomPath);
		if (loc?.type !== 'location') return [];
		// All DESCENDANTS (sublocations, and their sublocations, …).
		const isDescendant = (l: EntityRecord): boolean =>
			plugin.indexer.locationAncestors(l).some((p) => p.path === loc.path);
		return plugin.indexer
			.getAll('location', project.root)
			.filter(isDescendant)
			.sort((a, b) => recordLabel(a, project).localeCompare(recordLabel(b, project)));
	};
	/** The top zone a sub-zone is drawn in (itself when it isn't one). */
	const rootZoneOf = (z: MapZone): MapZone => {
		let cur = z;
		for (let guard = 0; guard < 32; guard++) {
			const parent = parentOf(cur);
			if (!parent) break;
			cur = parent;
		}
		return cur;
	};
	/** The whole family a zone belongs to: its top zone and all sub-zones in it. */
	const wholeFamily = (z: MapZone): MapZone[] => [...zoneFamily(zonesRef.current, rootZoneOf(z).id)];
	/** Where sublocation `loc`'s node goes in `zone`'s family: inside the
	 *  innermost sub-zone drawn for one of its parent locations, else the top
	 *  zone. */
	const pinHome = (zone: MapZone, loc: string): MapZone => {
		const root = rootZoneOf(zone);
		const rec = project ? plugin.indexer.resolve(loc, project.loomPath) : null;
		if (!rec || !project) return root;
		const ancestors = new Set(plugin.indexer.locationAncestors(rec).map((a) => a.path));
		let home = root;
		for (let guard = 0; guard < 32; guard++) {
			const next = zonesRef.current.find(
				(z) =>
					z.parentZone === home.id &&
					!!z.location &&
					ancestors.has(plugin.indexer.resolve(z.location, project.loomPath)?.path ?? '')
			);
			if (!next) break;
			home = next;
		}
		return home;
	};
	/** Every sublocation shown as a node anywhere in `zone`'s family — what its
	 *  sublocation checklist shows as ticked. */
	const familySubPins = (zone: MapZone): Set<string> =>
		new Set(wholeFamily(zone).flatMap((z) => z.subPins.map((sp) => sp.loc)));
	/** `zones` with `loc`'s node removed from every zone of `family`. */
	const withoutSubPin = (zones: MapZone[], family: Set<string>, loc: string): MapZone[] =>
		zones.map((z) =>
			family.has(z.id) && z.subPins.some((sp) => sp.loc === loc)
				? { ...z, subPins: z.subPins.filter((sp) => sp.loc !== loc) }
				: z
		);
	const toggleSubPin = (zone: MapZone, locTarget: string) => {
		snapshot();
		const family = new Set(wholeFamily(zone).map((z) => z.id));
		if (familySubPins(zone).has(locTarget)) {
			commit(withoutSubPin(zonesRef.current, family, locTarget));
			return;
		}
		const home = pinHome(zone, locTarget);
		const pos = nextPinPos(home, home.subPins.length);
		commit(
			zonesRef.current.map((z) =>
				z.id === home.id ? { ...z, subPins: [...z.subPins, { loc: locTarget, x: pos.x, y: pos.y }] } : z
			)
		);
	};
	/** Places (or repositions) a sublocation node at a precise point — in the
	 *  sub-zone it belongs in when one is drawn, wherever it was dropped. */
	const placeSubPin = (zone: MapZone, loc: string, pos: { x: number; y: number }) => {
		snapshot();
		const home = pinHome(zone, loc);
		const clamped = clampPin(pos, home);
		const family = new Set(wholeFamily(zone).map((z) => z.id));
		const kept = home.subPins.find((sp) => sp.loc === loc);
		commit(
			withoutSubPin(zonesRef.current, family, loc).map((z) =>
				z.id === home.id ? { ...z, subPins: [...z.subPins, { ...kept, loc, x: clamped.x, y: clamped.y }] } : z
			)
		);
	};
	/** Right-click menu for ONE marker inside a zone (door, item or
	 *  sublocation) — node size is per marker: an item's or sublocation's own
	 *  `size` overrides the zone-derived default, and "Default size" drops back
	 *  to it; a door is just small unless resized. Also opens or removes that
	 *  marker. */
	const openPinMenu = (e: ReactMouseEvent, zone: MapZone, kind: PinKind, index: number) => {
		const key = PIN_LIST[kind];
		const pins: { x: number; y: number; size?: NodeSizePreset }[] = zone[key];
		const pin = pins[index];
		if (!pin) return;
		const current = kind === 'door' ? (pin.size ?? DOOR_SIZE) : pin.size;
		const setPins = (next: typeof pins) => {
			snapshot();
			updateZone(zone.id, { [key]: next });
		};
		const m = new ObsidianMenu();
		if (kind === 'door') {
			// A door's only other look: a dungeon entrance.
			const dungeon = zone.doors[index].dungeon === true;
			m.addItem((i) =>
				i
					.setTitle(t(dungeon ? 'view.map.pinMenu.iconToDoor' : 'view.map.pinMenu.iconToDungeon'))
					.setIcon(dungeon ? 'door-open' : 'tabler-building-tunnel')
					.onClick(() =>
						setPins(pins.map((p, j) => (j === index ? { ...p, dungeon: dungeon ? undefined : true } : p)))
					)
			);
			m.addSeparator();
		}
		if (kind === 'subpin') {
			m.addItem((i) =>
				i
					.setTitle(t('view.map.pinMenu.changeIcon'))
					.setIcon('shapes')
					.onClick(() =>
						new IconPickerModal(plugin.app, zone.subPins[index].icon ?? null, (icon) =>
							setPins(pins.map((p, j) => (j === index ? { ...p, icon: icon ?? undefined } : p)))
						).open()
					)
			);
			m.addSeparator();
		}
		for (const [preset, label] of SIZE_OPTIONS) {
			m.addItem((i) =>
				i
					.setTitle(t('view.map.sizeLabel', { label: label() }))
					.setChecked(current === preset)
					.onClick(() => setPins(pins.map((p, j) => (j === index ? { ...p, size: preset } : p))))
			);
		}
		if (pin.size && kind !== 'door')
			m.addItem((i) =>
				i
					.setTitle(t('view.map.defaultSizeMenuItem'))
					.setIcon('rotate-ccw')
					.onClick(() => setPins(pins.map((p, j) => (j === index ? { ...p, size: undefined } : p))))
			);
		if (kind === 'subpin') {
			m.addSeparator();
			m.addItem((i) =>
				i
					.setTitle(t('view.map.pinMenu.turnIntoSubZone'))
					.setIcon('square-dashed')
					.onClick(() => {
						// Pick the shape, then draw it inside the zone; finishing the
						// drawing makes this sublocation that sub-zone.
						const loc = zone.subPins[index].loc;
						const shapes = new ObsidianMenu();
						for (const [tool, label, icon] of [
							['rect', t('view.map.tool.rectangle'), 'square'],
							['draw', t('view.map.tool.polygon'), 'loom-vector-polygon'],
						] as const)
							shapes.addItem((si) =>
								si
									.setTitle(label)
									.setIcon(icon)
									.onClick(() => {
										setMenu(null);
										setTool(tool);
										subZoneFor.current = { zoneId: zone.id, loc };
									})
							);
						shapes.showAtPosition({ x: e.clientX, y: e.clientY });
					})
			);
		}
		m.addSeparator();
		m.addItem((i) =>
			i
				.setTitle(t(PIN_OPEN_LABEL[kind]))
				.setIcon('square-arrow-out-up-right')
				.onClick(() => openPin(zone, kind, index))
		);
		m.addItem((i) =>
			i
				.setTitle(t('view.map.imageMenu.removeFromMap'))
				.setIcon('trash-2')
				.onClick(() => setPins(pins.filter((_, j) => j !== index)))
		);
		m.showAtPosition({ x: e.clientX, y: e.clientY });
	};
	/** Double-click / "Open": a door switches map page, an item or sublocation
	 *  opens its note. */
	const openPin = (zone: MapZone, kind: PinKind, index: number) => {
		if (kind === 'door') switchMap(zone.doors[index].page);
		else openTarget(kind === 'subpin' ? zone.subPins[index].loc : zone.itemPins[index].item);
	};
	/** One marker inside a zone: squishes with it, fades in once the zone is big
	 *  enough on screen (PINS_PX), drags within it, right-click menu, double-click
	 *  opens. Each kind draws its own `body` (the look stays per kind); the label
	 *  sits `labelGap` screen px below its radius `r` (labels are a constant
	 *  on-screen size, so neighbouring zones' text matches). */
	const renderPin = (
		z: MapZone,
		kind: PinKind,
		i: number,
		at: { x: number; y: number },
		r: number,
		o: { className: string; labelGap: number; fontSize: number; label: string; body: ReactNode }
	) => (
		<g
			key={`${kind}-${z.id}-${i}`}
			className={o.className}
			transform={squishProps(z).transform}
			opacity={pinAlpha(z)}
			onPointerDown={(e) => startPinDrag(e, z.id, kind, i)}
			{...fullNameTip(o.label, `${kind}-${z.id}-${i}`)}
			onContextMenu={(e) => {
				e.preventDefault();
				e.stopPropagation();
				openPinMenu(e, z, kind, i);
			}}
			onDoubleClick={(e) => {
				e.stopPropagation();
				openPin(z, kind, i);
			}}
		>
			{o.body}
			<text
				x={at.x}
				y={at.y + r * pinUnit(z) + o.labelGap / camera.k}
				textAnchor="middle"
				className="loom-map-node-label"
				style={{ fontSize: `${o.fontSize / camera.k}px`, ...tipFade(`${kind}-${z.id}-${i}`) }}
			>
				{clampLabel(o.label)}
			</text>
		</g>
	);
	/** Hovering a marker shows its whole name at once (a long one is cut short
	 *  on the map, `clampLabel`) — in our own tooltip (`nameTip`): Obsidian's
	 *  can't anchor to an SVG element (it calls `isShown()`, which it only adds
	 *  to HTML elements). Gone on a press, so it doesn't trail a drag, and back
	 *  on the release — at the marker's new spot after a drag — unless that
	 *  press opened the marker's menu, which it would cover. */
	const fullNameTip = (full: string, key: string) => {
		const show = (e: ReactPointerEvent<SVGGElement>) => {
			const r = e.currentTarget.getBoundingClientRect();
			setNameTip({ key, text: full, x: r.left + r.width / 2, y: r.bottom + 6, body: e.currentTarget.ownerDocument.body });
		};
		return {
			onPointerEnter: show,
			onPointerUp: (e: ReactPointerEvent<SVGGElement>) => {
				if (e.button === 0) show(e);
			},
			onPointerLeave: () => setNameTip(null),
			onPointerDownCapture: () => setNameTip(null),
		};
	};
	const locationName = (target: string | null): string => {
		if (!target) return '';
		const rec = plugin.indexer.resolve(target, project?.loomPath ?? '');
		return rec ? recordLabel(rec, project) : target;
	};
	/** Eases the camera from wherever it is to a target world point, keeping the
	 *  zoom — the search result glides into view instead of snapping, so the move
	 *  keeps the map's geography readable. */
	const flyTo = (wx: number, wy: number, dur = 420) => {
		const el = wrapRef.current;
		const w = el?.clientWidth ?? 900;
		const h = el?.clientHeight ?? 600;
		const from = cameraRef.current;
		const to = { k: from.k, tx: w / 2 - wx * from.k, ty: h / 2 - wy * from.k };
		if (Math.hypot(to.tx - from.tx, to.ty - from.ty) < 2) return;
		const start = performance.now();
		window.cancelAnimationFrame(camRaf.current);
		const step = (now: number) => {
			const frac = Math.min(1, (now - start) / dur);
			// Ease in-out: leaves and arrives calmly, travels fast in between.
			const e = frac < 0.5 ? 2 * frac * frac : 1 - Math.pow(-2 * frac + 2, 2) / 2;
			setCamera({
				k: from.k,
				tx: from.tx + (to.tx - from.tx) * e,
				ty: from.ty + (to.ty - from.ty) * e,
			});
			if (frac < 1) camRaf.current = window.requestAnimationFrame(step);
		};
		camRaf.current = window.requestAnimationFrame(step);
	};
	/** Flies to a zone/path (its node, or its centre if it has none) and selects it. */
	const goToZone = (z: MapZone) => {
		const pt = z.location ? nodeOf(z) : zoneCenter(z);
		flyTo(pt.x, pt.y);
		setSelectedLabel(null);
		setSelectedImage(null);
		setSelectedZone(z.id);
	};
	/** Flies to a free label and selects it. */
	const goToLabel = (lb: MapLabel) => {
		flyTo(lb.x, lb.y);
		setSelectedZone(null);
		setSelectedImage(null);
		setSelectedLabel(lb.id);
	};
	/** Eases the camera to frame everything on the page (zones, roads, images). */
	const fitAll = () => {
		const el = wrapRef.current;
		const w = el?.clientWidth ?? 900;
		const h = el?.clientHeight ?? 600;
		const to = fitCamera(zones, images, w, h);
		if (!to) return;
		const from = cameraRef.current;
		// World points at the view centre, before and after.
		const fc = { x: (w / 2 - from.tx) / from.k, y: (h / 2 - from.ty) / from.k };
		const tc = { x: (w / 2 - to.tx) / to.k, y: (h / 2 - to.ty) / to.k };
		const start = performance.now();
		window.cancelAnimationFrame(camRaf.current);
		const step = (now: number) => {
			const frac = Math.min(1, (now - start) / 420);
			const e = frac < 0.5 ? 2 * frac * frac : 1 - Math.pow(-2 * frac + 2, 2) / 2;
			// Zoom geometrically, centre linearly.
			const k = from.k * Math.pow(to.k / from.k, e);
			const wx = fc.x + (tc.x - fc.x) * e;
			const wy = fc.y + (tc.y - fc.y) * e;
			setCamera({ k, tx: w / 2 - wx * k, ty: h / 2 - wy * k });
			if (frac < 1) camRaf.current = window.requestAnimationFrame(step);
		};
		camRaf.current = window.requestAnimationFrame(step);
	};

	if (!project) {
		return (
			<ViewShell view={view} project={null} title={mapsLabel()}>
				{noProjectMessage()}
			</ViewShell>
		);
	}

	if (unreadable) {
		return (
			<ViewShell view={view} project={project} title={mapsLabel()}>
				<div className="loom-empty">{t('view.map.unreadable', { path: mapsFilePath(project) })}</div>
			</ViewShell>
		);
	}

	/** The middle of the view: where a label or a picture picked from the toolbar lands. */
	const viewMiddle = (): Pt => {
		const el = wrapRef.current;
		return toWorld((el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2);
	};
	const pickTool = (next: typeof tool) => {
		cancelDraft();
		setMenu(null);
		setTool(next);
	};
	const pickImage = (at: Pt) => {
		setMenu(null);
		new ImagePickerModal(
			plugin,
			importedImages,
			(f) => void placeImage(f, at),
			() => {
				pendingImageAt.current = at;
				fileInputRef.current?.click();
			}
		).open();
	};
	const bgInput = (
		<input
			type="color"
			className="loom-map-color loom-map-bg-color"
			aria-label={t('view.map.backgroundColor')}
			// A colour input needs a hex, so the theme default is read off
			// the canvas itself when the page has no colour of its own.
			value={pageBg ?? cssColorToHex(wrapRef.current ? getComputedStyle(wrapRef.current).backgroundColor : '')}
			onChange={(e) => putActive({ bg: e.target.value })}
		/>
	);
	const bgReset = (
		<IconButton
			icon="rotate-ccw"
			label={t('view.map.resetBackgroundColor')}
			disabled={!pageBg}
			onClick={() => putActive({ bg: null })}
		/>
	);
	const drawTools = [
		['rect', t('view.map.tool.rectangle'), 'square'],
		['draw', t('view.map.tool.polygon'), 'loom-vector-polygon'],
		['road', t('view.map.tool.road'), 'route'],
	] as const;
	const menuRow = (icon: string, title: string, onClick: () => void) => (
		<button key={title} className="loom-map-menu-row" onClick={onClick}>
			<Icon name={icon} />
			<span>{title}</span>
		</button>
	);

	const menuZone = menu?.kind === 'zone' ? zones.find((z) => z.id === menu.id) ?? null : null;
	// Screen anchor for the open menu: zone menus track a world point (so they
	// follow the zone when moved), the empty menu is a fixed screen point.
	const menuLabel = menu?.kind === 'label' ? labels.find((l) => l.id === menu.id) ?? null : null;
	const menuPos =
		menu?.kind === 'zone'
			? screenOf(menu.wx, menu.wy)
			: menu?.kind === 'empty'
				? { x: menu.sx, y: menu.sy }
				: menuLabel
					? screenOf(menuLabel.x, menuLabel.y - menuLabel.size / 2)
					: null;
	/** The "⋯" beside whatever is selected: what its right-click menu has. It
	 *  stands at the top-right corner, and only while that is in view. */
	const more = ((): { x: number; y: number; open: (e: ReactMouseEvent) => void } | null => {
		if (tool !== 'select' || menu || dragActive) return null;
		const beside = (w: Pt, open: (e: ReactMouseEvent) => void) => {
			const at = screenOf(w.x, w.y);
			const el = wrapRef.current;
			if (!el || at.x < 0 || at.y < 0 || at.x > el.clientWidth || at.y > el.clientHeight) return null;
			return { x: Math.min(at.x + 8, el.clientWidth - 40), y: Math.max(at.y - 34, 6), open };
		};
		const zone = zones.find((z) => z.id === selectedZone);
		if (zone && squishOf(zone) <= 0.5) {
			const corner = zone.points.reduce((a, b) => (b.x - b.y > a.x - a.y ? b : a));
			return beside(corner, () =>
				setMenu({ kind: 'zone', id: zone.id, wx: zoneCenter(zone).x, wy: Math.min(...zone.points.map((p) => p.y)) })
			);
		}
		const label = labels.find((l) => l.id === selectedLabel);
		if (label)
			return beside({ x: label.x, y: label.y - label.size / 2 }, () =>
				setMenu({ kind: 'label', id: label.id, focus: false })
			);
		return selImage
			? beside({ x: selImage.x + selImage.w, y: selImage.y }, (e) => openImageMenu(e, selImage))
			: null;
	})();
	/** Collapses a zone's contents toward its node (or centroid) as it folds. */
	const squishProps = (z: MapZone): { transform?: string; opacity?: number } => {
		// A sub-zone folds into its parent's node, and shows when its markers do.
		const parent = parentOf(z);
		if (parent) return { transform: squishProps(parent).transform, opacity: pinAlpha(parent) };
		const squish = squishOf(z);
		if (squish <= 0.001) return { transform: undefined, opacity: undefined };
		const p = nodeOf(z);
		const s = 1 - squish;
		return { transform: `translate(${p.x},${p.y}) scale(${s}) translate(${-p.x},${-p.y})`, opacity: s };
	};
	/** Pointer-down on a door / item pin / sublocation pin: select its zone and
	 *  start dragging it. */
	const startPinDrag = (e: ReactPointerEvent, zoneId: string, kind: PinKind, index: number) => {
		if (tool !== 'select') return;
		if (e.button !== 0) return;
		e.stopPropagation();
		setSelectedZone(zoneId);
		beginPending();
		drag.current = { kind, id: zoneId, index, startX: e.clientX, startY: e.clientY, moved: false };
		setDragActive(true);
	};
	/** World size of one marker size unit for a zone while drawn: scales with the
	 *  zone's on-screen size (MARKER_REF_PX), clamped to MARKER_MIN..MAX. */
	const drawnUnit = (z: MapZone): number =>
		Math.max(MARKER_MIN, Math.min(MARKER_MAX, screenR(z) / MARKER_REF_PX)) / camera.k;
	/** …crossfading to a constant on-screen size as the zone folds. */
	const unitOf = (z: MapZone): number => {
		const sq = squishOf(z);
		return (1 - sq) * drawnUnit(z) + sq / camera.k;
	};
	/** The size unit of a zone's markers (doors, items, sublocations): its top
	 *  zone's, so a marker in a small sub-zone matches the ones beside it. */
	const pinUnit = (z: MapZone): number => unitOf(rootZoneOf(z));
	/** Doors / items / sublocations inside a zone: shown only once the zone is
	 *  big enough on screen to hold them, gone again as it folds. A road has no
	 *  area to measure, so its markers just follow its fold. */
	const pinAlpha = (z: MapZone): number => {
		// A sub-zone's markers come and go with its top zone's, whatever its
		// own size — its sublocations appear together with the parent's.
		const parent = parentOf(z);
		if (parent) return pinAlpha(parent);
		return z.kind === 'road' ? 1 - squishOf(z) : (1 - squishOf(z)) * smoothstep(PINS_PX, screenR(z));
	};
	/** How far a node has given way to its name (0 node, 1 name): zoomed in on
	 *  its zone (NODE_LABEL_PX), and always for a path. The node stays the
	 *  name's anchor — dragging the name moves it. */
	const asLabelOf = (z: MapZone): number => (z.kind === 'road' ? 1 : smoothstep(NODE_LABEL_PX, screenR(z)));
	/** A sub-zone's name label: world font size and opacity (see SUB_LABEL_*).
	 *  The size fits the name inside the sub-zone's own box. */
	const zoneLabelSize = (z: MapZone): number => {
		const xs = z.points.map((p) => p.x);
		const ys = z.points.map((p) => p.y);
		const boxW = Math.max(...xs) - Math.min(...xs);
		const boxH = Math.max(...ys) - Math.min(...ys);
		const chars = Math.max(1, (z.location ? locationName(z.location) : z.name).length);
		const fit = Math.min((zoneRadii.get(z.id) ?? 0) * LABEL_FIT_FRAC, (boxW * 0.8) / (chars * 0.6), boxH * 0.4);
		const parent = parentOf(z);
		return parent ? Math.min(fit, SUB_LABEL_SCALE * zoneLabelSize(parent)) : fit;
	};
	const subLabel = (z: MapZone): { size: number; opacity: number } | null => {
		const parent = parentOf(z);
		if (!parent || !z.location) return null;
		const size = zoneLabelSize(z);
		const px = size * camera.k;
		const opacity = pinAlpha(parent) * smoothstep(SUB_LABEL_IN_PX, px) * (1 - smoothstep(SUB_LABEL_OUT_PX, px));
		return opacity < 0.02 ? null : { size, opacity };
	};

	/** Clear margins around a zone's visible markers and their labels — black
	 *  shapes in its terrain mask, so the texture never runs through a node or
	 *  under text. Mirrors the node/pin/label geometry rendered below. */
	const markerHoles = (z: MapZone): ReactNode[] => {
		const k = camera.k;
		const u = unitOf(z);
		const pu = pinUnit(z);
		const out: ReactNode[] = [];
		const hole = (key: string, cx: number, cy: number, r: number, label: string, gap: number, font: number) => {
			out.push(<circle key={key} cx={cx} cy={cy} r={r + 4 / k} fill="black" />);
			if (!label) return;
			const w = (label.length * font * 0.6 + 8) / k;
			const base = cy + r + gap / k;
			out.push(
				<rect key={`${key}-l`} x={cx - w / 2} y={base - (font + 3) / k} width={w} height={(font + 7) / k} rx={3 / k} fill="black" />
			);
		};
		const sl = subLabel(z);
		if (z.node && z.location && asLabelOf(z) < 0.5) {
			const n = nodeOf(z);
			hole('n', n.x, n.y, NODE_SIZE_PRESETS[z.nodeSize] * u, locationName(z.location), 14, 13);
		} else if (z.node && z.location) {
			const n = nodeOf(z);
			const f = z.kind === 'road' ? 13 / k : zoneLabelSize(z);
			const w = locationName(z.location).length * f * 0.6 + f;
			out.push(<rect key="n" x={n.x - w / 2} y={n.y - f} width={w} height={f * 2} rx={f / 3} fill="black" />);
		} else if (sl && z.location) {
			const c = zoneCenter(z);
			const w = locationName(z.location).length * sl.size * 0.6 + sl.size;
			out.push(<rect key="sub" x={c.x - w / 2} y={c.y - sl.size} width={w} height={sl.size * 2} rx={sl.size / 3} fill="black" />);
		} else if (z.named && z.name) {
			const c = zoneCenter(z);
			const w = (z.name.length * 13 * 0.6 + 12) / k;
			out.push(<rect key="name" x={c.x - w / 2} y={c.y - 12 / k} width={w} height={24 / k} rx={4 / k} fill="black" />);
		}
		if (pinAlpha(z) >= 0.02) {
			z.doors.forEach((dr, i) =>
				hole(`d${i}`, dr.x, dr.y, NODE_SIZE_PRESETS[dr.size ?? DOOR_SIZE] * pu, clampLabel(pageName(dr.page)), 12, 13)
			);
			z.itemPins.forEach((it, i) => hole(`i${i}`, it.x, it.y, markerRadius(z, it.size) * pu, clampLabel(targetName(it.item)), 12, 11));
			z.subPins.forEach((sp, i) => hole(`s${i}`, sp.x, sp.y, markerRadius(z, sp.size) * pu, clampLabel(targetName(sp.loc)), 9, 11));
		}
		return out;
	};
	/** Adds a label at a world point, prompting for its text (empty = nothing). */
	const addLabel = (at: { x: number; y: number }) =>
		new TextInputModal(plugin.app, {
			title: t('view.map.labelPromptTitle'),
			cta: t('view.map.addLabel'),
			onSubmit: (v) => {
				if (!v.trim()) return;
				snapshot();
				// 18px on screen at the zoom it was placed at; it scales with the map from there.
				putLabels([...activeLabels(), { id: newId(), x: at.x, y: at.y, text: v.trim(), size: 18 / cameraRef.current.k, rotation: 0 }]);
			},
		}).open();
	/** Label sizes that stay visible somewhere in the page's zoom range: big
	 *  enough to fade in at full zoom-in, small enough not to fade out at full
	 *  zoom-out — past either, a label could never be seen again. */
	const labelSizeRange = (): [number, number] => {
		const [minK, maxK] = zoomLimits(
			zones,
			images,
			wrapRef.current?.clientWidth ?? 900,
			wrapRef.current?.clientHeight ?? 600
		);
		return [LABEL_IN_PX[1] / maxK, Math.min(SIZE_MAX, LABEL_OUT_PX[0] / minK)];
	};
	const patchLabel = (id: string, patch: Partial<MapLabel>) =>
		putLabels(activeLabels().map((l) => (l.id === id ? { ...l, ...patch } : l)));

	// Vertex handles for a zone/road (when selected or marquee-hit). Rendered in a
	// SEPARATE layer above all zone/road bodies, so a road drawn over a location
	// zone never covers (and blocks clicks on) that zone's handles.
	const renderHandles = (z: MapZone): ReactElement | null => {
		const zoneSel = selectedZone === z.id;
		const hasSelVerts = [...selectedVerts].some((key) => key.startsWith(z.id + ':'));
		if (!(zoneSel || hasSelVerts) || z.locked || squishOf(z) >= 0.02) return null;
		return (
			<g key={`handles-${z.id}`}>
				{z.points.map((p, i) => {
					const vkey = `${z.id}:${i}`;
					const vSel = selectedVerts.has(vkey);
					return (
						<circle
							key={i}
							cx={p.x}
							cy={p.y}
							r={(vSel ? VERTEX_R + 1.5 : VERTEX_R) / camera.k}
							className={vSel ? 'loom-map-vertex loom-map-knot loom-map-vertex-sel' : 'loom-map-vertex loom-map-knot'}
							onPointerDown={(e) => {
								if (tool !== 'select') return;
								e.stopPropagation();
								if (e.button !== 0) return;
								beginPending();
								const orig = { x: p.x, y: p.y };
								// If this vertex is part of a multi-selection, move the whole
								// group; otherwise drag it alone (and drop the selection).
								const cur = selectedVertsRef.current;
								let group: { id: string; index: number; x: number; y: number }[] | undefined;
								if (cur.has(vkey) && cur.size > 1) {
									group = [...cur].map((key) => {
										const [zid, si] = [
											key.slice(0, key.lastIndexOf(':')),
											Number(key.slice(key.lastIndexOf(':') + 1)),
										];
										const zz = zonesRef.current.find((q) => q.id === zid);
										const pt = zz?.points[si] ?? orig;
										return { id: zid, index: si, x: pt.x, y: pt.y };
									});
								} else if (cur.size > 0) {
									setSelectedVerts(new Set());
								}
								drag.current = { kind: 'vertex', id: z.id, index: i, orig, group, last: orig };
								setDragActive(true);
							}}
							onContextMenu={(e) => {
								// Right-click a vertex deletes it (roads keep ≥2 points — their
								// two ends; polygons keep ≥3).
								e.preventDefault();
								e.stopPropagation();
								const min = z.kind === 'road' ? 2 : 3;
								if (z.points.length <= min) return;
								const remove = () => {
									snapshot();
									const pts = z.points.filter((_, idx) => idx !== i);
									if (z.kind === 'road') updateZone(z.id, { points: pts });
									else commit(withOutline(zonesRef.current, z.id, pts));
								};
								if ((e.nativeEvent as PointerEvent).pointerType !== 'touch') {
									remove();
									return;
								}
								// A finger may just be resting on it before a drag.
								const m = new ObsidianMenu();
								m.addItem((item) =>
									item.setTitle(t('view.map.deleteCorner')).setIcon('trash-2').setWarning(true).onClick(remove)
								);
								m.showAtPosition({ x: e.clientX, y: e.clientY });
							}}
						/>
					);
				})}
			</g>
		);
	};

	return (
		<ViewShell
			view={view}
			project={project}
			title={pages.find((p) => p.id === activeId)?.name || mapsLabel()}
			railActive="maps"
			tutorialPage="map"
			titleExtra={
				<>
					<SearchableSelect
						search
						placeholder={t('view.map.searchPlaceholder')}
						onQueryChange={setElementQuery}
						// Everything on the page with a name: locations, named zones and
						// paths, and free labels — each with its kind as a faded hint.
						options={[
							...zones
								.filter((z) => z.location || (z.named && z.name))
								.map((z) => ({
									value: `zone:${z.id}`,
									label: z.location ? locationName(z.location) : z.name,
									hint: z.location
										? t('view.map.searchKind.location')
										: z.kind === 'road'
											? t('view.map.searchKind.path')
											: t('view.map.searchKind.zone'),
								})),
							...labels.map((lb) => ({
								value: `label:${lb.id}`,
								label: lb.text,
								hint: t('view.map.searchKind.label'),
							})),
						].sort((a, b) => a.label.localeCompare(b.label))}
						onPick={(value) => {
							const id = value.slice(value.indexOf(':') + 1);
							if (value.startsWith('label:')) {
								const lb = labels.find((l) => l.id === id);
								if (lb) goToLabel(lb);
								return;
							}
							const z = zones.find((zz) => zz.id === id);
							if (z) goToZone(z);
						}}
					/>
					<IconButton icon="maximize" name={t('view.map.fitName')} label={t('view.map.fitAllAria')} onClick={fitAll} />
				</>
			}
		>
			<div className={`loom-map-frame${dragActive ? ' loom-map-frame-dragging' : ''}`}>
			{/* The padding between the nav rail and the canvas: hovering it opens the
			    Maps drawer too, so overshooting the edge tab still works. */}
			<div
				className={drawerClick.maps ? 'loom-map-gap-hover loom-map-gap-click' : 'loom-map-gap-hover'}
				aria-hidden="true"
				onClick={() => toggleDrawerOpen('maps')}
			/>
			<div
				className={
					drawerClick.elements
						? 'loom-map-gap-hover loom-map-gap-hover-right loom-map-gap-click'
						: 'loom-map-gap-hover loom-map-gap-hover-right'
				}
				aria-hidden="true"
				onClick={() => toggleDrawerOpen('elements')}
			/>
			<div
				className={tool !== 'select' ? 'loom-map-wrap loom-map-drawing' : 'loom-map-wrap'}
				ref={wrapRef}
				style={pageBg ? ({ '--loom-map-bg': pageBg } as CSSProperties) : undefined}
				onPointerDownCapture={(e) => {
					chorded.current = false;
					pressedAt.current = e.timeStamp;
				}}
				onPointerCancel={cancelPress}
				onContextMenuCapture={swallowMenu}
				data-tutorial-target={mapCue && tutorialStep !== 'mapsElements' ? '' : undefined}
			>
				{mapCue ? (
					<div className="loom-graph-cue">
						<StartCue key={tutorialStep} inline text={mapCue.text} onNext={mapCue.next} />
					</div>
				) : null}
				<MapsPanel
					plugin={plugin}
					pages={pages}
					activeId={activeId}
					onSwitch={switchMap}
					onCreate={createMap}
					onRename={renameMap}
					onDelete={deleteMap}
					onNest={nestMap}
					onPageDragStart={(id) => setPinDrag({ kind: 'door', target: id, zoneId: null })}
					onPageDragEnd={() => {
						setPinDrag(null);
						setPinDragPos(null);
					}}
					clickMode={drawerClick.maps}
					open={drawerOpen.maps}
					onToggleMode={() => toggleDrawerMode('maps')}
					onToggleOpen={() => toggleDrawerOpen('maps')}
				/>
				<svg
					className="loom-map-svg"
					onPointerDown={onCanvasPointerDown}
					onPointerMove={onCanvasPointerMove}
					onPointerUp={(e) => {
						if (e.pointerType === 'touch') placeCorner(e);
					}}
					onContextMenu={onContextMenu}
					onDoubleClick={onCanvasDoubleClick}
					onDragOver={(e) => {
						if (!pinDrag) return;
						const { sx, sy } = localXY(e.clientX, e.clientY);
						const zone = pinDragZone(sx, sy);
						if (!zone) {
							setPinDragPos(null);
							return;
						}
						e.preventDefault();
						// A sublocation's ghost shows where it will land — in its own
						// sub-zone when one is drawn.
						const home = pinDrag.kind === 'sub' ? pinHome(zone, pinDrag.target) : zone;
						setPinDragPos({ ...clampPin(toWorld(sx, sy), home), zoneId: home.id });
					}}
					onDrop={(e) => {
						if (!pinDrag) return;
						e.preventDefault();
						const { sx, sy } = localXY(e.clientX, e.clientY);
						const zone = pinDragZone(sx, sy);
						if (zone) {
							if (pinDrag.kind === 'sub') placeSubPin(zone, pinDrag.target, toWorld(sx, sy));
							else if (pinDrag.kind === 'door') placeDoorPin(zone, pinDrag.target, toWorld(sx, sy));
							else placeItemPin(zone, pinDrag.target, toWorld(sx, sy));
						}
						setPinDrag(null);
						setPinDragPos(null);
					}}
					onDragEnd={() => {
						setPinDrag(null);
						setPinDragPos(null);
					}}
				>
					<g
						transform={`translate(${camera.tx},${camera.ty}) scale(${camera.k})`}
						style={subGraph ? { opacity: 0.12 } : undefined}
					>
						{/* Background images — the bottom layer, under every zone, road and
						    marker, so everything is drawn ON them. Click-through: presses are
						    resolved by the svg's own handlers (zones first, then images), so a
						    backdrop never steals a zone's click. */}
						{images.map((im) => {
							const file = plugin.app.vault.getFileByPath(im.path);
							if (!file) return null;
							return (
								<image
									key={im.id}
									className="loom-map-image"
									href={plugin.app.vault.getResourcePath(file)}
									x={im.x}
									y={im.y}
									width={im.w}
									height={im.h}
									opacity={im.opacity}
									// w/h always hold the natural ratio, so the box is exact.
									preserveAspectRatio="none"
								/>
							);
						})}
						{/* Zones layer — a zone too small on screen squishes (warps) into
						    its node and disappears; a road between folded places instead
						    thins into a line so it still shows what it connects. */}
						{zones.map((z) => {
									const isRoad = z.kind === 'road';
									const squish = squishOf(z);
									// Polygon zones fully collapse; roads stay as a line.
									if (!isRoad && squish >= 0.995) return null;
									// A road is rendered along its location→location centerline
									// (clipped to drawn zone edges, anchored to folded zones'
									// nodes); its `points` are only the editable waypoints. Skip
									// when an endpoint isn't on this map.
									const roadLine = isRoad ? roadCenterline(z) : null;
									if (isRoad && (!roadLine || roadLine.length < 2)) return null;
									const stroke = darker(z.color);
									const linePts = isRoad ? (roadLine as Pt[]) : z.points;
									const line = pathD(linePts);
									const d = isRoad ? line : line + ' Z';
									const zoneSel = selectedZone === z.id;

									if (isRoad) {
										// A road: an open, width-rendered centerline (a long box that
										// bends) — outline stroke behind, fill stroke on top. As its
										// places fold it thins toward a constant-screen line (and goes
										// opaque) so it still reads as a connector between the nodes.
										const rw = z.width * (1 - squish) + (3 / camera.k) * squish;
										const rop = z.alpha + (1 - z.alpha) * squish;
										// The zones its ends attach to are cut out of it, so it stops
										// exactly at their outlines (no round cap poking inside), at
										// any angle; the cut-outs fold along with their zones.
										const cuts = [zoneForLoc(z.startLoc), zoneForLoc(z.endLoc)].filter(
											(c): c is MapZone => !!c && squishOf(c) < 0.995
										);
										const cutId = `${uid}-cut-${z.id}`;
										return (
											<g key={z.id} mask={cuts.length ? `url(#${cutId})` : undefined}>
												{cuts.length ? (
													<defs>
														<mask id={cutId} maskUnits="userSpaceOnUse" x={-1e7} y={-1e7} width={2e7} height={2e7}>
															<rect x={-1e7} y={-1e7} width={2e7} height={2e7} fill="white" />
															{cuts.map((c) => (
																<path key={c.id} d={pathD(c.points) + ' Z'} transform={squishProps(c).transform} fill="black" />
															))}
														</mask>
													</defs>
												) : null}
												<path
													d={d}
													fill="none"
													stroke={stroke}
													strokeOpacity={rop}
													// The outline border is a constant screen size; fade it as
													// the road folds so it doesn't dwarf the thinned line.
													strokeWidth={rw + ((zoneSel ? 5 : 3) * (1 - 0.85 * squish)) / camera.k}
													strokeLinejoin="round"
													strokeLinecap="round"
												/>
												<path
													d={d}
													fill="none"
													stroke={z.color}
													strokeOpacity={rop}
													strokeWidth={rw}
													strokeLinejoin="round"
													strokeLinecap="round"
												/>
												{/* Surface texture, fading as the path folds to a line. Bricks
												    are dashes, so the blocks follow the road's own direction;
												    a centre line splits them into two courses. Water is the
												    lake tile, stroked along the river. */}
												{z.terrain === 'bricks' && squish < 0.99 ? (
													<g opacity={1 - squish} fill="none" strokeLinejoin="round">
														<path
															d={d}
															stroke={stroke}
															strokeOpacity={0.35}
															strokeWidth={rw * 0.88}
															strokeDasharray={`${rw * 0.42} ${rw * 0.1}`}
														/>
														<path d={d} stroke={z.color} strokeWidth={rw * 0.08} />
													</g>
												) : null}
												{z.terrain === 'water' && squish < 0.99 ? (
													<>
														<defs>
															<pattern
																id={`${uid}-pat-${z.id}`}
																patternUnits="userSpaceOnUse"
																width={TERRAINS.water.tile[0]}
																height={TERRAINS.water.tile[1]}
																patternTransform={`scale(${1 / camera.k})`}
															>
																<path
																	d={TERRAINS.water.d}
																	fill="none"
																	stroke={stroke}
																	strokeOpacity={0.55}
																	strokeWidth={1.2}
																	strokeLinecap="round"
																/>
															</pattern>
														</defs>
														<path
															d={d}
															fill="none"
															stroke={`url(#${uid}-pat-${z.id})`}
															strokeWidth={rw}
															strokeLinejoin="round"
															strokeLinecap="round"
															opacity={1 - squish}
														/>
													</>
												) : null}
											</g>
										);
									}
									const ter = z.terrain && z.terrain !== 'bricks' ? TERRAINS[z.terrain] : null;
									const patId = `${uid}-pat-${z.id}`;
									const maskId = `${uid}-mask-${z.id}`;
									return (
										<g key={z.id} {...squishProps(z)}>
											{ter ? (
												<defs>
													<pattern
														id={patId}
														patternUnits="userSpaceOnUse"
														width={ter.tile[0]}
														height={ter.tile[1]}
														patternTransform={`scale(${1 / camera.k})`}
													>
														<path
															d={ter.d}
															fill="none"
															stroke={stroke}
															strokeOpacity={0.55}
															strokeWidth={1.2}
															strokeLinecap="round"
															strokeLinejoin="round"
														/>
													</pattern>
													<mask id={maskId} maskUnits="userSpaceOnUse" x={-1e7} y={-1e7} width={2e7} height={2e7}>
														<rect x={-1e7} y={-1e7} width={2e7} height={2e7} fill="white" />
														{markerHoles(z)}
													</mask>
												</defs>
											) : null}
											<path
												d={d}
												fill={z.color}
												fillOpacity={z.alpha}
												stroke={stroke}
												strokeWidth={(zoneSel ? 2.5 : 1.5) / camera.k}
											/>
											{ter ? (
												<path d={d} fill={`url(#${patId})`} mask={`url(#${maskId})`} pointerEvents="none" />
											) : null}
										</g>
									);
								})}
							{/* Selected image's outline + resize grips, above every zone: a
							    backdrop's grips would otherwise sit under the ones drawn on it. */}
							{selImage ? (
								<g
									className={
										selImage.locked ? 'loom-map-image-sel loom-map-image-sel-locked' : 'loom-map-image-sel'
									}
								>
									{/* Screen-sized dash: BOTH the width and the dash pattern are divided
									    by the zoom, so the outline reads identically at any scale (and the
									    CSS must not also apply a non-scaling stroke). */}
									<rect
										className="loom-map-image-box"
										x={selImage.x}
										y={selImage.y}
										width={selImage.w}
										height={selImage.h}
										strokeWidth={1.5 / camera.k}
										strokeDasharray={`${8 / camera.k} ${5 / camera.k}`}
									/>
									{/* A locked image is backdrop only: outline (so its edge — the one place
									    its menu answers — is visible), but nothing to grab. */}
									{selImage.locked
										? null
										: (['n', 'e', 's', 'w'] as const).map((h) => {
												const [p1, p2] = imageSidePoints(selImage, h);
												// A wide invisible band along the whole side, so resizing works
												// by grabbing the EDGE — not only the square at its midpoint.
												return (
													<line
														key={`band-${h}`}
														className={`loom-map-image-band ${IMAGE_GRIP_CURSOR[h]}`}
														x1={p1.x}
														y1={p1.y}
														x2={p2.x}
														y2={p2.y}
														strokeWidth={(2 * IMAGE_GRIP_PX) / camera.k}
														onPointerDown={(e) => startImageResize(e, h, selImage)}
													/>
												);
											})}
									{selImage.locked
										? null
										: IMAGE_HANDLES.map((h) => {
												const p = imageHandlePos(selImage, h);
												const s = IMAGE_GRIP_PX / camera.k;
												return (
													<rect
														key={h}
														className={`loom-map-vertex ${IMAGE_GRIP_CURSOR[h]}`}
														x={p.x - s}
														y={p.y - s}
														width={s * 2}
														height={s * 2}
														onPointerDown={(e) => startImageResize(e, h, selImage)}
													/>
												);
											})}
								</g>
							) : null}
						{/* Road preview: from the start location through the waypoints to
						    the cursor (a thick line at the road width). */}
						{tool === 'road' && roadDraft
							? (() => {
									const pts = [...draft, cursor].filter(Boolean) as Pt[];
									if (pts.length < 1) return null;
									const dp = pathD(pts);
									return (
										<g className="loom-map-draft">
											<path
												d={dp}
												fill="none"
												stroke={plugin.settings.mapsColor}
												strokeOpacity={DEFAULT_ALPHA + 0.2}
												strokeWidth={defaultRoadWidth(roadDraft.startLoc)}
												strokeLinejoin="round"
												strokeLinecap="round"
											/>
											<path
												d={dp}
												fill="none"
												stroke={darker(plugin.settings.mapsColor)}
												strokeWidth={1.5 / camera.k}
												strokeDasharray={`${6 / camera.k} ${4 / camera.k}`}
											/>
											{draft.map((p, i) => (
												<circle key={i} cx={p.x} cy={p.y} r={VERTEX_R / camera.k} className="loom-map-vertex" />
											))}
										</g>
									);
								})()
							: null}
						{/* Path tool over a location zone: a dot where the end will go (the
						    outline point nearest the cursor), before and during a draft. */}
						{(tool === 'road' || tool === 'draw') && cursor && cursorSnap.current ? (
							<circle
								cx={cursor.x}
								cy={cursor.y}
								r={VERTEX_R / camera.k}
								className="loom-map-vertex loom-map-vertex-first"
							/>
						) : null}
						{/* Zone (polygon) draw preview. The dashed outline is drawn OPEN (no
						    closing edge from the last vertex back to the first) so the
						    still-incomplete edge stands out; the fill previews the area. */}
						{tool === 'draw' && draft.length > 0 ? (
							<g className="loom-map-draft">
								{draft.length >= 2 ? (
									// Filled area follows the cursor in real time (closes through
									// it), so the shape-so-far is always visible…
									<path
										d={
											pathD(draft) +
											(cursor ? ` L${cursor.x},${cursor.y}` : '') +
											' Z'
										}
										fill={plugin.settings.mapsColor}
										fillOpacity={DEFAULT_ALPHA * 0.6}
										stroke="none"
									/>
								) : null}
								{/* …but the dashed outline stays OPEN (no closing edge back to the
								    first vertex) so the incomplete edge stands out. */}
								<path
									d={
										pathD(draft) +
										(cursor ? ` L${cursor.x},${cursor.y}` : '')
									}
									fill="none"
									stroke={darker(plugin.settings.mapsColor)}
									strokeWidth={1.5 / camera.k}
									strokeDasharray={`${6 / camera.k} ${4 / camera.k}`}
								/>
								{draft.map((p, i) => (
									<circle
										key={i}
										cx={p.x}
										cy={p.y}
										r={(i === 0 ? VERTEX_R + 1 : VERTEX_R) / camera.k}
										className={i === 0 ? 'loom-map-vertex loom-map-vertex-first' : 'loom-map-vertex'}
									/>
								))}
							</g>
						) : null}
						{/* Rectangle-tool preview. */}
						{rectPreview ? (
							<rect
								x={Math.min(rectPreview.x0, rectPreview.x1)}
								y={Math.min(rectPreview.y0, rectPreview.y1)}
								width={Math.abs(rectPreview.x1 - rectPreview.x0)}
								height={Math.abs(rectPreview.y1 - rectPreview.y0)}
								fill={plugin.settings.mapsColor}
								fillOpacity={DEFAULT_ALPHA * 0.6}
								stroke={darker(plugin.settings.mapsColor)}
								strokeWidth={1.5 / camera.k}
								strokeDasharray={`${6 / camera.k} ${4 / camera.k}`}
							/>
						) : null}
						{/* Marquee (vertex multi-select) box. */}
						{marquee ? (
							<rect
								className="loom-map-marquee"
								x={Math.min(marquee.x0, marquee.x1)}
								y={Math.min(marquee.y0, marquee.y1)}
								width={Math.abs(marquee.x1 - marquee.x0)}
								height={Math.abs(marquee.y1 - marquee.y0)}
								strokeWidth={1 / camera.k}
								strokeDasharray={`${4 / camera.k} ${3 / camera.k}`}
							/>
						) : null}
						{/* Free labels — part of the map, so world-sized; each fades in once
						    readable and out once it would dwarf the view (LABEL_*_PX).
						    Click selects (Delete removes), left-drag moves, right-click
						    opens its panel, double-click opens it on the text field. */}
						{labels.map((lb) => {
							const px = lb.size * camera.k;
							const op = smoothstep(LABEL_IN_PX, px) * (1 - smoothstep(LABEL_OUT_PX, px));
							if (op < 0.02) return null;
							return (
								<text
									key={lb.id}
									className={selectedLabel === lb.id ? 'loom-map-free-label loom-map-free-label-sel' : 'loom-map-free-label'}
									x={lb.x}
									y={lb.y}
									textAnchor="middle"
									dominantBaseline="middle"
									opacity={op}
									transform={lb.rotation ? `rotate(${lb.rotation} ${lb.x} ${lb.y})` : undefined}
									style={{ fontSize: `${lb.size}px` }}
									onPointerDown={(e) => {
										if (tool !== 'select' || e.button !== 0) return;
										e.stopPropagation();
										setMenu(null);
										setSelectedLabel(lb.id);
										setSelectedZone(null);
										setSelectedImage(null);
										beginPending();
										const { sx, sy } = localXY(e.clientX, e.clientY);
										drag.current = {
											kind: 'label-move',
											id: lb.id,
											startX: e.clientX,
											startY: e.clientY,
											moved: false,
											last: toWorld(sx, sy),
										};
										setDragActive(true);
									}}
									onDoubleClick={(e) => {
										e.stopPropagation();
										setMenu({ kind: 'label', id: lb.id, focus: true });
									}}
									onContextMenu={(e) => {
										e.preventDefault();
										e.stopPropagation();
										setSelectedLabel(lb.id);
										setMenu({ kind: 'label', id: lb.id, focus: false });
									}}
								>
									{lb.text}
								</text>
							);
						})}
						{/* Vertex handles, above the zones, roads and labels: what lies over a
						    zone can't cover the corners it's grabbed by. */}
						{zones.map((z) => renderHandles(z))}
						{/* Region wraps: a padded hull around each cluster of a region's
						    location nodes (far-apart members wrap separately). Drawn from the
						    eased DISPLAY ring (see the hull-morph loop) so a cluster split
						    retracts/grows smoothly instead of snapping. Behind the nodes;
						    fades in as the region's places fold. */}
						{anyFolded
							? [...hullState.current.entries()].map(([key, s]) => {
									if (s.display.length < 3 || s.alpha < 0.02) return null;
									// A modest constant-screen margin, applied to the eased ring;
									// it shrinks with alpha so a vanishing cluster doesn't leave a
									// fixed circle as it collapses.
									const pad = (40 / camera.k) * s.alpha;
									const c = centroid(s.display);
									const padded = s.display.map((p) => {
										const dx = p.x - c.x;
										const dy = p.y - c.y;
										const len = Math.hypot(dx, dy) || 1;
										return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
									});
									const d = pathD(padded) + ' Z';
									const minY = Math.min(...padded.map((p) => p.y));
									const fill = plugin.settings.nodeColors.region;
									const region = s.region;
									return (
										<g
											key={key}
											className="loom-map-region"
											opacity={(regionSquish.get(region.path) ?? 0) * s.alpha}
											onDoubleClick={(e) => {
												e.stopPropagation();
												view.openEntity(region.path);
											}}
										>
											<path
												d={d}
												fill={fill}
												fillOpacity={0.14}
												stroke={darker(fill)}
												strokeWidth={2 / camera.k}
												strokeLinejoin="round"
											/>
											<text
												x={c.x}
												y={minY - 12 / camera.k}
												textAnchor="middle"
												className="loom-map-region-label"
												// Leaning towards the text colour, so it reads on either theme.
												style={{ fontSize: `${17 / camera.k}px`, fill: `color-mix(in srgb, ${fill}, var(--text-normal))` }}
											>
												{region.name}
											</text>
										</g>
									);
								})
							: null}
						{/* Names of unlinked zones and paths (a lake, a river): at the
						    zone's balance centre or the path's midpoint, a constant
						    on-screen size, fading as the zone folds. */}
						{zones.map((z) => {
							if (!z.named || !z.name) return null;
							const sq = squishOf(z);
							if (sq >= 0.99) return null;
							const c = zoneCenter(z);
							return (
								<text
									key={`name-${z.id}`}
									className="loom-map-zone-name"
									x={c.x}
									y={c.y}
									textAnchor="middle"
									dominantBaseline="middle"
									opacity={1 - sq}
									style={{ fontSize: `${13 / camera.k}px` }}
								>
									{z.name}
								</text>
							);
						})}
						{/* Sub-zones' names, in place of a node: world-sized like a free
						    label, on their own close-up band (subLabel). */}
						{zones.map((z) => {
							const sl = subLabel(z);
							if (!sl || !z.location) return null;
							const c = zoneCenter(z);
							return (
								<text
									key={`sub-${z.id}`}
									className="loom-map-free-label loom-map-sub-label"
									x={c.x}
									y={c.y}
									textAnchor="middle"
									dominantBaseline="middle"
									opacity={sl.opacity}
									transform={squishProps(z).transform}
									style={{ fontSize: `${sl.size}px` }}
								>
									{locationName(z.location)}
								</text>
							);
						})}
						{/* Zone markers — doors (portals to other map pages), item pins and
						    sublocation nodes, in that paint order. Double-click opens,
						    right-click sizes/removes, drag repositions within the zone;
						    they fade in once the zone is big enough on screen and squish
						    into its node as it folds (pinAlpha). */}
						{zones
							.filter((z) => pinAlpha(z) >= 0.02)
							.flatMap((z) => {
									const nodeUnit = pinUnit(z);
									return z.doors.map((dr, i) => {
										const r = NODE_SIZE_PRESETS[dr.size ?? DOOR_SIZE];
										return renderPin(z, 'door', i, dr, r, {
											className: 'loom-map-door',
											labelGap: 12,
											fontSize: 13,
											label: pageName(dr.page),
											body: (
												<>
													<circle cx={dr.x} cy={dr.y} r={r * nodeUnit} className="loom-map-door-dot" />
													{/* The door's icon, scaled with the door (24-unit grid). */}
													<g
														className="loom-map-door-glyph"
														transform={`translate(${dr.x},${dr.y}) scale(${(r * 1.25 * nodeUnit) / 24}) translate(-12,-12)`}
														fill="none"
														strokeWidth={2}
														strokeLinecap="round"
														strokeLinejoin="round"
													>
														{/* A dungeon door is a way down — a cave mouth. */}
														<IconPaths id={dr.dungeon ? 'tabler-building-tunnel' : 'lucide-door-open'} />
													</g>
												</>
											),
										});
									});
								})}
						{zones
							.filter((z) => pinAlpha(z) >= 0.02)
							.flatMap((z) => {
									const nodeUnit = pinUnit(z);
									const itemColor = plugin.settings.nodeColors.item;
									return z.itemPins.map((it, i) => {
										const r = markerRadius(z, it.size);
										return renderPin(z, 'itempin', i, it, r, {
											className: 'loom-map-door',
											labelGap: 12,
											fontSize: 11,
											label: targetName(it.item),
											body: (
												<>
													<circle cx={it.x} cy={it.y} r={r * nodeUnit} fill={itemColor} className="loom-map-node-dot" />
													<g
														className="loom-map-item-glyph"
														transform={`translate(${it.x},${it.y}) scale(${(r * 1.1 * nodeUnit) / 24}) translate(-12,-12)`}
														fill="none"
														stroke={glyphInk(itemColor)}
														strokeWidth={2}
														strokeLinecap="round"
														strokeLinejoin="round"
													>
														<path d="M6 3h12l4 6-10 13L2 9Z" />
														<path d="M11 3 8 9l4 13 4-13-3-6" />
														<path d="M2 9h20" />
													</g>
												</>
											),
										});
									});
								})}
						{zones
							.filter((z) => pinAlpha(z) >= 0.02)
							.flatMap((z) => {
									const nodeUnit = pinUnit(z);
									const col = darker(z.color);
									return z.subPins.map((sp, i) => {
										const r = markerRadius(z, sp.size);
										return renderPin(z, 'subpin', i, sp, r, {
											className: 'loom-map-node',
											labelGap: 9,
											fontSize: 11,
											label: targetName(sp.loc),
											body: sp.icon ? (
												<MapIcon id={sp.icon} x={sp.x} y={sp.y} r={r * nodeUnit} color={col} />
											) : (
												<circle cx={sp.x} cy={sp.y} r={r * nodeUnit} fill={col} className="loom-map-node-dot" />
											),
										});
									});
								})}
						{/* Nodes layer — on top of every zone and of the markers inside them
						    (so a sublocation never covers its location's name). Right-click falls
						    through to the zone menu; left-drag moves the node (or, once
						    the zone has folded, the whole zone). Only a zone or path
						    linked to a location has a node. */}
						{zones.map((z) => {
							if (!z.node) return null;
							const node = nodeOf(z);
							const stroke = darker(z.color);
							const nodeUnit = unitOf(z);
							const r = NODE_SIZE_PRESETS[z.nodeSize] * nodeUnit;
							// Zoomed in, the node gives way to its name (asLabelOf); closer
							// still the name turns see-through, so the focus is on the
							// sublocations within.
							const asLabel = asLabelOf(z);
							const opacity = 1 - (1 - CLOSEUP_NODE_OPACITY) * smoothstep(CLOSEUP_PX, screenR(z));
							// The name starts at the node label's constant 13px and grows into
							// map lettering (world-sized, fit to the zone); a path's keeps a
							// constant size.
							const font =
								z.kind === 'road' ? 13 / camera.k : (13 / camera.k) * (1 - asLabel) + zoneLabelSize(z) * asLabel;
							// Map lettering that grows too big on screen fades, like a free label.
							const fade = asLabel > 0.5 ? 1 - smoothstep(LABEL_OUT_PX, font * camera.k) : 1;
							return (
								<g
									key={`node-${z.id}`}
									className="loom-map-node"
									style={opacity < 1 ? { opacity } : undefined}
									onPointerDown={(e) => {
										// While a drawing tool is active (e.g. picking road
										// endpoints), let the click fall through to the canvas
										// instead of selecting the node/zone.
										if (tool !== 'select') return;
										// Middle-click opens the location page in a new tab (handled
										// in onAuxClick) — don't let it start a canvas pan.
										if (e.button === 1) {
											e.stopPropagation();
											return;
										}
										if (e.button !== 0) return; // right-click → zone menu (canvas contextmenu)
										e.stopPropagation();
										// A node press is either a DRAG (move the node) or, with no
										// movement, a CLICK — handled in onUp (select node + open its
										// sublocation graph). It does NOT select the zone.
										beginPending();
										const { sx, sy } = localXY(e.clientX, e.clientY);
										drag.current = {
											kind: 'node',
											id: z.id,
											startX: e.clientX,
											startY: e.clientY,
											moved: false,
											last: toWorld(sx, sy),
										};
										setDragActive(true);
									}}
									onDoubleClick={(e) => {
										// Opening is handled by a short manual double-click in onUp;
										// just keep the dblclick off the canvas (no vertex insert).
										e.stopPropagation();
									}}
									onAuxClick={(e) => {
										// Middle-click opens the location page in a new tab.
										if (e.button === 1 && z.location) {
											e.preventDefault();
											e.stopPropagation();
											openLocation(z.location, true);
										}
									}}
								>
									{asLabel < 0.99 ? (
										<g opacity={1 - asLabel} style={asLabel > 0.5 ? { pointerEvents: 'none' } : undefined}>
											<circle
												cx={node.x}
												cy={node.y}
												r={r}
												fill={stroke}
												className={
													selectedNode === z.id ? 'loom-map-node-dot loom-map-node-sel' : 'loom-map-node-dot'
												}
											/>
											{z.location ? (
												// Sparkle mark inside a main (location) node, so main nodes
												// stand out even without a selection highlight.
												<g
													className="loom-map-node-star"
													transform={`translate(${node.x},${node.y}) scale(${r / 13}) translate(-12,-12)`}
												>
													<path d={SPARKLE_PATH} />
												</g>
											) : null}
										</g>
									) : null}
									{z.location ? (
										// Below the node, sliding up onto it as the node gives way —
										// then it's the handle: it drags, clicks and opens like the node.
										<text
											x={node.x}
											y={(node.y + r + 14 / camera.k) * (1 - asLabel) + (node.y + 0.35 * font) * asLabel}
											textAnchor="middle"
											className={
												asLabel > 0.5
													? selectedNode === z.id
														? 'loom-map-free-label loom-map-free-label-sel'
														: 'loom-map-free-label'
													: 'loom-map-node-label'
											}
											opacity={fade < 1 ? fade : undefined}
											style={{
												fontSize: `${font}px`,
												pointerEvents: asLabel > 0.5 && fade > 0.05 ? 'auto' : undefined,
											}}
										>
											{locationName(z.location)}
										</text>
									) : null}
								</g>
							);
						})}
							{/* Ghost preview while dragging a sublocation/item from the menu. */}
							{pinDrag && pinDragPos
								? (() => {
									const gz = zones.find((z) => z.id === pinDragPos.zoneId);
									const gr =
										(gz
											? pinDrag.kind === 'sub'
												? markerRadius(gz, gz.subPins.find((s) => s.loc === pinDrag.target)?.size)
												: pinDrag.kind === 'door'
													? NODE_SIZE_PRESETS[gz.doors.find((d) => d.page === pinDrag.target)?.size ?? DOOR_SIZE]
													: markerRadius(gz, gz.itemPins.find((p) => p.item === pinDrag.target)?.size)
											: 9) * (gz ? pinUnit(gz) : 1 / camera.k);
									return <circle cx={pinDragPos.x} cy={pinDragPos.y} r={gr} className="loom-map-sub-ghost" />;
								})()
								: null}
					</g>
					{/* Focus graph — the clicked location's connected entities in a
					    maps-specific per-type hierarchy, growing out of the node like a
					    web. In WORLD space (its own <g> under the same camera transform,
					    full opacity) so it pans/zooms with the map while the map camera
					    <g> above stays dimmed. Click the focus node again (or Esc) to
					    hide; double-click a connected node to open it. */}
				</svg>
				{(() => {
					// Stay mounted through the closing animation via `focusClosing`.
					const activeId = subGraph ?? focusClosing;
					const fgZone = activeId ? zones.find((z) => z.id === activeId) : null;
					const fgLoc = fgZone?.location ? plugin.indexer.resolve(fgZone.location, project.loomPath) : null;
					if (!fgZone || !fgLoc) return null;
					return (
						<FocusGraphLayer
							key={fgZone.id}
							plugin={plugin}
							project={project}
							focusPath={fgLoc.path}
							nodeWorld={nodeOf(fgZone)}
							// The zone's DRAWN marker unit, not `unitOf`: the graph only
							// shows on a drawn zone, and a retraction as it folds would
							// otherwise balloon as that unit crossfades to screen space.
							unit={drawnUnit(fgZone)}
							mapCamera={camera}
							version={indexVersion}
							closing={!subGraph}
							onOpen={(path) => {
								view.openEntity(path);
								setSubGraph(null);
								setFocusClosing(null);
							}}
							onClose={closeFocus}
							onClosed={() => setFocusClosing(null)}
						/>
					);
				})()}

				{/* Portalled to the body: a leaf's CSS containment would re-base
				    `position: fixed` (Obsidian's own tooltip look and layer). */}
				{nameTip
					? createPortal(
							<div className="tooltip" style={{ top: nameTip.y, left: nameTip.x }}>
								{nameTip.text}
								<div className="tooltip-arrow" />
							</div>,
							nameTip.body
						)
					: null}

				{/* The tools, at the bottom like the ones on Obsidian's own Canvas. */}
				<div className="loom-map-tools" role="toolbar" aria-label={t('view.map.tools')}>
					<IconButton
						icon="mouse-pointer-2"
						name={t('view.map.tool.select')}
						label={`${t('view.map.tool.select')}: ${t('view.map.toolHint.select')}`}
						active={tool === 'select'}
						onClick={() => pickTool('select')}
					/>
					{drawTools.map(([id, name, icon]) => (
						<IconButton
							key={id}
							icon={icon}
							name={name}
							label={`${name}: ${t(`view.map.toolHint.${id}`)}`}
							active={tool === id}
							onClick={() => pickTool(id)}
						/>
					))}
					<span className="loom-map-sep" />
					<IconButton
						icon="type"
						name={t('view.map.tool.label')}
						label={t('view.map.addLabel')}
						onClick={() => {
							pickTool('select');
							addLabel(viewMiddle());
						}}
					/>
					<IconButton
						icon="image"
						name={t('view.map.tool.image')}
						label={t('view.map.backgroundImage')}
						onClick={() => {
							pickTool('select');
							pickImage(viewMiddle());
						}}
					/>
					<label className="clickable-icon loom-icon-btn loom-map-bg">
						<Icon name="paint-bucket" />
						{bgInput}
					</label>
					{pageBg ? bgReset : null}
					<span className="loom-map-sep" />
					<IconButton icon="undo-2" label={t('view.map.undo')} onClick={undo} />
					<IconButton icon="redo-2" label={t('view.map.redo')} onClick={redo} />
					<IconButton icon="magnet" label={t('view.map.snapping')} active={!snapOff} onClick={() => setSnapOff(!snapOff)} />
					{/* What Ctrl does, for a finger. */}
					<IconButton
						icon="square-dashed-mouse-pointer"
						label={t('view.map.selectCorners')}
						active={tool === 'corners'}
						className="loom-touch-only"
						onClick={() => pickTool('corners')}
					/>
				</div>
				{more ? (
					<div className="loom-map-more" style={{ left: more.x, top: more.y }}>
						<IconButton icon="ellipsis" label={t('common.moreActions')} onClick={more.open} />
					</div>
				) : null}
				{tool !== 'select' ? <div className="loom-map-tip">{t(`view.map.toolHint.${tool}`)}</div> : null}

				{/* Elements drawer (right) — every element on the page grouped by kind,
				    so nothing is lost even when it's hard to see (an unnamed path, a
				    label faded out at this zoom). A row flies to it and selects it.
				    Slides out on hover like the Maps drawer, pins open. */}
				<ElementsPanel
					tutorialLit={tutorialStep === 'mapsElements'}
					query={elementQuery}
					clickMode={drawerClick.elements}
					open={drawerOpen.elements}
					onToggleMode={() => toggleDrawerMode('elements')}
					onToggleOpen={() => toggleDrawerOpen('elements')}
					groups={[
						{
							key: 'locations',
							title: t('view.map.elementsPanel.locations'),
							items: zones
								.filter((z) => z.location)
								.map((z) => ({
									key: z.id,
									label: locationName(z.location),
									hint: z.kind === 'road' ? t('view.map.searchKind.path') : undefined,
									active: selectedZone === z.id,
									onPick: () => goToZone(z),
								})),
						},
						{
							key: 'zones',
							title: t('view.map.elementsPanel.zones'),
							items: zones
								.filter((z) => z.kind === 'zone' && !z.location)
								.map((z) => ({
									key: z.id,
									label: z.named && z.name ? z.name : t('view.map.elementsPanel.unnamedZone'),
									hint: z.terrain && z.terrain !== 'bricks' ? t(`view.map.terrain.${z.terrain}`) : undefined,
									active: selectedZone === z.id,
									onPick: () => goToZone(z),
								})),
						},
						{
							key: 'paths',
							title: t('view.map.elementsPanel.paths'),
							items: zones
								.filter((z) => z.kind === 'road' && !z.location)
								.map((z) => ({
									key: z.id,
									label: z.named && z.name ? z.name : t('view.map.elementsPanel.unnamedPath'),
									hint:
										z.terrain === 'bricks'
											? t('view.map.pathStyle.road')
											: z.terrain === 'water'
												? t('view.map.pathStyle.river')
												: undefined,
									active: selectedZone === z.id,
									onPick: () => goToZone(z),
								})),
						},
						{
							key: 'labels',
							title: t('view.map.elementsPanel.labels'),
							items: labels.map((lb) => ({
								key: lb.id,
								label: lb.text,
								active: selectedLabel === lb.id,
								onPick: () => goToLabel(lb),
							})),
						},
						{
							key: 'images',
							title: t('view.map.elementsPanel.images'),
							items: images.map((im) => ({
								key: im.id,
								label: im.path.slice(im.path.lastIndexOf('/') + 1),
								active: selectedImage === im.id,
								onPick: () => {
									setSelectedZone(null);
									setSelectedLabel(null);
									setSelectedImage(im.id);
									flyTo(im.x + im.w / 2, im.y + im.h / 2);
								},
							})),
						},
					]}
				/>

				{/* Zone context menu (right-click, follows the zone). */}
				{menu?.kind === 'label' && menuLabel && menuPos ? (
					<LabelPanel
						key={menuLabel.id}
						label={menuLabel}
						left={menuPos.x}
						top={menuPos.y}
						focusText={menu.focus}
						sizeRange={labelSizeRange()}
						onEditStart={beginPending}
						onEditEnd={() => endPending(true)}
						onText={(text) => patchLabel(menuLabel.id, { text })}
						onTextDone={() => {
							// A label emptied out is removed (inside the same undo step).
							if (!activeLabels().find((l) => l.id === menuLabel.id)?.text.trim()) {
								putLabels(activeLabels().filter((l) => l.id !== menuLabel.id));
								setMenu(null);
							}
							endPending(true);
						}}
						onSize={(size) => patchLabel(menuLabel.id, { size })}
						onDelete={() => {
							snapshot();
							putLabels(activeLabels().filter((l) => l.id !== menuLabel.id));
							setSelectedLabel(null);
							setMenu(null);
						}}
					/>
				) : null}
				{menu?.kind === 'zone' && menuZone && menuPos ? (
					<ZonePanel
						key={menuZone.id}
						zone={menuZone}
						left={menuPos.x}
						top={menuPos.y}
						plugin={plugin}
						locationRecord={
							menuZone.location
								? plugin.indexer.resolve(menuZone.location, project.loomPath)
								: null
						}
						locationName={locationName(menuZone.location)}
						locationOptions={locationOptions}
						usedLocations={usedLocations}
						createLocation={(onCreated) => createAction(plugin, 'location', project, { onCreated })}
						mapPageOptions={mapPageOptions}
						doorPinned={new Set(menuZone.doors.map((d) => d.page))}
						onToggleDoor={(pageId) => toggleDoor(menuZone, pageId)}
						onOpenPage={(pageId) => switchMap(pageId)}
						onDoorDragStart={(pageId) => setPinDrag({ kind: 'door', target: pageId, zoneId: menuZone.id })}
						itemOptions={itemOptions}
						itemPinned={new Set(menuZone.itemPins.map((p) => p.item))}
						onToggleItem={(val) => toggleItemPin(menuZone, val)}
						onOpenItem={(target) => openTarget(target)}
						onItemDragStart={(val) => setPinDrag({ kind: 'item', target: val, zoneId: menuZone.id })}
						// Sublocations already drawn as this zone's sub-zones aren't
						// offered as nodes too.
						sublocations={sublocationsOf(menuZone)
							.map((l) => ({ value: linkTargetOf(l), label: recordLabel(l, project) }))
							.filter((o) => !zones.some((z) => z.parentZone === menuZone.id && z.location === o.value))}
						subPinned={familySubPins(menuZone)}
						onToggleSub={(loc) => toggleSubPin(menuZone, loc)}
						onOpenSub={(target) => openTarget(target)}
						onSubDragStart={(loc) => setPinDrag({ kind: 'sub', target: loc, zoneId: menuZone.id })}
						onOpenLocation={() => openLocation(menuZone.location)}
						onGripDown={(e) => {
							if (menuZone.locked) return;
							beginPending();
							const { sx, sy } = localXY(e.clientX, e.clientY);
							drag.current = { kind: 'grip', id: menuZone.id, last: toWorld(sx, sy) };
							setDragActive(true);
						}}
						onPickLocation={(target) => {
							snapshot();
							pickLocation(menuZone, target);
						}}
						onClearLocation={() => {
							snapshot();
							updateZone(menuZone.id, { location: null, node: null });
						}}
						onName={(name) => {
							beginPending();
							updateZone(menuZone.id, { name });
						}}
						onNameDone={() => endPending(true)}
						onToggleNamed={() => {
							snapshot();
							const z = menuZone;
							if (!z.named) {
								updateZone(z.id, {
									named: true,
									savedLoc: z.location ? { location: z.location, node: z.node } : z.savedLoc,
									location: null,
									node: null,
								});
								return;
							}
							// Back to the location — the remembered one, unless it's been
							// placed on another zone of this map since (one zone each).
							const back = z.savedLoc && !usedLocations.has(z.savedLoc.location) ? z.savedLoc : null;
							updateZone(z.id, {
								named: false,
								savedLoc: null,
								location: back?.location ?? null,
								node: back ? clampToZone(back.node ?? zoneCenter(z), z) : null,
							});
						}}
						onNodeSize={(size) => {
							snapshot();
							updateZone(menuZone.id, { nodeSize: size });
						}}
						onWidth={(width) => {
							beginPending();
							// Narrowing a road pulls its own node and pins back inside the
							// thinner body — otherwise they're left stranded off the road.
							updateZone(menuZone.id, { width, ...reclampToWidth(menuZone, width) });
						}}
						onResetWidth={() => {
							snapshot();
							const w = defaultRoadWidth(menuZone.startLoc, menuZone.endLoc);
							updateZone(menuZone.id, { width: w, ...reclampToWidth(menuZone, w) });
						}}
						onColor={(color) => {
							beginPending();
							updateZone(menuZone.id, { color });
						}}
						onAlpha={(alpha) => {
							beginPending();
							updateZone(menuZone.id, { alpha });
						}}
						onResetAlpha={() => {
							snapshot();
							updateZone(menuZone.id, { alpha: DEFAULT_ALPHA });
						}}
						onPreset={(patch) => {
							snapshot();
							updateZone(menuZone.id, patch);
						}}
						onFront={() => {
							snapshot();
							// Sub-zones stay on top of the zone they're in, or it would take their clicks.
							const family = zoneFamily(zonesRef.current, menuZone.id);
							commit([...zonesRef.current.filter((z) => !family.has(z)), ...family]);
						}}
						onBack={() => {
							snapshot();
							const family = zoneFamily(zonesRef.current, menuZone.id);
							const rest = zonesRef.current.filter((z) => !family.has(z));
							// Behind everything, or for a sub-zone right on top of its parent.
							const at = rest.findIndex((z) => z.id === menuZone.parentZone) + 1;
							commit([...rest.slice(0, at), ...family, ...rest.slice(at)]);
						}}
						onToggleLock={() => {
							snapshot();
							updateZone(menuZone.id, { locked: !menuZone.locked });
						}}
						onDelete={() => deleteZone(menuZone.id)}
						onRevertSub={() => {
							const parent = parentOf(menuZone);
							const loc = menuZone.location;
							if (!parent || !loc) return;
							snapshot();
							const at = clampToZone(zoneCenter(menuZone), parent);
							// What was in it stays where it is, in the parent.
							commit(
								zonesRef.current
									.filter((z) => z.id !== menuZone.id)
									.map((z) => {
										if (z.parentZone === menuZone.id) return { ...z, parentZone: parent.id };
										if (z.id !== parent.id) return z;
										return {
											...z,
											doors: [...z.doors, ...menuZone.doors.filter((d) => !z.doors.some((o) => o.page === d.page))],
											itemPins: [...z.itemPins, ...menuZone.itemPins.filter((d) => !z.itemPins.some((o) => o.item === d.item))],
											subPins: [...z.subPins, ...menuZone.subPins, { loc, x: at.x, y: at.y }],
										};
									})
							);
							setMenu(null);
							setSelectedZone(null);
						}}
					/>
				) : null}

				{/* Global (empty-space) menu — a VERTICAL list: each row is an icon plus a
				    short label. The draw tools, then labels, then the background-image
				    browser (its own window), split by separators. */}
				{menu?.kind === 'empty' && menuPos ? (
					<div ref={emptyMenuRef} className="loom-map-menu loom-map-menu-vert" style={{ left: menuPos.x, top: menuPos.y }}>
						{drawTools.map(([id, name, icon]) => menuRow(icon, name, () => pickTool(id)))}
						<div className="loom-map-menu-divider" />
						{menuRow('type', t('view.map.addLabel'), () => {
							setMenu(null);
							addLabel(menuWorld.current ?? viewMiddle());
						})}
						{menuRow('image', t('view.map.backgroundImage'), () => pickImage(menuWorld.current ?? viewMiddle()))}
						{/* Icon + swatch only (named by its tooltip), so this row doesn't
						    widen the menu. */}
						<div className="loom-map-menu-row loom-map-menu-row-static">
							<Icon name="paint-bucket" />
							{bgInput}
							{bgReset}
						</div>
					</div>
				) : null}

				{/* Background-image picker, opened from the global menu. */}
				<input
					ref={fileInputRef}
					type="file"
					accept="image/*"
					className="loom-map-file-input"
					onChange={(e) => {
						const file = e.target.files?.[0];
						const at = pendingImageAt.current ?? { x: 0, y: 0 };
						pendingImageAt.current = null;
						// Clear the value so re-picking the same file fires onChange again.
						e.target.value = '';
						if (file)
							void importImageFile(file, at).catch((err) => {
								console.error('Loom Loom: could not import', file.name, err);
								new Notice(t('view.entity.common.saveFailed'));
							});
					}}
				/>

				{tool === 'select' && zones.length === 0 && images.length === 0 && labels.length === 0 ? (
					<div className="loom-map-hint">{t('view.map.emptyHint')}</div>
				) : null}
			</div>
			</div>
		</ViewShell>
	);
}

/**
 * One zone-panel "pin list" popover — search + a scrollable list of draggable
 * rows, each with an open button and a pin-in-zone checkbox. `ZonePanel`'s
 * sublocations/doors/items palettes are this exact shape three times over,
 * differing only in labels/icons/callbacks; this is the shared body each of
 * their `openPanel === '…'` branches renders.
 */
function ZonePinList({
	columnLabel,
	searchPlaceholder,
	dragTitle,
	rowIcon,
	pinAriaLabel = t('view.map.showAsNodeAria'),
	options,
	pinned,
	query,
	onQueryChange,
	onToggle,
	onOpen,
	onDragStart,
}: {
	columnLabel: string;
	searchPlaceholder: string;
	dragTitle: string;
	rowIcon: string;
	pinAriaLabel?: string;
	options: { value: string; label: string }[];
	pinned: Set<string>;
	query: string;
	onQueryChange: (v: string) => void;
	onToggle: (value: string) => void;
	onOpen: (value: string) => void;
	onDragStart: (value: string) => void;
}): ReactElement {
	const q = query.trim().toLowerCase();
	const filtered = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
	return (
		<div className="loom-map-palette-pop loom-map-doors-pop">
			<input
				className="loom-map-subs-search"
				type="text"
				placeholder={searchPlaceholder}
				value={query}
				onChange={(e) => onQueryChange(e.target.value)}
			/>
			<div className="loom-map-subs-head">
				<span>{columnLabel}</span>
				<span>{t('view.map.columnNode')}</span>
			</div>
			<div className="loom-map-subs-list">
				{filtered.map((o) => (
					<div key={o.value} className="loom-map-doors-row loom-map-subs-row">
						<button
							className="loom-map-doors-open"
							ref={(el) => {
								if (el) setTooltip(el, dragTitle);
							}}
							draggable
							onDragStart={(e) => {
								e.dataTransfer.effectAllowed = 'copy';
								e.dataTransfer.setData('text/plain', o.value);
								// Hide the default row drag image — only the node ghost shows.
								e.dataTransfer.setDragImage(new Image(), 0, 0);
								onDragStart(o.value);
							}}
							onClick={() => onOpen(o.value)}
						>
							<Icon name={rowIcon} />
							<span>{o.label}</span>
						</button>
						<input
							type="checkbox"
							checked={pinned.has(o.value)}
							onChange={() => onToggle(o.value)}
							aria-label={pinAriaLabel}
						/>
					</div>
				))}
				{filtered.length === 0 ? <div className="loom-map-subs-more">{t('common.noMatches')}</div> : null}
			</div>
		</div>
	);
}

/** The horizontal per-zone context menu. Style settings (color + transparency)
 *  live behind the palette icon; the rest are icon-only. */
/** A size as typed/shown: whole numbers from 10 up, two decimals below. */
const fmtSize = (v: number): string => (v >= 10 ? String(Math.round(v)) : String(Math.round(v * 100) / 100));
/** Widest a path, and biggest a label, can be (map units). */
const SIZE_MAX = 5000;

/** A number box with its icon that also scrubs: press and drag inside it —
 *  up/right grows, down/left shrinks, 1% per px (so it feels the same at 2 and
 *  at 2000) or a fixed `step` per px — or click without moving to type. Clamped to min..max; reports every
 *  value live. Named for screen readers by a hidden label, not an aria-label
 *  (Obsidian would turn that into a tooltip). */
function ScrubNumber({
	icon,
	label,
	value,
	min,
	max,
	step,
	onChange,
	onEditStart,
	onEditEnd,
}: {
	icon: string;
	label: string;
	value: number;
	min: number;
	max: number;
	/** Scrub additively by this much per px (a 0–100 percentage, where a
	 *  multiplicative scrub would stick at 0). Omitted: 1% per px. */
	step?: number;
	onChange: (v: number) => void;
	/** Bracket an edit (a scrub, or typing) as one undo step. */
	onEditStart?: () => void;
	onEditEnd?: () => void;
}) {
	const scrub = useRef<{ x: number; y: number; v: number; moved: boolean } | null>(null);
	// While focused the field shows what's being typed, not the reformatted live
	// value (which would fight the caret).
	const [draft, setDraft] = useState<string | null>(null);
	const clamp = (v: number) => Math.max(min, Math.min(max, v));
	return (
		<label className="loom-map-scrub-wrap">
			<Icon name={icon} />
			<span className="loom-sr-only">{label}</span>
			<input
				className={draft === null ? 'loom-map-scrub loom-map-scrub-idle' : 'loom-map-scrub'}
				type="text"
				inputMode="decimal"
				value={draft ?? fmtSize(value)}
				onPointerDown={(e) => {
					// Not focused yet: a press is a scrub (or, without moving, a click
					// that focuses for typing). Once focused it's a normal text field.
					if (e.button !== 0 || draft !== null) return;
					e.preventDefault();
					e.currentTarget.setPointerCapture(e.pointerId);
					scrub.current = { x: e.clientX, y: e.clientY, v: value, moved: false };
				}}
				onPointerMove={(e) => {
					const sc = scrub.current;
					if (!sc) return;
					const d = e.clientX - sc.x - (e.clientY - sc.y);
					if (!sc.moved && Math.abs(d) < 3) return;
					if (!sc.moved) {
						sc.moved = true;
						onEditStart?.();
					}
					onChange(clamp(step ? sc.v + d * step : sc.v * Math.pow(1.01, d)));
				}}
				onPointerUp={(e) => {
					const sc = scrub.current;
					scrub.current = null;
					if (!sc) return;
					if (sc.moved) onEditEnd?.();
					else {
						e.currentTarget.focus();
						e.currentTarget.select();
					}
				}}
				onFocus={() => {
					setDraft(fmtSize(value));
					onEditStart?.();
				}}
				onChange={(e) => {
					setDraft(e.target.value);
					const v = parseFloat(e.target.value.replace(',', '.'));
					if (v > 0 || v === min) onChange(clamp(v));
				}}
				onBlur={() => {
					setDraft(null);
					onEditEnd?.();
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter') e.currentTarget.blur();
				}}
			/>
		</label>
	);
}

/** Right-click panel for a free label: its text, its size (map units, a
 *  ScrubNumber) and delete. Both fields apply live. */
function LabelPanel({
	label,
	left,
	top,
	focusText,
	sizeRange,
	onEditStart,
	onEditEnd,
	onText,
	onTextDone,
	onSize,
	onDelete,
}: {
	label: MapLabel;
	left: number;
	top: number;
	focusText: boolean;
	/** Sizes the label stays visible at somewhere in the page's zoom range. */
	sizeRange: [number, number];
	/** Bracket a live edit as one undo step. */
	onEditStart: () => void;
	onEditEnd: () => void;
	onText: (text: string) => void;
	onTextDone: () => void;
	onSize: (size: number) => void;
	onDelete: () => void;
}) {
	const textRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (focusText) textRef.current?.select();
	}, [focusText]);
	const rootRef = useRef<HTMLDivElement>(null);
	useKeepInMap(rootRef);
	return (
		<div ref={rootRef} className="loom-map-menu loom-map-zone-menu" style={{ left, top }}>
			<input
				ref={textRef}
				className="loom-map-label-text"
				type="text"
				aria-label={t('view.map.labelMenu.text')}
				value={label.text}
				onFocus={onEditStart}
				onChange={(e) => onText(e.target.value)}
				onBlur={onTextDone}
				onKeyDown={(e) => {
					if (e.key === 'Enter') e.currentTarget.blur();
				}}
			/>
			<span className="loom-map-sep" />
			<ScrubNumber
				icon="a-large-small"
				label={t('view.map.labelMenu.size')}
				value={label.size}
				min={sizeRange[0]}
				max={sizeRange[1]}
				onChange={onSize}
				onEditStart={onEditStart}
				onEditEnd={onEditEnd}
			/>
			<span className="loom-map-sep" />
			<IconButton icon="trash-2" label={t('view.map.labelMenu.delete')} danger onClick={onDelete} />
		</div>
	);
}

function ZonePanel({
	zone,
	left,
	top,
	plugin,
	locationRecord,
	locationName,
	locationOptions,
	usedLocations,
	createLocation,
	mapPageOptions,
	doorPinned,
	onToggleDoor,
	onOpenPage,
	onDoorDragStart,
	itemOptions,
	itemPinned,
	onToggleItem,
	onOpenItem,
	onItemDragStart,
	sublocations,
	subPinned,
	onToggleSub,
	onOpenSub,
	onSubDragStart,
	onGripDown,
	onPickLocation,
	onOpenLocation,
	onClearLocation,
	onName,
	onNameDone,
	onToggleNamed,
	onNodeSize,
	onWidth,
	onResetWidth,
	onColor,
	onAlpha,
	onResetAlpha,
	onPreset,
	onFront,
	onBack,
	onToggleLock,
	onDelete,
	onRevertSub,
}: {
	zone: MapZone;
	left: number;
	top: number;
	plugin: LoomLoomPlugin;
	locationRecord: EntityRecord | null;
	locationName: string;
	locationOptions: { value: string; label: string }[];
	usedLocations: Set<string>;
	/** The location picker's "New location". */
	createLocation: (onCreated: (file: TFile) => void) => ReturnType<typeof createAction>;
	mapPageOptions: { value: string; label: string }[];
	doorPinned: Set<string>;
	onToggleDoor: (pageId: string) => void;
	onOpenPage: (pageId: string) => void;
	onDoorDragStart: (pageId: string) => void;
	itemOptions: { value: string; label: string }[];
	itemPinned: Set<string>;
	onToggleItem: (itemTarget: string) => void;
	onOpenItem: (target: string) => void;
	onItemDragStart: (itemTarget: string) => void;
	sublocations: { value: string; label: string }[];
	subPinned: Set<string>;
	onToggleSub: (loc: string) => void;
	onOpenSub: (target: string) => void;
	onSubDragStart: (loc: string) => void;
	onGripDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
	onPickLocation: (target: string) => void;
	onOpenLocation: () => void;
	onClearLocation: () => void;
	/** Sets the zone's name (name mode — a zone with no location). */
	onName: (name: string) => void;
	onNameDone: () => void;
	/** Switches between the linked location and the name. */
	onToggleNamed: () => void;
	onNodeSize: (size: NodeSizePreset) => void;
	onWidth: (width: number) => void;
	onResetWidth: () => void;
	onColor: (color: string) => void;
	onAlpha: (alpha: number) => void;
	onResetAlpha: () => void;
	/** Applies a terrain / path-style preset (colour, opacity, texture). */
	onPreset: (patch: Partial<MapZone>) => void;
	/** Stacking order among this page's zones and paths. */
	onFront: () => void;
	onBack: () => void;
	onToggleLock: () => void;
	onDelete: () => void;
	/** A sub-zone only: back to a sublocation node in its parent zone. */
	onRevertSub: () => void;
}) {
	// Only one popover (style / doors / items / sublocations) is open at a time.
	const [openPanel, setOpenPanel] = useState<'style' | 'doors' | 'items' | 'subs' | null>(null);
	const togglePanel = (p: 'style' | 'doors' | 'items' | 'subs') =>
		setOpenPanel((cur) => (cur === p ? null : p));
	const [subQuery, setSubQuery] = useState('');
	const [itemQuery, setItemQuery] = useState('');
	const [doorQuery, setDoorQuery] = useState('');
	// Editing the association: unassociated zones show the search directly;
	// associated ones show the location as a clickable chip + a square-pen.
	const [editingLoc, setEditingLoc] = useState(false);
	const isRoad = zone.kind === 'road';
	const showSearch = !zone.location || editingLoc;
	const rootRef = useRef<HTMLDivElement>(null);
	useKeepInMap(rootRef);

	return (
		<div ref={rootRef} className="loom-map-menu loom-map-zone-menu" style={{ left, top }}>
			{/* Grip — a drag handle, not a button (no hover box, grab cursor). */}
			<button
				className="clickable-icon loom-icon-btn loom-map-grip"
				aria-label={zone.locked ? t('view.map.zoneAria.locked') : t('view.map.zoneAria.moveZone')}
				disabled={zone.locked}
				onPointerDown={onGripDown}
			>
				<Icon name="grip" />
			</button>
			{/* Location or name — one button cycles which identity the zone uses;
			    the other is kept for when it's switched back. A sub-zone's
			    location is fixed: it's the sublocation it was made from. */}
			{zone.parentZone ? null : (
				<IconButton
					icon={zone.named ? 'tag' : 'map-pin'}
					label={zone.named ? t('view.map.zoneAria.useLocation') : t('view.map.zoneAria.useName')}
					onClick={() => {
						setEditingLoc(false);
						onToggleNamed();
					}}
				/>
			)}
			{/* Location association — a road is its own zone too, so it can carry
			    its own location just like a polygon zone (its start/end endpoints
			    are separate, drawing-only). */}
			{zone.named ? (
				<div className="loom-map-loc loom-map-loc-search">
					<input
						className="loom-map-zone-name-input"
						type="text"
						placeholder={t('view.map.zoneAria.namePlaceholder')}
						value={zone.name}
						onChange={(e) => onName(e.target.value)}
						onBlur={onNameDone}
						onKeyDown={(e) => {
							if (e.key === 'Enter') e.currentTarget.blur();
						}}
					/>
				</div>
			) : showSearch ? (
				<div className="loom-map-loc loom-map-loc-search">
					<SearchableSelect
						// Keyed on the association state so clearing remounts it empty
						// (its query is seeded on mount, not reset in place).
						key={`${zone.location ?? ''}:${editingLoc}`}
						placeholder={t('view.map.zoneAria.associateLocationPlaceholder')}
						// Don't offer a location that's already placed on this map
						// (except this zone's own current one).
						options={locationOptions.filter(
							(o) => o.value === zone.location || !usedLocations.has(o.value)
						)}
						initialQuery={editingLoc ? locationName : ''}
						// Only grab the caret when changing a link on purpose (the pen
						// button) — a fresh zone may well be terrain, not a location.
						autoFocus={editingLoc}
						action={createLocation((file) => {
							onPickLocation(file.basename);
							setEditingLoc(false);
						})}
						onPick={(target) => {
							onPickLocation(target);
							setEditingLoc(false);
						}}
					/>
					{editingLoc ? (
						<IconButton
							icon="eraser"
							label={t('view.entity.faction.clearLocation')}
							onClick={() => {
								onClearLocation();
								setEditingLoc(false);
							}}
						/>
					) : null}
				</div>
			) : (
				<div className="loom-map-loc">
					<EntityChip plugin={plugin} record={locationRecord} label={locationName} onOpen={onOpenLocation} />
					{zone.parentZone ? (
						<IconButton
							icon="circle-dot"
							label={t('view.map.zoneAria.turnBackIntoNode')}
							onClick={onRevertSub}
						/>
					) : (
						<IconButton
							icon="square-pen"
							label={t('view.map.zoneAria.changeLocation')}
							onClick={() => setEditingLoc(true)}
						/>
					)}
				</div>
			)}
			<span className="loom-map-sep" />
			{/* Sublocations of the zone’s location, shown as nodes inside it. */}
			{sublocations.length > 0 ? (
				<div className="loom-map-palette">
					<IconButton
						icon="list"
						label={t('view.map.zoneAria.sublocationsInZone')}
						active={openPanel === 'subs'}
						onClick={() => togglePanel('subs')}
					/>
					{openPanel === 'subs' ? (
						<ZonePinList
							columnLabel={t('view.map.columnLocation')}
							searchPlaceholder={t('view.map.searchSublocations')}
							dragTitle={t('view.map.dragTitleNode')}
							rowIcon="map-pin"
							options={sublocations}
							pinned={subPinned}
							query={subQuery}
							onQueryChange={setSubQuery}
							onToggle={onToggleSub}
							onOpen={onOpenSub}
							onDragStart={onSubDragStart}
						/>
					) : null}
				</div>
			) : null}
			{/* Doors: portal links to other map pages. */}
			<div className="loom-map-palette">
				<IconButton
					icon="door-open"
					label={t('view.map.zoneAria.doorsToOtherMaps')}
					active={openPanel === 'doors'}
					onClick={() => togglePanel('doors')}
				/>
				{openPanel === 'doors' ? (
					<ZonePinList
						columnLabel={t('view.map.columnMap')}
						searchPlaceholder={t('view.map.searchMapPages')}
						dragTitle={t('view.map.dragTitleDoor')}
						rowIcon="door-open"
						pinAriaLabel={t('view.map.showDoorAria')}
						options={mapPageOptions}
						pinned={doorPinned}
						query={doorQuery}
						onQueryChange={setDoorQuery}
						onToggle={onToggleDoor}
						onOpen={onOpenPage}
						onDragStart={onDoorDragStart}
					/>
				) : null}
			</div>
			{/* Items dropped inside the zone. */}
			<div className="loom-map-palette">
				<IconButton
					icon="gem"
					label={t('view.map.zoneAria.itemsInZone')}
					active={openPanel === 'items'}
					onClick={() => togglePanel('items')}
				/>
				{openPanel === 'items' ? (
					<ZonePinList
						columnLabel={t('view.map.columnItem')}
						searchPlaceholder={t('view.map.searchItems')}
						dragTitle={t('view.map.dragTitleNode')}
						rowIcon="gem"
						options={itemOptions}
						pinned={itemPinned}
						query={itemQuery}
						onQueryChange={setItemQuery}
						onToggle={onToggleItem}
						onOpen={onOpenItem}
						onDragStart={onItemDragStart}
					/>
				) : null}
			</div>
			<span className="loom-map-sep" />
			{/* Group: node size + style + lock. */}
			{zone.location ? (
				<label className="loom-map-size-btn" aria-label={t('view.map.zoneAria.nodeSize')}>
					<select
						className="loom-map-size"
						value={zone.nodeSize}
						onChange={(e) => onNodeSize(e.target.value as NodeSizePreset)}
					>
						{SIZE_OPTIONS.map(([v, l]) => (
							<option key={v} value={v}>
								{l()}
							</option>
						))}
					</select>
				</label>
			) : null}
			<div className="loom-map-palette">
				<IconButton
					icon="palette"
					label={t('view.map.zoneAria.style')}
					active={openPanel === 'style'}
					onClick={() => togglePanel('style')}
				/>
				{openPanel === 'style' ? (
					<div className="loom-map-palette-pop">
						{/* Presets: a polygon's terrain (colour + texture), a path's kind. */}
						<div className="loom-map-palette-row">
							<span>{isRoad ? t('view.map.zoneAria.pathStyle') : t('view.map.zoneAria.terrain')}</span>
							<div className="loom-map-presets">
								{isRoad
									? (Object.keys(PATH_STYLES) as (keyof typeof PATH_STYLES)[]).map((key) => {
											const ps = PATH_STYLES[key];
											const color = ps.color ?? plugin.settings.mapsColor;
											return (
												<IconButton
													icon={ps.icon}
													label={t(`view.map.pathStyle.${key}`)}
													active={zone.terrain === ps.texture}
													key={key}
													onClick={() => onPreset({ color, alpha: ps.alpha, terrain: ps.texture })}
												/>
											);
										})
									: (
										<>
											<IconButton
												icon="square"
												label={t('view.map.terrain.plain')}
												active={zone.terrain === null}
												// Plain = the map's own default look, not just "no texture".
												onClick={() =>
													onPreset({ terrain: null, color: plugin.settings.mapsColor, alpha: DEFAULT_ALPHA })
												}
											/>
											{(Object.keys(TERRAINS) as Terrain[]).map((key) => (
												<IconButton
													icon={TERRAINS[key].icon}
													label={t(`view.map.terrain.${key}`)}
													active={zone.terrain === key}
													key={key}
													onClick={() =>
														onPreset({ terrain: key, color: TERRAINS[key].color, alpha: TERRAINS[key].alpha })
													}
												/>
											))}
										</>
									)}
							</div>
						</div>
						<label className="loom-map-palette-row">
							<span>{t('view.map.zoneAria.color')}</span>
							<input
								type="color"
								value={zone.color}
								onChange={(e) => onColor(e.target.value)}
								className="loom-map-color"
							/>
						</label>
						<div className="loom-map-palette-row">
							<span>{t('view.map.zoneAria.opacity')}</span>
							<ScrubNumber
								icon="blend"
								label={t('view.map.zoneAria.opacity')}
								value={Math.round(zone.alpha * 100)}
								min={0}
								max={100}
								step={1}
								onChange={(v) => onAlpha(Math.round(v) / 100)}
							/>
							<IconButton
								icon="rotate-ccw"
								label={t('view.map.zoneAria.resetTransparency')}
								onClick={onResetAlpha}
							/>
						</div>
						{isRoad ? (
							<div className="loom-map-palette-row">
								<span>{t('view.map.zoneAria.width')}</span>
								<ScrubNumber
									icon="move-horizontal"
									label={t('view.map.zoneAria.width')}
									value={zone.width}
									min={0.5}
									max={SIZE_MAX}
									onChange={onWidth}
								/>
								<IconButton
									icon="rotate-ccw"
									label={t('view.map.zoneAria.resetWidth')}
									onClick={onResetWidth}
								/>
							</div>
						) : null}
					</div>
				) : null}
			</div>
			<span className="loom-map-sep" />
			<IconButton icon="arrow-up-to-line" label={t('view.map.zoneAria.bringToFront')} onClick={onFront} />
			<IconButton icon="arrow-down-to-line" label={t('view.map.zoneAria.sendToBack')} onClick={onBack} />
			<span className="loom-map-sep" />
			<IconButton
				icon={zone.locked ? 'lock' : 'lock-open'}
				label={zone.locked ? t('view.map.zoneAria.unlockZone') : t('view.map.zoneAria.lockZone')}
				active={zone.locked}
				onClick={onToggleLock}
			/>
			<span className="loom-map-sep" />
			<IconButton icon="trash-2" label={t('view.map.zoneAria.deleteZone')} danger onClick={onDelete} />
		</div>
	);
}

type Drawer = 'maps' | 'elements';
/** Up to this many maps are seen at a glance, without a search. */
const FEW_PAGES = 6;
const DRAWER_MODE_KEY = 'loom-map-drawer-click';

/** A drawer's root classes: pinned stays out; click mode turns hover-opening
 *  off and is out only while `open`. */
const drawerClass = (right: boolean, pinned: boolean, clickMode: boolean, open: boolean): string =>
	[
		'loom-map-panel',
		right ? 'loom-map-panel-right' : '',
		pinned ? 'loom-map-panel-pinned' : '',
		clickMode ? 'loom-map-panel-click' : '',
		clickMode && open ? 'loom-map-panel-open' : '',
	]
		.filter(Boolean)
		.join(' ');

/** In click mode, a click on the drawer's tab or hover margin (not its card)
 *  toggles it; where it opens on hover, a click on the tab keeps it out. */
const drawerTabClick =
	(clickMode: boolean, onToggleOpen: () => void, togglePin: () => void) => (e: ReactMouseEvent<HTMLDivElement>) => {
		const at = e.target as HTMLElement;
		if (at.closest('.loom-map-panel-inner')) return;
		if (clickMode) onToggleOpen();
		else if (at.closest('.loom-map-panel-edge')) togglePin();
	};

/** A drawer's tab at the edge of the map, with its name. */
function DrawerTab({ icon, name, out }: { icon: string; name: string; out: boolean }) {
	return (
		<button className="clickable-icon loom-edge-tab loom-map-panel-edge" aria-expanded={out}>
			<Icon name={icon} />
			<span>{name}</span>
		</button>
	);
}

/** A drawer header's opening-mode + pin buttons. */
function DrawerButtons({
	pinned,
	onPin,
	clickMode,
	onToggleMode,
}: {
	pinned: boolean;
	onPin: () => void;
	clickMode: boolean;
	onToggleMode: () => void;
}) {
	return (
		<>
			<IconButton
				icon="mouse-pointer-click"
				label={clickMode ? t('view.map.drawerMode.click') : t('view.map.drawerMode.hover')}
				active={clickMode}
				onClick={onToggleMode}
			/>
			<IconButton
				icon="pin"
				label={pinned ? t('view.map.unpinPanel') : t('view.map.pinPanelOpen')}
				active={pinned}
				onClick={onPin}
			/>
		</>
	);
}

/** Right-click on a drawer's empty space or its tab toggles its pin (like its
 *  pin button); rows, buttons and fields keep their own right-click. */
function pinOnEmptyRightClick(togglePin: () => void) {
	return (e: ReactMouseEvent<HTMLDivElement>) => {
		if ((e.target as HTMLElement).closest('button:not(.loom-map-panel-edge), input, .loom-map-page-row')) return;
		e.preventDefault();
		togglePin();
	};
}

/** Right-hand drawer listing every element on the page, grouped by kind, each
 *  group collapsible (empty groups left out) — the Maps drawer mirrored: a tab
 *  on the right edge, slides out on hover, pins open. */
function ElementsPanel({
	tutorialLit,
	query,
	clickMode,
	open,
	onToggleMode,
	onToggleOpen,
	groups,
}: {
	/** The tutorial's Elements step lights the drawer. */
	tutorialLit: boolean;
	/** The map search's text: only matching elements are listed. */
	query: string;
	clickMode: boolean;
	open: boolean;
	onToggleMode: () => void;
	onToggleOpen: () => void;
	groups: {
		key: string;
		title: string;
		items: { key: string; label: string; hint?: string; active: boolean; onPick: () => void }[];
	}[];
}) {
	const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
	const [pinned, setPinned] = useState(false);
	const q = query.trim().toLowerCase();
	const shown = groups
		.map((g) => (q ? { ...g, items: g.items.filter((it) => it.label.toLowerCase().includes(q)) } : g))
		.filter((g) => g.items.length > 0);
	return (
		<div
			className={drawerClass(true, pinned, clickMode, open)}
			onClick={drawerTabClick(clickMode, onToggleOpen, () => setPinned((v) => !v))}
			onContextMenu={pinOnEmptyRightClick(() => setPinned((v) => !v))}
			data-tutorial-target={tutorialLit ? '' : undefined}
		>
			<div className="loom-map-panel-inner">
			<div className="loom-map-panel-head">
				<span className="loom-map-panel-title">{t('view.map.elementsPanel.title')}</span>
				<div className="loom-shell-spacer" />
				<DrawerButtons
					pinned={pinned}
					onPin={() => setPinned((v) => !v)}
					clickMode={clickMode}
					onToggleMode={onToggleMode}
				/>
			</div>
			<div className="loom-map-panel-list">
				{shown.map((g) => {
					const isCollapsed = collapsed.has(g.key);
					return (
						<div key={g.key} className="loom-map-elements-group">
							<button
								className="clickable-icon loom-map-elements-head"
								aria-expanded={!isCollapsed}
								onClick={() =>
									setCollapsed((cur) => {
										const next = new Set(cur);
										if (next.has(g.key)) next.delete(g.key);
										else next.add(g.key);
										return next;
									})
								}
							>
								<Caret open={!isCollapsed} />
								<span>{g.title}</span>
								<span className="loom-map-elements-count">{g.items.length}</span>
							</button>
							{isCollapsed
								? null
								: g.items
										.slice()
										.sort((a, b) => a.label.localeCompare(b.label))
										.map((it) => (
											<button
												key={it.key}
												className={it.active ? 'clickable-icon loom-map-elements-row is-active' : 'clickable-icon loom-map-elements-row'}
												onClick={it.onPick}
											>
												<span>{it.label}</span>
												{it.hint ? <span className="loom-combo-hint">{it.hint}</span> : null}
											</button>
										))}
						</div>
					);
				})}
				{shown.length === 0 ? (
					<div className="loom-map-panel-empty">{q ? t('common.noMatches') : t('view.map.elementsPanel.empty')}</div>
				) : null}
			</div>
			</div>
			<DrawerTab icon="shapes" name={t('view.map.elementsPanel.title')} out={pinned || open} />
		</div>
	);
}

/** Left navigator for a project's map pages: slides out on hover, pins open, has
 *  its own name search, and supports drag-to-nest (folder-like). */
function MapsPanel({
	plugin,
	pages,
	activeId,
	onSwitch,
	onCreate,
	onRename,
	onDelete,
	onNest,
	onPageDragStart,
	onPageDragEnd,
	clickMode,
	open,
	onToggleMode,
	onToggleOpen,
}: {
	plugin: LoomLoomPlugin;
	pages: MapPage[];
	activeId: string;
	onSwitch: (id: string) => void;
	onCreate: (parentId?: string | null) => void;
	onRename: (id: string, name: string) => void;
	onDelete: (id: string) => void;
	onNest: (dragId: string, targetId: string | null) => void;
	/** A page row started dragging — dropped on a zone it becomes a door
	 *  (never for the active page: a door to the map you're on goes nowhere). */
	onPageDragStart: (id: string) => void;
	onPageDragEnd: () => void;
	/** Opening mode — on hover, or on click (`open` then says whether it's out). */
	clickMode: boolean;
	open: boolean;
	onToggleMode: () => void;
	onToggleOpen: () => void;
}) {
	const [pinned, setPinned] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [renaming, setRenaming] = useState<string | null>(null);
	const [renameText, setRenameText] = useState('');
	const renameField = useRef<HTMLInputElement>(null);
	const [dragId, setDragId] = useState<string | null>(null);
	// A page id, the sentinel 'root', or null (nothing hovered).
	const [dropTarget, setDropTarget] = useState<string | null>(null);
	const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

	const byOrder = (a: MapPage, b: MapPage) => a.order - b.order || a.name.localeCompare(b.name);
	const childrenOf = (id: string | null) => pages.filter((p) => p.parentId === id).sort(byOrder);
	const q = query.trim().toLowerCase();
	const matches = q ? pages.filter((p) => p.name.toLowerCase().includes(q)).sort(byOrder) : null;

	// The lowest free "New map N" (frees up when an N is renamed away).
	const nextAutoName = () => {
		const used = new Set(pages.map((p) => p.name));
		let n = 1;
		while (used.has(t('view.map.newMapNumbered', { n }))) n++;
		return t('view.map.newMapNumbered', { n });
	};
	const nameExists = (name: string, exceptId: string) =>
		pages.some((p) => p.id !== exceptId && p.name === name);
	const dedupName = (base: string) => {
		let n = 2;
		while (pages.some((p) => p.name === `${base} ${n}`)) n++;
		return `${base} ${n}`;
	};

	// A freshly created page has an empty name — drop straight into renaming it,
	// cursor in the field (auto-named "New map N" if left blank).
	useEffect(() => {
		const pending = pages.find((p) => p.name === '');
		if (pending && renaming !== pending.id) {
			setRenameText('');
			setRenaming(pending.id);
		}
	}, [pages, renaming]);

	const startRename = (p: MapPage) => {
		setRenameText(p.name);
		setRenaming(p.id);
	};
	const commitRename = () => {
		const id = renaming;
		if (!id) return;
		const text = renameText.trim();
		if (text === '') {
			// Blank → auto-name (only a just-created page can be blank).
			onRename(id, nextAutoName());
			setRenaming(null);
			return;
		}
		if (nameExists(text, id)) {
			// Duplicate → offer a de-duplicated name, or keep editing on cancel.
			const suggestion = dedupName(text);
			new ConfirmModal(
				plugin.app,
				t('view.map.nameExistsTitle'),
				t('view.map.nameExistsDetail', { name: text }),
				() => {
					onRename(id, suggestion);
					setRenaming(null);
				},
				t('view.map.createNamed', { name: suggestion }),
				undefined,
				false
			)
				.setCloseCallback(() => renameField.current?.focus())
				.open();
			return;
		}
		onRename(id, text);
		setRenaming(null);
	};
	const cancelRename = () => {
		const id = renaming;
		if (!id) return;
		// A never-named page can't be left nameless — auto-name it.
		if (pages.find((p) => p.id === id)?.name === '') onRename(id, nextAutoName());
		setRenaming(null);
	};
	const toggleCollapse = (id: string) =>
		setCollapsed((s) => {
			const n = new Set(s);
			if (n.has(id)) n.delete(id);
			else n.add(id);
			return n;
		});
	const pageMenu = (p: MapPage): ObsidianMenu => {
		const menu = new ObsidianMenu();
		menu.addItem((i) => i.setTitle(t('view.map.newMapInside')).setIcon('plus').onClick(() => onCreate(p.id)));
		menu.addItem((i) => i.setTitle(t('view.list.rename')).setIcon('pencil').onClick(() => startRename(p)));
		menu.addItem((i) =>
			i
				.setTitle(t('project.common.delete'))
				.setIcon('trash-2')
				.setWarning(true)
				.onClick(() =>
					new ConfirmModal(
						plugin.app,
						t('view.map.deleteMapTitle'),
						t('view.map.deleteMapDetail', { name: p.name }),
						() => onDelete(p.id),
						t('project.common.delete')
					).open()
				)
		);
		// Keep the panel from auto-hiding while the menu is up.
		setMenuOpen(true);
		menu.onHide(() => setMenuOpen(false));
		return menu;
	};

	const nested = pages.some((p) => p.parentId !== null);
	const row = (p: MapPage, depth: number, flat: boolean): ReactElement => {
		const kids = flat ? [] : childrenOf(p.id);
		const isCollapsed = collapsed.has(p.id);
		return (
			<div key={p.id}>
				<div
					className={
						'loom-map-page-row' +
						(p.id === activeId ? ' loom-map-page-active' : '') +
						(dropTarget === p.id ? ' loom-map-page-drop' : '')
					}
					style={{ paddingLeft: `${6 + depth * 14}px` }}
					draggable={renaming !== p.id}
					onDragStart={(e) => {
						e.dataTransfer.effectAllowed = 'copyMove';
						setDragId(p.id);
						if (p.id !== activeId) onPageDragStart(p.id);
					}}
					onDragEnd={() => {
						setDragId(null);
						setDropTarget(null);
						onPageDragEnd();
					}}
					onDragOver={(e) => {
						if (dragId && dragId !== p.id) {
							e.preventDefault();
							setDropTarget(p.id);
						}
					}}
					onDragLeave={() => setDropTarget((cur) => (cur === p.id ? null : cur))}
					onDrop={(e) => {
						e.preventDefault();
						e.stopPropagation();
						if (dragId) onNest(dragId, p.id);
						setDragId(null);
						setDropTarget(null);
					}}
					onClick={() => {
						if (renaming !== p.id) onSwitch(p.id);
					}}
					onDoubleClick={() => startRename(p)}
					onContextMenu={(e) => {
						e.preventDefault();
						pageMenu(p).showAtMouseEvent(e.nativeEvent);
					}}
				>
					{kids.length > 0 ? (
						<CaretButton
							open={!isCollapsed}
							label={isCollapsed ? t('common.expand') : t('common.collapse')}
							onClick={() => toggleCollapse(p.id)}
						/>
					) : nested ? (
						<span className="loom-map-page-caret-empty" />
					) : null}
					{renaming === p.id ? (
						<input
							ref={renameField}
							className="loom-map-page-rename"
							type="text"
							placeholder={t('view.map.newMap')}
							value={renameText}
							autoFocus
							onChange={(e) => setRenameText(e.target.value)}
							onBlur={commitRename}
							onKeyDown={(e) => {
								if (e.key === 'Enter') {
									// Leaving the field commits, once this key press is over: the
									// question about a taken name would be answered by the same Enter.
									e.preventDefault();
									e.stopPropagation();
									const input = e.currentTarget;
									input.win.setTimeout(() => input.blur(), 0);
								}
								if (e.key === 'Escape') cancelRename();
							}}
							onClick={(e) => e.stopPropagation()}
						/>
					) : (
						<>
							<NameLink text={p.name} onOpen={() => onSwitch(p.id)} />
							<MoreButton menu={() => pageMenu(p)} />
						</>
					)}
				</div>
				{kids.length > 0 && !isCollapsed ? kids.map((k) => row(k, depth + 1, false)) : null}
			</div>
		);
	};

	// Stay open while pinned, while a context menu is up, or while renaming — so a
	// right-click menu or the rename field doesn't slide the panel shut.
	const forceOpen = pinned || menuOpen || renaming !== null;
	return (
		<div
			className={drawerClass(false, forceOpen, clickMode, open)}
			onClick={drawerTabClick(clickMode, onToggleOpen, () => setPinned((v) => !v))}
			onContextMenu={pinOnEmptyRightClick(() => setPinned((v) => !v))}
		>
			<div className="loom-map-panel-inner">
				<div className="loom-map-panel-head">
					<span className="loom-map-panel-title">{mapsLabel()}</span>
					<div className="loom-shell-spacer" />
					<IconButton icon="plus" label={t('view.map.newMap')} onClick={() => onCreate(null)} />
					<DrawerButtons
						pinned={pinned}
						onPin={() => setPinned((v) => !v)}
						clickMode={clickMode}
						onToggleMode={onToggleMode}
					/>
				</div>
				{pages.length > FEW_PAGES ? (
					<SearchField placeholder={t('view.map.searchMapsPlaceholder')} value={query} onChange={setQuery} />
				) : null}
				<div
					className="loom-map-panel-list"
					onDragOver={(e) => {
						if (dragId) {
							e.preventDefault();
							setDropTarget('root');
						}
					}}
					onDrop={(e) => {
						e.preventDefault();
						if (dragId) onNest(dragId, null);
						setDragId(null);
						setDropTarget(null);
					}}
				>
					{(matches ?? childrenOf(null)).map((p) => row(p, 0, matches !== null))}
					{pages.length === 0 ? <div className="loom-map-panel-empty">{t('view.map.noMaps')}</div> : null}
				</div>
			</div>
			<DrawerTab icon="map" name={mapsLabel()} out={forceOpen || open} />
		</div>
	);
}

/** Maps-specific hierarchy for the focus graph (top → bottom): the region sits
 *  straight above, then the focus and any other main locations (maps are about
 *  places), then sublocations, items, quests, characters, factions, events,
 *  sessions. */
function focusLayerOf(rec: EntityRecord): number {
	switch (rec.type) {
		case 'region':
			return -1;
		case 'location':
			return rec.parentLocation ? 1 : 0;
		case 'item':
			return 2;
		case 'quest':
			return 3;
		case 'character':
			return 4;
		case 'faction':
			return 5;
		default: {
			const role = roleOf(rec.type);
			return role === 'beat' ? 6 : role === 'anchor' ? 7 : 4;
		}
	}
}
const FG_STAGGER = 0.06; // per-layer delay fraction for the web-growth ripple
/** The focus graph's zoom range, as on-screen node scale (unit × k). */
const FG_ZOOM: [number, number] = [0.2, 4];
const FG_LABEL_PX = 13; // label size in unit space (scaled by the view's node unit)

// --- Focus-graph geometry (all in UNIT space — one unit = the regular node
// radius; the renderer multiplies everything by the focused zone's drawn marker
// unit, so the graph sizes like the markers it grows out of).
// The numbers mirror the main graph's routing constants (see graph/layout.ts), so
// a focus graph reads exactly like the main one: diagonal exits into a vertical
// trunk lane, an optional horizontal run in the band above the target row, and a
// diagonal entry that fans across the target's side.
const FG_U = NODE_SIZE_PRESETS.regular;
const FG_V_GAP = 6 * FG_U; // minimum row spacing (bands grow past it on demand)
const FG_H_GAP = 4.4 * FG_U; // horizontal spacing within a row
const FG_STAGGER_Y = 2.1 * FG_U; // checker offset so labels on a row don't collide
const FG_LANE_GAP = 0.62 * FG_U; // min distance between parallel vertical trunks
const FG_LINE_GAP = 0.62 * FG_U; // min distance between parallel horizontal runs
const FG_DEPART = 2.1 * FG_U; // exit diagonal's drop to the trunk top
const FG_APPROACH = 2.1 * FG_U; // base approach line above the target row
const FG_FAN_GAP = 0.82 * FG_U; // spread between neighboring entry diagonals
const FG_FAN_MAX = 3.2 * FG_U; // half-width one node side offers its fan
const FG_U_TOP = 1.7 * FG_U; // first same-row U lane below its row
const FG_BAND_MID = 1.4 * FG_U; // gap between a band's U block and its run block
const FG_TRUNK_CLEAR = 1.6 * FG_U; // x clearance a trunk keeps from nodes it passes
const FG_CORNER = 6; // bend rounding radius
/** Entry-fan spacing for `n` connections on one node side: full FG_FAN_GAP while
 *  they fit, evenly compressed once the side's capacity is exceeded. */
const fgFanStep = (n: number) =>
	n <= Math.floor((2 * FG_FAN_MAX) / FG_FAN_GAP) + 1 ? FG_FAN_GAP : (2 * FG_FAN_MAX) / (n - 1);

/** Lanes for spans packed lowest-first in start order — `packLanes`
 *  (graph/routing.ts) with every item floored at `first`. */
function laneIndices<T>(items: T[], span: (t: T) => [number, number], first = 0): Map<T, number> {
	return packLanes(
		items.slice().sort((p, q) => span(p)[0] - span(q)[0]),
		span,
		() => first
	);
}

/** One routed focus-graph connection, in unit space relative to the focus node.
 *  Mirrors the main graph's edge grammar (`EdgeRoute` in graph/routing.ts): a
 *  cross-row `fan` (diagonal out → vertical trunk → optional horizontal run →
 *  diagonal in) or a same-row `rowU`. */
type FGRoute = { a: string; b: string } &
	(
		| { kind: 'fan'; laneOX: number; departOY: number; approachOY: number; fanOff: number }
		| { kind: 'rowU'; uOY: number; offA: number; offB: number }
	);

/** Focus graph — the clicked location's connected entities laid out in a
 *  maps-specific per-type hierarchy (locations highest). Rendered in WORLD space
 *  (the parent wraps it in the camera transform), so it pans and zooms with the
 *  map while the map behind it stays dimmed. Edges follow the main graph's
 *  orthogonal grammar with diagonal ends (see FGRoute); parallel trunks and runs
 *  are held apart by FG_LANE_GAP / FG_LINE_GAP so lines never overlap. On open the
 *  nodes grow out of the focus location like a web (`focusNeighborhood` gives the
 *  records + edges; we do our own layered placement + routing). The group is
 *  click-through except the nodes: double-click a connected node to open it, click
 *  the focus node (or Esc) to hide. */
function FocusGraphLayer({
	plugin,
	project,
	focusPath,
	nodeWorld,
	unit: openUnit,
	mapCamera,
	version,
	closing,
	onOpen,
	onClose,
	onClosed,
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	focusPath: string;
	nodeWorld: { x: number; y: number };
	/** World px per unit — the focused zone's drawn marker unit, so the graph is
	 *  sized like the markers it grows out of. Taken once, when it opens. */
	unit: number;
	/** The map's camera: the graph's own camera starts there (so it grows out of
	 *  the clicked node) and glides back to it as the graph closes. */
	mapCamera: { tx: number; ty: number; k: number };
	/** Index version — recompute the neighborhood when the vault changes. */
	version: number;
	/** True while the graph should play its reverse (retract) animation. */
	closing: boolean;
	onOpen: (path: string) => void;
	onClose: () => void;
	/** Called once the closing animation has finished (unmount time). */
	onClosed: () => void;
}) {
	// Its own layer over the map, with its own camera — panned, zoomed and
	// spring-dragged like the main graph, while the dimmed map stays put.
	const [unit] = useState(openUnit);
	const svgRef = useRef<SVGSVGElement>(null);
	const [cam, setCam] = useState(mapCamera);
	const camRef = useRef(cam);
	camRef.current = cam;
	const camAnim = useCameraAnimation(camRef, setCam);
	const mapCameraRef = useRef(mapCamera);
	mapCameraRef.current = mapCamera;
	useEffect(() => {
		if (closing) camAnim.animate(mapCameraRef.current);
		// Glides back once, as closing starts.
	}, [closing]);
	// On-screen node size (unit × k) kept within FG_ZOOM.
	useCanvasZoom(svgRef, (by, from, to) => {
		camAnim.cancel();
		setCam((c) => zoomAt(c, by, from, to, FG_ZOOM[0] / unit, FG_ZOOM[1] / unit));
	});
	const dispRef = useRef(new Map<string, Displacement>());
	const springRaf = useRef(0);
	useEffect(() => () => window.cancelAnimationFrame(springRaf.current), []);
	const [, setTick] = useState(0);
	const dragRef = useRef<{
		id: string;
		pointerId: number;
		startX: number;
		startY: number;
		moved: boolean;
		holdTimer: number;
		held: boolean;
	} | null>(null);
	const panRef = useRef<PanState | null>(null);

	// Web progress: 0→1 on open (nodes grow out), current→0 on close (retract).
	const [prog, setProg] = useState(0);
	const progRef = useRef(0);
	progRef.current = prog;
	const onClosedRef = useRef(onClosed);
	onClosedRef.current = onClosed;
	useEffect(() => {
		const from = closing ? progRef.current : 0;
		const to = closing ? 0 : 1;
		const DUR = closing ? 260 : 420;
		if (!closing) setProg(0);
		const start = performance.now();
		let raf = 0;
		const step = (now: number) => {
			const frac = Math.min(1, (now - start) / DUR);
			setProg(from + (to - from) * frac);
			if (frac < 1) raf = window.requestAnimationFrame(step);
			else if (closing) onClosedRef.current();
		};
		raf = window.requestAnimationFrame(step);
		return () => window.cancelAnimationFrame(raf);
	}, [closing, focusPath]);

	// Layout is a set of layer-relative OFFSETS from the focus in unit space
	// (independent of both the clicked world point and the current scale — the
	// renderer applies `nodeWorld` and `unit`), plus the routed edges.
	const layout = useMemo(() => {
		const { records, edges } = focusNeighborhood(plugin, focusPath);
		const focus = records.find((r) => r.path === focusPath);
		if (!focus) return null;
		const rOf = (rec: EntityRecord) => plugin.settings.nodeSizes[rec.type] ?? FG_U;
		const shortLen = (rec: EntityRecord) => Math.min(22, recordLabel(rec, project).length);
		const byLayer = new Map<number, EntityRecord[]>();
		for (const rec of records) {
			const L = rec.path === focusPath ? 0 : focusLayerOf(rec);
			(byLayer.get(L) ?? byLayer.set(L, []).get(L)!).push(rec);
		}
		type Slot = { ox: number; oy: number; layer: number; r: number; rec: EntityRecord; isFocus: boolean };
		const slots = new Map<string, Slot>();
		/** Layers whose row is checkered — their U lanes sit below the deeper half. */
		const staggeredLayers = new Set<number>();
		for (const [L, recs] of byLayer) {
			// Ordered left→right: layer 0 fans the focus at center; others are a row.
			let ordered: EntityRecord[];
			const xOf = new Map<string, number>();
			if (L === 0) {
				const others = recs.filter((r) => r.path !== focusPath).sort((a, b) => a.name.localeCompare(b.name));
				xOf.set(focusPath, 0);
				others.forEach((rec, j) => {
					const side = j % 2 === 0 ? 1 : -1;
					xOf.set(rec.path, side * (Math.floor(j / 2) + 1) * FG_H_GAP);
				});
				ordered = [focus, ...others].sort((a, b) => (xOf.get(a.path) ?? 0) - (xOf.get(b.path) ?? 0));
			} else {
				ordered = recs.slice().sort((a, b) => a.name.localeCompare(b.name));
				const m = ordered.length;
				ordered.forEach((rec, i) => xOf.set(rec.path, (i - (m - 1) / 2) * FG_H_GAP));
			}
			// Checker the row only when labels would overlap at this spacing. Both the
			// labels and the spacing scale with `unit`, so the test is scale-invariant.
			const maxLabelW = Math.max(0, ...ordered.map((r) => shortLen(r) * FG_LABEL_PX * 0.6));
			const stagger = ordered.length > 1 && maxLabelW > FG_H_GAP;
			if (stagger) staggeredLayers.add(L);
			ordered.forEach((rec, rank) => {
				const isFocus = rec.path === focusPath;
				slots.set(rec.path, {
					ox: xOf.get(rec.path) ?? 0,
					// Real y is assigned once the band heights are known (below).
					oy: stagger && !isFocus && rank % 2 === 1 ? FG_STAGGER_Y : 0,
					layer: L,
					r: rOf(rec),
					rec,
					isFocus,
				});
			});
		}

		// --- Edge classification -------------------------------------------------
		// Cross-row edges become fans (upper = the shallower layer); same-row pairs
		// become a U through the band below their row.
		type Fan = { a: string; b: string; laneOX: number; fanOff: number; needsRun: boolean; runLane: number };
		type Row = { a: string; b: string; uLane: number; offA: number; offB: number };
		const fans: Fan[] = [];
		const rows: Row[] = [];
		for (const e of edges) {
			const sa = slots.get(e.a);
			const sb = slots.get(e.b);
			if (!sa || !sb) continue;
			if (sa.layer === sb.layer) {
				rows.push({ a: e.a, b: e.b, uLane: 0, offA: 0, offB: 0 });
				continue;
			}
			const upFirst = sa.layer < sb.layer;
			fans.push({
				a: upFirst ? e.a : e.b,
				b: upFirst ? e.b : e.a,
				laneOX: 0,
				fanOff: 0,
				needsRun: false,
				runLane: 0,
			});
		}
		const slotOf = (id: string) => slots.get(id) as Slot;

		// --- Trunk lanes ---------------------------------------------------------
		// A trunk wants to sit midway between its endpoints (symmetric diagonals at
		// both ends). A trunk that spans several rows first steps clear of the nodes
		// it would pass through; then every trunk whose row span overlaps another's
		// is pushed to keep at least FG_LANE_GAP, so parallel verticals never merge.
		const desiredX = new Map<Fan, number>();
		for (const f of fans) {
			const sa = slotOf(f.a);
			const sb = slotOf(f.b);
			let x = (sa.ox + sb.ox) / 2;
			if (sb.layer - sa.layer > 1) {
				for (let guard = 0; guard < 8; guard++) {
					const hit = [...slots.values()].find(
						(s) => s.layer > sa.layer && s.layer < sb.layer && Math.abs(x - s.ox) < s.r + FG_TRUNK_CLEAR
					);
					if (!hit) break;
					x = x >= hit.ox ? hit.ox + hit.r + FG_TRUNK_CLEAR : hit.ox - hit.r - FG_TRUNK_CLEAR;
				}
			}
			desiredX.set(f, x);
		}
		const laid: { x: number; lo: number; hi: number }[] = [];
		for (const f of fans.slice().sort((p, q) => (desiredX.get(p) ?? 0) - (desiredX.get(q) ?? 0))) {
			const lo = slotOf(f.a).layer;
			const hi = slotOf(f.b).layer;
			let x = desiredX.get(f) ?? 0;
			for (let pass = 0; pass <= laid.length; pass++) {
				let moved = false;
				for (const p of laid) {
					if (p.hi <= lo || p.lo >= hi) continue; // spans don't share a band
					if (Math.abs(x - p.x) < FG_LANE_GAP - 0.01) {
						x = p.x + FG_LANE_GAP;
						moved = true;
					}
				}
				if (!moved) break;
			}
			f.laneOX = x;
			laid.push({ x, lo, hi });
		}

		// --- Entry diagonals -----------------------------------------------------
		// Everything arriving at one node fans across its side, ordered by trunk x.
		const byTarget = new Map<string, Fan[]>();
		for (const f of fans) (byTarget.get(f.b) ?? byTarget.set(f.b, []).get(f.b)!).push(f);
		for (const group of byTarget.values()) {
			group.sort((p, q) => p.laneOX - q.laneOX);
			const step = fgFanStep(group.length);
			group.forEach((f, j) => {
				f.fanOff = (j - (group.length - 1) / 2) * step;
				f.needsRun = Math.abs(slotOf(f.b).ox + f.fanOff - f.laneOX) > LANE_EPSILON;
				// A near-aligned fan collapses to a TRUE vertical (entry snapped onto the
				// trunk). The renderer's own epsilon works in world px, so without this a
				// hairline run would reappear at large element scales.
				if (!f.needsRun) f.fanOff = f.laneOX - slotOf(f.b).ox;
			});
		}

		// --- Horizontal run lanes + same-row U lanes -----------------------------
		// Overlapping runs (or Us) get separate lanes; the band heights below then
		// make room for however many lanes each row ended up needing.
		const maxRun = new Map<number, number>();
		const runsByLayer = new Map<number, Fan[]>();
		for (const f of fans) {
			if (!f.needsRun) continue;
			const L = slotOf(f.b).layer;
			(runsByLayer.get(L) ?? runsByLayer.set(L, []).get(L)!).push(f);
		}
		for (const [L, group] of runsByLayer) {
			const lanes = laneIndices(
				group,
				(f) => {
					const bx = slotOf(f.b).ox + f.fanOff;
					return [Math.min(bx, f.laneOX), Math.max(bx, f.laneOX)];
				},
				1
			);
			for (const [f, lane] of lanes) {
				f.runLane = lane;
				maxRun.set(L, Math.max(maxRun.get(L) ?? 0, lane));
			}
		}
		const maxU = new Map<number, number>();
		const usByLayer = new Map<number, Row[]>();
		for (const r of rows) {
			const L = slotOf(r.a).layer;
			(usByLayer.get(L) ?? usByLayer.set(L, []).get(L)!).push(r);
		}
		for (const [L, group] of usByLayer) {
			const lanes = laneIndices(group, (r) => {
				const ax = slotOf(r.a).ox;
				const bx = slotOf(r.b).ox;
				return [Math.min(ax, bx), Math.max(ax, bx)];
			});
			for (const [r, lane] of lanes) {
				r.uLane = lane;
				maxU.set(L, Math.max(maxU.get(L) ?? 0, lane));
			}
		}
		// U turn points fan across each node's side, exactly like entry diagonals.
		const uEnds = new Map<string, { row: Row; atA: boolean; otherX: number }[]>();
		for (const r of rows) {
			for (const atA of [true, false]) {
				const id = atA ? r.a : r.b;
				const otherX = slotOf(atA ? r.b : r.a).ox;
				(uEnds.get(id) ?? uEnds.set(id, []).get(id)!).push({ row: r, atA, otherX });
			}
		}
		for (const ends of uEnds.values()) {
			ends.sort((p, q) => p.otherX - q.otherX);
			const step = fgFanStep(ends.length);
			ends.forEach((end, j) => {
				const off = (j - (ends.length - 1) / 2) * step;
				if (end.atA) end.row.offA = off;
				else end.row.offB = off;
			});
		}

		// --- Row y ---------------------------------------------------------------
		// Rows grow outward from the focus (which stays at the map node, y = 0). A
		// band is at least FG_V_GAP tall and taller when it has to hold the upper
		// row's U lanes plus the lower row's approach/run lanes.
		const bandHeight = (upperL: number, lowerL: number): number => {
			const nU = usByLayer.has(upperL) ? (maxU.get(upperL) ?? 0) + 1 : 0;
			const nRun = maxRun.get(lowerL) ?? 0;
			const stag = staggeredLayers.has(upperL) ? FG_STAGGER_Y : 0;
			const need =
				stag +
				FG_U_TOP +
				nU * FG_LINE_GAP +
				(nU > 0 ? FG_BAND_MID : 0) +
				(nRun + 1) * FG_LINE_GAP +
				FG_APPROACH;
			return Math.max(FG_V_GAP, need);
		};
		const Ls = [...byLayer.keys()].sort((a, b) => a - b);
		const rowY = new Map<number, number>([[0, 0]]);
		let prev = 0;
		for (const L of Ls) {
			if (L <= 0) continue;
			rowY.set(L, (rowY.get(prev) ?? 0) + bandHeight(prev, L));
			prev = L;
		}
		prev = 0;
		for (const L of [...Ls].reverse()) {
			if (L >= 0) continue;
			rowY.set(L, (rowY.get(prev) ?? 0) - bandHeight(L, prev));
			prev = L;
		}
		for (const s of slots.values()) s.oy += rowY.get(s.layer) ?? 0;

		// --- Concrete routes ------------------------------------------------------
		const routes: FGRoute[] = [];
		for (const f of fans) {
			const sa = slotOf(f.a);
			const sb = slotOf(f.b);
			// Approach lines hang off the flat row line (not the staggered node), so a
			// checkered row can't push two runs onto the same y.
			const approachOY = (rowY.get(sb.layer) ?? 0) - FG_APPROACH - f.runLane * FG_LINE_GAP;
			// The exit diagonal never overshoots its own approach line (a node
			// staggered down sits closer to it than a full FG_DEPART drop).
			const drop = Math.min(FG_DEPART, Math.max(2, (approachOY - sa.oy) * 0.45));
			routes.push({
				kind: 'fan',
				a: f.a,
				b: f.b,
				laneOX: f.laneOX,
				departOY: sa.oy + drop,
				approachOY,
				fanOff: f.fanOff,
			});
		}
		for (const r of rows) {
			const L = slotOf(r.a).layer;
			const base = (rowY.get(L) ?? 0) + (staggeredLayers.has(L) ? FG_STAGGER_Y : 0);
			routes.push({
				kind: 'rowU',
				a: r.a,
				b: r.b,
				uOY: base + FG_U_TOP + r.uLane * FG_LINE_GAP,
				offA: r.offA,
				offB: r.offB,
			});
		}
		return { slots, routes };
	}, [plugin, project, focusPath, version]);

	if (!layout) return null;
	const { slots, routes } = layout;

	const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
	// Layer distance from the focus (0) drives the ripple; region (−1) and deep
	// layers reveal after the focus.
	const layerProg = (layer: number) => {
		const startAt = Math.abs(layer) * FG_STAGGER;
		return easeOut(Math.max(0, Math.min(1, (prog - startAt) / (1 - startAt))));
	};
	// A node's live (animated) world position + its reveal progress. Unit space →
	// world: offsets and radii scale by `unit` (the zone's marker unit), so the
	// graph is proportional to the zone it grows out of.
	const posOf = (id: string) => {
		const s = slots.get(id);
		if (!s) return null;
		const np = s.isFocus ? Math.max(prog, layerProg(0)) : layerProg(s.layer);
		const d = dispRef.current.get(id);
		return {
			x: nodeWorld.x + s.ox * unit * np + (d?.dx ?? 0) * np,
			y: nodeWorld.y + s.oy * unit * np + (d?.dy ?? 0) * np,
			np,
			r: s.r * unit,
			rec: s.rec,
			isFocus: s.isFocus,
		};
	};
	const labelPx = FG_LABEL_PX * unit;

	const startSpring = () => runSpring(dispRef, springRaf, () => setTick((t) => t + 1));
	const endDrag = (e: ReactPointerEvent) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId) return null;
		window.clearTimeout(drag.holdTimer);
		dragRef.current = null;
		const d = dispRef.current.get(drag.id);
		if (d) d.dragging = false;
		if (drag.moved) startSpring();
		else dispRef.current.delete(drag.id);
		return drag;
	};
	const onNodeDown = (id: string, e: ReactPointerEvent<SVGGElement>) => {
		if (e.button !== 0 || closing) return;
		e.stopPropagation();
		e.currentTarget.setPointerCapture(e.pointerId);
		camAnim.cancel();
		// A still press-and-hold glides the camera to the node, at the main
		// graph's focus zoom (on-screen size, so divided by the unit).
		const holdTimer = window.setTimeout(() => {
			const drag = dragRef.current;
			const el = svgRef.current;
			const p = posOf(id);
			if (!drag || drag.id !== id || drag.moved || !el || !p) return;
			drag.held = true;
			camAnim.animate(focusCamera(p, el.clientWidth, el.clientHeight, plugin.settings.graphFocusZoom / unit));
		}, HOLD_MS);
		dragRef.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false, holdTimer, held: false };
		const d = dispRef.current.get(id) ?? { dx: 0, dy: 0, vx: 0, vy: 0, dragging: true };
		d.dragging = true;
		dispRef.current.set(id, d);
	};
	const onNodeMove = (e: ReactPointerEvent<SVGGElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId) return;
		const dx = e.clientX - drag.startX;
		const dy = e.clientY - drag.startY;
		if (!drag.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
		if (!drag.moved) window.clearTimeout(drag.holdTimer);
		drag.moved = true;
		const d = dispRef.current.get(drag.id);
		if (!d) return;
		d.dx = dx / camRef.current.k;
		d.dy = dy / camRef.current.k;
		setTick((t) => t + 1);
	};

	return (
		<svg
			ref={svgRef}
			className="loom-map-focusgraph-layer"
			style={closing ? { pointerEvents: 'none' } : undefined}
			onContextMenu={(e) => e.preventDefault()}
			onPointerDown={(e) => {
				if (e.button !== 0) return;
				camAnim.cancel();
				e.currentTarget.setPointerCapture(e.pointerId);
				panRef.current = {
					pointerId: e.pointerId,
					startX: e.clientX,
					startY: e.clientY,
					tx0: camRef.current.tx,
					ty0: camRef.current.ty,
					moved: false,
				};
			}}
			onPointerMove={(e) => panMove(panRef, e, setCam)}
			onPointerUp={() => {
				// A plain click on empty space closes the graph; a drag pans it.
				const pan = panRef.current;
				panRef.current = null;
				if (pan && !pan.moved) onClose();
			}}
			onPointerCancel={() => (panRef.current = null)}
		>
		<g transform={`translate(${cam.tx},${cam.ty}) scale(${cam.k})`} className="loom-map-focusgraph">
			{routes.map((rt) => {
				const a = posOf(rt.a);
				const b = posOf(rt.b);
				if (!a || !b) return null;
				// One progress for the whole edge, so the route's lanes and its
				// endpoints grow out of the focus together.
				const op = Math.min(a.np, b.np);
				if (op <= 0.001) return null;
				const sx = unit * op;
				const route: EdgeRoute =
					rt.kind === 'fan'
						? {
								kind: 'fan',
								laneX: nodeWorld.x + rt.laneOX * sx,
								departY: nodeWorld.y + rt.departOY * sx,
								approachY: nodeWorld.y + rt.approachOY * sx,
								fanOffset: rt.fanOff * sx,
							}
						: {
								kind: 'rowU',
								uY: nodeWorld.y + rt.uOY * sx,
								offA: rt.offA * sx,
								offB: rt.offB * sx,
							};
				return (
					<path
						key={rt.kind + rt.a + '|' + rt.b}
						className="loom-map-focusgraph-edge"
						d={roundedPath(
							edgePoints(route, { x: a.x, y: a.y }, { x: b.x, y: b.y }),
							FG_CORNER * unit
						)}
						strokeWidth={2 * unit}
						opacity={op}
					/>
				);
			})}
			{[...slots.keys()].map((id) => {
				const p = posOf(id);
				if (!p || p.np <= 0.001) return null;
				const r = p.r * p.np;
				const label = recordLabel(p.rec, project);
				const short = label.length > 22 ? label.slice(0, 21).trimEnd() + '…' : label;
				return (
					<g
						key={id}
						className="loom-map-node loom-map-focusgraph-node"
						opacity={p.np}
						onPointerDown={(e) => onNodeDown(id, e)}
						onPointerMove={onNodeMove}
						onPointerUp={(e) => {
							const drag = endDrag(e);
							if (drag && !drag.moved && !drag.held && p.isFocus) onClose();
						}}
						onPointerCancel={endDrag}
						onDoubleClick={() => (p.isFocus ? undefined : onOpen(id))}
					>
						{short !== label ? <title>{label}</title> : null}
						<circle cx={p.x} cy={p.y} r={r} fill={plugin.settings.nodeColors[p.rec.type]} className="loom-map-node-dot" />
						{p.isFocus ? (
							<g
								transform={`translate(${p.x},${p.y}) scale(${r / 13}) translate(-12,-12)`}
								fill="var(--text-on-accent, #fff)"
								fillOpacity={0.92}
							>
								<path d={SPARKLE_PATH} />
							</g>
						) : null}
						{p.np > 0.6 ? (
							<text
								x={p.x}
								y={p.y + r + labelPx + 2}
								textAnchor="middle"
								className="loom-map-node-label"
								style={{ fontSize: `${labelPx}px` }}
							>
								{short}
							</text>
						) : null}
					</g>
				);
			})}
		</g>
		</svg>
	);
}
