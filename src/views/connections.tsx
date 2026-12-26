import { Notice, debounce } from 'obsidian';
import { ComponentProps, Fragment, Ref, useEffect, useMemo, useRef, useState } from 'react';
import {
	ENTITY_TYPES,
	EntityRecord,
	EntityType,
	FM,
	PC_GROUP_VALUE,
	RelationshipDecl,
	entityLabel,
	entityPlural,
} from '../types';
import { groupNameOf } from '../calendar';
import { connectionText, locationLabel, notesPreview, recordLabel } from '../display';
import { editLoomEntry, editLoomList, stripFrontmatter, writeFmAt, writeNoteBody } from '../fm';
import { linkTargetOf, type ProjectDef } from '../indexer';
import { t } from '../i18n';
import type LoomLoomPlugin from '../main';
import { ConfirmModal, CreateEntityModal, EntityTypeSuggestModal } from '../project';
import { features, projectTypes } from '../project-kind';
import {
	Caret,
	EntityChip,
	IconButton,
	SearchableSelect,
	Section,
	SectionHeader,
	Truncated,
	TypeFilter,
} from './common';
import { MarkdownField, MarkdownFieldHandle } from './markdown-field';
import { LoomNavigator } from './react-view';

/** What a text field needs to link and open a project's notes. */
export type Linking = Pick<
	ComponentProps<typeof MarkdownField>,
	'app' | 'names' | 'linkLabels' | 'ambientSuggestDismissMs' | 'onOpenLink' | 'onCreateEntity'
>;

/** A text of a note's, typed over where it's shown. It's saved 600 ms after the
 *  typing stops and when the field is left: whatever is clicked next already
 *  has it. A change from elsewhere (another tab, a sync) comes in unless
 *  something typed still waits to be saved. */
export function SavedText({
	linking,
	exclude,
	stored,
	placeholder,
	onSave,
	field,
}: {
	linking: Linking;
	/** The page's own note, which is never suggested as a link. */
	exclude?: string;
	stored: string;
	placeholder?: string;
	onSave: (text: string) => void;
	field?: Ref<MarkdownFieldHandle>;
}) {
	const [shown, setShown] = useState({ text: stored, elsewhere: 0 });
	const waiting = useRef(false);
	/** The last texts this field had: one of those coming back is no news. */
	const had = useRef([stored.trim()]);
	const saveRef = useRef(onSave);
	saveRef.current = onSave;
	const save = useMemo(
		() =>
			debounce(
				(text: string) => {
					waiting.current = false;
					had.current = [...had.current.slice(-20), text.trim()];
					saveRef.current(text);
				},
				600,
				true
			),
		[]
	);
	useEffect(() => {
		if (waiting.current) return;
		const news = !had.current.includes(stored.trim());
		if (news) had.current.push(stored.trim());
		setShown((shown) => ({ text: stored, elsewhere: shown.elsewhere + Number(news) }));
	}, [stored]);
	return (
		<MarkdownField
			{...linking}
			ref={field}
			value={shown.text}
			elsewhere={shown.elsewhere}
			placeholder={placeholder}
			ambientExcludeTarget={exclude}
			onChange={(text) => {
				waiting.current = true;
				setShown((shown) => ({ ...shown, text }));
				save(text);
			}}
			onBlur={() => save.run()}
		/>
	);
}

/** Waits for a text to be written, and says so when it couldn't be. */
export const saveText = (written: Promise<unknown>): Promise<unknown> =>
	written.catch((e) => {
		console.error('Loom Loom: could not save the Notes', e);
		new Notice(t('view.entity.common.saveFailed'));
	});

