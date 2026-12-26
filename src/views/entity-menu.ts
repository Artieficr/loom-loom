import { Menu, MenuItem, Notice, normalizePath } from 'obsidian';
import { isValidDateInput, todayRaw } from '../calendar';
import { recordLabel } from '../display';
import { appendLoomList, clearFmKeys, involveInFirstNote, newNoteEntry, setLoomKey, writeFmAt } from '../fm';
import { reconcileSessionBeforeLink } from '../gm-decision-point';
import { recheckLocks } from '../gm-lock';
import { type LocaleKey, article, t } from '../i18n';
import { type ProjectDef, linkTargetOf } from '../indexer';
import type LoomLoomPlugin from '../main';
import { managedSessionFileName } from '../naming';
import {
	AddRelationshipModal,
	AddToHoldersModal,
	ConfirmModal,
	CreateEntityModal,
	RecordSuggestModal,
	SessionConflictModal,
	TextInputModal,
	copyEntityRecord,
	dailyNoteLink,
	recordPickLabel,
	renameManagedFile,
	setLink,
} from '../project';
import { features, projectRoleType, roleOf } from '../project-kind';
import {
	ENTITY_META,
	ENTITY_TAGS,
	type EntityRecord,
	type EntityType,
	type EventKind,
	FM,
	PC_TAG,
	QUEST_OUTCOMES,
	entityLabel,
	eventStatusLabel,
	questOutcomeLabel,
} from '../types';
import { QUEST_TAG_ICONS } from './common';
import { onAnyMap, removeFromMaps } from './map-view';
import { deleteEntity, deleteEntityMessage, entityBacking, renameEntity } from './script-view';
import { addStoryDateItem } from './story-date-field';

export const EVENT_KIND_ICONS: Readonly<Record<string, string>> = {
	planned: 'circle',
	happened: 'circle-check',
	lore: 'scroll-text',
	locked: 'lock',
};
const OUTCOME_ICONS: Readonly<Record<string, string>> = { completed: 'circle-check', failed: 'circle-x' };

/**
 * What can be done with a note from wherever it's listed: the menu of list
 * rows, event cards and quest cards, on right-click and behind their "⋯".
 * `here` adds what only makes sense where the menu opens ("Remove from this
 * session"), above Delete. On the note's own page `leave` goes elsewhere before
 * the note is deleted.
 */
