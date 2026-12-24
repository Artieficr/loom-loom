import { FM } from '../types';
import type { TutorialContent, TutorialLinker } from '../tutorial-project';
import { valeMap, valePlaces } from './soggy-vale';
import { campaignCast, sessionNote } from './campaign-en';

/**
 * The Game Master tutorial project, in English: "Rain over Mudstone", the
 * same campaign as the Player tutorial seen from behind the screen — one
 * session played, the next one planned, with Decision Points, statuses and
 * Special conditions that lock what can no longer happen. Entities are in
 * creation order, which the graph's time-lapse replays.
 */
export const name = 'Rain over Mudstone';

export function build(L: TutorialLinker): TutorialContent {
	const V = valePlaces(L);
	const C = campaignCast(L);
	const ch = (n: string) => L.link('character', n);
	const loc = (n: string, parent?: string) => L.link('location', n, parent);
	const item = (n: string) => L.link('item', n);
	const session = (date: string) => L.link('session', date);
	const dp = (n: string) => L.link('decisionPoint', n);
	const ev = (n: string) => L.link('event', n);
	const tower = loc("Odus's Tower");
	const pair = [ch('Pell Thornquist'), ch('Morra Ironkettle')];
	const party = [...pair, ch('Sister Quill')];
	const S1 = '2026-09-05';
	const S2 = '2026-09-12';

	const event = (
		n: string,
		seq: number,
		status: 'planned' | 'happened' | 'lore' | 'locked',
		note: Record<string, unknown>,
		extra: Record<string, unknown> = {},
		notes = ''
	) => ({
		type: 'event' as const,
		name: n,
		notes,
		fields: { [FM.seq]: seq, [FM.eventKind]: status, [FM.sessionNotes]: [note], ...extra },
	});
	const decisionPoint = (n: string, date: string, notes: string) => ({
		type: 'decisionPoint' as const,
		name: n,
		notes,
		fields: { [FM.decisionPointSession]: session(date) },
	});
	const condition = (type: string, target: string) => ({ type, target });

	return {
		config: { groupName: 'The Irregulars' },
		entities: [
			V.region,
			V.mudstone,
			V.townHall,
			V.silverNeedle,
			C.mayor,
			C.fumdoc,
			C.watch,
			C.brienna,
			C.guild,
			V.tower,
			C.gorga,
			C.odus,
			V.vault,
			V.mill,
			C.umbrella,
			C.key,
			event(
				'The Great Flood of Old',
				0,
				'lore',
				sessionNote(null, 'An earlier wizard flooded Mudstone the same way. Drop it in if the players ask the innkeeper.', [ch('Odus the Slightly Sullen')], [loc('Mudstone')]),
				{ [FM.storyDate]: '100 years ago' },
				'Lore: background the players may never hear. No session, no Decision Point, never locked.'
			),
			event(
				'Odus opens the umbrella',
				0,
				'lore',
				sessionNote(null, 'What really happened: he only wanted to water his garden. The clasp stuck, and he has been too embarrassed to say so.', [ch('Odus the Slightly Sullen'), item('The Weather Umbrella')], [tower]),
				{ [FM.storyDate]: '40 days ago' }
			),
			event(
				'The Old Mill breaks loose',
				0,
				'planned',
				sessionNote(null, 'If nobody stops the rain, the wheel comes off and rolls straight through Mudstone. The deadline the players do not know about.', [], [loc('The Old Mill'), loc('Mudstone')]),
				{ [FM.storyDate]: 'in 3 days' }
			),
			{
				type: 'quest',
				name: 'Stop the Endless Rain',
				tags: ['main'],
				notes: 'The hook. The Mayor pays on success — less than he promised.',
				fields: {
					[FM.questGiver]: [ch('Mayor Gangor Bonlon')],
					[FM.questReceived]: session(S1),
					[FM.questOutcome]: '',
					[FM.questOutcomeSession]: '',
					[FM.reward]: `120 gold (he promised 200). ${item('The Spare Key')} if they find it.`,
				},
			},
			// The Spare Key is still in the vault here: the party doesn't carry it yet.
			{ ...C.pell, fields: { ...C.pell.fields, [FM.items]: [item("Pell's Lute")] } },
			C.morra,
			C.quill,
			C.lute,
			C.ladle,
			{
				type: 'session',
				name: S1,
				notes: 'Played. The party got hired, met Brienna, and talked their way past Gorga.',
				fields: { [FM.attendance]: party },
			},
			decisionPoint('Getting into the tower', S1, 'Three ways in. Whichever happens first locks the others.'),
			event(
				"Answer Gorga's riddle",
				1,
				'happened',
				sessionNote(session(S1), 'Gorga asks a riddle. A joke works as well as the answer.', [ch('Gorga')], [tower], party),
				{
					[FM.decisionPoint]: dp('Getting into the tower'),
					[FM.specialConditions]: [{ conditions: [condition('characterAlive', ch('Gorga'))] }],
				}
			),
			event(
				'Break down the door',
				2,
				'locked',
				sessionNote(session(S1), 'Strength check, DC 18. Gorga complains the whole time.', [ch('Gorga')], [tower]),
				{ [FM.decisionPoint]: dp('Getting into the tower'), [FM.eventLockReasons]: ['cascade'] }
			),
			event(
				'Climb the drainpipe',
				3,
				'locked',
				sessionNote(session(S1), "It's raining. Of course it's slippery.", [], [tower]),
				{ [FM.decisionPoint]: dp('Getting into the tower'), [FM.eventLockReasons]: ['cascade'] }
			),
			event(
				'Morra feeds the gargoyle',
				4,
				'happened',
				sessionNote(session(S1), "Not planned: Morra offered Gorga soup. He can't eat. He was touched anyway.", [ch('Gorga')], [tower], party),
				{ [FM.improvised]: true }
			),
			{
				type: 'session',
				name: S2,
				notes: 'Next session. Quill is still away. Prep: the vault, Odus, and what the Watch does.',
				fields: { [FM.attendance]: [] },
			},
			event(
				'Unlock the Umbrella Vault',
				1,
				'locked',
				sessionNote(session(S2), 'Only possible with the Spare Key — which is still hanging inside the vault.', [item('The Weather Umbrella')], [loc('Umbrella Vault', "Odus's Tower")], pair),
				{
					[FM.specialConditions]: [{ conditions: [condition('groupCarriesItem', item('The Spare Key'))] }],
					[FM.eventLockReasons]: ['condition:0:0'],
				}
			),
			event(
				'Fumdoc reaches the tower',
				2,
				'planned',
				sessionNote(session(S2), 'Sir Fumdoc finally shows up, chased by geese.', [ch('Sir Fumdoc Buckleshot')], [tower])
			),
			decisionPoint('What to do about Odus', S2, 'The players decide the wizard’s fate.'),
			event(
				'Odus joins the party',
				3,
				'planned',
				sessionNote(session(S2), 'If they are kind to him, Odus comes along — and brings forty umbrellas.', [ch('Odus the Slightly Sullen')], [tower]),
				{
					[FM.decisionPoint]: dp('What to do about Odus'),
					[FM.specialConditions]: [{ conditions: [condition('characterAlive', ch('Odus the Slightly Sullen'))] }],
				}
			),
			event(
				'Hand Odus to the Watch',
				4,
				'locked',
				sessionNote(session(S2), 'Only if the Watch is actually there.', [ch('Odus the Slightly Sullen'), ch('Sir Fumdoc Buckleshot')], [tower]),
				{
					[FM.decisionPoint]: dp('What to do about Odus'),
					[FM.specialConditions]: [{ conditions: [condition('eventHappened', ev('Fumdoc reaches the tower'))] }],
					[FM.eventLockReasons]: ['condition:0:0'],
				}
			),
		],
		maps: valeMap(L, { towerItems: ['The Weather Umbrella'] }),
	};
}