/** A note's text, its Notes, written to it 600ms after typing stops. */
export function NoteText({ plugin, path, linking }: { plugin: LoomLoomPlugin; path: string; linking: Linking }) {
	const file = plugin.app.vault.getFileByPath(path);
	const record = plugin.indexer.get(path);
	const [text, setText] = useState<string | null>(null);
	useEffect(() => {
		if (!file) return;
		let cancelled = false;
		// A rename landing between this read's start and the disk open fails
		// with ENOENT on the old path; the text is unchanged by a rename, so
		// keeping the already-loaded one is right.
		plugin.app.vault
			.cachedRead(file)
			.then((data) => {
				if (!cancelled) setText(stripFrontmatter(data));
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
		// `notes` is the index's copy of this text: a new one means the note
		// changed, here or anywhere else.
	}, [plugin, file, record?.notes]);
	// Nothing to type in before the text is there: it would be written over.
	return text === null || !file ? null : (
		<SavedText
			linking={linking}
			exclude={record ? linkTargetOf(record) : undefined}
			placeholder={t('view.entity.common.notesPlaceholder')}
			stored={text}
			onSave={(value) => void saveText(writeNoteBody(plugin.app, file, value))}
		/>
	);
}

/** Everything another note says, typed over in place: its Notes, and what was
 *  written about it session by session. */
function RowTexts({
	plugin,
	project,
	record,
	linking,
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	record: EntityRecord;
	linking: Linking;
}) {
	// Which texts there are is settled as the row opens: one that's emptied while
	// it's typed in stays.
	const [shown] = useState(() => {
		const inSessions = record.sessionNotes.flatMap((note, i) => (note.text.trim() === '' ? [] : [i]));
		return { inSessions, own: record.notes.trim() !== '' || inSessions.length === 0 };
	});
	return (
		<>
			{shown.own ? <NoteText plugin={plugin} path={record.path} linking={linking} /> : null}
			{shown.inSessions.map((i) => {
				const note = record.sessionNotes[i];
				if (!note) return null;
				const session = note.session !== null ? plugin.indexer.resolve(note.session, record.path) : null;
				const alone = !shown.own && shown.inSessions.length === 1;
				return (
					<Fragment key={i}>
						{session && !alone ? <span className="loom-none loom-conn-when">{recordLabel(session, project)}</span> : null}
						<SavedText
							linking={linking}
							exclude={linkTargetOf(record)}
							placeholder={t('view.entity.events.textPlaceholder')}
							stored={note.text}
							onSave={(text) =>
								void writeFmAt(plugin.app, record.path, (fm) =>
									editLoomEntry(fm, FM.sessionNotes, 'text', i, (entry) => (entry.text = text))
								)
							}
						/>
					</Fragment>
				);
			})}
		</>
	);
}

/** How two notes are connected, in the user's words. */
function HowField({ value, focus, onCommit }: { value: string; focus: boolean; onCommit: (text: string) => void }) {
	const [text, setText] = useState(value);
	useEffect(() => setText(value), [value]);
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (!focus) return;
		ref.current?.focus();
		ref.current?.select();
	}, [focus]);
	return (
		<input
			ref={ref}
			type="text"
			className="loom-quiet loom-conn-how"
			aria-label={t('project.addRelationship.identifier')}
			placeholder={t('project.addRelationship.identifierPlaceholder')}
			value={text}
			onChange={(e) => setText(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === 'Enter') e.currentTarget.blur();
			}}
			onBlur={() => {
				if (text.trim() !== value) onCommit(text.trim());
			}}
		/>
	);
}

interface Row {
	record: EntityRecord;
	/** The page's own connections to it. */
	own: RelationshipDecl[];
	/** How else they're connected. */
	how: string[];
	/** Someone said how, on either page: it's more than a link. */
	made: boolean;
	/** Said on the other note's page. */
	there: boolean;
}

/** The relationship a stored list entry declares, as the index reads it. */
const declares = (entry: unknown, rel: RelationshipDecl): boolean => {
	if (typeof entry !== 'object' || entry === null) return false;
	const { type, target } = entry as { type?: unknown; target?: unknown };
	return target === rel.targetRaw && (typeof type === 'string' && type.trim() !== '' ? type : 'related') === rel.type;
};

/** Up to this many connections, every group starts open. */
const FEW = 8;

/**
 * Everything a note is connected to, by type: the connections made by hand,
 * each with how it's connected, then whatever else is linked either way. When
 * there are many, a group with none made by hand starts folded: the page shows
 * most of it above. Any row opens to what the other note says.
 */