export function entityMenu(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	r: EntityRecord,
	here?: (menu: Menu) => void,
	leave?: () => void
): Menu {
	const menu = new Menu();
	const item = (title: string, icon: string, onClick: () => void, setup?: (i: MenuItem) => void) =>
		menu.addItem((i) => {
			i.setTitle(title).setIcon(icon).onClick(onClick);
			setup?.(i);
		});
	const checked = (on: boolean) => (i: MenuItem) => i.setChecked(on);

	const anchorType = projectRoleType(project.config, 'anchor');
	const beatType = projectRoleType(project.config, 'beat');
	const anchorLabel = entityLabel(anchorType).toLowerCase();
	const beatLabel = entityLabel(beatType).toLowerCase();
	const addBeatTitle = t('view.list.addBeatTitle', { article: article(beatLabel), beat: beatLabel });
	const isItemCopy = r.type === 'item' && r.itemOrigin !== null;
	const role = roleOf(r.type);

	const write = (target: EntityRecord, apply: (fm: Record<string, unknown>) => void) =>
		writeFmAt(plugin.app, target.path, apply);
	const append = (target: EntityRecord, key: string, value: unknown) =>
		void write(target, (fm) => appendLoomList(fm, key, value));
	/** Asks for one of the project's notes. */
	const pick = (
		type: EntityType,
		placeholder: string,
		wanted: (x: EntityRecord) => boolean,
		onPick: (x: EntityRecord) => void
	) =>
		new RecordSuggestModal(
			plugin.app,
			plugin.indexer
				.getAll(type, project.root)
				.filter(wanted)
				.sort((a, b) => a.name.localeCompare(b.name)),
			onPick,
			placeholder
		).open();
	const linksTo = (from: EntityRecord, links: readonly string[], to: EntityRecord) =>
		links.some((lp) => plugin.indexer.resolve(lp, from.path)?.path === to.path);

	item(t('view.list.openInNewTab'), 'file-plus', () => plugin.openEntityFile(r.path));
	// A session is its date, a copied item its original, a scene its heading.
	if (r.type !== 'session' && r.type !== 'scene' && !isItemCopy) {
		item(t('view.list.rename'), 'pencil', () =>
			new TextInputModal(plugin.app, {
				title: t('view.list.renameTitle', { name: r.name }),
				initial: r.name,
				cta: t('view.list.rename'),
				onSubmit: (name) => void renameEntity(plugin, project, r, name),
			}).open()
		);
	}
	if (!isItemCopy && entityBacking(project, r) === null) {
		item(t('view.list.copy'), 'copy', () =>
			void copyEntityRecord(plugin, project, r).catch((e) => {
				console.error('Loom Loom: could not copy a note', e);
				new Notice(t('project.createEntity.createNoteFailed'));
			})
		);
	}
	if (role !== 'anchor' && r.type !== 'scene' && !isItemCopy) {
		item(t('view.list.addAlias'), 'at-sign', () =>
			new TextInputModal(plugin.app, {
				title: t('view.list.addAliasTitle', { name: r.name }),
				placeholder: t('view.list.aliasPlaceholder'),
				cta: t('project.common.add'),
				onSubmit: (alias) =>
					void write(r, (fm) => {
						const cur: unknown[] = Array.isArray(fm.aliases) ? fm.aliases : [];
						fm.aliases = [...cur.filter((a) => a !== alias), alias];
					}),
			}).open()
		);
	}
	if (r.type !== 'decisionPoint') {
		item(t('project.addRelationship.title'), 'link', () => new AddRelationshipModal(plugin, project, r).open());
	}

	/** Involves `r` in an event's first note, or for a place, sets it there. Who
	 *  is in a scene or a chapter comes from its text, so there's nothing to add
	 *  one to. */
	const addBeatItem = () => {
		if (beatType !== 'event') return;
		item(addBeatTitle, ENTITY_META[beatType].icon, () =>
			pick(
				beatType,
				t('view.list.pickBeat', { article: article(beatLabel), beat: beatLabel }),
				(ev) => !(r.type === 'location' ? plugin.indexer.happensAt(ev, r.path) : plugin.indexer.involves(ev, r.path)),
				(ev) =>
					void write(ev, (fm) =>
						involveInFirstNote(fm, r.type === 'location' ? 'places' : 'involved', `[[${linkTargetOf(r)}]]`)
					)
			)
		);
	};
	/** Originals only: a character's own copy belongs to that character. */
	const addItemItem = () =>
		item(t('view.list.addItem'), ENTITY_META.item.icon, () =>
			pick(
				'item',
				t('view.list.pickItem'),
				(it) => it.itemOrigin === null && !linksTo(r, r.items, it),
				(it) => void setLink(plugin, r.path, FM.items, linkTargetOf(it), true)
			)
		);
	const addSessionNoteItem = () =>
		item(t('view.list.addAnchorNote', { anchor: anchorLabel }), ENTITY_META[anchorType].icon, () =>
			new RecordSuggestModal(
				plugin.app,
				plugin.indexer
					.getAll(anchorType, project.root)
					.sort((a, b) => (b.date?.sortKey ?? 0) - (a.date?.sortKey ?? 0)),
				(ses) => append(r, FM.sessionNotes, newNoteEntry(`[[${linkTargetOf(ses)}]]`)),
				t('view.list.pickAnchor', { article: article(anchorLabel), anchor: anchorLabel }),
				(x) => recordPickLabel(plugin, project, x)
			).open()
		);
	const tagItems = (label: (tag: string) => string, icon: (tag: string) => string) => {
		for (const tag of ENTITY_TAGS[r.type]) {
			item(t('view.list.tagMenuItem', { tag: label(tag) }), icon(tag), () => void toggleTag(plugin, r, tag), checked(r.loomTags.includes(tag)));
		}
	};

	if (r.type === 'character') {
		menu.addSeparator();
		tagItems(
			(tag) => tag,
			() => 'tag'
		);
		menu.addSeparator();
		item(t('view.list.addFaction'), ENTITY_META.faction.icon, () =>
			pick(
				'faction',
				t('view.list.pickFaction'),
				(f) => !linksTo(f, f.members.map((m) => m.linkpath), r),
				(f) => append(f, FM.members, `[[${linkTargetOf(r)}]]`)
			)
		);
		addBeatItem();
		addItemItem();
	}

	if (r.type === 'location') {
		menu.addSeparator();
		addBeatItem();
		addItemItem();
		item(t('view.list.addSublocation'), ENTITY_META.location.icon, () =>
			new CreateEntityModal(plugin, 'location', project, { parentLocation: r, onCreated: () => {} }).open()
		);
	}

	if (r.type === 'region') {
		menu.addSeparator();
		item(t('view.list.addLocation'), ENTITY_META.location.icon, () =>
			pick(
				'location',
				t('view.list.pickLocation'),
				// Main locations only: a sublocation is in its parent's region.
				(l) => l.parentLocation === null && plugin.indexer.resolve(l.region ?? '', l.path)?.path !== r.path,
				(l) => void write(l, (fm) => setLoomKey(fm, FM.region, `[[${linkTargetOf(r)}]]`))
			)
		);
		item(t('view.list.newLocationInRegion'), 'plus', () =>
			new CreateEntityModal(plugin, 'location', project, { region: r, onCreated: () => {} }).open()
		);
	}

	if (r.type === 'decisionPoint') {
		menu.addSeparator();
		item(t('view.list.addEvent'), ENTITY_META.event.icon, () =>
			pick(
				'event',
				t('view.list.pickEvent'),
				(ev) => plugin.indexer.resolve(ev.decisionPoint ?? '', ev.path)?.path !== r.path,
				(ev) =>
					void (async () => {
						const conflict = await reconcileSessionBeforeLink(plugin.app, plugin.indexer, r, ev);
						if (conflict && !(await new SessionConflictModal(plugin.app, conflict, plugin, project).openAndWait())) return;
						await write(ev, (fm) => setLoomKey(fm, FM.decisionPoint, `[[${linkTargetOf(r)}]]`));
						await recheckLocks(plugin.app, plugin.indexer, ev.path);
					})()
			)
		);
		item(t('view.list.newEventInDecisionPoint'), 'plus', () =>
			new CreateEntityModal(plugin, 'event', project, { decisionPoint: r, onCreated: () => {} }).open()
		);
	}

	if (r.type === 'faction') {
		menu.addSeparator();
		item(t('view.list.addMember'), ENTITY_META.character.icon, () =>
			pick(
				'character',
				t('view.list.pickCharacter'),
				(c) => !linksTo(r, r.members.map((m) => m.linkpath), c),
				(c) => append(r, FM.members, `[[${linkTargetOf(c)}]]`)
			)
		);
		addBeatItem();
	}

	if (r.type === 'item') {
		menu.addSeparator();
		addBeatItem();
		item(t('view.list.addToCharacter'), ENTITY_META.character.icon, () =>
			new AddToHoldersModal(plugin, project, r, 'character').open()
		);
		item(t('view.list.addToLocation'), ENTITY_META.location.icon, () =>
			new AddToHoldersModal(plugin, project, r, 'location').open()
		);
	}

	if (r.type === 'quest') {
		menu.addSeparator();
		tagItems(
			(tag) => t(`settings.entities.questTagNames.${tag}` as LocaleKey),
			(tag) => QUEST_TAG_ICONS[tag] ?? 'tag'
		);
		menu.addSeparator();
		const setOutcome = (outcome: string) =>
			void write(r, (fm) => {
				setLoomKey(fm, FM.questOutcome, outcome);
				if (outcome === '') setLoomKey(fm, FM.questOutcomeSession, '');
			});
		item(t('view.list.active'), 'circle', () => setOutcome(''), checked(r.questOutcome === ''));
		for (const outcome of QUEST_OUTCOMES) {
			item(
				questOutcomeLabel(outcome),
				OUTCOME_ICONS[outcome] ?? 'circle-off',
				() => setOutcome(outcome),
				checked(r.questOutcome === outcome)
			);
		}
		menu.addSeparator();
		item(t('view.list.addQuestGiver'), ENTITY_META.character.icon, () =>
			pick(
				'character',
				t('view.list.pickCharacter'),
				(c) => !linksTo(r, r.questGivers, c),
				(c) => append(r, FM.questGiver, `[[${linkTargetOf(c)}]]`)
			)
		);
		if (anchorType === 'session') addSessionNoteItem();
	}

	// A locked event's status follows from its conditions, on its own page.
	if (r.type === 'event' && features(project.config).eventPlanning && r.eventKind !== 'locked') {
		menu.addSeparator();
		const setKind = async (kind: EventKind) => {
			await write(r, (fm) => setLoomKey(fm, FM.eventKind, kind));
			await recheckLocks(plugin.app, plugin.indexer, r.path);
		};
		for (const kind of ['planned', 'happened', 'lore'] as const) {
			item(
				eventStatusLabel(kind),
				EVENT_KIND_ICONS[kind],
				() => void setKind(kind),
				checked((r.eventKind === '' ? 'planned' : r.eventKind) === kind)
			);
		}
	}

	if (role !== null) {
		menu.addSeparator();
		// A scene or chapter has its act from the start, and a writer's
		// background events are told nowhere.
		if (r.type === 'event' && beatType === 'event') addSessionNoteItem();
		if (r.type === 'session') {
			item(t('view.list.changeDate'), 'calendar', () =>
				new TextInputModal(plugin.app, {
					title: t('view.list.changeDate'),
					initial: r.date?.raw ?? '',
					placeholder: 'YYYY-MM-DD',
					cta: t('project.common.save'),
					onSubmit: (value) => void setSessionDate(plugin, project, r, value),
				}).open()
			);
		}
		addStoryDateItem(menu, plugin, project, r);
	}

	if (r.type === 'session') {
		const pcs = attendancePcs(plugin, project, r);
		if (pcs.length > 0) menu.addSeparator();
		for (const pc of pcs) {
			item(
				t('view.list.attends', { name: pc.name }),
				ENTITY_META.character.icon,
				() => toggleAttendance(plugin, r, pc),
				checked(linksTo(r, r.attendance, pc))
			);
		}
	}
	if (role === 'anchor') {
		menu.addSeparator();
		item(addBeatTitle, ENTITY_META[beatType].icon, () =>
			new CreateEntityModal(
				plugin,
				beatType,
				project,
				r.type === 'act' ? { defaultAct: r } : { noteSession: r, onCreated: () => {} }
			).open()
		);
		// A writer's quest is received in a scene or chapter, not in an act.
		if (r.type === 'session') {
			item(t('view.list.addQuest'), ENTITY_META.quest.icon, () =>
				new CreateEntityModal(plugin, 'quest', project, { noteSession: r, onCreated: () => {} }).open()
			);
		}
	}

	menu.addSeparator();
	here?.(menu);
	item(
		t('project.common.delete'),
		'trash-2',
		() =>
			new ConfirmModal(
				plugin.app,
				t('view.list.deleteConfirmTitle', { name: recordLabel(r, project) }),
				deleteEntityMessage(project, r),
				() => {
					leave?.();
					void deleteEntity(plugin, project, r);
				},
				t('project.common.delete')
			).open(),
		(i) => i.setWarning(true)
	);
	return menu;
}

