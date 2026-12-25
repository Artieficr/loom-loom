import { setTooltip } from 'obsidian';
import { ReactElement, ReactNode, useState } from 'react';
import { t } from '../i18n';
import type { ProjectDef } from '../indexer';
import { EntityRecord, entityPlural } from '../types';
import { CaretButton, EmptyActMessage, Grip, Icon, IconButton, NameLink, moveItem } from './common';
import type { LoomNavigator } from './react-view';

/** A scene or chapter, as the Outline and the Ideas board show it. */
export interface OutlineBeat {
	id: string;
	title: string;
	/** What a click opens; undefined until its note is there. */
	note: EntityRecord | undefined;
	pages: string;
	/** The characters in it, where the outline has a column of them. */
	cast?: string[];
}

export interface OutlineAct extends OutlineBeat {
	beats: OutlineBeat[];
}

/** A page break between two acts. */
export interface OutlineBreak {
	id: string;
	pages: string;
}

/**
 * The characters' column: one line of names, cut off if need be, then the
 * row's dashes again, so they run from wherever the names end. Only a cut-off
 * line has a tooltip, which opens at once: the label is set as the pointer
 * arrives, before Obsidian's own handler on the body reads it.
 */
function CastCell({ names }: { names: string[] }) {
	const text = names.join(', ');
	return (
		<span className="loom-writer-row-cast">
			{text !== '' ? (
				<span
					className="loom-writer-row-cast-text"
					onPointerOver={(e) => {
						const el = e.currentTarget;
						if (el.scrollWidth > el.clientWidth) setTooltip(el, text, { delay: 1, classes: ['loom-solid-tooltip'] });
						else el.removeAttribute('aria-label');
					}}
				>
					{text}
				</span>
			) : null}
			<span className="loom-writer-outline-leader loom-writer-outline-leader-dashed" aria-hidden="true" />
		</span>
	);
}

/** A line of an outline: what moves and folds it, its number and name, then
 *  dashes up to what stands at its end. */
export function OutlineLine({
	id,
	grip,
	caret,
	num,
	name,
	icon,
	onOpen,
	action,
	cast,
	end,
}: {
	/** For a line that is moved by itself, not with what's under it. */
	id?: string;
	grip?: ReactNode;
	/** Null keeps its place; left out where no line folds. */
	caret?: ReactNode;
	num?: number;
	name: string;
	/** For a line that isn't a part of the text itself. */
	icon?: string;
	onOpen?: (newTab: boolean) => void;
	action?: ReactNode;
	cast?: string[];
	end?: string;
}): ReactElement {
	return (
		<div className="loom-writer-outline-row" data-seq-row={id}>
			{grip ?? <span className="loom-grip-static" aria-hidden="true" />}
			{caret === undefined ? null : (caret ?? <span className="loom-row-caret" aria-hidden="true" />)}
			<span className="loom-writer-row-num">{num}</span>
			{icon ? (
				<span className="loom-writer-outline-label">
					<Icon name={icon} /> {name}
				</span>
			) : onOpen ? (
				<NameLink text={name} onOpen={onOpen} />
			) : (
				<span className="loom-script-scene-head">{name}</span>
			)}
			{action}
			<span className="loom-writer-outline-leader loom-writer-outline-leader-dashed" aria-hidden="true" />
			{cast ? <CastCell names={cast} /> : null}
			{end !== undefined ? <span className="loom-writer-row-count">{end}</span> : null}
		</div>
	);
}

/**
 * The Script's and the Book's outline: the acts and the page breaks between
 * them, each act with its scenes or chapters. An act moves with all that's in
 * it; a scene or chapter anywhere among the acts.
 */
