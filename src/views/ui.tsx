import { Keymap, type Menu, setIcon, setTooltip } from 'obsidian';
import {
	CSSProperties,
	KeyboardEvent as ReactKeyboardEvent,
	MouseEvent as ReactMouseEvent,
	ReactNode,
	Ref,
	useEffect,
	useId,
	useRef,
} from 'react';
import { t } from '../i18n';

/**
 * The plugin's building blocks; their styles are the "design kit" block at the
 * top of styles.css. A note's name is a NameLink where it heads a row or a card
 * and an EntityChip (common.tsx) among other facts. A fact that can't be clicked
 * is a Tag, a choice of one is Tabs, on or off is a Toggle, adding is an
 * AddButton, and what else can be done is behind a MoreButton.
 *
 * Quiet buttons carry Obsidian's own `clickable-icon` class: its button skin
 * (and every theme's) is `button:not(.clickable-icon)`, so nothing has to be
 * overridden and the hover and focus looks come with it.
 */

export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ');

/** An icon by name: Lucide's, or one registered in icons.ts. */
export function Icon({ name }: { name: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (ref.current) setIcon(ref.current, name);
	}, [name]);
	return <span className="loom-icon" ref={ref} aria-hidden="true" />;
}

/** A small `info` glyph right after a label whose meaning isn't obvious from
 *  its own text; hovering it shows the explanation. The label or control
 *  itself stays free of it: hovering that happens on the way to a click. */
export function InfoIcon({ text }: { text: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		setIcon(el, 'info');
		// `delay: 1`, NOT `0`: Obsidian's `setTooltip` only writes
		// `data-tooltip-delay` when `delay` is truthy, so `0` falls back to the
		// default delay. 1ms is effectively instant.
		setTooltip(el, text, { delay: 1 });
	}, [text]);
	return <span className="loom-info-icon" ref={ref} />;
}

/**
 * Single-line text that truncates with an ellipsis; only when actually cut
 * off does hovering reveal the full text as a tooltip. The className must
 * apply `overflow: hidden` + `text-overflow: ellipsis` for the cut to happen.
 */
export function Truncated({ text, className }: { text: string; className: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		setTooltip(el, el.scrollWidth > el.clientWidth ? text : '');
	}, [text]);
	return (
		<span className={className} ref={ref}>
			{text}
		</span>
	);
}

/** The arrow of anything that folds. */
export function Caret({ open }: { open: boolean }) {
	return (
		<span className={cx('loom-caret', open && 'loom-caret-open')}>
			<Icon name="chevron-right" />
		</span>
	);
}

