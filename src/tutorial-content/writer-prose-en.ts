import { FM } from '../types';
import type { TutorialContent, TutorialLinker } from '../tutorial-project';
import { valeMap, valePlaces } from './soggy-vale';

/**
 * The Writer/Prose tutorial project, in English: "The Goose War", a short
 * book set in the Soggy Vale years before "The Wizard's Spare Key" — how
 * young Fumdoc Buckleshot came to fear geese. Entities are listed in the
 * order their notes were "created", which the graph's time-lapse replays.
 */
export const name = 'The Goose War';

export function build(L: TutorialLinker): TutorialContent {
	const V = valePlaces(L);
	const character = (n: string) => L.link('character', n);
	const item = (n: string) => L.link('item', n);
	const chapter = (n: string) => L.link('chapter', n);
	/** A link written in the book's own text, showing `shown`. */
	const mention = (type: 'character' | 'location' | 'item' | 'faction', n: string, shown: string, parent?: string) =>
		`[[${L.target(type, n, parent)}|${shown}]]`;

	const actNote = (n: string, id: string, seq: number, notes: string) => ({
		type: 'act' as const,
		name: n,
		notes,
		fields: { [FM.actId]: id, [FM.seq]: seq },
	});
	const chapterNote = (n: string, id: string, act: string, seq: number, notes = '') => ({
		type: 'chapter' as const,
		name: n,
		notes,
		fields: { [FM.chapterId]: id, [FM.chapterAct]: L.link('act', act), [FM.seq]: seq },
	});

	const fumdoc = (shown = 'Fumdoc') => mention('character', 'Sir Fumdoc Buckleshot', shown);
	const mayor = (shown = 'Mayor Bonlon') => mention('character', 'Mayor Gangor Bonlon', shown);
	const brienna = (shown = 'Brienna York') => mention('character', 'Brienna York', shown);
	const honkwell = (shown = 'Lady Honkwell') => mention('character', 'Lady Honkwell', shown);
	const crust = (shown = 'the Golden Crust') => mention('item', 'The Golden Crust', shown);
	const square = (shown = 'Market Square') => mention('location', 'Market Square', shown, 'Mudstone');

	const book = `# The Fair [[loom:gwact1]]

## A Squire's First Day [[loom:gwch1]]
On the morning of the Harvest Fair, ${fumdoc('Fumdoc Buckleshot')} was seventeen, wore armour two sizes too large, and had been a member of the ${mention('faction', 'Mudstone Watch', 'Mudstone Watch')} for exactly one hour.

"Your first duty," said ${mayor()}, "is the most important duty in ${mention('location', 'Mudstone', 'Mudstone')}." He pointed at a loaf of bread the size of a small cart, glazed until it shone like a crown. "That is ${crust()}. It wins the Fair every year. Nobody touches it until noon."

Fumdoc saluted so hard his helmet fell over his eyes.

## The Prize Loaf [[loom:gwch2]]
The crust sat on its table in the middle of ${square()}, and Fumdoc stood beside it like a statue of extreme seriousness.

A young woman with quick hands and a sewing basket stopped to admire it. "Lovely glaze," said ${brienna()}. "Shame if someone borrowed a corner."

"Nobody touches it until noon," said Fumdoc.

[[loom-alt:gwalt1]]Brienna smiled the smile of someone who has already counted the exits.[[/loom-alt:gwalt1]] She moved on. Fumdoc counted his fingers, just in case.

=== [[loom:gwpb1]]

# The War [[loom:gwact2]]

## Lady Honkwell [[loom:gwch3]]
At a quarter to noon, the sky over the Gloomwater Marsh went white with wings.

They landed in a perfect V on the roof of the Town Hall: two hundred geese, and at their point a goose so large and so grand that the weathervane bowed. ${honkwell()}, matriarch of the ${mention('faction', 'The Honking Host', 'Honking Host')}, looked down at ${crust('the crust')}, and then at Fumdoc.

[[loom-comment:gwcom1]]She did not honk. She did not need to.[[/loom-comment:gwcom1]]

## The Battle of Market Square [[loom:gwch4]]
Fumdoc did what the Watch had taught him in his one hour of training. He blew ${mention('item', 'The Watch Whistle', 'his whistle')}.

Two hundred geese took this as a declaration of war.

What followed is still argued about in the taverns of Mudstone. Some say the Mayor hid in a barrel. Some say the bread-stall collapsed in three places. Everyone agrees that Fumdoc held the line around the crust for eleven full minutes, and that at the end of those minutes he was sitting on the ground, missing his helmet, one boot, and a great deal of confidence.

## Terms of Peace [[loom:gwch5]]
It was ${brienna('Brienna')} who walked into the middle of the square with a bread knife and a very calm face.

"Half for the town," she said to ${honkwell('the goose')}, "and half for the Host. And nobody honks at the boy again."

Lady Honkwell considered this for a long moment. Then she bowed her great white neck. The crust was cut. The war was over.

Fumdoc became Captain of the Watch nine years later. He never blew a whistle again, and to this day he crosses the street when he sees a goose.
`;

	/** Background history: never in the book, placed on the World timeline by its date. */
	const background = (n: string, date: string, notes: string) => ({
		type: 'event' as const,
		name: n,
		notes,
		fields: { [FM.storyDate]: date },
	});

	return {
		book,
		entities: [
			V.region,
			V.mudstone,
			V.townHall,
			{
				type: 'location',
				name: 'Market Square',
				parent: 'Mudstone',
				notes: 'Cobbles, stalls, and on Fair day, the most important loaf of bread in the Vale.',
			},
			V.silverNeedle,
			{
				type: 'character',
				name: 'Sir Fumdoc Buckleshot',
				tags: ['Cast'],
				notes: 'Here a seventeen-year-old squire on his first day in the Watch. Later its captain. Never fond of geese again.',
			},
			{
				type: 'character',
				name: 'Mayor Gangor Bonlon',
				tags: ['Cast'],
				notes: 'Mayor of Mudstone, already. Already generous with promises.',
			},
			{
				type: 'faction',
				name: 'Mudstone Watch',
				notes: 'Keeps the peace, mostly by confiscating things.',
				fields: { [FM.members]: [{ character: character('Sir Fumdoc Buckleshot'), role: 'Squire', location: L.link('location', 'Mudstone') }] },
			},
			{
				type: 'item',
				name: 'The Golden Crust',
				notes: "Mudstone's prize loaf, glazed until it shines like a crown. Wins the Harvest Fair every year.",
			},
			{
				type: 'item',
				name: 'The Watch Whistle',
				notes: 'Issued to every new member of the Watch. Blown once.',
			},
			{
				type: 'quest',
				name: 'Guard the Golden Crust',
				tags: ['main'],
				notes: 'Nobody touches the crust until noon.',
				fields: {
					[FM.questGiver]: [character('Mayor Gangor Bonlon')],
					[FM.questReceived]: chapter("A Squire's First Day"),
					[FM.questOutcome]: 'failed',
					[FM.questOutcomeSession]: chapter('The Battle of Market Square'),
					[FM.reward]: `The Mayor's eternal gratitude, and a slice of ${item('The Golden Crust')}.`,
				},
			},
			{
				type: 'character',
				name: 'Brienna York',
				tags: ['Cast'],
				notes: 'Young, quick-handed, and not yet retired from anything.',
				fields: { [FM.relationships]: [{ type: 'rival', target: character('Sir Fumdoc Buckleshot') }] },
			},
			background('The first Golden Crust', '60 years ago', `Baked by the Mayor's grandmother in ${L.link('location', 'Mudstone')}. She shared the crumbs with ${L.link('faction', 'The Honking Host')}. Nobody wrote that part down. The geese remember.`),
			background('Fumdoc becomes Captain', 'in 9 years', `${character('Sir Fumdoc Buckleshot')} accepts on one condition: no whistles.`),
			actNote('The Fair', 'gwact1', 1, 'Set-up: the squire, the bread, the thief.'),
			chapterNote("A Squire's First Day", 'gwch1', 'The Fair', 1, 'Open with the oversized armour: it tells you everything about Fumdoc.'),
			chapterNote('The Prize Loaf', 'gwch2', 'The Fair', 2),
			{
				type: 'character',
				name: 'Lady Honkwell',
				tags: ['Cast'],
				notes: 'Matriarch of the Honking Host. Very large, very grand, and never needs to honk.',
			},
			{
				type: 'faction',
				name: 'The Honking Host',
				notes: 'Two hundred geese of the Gloomwater Marsh, and one leader.',
				fields: { [FM.members]: [{ character: character('Lady Honkwell'), role: 'Matriarch' }] },
			},
			actNote('The War', 'gwact2', 2, 'Escalation and peace. Keep the battle short and the aftermath warm.'),
			chapterNote('Lady Honkwell', 'gwch3', 'The War', 3),
			chapterNote('The Battle of Market Square', 'gwch4', 'The War', 4),
			chapterNote('Terms of Peace', 'gwch5', 'The War', 5),
			V.tower,
			V.vault,
			V.mill,
		],
		scriptNotes: {
			version: 1,
			comments: {
				gwcom1: [
					{ id: 'gwcom1a', text: 'Strong line. Should it end the chapter?', resolved: false, createdAt: 0, updatedAt: 0, resolvedAt: null },
				],
			},
			altText: {
				gwalt1: {
					id: 'gwalt1',
					options: [
						'Brienna smiled the smile of someone who has already counted the exits.',
						'Brienna smiled like a cat who has found an unlocked window.',
					],
					activeIndex: 0,
					acceptedIndex: null,
				},
			},
			ideas: [
				{ id: 'gwidea1', text: 'Do geese have an anthem?', act: '', after: '' },
				{ id: 'gwidea2', text: 'the whistle comes back. but when?', act: '', after: '' },
				{ id: 'gwidea3', text: 'Better title: Honk', act: '', after: '' },
				{
					id: 'gwidea4',
					text: 'The Mayor rehearses his speech to an empty square. One goose claps.',
					act: 'gwact1',
					after: 'gwch1',
				},
				{ id: 'gwidea5', text: 'Fumdoc tries to negotiate. He brought bread.', act: 'gwact2', after: 'gwch3' },
				{ id: 'gwidea6', text: 'The morning after: feathers in everything, even the soup', act: 'gwact2', after: 'gwch4' },
			],
		},
		maps: valeMap(L, { extraSubPins: [{ name: 'Market Square', x: 40, y: 140, icon: 'lucide-store' }] }),
	};
}