export function Outline({
	view,
	project,
	rows,
	type,
	first,
	lit,
	onOrder,
	onMoveBeat,
	onRemoveBreak,
}: {
	view: LoomNavigator;
	project: ProjectDef;
	rows: (OutlineAct | OutlineBreak)[];
	/** What the acts hold. */
	type: 'scene' | 'chapter';
	/** A line above the acts. */
	first?: ReactNode;
	/** Lit by the tutorial's spotlight. */
	lit?: boolean;
	/** The acts' and page breaks' ids in their new order. */
	onOrder: (ids: string[]) => void;
	/** Into an act, in front of `before` or at its end. */
	onMoveBeat: (id: string, act: string, before: string | null) => void;
	onRemoveBreak: (id: string) => void;
}): ReactElement {
	const { app } = view.plugin;
	const key = `loom-outline-folded:${project.root}`;
	const [folded, setFolded] = useState<unknown[]>(() => {
		const saved: unknown = app.loadLocalStorage(key);
		return Array.isArray(saved) ? saved : [];
	});
	const fold = (ids: unknown[]) => {
		setFolded(ids);
		app.saveLocalStorage(key, ids);
	};
	const acts = rows.filter((row): row is OutlineAct => 'beats' in row);
	const allFolded = acts.length > 0 && acts.every((act) => folded.includes(act.id));
	const opens = (note: EntityRecord | undefined) =>
		note && ((newTab: boolean) => view.openEntity(note.path, newTab));
	const grip = <Grip onMove={(from, to) => onOrder(moveItem(rows, from, to).map((row) => row.id))} />;
	const beatLine = (act: OutlineAct, beat: OutlineBeat, i: number) => (
		<OutlineLine
			key={beat.id}
			id={beat.id}
			grip={
				<Grip
					across
					onMove={(_, to, list) => {
						const target = acts.find((a) => a.id === list) ?? act;
						const others = folded.includes(target.id) ? [] : target.beats.filter((b) => b !== beat);
						onMoveBeat(beat.id, target.id, others[to]?.id ?? null);
					}}
				/>
			}
			num={i + 1}
			name={beat.title}
			onOpen={opens(beat.note)}
			cast={beat.cast}
			end={beat.pages}
		/>
	);
	return (
		<div className="loom-writer-outline" data-tutorial-target={lit ? '' : undefined}>
			<div className="loom-writer-outline-row loom-writer-outline-headrow">
				<span className="loom-grip-static" aria-hidden="true" />
				<button
					className="clickable-icon loom-row-caret"
					aria-label={t(allFolded ? 'view.list.expandAll' : 'view.list.collapseAll')}
					onClick={() => fold(allFolded ? [] : acts.map((act) => act.id))}
				>
					<Icon name={allFolded ? 'list-chevrons-up-down' : 'list-chevrons-down-up'} />
				</button>
				<span className="loom-writer-row-num">#</span>
				<span className="loom-script-scene-head">{t('project.createEntity.titleLabel')}</span>
				<span className="loom-writer-outline-leader" aria-hidden="true" />
				{type === 'scene' ? <span className="loom-writer-row-cast">{entityPlural('character')}</span> : null}
				<span className="loom-writer-row-count">{t('common.tabs.pages')}</span>
			</div>
			{first}
			<div>
				{rows.map((row) => {
					if (!('beats' in row))
						return (
							<OutlineLine
								key={row.id}
								id={row.id}
								grip={grip}
								caret={null}
								icon="separator-horizontal"
								name={t('view.script.pageBreakLabel')}
								action={
									<IconButton
										icon="x"
										label={t('view.script.removePageBreak')}
										onClick={() => onRemoveBreak(row.id)}
									/>
								}
								end={row.pages}
							/>
						);
					const open = !folded.includes(row.id);
					return (
						<div key={row.id} data-seq-row={row.id} data-seq-list={row.id}>
							<OutlineLine
								grip={grip}
								caret={
									row.beats.length > 0 ? (
										<CaretButton
											open={open}
											label={t(open ? 'common.collapse' : 'common.expand')}
											onClick={() => fold(open ? [...folded, row.id] : folded.filter((id) => id !== row.id))}
										/>
									) : null
								}
								num={acts.indexOf(row) + 1}
								name={row.title}
								onOpen={opens(row.note)}
								cast={row.cast}
								end={row.pages}
							/>
							{open ? (
								<div className="loom-writer-outline-children">
									{row.beats.map((beat, i) => beatLine(row, beat, i))}
									{row.beats.length === 0 && row.note ? (
										<EmptyActMessage view={view} project={project} act={row.note} type={type} />
									) : null}
								</div>
							) : null}
						</div>
					);
				})}
			</div>
		</div>
	);
}
