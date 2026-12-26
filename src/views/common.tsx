import { App, type Menu, Notice, normalizePath, setTooltip } from 'obsidian';
import {
	CSSProperties,
	Fragment,
	HTMLAttributes,
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
	ReactNode,
	RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from 'react';
import {
	BOOK_ICON,
	ENTITY_META,
	EntityRecord,
	EntityType,
	FM,
	MAPS_ICON,
	SCRIPT_ICON,
	PC_GROUP_ICON,
	VIEW_GRAPH,
	VIEW_GROUP,
	VIEW_LIST,
	VIEW_MAP,
	bookLabel,
	entityPlural,
	mapsLabel,
	newEntityTitle,
	questOutcomeLabel,
	scriptLabel,
	seqKey,
} from '../types';
import { groupNameOf } from '../calendar';
import { features, projectRoleType, projectTypes, roleOf } from '../project-kind';
import { createScriptFile } from './script-buffer';
import { createBookFile } from './book-view';
import { QUICK_NOTES_ICON, QuickNotesPanel, useQuickNotesToggle } from './quick-notes';
import { ProjectDef, linkTargetOf } from '../indexer';
import { setLoomKey, writeFmAt } from '../fm';
import { LoomNavigator } from './react-view';
import { useFocus } from './hooks';
import type { LinkOption } from './markdown-field';
import { CreateEntityModal, EntityTypeSuggestModal, READABLE, showTypeFilterMenu } from '../project';
import { chipLook, plainLine, recordLabel } from '../display';
import { LocaleKey, t } from '../i18n';
import {
	TutorialPage,
	TutorialStep,
	currentTutorialStep,
	setTutorialPaused,
	tutorialPaused,
	tutorialRoute,
	tutorialRouteKey,
	tutorialTabCue,
} from '../tutorial';
import { CUE_ARROW, startSpotlight } from '../tutorial-spotlight';
import { preventOrphans } from '../fountain';
import type LoomLoomPlugin from '../main';
import { AddButton, Icon, IconButton, MoreButton, NameLink, Tabs, Tag, Truncated, cx, wantsNewTab } from './ui';

export * from './ui';

/** `list` with the item at `from` moved to `to`. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
	const next = [...list];
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved);
	return next;
}

/** Cursor travel (px) that turns a press into a drag instead of a click. */
const DRAG_THRESHOLD = 5;
/** How long (ms) a finger rests on something to pick it up. */
const LIFT_MS = 300;

/**
 * Tells a drag from a click, and from a finger's scrolling, for everything that
 * can be picked up inside `area`. Call what it returns on a press: `begin` runs
 * once that's a drag, which takes a mouse some movement and a finger a short
 * rest (a finger that moves sooner scrolls). A finger that lifts off without
 * having moved cancels the press, so nothing is dropped and its tap or menu
 * counts; the click that follows a real drag is swallowed. The moves and the
 * release are for `area` to handle.
 */
export function usePickUp(area: { current: HTMLElement | null }): (e: ReactPointerEvent, begin: () => void) => void {
	const held = useRef<{
		id: number;
		x: number;
		y: number;
		/** What was pressed. */
		target: EventTarget;
		pick: () => void;
		lift: number;
		begun: boolean;
		moved: boolean;
		menu: MouseEvent | null;
	} | null>(null);
	useEffect(() => {
		const el = area.current;
		if (!el) return;
		let dropped = false;
		const cancel = (pointerId: number) =>
			el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId }));
		const onMove = (e: PointerEvent) => {
			const h = held.current;
			if (!h || h.id !== e.pointerId) return;
			// Let go where that couldn't be seen.
			if (e.buttons === 0) {
				cancel(h.id);
				return;
			}
			if (h.moved || Math.hypot(e.clientX - h.x, e.clientY - h.y) < DRAG_THRESHOLD) return;
			if (e.pointerType === 'touch' && !h.begun) {
				window.clearTimeout(h.lift);
				held.current = null;
				return;
			}
			h.moved = true;
			dropped = true;
			if (!h.begun) h.pick();
		};
		const onEnd = (e: PointerEvent) => {
			const h = held.current;
			if (!h || h.id !== e.pointerId) return;
			window.clearTimeout(h.lift);
			held.current = null;
			if (h.moved) {
				window.setTimeout(() => (dropped = false));
				return;
			}
			if (!h.begun || e.type !== 'pointerup') return;
			e.stopPropagation();
			cancel(h.id);
			if (!h.menu) return;
			const { clientX, clientY } = h.menu;
			window.setTimeout(() =>
				h.target.dispatchEvent(
					new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: el.win, button: 2, clientX, clientY })
				)
			);
		};
		const off = new AbortController();
		const { signal } = off;
		// All ahead of the handlers of what's inside.
		el.addEventListener('pointermove', onMove, { capture: true, signal });
		el.addEventListener('pointerup', onEnd, { capture: true, signal });
		el.addEventListener('pointercancel', onEnd, { capture: true, signal });
		// Keeps a held finger from scrolling. A browser only asks this of what was
		// listening before the touch began.
		el.addEventListener('touchmove', (e) => held.current?.begun && e.preventDefault(), { passive: false, signal });
		// Some systems open a resting finger's menu while it's still down.
		el.addEventListener(
			'contextmenu',
			(e) => {
				const h = held.current;
				if (!h?.begun) return;
				e.preventDefault();
				e.stopPropagation();
				h.menu = e;
			},
			{ capture: true, signal }
		);
		el.addEventListener(
			'click',
			(e) => {
				if (dropped) e.stopPropagation();
			},
			{ capture: true, signal }
		);
		return () => off.abort();
	}, []);
	return (e, begin) => {
		const id = e.pointerId;
		e.currentTarget.setPointerCapture(id);
		// From here on `area` has the pointer: what was pressed can go away.
		const pick = () => {
			area.current?.setPointerCapture(id);
			h.begun = true;
			begin();
		};
		const h = { id, x: e.clientX, y: e.clientY, target: e.target, pick, lift: 0, begun: false, moved: false, menu: null };
		window.clearTimeout(held.current?.lift);
		if (e.pointerType === 'touch') h.lift = window.setTimeout(pick, LIFT_MS);
		held.current = h;
	};
}

/** A drag held this close (px) to an edge scrolls, this fast (px per ms). */
const EDGE = 40;
const EDGE_SPEED = 0.7;

/** For as long as a drag is held at or past an edge of something that scrolls,
 *  scrolls it. `held` gives what may scroll now and where the pointer is on
 *  the axis it scrolls along; null once the drag is over. */
export function scrollAtEdges(win: Window, held: () => { el: HTMLElement; x?: number; y?: number }[] | null): void {
	let last = win.performance.now();
	const step = (now: number) => {
		const all = held();
		if (!all) return;
		const by = (now - last) * EDGE_SPEED;
		last = now;
		// An edge out of the window can't be reached: the window's counts then.
		const pull = (p: number | undefined, from: number, to: number, end: number) =>
			p === undefined ? 0 : p > Math.min(to, end) - EDGE ? by : p < Math.max(from, 0) + EDGE ? -by : 0;
		for (const { el, x, y } of all) {
			const { left, right, top, bottom } = el.getBoundingClientRect();
			el.scrollLeft += pull(x, left, right, win.innerWidth);
			el.scrollTop += pull(y, top, bottom, win.innerHeight);
		}
		win.requestAnimationFrame(step);
	};
	win.requestAnimationFrame(step);
}

/** A row that its handle can move, and a list of them with its heading first. */
const ROW = '[data-seq-row]';
const LIST = '[data-seq-list]';

/** What the place `to` among the other `lines` comes to. In one list that's all
 *  there is to it; across several, it's a place in the list whose heading is the
 *  nearest above, never one after a line that's in no list. */
