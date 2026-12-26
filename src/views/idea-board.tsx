import { Menu, debounce } from 'obsidian';
import {
	CSSProperties,
	MouseEvent as ReactMouseEvent,
	PointerEvent as ReactPointerEvent,
	ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react';
import { createPortal } from 'react-dom';
import { autoGrowTextarea } from '../display';
import { newSceneId } from '../fountain';
import { t } from '../i18n';
import { BoardColumn, IdeaCard, boardColumns, moveOnBoard, placeIdeas } from '../ideas';
import type { ProjectDef } from '../indexer';
import { CreateEntityModal } from '../project';
import { projectRoleType } from '../project-kind';
import { advanceTutorial, currentTutorialStep } from '../tutorial';
import { AddButton, MoreButton, NameLink, StartCue, Truncated, scrollAtEdges, usePickUp } from './common';
import type { OutlineAct } from './outline';
import type { LoomNavigator } from './react-view';
import { mutateScriptNotes } from './script-notes';

/** How long typing rests before the card is saved. */
const SAVE_DELAY = 600;

/** A place on the board: in front of `before`, or at the column's end. */
interface Spot {
	act: string;
	before: string | null;
}

interface Drag {
	id: string;
	/** Null where it can't be dropped. */
	spot: Spot | null;
	/** Where the carried copy is. */
	x: number;
	y: number;
	width: number;
	/** The room it takes in a column. */
	slot: number;
}

/**
 * The idea board: loose cards in a column per act, and one for cards that don't
 * belong anywhere yet. A card is only its text. An act's written scenes or
 * chapters sit among its cards in their real order, and moving one moves its
 * text.
 */
export function IdeaBoard({
	view,
	project,
	acts,
	saved,
	onMoveBeat,
}: {
	view: LoomNavigator;
	project: ProjectDef;
	acts: OutlineAct[];
	/** The cards in the Script Notes file. */
	saved: IdeaCard[];
	/** Moves a scene or chapter in the text. */
	onMoveBeat: (id: string, act: string, before: string | null) => void;
}) {
	const { plugin } = view;
	const beatType = projectRoleType(project.config, 'beat');
	const color = { '--loom-idea-color': plugin.settings.nodeColors[beatType] } as CSSProperties;
	const latestActs = useRef(acts);
	latestActs.current = acts;

	const step = currentTutorialStep(project.config);
	useEffect(() => {
		if (step === 'openIdeas') advanceTutorial(plugin, project, step);
	}, [step, plugin, project]);
	const lit = step === 'ideasCard';

	// --- Cards ------------------------------------------------------------------

	const [ideas, setIdeas] = useState(saved);
	const writing = useRef(0);
	useEffect(() => {
		if (writing.current === 0) setIdeas(saved);
	}, [saved]);
	/** Changes the cards, on the board at once and in the file right after. */
	const edit = (change: (cards: IdeaCard[]) => IdeaCard[]) => {
		setIdeas(change);
		writing.current += 1;
		void mutateScriptNotes(plugin.app, project, (notes) => {
			const next = change(notes.ideas);
			return next === notes.ideas ? notes : { ...notes, ideas: next };
		})
			.then(
				(notes) => notes.ideas,
				() => null
			)
			.then((now) => {
				writing.current -= 1;
				// The file's own cards, so another tab's changes show too.
				if (now && writing.current === 0) setIdeas(now);
			});
	};

	/** The card being typed. `at` = where a new one goes: it joins the others
	 *  with its first text. */
	const [typing, setTyping] = useState<{ id: string; caret: number | null; at?: Spot } | null>(null);

	const beats = useMemo(
		() =>
			new Map(
				acts.flatMap((a) =>
					a.beats.map((b) => {
						const cast = b.note ? plugin.indexer.resolveAll([...b.note.sceneCast, ...b.note.chapterCast], b.note.path) : [];
						return [b.id, { ...b, cast: cast.map((r) => r.name).join(', ') }];
					})
				)
			),
		[acts, plugin]
	);
	const byId = new Map(ideas.map((c) => [c.id, c]));
	const layOut = (cards: readonly IdeaCard[]) =>
		boardColumns(
			acts.map((a) => ({ id: a.id, beats: a.beats.map((b) => b.id) })),
			cards
		);
	const place = (cards: IdeaCard[], id: string, { act, before }: Spot) =>
		placeIdeas(moveOnBoard(layOut(cards), id, act, before), cards);
	let columns = layOut(ideas);
	if (typing?.at && !byId.has(typing.id)) columns = moveOnBoard(columns, typing.id, typing.at.act, typing.at.before);

	const save = (id: string, text: string, at?: Spot) =>
		edit((cards) => {
			const card = cards.find((c) => c.id === id);
			if (card) return card.text === text ? cards : cards.map((c) => (c === card ? { ...c, text } : c));
			return at ? place([...cards, { id, text, act: at.act, after: '' }], id, at) : cards;
		});
	const remove = (id: string) =>
		edit((cards) => (cards.some((c) => c.id === id) ? cards.filter((c) => c.id !== id) : cards));
	const addCard = (at: Spot) => setTyping({ id: newSceneId(), caret: null, at });

	/** A card is done with: kept, or gone if it's empty. `next` = Enter, which
	 *  goes on to a new one below it. */
	const endTyping = (id: string, text: string, at: Spot | undefined, next: boolean) => {
		if (text !== '') save(id, text, at);
		else remove(id);
		const col = next && text !== '' ? columns.find((c) => c.items.includes(id)) : undefined;
		if (col) addCard({ act: col.act, before: col.items[col.items.indexOf(id) + 1] ?? null });
		else setTyping((cur) => (cur?.id === id ? null : cur));
	};

	/** Opens the new-scene dialog with the card's text as its Notes. The scene
	 *  takes the card's place. */
	const turnInto = (card: IdeaCard, col: BoardColumn) => {
		const above = col.items.slice(0, col.items.indexOf(card.id)).filter((id) => beats.has(id));
		const act = acts.find((a) => a.id === col.act);
		new CreateEntityModal(plugin, beatType, project, {
			defaultAct: act?.note,
			// From Unsorted it goes where any new one does.
			insertBefore: act?.beats[above.length]?.id,
			notes: card.text,
			onCreated: (_file, id = '') => {
				const now = latestActs.current.find((a) => a.id === col.act)?.beats.map((b) => b.id) ?? [];
				const at = now.indexOf(id);
				// The dialog may have put it somewhere else after all.
				const inPlace = at >= 0 && now[at - 1] === above[above.length - 1];
				edit((cards) => {
					const rest = cards.filter((c) => c.id !== card.id);
					if (!inPlace) return rest;
					// The cards below it now sit below the scene.
					const swapped = layOut(cards).map((c) => ({ ...c, items: c.items.map((x) => (x === card.id ? id : x)) }));
					return placeIdeas(swapped, rest);
				});
			},
		}).open();
	};

	const cardMenu = (card: IdeaCard, col: BoardColumn): Menu =>
		new Menu()
			.addItem((item) =>
				item
					.setTitle(t(beatType === 'chapter' ? 'view.ideas.turnIntoChapter' : 'view.ideas.turnIntoScene'))
					.setIcon('file-plus')
					.onClick(() => turnInto(card, col))
			)
			.addItem((item) =>
				item
					.setTitle(t('project.common.delete'))
					.setIcon('trash-2')
					.setWarning(true)
					.onClick(() => remove(card.id))
			);

	// --- Drag -------------------------------------------------------------------

	const board = useRef<HTMLDivElement>(null);
	const press = useRef<{
		pointerId: number;
		id: string;
		startX: number;
		startY: number;
		x: number;
		y: number;
		/** The card's box when it was picked up. */
		box: DOMRect;
		/** The column under the pointer. */
		col: HTMLElement | null;
		/** Set once the press has turned into a drag. */
		active: boolean;
		drag: Drag | null;
	} | null>(null);
	const [drag, setDrag] = useState<Drag | null>(null);
	const pickUp = usePickUp(board);

	const onPress = (e: ReactPointerEvent<HTMLElement>, id: string) => {
		// The "⋯" is pressed, not the card.
		if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button')) return;
		press.current = {
			pointerId: e.pointerId,
			id,
			startX: e.clientX,
			startY: e.clientY,
			x: e.clientX,
			y: e.clientY,
			box: e.currentTarget.getBoundingClientRect(),
			col: null,
			active: false,
			drag: null,
		};
		pickUp(e, () => {
			if (!press.current || !board.current) return;
			press.current.active = true;
			scrollAtEdges(board.current.win, () => {
				const at = press.current;
				if (!at?.col || !board.current) return null;
				return [
					{ el: board.current, x: at.x },
					{ el: at.col, y: at.y },
				];
			});
			trackDrag();
		});
	};

	const onPressMove = (e: ReactPointerEvent) => {
		const held = press.current;
		if (held?.pointerId !== e.pointerId) return;
		held.x = e.clientX;
		held.y = e.clientY;
		trackDrag();
	};

	/** Works out where the held card would land, and shows it. */
	const trackDrag = () => {
		const held = press.current;
		const el = board.current;
		if (!held?.active || !el) return;
		const cols = [...el.querySelectorAll<HTMLElement>('[data-act]')];
		const col = cols.find((c) => held.x < c.getBoundingClientRect().right) ?? cols[cols.length - 1];
		held.col = col;
		const act = col.dataset.act ?? '';
		const y = held.y - col.getBoundingClientRect().top + col.scrollTop;
		// Offsets leave out the slide of the cards making room, so the spot
		// doesn't flicker as they move.
		const below = [...col.querySelectorAll<HTMLElement>('[data-card]')].find(
			(c) => c.dataset.card !== held.id && c.offsetTop + c.offsetHeight / 2 > y
		);
		held.drag = {
			id: held.id,
			// What's written is always in an act.
			spot: act === '' && beats.has(held.id) ? null : { act, before: below?.dataset.card ?? null },
			x: held.box.left + held.x - held.startX,
			y: held.box.top + held.y - held.startY,
			width: held.box.width,
			slot: held.box.height + (parseFloat(el.win.getComputedStyle(col).rowGap) || 0),
		};
		setDrag(held.drag);
	};

	const onRelease = (e: ReactPointerEvent) => {
		if (press.current?.pointerId !== e.pointerId) return;
		const done = press.current.drag;
		press.current = null;
		setDrag(null);
		if (!done?.spot || e.type !== 'pointerup') return;
		const { id, spot } = done;
		// Deleted elsewhere while it was held.
		if (!byId.has(id) && !beats.has(id)) return;
		edit((cards) => place(cards, id, spot));
		const from = acts.find((a) => a.beats.some((b) => b.id === id));
		if (!from) return;
		const next = (col: BoardColumn | undefined) => col?.items.slice(col.items.indexOf(id) + 1).find((x) => beats.has(x)) ?? null;
		const before = next(moveOnBoard(columns, id, spot.act, spot.before).find((c) => c.act === spot.act));
		if (spot.act !== from.id || before !== next(columns.find((c) => c.act === from.id))) onMoveBeat(id, spot.act, before);
	};

	/** The slide that makes room for the held card and closes the gap it left.
	 *  `id` null = the column's "Add a card". */
	const slide = (col: BoardColumn, id: string | null): CSSProperties | undefined => {
		if (!drag) return undefined;
		if (id === drag.id) return { visibility: 'hidden' };
		const end = col.items.length;
		const at = id === null ? end : col.items.indexOf(id);
		const from = col.items.indexOf(drag.id);
		const to = drag.spot?.before ? col.items.indexOf(drag.spot.before) : end;
		const by = (drag.spot?.act === col.act && at >= to ? drag.slot : 0) - (from >= 0 && at > from ? drag.slot : 0);
		return by === 0 ? undefined : { transform: `translateY(${by}px)` };
	};

	// --- Render -----------------------------------------------------------------

	const face = (id: string): ReactNode => {
		const beat = beats.get(id);
		if (!beat) return byId.get(id)?.text;
		return (
			<>
				<div className="loom-idea-title">{beat.title}</div>
				{beat.cast !== '' || beat.pages !== '' ? (
					<div className="loom-idea-small">
						<Truncated className="loom-idea-cast" text={beat.cast} />
						<span className="loom-idea-pages">{beat.pages}</span>
					</div>
				) : null}
			</>
		);
	};
	const look = (id: string) => (beats.has(id) ? 'loom-idea loom-idea-beat' : 'loom-idea');

	const item = (col: BoardColumn, id: string): ReactNode => {
		const card = byId.get(id);
		if (typing?.id === id) {
			return (
				<CardEditor
					key={id}
					id={id}
					text={card?.text ?? ''}
					caret={typing.caret}
					style={slide(col, id)}
					onSave={(text) => save(id, text, typing.at)}
					onEnd={(text, next) => endTyping(id, text, typing.at, next)}
				/>
			);
		}
		const note = beats.get(id)?.note;
		const open = (caret: number | null) => {
			if (card) setTyping({ id, caret });
			else if (note) view.openEntity(note.path);
		};
		return (
			<div
				key={id}
				className={look(id)}
				data-card={id}
				role="button"
				tabIndex={0}
				style={slide(col, id)}
				onPointerDown={(e) => onPress(e, id)}
				onClick={(e) => open(caretAt(e))}
				onKeyDown={(e) => {
					// Not one meant for the button in it.
					if (e.key !== 'Enter' || e.target !== e.currentTarget) return;
					e.preventDefault();
					open(null);
				}}
				onContextMenu={(e) => {
					const menu = card ? cardMenu(card, col) : note ? plugin.noteMenu(note) : null;
					if (!menu) return;
					e.preventDefault();
					menu.showAtMouseEvent(e.nativeEvent);
				}}
			>
				{face(id)}
				{card ? <MoreButton menu={() => cardMenu(card, col)} /> : null}
			</div>
		);
	};

	return (
		<>
			{lit ? (
				<StartCue
					inline
					text={t(beatType === 'chapter' ? 'tutorial.ideasChapter' : 'tutorial.ideasScene')}
					onNext={() => advanceTutorial(plugin, project, 'ideasCard')}
				/>
			) : null}
			<div
				className={drag ? 'loom-ideas loom-ideas-dragging' : 'loom-ideas'}
				style={color}
				ref={board}
				data-tutorial-target={lit ? '' : undefined}
				onScroll={trackDrag}
				onPointerMove={onPressMove}
				onPointerUp={onRelease}
				onPointerCancel={onRelease}
			>
				{columns.map((col) => {
					const act = acts.find((a) => a.id === col.act);
					const note = act?.note;
					const landing = drag?.spot?.act === col.act && !col.items.includes(drag.id);
					return (
						<div
							key={col.act}
							className={act ? 'loom-ideas-column' : 'loom-ideas-column loom-ideas-unsorted'}
							data-act={col.act}
							style={landing ? { paddingBottom: `calc(var(--size-4-2) + ${drag.slot}px)` } : undefined}
							onScroll={trackDrag}
						>
							<div className="loom-ideas-head">
								{note ? (
									<NameLink text={act.title} onOpen={(newTab) => view.openEntity(note.path, newTab)} />
								) : (
									<span>{act ? act.title : t('view.ideas.unsorted')}</span>
								)}
								{col.items.length > 0 ? <span className="loom-count">{col.items.length}</span> : null}
							</div>
							{act || ideas.length > 0 ? null : <div className="loom-none">{t('view.ideas.hint')}</div>}
							{col.items.map((id) => item(col, id))}
							<div
								style={slide(col, null)}
								// Keeps an empty card from vanishing, and this from jumping
								// up, before the click arrives.
								onMouseDown={(e) => e.preventDefault()}
							>
								<AddButton label={t('view.ideas.addCard')} onClick={() => addCard({ act: col.act, before: null })} />
							</div>
						</div>
					);
				})}
				{drag && board.current
					? createPortal(
							<div className={`${look(drag.id)} loom-idea-carried`} style={{ ...color, left: drag.x, top: drag.y, width: drag.width }}>
								{face(drag.id)}
							</div>,
							board.current.doc.body
						)
					: null}
			</div>
		</>
	);
}

/** Where in a card's text a click landed; null where that can't be told. */
function caretAt(e: ReactMouseEvent<HTMLElement>): number | null {
	const doc: Partial<Document> = e.currentTarget.doc;
	// Missing where Obsidian's installer is older than the app.
	const spot = doc.caretPositionFromPoint?.call(doc, e.clientX, e.clientY);
	return spot && spot.offsetNode.parentNode === e.currentTarget ? spot.offset : null;
}

/** The card being typed. Its text is saved along the way; `onEnd` gets it for
 *  good, also when the board goes away with the card still open. */
function CardEditor({
	id,
	text,
	caret,
	style,
	onSave,
	onEnd,
}: {
	id: string;
	text: string;
	/** Null = at the end. */
	caret: number | null;
	style: CSSProperties | undefined;
	onSave: (text: string) => void;
	onEnd: (text: string, next: boolean) => void;
}) {
	const ref = useRef<HTMLTextAreaElement>(null);
	const latest = useRef({ onSave, onEnd });
	latest.current = { onSave, onEnd };
	const saveSoon = useMemo(
		() =>
			debounce(
				(value: string) => {
					if (value !== '') latest.current.onSave(value);
				},
				SAVE_DELAY,
				true
			),
		[]
	);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		autoGrowTextarea(el);
		el.focus();
		el.setSelectionRange(caret ?? el.value.length, caret ?? el.value.length);
		return () => {
			saveSoon.cancel();
			latest.current.onEnd(el.value.trim(), false);
		};
	}, []);
	return (
		<textarea
			ref={ref}
			className="loom-idea loom-idea-typing"
			data-card={id}
			rows={1}
			defaultValue={text}
			style={style}
			onInput={(e) => {
				autoGrowTextarea(e.currentTarget);
				saveSoon(e.currentTarget.value.trim());
			}}
			onKeyDown={(e) => {
				if (e.key === 'Escape') e.currentTarget.blur();
				// Enter also picks a word in an input method's list.
				if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
				e.preventDefault();
				onEnd(e.currentTarget.value.trim(), true);
			}}
			onBlur={(e) => {
				// Still the focused field when it's the window that lost focus.
				if (e.currentTarget.doc.activeElement !== e.currentTarget) onEnd(e.currentTarget.value.trim(), false);
			}}
		/>
	);
}
