import type { App } from 'obsidian';
import { LoomDate, PC_GROUP_NAME } from './types';
import { DEFAULT_PROJECT_KIND, DEFAULT_WRITER_MODE, ProjectKind, WriterMode, isProjectKind, isWriterMode } from './project-kind';
import { TUTORIAL_STEPS, TutorialState } from './tutorial';
import { SCRIPT_LANGUAGES, ScriptLanguage } from './fountain';
import { EMPTY_CALENDAR, StoryCalendar } from './story-date';
import { activeLocale } from './i18n';
import { editVaultFile } from './write-queue';

/**
 * A project's config (stored in its .loom file) and its real-world dates: the
 * days sessions are played on. Dates in the story's own world are free text,
 * see story-date.ts.
 */

export const DATE_FORMATS = [
	'MMM Do, YYYY',
	'MMMM Do, YYYY',
	'MMM Do',
	'MMMM Do',
	'YYYY.MM.DD',
	'MM.DD',
	'DD.MM',
] as const;

export type DateFormat = (typeof DATE_FORMATS)[number];

export interface ProjectConfig {
	/** The project's workflow — which entity types it holds, which features are
	 *  on. See project-kind.ts; everything reads it through the helpers there. */
	kind: ProjectKind;
	/** Writer only: Fountain script vs. prose (Book/Chapter) — see
	 *  project-kind.ts's `WriterMode` doc comment. Ignored by every other kind. */
	writerMode: WriterMode;
	/** Writer/Script only: which language's scene-heading prefixes the script
	 *  offers (fountain.ts `HEADING_PREFIX_KEYS`). */
	scriptLanguage: ScriptLanguage;
	/** How session dates are shown. */
	dateFormat: DateFormat;
	/** The story world's optional calendar. */
	calendar: StoryCalendar;
	/** Display name of the virtual Group (the party); '' = the default "Group". */
	groupName: string;
	/** The guided tutorial's progress (tutorial.ts); null = off or finished. */
	tutorial: TutorialState | null;
	/** A bundled tutorial project (tutorial-project.ts): kept in its own
	 *  folder and project-manager group, not counted against the free tier,
	 *  never snapshotted. */
	tutorialProject: boolean;
}

export function defaultProjectConfig(kind: ProjectKind = DEFAULT_PROJECT_KIND): ProjectConfig {
	return {
		kind,
		writerMode: DEFAULT_WRITER_MODE,
		scriptLanguage: 'en',
		dateFormat: 'MMM Do, YYYY',
		calendar: { ...EMPTY_CALENDAR },
		groupName: '',
		tutorial: null,
		tutorialProject: false,
	};
}

/** The project's virtual-Group display name (custom, or the "Group" default). */
export function groupNameOf(config: ProjectConfig): string {
	return config.groupName.trim() !== '' ? config.groupName.trim() : PC_GROUP_NAME;
}

/** Tolerantly parses a .loom file's JSON content into a ProjectConfig. */
export function parseProjectConfig(text: string): ProjectConfig {
	const config = defaultProjectConfig();
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return config;
	}
	if (typeof data !== 'object' || data === null) return config;
	const d = data as Partial<ProjectConfig>;
	// Projects written before kinds existed are Player projects — that was the
	// only workflow, so the absent field means the default, not "unknown".
	if (isProjectKind(d.kind)) config.kind = d.kind;
	// Projects written before Writer sub-modes existed are Script projects —
	// that was the only Writer workflow, same "absent means the default"
	// reasoning as `kind` itself.
	if (isWriterMode(d.writerMode)) config.writerMode = d.writerMode;
	if (d.scriptLanguage && SCRIPT_LANGUAGES.includes(d.scriptLanguage)) config.scriptLanguage = d.scriptLanguage;
	if (typeof d.dateFormat === 'string' && (DATE_FORMATS as readonly string[]).includes(d.dateFormat)) {
		config.dateFormat = d.dateFormat;
	}
	if (typeof d.groupName === 'string') config.groupName = d.groupName;
	const tut = d.tutorial;
	if (typeof tut === 'object' && tut !== null) {
		config.tutorial = {
			step: (TUTORIAL_STEPS as readonly unknown[]).includes(tut.step) ? tut.step : null,
			paused: tut.paused === true,
		};
		if (typeof tut.openAfter === 'string') config.tutorial.openAfter = tut.openAfter;
	}
	config.tutorialProject = d.tutorialProject === true;
	const cal = d.calendar as Partial<StoryCalendar> | undefined;
	if (typeof cal === 'object' && cal !== null) {
		const names = (list: unknown): string[] =>
			Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
		config.calendar = {
			present: typeof cal.present === 'string' ? cal.present.trim() : '',
			months: names(cal.months),
			eras: names(cal.eras),
		};
	}
	return config;
}

