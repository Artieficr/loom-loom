import type { ProjectConfig } from './calendar';
import type { ProjectKind, WriterMode } from './project-kind';
import { parseProjectConfig, serializeProjectConfig } from './calendar';
import { t } from './i18n';
import type { ProjectDef } from './indexer';
import type LoomLoomPlugin from './main';
import { editVaultFile } from './write-queue';

/**
 * The guided tutorial: an ordered chain of steps per project kind, its
 * progress kept in the project's .loom config so pausing (or closing
 * Obsidian) resumes at the same step. Views read the current step to show
 * their cue and mark what the spotlight leaves lit (`data-tutorial-target`);
 * each step completes on reaching a page or a state (see `advanceTutorial`'s
 * callers).
 */
export const TUTORIAL_STEPS = [
	'openSession',
	'sessionAttendance',
	'sessionEvents',
	'openGroup',
	'groupMembers',
	'openEvent',
	'eventStatus',
	'eventDecisionPoint',
	'eventConditions',
	'openDoc',
	'openIdeas',
	'ideasCard',
	'openOutline',
	'openBeat',
	'sceneHeading',
	'beatWrite',
	'openLocations',
	'locationNotes',
	'locationSublocations',
	'locationRelationships',
	'openGraph',
	'graphSelect',
	'graphPanel',
	'graphBack',
	'graphFocus',
	'graphPin',
	'graphFilter',
	'graphTimeline',
	'graphTimelineDrag',
	'graphTimelineWorld',
	'graphTimelineClose',
	'graphAnimate',
	'graphCreate',
	'openMaps',
	'mapsZoom',
	'mapsFocus',
	'mapsDraw',
	'mapsLink',
	'mapsSnap',
	'mapsElements',
] as const;

export type TutorialStep = (typeof TUTORIAL_STEPS)[number];

/** What kind of page a view is, for routing the user to the current step. */
export type TutorialPage =
	| 'home'
	| 'doc'
	| 'scene'
	| 'sceneList'
	| 'location'
	| 'locationList'
	| 'session'
	| 'sessionList'
	| 'event'
	| 'eventList'
	| 'group'
	| 'graph'
	| 'map'
	| 'entity'
	| 'other';

/** Player and Game Master: a session and its events, then the party. */
const SESSION_STEPS: readonly TutorialStep[] = [
	'openSession',
	'sessionAttendance',
	'sessionEvents',
	'openGroup',
	'groupMembers',
];
/** Game Master only: planning an event. */
const GM_STEPS: readonly TutorialStep[] = ['openEvent', 'eventStatus', 'eventDecisionPoint', 'eventConditions'];
/** Writer only: the script/book, its acts and scenes (or chapters). */
const WRITER_STEPS: readonly TutorialStep[] = TUTORIAL_STEPS.slice(
	TUTORIAL_STEPS.indexOf('openDoc'),
	TUTORIAL_STEPS.indexOf('openLocations')
);

export interface TutorialState {
	/** null = not started yet (the kind's first step). */
	step: TutorialStep | null;
	paused: boolean;
	/** Root of the user's own project, offered to open once the tutorial is
	 *  finished (absent when it was started from the command). */
	openAfter?: string;
}

/** A bundled tutorial project (tutorial-project.ts): one per project type,
 *  and per Writer mode. */
export type TutorialKind = 'writer-script' | 'writer-prose' | 'player' | 'gm';
export const TUTORIAL_KINDS: readonly TutorialKind[] = ['player', 'gm', 'writer-script', 'writer-prose'];

/** The tutorial a new project of this kind/mode would use. */
export function tutorialKindFor(kind: ProjectKind, writerMode: WriterMode): TutorialKind {
	if (kind === 'writer') return writerMode === 'prose' ? 'writer-prose' : 'writer-script';
	return kind;
}

/** Whether `config` is the bundled tutorial project for `kind`. */
export function isTutorialOf(config: ProjectConfig, kind: TutorialKind): boolean {
	return config.tutorialProject && tutorialKindFor(config.kind, config.writerMode) === kind;
}

/** The setup dialog's Tutorial tick starts on only for a newcomer to this
 *  kind: no tutorial project of this type yet and no project of the kind. */
