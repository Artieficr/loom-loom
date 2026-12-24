import { FM } from '../types';
import type { TutorialContent, TutorialLinker } from '../tutorial-project';
import { valeMap, valePlaces } from './soggy-vale';

/**
 * The Writer/Script tutorial project, in English: "The Wizard's Spare Key",
 * set in the Soggy Vale (the world every tutorial shares). Entities are listed
 * in the order their notes were "created", which is what the graph's
 * time-lapse replays.
 */
export const name = "The Wizard's Spare Key";

export function build(L: TutorialLinker): TutorialContent {
	const scene = (name: string) => L.link('scene', name);
	const act = (name: string) => L.link('act', name);
	const character = (name: string) => L.link('character', name);
	const location = (name: string, parent?: string) => L.link('location', name, parent);
	const item = (name: string) => L.link('item', name);
	const V = valePlaces(L);

	const SILVER_MORNING = 'MUDSTONE - THE SILVER NEEDLE — MORNING';
	const TOWN_HALL = 'MUDSTONE - TOWN HALL — DAY';
	const TOWER_DUSK = "ODUS'S TOWER — DUSK";
	const TOWER_NIGHT = "ODUS'S TOWER — NIGHT";
	const VAULT = "ODUS'S TOWER - UMBRELLA VAULT — NIGHT";
	const TOWER_MIDNIGHT = "ODUS'S TOWER — MIDNIGHT";
	const TOWER_DAWN = "ODUS'S TOWER — DAWN";
	const SILVER_DAY = 'MUDSTONE - THE SILVER NEEDLE — DAY';

	const sceneNote = (name: string, id: string, actName: string, seq: number, notes = '') => ({
		type: 'scene' as const,
		name,
		notes,
		fields: { [FM.sceneId]: id, [FM.sceneAct]: act(actName), [FM.seq]: seq },
	});
	const actNote = (name: string, id: string, seq: number, displayTitle: string, notes = '') => ({
		type: 'act' as const,
		name,
		notes,
		fields: { [FM.actId]: id, [FM.seq]: seq, [FM.displayTitle]: displayTitle },
	});

	/** Background history: never in the script, placed on the World timeline by its date. */
	const background = (n: string, date: string, notes: string) => ({
		type: 'event' as const,
		name: n,
		notes,
		fields: { [FM.storyDate]: date },
	});

	return {
		script: SCRIPT,
		entities: [
			V.region,
			V.mudstone,
			{
				type: 'character',
				name: 'Willy Smallhand',
				tags: ['Cast'],
				notes: 'An apprentice locksmith who has never opened a single lock. Endlessly hopeful. Owns eleven lockpicks, all bent.',
				fields: {
					[FM.relationships]: [{ type: 'mentor', target: character('Brienna York') }],
					[FM.items]: [item('The Spare Key')],
				},
			},
			{
				type: 'character',
				name: 'Brienna York',
				tags: ['Cast'],
				notes: 'A retired master thief who now runs a tailor\'s workshop. Says she has gone straight. Her scissors say otherwise.',
				fields: {
					[FM.relationships]: [{ type: 'rival', target: character('Sir Fumdoc Buckleshot') }],
					[FM.items]: [item("Brienna's Lucky Pins")],
				},
			},
			V.silverNeedle,
			V.townHall,
			{
				type: 'character',
				name: 'Mayor Gangor Bonlon',
				tags: ['Cast'],
				notes: 'Mayor of Mudstone. Generous with promises, careful with coins.',
			},
			{
				type: 'character',
				name: 'Sir Fumdoc Buckleshot',
				tags: ['Cast'],
				notes: 'Captain of the Mudstone Watch. Brave in every way except one: geese.',
				fields: { [FM.relationships]: [{ type: 'rival', target: character('Brienna York') }] },
			},
			{
				type: 'faction',
				name: 'Mudstone Watch',
				notes: 'Keeps the peace, mostly by confiscating things.',
				fields: {
					[FM.members]: [{ character: character('Sir Fumdoc Buckleshot'), role: 'Captain', location: location('Mudstone') }],
				},
			},
			{
				type: 'faction',
				name: 'The Guild of Honest Thieves',
				notes: 'Thieves who only steal back what was stolen first. Membership by invitation, and by opening a lock in front of a master.',
				fields: {
					[FM.members]: [
						{ character: character('Brienna York'), role: 'Retired master' },
						{ character: character('Willy Smallhand'), role: 'Applicant' },
					],
				},
			},
			{
				type: 'item',
				name: "Brienna's Lucky Pins",
				notes: 'Two silver lockpicks. Confiscated by the Watch years ago "as evidence". Brienna has never stopped mentioning it.',
			},
			V.tower,
			{
				type: 'character',
				name: 'Odus the Slightly Sullen',
				tags: ['Cast'],
				notes: 'A wizard. Collects umbrellas. Not evil, just very, very tired.',
			},
			{
				type: 'character',
				name: 'Gorga',
				tags: ['Cast'],
				notes: 'The stone gargoyle on the tower door. Demands a password, insults everyone, secretly enjoys company.',
				fields: { [FM.relationships]: [{ type: 'works for', target: character('Odus the Slightly Sullen') }] },
			},
			{ ...V.vault, fields: { [FM.items]: [item('The Weather Umbrella')] } },
			V.mill,
			{
				type: 'item',
				name: 'The Weather Umbrella',
				notes: 'Open it, and it rains — everywhere. Close it, and it stops. The clasp has been stuck for forty days.',
			},
			{
				type: 'item',
				name: 'The Spare Key',
				notes: 'Shaped exactly like a soup spoon. Opens nothing it was made for, and one thing it was not.',
			},
			background('The Great Flood of Old', '100 years ago', `An earlier wizard, an earlier umbrella. ${location('Town Hall', 'Mudstone')} was rebuilt on exactly the same spot, which explains Town Hall.`),
			background('The Watch takes the Lucky Pins', '6 years ago', `${character('Brienna York')} was caught picking the lock of a door that was already open. She calls it her retirement.`),
			background('Odus opens the umbrella', '40 days ago', `${character('Odus the Slightly Sullen')} only wanted to water his garden. Then the clasp stuck.`),
			actNote('Act One', 'tutact1', 1, "The Rain That Wouldn't Stop", 'Set-up: the rain, the reward, the tower.'),
			sceneNote(SILVER_MORNING, 'tutsc1', 'Act One', 0, 'Open on the buckets: the audience should hear the rain before they see anyone.'),
			sceneNote(TOWN_HALL, 'tutsc2', 'Act One', 1),
			{
				type: 'quest',
				name: 'Stop the Endless Rain',
				tags: ['main'],
				notes: 'Whoever stops the rain gets a reward. The Mayor is vague about the size of it.',
				fields: {
					[FM.questGiver]: [character('Mayor Gangor Bonlon')],
					[FM.questReceived]: scene(TOWN_HALL),
					[FM.questOutcome]: 'completed',
					[FM.questOutcomeSession]: scene(TOWER_DAWN),
					[FM.reward]: `A generous reward. Well — a reward. And ${item("Brienna's Lucky Pins")} back for Brienna.`,
					[FM.objectives]: [
						{ name: 'Get into the tower', finishedOn: scene(TOWER_DUSK) },
						{ name: 'Find what causes the rain', finishedOn: scene(VAULT) },
						{ name: 'Close the umbrella', finishedOn: scene(TOWER_DAWN) },
					],
				},
			},
			{
				type: 'quest',
				name: 'The Lucky Pins',
				tags: ['side'],
				notes: 'Brienna wants her lockpicks back from the Watch.',
				fields: {
					[FM.questGiver]: [character('Brienna York')],
					[FM.questReceived]: scene(SILVER_MORNING),
					[FM.questOutcome]: 'completed',
					[FM.questOutcomeSession]: scene(SILVER_DAY),
					[FM.reward]: 'Forty years of muscle memory.',
				},
			},
			sceneNote(TOWER_DUSK, 'tutsc3', 'Act One', 2),
			actNote('Act Two', 'tutact2', 2, 'Up the Tower', 'The heist. Keep it quick and silly.'),
			sceneNote(TOWER_NIGHT, 'tutsc4', 'Act Two', 3, 'The decision point: the audience picks how they climb.'),
			sceneNote(VAULT, 'tutsc5', 'Act Two', 4),
			sceneNote(TOWER_MIDNIGHT, 'tutsc6', 'Act Two', 5),
			actNote('Act Three', 'tutact3', 3, 'Clear Skies, Mostly', 'Pay-off: every set-up from Act One comes back.'),
			sceneNote(TOWER_DAWN, 'tutsc7', 'Act Three', 6),
			sceneNote(SILVER_DAY, 'tutsc8', 'Act Three', 7),
		],
		scriptNotes: {
			version: 1,
			comments: {
				tutcom1: [
					{
						id: 'tutcom1a',
						text: 'Is the snoring gag too long?',
						resolved: false,
						createdAt: 0,
						updatedAt: 0,
						resolvedAt: null,
					},
				],
			},
			altText: {
				tutalt1: {
					id: 'tutalt1',
					options: ['Then turn around, you damp little biscuit.', 'Then turn around, you soggy dumpling.'],
					activeIndex: 0,
					acceptedIndex: null,
				},
			},
			ideas: [
				{ id: 'tutidea1', text: 'What if Odus wants to be robbed?', act: '', after: '' },
				{ id: 'tutidea2', text: "Brienna can't swim. Use it.", act: '', after: '' },
				{ id: 'tutidea3', text: 'a goose. somewhere. important', act: '', after: '' },
				{ id: 'tutidea4', text: 'Better title: Nine Hundred Umbrellas', act: '', after: '' },
				{ id: 'tutidea5', text: 'Willy lies about having done this before', act: 'tutact1', after: 'tutsc1' },
				{ id: 'tutidea6', text: 'The key was under the mat all along', act: 'tutact2', after: 'tutsc4' },
				{
					id: 'tutidea7',
					text: 'Stuck between two doors, they argue about whose plan this was',
					act: 'tutact2',
					after: 'tutsc4',
				},
				{
					id: 'tutidea8',
					text: 'The rain stops for exactly one minute. Nobody knows what to do.',
					act: 'tutact3',
					after: 'tutsc7',
				},
			],
		},
		maps: valeMap(L, { towerItems: ['The Weather Umbrella'] }),
	};
}