/** The PCs a session can have had at the table: one who died in an earlier
 *  session isn't offered in later ones. */
export function attendancePcs(plugin: LoomLoomPlugin, project: ProjectDef, session: EntityRecord): EntityRecord[] {
	return plugin.indexer
		.getAll('character', project.root)
		.filter((c) => {
			if (!c.loomTags.includes(PC_TAG)) return false;
			if (c.alive || !c.deathSession || !session.date) return true;
			const death = plugin.indexer.resolve(c.deathSession, c.path);
			if (!death || roleOf(death.type) !== 'anchor' || !death.date) return true;
			return session.date.sortKey <= death.date.sortKey;
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

export function toggleAttendance(plugin: LoomLoomPlugin, session: EntityRecord, pc: EntityRecord): void {
	const came = session.attendance.some((lp) => plugin.indexer.resolve(lp, session.path)?.path === pc.path);
	void setLink(plugin, session.path, FM.attendance, linkTargetOf(pc), !came);
}

/** Puts one of its tags on a note, or takes it off. The PC tag is what makes a
 *  character one of the party. */
export async function toggleTag(plugin: LoomLoomPlugin, r: EntityRecord, tag: string): Promise<void> {
	const tags = r.loomTags.includes(tag) ? r.loomTags.filter((x) => x !== tag) : [...r.loomTags, tag];
	const saved = await writeFmAt(plugin.app, r.path, (fm) => setLoomKey(fm, FM.tags, tags));
	if (saved && tag === PC_TAG) await recheckLocks(plugin.app, plugin.indexer, r.path);
}

/** Puts a place under another one (`parent`: what that's linked by), or makes it
 *  one of its own again (null). The file's name says where it is. */
export async function setParentLocation(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	place: EntityRecord,
	parent: string | null
): Promise<void> {
	const saved = await writeFmAt(
		plugin.app,
		place.path,
		(fm) => {
			if (parent === null) clearFmKeys(fm, 'loomparentlocation', 'parentlocation');
			else {
				setLoomKey(fm, FM.parentLocation, `[[${parent}]]`);
				// It's in its parent's region now.
				clearFmKeys(fm, 'loomregion', 'region');
			}
		},
		parent === null ? t('view.entity.location.detachFailed') : undefined
	);
	const file = plugin.app.vault.getFileByPath(place.path);
	if (!saved || !file) return;
	const parentName = parent === null ? undefined : plugin.indexer.resolve(parent, place.path)?.name;
	await renameManagedFile(plugin, project, file, 'location', place.name, parentName);
}

/** Puts a place under another one, asking first when it has a zone on a map:
 *  only a main location can have one, so that goes. */
export async function makeSublocation(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	place: EntityRecord,
	parent: string
): Promise<void> {
	const isIt = (link: string) => plugin.indexer.resolve(link, place.path)?.path === place.path;
	const nest = () => setParentLocation(plugin, project, place, parent);
	if (!(await onAnyMap(plugin.app, project, isIt))) return nest();
	new ConfirmModal(
		plugin.app,
		t('view.entity.location.turnIntoSublocationTitle'),
		t('view.entity.location.turnIntoSublocationDetail'),
		() => void removeFromMaps(plugin.app, project, isIt).then(nest),
		t('view.entity.location.turnIntoSublocationCta')
	).open();
}

/** Saves the day a session was played, names its file after it and links that
 *  day's daily note. False when it isn't a date. */
export async function setSessionDate(
	plugin: LoomLoomPlugin,
	project: ProjectDef | null,
	session: EntityRecord,
	raw: string
): Promise<boolean> {
	const value = raw.trim();
	if (!isValidDateInput(value)) {
		new Notice(t('common.invalidDate', { example: todayRaw() }));
		return false;
	}
	const saved = await writeFmAt(plugin.app, session.path, (fm) => {
		setLoomKey(fm, FM.date, value);
		setLoomKey(fm, FM.dailyNote, (value !== '' ? dailyNoteLink(plugin.app, value) : null) ?? '');
	});
	if (!saved) return false;
	const file = plugin.app.vault.getFileByPath(session.path);
	if (!file || !project || value === '') return true;
	const base = managedSessionFileName(project.name, value);
	const parent = file.parent?.path ?? '';
	const newPath = normalizePath(parent === '' ? `${base}.md` : `${parent}/${base}.md`);
	if (newPath !== file.path && !plugin.app.vault.getAbstractFileByPath(newPath)) {
		await plugin.app.fileManager.renameFile(file, newPath);
	}
	return true;
}