export function tutorialDefault(projects: readonly { config: ProjectConfig }[], kind: ProjectKind, tutorial: TutorialKind): boolean {
	return !projects.some((p) => isTutorialOf(p.config, tutorial) || (!p.config.tutorialProject && p.config.kind === kind));
}

/** The kind's chain. Player: a session and its events, then the locations,
 *  graph, timeline and map; Game Master adds planning an event; Writer
 *  starts at the script instead of the session (Prose has no scene heading). */
export function tutorialSteps(config: ProjectConfig): TutorialStep[] {
	const skip = new Set<TutorialStep>(
		config.kind === 'writer'
			? [...SESSION_STEPS, ...GM_STEPS, ...(config.writerMode === 'prose' ? (['sceneHeading'] as const) : [])]
			: [...WRITER_STEPS, ...(config.kind === 'gm' ? [] : GM_STEPS)]
	);
	return TUTORIAL_STEPS.filter((s) => !skip.has(s));
}

function stepOf(config: ProjectConfig): TutorialStep | null {
	const steps = tutorialSteps(config);
	const tut = config.tutorial;
	if (!tut || steps.length === 0) return null;
	const step = tut.step ?? steps[0];
	return steps.includes(step) ? step : null;
}

/** The step the user is on, or null when there's no running tutorial. */
export function currentTutorialStep(config: ProjectConfig | undefined): TutorialStep | null {
	if (!config || config.tutorial?.paused) return null;
	return stepOf(config);
}

/** A tutorial that's paused and can be continued. */
export function tutorialPaused(config: ProjectConfig | undefined): boolean {
	return !!config?.tutorial?.paused && stepOf(config) !== null;
}

/** Where each step happens. */
const STEP_PAGE: Record<TutorialStep, TutorialPage> = {
	// Done on arriving at a session's page (from the Sessions list).
	openSession: 'session',
	sessionAttendance: 'session',
	sessionEvents: 'session',
	// Done on arriving at the Group's page.
	openGroup: 'group',
	groupMembers: 'group',
	// Done on arriving at an event's page (from the Events list).
	openEvent: 'event',
	eventStatus: 'event',
	eventDecisionPoint: 'event',
	eventConditions: 'event',
	openDoc: 'doc',
	openIdeas: 'doc',
	ideasCard: 'doc',
	openOutline: 'doc',
	// Done on arriving at a scene's (or chapter's) page from the Outline.
	openBeat: 'doc',
	sceneHeading: 'scene',
	beatWrite: 'scene',
	// Done on arriving at a location's page (from the Locations list).
	openLocations: 'location',
	locationNotes: 'location',
	locationSublocations: 'location',
	locationRelationships: 'location',
	openGraph: 'graph',
	graphSelect: 'graph',
	// Done on opening a node's page (double-click)…
	graphPanel: 'graph',
	// …and on coming back from it: on any entity page, its Back button.
	graphBack: 'entity',
	graphFocus: 'graph',
	graphPin: 'graph',
	graphFilter: 'graph',
	graphTimeline: 'graph',
	graphTimelineDrag: 'graph',
	graphTimelineWorld: 'graph',
	graphTimelineClose: 'graph',
	graphAnimate: 'graph',
	graphCreate: 'graph',
	// Done on arriving at the Maps view.
	openMaps: 'map',
	mapsZoom: 'map',
	mapsFocus: 'map',
	mapsDraw: 'map',
	mapsLink: 'map',
	mapsSnap: 'map',
	mapsElements: 'map',
};

/** The page of each record type that has tutorial steps. */
const TYPE_PAGE: Partial<Record<string, TutorialPage>> = {
	scene: 'scene',
	chapter: 'scene',
	location: 'location',
	session: 'session',
	event: 'event',
};

/** The tutorial page a record of `type` shows (`'other'` when none has steps). */
export function tutorialPageOf(type: string | undefined): TutorialPage {
	return (type && TYPE_PAGE[type]) || 'other';
}

/** The tutorial page of `type`'s list. */
export function tutorialListPageOf(type: string): TutorialPage {
	return LIST_OF[tutorialPageOf(type)] ?? 'other';
}

