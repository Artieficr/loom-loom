import { FM } from '../types';
import type { TutorialContent, TutorialLinker } from '../tutorial-project';
import { valeMap, valePlaces } from './soggy-vale';
import { campaignCast, sessionNote } from './campaign-en';

/**
 * The Player tutorial project, in English: "The Mudstone Irregulars", a
 * three-session campaign kept by a player — their party, the sessions they
 * played, what happened in each. Entities are in creation order, which the
 * graph's time-lapse replays.
 */
export const name = 'The Mudstone Irregulars';

export function build(L: TutorialLinker): TutorialContent {
	const V = valePlaces(L);
	const C = campaignCast(L);
	const ch = (n: string) => L.link('character', n);
	const loc = (n: string, parent?: string) => L.link('location', n, parent);
	const item = (n: string) => L.link('item', n);
	const session = (date: string) => L.link('session', date);
	const party = [ch('Pell Thornquist'), ch('Morra Ironkettle'), ch('Sister Quill')];
	/** Quill is away after the first session. */
	const pair = [ch('Pell Thornquist'), ch('Morra Ironkettle')];
	const S1 = '2026-09-05';
	const S2 = '2026-09-12';
	const S3 = '2026-09-19';

	const sessionEntity = (date: string, attendance: string[], notes: string) => ({
		type: 'session' as const,
		name: date,
		notes,
		fields: { [FM.attendance]: attendance },
	});
	const event = (n: string, seq: number, note: Record<string, unknown>, notes = '') => ({
		type: 'event' as const,
		name: n,
		notes,
		fields: { [FM.seq]: seq, [FM.sessionNotes]: [note] },
	});

	/** What happened outside the sessions; its date puts it on the World timeline. */
	const background = (n: string, date: string, text: string, involved: string[], places: string[] = []) => ({
		type: 'event' as const,
		name: n,
		fields: { [FM.seq]: 0, [FM.sessionNotes]: [sessionNote(null, text, involved, places)], ...(date ? { [FM.storyDate]: date } : {}) },
	});

	return {
		config: { groupName: 'The Irregulars' },
		entities: [
			V.region,
			V.mudstone,
			C.pell,
			C.morra,
			C.quill,
			C.lute,
			C.ladle,
			V.townHall,
			V.silverNeedle,
			C.mayor,
			C.fumdoc,
			C.watch,
			C.brienna,
			C.guild,
			sessionEntity(S1, party, 'First session! Everyone made characters, then the Mayor hired us. Quill will be away for a few sessions.'),
			event('Hired by the Mayor', 1, sessionNote(session(S1), 'Mayor Bonlon offered a reward to whoever stops the rain. Sir Fumdoc refused to go near the tower ("there is a gargoyle, and it is rude").', [ch('Mayor Gangor Bonlon'), ch('Sir Fumdoc Buckleshot')], [loc('Town Hall', 'Mudstone')], party)),
			{
				type: 'quest',
				name: 'Stop the Endless Rain',
				tags: ['main'],
				notes: 'Forty days of rain over Mudstone. Everyone says it is the wizard.',
				fields: {
					[FM.questGiver]: [ch('Mayor Gangor Bonlon')],
					[FM.questReceived]: session(S1),
					[FM.questOutcome]: 'completed',
					[FM.questOutcomeSession]: session(S3),
					[FM.reward]: `200 gold (we got 120) and the Mayor's thanks. Pell kept ${item('The Spare Key')}.`,
					[FM.objectives]: [
						{ name: 'Get into the tower', finishedOn: session(S2) },
						{ name: 'Find what causes the rain', finishedOn: session(S2) },
						{ name: 'Close the umbrella', finishedOn: session(S3) },
					],
				},
			},
			event('Tea at the Silver Needle', 2, sessionNote(session(S1), 'Brienna York told us how to get past the gargoyle: "Make it laugh." She wants a favour in return, someday.', [ch('Brienna York')], [loc('The Silver Needle', 'Mudstone')], party)),
			{
				type: 'quest',
				name: "Brienna's Favour",
				tags: ['side'],
				notes: 'We owe Brienna one favour. She has not said what. That is the scary part.',
				fields: {
					[FM.questGiver]: [ch('Brienna York')],
					[FM.questReceived]: session(S1),
					[FM.questOutcome]: '',
					[FM.questOutcomeSession]: '',
					[FM.objectives]: [{ name: 'Find out what she wants' }],
				},
			},
			V.tower,
			C.gorga,
			C.odus,
			V.vault,
			V.mill,
			C.umbrella,
			C.key,
			sessionEntity(S2, pair, 'The tower! Morra made the gargoyle laugh with a soup joke. Rolled a natural 20.'),
			event("Gorga's Riddle", 1, sessionNote(session(S2), 'Gorga asked a riddle. Morra answered with a joke about soup. Gorga laughed so hard the door opened.', [ch('Gorga')], [loc("Odus's Tower")], pair)),
			event('The Umbrella Vault', 2, sessionNote(session(S2), 'Hundreds of umbrellas. One open, raining indoors. Pell found a key shaped like a spoon.', [item('The Weather Umbrella'), item('The Spare Key')], [loc('Umbrella Vault', "Odus's Tower")], pair)),
			sessionEntity(S3, pair, 'Odus was nice, actually. The rain stopped. Pell wrote a song about it (it is long).'),
			event('Odus Wakes Up', 1, sessionNote(session(S3), 'Odus had been trying to close the umbrella for weeks. He offered us tea.', [ch('Odus the Slightly Sullen')], [loc("Odus's Tower")], pair)),
			event('The Rain Stops', 2, sessionNote(session(S3), 'Pell used the spoon end of the key on the clasp. Click. Sunshine. Sir Fumdoc arrived, chased by geese.', [item('The Weather Umbrella'), ch('Sir Fumdoc Buckleshot')], [loc("Odus's Tower"), loc('Mudstone')], pair)),
			background('The Great Flood of Old', '100 years ago', 'Story the innkeeper told us: an earlier wizard flooded Mudstone the same way. Nobody learned anything.', [ch('Odus the Slightly Sullen')], [loc('Mudstone')]),
			background('Odus opens the umbrella', '40 days ago', 'We worked it out afterwards: he only wanted to water his garden. The clasp stuck.', [ch('Odus the Slightly Sullen'), item('The Weather Umbrella')], [loc("Odus's Tower")]),
			// No date: it waits beside the World timeline to be placed.
			background("Brienna's last job", '', 'She will not say when it was. Or where. Or what is in the box.', [ch('Brienna York')]),
		],
		maps: valeMap(L, { towerItems: ['The Weather Umbrella'] }),
	};
}
