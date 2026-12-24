import { FM } from '../types';
import type { TutorialEntity, TutorialLinker } from '../tutorial-project';

/**
 * The Soggy Vale — the world every tutorial project shares: its region, the
 * places in it, and its map. Each tutorial adds its own story on top.
 */
export function valePlaces(L: TutorialLinker): Record<'region' | 'mudstone' | 'silverNeedle' | 'townHall' | 'tower' | 'vault' | 'mill', TutorialEntity> {
	const region = { [FM.region]: L.link('region', 'The Soggy Vale') };
	return {
		region: {
			type: 'region',
			name: 'The Soggy Vale',
			notes: 'A damp, cheerful valley of reeds, rivers and opinions. Everything here is a little bit wet, and has been for a while.',
		},
		mudstone: {
			type: 'location',
			name: 'Mudstone',
			notes: 'A river town built on mud and stubbornness. Its motto, carved over the town gate, has worn down to "MUD".',
			fields: region,
		},
		silverNeedle: {
			type: 'location',
			name: 'The Silver Needle',
			parent: 'Mudstone',
			notes: "Brienna York's tailor workshop. Nobody asks why a tailor owns so many skeleton keys.",
		},
		townHall: {
			type: 'location',
			name: 'Town Hall',
			parent: 'Mudstone',
			notes: 'Grand, draughty, and prone to flooding.',
		},
		tower: {
			type: 'location',
			name: "Odus's Tower",
			notes: 'A crooked tower in the marsh, wearing a hat of storm clouds. The door is guarded by a gargoyle with opinions.',
			fields: region,
		},
		vault: {
			type: 'location',
			name: 'Umbrella Vault',
			parent: "Odus's Tower",
			notes: 'Hundreds of umbrellas hang from the ceiling like sleeping bats.',
		},
		// Left off the map on purpose: the tutorial's own zone links to it.
		mill: {
			type: 'location',
			name: 'The Old Mill',
			notes: 'Its wheel has not stopped in forty days. The miller has not slept in thirty-nine.',
			fields: region,
		},
	};
}

/** The Soggy Vale map page. `extraSubPins` adds sublocation markers inside
 *  Mudstone's zone; `itemPins` puts item markers in the tower's zone. */
export function valeMap(L: TutorialLinker, opts: { extraSubPins?: { name: string; x: number; y: number; icon?: string }[]; towerItems?: string[] } = {}): unknown {
	const mudstone = (name: string) => L.target('location', name, 'Mudstone');
	return {
		version: 2,
		activeId: 'tutmap1',
		maps: [
			{
				id: 'tutmap1',
				name: 'The Soggy Vale',
				parentId: null,
				order: 0,
				bg: null,
				images: [],
				labels: [{ id: 'tutlbl1', x: 450, y: -1050, text: 'The Soggy Vale', size: 140, rotation: -4 }],
				zones: [
					zone('tutz1', [
						{ x: -900, y: -950 },
						{ x: -380, y: -1020 },
						{ x: 40, y: -760 },
						{ x: -220, y: -520 },
						{ x: -760, y: -560 },
					], { terrain: 'water', color: '#7fb2d6', alpha: 0.55, name: 'Gloomwater Marsh', named: true }),
					zone('tutz2', [
						{ x: -320, y: -230 },
						{ x: 260, y: -270 },
						{ x: 360, y: 170 },
						{ x: -220, y: 260 },
					], {
						location: L.target('location', 'Mudstone'),
						node: { x: 20, y: 0 },
						nodeSize: 'big',
						subPins: [
							{ loc: mudstone('The Silver Needle'), x: -140, y: -70, icon: 'lucide-scissors' },
							{ loc: mudstone('Town Hall'), x: 170, y: 60, icon: 'lucide-landmark' },
							...(opts.extraSubPins ?? []).map((p) => ({ loc: mudstone(p.name), x: p.x, y: p.y, ...(p.icon ? { icon: p.icon } : {}) })),
						],
					}),
					zone('tutz3', [
						{ x: 1380, y: -720 },
						{ x: 1820, y: -670 },
						{ x: 1860, y: -300 },
						{ x: 1430, y: -270 },
					], {
						location: L.target('location', "Odus's Tower"),
						node: { x: 1720, y: -380 },
						itemPins: (opts.towerItems ?? []).map((name, i) => ({ item: L.target('item', name), x: 1560 + i * 60, y: -360 })),
					}),
					zone('tutz4', [
						{ x: 1480, y: -640 },
						{ x: 1680, y: -640 },
						{ x: 1680, y: -480 },
						{ x: 1480, y: -480 },
					], { location: L.target('location', 'Umbrella Vault', "Odus's Tower"), parentZone: 'tutz3' }),
					{
						...zone('tutr1', [
							{ x: -1000, y: 620 },
							{ x: -200, y: 470 },
							{ x: 600, y: 520 },
							{ x: 1300, y: 220 },
							{ x: 2200, y: 320 },
						], { terrain: 'water', color: '#6fa8d6', alpha: 0.8, name: 'River Drizzle', named: true }),
						kind: 'road',
						width: 70,
					},
					{
						...zone('tutr2', [
							{ x: 310, y: -60 },
							{ x: 700, y: -120 },
							{ x: 1100, y: -360 },
							{ x: 1405, y: -480 },
						], { terrain: 'bricks', color: '#b9a58a', alpha: 0.75 }),
						kind: 'road',
						width: 34,
						startLoc: L.target('location', 'Mudstone'),
						endLoc: L.target('location', "Odus's Tower"),
					},
				],
			},
		],
	};
}

/** A map zone with every field at its default, `extra` on top. */
function zone(id: string, points: { x: number; y: number }[], extra: Record<string, unknown>): Record<string, unknown> {
	return {
		id,
		kind: 'zone',
		points,
		startLoc: null,
		endLoc: null,
		width: 40,
		color: '#c9a36b',
		alpha: 0.35,
		location: null,
		node: null,
		nodeSize: 'regular',
		doors: [],
		itemPins: [],
		subPins: [],
		locked: false,
		terrain: null,
		name: '',
		named: false,
		savedLoc: null,
		parentZone: null,
		...extra,
	};
}
