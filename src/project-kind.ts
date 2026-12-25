import { BOOK_ICON, ENTITY_TYPES, EntityType, SCRIPT_ICON } from './types';
import { t } from './i18n';

/**
 * Project kinds — the per-project "mode" that reshapes the plugin for a
 * different workflow. Stored in the project's .loom config, picked at setup
 * and switchable afterwards.
 *
 * The rule this module exists to enforce: **a kind is a config layer over the
 * shared data model, never a fork.** Acts and Scenes are their own entity
 * types (they carry genuinely different fields from Sessions and Events), but
 * the shared machinery — chronological columns, graph layout, timeline strip,
 * list/entity page shells — never names a type literally. It asks for the
 * project's *role* types instead (`roleType(kind, 'anchor')`), so one
 * implementation serves both, and the parts that really do differ gate on
 * `features(kind)` rather than on `type === 'session'`.
 */

export const PROJECT_KINDS = ['player', 'gm', 'writer'] as const;

export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const DEFAULT_PROJECT_KIND: ProjectKind = 'player';

export function isProjectKind(value: unknown): value is ProjectKind {
	return typeof value === 'string' && (PROJECT_KINDS as readonly string[]).includes(value);
}

/** A Writer project's own sub-mode, picked at setup alongside `kind` and
 *  never both at once in one project (a Fountain script and a prose Book
 *  would need two coexisting anchor/beat chronologies in one project — see
 *  `roleType`'s doc comment for why that's deliberately not supported).
 *  Meaningless outside `kind === 'writer'`; every other kind ignores it. */
export const WRITER_MODES = ['script', 'prose'] as const;
export type WriterMode = (typeof WRITER_MODES)[number];
export const DEFAULT_WRITER_MODE: WriterMode = 'script';

export function isWriterMode(value: unknown): value is WriterMode {
	return typeof value === 'string' && (WRITER_MODES as readonly string[]).includes(value);
}

export interface ProjectKindMeta {
	label: string;
	/** Lucide icon name. */
	icon: string;
}

export const PROJECT_KIND_META: Record<ProjectKind, ProjectKindMeta> = {
	player: {
		label: 'Player',
		icon: 'dices',
	},
	gm: {
		label: 'Game Master',
		icon: 'drama',
	},
	writer: {
		label: 'Writer',
		icon: 'feather',
	},
};

/** A project's folder: `<loomRoot>/<kind folder>/<name>`. The kind folder is
 *  the English label on purpose — a folder name must not change with the
 *  interface language. */
export function projectFolderPath(loomRoot: string, kind: ProjectKind, name: string): string {
	return `${loomRoot}/${PROJECT_KIND_META[kind].label}/${name}`;
}

/** `PROJECT_KIND_META[kind].label` is the English source string; every DISPLAY
 *  read goes through this, mirroring `entityLabel`/`entityPlural` in `types.ts`. */
export function projectKindLabel(kind: ProjectKind): string {
	return t(`projectKind.${kind}.label`);
}

/** What a new project can be: a kind, with Writer's two ways of writing told
 *  apart. Each has its own tutorial project. */
export const PROJECT_FORMS = ['player', 'gm', 'writer-script', 'writer-prose'] as const;
export type ProjectForm = (typeof PROJECT_FORMS)[number];

export const PROJECT_FORM_META: Record<ProjectForm, { kind: ProjectKind; writerMode: WriterMode; icon: string }> = {
	player: { kind: 'player', writerMode: DEFAULT_WRITER_MODE, icon: PROJECT_KIND_META.player.icon },
	gm: { kind: 'gm', writerMode: DEFAULT_WRITER_MODE, icon: PROJECT_KIND_META.gm.icon },
	'writer-script': { kind: 'writer', writerMode: 'script', icon: SCRIPT_ICON },
	'writer-prose': { kind: 'writer', writerMode: 'prose', icon: BOOK_ICON },
};

export function projectForm(kind: ProjectKind, writerMode: WriterMode): ProjectForm {
	return kind === 'writer' ? `writer-${writerMode}` : kind;
}

export function projectFormLabel(form: ProjectForm): string {
	return t(`projectForm.${form}.label`);
}