export function Connections({
	view,
	project,
	record,
	linking,
	lit,
}: {
	view: LoomNavigator;
	project: ProjectDef;
	record: EntityRecord;
	linking: Linking;
	/** '' while the tutorial's spotlight lights it. */
	lit?: string;
}) {
	const plugin = view.plugin;
	const [openGroups, setOpenGroups] = useState<Partial<Record<EntityType, boolean>>>({});
	const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
	const [filter, setFilter] = useState<EntityType | null>(null);
	/** The note just connected: its row is ready to be told how. */
	const [fresh, setFresh] = useState<string | null>(null);

	// A Decision Point is only ever tied to its events and session.
	const types: EntityType[] = projectTypes(project.config).filter((type) => type !== 'decisionPoint');
	const labelOf = (r: EntityRecord) => (r.type === 'location' ? locationLabel(r, plugin) : recordLabel(r, project));
	const pcs = features(project.config).group
		? plugin.indexer.getGroupMembers(project.root).filter((r) => r.path !== record.path)
		: [];

	const rows = new Map<string, Row>();
	const rowOf = (r: EntityRecord): Row => {
		const row = rows.get(r.path) ?? { record: r, own: [], how: [], made: false, there: false };
		rows.set(r.path, row);
		return row;
	};
	/** Connections whose note is gone. */
	const broken: RelationshipDecl[] = [];
	for (const rel of record.relationships) {
		const target = plugin.indexer.resolve(rel.linkpath, record.path);
		if (!target) {
			broken.push(rel);
			continue;
		}
		const row = rowOf(target);
		row.own.push(rel);
		row.made = true;
	}
	for (const conn of plugin.indexer.getConnections(record.path)) {
		const row = rowOf(conn.record);
		// The index lists nothing else going out to a note with one of the
		// page's own connections, and those are the row's own fields.
		if (conn.direction === 'outgoing' && row.own.length > 0) continue;
		const text = connectionText(conn);
		const theirs = conn.direction === 'incoming' && conn.record.relationships.some((r) => r.type === conn.relType);
		if (theirs) row.made = row.there = true;
		if (text !== '' && !row.how.includes(text)) row.how.push(text);
	}
	const groups = ENTITY_TYPES.flatMap((type) => {
		const list = [...rows.values()]
			.filter((r) => r.record.type === type)
			.sort(
				(a, b) =>
					Number(b.own.length > 0) - Number(a.own.length > 0) ||
					Number(b.made) - Number(a.made) ||
					labelOf(a.record).localeCompare(labelOf(b.record))
			);
		return list.length > 0 ? [{ type, list }] : [];
	});

	const edit = (apply: (list: unknown[]) => unknown[] | void) => {
		void writeFmAt(plugin.app, record.path, (fm) => editLoomList(fm, FM.relationships, apply));
	};
	const add = (type: EntityType, targets: readonly { path: string; link: string }[]) => {
		if (targets.length === 0) return;
		edit((list) => {
			list.push(...targets.map(({ link }) => ({ type: 'related', target: `[[${link}]]` })));
		});
		setFresh(targets.length === 1 ? targets[0].path : null);
		setOpenGroups((o) => ({ ...o, [type]: true }));
	};
	const remove = (rel: RelationshipDecl, target: string) =>
		new ConfirmModal(
			plugin.app,
			t('view.entity.relationships.removeConfirmTitle'),
			t('view.entity.relationships.removeConfirmDetail', { type: rel.type, target }),
			() =>
				edit((list) => {
					const at = list.findIndex((e) => declares(e, rel));
					if (at !== -1) list.splice(at, 1);
				}),
			t('common.remove')
		).open();

	const ownFields = (rels: RelationshipDecl[], target: string, path: string | null) =>
		rels.map((rel, i) => (
			<span key={i} className="loom-conn-own">
				<HowField
					value={rel.type}
					focus={path !== null && path === fresh}
					onCommit={(text) =>
						edit((list) => {
							const at = list.findIndex((e) => declares(e, rel));
							if (at !== -1) list[at] = { ...(list[at] as object), type: text === '' ? 'related' : text };
						})
					}
				/>
				<IconButton
					icon="x"
					label={t('view.entity.relationships.removeRelationship')}
					onClick={() => remove(rel, target)}
				/>
			</span>
		));

	const connectionRow = ({ record: r, own, how, there }: Row) => {
		const label = labelOf(r);
		const says = how.join(' · ');
		const open = openRows.has(r.path);
		const preview = open ? '' : notesPreview(r, plugin);
		return (
			<div key={r.path} className="loom-conn">
				<div className="loom-conn-head">
					<button
						className="clickable-icon loom-conn-toggle"
						aria-expanded={open}
						aria-label={t('view.entity.connections.showNotes')}
						onClick={() =>
							setOpenRows((cur) => {
								const next = new Set(cur);
								if (!next.delete(r.path)) next.add(r.path);
								return next;
							})
						}
					>
						<Caret open={open} />
					</button>
					<EntityChip plugin={plugin} record={r} label={label} onOpen={() => view.openEntity(r.path)} />
					<span className="loom-conn-says">
						{ownFields(own, label, r.path)}
						{says !== '' ? (
							<span className="loom-none" aria-label={there ? t('view.entity.connections.setThere', { how: says }) : undefined}>
								{says}
							</span>
						) : null}
					</span>
					{preview !== '' ? <Truncated className="loom-conn-preview" text={preview} /> : null}
				</div>
				{open ? <RowTexts plugin={plugin} project={project} record={r} linking={linking} /> : null}
			</div>
		);
	};

	return (
		<Section
			title={t('view.entity.connections.title')}
			count={rows.size + broken.length}
			lit={lit}
			action={
				<div className="loom-sec-add">
					<SearchableSelect
						quiet
						placeholder={
							filter
								? t('view.entity.connections.addTyped', { type: entityPlural(filter).toLowerCase() })
								: t('view.entity.connections.add')
						}
						options={[
							...(pcs.length > 0 && (filter === null || filter === 'character' || filter === 'faction')
								? [{ value: PC_GROUP_VALUE, label: groupNameOf(project.config) }]
								: []),
							...plugin.indexer
								.getAll(filter ?? undefined, project.root)
								.filter((r) => r.path !== record.path && types.includes(r.type))
								.map((r) => ({ value: r.path, label: labelOf(r), hint: entityLabel(r.type) }))
								.sort((a, b) => a.label.localeCompare(b.label)),
						]}
						onPick={(value) => {
							if (value === PC_GROUP_VALUE) {
								// The Group is its members: one connection each, except
								// for whoever already has one.
								add(
									'character',
									pcs
										.filter((pc) => !rows.get(pc.path)?.own.length)
										.map((pc) => ({ path: pc.path, link: linkTargetOf(pc) }))
								);
								return;
							}
							const r = plugin.indexer.get(value);
							if (r) add(r.type, [{ path: r.path, link: linkTargetOf(r) }]);
						}}
						action={{
							label: t('view.entity.sessionNotes.createNewEntityAction'),
							named: true,
							onPick: (typed) =>
								new EntityTypeSuggestModal(
									plugin,
									(type) =>
										new CreateEntityModal(plugin, type, project, {
											initialName: typed,
											onCreated: (file) => add(type, [{ path: file.path, link: file.basename }]),
										}).open(),
									project,
									['decisionPoint']
								).open(),
						}}
					/>
					<TypeFilter
						types={types}
						current={filter}
						among={plugin.indexer.getAll(undefined, project.root).length}
						onPick={setFilter}
					/>
				</div>
			}
		>
			<div className="loom-conns">
				{groups.map(({ type, list }) => {
					const open = openGroups[type] ?? (rows.size <= FEW || list.some((r) => r.made));
					return (
						<div key={type} className="loom-conn-group">
							<SectionHeader
								open={open}
								onToggle={() => setOpenGroups({ ...openGroups, [type]: !open })}
								label={entityPlural(type)}
								count={list.length}
							/>
							{open ? list.map(connectionRow) : null}
						</div>
					);
				})}
				{broken.map((rel) => (
					<div key={rel.targetRaw + rel.type} className="loom-conn">
						<div className="loom-conn-head">
							<span />
							<EntityChip plugin={plugin} record={null} label={rel.linkpath} />
							<span className="loom-conn-says">{ownFields([rel], rel.linkpath, null)}</span>
						</div>
					</div>
				))}
			</div>
			{rows.size + broken.length === 0 ? (
				<div className="loom-none">{t('view.entity.connections.none')}</div>
			) : null}
		</Section>
	);
}