export function serializeProjectConfig(config: ProjectConfig): string {
	return JSON.stringify({ version: 1, ...config }, null, '\t');
}

/** Writes what `change` returns (null = nothing) into a project's .loom file.
 *  Everything else in it stays, keys this version doesn't know included, and a
 *  file that can't be read is left alone. */
export function editProjectConfig(
	app: App,
	project: { loomPath: string },
	change: (config: ProjectConfig) => Partial<ProjectConfig> | null,
	failed?: string
): Promise<boolean | null> {
	return editVaultFile(
		app,
		project.loomPath,
		(text) => {
			const data: unknown = JSON.parse(text.trim() || '{}');
			if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('not a project file');
			const patch = change(parseProjectConfig(text));
			return patch && JSON.stringify({ ...data, ...patch }, null, '\t');
		},
		'project file',
		failed
	);
}

// --- Parsing ---------------------------------------------------------------

const DATE_RE = /^(\d{1,4})-(\d{1,2})-(\d{1,2})(?!\d)/;

/** Parses a raw frontmatter date in year-month-day form. */
export function parseLoomDate(raw: unknown): LoomDate | null {
	if (typeof raw !== 'string') return null;
	const m = DATE_RE.exec(raw.trim());
	if (!m) return null;
	const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	return { raw: raw.trim(), sortKey: year * 10000 + month * 100 + day, year, month, day };
}

/** Whether a typed session date can be saved: empty (cleared) or readable. An
 *  unreadable one would drop the session off the timeline and rename its file
 *  after it. */
export function isValidDateInput(raw: string): boolean {
	return raw.trim() === '' || parseLoomDate(raw) !== null;
}

/** Today as a raw date string (YYYY-MM-DD, local time). */
export function todayRaw(): string {
	const now = new Date();
	return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

// --- Formatting ------------------------------------------------------------

const GREGORIAN_FULL = [
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December',
];
const GREGORIAN_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n: number): string {
	return String(n).padStart(2, '0');
}

function ordinal(day: number): string {
	const mod100 = day % 100;
	if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
	switch (day % 10) {
		case 1: return `${day}st`;
		case 2: return `${day}nd`;
		case 3: return `${day}rd`;
		default: return `${day}th`;
	}
}

/** A date written out with its month's name, the way the interface language
 *  writes dates. */
function written(date: LoomDate, month: 'short' | 'long', withYear: boolean): string {
	if (activeLocale() !== 'en') {
		// setFullYear: the constructor reads years 0–99 as 19xx.
		const day = new Date(2000, date.month - 1, date.day);
		day.setFullYear(date.year);
		const year = withYear ? 'numeric' : undefined;
		return new Intl.DateTimeFormat(activeLocale(), { day: 'numeric', month, year }).format(day);
	}
	const name = (month === 'short' ? GREGORIAN_SHORT : GREGORIAN_FULL)[date.month - 1];
	return `${name} ${ordinal(date.day)}${withYear ? `, ${date.year}` : ''}`;
}

/** Formats a session date per the project's display format. */
export function formatLoomDate(date: LoomDate, config: ProjectConfig): string {
	switch (config.dateFormat) {
		case 'MMM Do, YYYY':
			return written(date, 'short', true);
		case 'MMMM Do, YYYY':
			return written(date, 'long', true);
		case 'MMM Do':
			return written(date, 'short', false);
		case 'MMMM Do':
			return written(date, 'long', false);
		case 'YYYY.MM.DD':
			return `${date.year}.${pad2(date.month)}.${pad2(date.day)}`;
		case 'MM.DD':
			return `${pad2(date.month)}.${pad2(date.day)}`;
		case 'DD.MM':
			return `${pad2(date.day)}.${pad2(date.month)}`;
	}
}
