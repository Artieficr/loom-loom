import { bySortKey } from './columns';
import { type LoomIndexer, type ProjectDef, linkTargetOf } from './indexer';
import { features } from './project-kind';
import { type EntityRecord, bySeq } from './types';

/** What one session adds to the story. */
export interface StoryPart {
	session: EntityRecord;
	/** Markdown: the session's Notes, then every event under its name. */
	text: string;
	/** The events in it, and where in `text` each begins. */
	events: { record: EntityRecord; from: number }[];
}

/** A note's text as part of a longer one: without Obsidian's `%%` comments and
 *  pictures, and its headings below the event's name. */
const passage = (text: string): string =>
	text
		.replace(/%%[\s\S]*?%%|!\[\[[^\]]*\]\]/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.replace(/^#{1,6}(?=\s)/gm, '####')
		.trim();

/**
 * The story so far: what was written about every session, oldest first, its events
 * in the order they have on its page. A game master's holds only what has happened.
 * `withNotes` adds what stands in Notes: a session's own, and an event's where
 * nothing was written about it in that session, once if it runs through several.
 */
export function storySoFar(indexer: LoomIndexer, project: ProjectDef, withNotes: boolean): StoryPart[] {
	const planning = features(project.config).eventPlanning;
	/** By session: its events, with what was written about each there. */
	const told = new Map<string, Map<EntityRecord, string[]>>();
	for (const event of indexer.getAll('event', project.root).sort(bySeq)) {
		if (planning && event.eventKind !== 'happened') continue;
		for (const note of event.sessionNotes) {
			const session = note.session === null ? null : indexer.resolve(note.session, event.path);
			if (!session) continue;
			const events = told.get(session.path) ?? new Map<EntityRecord, string[]>();
			told.set(session.path, events);
			events.set(event, [...(events.get(event) ?? []), passage(note.text)].filter((text) => text !== ''));
		}
	}
	const noted = new Set<EntityRecord>();
	return indexer
		.getAll('session', project.root)
		.sort(bySortKey)
		.flatMap((session) => {
			let text = withNotes ? passage(session.notes) : '';
			const events = Array.from(told.get(session.path) ?? [], ([record, texts]) => {
				if (text !== '') text += '\n\n';
				const from = text.length;
				const notes = withNotes && texts.length === 0 && !noted.has(record) ? passage(record.notes) : '';
				if (notes !== '') noted.add(record);
				text += `### [[${linkTargetOf(record)}]]\n${texts.join('\n\n') || notes}`.trimEnd();
				return { record, from };
			});
			return text === '' ? [] : { session, text, events };
		});
}