function placeAmong(lines: HTMLElement[], to: number, across?: boolean): { to: number; index: number; list?: string } {
	if (!across) return { to, index: to };
	const isRow = (k: number) => lines[k].matches(ROW);
	const listOf = (k: number) => lines[k].closest(LIST)?.getAttribute('data-seq-list') ?? undefined;
	let at = Math.max(to, lines.findIndex((_, k) => !isRow(k)) + 1);
	while (listOf(at - 1) === undefined) at--;
	let head = at - 1;
	while (isRow(head)) head--;
	return { to: at, index: at - 1 - head, list: listOf(head) };
}

/** Lifts one of `lines`: it rides the pointer, and the others make way as it
 *  covers half of them. All of it is written straight on the elements, so
 *  nothing is drawn again before the drop. */
function liftRow(row: HTMLElement, lines: HTMLElement[], x: number, y: number, across?: boolean) {
	const rects = lines.map((el) => el.getBoundingClientRect());
	const from = lines.indexOf(row);
	const own = rects[from];
	const others = lines.filter((el) => el !== row);
	const stay = rects.filter((_, k) => k !== from);
	// Cards that stand side by side change places; rows close up by one row.
	const grid = rects.some((r, k) => k > 0 && r.top < rects[k - 1].bottom - 1);
	const gaps = [rects[from + 1]?.top - own.bottom, own.top - rects[from - 1]?.bottom].filter((gap) => gap >= 0);
	const slot = own.height + (gaps.length > 0 ? Math.min(...gaps) : 0);
	let scroller = row.parentElement;
	while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY)))
		scroller = scroller.parentElement;
	const scrolled = scroller?.scrollTop ?? 0;
	const mid = (r: DOMRect) => r.top + r.height / 2;
	/** `by`, but no further than the others reach. */
	const within = (by: number, start: 'left' | 'top', end: 'right' | 'bottom') =>
		Math.max(
			Math.min(...rects.map((r) => r[start])) - own[start],
			Math.min(Math.max(...rects.map((r) => r[end])) - own[end], by)
		);
	row.addClass('loom-row-held');
	for (const el of others) el.addClass('loom-row-aside');
	const held = {
		x,
		y,
		from,
		to: from,
		others,
		show: () => {
			const dx = grid ? within(held.x - x, 'left', 'right') : 0;
			const dy = within(held.y - y + (scroller?.scrollTop ?? 0) - scrolled, 'top', 'bottom');
			const cx = own.left + own.width / 2 + dx;
			const cy = mid(own) + dy;
			const passed = grid
				? stay.filter((r) => r.bottom < cy || (r.top < cy && r.left + r.width / 2 < cx)).length
				: from +
					stay.filter((r, k) => k >= from && mid(r) < own.bottom + dy).length -
					stay.filter((r, k) => k < from && mid(r) > own.top + dy).length;
			held.to = placeAmong(others, passed, across).to;
			row.setCssProps({ translate: `${dx}px ${dy}px` });
			others.forEach((el, k) => {
				const was = k < from ? k : k + 1;
				const now = k < held.to ? k : k + 1;
				const by = grid
					? `${rects[now].left - rects[was].left}px ${rects[now].top - rects[was].top}px`
					: `0 ${(now - was) * slot}px`;
				el.setCssProps({ translate: now === was ? '' : by });
			});
		},
		end: () => {
			for (const el of lines) {
				el.removeClasses(['loom-row-held', 'loom-row-aside']);
				el.setCssProps({ translate: '' });
			}
		},
	};
	scrollAtEdges(row.win, () => {
		if (!row.hasClass('loom-row-held')) return null;
		held.show();
		return scroller ? [{ el: scroller, y: held.y }] : [];
	});
	return held;
}

/** Where an arrow key has just moved a row: the handle there gets the focus back
 *  once the list is drawn anew. */
let stepped: { lines: () => HTMLElement[]; to: number; at: number } | null = null;

/**
 * The dots that move the row they stand in (the nearest `data-seq-row`) among
 * its siblings, by dragging or with the arrow keys. `onMove` gets its place
 * before and after. With `across`, the row can also go into the other lists of
 * its outline: each is a `data-seq-list` that holds its heading first, and
 * `onMove` gets the name of the one it has gone to.
 */
export function Grip({
	onMove,
	across,
}: {
	onMove: (from: number, to: number, list?: string) => void;
	across?: boolean;
}) {
	const ref = useRef<HTMLButtonElement>(null);
	const held = useRef<ReturnType<typeof liftRow> | null>(null);
	useLayoutEffect(() => {
		if (!stepped || Date.now() - stepped.at > 1000) return;
		if (stepped.lines()[stepped.to] === ref.current?.closest(ROW)) ref.current?.focus({ preventScroll: true });
	});
	useEffect(() => () => held.current?.end(), []);
	/** The lines `row` moves among, as they are whenever it's asked. */
	const linesAround = (row: HTMLElement): (() => HTMLElement[]) => {
		const root = across ? row.closest(LIST)?.parentElement : row.parentElement;
		const lines = across ? `${LIST} > :first-child, ${ROW}:not(${LIST})` : `:scope > ${ROW}`;
		return () => [...(root?.querySelectorAll<HTMLElement>(lines) ?? [])];
	};
	/** Whether that was a move: a place can be the same one as another. */
	const move = (others: HTMLElement[], from: number, to: number): boolean => {
		const was = placeAmong(others, from, across);
		const now = placeAmong(others, to, across);
		if (was.list === now.list && was.index === now.index) return false;
		onMove(was.index, now.index, now.list === was.list ? undefined : now.list);
		return true;
	};
	const end = (drop: boolean) => {
		const row = held.current;
		held.current = null;
		row?.end();
		if (row && drop) move(row.others, row.from, row.to);
	};
	return (
		<button
			ref={ref}
			className="clickable-icon loom-grip"
			aria-label={t('common.dragToReorder')}
			onClick={(e) => e.stopPropagation()}
			onKeyDown={(e) => {
				const by = /^Arrow(Up|Left)$/.test(e.key) ? -1 : /^Arrow(Down|Right)$/.test(e.key) ? 1 : 0;
				const row = e.currentTarget.closest<HTMLElement>(ROW);
				if (by === 0 || !row) return;
				e.preventDefault();
				const lines = linesAround(row);
				const from = lines().indexOf(row);
				const others = lines().filter((el) => el !== row);
				for (let to = from + by; to >= 0 && to <= others.length; to += by) {
					stepped = { lines, to: placeAmong(others, to, across).to, at: Date.now() };
					if (move(others, from, to)) return;
				}
			}}
			onPointerDown={(e) => {
				const row = e.currentTarget.closest<HTMLElement>(ROW);
				if (!row || e.button !== 0) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				held.current = liftRow(row, linesAround(row)(), e.clientX, e.clientY, across);
			}}
			onPointerMove={(e) => {
				if (held.current) Object.assign(held.current, { x: e.clientX, y: e.clientY }).show();
			}}
			onPointerUp={() => end(true)}
			onPointerCancel={() => end(false)}
		>
			<Icon name="grip-vertical" />
		</button>
	);
}

/**
 * Saves a list's new order by dealing its own order stamps out again in the new
 * sequence, so its notes keep their places in any other list they're in. Shown
 * at once. A list whose order lives in the script or the book needs this too:
 * the sync that follows skips every note whose stamp already looks right.
 */
export function dealOrder(plugin: LoomLoomPlugin, reordered: EntityRecord[]): void {
	let last = Number.NEGATIVE_INFINITY;
	const stamps = reordered
		.map(seqKey)
		.sort((a, b) => a - b)
		.map((s) => (last = Math.max(s, last + 1)));
	reordered.forEach((r, i) => {
		const seq = stamps[i];
		if (seqKey(r) === seq) return;
		plugin.indexer.patchRecord(r.path, { seq });
		void writeFmAt(plugin.app, r.path, (fm) => setLoomKey(fm, FM.seq, seq), t('view.entity.common.orderSaveFailed'));
	});
}

/** Calls `close` on any press outside `inside` while `open` — a ref'd
 *  wrapper element, or a CSS selector any of the "inside" elements match.
 *  Defaults to a capture-phase `pointerdown`. */