const SCRIPT = `Title: The Wizard's Spare Key
Credit: Written by
Author: Loom Loom! Tutorial
Draft date: 2026-10-27

# Act One [[loom:tutact1]]
>**The Rain That Wouldn't Stop**<

INT. MUDSTONE - THE SILVER NEEDLE - MORNING [[loom:tutsc1]]

Rain drums on the roof of a cramped tailor's workshop. Buckets stand between the dress forms, each one ringing a different note.

WILLY SMALLHAND (20s, all elbows and optimism) kneels before a small wooden sewing box, a bent wire in each hand.

WILLY SMALLHAND
Almost... almost...

The wire snaps. The box stays shut.

BRIENNA YORK (60s, sharp eyes, sharper scissors) doesn't look up from her stitching.

BRIENNA YORK
That box isn't even locked, Willy. The lid sticks.

WILLY SMALLHAND
Then I've learned something about lids.

Brienna glances at an empty velvet case on the shelf.

BRIENNA YORK
Forty years I opened locks with my @[Brienna's Lucky Pins|Lucky Pins]. Then the @[Mudstone Watch] took them "as evidence". Evidence of what? Talent?

A drip lands squarely in her teacup.

INT. MUDSTONE - TOWN HALL - DAY [[loom:tutsc2]]

A grand hall, slowly becoming a pond. MAYOR GANGOR BONLON (50s, a chain of office worth more than the building) stands on a chair. SIR FUMDOC BUCKLESHOT (40s, polished armour, nervous eyes) guards the door.

MAYOR GANGOR BONLON
Forty days of rain! The market floats! @[The Old Mill] will not stop turning! The ducks have formed a union!

SIR FUMDOC BUCKLESHOT
Not ducks, Mayor. Geese.

He shudders. Outside the window, a goose stares at him.

MAYOR GANGOR BONLON
Whoever stops this rain gets a reward. A generous one. Well — a reward.

Willy steps forward, dripping.

WILLY SMALLHAND
Everyone knows it's the wizard. Odus. In the tower.

SIR FUMDOC BUCKLESHOT
The Watch doesn't go near that tower. There's a gargoyle. It's rude.

Brienna appears at Willy's shoulder.

BRIENNA YORK
We'll go. If the Watch gives back my pins.

SIR FUMDOC BUCKLESHOT
Those are evidence!

MAYOR GANGOR BONLON
Fine! Pins on success. Now go, before the town hall becomes the town harbour.

EXT. ODUS'S TOWER - DUSK [[loom:tutsc3]]

A crooked tower rises out of the marsh, wearing a hat of storm clouds. On its door crouches GORGA, a stone gargoyle with mossy eyebrows.

GORGA
Password.

WILLY SMALLHAND
We don't have one.

GORGA
[[loom-alt:tutalt1]]Then turn around, you damp little biscuit.[[/loom-alt:tutalt1]]

Willy kneels at the lock and gets to work. Ten seconds. Thirty. A minute. Gorga starts to giggle. Then to laugh. He laughs so hard his stone jaw drops open — and the door, which is attached to his jaw, swings open with it.

BRIENNA YORK
That counts.

# Act Two [[loom:tutact2]]
>**Up the Tower**<

INT. ODUS'S TOWER - NIGHT [[loom:tutsc4]]

A spiral staircase, buried in umbrellas: open, closed, inside out.

[[loom-comment:tutcom1]]Snoring echoes down from somewhere above. It is so loud the umbrellas flap in time with it.[[/loom-comment:tutcom1]]

BRIENNA YORK
Two ways up. Quiet, or polite.

### Branch A — Sneak past [[loom:tutbr1]]
= branch: TOWER-DP-01
>**Branch A — Sneak past**<

They tiptoe. Willy steps on an umbrella. It opens with a loud FWOOMP.

WILLY SMALLHAND
...That was the quiet way.

### Branch B — Knock politely [[loom:tutbr2]]
= branch: TOWER-DP-01
>**Branch B — Knock politely**<

Willy knocks on the banister. Nothing. He knocks on an umbrella. It opens, politely.

WILLY SMALLHAND
See? Manners.

= gather

The snoring stops for a moment. Then carries on. They climb.

INT. ODUS'S TOWER - UMBRELLA VAULT - NIGHT [[loom:tutsc5]]

A round vault. Hundreds of umbrellas hang from the ceiling like sleeping bats. In the centre, on a pedestal, one umbrella stands open — and it is raining underneath it. Indoors. On purpose.

WILLY SMALLHAND
That's @[The Weather Umbrella]. It's raining under an umbrella. That's backwards.

BRIENNA YORK
Backwards is a wizard's favourite direction.

On a hook beside it hangs @[The Spare Key], shaped exactly like a soup spoon. Willy pockets it.

WILLY SMALLHAND
For later. Or for soup.

INT. ODUS'S TOWER - MIDNIGHT [[loom:tutsc6]]

A cluttered study. ODUS THE SLIGHTLY SULLEN (ageless, mostly beard) sits up in an armchair, slippers on, hat askew.

ODUS THE SLIGHTLY SULLEN
Burglars. At midnight. In this weather.

WILLY SMALLHAND
We came to close your umbrella!

ODUS THE SLIGHTLY SULLEN
So did I. Forty days ago. The clasp is stuck. I've tried spells, threats, and asking nicely.

BRIENNA YORK
Have you tried a locksmith?

Odus looks at Willy. Willy looks at the spoon.

=== [[loom:tutpb1]]

# Act Three [[loom:tutact3]]
>**Clear Skies, Mostly**<

EXT. ODUS'S TOWER - DAWN [[loom:tutsc7]]

The umbrella has been carried up to the roof. Rain pours from it in sheets. Willy tries @[The Spare Key] in the clasp. It doesn't fit. He turns it around and pries gently with the spoon end instead.

Click.

The umbrella folds. The clouds blink. The sun comes out, slightly embarrassed.

GORGA
...Fine. That was impressive.

Below, SIR FUMDOC BUCKLESHOT sprints up the hill, pursued by a flock of furious geese.

SIR FUMDOC BUCKLESHOT
Is it over? Please say it's over!

INT. MUDSTONE - THE SILVER NEEDLE - DAY [[loom:tutsc8]]

Sunlight pours through the window. The buckets are now flower pots. A party is in progress.

Sir Fumdoc sets a velvet case on the table and steps back, as if it might bite.

SIR FUMDOC BUCKLESHOT
Your @[Brienna's Lucky Pins|pins], madam. The evidence has been... reconsidered.

BRIENNA YORK
About time.

ODUS THE SLIGHTLY SULLEN
I'm opening an umbrella shop. Closing them is someone else's problem.

Brienna pins a small brass badge to Willy's coat: the sign of @[The Guild of Honest Thieves].

BRIENNA YORK
First lock you ever opened. Don't let it go to your head.

WILLY SMALLHAND
It was a clasp.

BRIENNA YORK
Don't let that go to your head either.

> THE END <
`;