/** The arrow at a row's start that folds what's under the row. */
export function CaretButton({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
	return (
		<button
			className="clickable-icon loom-row-caret"
			aria-label={label}
			aria-expanded={open}
			onClick={(e) => {
				e.stopPropagation();
				onClick();
			}}
		>
			<Caret open={open} />
		</button>
	);
}

/** An icon that does something. `label` is its tooltip and what a screen reader
 *  says; `name` a word that stands beside it while the header has room.
 *  `danger` is only for deleting a note. */
export function IconButton({
	icon,
	label,
	name,
	onClick,
	active,
	danger,
	className,
	disabled,
	lit,
}: {
	icon: string;
	label: string;
	name?: string;
	onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
	active?: boolean;
	danger?: boolean;
	className?: string;
	disabled?: boolean;
	/** Lit by the tutorial's spotlight. */
	lit?: boolean;
}) {
	return (
		<button
			className={cx(
				'clickable-icon loom-icon-btn',
				name && 'loom-named',
				active && 'is-active',
				danger && 'loom-danger',
				className
			)}
			aria-label={label}
			aria-pressed={active}
			disabled={disabled}
			data-tutorial-target={lit ? '' : undefined}
			onClick={onClick}
		>
			<Icon name={icon} />
			{name ? <span className="loom-btn-name">{name}</span> : null}
		</button>
	);
}

/** Opens a menu under the button that asked for it: a key press has no mouse
 *  position to open it at. */
export function showUnder(menu: Menu, button: HTMLElement): void {
	const { left, bottom } = button.getBoundingClientRect();
	menu.showAtPosition({ x: left, y: bottom + 2 }, button.doc);
}

/** The "⋯" at the end of a row or a card: what its right-click menu has. */
export function MoreButton({ menu }: { menu: () => Menu }) {
	return (
		<IconButton
			icon="ellipsis"
			label={t('common.moreActions')}
			className="loom-more"
			onClick={(e) => {
				// The row it stands in may open its note on a click.
				e.stopPropagation();
				showUnder(menu(), e.currentTarget);
			}}
		/>
	);
}

/** Whether a click asks for a new tab: with Ctrl/Cmd, or the middle button. */
export const wantsNewTab = (e: ReactMouseEvent): boolean => e.button === 1 || Keymap.isModEvent(e.nativeEvent) !== false;

/** A name that opens its note, as the title of a row or a card. Among other
 *  facts a name is an EntityChip. */
export function NameLink({
	text,
	onOpen,
	className,
}: {
	text: string;
	onOpen: (newTab: boolean) => void;
	className?: string;
}) {
	// The row it stands in may open the note too: once is enough.
	const open = (e: ReactMouseEvent) => {
		e.stopPropagation();
		onOpen(wantsNewTab(e));
	};
	return (
		<button
			className={cx('clickable-icon loom-link loom-name', className)}
			onClick={open}
			onAuxClick={(e) => {
				if (e.button === 1) open(e);
			}}
		>
			<Truncated className="loom-clip" text={text} />
		</button>
	);
}

/** A search box as Obsidian draws them, with a ✕ once there's something to clear. */
export function SearchField({
	placeholder,
	value,
	onChange,
	onEnter,
}: {
	placeholder: string;
	value: string;
	/** Also gets '' when it's cleared. */
	onChange: (value: string) => void;
	onEnter?: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
	return (
		<div className="search-input-container loom-search">
			<input
				type="search"
				placeholder={placeholder}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === 'Enter') onEnter?.(e);
				}}
			/>
			{value !== '' ? (
				<IconButton className="loom-search-clear" icon="x" label={t('common.clearSearch')} onClick={() => onChange('')} />
			) : null}
		</div>
	);
}

/** "+ Add …": the one way in to anything a list or section can take. With an
 *  `icon` of its own, a quiet button for something else than adding. */
export function AddButton({
	label,
	icon = 'plus',
	onClick,
	lit,
	className,
	note,
}: {
	label: string;
	icon?: string;
	onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
	/** Lit by the tutorial's spotlight. */
	lit?: boolean;
	className?: string;
	/** Path of the note it adds, which hovering then tells about. */
	note?: string;
}) {
	return (
		<button
			className={cx('clickable-icon loom-add-btn', className)}
			data-loom-note={note}
			onClick={onClick}
			data-tutorial-target={lit ? '' : undefined}
		>
			<Icon name={icon} />
			{label}
		</button>
	);
}

/**
 * A page with nothing in it yet: what belongs there, and the button that starts
 * it. Search, filters and whatever else works on contents stay off the page
 * until there are some.
 */
export function EmptyPage({
	icon,
	color,
	text,
	children,
}: {
	icon: string;
	/** The page's own colour. */
	color?: string;
	text: ReactNode;
	/** The buttons: one in the accent colour, then the quiet ones. */
	children?: ReactNode;
}) {
	return (
		<div className="loom-empty-page" style={color ? ({ '--chip': color } as CSSProperties) : undefined}>
			<div className="loom-empty-mark">
				<svg viewBox="0 0 200 64" aria-hidden="true">
					<path d="M0 46C26 46 34 18 58 22S88 56 104 34S138 8 152 26S178 42 200 34" />
				</svg>
				<Icon name={icon} />
			</div>
			<p>{text}</p>
			{children ? <div className="loom-empty-actions">{children}</div> : null}
		</div>
	);
}