export function useCloseOnOutsideClick(
	inside: RefObject<HTMLElement | null> | string,
	open: boolean,
	close: () => void,
	{ event = 'pointerdown', capture = true }: { event?: 'pointerdown' | 'mousedown'; capture?: boolean } = {}
): void {
	const closeRef = useRef(close);
	closeRef.current = close;
	useEffect(() => {
		if (!open) return;
		const onDown = (e: Event) => {
			const target = e.target as Node | null;
			const isInside =
				typeof inside === 'string'
					? (target as HTMLElement | null)?.closest?.(inside) != null
					: inside.current?.contains(target) === true;
			if (!isInside) closeRef.current();
		};
		// The window the guarded element lives in (a popout has its own document).
		const ownerDoc = (typeof inside === 'string' ? null : inside.current?.doc) ?? activeDocument;
		ownerDoc.addEventListener(event, onDown, capture);
		return () => ownerDoc.removeEventListener(event, onDown, capture);
	}, [open, inside, event, capture]);
}

/**
 * A text input with its own suggestion dropdown (a native <datalist> only
 * shows its list on the second click). The list opens on the first press,
 * typing filters it, Enter takes the top suggestion, Escape closes.
 */
export function SuggestInput({
	className,
	placeholder,
	value,
	options,
	onChange,
	onPick,
	onBlur,
	action,
	freeText,
	upperCase,
	tutorialTarget,
	hints,
	completes,
	autoFocus,
	onEnter,
}: {
	className?: string;
	placeholder?: string;
	value: string;
	options: string[];
	/** Faint text at the end of a suggestion, one per option. Options that come
	 *  with hints are already matched to the typed text, so none is filtered out. */
	hints?: string[];
	onChange: (value: string) => void;
	/** A suggestion was chosen — commit it (onChange is not called for picks). */
	onPick: (value: string) => void;
	onBlur?: () => void;
	/** Extra fixed entry pinned at the top of the list (e.g. "+ Create entity…"),
	 *  shown even when nothing matches the current text; `last` puts it below. */
	action?: { label: string; onPick: () => void; last?: boolean };
	/** The typed text is a value in its own right: Enter keeps it — it leaves
	 *  the field, so `onBlur` commits it once — unless a suggestion was
	 *  highlighted with the arrow keys. */
	freeText?: boolean;
	/** With `freeText`: what's typed is only the beginning of the top
	 *  suggestion, so it starts out highlighted and Enter takes it. */
	completes?: boolean;
	/** With `freeText`: what Enter does with the kept text, in place of
	 *  leaving the field. */
	onEnter?: () => void;
	/** Focus the field, text selected, as soon as it shows. */
	autoFocus?: boolean;
	/** Shows, types and picks in capitals. */
	upperCase?: boolean;
	/** Lit by the tutorial's spotlight. */
	tutorialTarget?: boolean;
}) {
	const [open, setOpen] = useState(false);
	// Keyboard highlight into the filtered list — Arrow Down/Up move it, Enter
	// takes whichever entry is highlighted (defaults to the top match, except
	// in `freeText` mode, where only an arrowed-to entry counts).
	const [active, setActive] = useState(0);
	const [navigated, setNavigated] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	useCloseOnOutsideClick(wrapRef, open, () => setOpen(false));
	useEffect(() => {
		if (!autoFocus) return;
		inputRef.current?.focus();
		inputRef.current?.select();
	}, [autoFocus]);
	const caps = (v: string) => (upperCase ? v.toUpperCase() : v);

	const query = value.trim().toLowerCase();
	const filtered = hints ? options : options.filter((o) => o.toLowerCase().includes(query));
	const activeIndex = Math.min(active, Math.max(0, filtered.length - 1));
	const highlighted = !freeText || navigated || completes === true;

	const pick = (v: string) => {
		setOpen(false);
		onPick(caps(v));
	};
	const actionRow = action ? (
		<button
			className="clickable-icon loom-combo-item loom-combo-action"
			tabIndex={-1}
			onClick={() => {
				setOpen(false);
				action.onPick();
			}}
		>
			{action.label}
		</button>
	) : null;
	const showMenu = open && (filtered.length > 0 || action !== undefined);
	const listId = useId();
	const menuRef = useActiveInView(activeIndex, showMenu);

	return (
		<div
			className={cx('loom-combo', className)}
			ref={wrapRef}
			data-tutorial-target={tutorialTarget ? '' : undefined}
		>
			<input
				ref={inputRef}
				type="text"
				placeholder={placeholder}
				role="combobox"
				aria-expanded={showMenu}
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={showMenu && highlighted && filtered.length > 0 ? `${listId}-${activeIndex}` : undefined}
				value={caps(value)}
				onChange={(e) => {
					onChange(caps(e.target.value));
					setActive(0);
					setNavigated(false);
					setOpen(true);
				}}
				onFocus={() => setOpen(true)}
				onPointerDown={() => setOpen(true)}
				onBlur={() => {
					setOpen(false);
					onBlur?.();
				}}
				onKeyDown={(e) => {
					if (e.key === 'Escape') setOpen(false);
					else if (e.key === 'ArrowDown') {
						e.preventDefault();
						setOpen(true);
						// The first press in free-text mode lands on the top entry.
						setActive((a) => (highlighted ? Math.min(filtered.length - 1, a + 1) : 0));
						setNavigated(true);
					} else if (e.key === 'ArrowUp') {
						e.preventDefault();
						setActive((a) => Math.max(0, a - 1));
						setNavigated(true);
					} else if (e.key === 'Enter') {
						if (open && highlighted && filtered.length > 0 && filtered[activeIndex] !== value) {
							pick(filtered[activeIndex]);
						} else {
							setOpen(false);
							if (freeText) {
								// Leave the field once this keypress is over: blurring
								// commits, and a commit that opens a dialog (a rename
								// confirmation) during the keypress has Obsidian hand
								// that same Enter to the dialog, which dismisses it.
								e.preventDefault();
								e.stopPropagation();
								const input = e.currentTarget;
								input.win.setTimeout(() => (onEnter ? onEnter() : input.blur()), 0);
							}
						}
					}
				}}
			/>
			{showMenu ? (
				// preventDefault keeps focus in the input, so picking a
				// suggestion isn't raced by the blur commit. A list long enough to
				// scroll is a stop for Tab unless it says otherwise.
				<div
					className="loom-combo-menu"
					role="listbox"
					id={listId}
					ref={menuRef}
					tabIndex={-1}
					onMouseDown={(e) => e.preventDefault()}
				>
					{action?.last ? null : actionRow}
					{filtered.map((o, i) => (
						<button
							key={o}
							id={`${listId}-${i}`}
							role="option"
							aria-selected={highlighted && i === activeIndex}
							tabIndex={-1}
							className={cx(
								'clickable-icon loom-combo-item',
								highlighted && i === activeIndex && 'loom-combo-item-active'
							)}
							onMouseEnter={() => setActive(i)}
							onClick={() => pick(o)}
						>
							{caps(o)}
							{hints ? <span className="loom-combo-hint">{hints[i]}</span> : null}
						</button>
					))}
					{action?.last ? actionRow : null}
				</div>
			) : null}
		</div>
	);
}

/** Keeps the highlighted entry of a search field's list in sight. Only the list
 *  scrolls, never the page around it. */
function useActiveInView(active: number, open: boolean): RefObject<HTMLDivElement> {
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const menu = ref.current;
		const el = menu?.querySelector<HTMLElement>('.loom-combo-item-active');
		if (!menu || !el) return;
		if (el.offsetTop < menu.scrollTop) menu.scrollTop = el.offsetTop;
		const bottom = el.offsetTop + el.offsetHeight;
		if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
	}, [active, open]);
	return ref;
}

/** Narrows the search beside it to one type of note; away while its list is
 *  short enough to read through. `among` is how many names that search has. */
