/**
 * The idea board's cards: loose text a writer jots down beside the script or
 * book before any of it is a scene. They're kept in the project's Script Notes
 * file (script-notes.ts), never in the writing itself.
 *
 * A card remembers its act and the scene or chapter it sits behind, not a
 * position number, so scenes reordered anywhere else keep their cards.
 *
 * No imports and no side effects, so the layout can be checked on its own.
 */

export interface IdeaCard {
	id: string;
	text: string;
	/** Loom id of the act it's in; '' = Unsorted. */
	act: string;
	/** Loom id of the scene or chapter above it; '' = above them all. */
	after: string;
}

/** One column top to bottom: the ids of its cards and its scenes or chapters. */
export interface BoardColumn {
	/** '' = Unsorted. */
	act: string;
	items: string[];
}

/** Tolerant: an entry without an id or text is dropped. */
export function parseIdeas(raw: unknown): IdeaCard[] {
	if (!Array.isArray(raw)) return [];
	const str = (v: unknown) => (typeof v === 'string' ? v : '');
	return (raw as (Partial<IdeaCard> | null)[])
		.map((c) => ({ id: str(c?.id), text: str(c?.text), act: str(c?.act), after: str(c?.after) }))
		.filter((c) => c.id !== '' && c.text !== '');
}

/** The board: Unsorted first, then the acts in order, each with its scenes in
 *  script order and the cards between them. A card of an act that isn't there
 *  shows in Unsorted. */
export function boardColumns(
	acts: readonly { id: string; beats: readonly string[] }[],
	ideas: readonly IdeaCard[]
): BoardColumn[] {
	const known = new Set(acts.map((a) => a.id));
	return [{ id: '', beats: [] as readonly string[] }, ...acts].map(({ id, beats }) => {
		const behind = new Map<string, string[]>(['', ...beats].map((beat) => [beat, []]));
		let last = '';
		for (const card of ideas) {
			if ((known.has(card.act) ? card.act : '') !== id) continue;
			// A card whose scene left the act stays with the card before it.
			if (behind.has(card.after)) last = card.after;
			behind.get(last)?.push(card.id);
		}
		return { act: id, items: [...behind].flatMap(([beat, cards]) => (beat === '' ? cards : [beat, ...cards])) };
	});
}

/** The board with a card or scene in front of `before` in that act's column,
 *  or at its end. */
export function moveOnBoard(columns: readonly BoardColumn[], id: string, act: string, before: string | null): BoardColumn[] {
	return columns.map((col) => {
		const items = col.items.filter((x) => x !== id);
		const at = before === null ? -1 : items.indexOf(before);
		if (col.act === act) items.splice(at < 0 ? items.length : at, 0, id);
		return { act: col.act, items };
	});
}

/** The cards as `columns` shows them. The same array when nothing changed, so
 *  the caller can skip the write. */
export function placeIdeas(columns: readonly BoardColumn[], ideas: IdeaCard[]): IdeaCard[] {
	const byId = new Map(ideas.map((c) => [c.id, c]));
	const known = new Set(columns.map((c) => c.act));
	const next = columns.flatMap(({ act, items }) => {
		let after = '';
		return items.flatMap((id) => {
			const card = byId.get(id);
			if (!card) {
				after = id;
				return [];
			}
			// Its act isn't there: it keeps it, and goes back should the act return
			// (a sync can bring this file before the script).
			const stays = act === '' && !known.has(card.act);
			return [stays || (card.act === act && card.after === after) ? card : { ...card, act, after }];
		});
	});
	return next.length === ideas.length && next.every((c, i) => c === ideas[i]) ? ideas : next;
}