/** The list each record page is reached through. */
const LIST_OF: Partial<Record<TutorialPage, TutorialPage>> = {
	scene: 'sceneList',
	location: 'locationList',
	session: 'sessionList',
	event: 'eventList',
};

/**
 * How this page leads on to the step's page: `'here'` (it is that page),
 * `'list'` (it's the list the step's record page is opened from — light its
 * rows), `'wheel'` (home: light the satellite) or `'rail'` (light the side
 * rail's button for it, with Home lit as the other way there).
 */
export function tutorialRoute(step: TutorialStep, page: TutorialPage): 'here' | 'list' | 'wheel' | 'rail' {
	const target = STEP_PAGE[step];
	if (page === target) return 'here';
	if (page === LIST_OF[target]) return 'list';
	return page === 'home' ? 'wheel' : 'rail';
}

/** The cue on a Script or Book page's Ideas or Outline button: the step
 *  itself, or the way back to where it happens. Null once that's showing. */
export function tutorialTabCue(step: TutorialStep | null, mode: string): { tab: 'ideas' | 'outline'; text: string } | null {
	const tab =
		step === 'openIdeas' || step === 'ideasCard' ? 'ideas' : step === 'openOutline' || step === 'openBeat' ? 'outline' : null;
	if (!tab || tab === mode) return null;
	const text = step === 'openIdeas' || step === 'openOutline' ? t(`tutorial.${step}`) : t('tutorial.continueHere');
	return { tab, text };
}

/** The rail button / home-wheel satellite (`script`, `book` or an entity
 *  type) that leads towards the step. */
export function tutorialRouteKey(step: TutorialStep, config: ProjectConfig): string {
	switch (STEP_PAGE[step]) {
		case 'scene':
			return config.writerMode === 'prose' ? 'chapter' : 'scene';
		case 'location':
			return 'location';
		case 'session':
			return 'session';
		case 'event':
			return 'event';
		case 'group':
			return 'group';
		case 'graph':
		case 'entity':
			return 'graph';
		case 'map':
			return 'maps';
		default:
			return config.writerMode === 'prose' ? 'book' : 'script';
	}
}

function writeTutorial(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	next: (config: ProjectConfig) => TutorialState | null | undefined
): Promise<boolean> {
	return editVaultFile(
		plugin.app,
		project.loomPath,
		(text) => {
			const config = parseProjectConfig(text);
			const tutorial = next(config);
			if (tutorial === undefined) return null;
			return serializeProjectConfig({ ...config, tutorial });
		},
		'project file'
	);
}

/**
 * Moves past `from` if that's the current step — idempotent, so every view
 * that sees the step completed can call it. Completing the chain's last step
 * ends the tutorial and shows its closing window.
 */
export function advanceTutorial(plugin: LoomLoomPlugin, project: ProjectDef, from: TutorialStep): void {
	if (currentTutorialStep(project.config) !== from) return;
	const done: { finished?: true; openAfter?: string } = {};
	void writeTutorial(plugin, project, (config) => {
		if (currentTutorialStep(config) !== from) return undefined;
		const steps = tutorialSteps(config);
		const next = steps[steps.indexOf(from) + 1];
		if (next) return { ...config.tutorial, step: next, paused: false };
		Object.assign(done, { finished: true, openAfter: config.tutorial?.openAfter });
		return null;
	}).then(() => {
		if (done.finished) plugin.tutorialFinished(done.openAfter);
	});
}

/** Moves straight from `from` to `to` (a stretch walked elsewhere — the
 *  new-scene dialog covers the Scene page's heading steps). Resolves once
 *  written, so a caller can wait before opening the next page. */
export async function jumpTutorial(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	from: TutorialStep,
	to: TutorialStep
): Promise<void> {
	if (currentTutorialStep(project.config) !== from) return;
	await writeTutorial(plugin, project, (config) => {
		if (currentTutorialStep(config) !== from) return undefined;
		return tutorialSteps(config).includes(to) ? { ...config.tutorial, step: to, paused: false } : undefined;
	});
}

export function setTutorialPaused(plugin: LoomLoomPlugin, project: ProjectDef, paused: boolean): void {
	void writeTutorial(plugin, project, (config) =>
		config.tutorial ? { ...config.tutorial, paused } : undefined
	);
}