export function TypeFilter({
	types,
	current,
	among,
	onPick,
}: {
	types: readonly EntityType[];
	current: EntityType | null;
	among: number;
	onPick: (type: EntityType | null) => void;
}) {
	if (current === null && among <= READABLE) return null;
	return (
		<IconButton
			className="loom-type-filter"
			icon={current ? ENTITY_META[current].icon : 'filter'}
			label={t('project.createEntity.filterByType')}
			active={current !== null}
			onClick={(e) => showTypeFilterMenu(e.currentTarget, types, current, onPick)}
		/>
	);
}

/**
 * A search field with a list: typing filters it, the arrow keys move through
 * it, Enter takes what's highlighted (the first match, or "New …" when
 * nothing matches). `quiet` is the "+ Add …" of a page: it reads like an add
 * button until it's typed in, and stands right after the chips it adds to.
 */
export function SearchableSelect({
	placeholder,
	options,
	onPick,
	action,
	quiet,
	search,
	icon = 'plus',
	initialQuery,
	autoFocus,
	onQueryChange,
}: {
	placeholder: string;
	/** `hint` is optional secondary text shown faded after the label (e.g. the
	 *  kind of thing a result is); it isn't searched. */
	options: { value: string; label: string; hint?: string }[];
	onPick: (value: string) => void;
	/** Extra entry at the top of the list that makes what isn't there yet; it's
	 *  handed what was typed, and says so when `named`. */
	action?: { label: string; onPick: (typed: string) => void; named?: boolean };
	quiet?: boolean;
	/** Looks like a search box: it finds and opens things, and adds none. */
	search?: boolean;
	/** A quiet field's icon, when picking does something else than add. */
	icon?: string;
	/** Seeds the search field on mount (e.g. the current value being edited). */
	initialQuery?: string;
	/** Focus (and select) the field on mount, so typing starts immediately. */
	autoFocus?: boolean;
	/** Reports the typed query as it changes (e.g. to filter a list elsewhere). */
	onQueryChange?: (query: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQueryState] = useState(initialQuery ?? '');
	const [active, setActive] = useState(0);
	const setQuery = (q: string) => {
		setQueryState(q);
		setActive(0);
		onQueryChange?.(q);
	};
	const wrapRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listId = useId();
	useEffect(() => {
		if (autoFocus && inputRef.current) {
			inputRef.current.focus();
			inputRef.current.select();
		}
	}, [autoFocus]);

	useCloseOnOutsideClick(wrapRef, open, () => setOpen(false));

	const typed = query.trim();
	const filtered = options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()));
	// The action is entry -1: a step up from the first match, and where the
	// highlight starts when there are no matches.
	const first = action ? -1 : 0;
	const at = Math.max(first, Math.min(active, filtered.length - 1));
	const menuRef = useActiveInView(at, open);

	const choose = (i: number) => {
		const option = filtered[i];
		if (i >= 0 && !option) return;
		setQuery('');
		setOpen(false);
		if (option) onPick(option.value);
		else action?.onPick(typed);
	};

	const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			setOpen(true);
			if (open) setActive(Math.max(first, Math.min(filtered.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))));
		} else if (e.key === 'Enter') {
			// Or the rest of this key press goes to a dialog the choice opens, and clicks its first button.
			e.preventDefault();
			if (open) choose(at);
			else setOpen(true);
		} else if (e.key === 'Escape') setOpen(false);
	};

	return (
		<div
			className={cx('loom-combo', quiet && 'loom-quiet', search && 'search-input-container')}
			ref={wrapRef}
			onBlur={(e) => {
				if (wrapRef.current?.contains(e.relatedTarget)) return;
				setOpen(false);
				// Words left in an add field mean nothing by themselves.
				if (quiet) setQuery('');
			}}
		>
			{quiet ? <Icon name={icon} /> : null}
			<input
				ref={inputRef}
				type={search ? 'search' : 'text'}
				placeholder={placeholder}
				role="combobox"
				aria-expanded={open}
				aria-controls={listId}
				aria-autocomplete="list"
				aria-activedescendant={open ? `${listId}-${at}` : undefined}
				value={query}
				onChange={(e) => {
					setQuery(e.target.value);
					setOpen(true);
				}}
				onFocus={() => setOpen(true)}
				// Focus alone misses clicks on an already-focused field (and the
				// first click in a freshly activated pane) — open on the press too.
				onPointerDown={() => setOpen(true)}
				onKeyDown={onKeyDown}
			/>
			{open ? (
				<div className="loom-combo-menu" role="listbox" id={listId} ref={menuRef} tabIndex={-1}>
					{action ? (
						<button
							id={`${listId}--1`}
							role="option"
							aria-selected={at === -1}
							tabIndex={-1}
							className={cx('clickable-icon loom-combo-item loom-combo-action', at === -1 && 'loom-combo-item-active')}
							onClick={() => choose(-1)}
						>
							<Icon name="plus" />
							{action.named && typed !== '' ? `${action.label}: ${typed}` : action.label}
						</button>
					) : null}
					{filtered.map((o, i) => (
						<button
							key={o.value}
							id={`${listId}-${i}`}
							role="option"
							aria-selected={i === at}
							tabIndex={-1}
							className={cx('clickable-icon loom-combo-item', i === at && 'loom-combo-item-active')}
							onClick={() => choose(i)}
						>
							{o.label}
							{o.hint ? <span className="loom-combo-hint">{o.hint}</span> : null}
						</button>
					))}
					{filtered.length === 0 ? <div className="loom-combo-empty">{t('common.noMatches')}</div> : null}
				</div>
			) : null}
		</div>
	);
}

/**
 * `[[` autocomplete vocabulary for a markdown-field-style editor: every entity
 * in the given project, searched/shown by its short display label (a session
 * by its date), inserted as `target|label` so the raw link resolves AND reads
 * well. Each entity's native `aliases` frontmatter is offered too, alongside
 * the primary label, resolving to the same target. Shared by every
 * `MarkdownField` consumer that needs project-scoped entity linking — see
 * `openEntityLink`/`openCreateLinkEntity` below for the matching open/create
 * handlers.
 */