/** Who it's for, in a line. */
export function projectFormDescription(form: ProjectForm): string {
	return t(`projectForm.${form}.description`);
}

/**
 * The structural role a type plays in the chronological layout: the `anchor`
 * owns a column (Session / Act), the `beat` stacks beneath one (Event /
 * Scene / Chapter). A type has exactly one role regardless of kind, so
 * record-only code can ask `roleOf(record.type)` without resolving a
 * project. Writer/Prose reuses the SAME anchor (`act`) Writer/Script uses —
 * a project is always exclusively one Writer sub-mode or the other, never
 * both, so there's no ambiguity within one project — with `chapter`
 * substituting for `scene` as the beat. Both Writer sub-modes are the
 * two-tier Act(anchor)/beat shape every other kind already has; neither
 * needs a third structural tier for "Book".
 */
export type TypeRole = 'anchor' | 'beat';

const ROLE_TYPES: Record<ProjectKind, Record<TypeRole, EntityType>> = {
	player: { anchor: 'session', beat: 'event' },
	gm: { anchor: 'session', beat: 'event' },
	writer: { anchor: 'act', beat: 'scene' },
};
const WRITER_PROSE_ROLE_TYPES: Record<TypeRole, EntityType> = { anchor: 'act', beat: 'chapter' };

const TYPE_ROLES: Partial<Record<EntityType, TypeRole>> = {
	session: 'anchor',
	act: 'anchor',
	event: 'beat',
	scene: 'beat',
	chapter: 'beat',
};

/** The entity type playing `role` in this kind of project. `writerMode` only
 *  matters for `kind === 'writer'`; every other kind ignores it. */
export function roleType(kind: ProjectKind, role: TypeRole, writerMode: WriterMode = DEFAULT_WRITER_MODE): EntityType {
	if (kind === 'writer' && writerMode === 'prose') return WRITER_PROSE_ROLE_TYPES[role];
	return ROLE_TYPES[kind][role];
}

/** The role `type` plays, or null for types outside the chronological layout. */
export function roleOf(type: EntityType): TypeRole | null {
	return TYPE_ROLES[type] ?? null;
}

/** Types an event's session note can involve: every non-chronology type
 *  except the Decision Point grouping layer. */
export function isInvolvableType(type: EntityType): boolean {
	return roleOf(type) === null && type !== 'decisionPoint';
}

/** Every type playing `role` across all kinds — for code that must accept a
 *  record from any project without knowing its kind (e.g. link resolution). */
export const ANCHOR_TYPES: readonly EntityType[] = ENTITY_TYPES.filter((t) => TYPE_ROLES[t] === 'anchor');
export const BEAT_TYPES: readonly EntityType[] = ENTITY_TYPES.filter((t) => TYPE_ROLES[t] === 'beat');

/**
 * Which entity types exist in a kind of project. The registry in types.ts
 * holds every type the plugin knows; this is what a given project shows in its
 * nav rail, home wheel, create picker and graph filters. Types are listed in
 * display order.
 */
const KIND_TYPES: Record<ProjectKind, readonly EntityType[]> = {
	player: ['character', 'location', 'region', 'faction', 'item', 'quest', 'event', 'session'],
	gm: ['character', 'location', 'region', 'faction', 'item', 'quest', 'event', 'decisionPoint', 'session'],
	// Writer events are background history: they sit on the World timeline and
	// never in the script or the book.
	writer: ['character', 'location', 'region', 'faction', 'item', 'quest', 'event', 'scene', 'act'],
};
const WRITER_PROSE_TYPES: readonly EntityType[] = ['character', 'location', 'region', 'faction', 'item', 'quest', 'event', 'chapter', 'act'];

export function typesFor(kind: ProjectKind, writerMode: WriterMode = DEFAULT_WRITER_MODE): readonly EntityType[] {
	if (kind === 'writer' && writerMode === 'prose') return WRITER_PROSE_TYPES;
	return KIND_TYPES[kind];
}

/**
 * What a kind switches on. Every flag guards a block of UI or behaviour that
 * genuinely differs between workflows — never mere wording, which `typesFor`
 * and the type registry already cover.
 */