/** The heading of a group inside a section; folds when given `onToggle`. */
export function SectionHeader({
	open,
	onToggle,
	label,
	count,
}: {
	open?: boolean;
	onToggle?: () => void;
	label: ReactNode;
	count?: ReactNode;
}) {
	const inner = (
		<>
			{label}
			{count !== undefined ? <span className="loom-count">{count}</span> : null}
		</>
	);
	return (
		<h4 className="loom-group-head">
			{onToggle ? (
				<button className="clickable-icon loom-fold" aria-expanded={open === true} onClick={onToggle}>
					<Caret open={open === true} />
					{inner}
				</button>
			) : (
				inner
			)}
		</h4>
	);
}

/**
 * A section of a page: its title, how many it holds, a line to the page's edge
 * and, at the end of the line, what can be added or changed. Folds when given
 * `onToggle`.
 */
export function Section({
	title,
	count,
	action,
	open = true,
	onToggle,
	className,
	lit,
	innerRef,
	children,
}: {
	title: ReactNode;
	count?: ReactNode;
	action?: ReactNode;
	open?: boolean;
	onToggle?: () => void;
	className?: string;
	/** '' while the tutorial's spotlight lights the section. */
	lit?: string;
	innerRef?: Ref<HTMLElement>;
	children?: ReactNode;
}) {
	const inner = (
		<>
			{title}
			{count !== undefined && count !== 0 ? <span className="loom-count">{count}</span> : null}
		</>
	);
	return (
		<section className={cx('loom-sec', className)} ref={innerRef} data-tutorial-target={lit}>
			<div className="loom-sec-head">
				<h3 className="loom-sec-title">
					{onToggle ? (
						<button className="clickable-icon loom-fold" aria-expanded={open} onClick={onToggle}>
							<Caret open={open} />
							{inner}
						</button>
					) : (
						inner
					)}
				</h3>
				<span className="loom-sec-line" />
				{action}
			</div>
			{open ? children : null}
		</section>
	);
}

/** What a control or a list is, above it. */
export function Field({
	label,
	count,
	info,
	lit,
	className,
	children,
}: {
	label: ReactNode;
	count?: ReactNode;
	/** Explains the label from an (i) beside it. */
	info?: string;
	/** '' while the tutorial's spotlight lights the field. */
	lit?: string;
	className?: string;
	children?: ReactNode;
}) {
	const id = useId();
	return (
		<div className={cx('loom-field', className)} role="group" aria-labelledby={id} data-tutorial-target={lit}>
			<div className="loom-field-label" id={id}>
				<span>
					{label}
					{count !== undefined && count !== 0 ? <span className="loom-count">{count}</span> : null}
				</span>
				{info ? <InfoIcon text={info} /> : null}
			</div>
			{children}
		</div>
	);
}

/** A fact that isn't clickable: a status, a tag in a list. `color` tints it. */
export function Tag({ label, icon, color }: { label: string; icon?: string; color?: string }) {
	return (
		<span className="loom-tag" style={color ? ({ '--tag': color } as CSSProperties) : undefined}>
			{icon ? <Icon name={icon} /> : null}
			{label}
		</span>
	);
}

/** One thing that is either on or off, several of which may be on. */
export function Toggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
	return (
		<button className={cx('clickable-icon loom-toggle', on && 'is-on')} aria-pressed={on} onClick={onClick}>
			<Icon name={on ? 'circle-check' : 'circle'} />
			{label}
		</button>
	);
}

/** One of a few: the pages of a view, a status. */
export function Tabs<T extends string>({
	label,
	value,
	options,
	onPick,
}: {
	/** What is being chosen, for a screen reader. */
	label: string;
	value: T | null;
	options: { id: T; label: string; lit?: boolean }[];
	onPick: (id: T) => void;
}) {
	return (
		<div className="loom-seg" role="group" aria-label={label}>
			{options.map((o) => (
				<button
					key={o.id}
					className={cx('clickable-icon loom-seg-btn', o.id === value && 'loom-seg-on')}
					aria-pressed={o.id === value}
					data-tutorial-target={o.lit ? '' : undefined}
					onClick={() => onPick(o.id)}
				>
					{o.label}
				</button>
			))}
		</div>
	);
}