export function buildEntityLinkNames(plugin: LoomLoomPlugin, project: ProjectDef): LinkOption[] {
	return plugin.indexer
		.getAll(undefined, project.root)
		.flatMap((r) => {
			const target = linkTargetOf(r);
			const label = recordLabel(r, project);
			// Bare link: its shown name comes from `linkLabels` at render time,
			// so it follows the entity through a rename. Aliases stay explicit.
			return [
				{ label, insert: target },
				...r.aliases.filter((a) => a !== label).map((a) => ({ label: a, insert: `${target}|${a}` })),
			];
		})
		.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * `linkTargetOf(record) -> recordLabel(record, project)`, one entry per
 * record — unlike `buildEntityLinkNames`'s alias-fan-out/sorted `LinkOption[]`
 * (which loses the primary-name mapping once aliases and sorting are mixed
 * in), this is the plain target->clean-label lookup a wikilink-rendering
 * consumer needs. Feeds `MarkdownField`'s `linkLabels` prop (markdown-field.tsx)
 * — see that field's own doc comment for why resolution happens here, once
 * per relevant render, rather than inside the field's own decoration code.
 */
export function buildLinkTargetLabels(plugin: LoomLoomPlugin, project: ProjectDef): Map<string, string> {
	const map = new Map<string, string>();
	for (const r of plugin.indexer.getAll(undefined, project.root)) {
		map.set(linkTargetOf(r), recordLabel(r, project));
	}
	return map;
}

/**
 * Opens a wikilink target from a markdown-field-style editor: a resolvable
 * loom entity gets its structured entity page (via `view.openEntity`),
 * anything else falls back to Obsidian's normal link opening.
 */
export function openEntityLink(
	plugin: LoomLoomPlugin,
	view: LoomNavigator,
	sourcePath: string,
	target: string,
	newTab = false
): void {
	const resolved = plugin.indexer.resolve(target, sourcePath);
	if (resolved) view.openEntity(resolved.path, newTab);
	else void plugin.app.workspace.openLinkText(target, sourcePath, newTab ? 'tab' : false);
}

/**
 * `[[` "+ Create …" flow: type picker → creation modal with the short name
 * prefilled; the finished entity links back into the editor in place.
 */
export function openCreateLinkEntity(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	entered: string,
	insert: (linkInsert: string) => void
): void {
	new EntityTypeSuggestModal(plugin, (type) =>
		new CreateEntityModal(plugin, type, project, {
			initialName: entered,
			onCreated: (created) => insert(created.basename),
		}).open(),
		project
	).open();
}




/**
 * THE entity chip: every entity named outside running text is one of these —
 * its type's icon and colour, its name (a click opens it, a right-click has its
 * note's menu) and an optional ✕ that takes it off the list it's in. Dialogs draw the same chip with
 * `renderChipEl` (project.ts).
 */
export function EntityChip({
	plugin,
	record,
	label,
	onOpen,
	onRemove,
	removeLabel,
	here,
}: {
	plugin: LoomLoomPlugin;
	/** null = no entity behind it (an alias, a link that leads nowhere). */
	record: EntityRecord | null;
	/** Display text; defaults to the record name (pass recordLabel() for sessions). */
	label?: string;
	onOpen?: () => void;
	onRemove?: () => void;
	removeLabel?: string;
	/** Adds what only makes sense here to the menu a right-click opens. */
	here?: (menu: Menu) => void;
}) {
	const { color, icon } = chipLook(plugin, record);
	const name = (
		<>
			{icon ? <Icon name={icon} /> : null}
			<Truncated className="loom-chip-text" text={label ?? record?.name ?? ''} />
		</>
	);
	return (
		<span
			className="loom-chip loom-entity-chip"
			style={color ? ({ '--chip': color } as CSSProperties) : undefined}
			onContextMenu={(e) => {
				const menu = record ? plugin.noteMenu(record, here) : null;
				if (!menu) return;
				e.preventDefault();
				e.stopPropagation();
				menu.showAtMouseEvent(e.nativeEvent);
			}}
		>
			{onOpen ? (
				<button
					className="clickable-icon loom-chip-name"
					data-loom-note={record?.path}
					onClick={(e) => {
						if (record && wantsNewTab(e)) plugin.openEntityFile(record.path);
						else onOpen();
					}}
					onAuxClick={(e) => {
						if (record && e.button === 1) {
							e.preventDefault();
							plugin.openEntityFile(record.path);
						}
					}}
				>
					{name}
				</button>
			) : (
				<span className="loom-chip-name" data-loom-note={record?.path}>
					{name}
				</span>
			)}
			{onRemove ? (
				<button
					className="clickable-icon loom-chip-remove"
					aria-label={removeLabel ?? t('common.remove')}
					onClick={onRemove}
				>
					<Icon name="x" />
				</button>
			) : null}
		</span>
	);
}

/** Lucide icon per quest tag (session-page cards, quest list). */
export const QUEST_TAG_ICONS: Record<string, string> = {
	main: 'star',
	important: 'triangle-alert',
	side: 'shapes',
};

/** A quest's tag: its configured colour and icon. `tag` is the stored English
 *  key ('main'/'important'/'side') — displayed through the same locale strings
 *  the Settings quest-tag-color rows use. */
export function QuestTagChip({ plugin, tag }: { plugin: LoomLoomPlugin; tag: string }) {
	return (
		<Tag
			label={t(`settings.entities.questTagNames.${tag}` as LocaleKey)}
			icon={QUEST_TAG_ICONS[tag]}
			color={(plugin.settings.questTagColors as Record<string, string>)[tag]}
		/>
	);
}

/**
 * A quest at a glance: its tags, who gave it, when, how it ended and what it
 * pays. Only what's filled in shows. Anything else given (a class, a style, a
 * context menu) goes on the card itself.
 */
export function QuestCard({
	plugin,
	project,
	quest,
	onOpen,
	here,
	status,
	grip,
	className,
	menu,
	...card
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	quest: EntityRecord;
	onOpen: (path: string) => void;
	/** The page the card is on, when a quest can be received or end there. */
	here?: { path: string; label: string };
	/** Says how the quest stands; off where it's still open at this point of the
	 *  story, whatever becomes of it later. */
	status?: boolean;
	grip?: ReactNode;
	/** What can be done with it: behind its "⋯" and on right-click. */
	menu: () => Menu;
} & HTMLAttributes<HTMLDivElement>) {
	// A quest is received and ends in a session, or a writer's scene or chapter.
	const writer = project.config.kind === 'writer';
	const at = (linkpath: string | null): ReactNode => {
		const r = linkpath !== null ? plugin.indexer.resolve(linkpath, quest.path) : null;
		if (!r || roleOf(r.type) !== (writer ? 'beat' : 'anchor')) return null;
		if (r.path === here?.path) return t('view.entity.quests.thisPage', { page: here.label });
		return <EntityChip plugin={plugin} record={r} label={recordLabel(r, project)} onOpen={() => onOpen(r.path)} />;
	};
	const givers = plugin.indexer.resolveAll(quest.questGivers, quest.path).filter((r) => r.type === 'character');
	const facts: [label: string, value: ReactNode][] = [
		[
			t('view.list.questGivers'),
			givers.length > 0
				? givers.map((g) => <EntityChip key={g.path} plugin={plugin} record={g} onOpen={() => onOpen(g.path)} />)
				: null,
		],
		[t('view.list.received'), at(quest.questReceived)],
		[t('view.list.ended'), quest.questOutcome !== '' ? at(quest.questOutcomeSession) : null],
		[t('view.entity.quests.rewardLabel'), quest.reward !== '' ? plainLine(quest.reward, quest.path, plugin) : null],
	];
	return (
		<div
			{...card}
			className={cx('loom-card', className)}
			onContextMenu={(e) => {
				e.preventDefault();
				menu().showAtMouseEvent(e.nativeEvent);
			}}
		>
			<div className="loom-card-head">
				{grip}
				<NameLink text={quest.name} onOpen={() => onOpen(quest.path)} />
				<div className="loom-shell-spacer" />
				<MoreButton menu={menu} />
			</div>
			{status || quest.loomTags.length > 0 ? (
				<div className="loom-chips">
					{status ? (
						<Tag label={quest.questOutcome === '' ? t('view.list.active') : questOutcomeLabel(quest.questOutcome)} />
					) : null}
					{quest.loomTags.map((tag) => (
						<QuestTagChip key={tag} plugin={plugin} tag={tag} />
					))}
				</div>
			) : null}
			{facts.some(([, value]) => value !== null) ? (
				<dl className="loom-facts">
					{facts.map(([label, value]) =>
						value === null ? null : (
							<Fragment key={label}>
								<dt>{label}</dt>
								<dd>{value}</dd>
							</Fragment>
						)
					)}
				</dl>
			) : null}
		</div>
	);
}

export function RailButton({
	icon,
	label,
	name = label,
	hint,
	color,
	active,
	pressed,
	stays,
	onClick,
	tutorialTarget,
	railKey,
	accent,
}: {
	icon: string;
	label: string;
	/** The word beside the icon, where that isn't `label`. */
	name?: string;
	/** What a name that doesn't say it itself opens. */
	hint?: string;
	/** Its icon's colour on the page it opens. */
	color?: string;
	active?: boolean;
	/** On or off, for one that switches something. */
	pressed?: boolean;
	/** Only changes the page's room, so whoever is writing keeps the cursor. */
	stays?: boolean;
	onClick: () => void;
	/** Lit by the tutorial's spotlight. */
	tutorialTarget?: boolean;
	/** What the button opens (a `Place`'s key) — how the tutorial finds the
	 *  button its cue points at. */
	railKey?: string;
	/** Drawn in the accent colour (the tutorial's pause button). */
	accent?: boolean;
}) {
	const ref = useRef<HTMLButtonElement>(null);
	const tooltip = hint ? `${label}: ${hint.toLowerCase()}` : label;
	useEffect(() => {
		if (ref.current) setTooltip(ref.current, tooltip, { placement: 'right' });
	}, [tooltip]);
	return (
		<button
			ref={ref}
			className={cx('clickable-icon loom-rail-btn', active && 'is-active', accent && 'loom-rail-btn-accent')}
			style={color ? ({ '--chip': color } as CSSProperties) : undefined}
			aria-label={tooltip}
			aria-current={active && railKey !== undefined ? 'page' : undefined}
			aria-pressed={pressed}
			onMouseDown={stays ? (e) => e.preventDefault() : undefined}
			onClick={onClick}
			data-says-more={name !== label ? '' : undefined}
			data-tutorial-target={tutorialTarget ? '' : undefined}
			data-rail-key={railKey}
		>
			<Icon name={icon} />
			<span className="loom-rail-name">
				{name}
				{hint ? <small>{hint}</small> : null}
			</span>
		</button>
	);
}

/** One of a project's pages, as the rail and the home wheel list it. */
export interface Place {
	/** What it opens: 'script', 'book', 'group', 'maps' or an entity type. */
	key: string;
	icon: string;
	label: string;
	hint?: string;
	color: string;
	open: () => void;
}

/**
 * A project's pages in the order they're used: the story first (the script,
 * the book or the party, then sessions and events, or acts and scenes), then
 * its world. Regions are reached through Locations and Decision Points through
 * Events, so neither is listed.
 */
export function projectPlaces(navigator: LoomNavigator, project: ProjectDef): { story: Place[]; world: Place[] } {
	const { plugin } = navigator;
	const { nodeColors, groupColor, mapsColor } = plugin.settings;
	const { script, book, group } = features(project.config);
	const story: EntityType[] = [projectRoleType(project.config, 'anchor'), projectRoleType(project.config, 'beat')];
	const list = (type: EntityType): Place => ({
		key: type,
		icon: ENTITY_META[type].icon,
		label: entityPlural(type),
		color: nodeColors[type],
		open: () => navigator.navigateTo(VIEW_LIST, { project: project.root, entityType: type }),
	});
	return {
		story: [
			// Made on demand: a project may not have its script or book yet.
			...(script
				? [
						{
							key: 'script',
							icon: SCRIPT_ICON,
							label: scriptLabel(),
							color: groupColor,
							open: () => void createScriptFile(plugin, project).then((f) => navigator.openLoomFile(f.path)),
						},
					]
				: []),
			...(book
				? [
						{
							key: 'book',
							icon: BOOK_ICON,
							label: bookLabel(),
							color: groupColor,
							open: () => void createBookFile(plugin, project).then((f) => navigator.openLoomFile(f.path)),
						},
					]
				: []),
			...(group
				? [
						{
							key: 'group',
							icon: PC_GROUP_ICON,
							label: groupNameOf(project.config),
							color: groupColor,
							open: () => {
								// Navigators are views: where the Group page was opened
								// from is where its Back button returns.
								const nav = navigator as LoomNavigator &
									Partial<{ getViewType: () => string; getState: () => Record<string, unknown> }>;
								const origin =
									typeof nav.getViewType === 'function' && typeof nav.getState === 'function'
										? { type: nav.getViewType(), state: nav.getState() }
										: undefined;
								navigator.navigateTo(VIEW_GROUP, { project: project.root, origin });
							},
						},
					]
				: []),
			...story.map(list),
		],
		world: projectTypes(project.config)
			.filter((type) => type !== 'region' && type !== 'decisionPoint' && !story.includes(type))
			.flatMap((type) =>
				type === 'location'
					? [
							list(type),
							{
								key: 'maps',
								icon: MAPS_ICON,
								label: mapsLabel(),
								color: mapsColor,
								open: () => navigator.navigateTo(VIEW_MAP, { project: project.root }),
							},
						]
					: [list(type)]
			),
	};
}

/** What a tutorial cue that leads on to a step's page says. */
const ROUTE_CUES: Partial<Record<TutorialStep, LocaleKey>> = {
	openDoc: 'tutorial.startHere',
	openLocations: 'tutorial.checkLocations',
	openGraph: 'tutorial.openGraph',
	openMaps: 'tutorial.openMaps',
	openSession: 'tutorial.openSession',
	openEvent: 'tutorial.openEvent',
	openGroup: 'tutorial.openGroup',
};

/** What a tutorial cue that leads on to `step` says. */
export function tutorialCueText(step: TutorialStep | null): string {
	return t((step && ROUTE_CUES[step]) || 'tutorial.continueHere');
}

/**
 * The way around a project, on the left of every page except home: home, the
 * project's places, then the graph. Each says its name beside its icon while
 * the pane has room, unless the names are turned off at its foot. Sits in
 * normal flow, so it never overlaps content; the Quick Notes panel it hosts is
 * a SIBLING of the `<nav>` (see `.loom-qn-panel-wrap`), so the rail's box isn't
 * part of the panel's open/close animation. `active` marks the current page (a
 * `Place`'s key, or 'graph'). `minimal` (Home's stand-in rail) leaves only
 * Focus and Quick Notes, where they are on every other page.
 */
export function NavRail({
	navigator,
	project,
	active,
	minimal,
	tutorialPage = 'other',
}: {
	navigator: LoomNavigator;
	project: ProjectDef;
	active?: string;
	minimal?: boolean;
	/** What this page is to the tutorial — a page that can't lead on to the
	 *  current step points the user back Home. */
	tutorialPage?: TutorialPage;
}) {
	const [quickNotesOpen, setQuickNotesOpen] = useQuickNotesToggle(navigator);
	// The tutorial, when this page can't lead on to its step: the rail button
	// that does is lit with the cue, and Home with it (the wheel leads there
	// too).
	const step = currentTutorialStep(project.config);
	const routeKey = step !== null && tutorialRoute(step, tutorialPage) === 'rail' ? tutorialRouteKey(step, project.config) : null;
	// A region is listed among the locations, a Decision Point among the events.
	const here = active === 'region' ? 'location' : active === 'decisionPoint' ? 'event' : active;
	const { story, world } = projectPlaces(navigator, project);
	const placeButton = (place: Place) => (
		<RailButton
			key={place.key}
			icon={place.icon}
			label={place.label}
			hint={place.hint}
			color={place.color}
			active={here === place.key}
			railKey={place.key}
			tutorialTarget={routeKey === place.key}
			onClick={place.open}
		/>
	);
	const named = navigator.plugin.settings.railNames;
	const focus = useFocus(navigator.plugin.app, navigator.leaf);
	const navRef = useRef<HTMLElement>(null);
	const [cueTop, setCueTop] = useState<number | null>(null);
	useEffect(() => {
		const nav = navRef.current;
		const btn = routeKey ? nav?.querySelector<HTMLElement>(`[data-rail-key="${routeKey}"]`) : null;
		if (!nav || !btn) {
			setCueTop(null);
			return;
		}
		// The buttons scroll inside the rail, so the cue (outside that
		// scroller, which would clip it) follows the button's position.
		const list = nav.querySelector('.loom-rail-buttons');
		const measure = () => {
			const r = btn.getBoundingClientRect();
			setCueTop(r.top - nav.getBoundingClientRect().top + r.height / 2);
		};
		measure();
		list?.addEventListener('scroll', measure);
		return () => list?.removeEventListener('scroll', measure);
	}, [routeKey]);
	return (
		<>
			<nav
				ref={navRef}
				className={cx('loom-rail', named && !minimal && 'loom-rail-names', minimal && 'loom-rail-minimal')}
				aria-label={project.name}
			>
				{routeKey && cueTop !== null ? (
					<div className="loom-rail-cue" style={{ '--loom-rail-cue-top': `${cueTop}px` } as CSSProperties}>
						<StartCue side="left" text={tutorialCueText(step)} />
					</div>
				) : null}
				{minimal ? null : (
					<div className="loom-rail-buttons">
						<RailButton
							icon="home"
							label={t('common.home')}
							onClick={() => navigator.openLoomFile(project.loomPath)}
							tutorialTarget={routeKey !== null}
						/>
						<div className="loom-rail-sep" />
						{story.map(placeButton)}
						<div className="loom-rail-sep" />
						{world.map(placeButton)}
						<div className="loom-rail-sep" />
						{placeButton({
							key: 'graph',
							icon: 'spool',
							label: t('common.loomGraph'),
							hint: t('view.home.loomHint'),
							color: 'var(--text-accent)',
							open: () => navigator.navigateTo(VIEW_GRAPH, { project: project.root }),
						})}
					</div>
				)}
				<div className="loom-rail-spacer" />
				{step !== null ? (
					// Where "Continue tutorial" appears once paused. Clickable
					// through the tutorial's dim without being lit itself.
					<div className="loom-rail-continue" data-tutorial-free="">
						<RailButton
							icon="pause"
							label={t('tutorial.pause')}
							accent
							onClick={() => setTutorialPaused(navigator.plugin, project, true)}
						/>
					</div>
				) : null}
				{tutorialPaused(project.config) ? (
					<div className="loom-rail-continue">
						<RailButton
							icon="graduation-cap"
							label={t('tutorial.continue')}
							active
							onClick={() => setTutorialPaused(navigator.plugin, project, false)}
						/>
						<div className="loom-rail-continue-cue">
							<StartCue side="left" text={t('tutorial.continue')} />
						</div>
					</div>
				) : null}
				{minimal ? null : (
					<div className="loom-rail-names-toggle">
						<RailButton
							icon={named ? 'panel-left-close' : 'panel-left-open'}
							label={t(named ? 'common.hideNames' : 'common.showNames')}
							// Beside the names only, so it stays the same word while they slide away.
							name={t('common.hideNames')}
							stays
							onClick={() => {
								navigator.plugin.settings.railNames = !named;
								void navigator.plugin.saveSettings();
								navigator.plugin.indexer.refreshViews();
							}}
						/>
					</div>
				)}
				{focus ? (
					<RailButton
						icon="focus"
						label={t('common.focusHint')}
						name={t('common.focus')}
						pressed={focus.on}
						stays
						onClick={focus.toggle}
					/>
				) : null}
				{/* `.loom-qn-trigger-wrap` (`display: contents`, no layout effect of
				    its own) marks this button as Quick-Notes UI for the focus
				    tracker in quick-notes.tsx — clicking it shifts DOM focus to the
				    button itself before our own state update even runs, and without
				    this the tracker would wrongly treat that as "the field the user
				    was just working in" instead of ignoring it. */}
				<span className="loom-qn-trigger-wrap">
					<RailButton
						icon={QUICK_NOTES_ICON}
						label={t('common.quickNotes')}
						pressed={quickNotesOpen}
						onClick={() => setQuickNotesOpen((o) => !o)}
					/>
				</span>
			</nav>
			<QuickNotesPanel plugin={navigator.plugin} view={navigator} project={project} open={quickNotesOpen} />
		</>
	);
}

/**
 * Shared chrome for list/graph views: the nav rail on the left plus a title
 * row; `railActive` marks the current page in the rail.
 */
export function ViewShell({
	view,
	project,
	title,
	railActive,
	titleExtra,
	toolbar,
	tutorialPage,
	children,
}: {
	view: LoomNavigator;
	project: ProjectDef | null;
	title: string;
	railActive?: string;
	/** Rendered on the right side of the title row (view-specific actions). */
	titleExtra?: ReactNode;
	toolbar?: ReactNode;
	tutorialPage?: TutorialPage;
	children: ReactNode;
}) {
	return (
		<div className="loom-shell-row">
			<TutorialSpotlight project={project} />
			{project ? <NavRail navigator={view} project={project} active={railActive} tutorialPage={tutorialPage} /> : null}
			<div className="loom-shell">
				<div className="loom-shell-header">
					<h2 className="loom-shell-title">{title}</h2>
					<div className="loom-shell-spacer" />
					{titleExtra}
				</div>
				{toolbar ? <div className="loom-toolbar">{toolbar}</div> : null}
				<div className="loom-shell-body">{children}</div>
			</div>
		</div>
	);
}

/** What a page of writing can be looked at as. */
export type WriterTab = 'write' | 'pages' | 'outline' | 'ideas';

/** The pages of a Script, Book, act, scene or chapter: the same names in the
 *  same order everywhere, with the tutorial's cue beside them when it leads to
 *  one of them. */
export function WriterTabs<T extends WriterTab>({
	value,
	tabs,
	onPick,
	step = null,
	lit,
}: {
	value: T;
	tabs: readonly T[];
	onPick: (tab: T) => void;
	step?: TutorialStep | null;
	/** Lit by the tutorial's spotlight. */
	lit?: boolean;
}): ReactNode {
	const cue = tutorialTabCue(step, value);
	return (
		<>
			<Tabs
				label={t('common.tabs.label')}
				value={value}
				options={tabs.map((id) => ({ id, label: t(`common.tabs.${id}`), lit: lit === true || cue?.tab === id }))}
				onPick={onPick}
			/>
			{cue ? <StartCue side="left" text={cue.text} /> : null}
		</>
	);
}

/** A drifting onboarding cue. By default it hangs under the button it
 *  follows, pointing up at it (both inside one `.loom-start-anchor`);
 *  `inline` sits in the flow right beside what it means, with no arrow, its
 *  text keeping its line breaks. `side` makes it inline, drifting sideways,
 *  its arrow pointing `'left'` at what comes before it or `'right'` at what
 *  comes after.
 *  `onNext` adds a round "continue" button, for a step with nothing to do
 *  but read. Every cue fades in. */
export function StartCue({
	text,
	side,
	inline,
	matchLit,
	onNext,
}: {
	text: string;
	side?: 'left' | 'right';
	inline?: boolean;
	/** Inline: line up with the lit fields beside it (their left edge and
	 *  width) instead of fitting the text. */
	matchLit?: boolean;
	onNext?: () => void;
}): ReactNode {
	const shape = side ? CUE_ARROW[side] : CUE_ARROW.up;
	const arrow = (
		<svg className={shape.cls} viewBox={shape.viewBox} aria-hidden="true">
			<path d={shape.d} />
		</svg>
	);
	const next = onNext ? (
		<button className="loom-start-cue-next" aria-label={t('tutorial.next')} data-tutorial-target="" onClick={onNext}>
			<Icon name="arrow-right" />
		</button>
	) : null;
	// An inline cue sits right under what it means, so it needs no arrow, and
	// lines up with it: the left edge and width of the lit fields beside it.
	// A side cue wraps rather than running past what would clip it.
	const ref = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const parent = el.parentElement;
		// What would cut the cue off: its nearest ancestor that clips (one
		// scrolling vertically clips sideways too).
		let clip: HTMLElement | null = parent;
		while (clip && clip.win.getComputedStyle(clip).overflowX === 'visible') clip = clip.parentElement;
		const view = clip ?? el.closest<HTMLElement>('.loom-view');
		const measure = () => {
			if (side && view) {
				// A cue after its target grows rightwards, one before it (arrow
				// pointing right) leftwards.
				const box = view.getBoundingClientRect();
				const r = el.getBoundingClientRect();
				const room = (side === 'left' ? box.right - r.left : r.right - box.left) - 12;
				el.setCssProps({ '--loom-cue-max': `${Math.max(room, 0)}px` });
				return;
			}
			if (!inline || !matchLit || !parent) return;
			const lit = [...parent.querySelectorAll<HTMLElement>('[data-tutorial-target]')].filter((t) => !el.contains(t));
			if (lit.length === 0) return;
			const rects = lit.map((t) => t.getBoundingClientRect());
			const left = Math.min(...rects.map((r) => r.left));
			const right = Math.max(...rects.map((r) => r.right));
			// From the parent's content edge, where the cue's own margin starts.
			const contentLeft = parent.getBoundingClientRect().left + parseFloat(getComputedStyle(parent).paddingLeft);
			el.setCssProps({
				'--loom-cue-left': `${left - contentLeft}px`,
				// Never so narrow the text crams.
				'--loom-cue-width': `max(${right - left}px, 16em)`,
				'--loom-cue-max-inline': '100%',
			});
		};
		measure();
		const observer = new ResizeObserver(measure);
		const watched = side ? view : parent;
		if (watched) observer.observe(watched);
		return () => observer.disconnect();
	}, [inline, matchLit, side, text]);
	if (side) {
		return (
			<span ref={ref} className="loom-start-cue loom-start-cue-side">
				{side === 'left' ? arrow : null}
				<span className="loom-start-cue-text">{preventOrphans(text)}</span>
				{side === 'right' ? arrow : null}
				{next}
			</span>
		);
	}
	const cls = inline ? 'loom-start-cue loom-start-cue-inline' : 'loom-start-cue';
	return (
		<div ref={ref as RefObject<HTMLDivElement>} className={cls}>
			<span className="loom-start-cue-text">{preventOrphans(text)}</span>
			{inline ? null : arrow}
			{next}
		</div>
	);
}

