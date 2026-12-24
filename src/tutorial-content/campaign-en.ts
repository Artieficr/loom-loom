import { FM } from '../types';
import type { TutorialEntity, TutorialLinker } from '../tutorial-project';

/**
 * The tabletop campaign shared by the Player and Game Master tutorials: the
 * party (three player characters) and the people of Mudstone they meet — the
 * same folk as "The Wizard's Spare Key", seen from the gaming table.
 */
export function campaignCast(L: TutorialLinker): Record<
	'pell' | 'morra' | 'quill' | 'mayor' | 'fumdoc' | 'brienna' | 'odus' | 'gorga' | 'watch' | 'guild' | 'umbrella' | 'lute' | 'ladle' | 'key',
	TutorialEntity
> {
	const character = (n: string) => L.link('character', n);
	const item = (n: string) => L.link('item', n);
	return {
		pell: {
			type: 'character',
			name: 'Pell Thornquist',
			tags: ['PC'],
			notes: 'Halfling bard. Writes a song about every fight, usually during the fight.',
			fields: {
				[FM.alive]: true,
				[FM.active]: true,
				[FM.relationships]: [{ type: 'best friend', target: character('Morra Ironkettle') }],
				[FM.items]: [item("Pell's Lute"), item('The Spare Key')],
			},
		},
		morra: {
			type: 'character',
			name: 'Morra Ironkettle',
			tags: ['PC'],
			notes: 'Dwarf cook and part-time brawler. Believes any problem can be solved with soup.',
			fields: { [FM.alive]: true, [FM.active]: true, [FM.items]: [item("Morra's Ladle")] },
		},
		quill: {
			type: 'character',
			name: 'Sister Quill',
			tags: ['PC'],
			notes: 'Cleric of the Dry Saints. Currently away visiting her abbey — not Active, so she is left out when the Group is added.',
			fields: { [FM.alive]: true, [FM.active]: false },
		},
		mayor: {
			type: 'character',
			name: 'Mayor Gangor Bonlon',
			tags: ['NPC'],
			notes: 'Mayor of Mudstone. Generous with promises, careful with coins.',
			fields: { [FM.alive]: true },
		},
		fumdoc: {
			type: 'character',
			name: 'Sir Fumdoc Buckleshot',
			tags: ['NPC'],
			notes: 'Captain of the Mudstone Watch. Brave in every way except one: geese.',
			fields: { [FM.alive]: true, [FM.relationships]: [{ type: 'rival', target: character('Brienna York') }] },
		},
		brienna: {
			type: 'character',
			name: 'Brienna York',
			tags: ['NPC'],
			notes: 'Retired master thief, now a tailor. Knows every lock in the Vale.',
			fields: { [FM.alive]: true },
		},
		odus: {
			type: 'character',
			name: 'Odus the Slightly Sullen',
			tags: ['NPC'],
			notes: 'A wizard. Collects umbrellas. Not evil, just very, very tired.',
			fields: { [FM.alive]: true },
		},
		gorga: {
			type: 'character',
			name: 'Gorga',
			tags: ['NPC'],
			notes: 'The stone gargoyle on the tower door. Loves riddles. Hates being called "the doorknob".',
			fields: { [FM.alive]: true, [FM.relationships]: [{ type: 'works for', target: character('Odus the Slightly Sullen') }] },
		},
		watch: {
			type: 'faction',
			name: 'Mudstone Watch',
			notes: 'Keeps the peace, mostly by confiscating things.',
			fields: {
				[FM.members]: [{ character: character('Sir Fumdoc Buckleshot'), role: 'Captain', location: L.link('location', 'Mudstone') }],
			},
		},
		guild: {
			type: 'faction',
			name: 'The Guild of Honest Thieves',
			notes: 'Thieves who only steal back what was stolen first.',
			fields: {
				[FM.members]: [
					{ character: character('Brienna York'), role: 'Retired master', location: L.link('location', 'The Silver Needle', 'Mudstone') },
				],
			},
		},
		umbrella: {
			type: 'item',
			name: 'The Weather Umbrella',
			notes: 'Open it, and it rains — everywhere. The clasp has been stuck for forty days.',
		},
		lute: { type: 'item', name: "Pell's Lute", notes: 'Three strings, one of them in tune.' },
		ladle: { type: 'item', name: "Morra's Ladle", notes: 'Iron, heavy, and used for soup about half the time.' },
		key: { type: 'item', name: 'The Spare Key', notes: 'Shaped exactly like a soup spoon. Found in the Umbrella Vault.' },
	};
}

/** An event's session note: when it happened, what it says, who and where. */
export function sessionNote(
	session: string | null,
	text: string,
	involved: string[] = [],
	places: string[] = [],
	group: string[] = []
): Record<string, unknown> {
	return {
		session: session ?? '',
		text,
		...(involved.length > 0 ? { involved } : {}),
		...(group.length > 0 ? { group } : {}),
		...(places.length > 0 ? { places } : {}),
	};
}