export interface KindFeatures {
	/** Session attendance (which PCs were present) and the PC-death gating that
	 *  hangs off it. Meaningless without a table of players. */
	attendance: boolean;
	/** The virtual "Group" (the party): its page, rail/home entries and the
	 *  Group option in involve pickers. Built on the PC tag, so party-only. */
	group: boolean;
	/** PC life state on the character page: Alive / Active and the death-session
	 *  picker. A cast member in a story isn't "away from the party", and their
	 *  death is a scene rather than a flag — so writer projects don't show it. */
	pcLifecycle: boolean;
	/** Which characters `pcLifecycle`'s Alive + death-session tracking applies
	 *  to (meaningless when `pcLifecycle` is false). `'pc'`: PC-tagged
	 *  characters only. `'all'`: every character — tracking any character's
	 *  fate, not just a PC's, is useful in both Player and GM projects (a
	 *  GM's Special Conditions, "Character is alive", also depend on it for
	 *  NPCs). The Active (away-from-the-party) tick is unaffected by this —
	 *  it stays PC-only regardless. */
	characterLifecycleScope: 'pc' | 'all';
	/** GM: an event's planning status pill (Planned/Happened/Lore, plus the
	 *  system-only Locked state), the Improvised tick, Decision Points, and
	 *  Special Conditions. */
	eventPlanning: boolean;
	/** Writer/Script: the project's Fountain script and everything parsed out
	 *  of it. Writer/Prose has its own separate project-root file (the
	 *  Book, see `book` below) instead — the two are mutually exclusive, so
	 *  this is never true alongside `book`. */
	script: boolean;
	/** Writer/Prose: the project's Book file and everything parsed out of it
	 *  — the prose-grammar analogue of `script` above. Mutually exclusive
	 *  with it (never both true in one project). */
	book: boolean;
	/** Anchors are ordered by their date (sessions happen on a day) or by their
	 *  manual sequence (acts are ordered, not dated). */
	anchorOrder: 'date' | 'sequence';
}

const KIND_FEATURES: Record<ProjectKind, KindFeatures> = {
	player: {
		attendance: true,
		group: true,
		pcLifecycle: true,
		characterLifecycleScope: 'all',
		eventPlanning: false,
		script: false,
		book: false,
		anchorOrder: 'date',
	},
	gm: {
		attendance: true,
		group: true,
		pcLifecycle: true,
		characterLifecycleScope: 'all',
		eventPlanning: true,
		script: false,
		book: false,
		anchorOrder: 'date',
	},
	writer: {
		attendance: false,
		group: false,
		pcLifecycle: false,
		characterLifecycleScope: 'pc',
		eventPlanning: false,
		script: true,
		book: false,
		anchorOrder: 'sequence',
	},
};

/** `writerMode` only matters for `kind === 'writer'`: Prose flips `script`
 *  off and `book` on (no `.fountain` file/UI, a Book file/UI instead) —
 *  every other flag is the same for both Writer sub-modes. */
export function featuresOf(kind: ProjectKind, writerMode: WriterMode = DEFAULT_WRITER_MODE): KindFeatures {
	const base = KIND_FEATURES[kind];
	if (kind === 'writer' && writerMode === 'prose') return { ...base, script: false, book: true };
	return base;
}

/**
 * Convenience wrappers taking a project config directly. Typed structurally on
 * `{ kind, writerMode? }` so this module never has to import calendar.ts
 * (which imports this one). `undefined` falls back to the default kind, for
 * the handful of spots that render before a project has resolved.
 */
type KindHolder = { kind: ProjectKind; writerMode?: WriterMode } | undefined;

function kindOf(config: KindHolder): ProjectKind {
	return config?.kind ?? DEFAULT_PROJECT_KIND;
}

function writerModeOf(config: KindHolder): WriterMode {
	return config?.writerMode ?? DEFAULT_WRITER_MODE;
}

export function projectTypes(config: KindHolder): readonly EntityType[] {
	return typesFor(kindOf(config), writerModeOf(config));
}

export function projectRoleType(config: KindHolder, role: TypeRole): EntityType {
	return roleType(kindOf(config), role, writerModeOf(config));
}

export function features(config: KindHolder): KindFeatures {
	return featuresOf(kindOf(config), writerModeOf(config));
}