/**
 * A Pages preview's page stepper: previous / the page number (type one and
 * press Enter to jump) / "of N" / next.
 */
export function PageNav({
	current,
	count,
	onGo,
}: {
	current: number;
	count: number;
	onGo: (page: number) => void;
}): ReactNode {
	// The input's own typed text while being edited, separate from `current`,
	// so clearing the field to type a new number doesn't snap straight back to
	// the current page. Null = not being edited.
	const [draft, setDraft] = useState<string | null>(null);
	return (
		<div className="loom-page-nav">
			<IconButton
				icon="chevron-left"
				label={t('view.script.previousPage')}
				disabled={current <= 1}
				onClick={() => onGo(current - 1)}
			/>
			<input
				type="number"
				aria-label={t('view.script.pageNumber')}
				min={1}
				max={count}
				value={draft ?? current}
				onChange={(e) => setDraft(e.target.value)}
				onKeyDown={(e) => {
					if (e.key !== 'Enter') return;
					e.preventDefault();
					const n = Number(draft);
					if (draft && draft.trim() !== '' && n > 0) onGo(n);
					setDraft(null);
				}}
				onBlur={() => setDraft(null)}
			/>
			<span className="loom-writer-stat">{t('view.script.ofCount', { count })}</span>
			<IconButton
				icon="chevron-right"
				label={t('view.script.nextPage')}
				disabled={current >= count}
				onClick={() => onGo(current + 1)}
			/>
		</div>
	);
}

