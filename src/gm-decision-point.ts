import { App } from 'obsidian';
import { clearFmKeys, editLoomList, entryObject, newNoteEntry, setLoomKey, writeFmAt } from './fm';
import { LoomIndexer, linkTargetOf } from './indexer';
import { EntityRecord, FM } from './types';

/**
 * GM projects: a Decision Point's own session (`FM.decisionPointSession`) and
 * how it reconciles with its member events' own sessions. Two directions, deliberately asymmetric:
 *
 * - Setting a Decision Point's session cascades it onto every member event's
 *   own session unconditionally (`cascadeDecisionPointSession`) — a direct,
 *   explicit action, no confirmation needed.
 * - Linking an event that already has a DIFFERENT session to a Decision Point
 *   that already has one is a real conflict (`reconcileSessionBeforeLink`
 *   returns it instead of silently picking a side) — the caller has to ask.
 *   When only ONE side has a session set, the unset side just adopts it, no
 *   asking needed.
 */

/** An event's own current session — its first `sessionNotes` entry's session,
 *  resolved, or null. An event can technically carry more than one session
 *  note; only the first is treated as "the" session for this reconciliation. */
export function eventSessionOf(event: EntityRecord, indexer: LoomIndexer): EntityRecord | null {
	const target = event.sessionNotes[0]?.session ?? null;
	return target ? indexer.resolve(target, event.path) : null;
}

/** Makes `session` (what it's linked by) an event's own session: on its first
 *  note, or on a new one when it has none. */
export function setEventSession(app: App, event: EntityRecord, session: string): Promise<boolean> {
	return writeFmAt(app, event.path, (fm) =>
		editLoomList(fm, FM.sessionNotes, (arr) => {
			if (arr.length === 0) arr.push(newNoteEntry(`[[${session}]]`));
			else arr[0] = { ...entryObject(arr[0], 'text'), session: `[[${session}]]` };
		})
	);
}

/** Every event currently linked to this decision point via their own
 *  `decisionPoint` field. */
export function decisionPointEventsOf(dp: EntityRecord, indexer: LoomIndexer): EntityRecord[] {
	return indexer
		.getAll('event', dp.project)
		.filter((e) => e.decisionPoint !== null && indexer.resolve(e.decisionPoint, e.path)?.path === dp.path);
}

/**
 * Writes a Decision Point's own session and cascades it onto every member
 * event's own session — the one direction that overwrites unconditionally.
 * Clearing the session (`sessionTarget === null`) does NOT clear member
 * events' own sessions in turn; only a forward assignment cascades.
 */
export async function cascadeDecisionPointSession(
	app: App,
	indexer: LoomIndexer,
	dp: EntityRecord,
	sessionTarget: string | null
): Promise<void> {
	const saved = await writeFmAt(app, dp.path, (fm) => {
		if (sessionTarget === null) clearFmKeys(fm, 'loomdecisionpointsession', 'decisionpointsession');
		else setLoomKey(fm, FM.decisionPointSession, `[[${sessionTarget}]]`);
	});
	if (!saved || sessionTarget === null) return;
	for (const ev of decisionPointEventsOf(dp, indexer)) await setEventSession(app, ev, sessionTarget);
}

/** A real session conflict between a Decision Point and an event about to
 *  join it — both sides already have a session, and they differ. */
export interface SessionConflict {
	dp: EntityRecord;
	event: EntityRecord;
	dpSession: EntityRecord;
	eventSession: EntityRecord;
}

/**
 * Call before actually linking `event` to `dp` (either direction — the DP
 * page's own "Add event" picker, or the event page's own Decision Point
 * field). Auto-resolves the two no-conflict cases in place (one side unset
 * just adopts the other's session) and returns `null` — the caller then
 * proceeds straight to writing the `decisionPoint` link itself. Returns a
 * `SessionConflict` instead when both sides already have a DIFFERENT
 * session, for the caller to show a resolution prompt; nothing is written
 * in that case, including the `decisionPoint` link itself — the whole link
 * action waits on that choice.
 */
export async function reconcileSessionBeforeLink(
	app: App,
	indexer: LoomIndexer,
	dp: EntityRecord,
	event: EntityRecord
): Promise<SessionConflict | null> {
	const dpSession = dp.decisionPointSession !== null ? indexer.resolve(dp.decisionPointSession, dp.path) : null;
	const eventSession = eventSessionOf(event, indexer);
	if (dpSession && eventSession) {
		if (dpSession.path === eventSession.path) return null;
		return { dp, event, dpSession, eventSession };
	}
	if (!dpSession && eventSession) {
		await cascadeDecisionPointSession(app, indexer, dp, linkTargetOf(eventSession));
	} else if (dpSession && !eventSession) {
		await setEventSession(app, event, linkTargetOf(dpSession));
	}
	return null;
}
