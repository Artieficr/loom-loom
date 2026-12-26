import { formatLoomDate } from './calendar';
import type { ProjectDef } from './indexer';
import { roleOf } from './project-kind';
import { type LocaleKey, t } from './i18n';
import { ENTITY_META, PC_GROUP_ICON, PC_GROUP_VALUE, type Connection, type EntityRecord } from './types';
import type LoomLoomPlugin from './main';

/* Display helpers with no React in them, so modals (project.ts) and views
 * share one copy. */

/** An entity chip's colour and icon, shared by the views' `EntityChip` and the
 *  dialogs' `renderChipEl`. The virtual Group is its own entity colour-wise;
 *  everything real goes by its type. */
export function chipLook(plugin: LoomLoomPlugin, record: EntityRecord | null): { color?: string; icon?: string } {
	if (!record) return {};
	if (record.path === PC_GROUP_VALUE) return { color: plugin.settings.groupColor, icon: PC_GROUP_ICON };
	return { color: plugin.settings.nodeColors[record.type], icon: ENTITY_META[record.type].icon };
}

/**
 * User-facing label of a record. Dated anchors (Sessions) display their date —
 * their file name is managed and never exposed inside the plugin. Acts are
 * named, so they fall through to the name like everything else.
 */
export function recordLabel(record: EntityRecord, project: ProjectDef | null): string {
	if (roleOf(record.type) === 'anchor' && record.date && project) {
		return formatLoomDate(record.date, project.config);
	}
	return record.name;
}

/** Search/display label for a location: a sublocation reads "Secret room,
 *  Tavern, City" (its full ancestry, so same-named places stay distinct). The
 *  `subChipFullAncestry` setting can trim it to just the sublocation's own name. */
export function locationLabel(record: EntityRecord, plugin: LoomLoomPlugin): string {
	if (record.type !== 'location' || record.parentLocation === null) return record.name;
	if (!plugin.settings.subChipFullAncestry) return record.name;
	return [record, ...plugin.indexer.locationAncestors(record)].map((r) => r.name).join(', ');
}

/** Location picker order: top-level locations before sublocations (so searching
 *  "City" lists City above "Tavern, City"), then alphabetically within each. */
export function mainLocationFirst(a: EntityRecord, b: EntityRecord): number {
	const da = a.parentLocation === null ? 0 : 1;
	const db = b.parentLocation === null ? 0 : 1;
	return da - db || a.name.localeCompare(b.name);
}

/** Grows (or shrinks) a textarea to fit its content, with the `rows`
 *  attribute as the floor. */
export function autoGrowTextarea(el: HTMLTextAreaElement | null): void {
	if (!el) return;
	// CSS does it alone where the browser can. The collapse below would jerk
	// whatever it scrolls in.
	if (CSS.supports('field-sizing', 'content')) {
		el.addClass('loom-grows');
		return;
	}
	// Collapse to the natural (rows-attribute) height to measure the content,
	// then grow to it; the offset/client difference re-adds the borders.
	el.setCssProps({ height: 'auto' });
	el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/** `text` with every link as the name it shows. */
export function linkNames(text: string, sourcePath: string, plugin: LoomLoomPlugin): string {
	return text
		.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
		.replace(/\[\[([^\]]*)\]\]/g, (_, target: string) => {
			const linked = plugin.indexer.resolve(target, sourcePath);
			return linked ? recordLabel(linked, plugin.indexer.getProjectByRoot(linked.project) ?? null) : target;
		});
}

/** `text` as it reads without its markdown: links as names, no signs for
 *  headings, bold and the like, no pictures. Lists keep their dashes. */
export function plainText(text: string, sourcePath: string, plugin: LoomLoomPlugin): string {
	return linkNames(text.replace(/!\[\[[^\]]*\]\]/g, ''), sourcePath, plugin)
		.replace(/^([ \t]*)[-+*][ \t]+(\[.\][ \t]+)?/gm, '$1- ')
		.replace(/[*_~`]+/g, '')
		.replace(/^[ \t]*#+[ \t]+/gm, '');
}

/** The first line of `text` with anything on it, as plain text and without its
 *  bullet, number or checkbox. */
export function plainLine(text: string, sourcePath: string, plugin: LoomLoomPlugin): string {
	const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
	return plainText(line, sourcePath, plugin)
		.replace(/^\s*([-+]|\d+\.|>)\s+(\[.\]\s+)?/, '')
		.trim();
}

/** Everything a note says: its Notes, then what was written about it session by
 *  session. An event often has only the second. */
export const noteTexts = (record: EntityRecord): string[] =>
	[record.notes, ...record.sessionNotes.map((note) => note.text)].filter((text) => text.trim() !== '');

/** A one-line preview of what a note says. */
export const notesPreview = (record: EntityRecord, plugin: LoomLoomPlugin): string =>
	plainLine(noteTexts(record)[0] ?? '', record.path, plugin);

/** The same for a tooltip: 30 words of it at most. */
export function notesTip(record: EntityRecord, plugin: LoomLoomPlugin): string {
	const words = notesPreview(record, plugin).split(/\s+/);
	return words.slice(0, 30).join(' ') + (words.length > 30 ? ' …' : '');
}

/** The kinds of connection Loom makes by itself, in words: seen from the note
 *  that declares it, and from the other one. '' where the other note's type
 *  already says it. */
const CONNECTION_TEXT: Readonly<Record<string, LocaleKey | '' | readonly [LocaleKey, LocaleKey]>> = {
	link: '',
	region: '',
	decisionPoint: '',
	'session note': '',
	attendance: 'view.entity.connections.attended',
	member: 'view.entity.connections.member',
	involved: 'view.entity.connections.involved',
	sublocation: ['view.entity.connections.outer', 'view.entity.connections.inner'],
	location: ['view.entity.connections.where', 'view.entity.connections.here'],
};

/** How a connection reads on the page of the note it's listed for: Loom's own
 *  kinds in words, a relationship or a member's role as the user wrote it. */
export function connectionText(conn: Connection): string {
	const key = CONNECTION_TEXT[conn.relType];
	if (key === undefined) return conn.relType;
	if (key === '') return '';
	return t(typeof key === 'string' ? key : key[conn.direction === 'outgoing' ? 0 : 1]);
}