/**
 * The tutorial's lock over a view — `startSpotlight` (tutorial-spotlight.ts)
 * on the view's root row, mounted as its first child, while a step runs.
 * (Pausing is the side rail's own button.)
 */
export function TutorialSpotlight({ project }: { project: ProjectDef | null }): ReactNode {
	const step = currentTutorialStep(project?.config);
	const markerRef = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		const root = markerRef.current?.parentElement;
		if (!step || !root) return;
		return startSpotlight(root);
	}, [step]);
	return step && project ? <span ref={markerRef} hidden /> : null;
}

/** An act's empty list of scenes or chapters in an Outline: says so, with a button that
 *  makes one already placed in this act. Not shown on Pages, which read as print. */
export function EmptyActMessage({
	view,
	project,
	act,
	type,
}: {
	view: LoomNavigator;
	project: ProjectDef | null;
	act: EntityRecord;
	type: 'scene' | 'chapter';
}): ReactNode {
	return (
		<div className="loom-none">
			{type === 'scene' ? t('view.entity.script.noScenesInAct') : t('view.entity.script.noChaptersInAct')}{' '}
			{project ? (
				<AddButton
					label={newEntityTitle(type)}
					onClick={() =>
						new CreateEntityModal(view.plugin, type, project, {
							defaultAct: act,
							onCreated: (file) => view.openEntity(file.path),
						}).open()
					}
				/>
			) : null}
		</div>
	);
}

/** The empty-state shown when a view has no project to render. */
export function noProjectMessage(): ReactNode {
	return <div className="loom-empty">{t('common.noProjectFound')}</div>;
}

/**
 * Scrolls `target` into view within `container` only. `Element.scrollIntoView` moves
 * every scrollable box around it too, which would carry the page's tabs and toolbar
 * out of sight on every jump.
 */
export function scrollIntoContainer(
	container: HTMLElement,
	target: Element,
	behavior: ScrollBehavior,
	align: 'start' | 'center' = 'start'
): void {
	const containerRect = container.getBoundingClientRect();
	const targetRect = target.getBoundingClientRect();
	let top = container.scrollTop + (targetRect.top - containerRect.top);
	if (align === 'center') top += targetRect.height / 2 - container.clientHeight / 2;
	container.scrollTo({ top: Math.max(0, top), behavior });
}

/**
 * Hands a vault file or folder to the OS.
 *
 * `openWithDefaultApp` and `showInFolder` are long-standing internal APIs,
 * absent from the public typings; guarded so a rename in a future release
 * degrades to a notice rather than throwing.
 */
export function systemOpen(app: App, method: 'openWithDefaultApp' | 'showInFolder', path: string): void {
	const fn = (app as unknown as Record<string, ((p: string) => void) | undefined>)[method];
	if (typeof fn !== 'function') {
		new Notice(t('view.script.systemOpenUnsupported'));
		return;
	}
	try {
		fn.call(app, path);
	} catch (err) {
		console.error('Loom Loom: system open failed', err);
		new Notice(t('view.script.systemOpenFailed'));
	}
}

/**
 * Saves an export wherever the user says.
 *
 * Prefers the browser's native save dialog (`showSaveFilePicker`), which is
 * a real OS file chooser and can write anywhere — including outside the
 * vault, which is the point of an export. Falls back to a download, and
 * finally to writing into `folder` of the vault, so the action always completes.
 *
 * `data` may still be on its way: the dialog has to open right on the click,
 * so a slow export is awaited behind it.
 */
export async function saveExport(
	app: App,
	folder: string,
	name: string,
	data: Promise<Uint8Array> | string,
	mime: string
): Promise<void> {
	const getBytes = async () => (typeof data === 'string' ? new TextEncoder().encode(data) : await data);
	const picker = (
		window as unknown as {
			showSaveFilePicker?: (options: unknown) => Promise<{
				createWritable: () => Promise<{ write: (d: BlobPart) => Promise<void>; close: () => Promise<void> }>;
			}>;
		}
	).showSaveFilePicker;
	const ext = name.slice(name.lastIndexOf('.'));
	if (typeof picker === 'function') {
		try {
			const handle = await picker({
				suggestedName: name,
				types: [{ description: ext.toUpperCase().slice(1), accept: { [mime]: [ext] } }],
			});
			const bytes = await getBytes();
			const writable = await handle.createWritable();
			await writable.write(new Blob([bytes as BlobPart], { type: mime }));
			await writable.close();
			new Notice(t('view.script.exportedNotice', { name }));
			return;
		} catch (err) {
			// A cancelled dialog throws AbortError — that's a choice, not a
			// failure, so it must not fall through to writing a file anyway.
			if ((err as { name?: string }).name === 'AbortError') return;
			console.error('Loom Loom: save dialog failed, falling back', err);
		}
	}
	const failed = (err: unknown) => {
		console.error('Loom Loom: export failed', err);
		new Notice(t('view.script.exportWriteFailed'));
	};
	const bytes = await getBytes().catch(failed);
	if (!bytes) return;
	try {
		const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
		const link = createEl('a');
		link.href = url;
		link.download = name;
		link.click();
		window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
		new Notice(t('view.script.exportedNotice', { name }));
	} catch (err) {
		console.error('Loom Loom: export download failed, writing into the vault', err);
		const path = normalizePath(folder === '' ? name : `${folder}/${name}`);
		try {
			const existing = app.vault.getFileByPath(path);
			// `slice`: what's behind the bytes can be longer than they are.
			const buffer = bytes.slice().buffer;
			if (existing) await app.vault.modifyBinary(existing, buffer);
			else await app.vault.createBinary(path, buffer);
			new Notice(t('view.script.exportedToPath', { path }));
		} catch (err2) {
			failed(err2);
		}
	}
}
