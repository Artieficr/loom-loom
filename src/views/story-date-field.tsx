import { Menu, Modal, Notice, Setting, setTooltip } from 'obsidian';
import { useEffect, useRef, useState } from 'react';
import { Root, createRoot } from 'react-dom/client';
import type LoomLoomPlugin from '../main';
import { DATE_FORMATS, DateFormat, formatLoomDate, parseLoomDate, parseProjectConfig, serializeProjectConfig } from '../calendar';
import { placeOf, storyCalendar } from '../columns';
import { clearFmKeys, setLoomKey, writeFmAt } from '../fm';
import { recordLabel } from '../display';
import { activeLocale, t, tn } from '../i18n';
import type { ProjectDef } from '../indexer';
import { projectTypes } from '../project-kind';
import { dateKey, dateSpot, hasCalendar, storeSpot, suggestDates } from '../story-date';
import { EntityRecord, FM } from '../types';
import { editVaultFile } from '../write-queue';
import { AddButton, Icon, SuggestInput } from './common';

/** The most suggestions listed while a date is typed. */
const MAX_SUGGESTIONS = 8;

/** The project's notes that carry a story date, by `dateKey`. */
function notesByDate(plugin: LoomLoomPlugin, project: ProjectDef): Map<string, EntityRecord[]> {
	const byDate = new Map<string, EntityRecord[]>();
	for (const r of plugin.indexer.getAll(undefined, project.root)) {
		if (r.storyDate === '') continue;
		const key = dateKey(r.storyDate);
		byDate.set(key, [...(byDate.get(key) ?? []), r]);
	}
	return byDate;
}

/** Writes a story date ('' = none) and a hand-picked place (null = none) to
 *  notes. Views show it at once, ahead of the files. */
export async function writeStoryDate(
	plugin: LoomLoomPlugin,
	records: readonly EntityRecord[],
	storyDate: string,
	storyPos: number | null
): Promise<void> {
	for (const r of records) plugin.indexer.patchRecord(r.path, { storyDate, storyPos });
	try {
		for (const r of records) {
			await writeFmAt(plugin.app, r.path, (fm) => {
				if (storyDate === '') clearFmKeys(fm, FM.storyDate);
				else setLoomKey(fm, FM.storyDate, storyDate);
				if (storyPos === null) clearFmKeys(fm, FM.storyPos);
				else setLoomKey(fm, FM.storyPos, storyPos);
			});
		}
	} catch (e) {
		console.error('Loom Loom: could not save a date', e);
		new Notice(t('storyDate.saveFailed'));
	}
}

/**
 * Dates `records` as typed ('' takes the date away). They join notes that
 * already have this date, wherever those were placed. A date Loom can't read
 * keeps the place the notes had; one it can read sorts itself.
 */
export async function setStoryDate(
	plugin: LoomLoomPlugin,
	project: ProjectDef,
	records: readonly EntityRecord[],
	typed: string
): Promise<void> {
	const text = typed.trim().replace(/\s+/g, ' ');
	if (text === '' || records.length === 0) return writeStoryDate(plugin, records, '', null);
	const paths = new Set(records.map((r) => r.path));
	const same = (notesByDate(plugin, project).get(dateKey(text)) ?? []).filter((r) => !paths.has(r.path));
	const cal = storyCalendar(plugin.indexer, project);
	let pos = same.find((r) => r.storyPos !== null)?.storyPos ?? null;
	if (pos === null && same.length === 0 && !dateSpot(text, cal)) {
		const spot = placeOf(records, cal);
		if (spot) pos = storeSpot(spot, cal);
	}
	return writeStoryDate(plugin, records, same[0]?.storyDate ?? text, pos);
}

/** A record's date as its chip and list row show it; '' = none. */
export function storyDateLabel(record: EntityRecord): string {
	if (record.storyDate !== '' || record.storyPos === null) return record.storyDate;
	return record.storyPos === 0 ? t('storyDate.now') : t('storyDate.placedByHand');
}

/** The menu item that gives `record` a story date, or changes it. A session
 *  also has the day it was played, so there it says which date it means. */
export function addStoryDateItem(menu: Menu, plugin: LoomLoomPlugin, project: ProjectDef, record: EntityRecord): void {
	const set = storyDateLabel(record) !== '';
	const inWorld = record.type === 'session';
	menu.addItem((i) =>
		i
			.setTitle(
				inWorld
					? t(set ? 'storyDate.menuChangeInWorld' : 'storyDate.menuAddInWorld')
					: t(set ? 'storyDate.menuChange' : 'storyDate.menuAdd')
			)
			.setIcon(inWorld ? 'globe' : 'calendar')
			.onClick(() => openStoryDate(plugin, project, [record]))
	);
}

/** Asks when `records`, which share a date, happen. */
export function openStoryDate(plugin: LoomLoomPlugin, project: ProjectDef, records: readonly EntityRecord[]): void {
	new StoryDateModal(plugin, project, {
		title:
			records.length === 1
				? t('storyDate.modalTitle', { name: recordLabel(records[0], project) })
				: t('storyDate.modalTitleMany', { count: records.length }),
		initial: records[0].storyDate,
		onSubmit: (text) => void setStoryDate(plugin, project, records, text),
	}).open();
}

/** Free text with suggestions: what's typed is always kept as it is. */
function StoryDateInput({
	plugin,
	project,
	value,
	onChange,
	onPick,
	onBlur,
	onEnter,
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	value: string;
	onChange: (text: string) => void;
	onPick: (text: string) => void;
	onBlur?: () => void;
	onEnter?: () => void;
}) {
	const cal = storyCalendar(plugin.indexer, project);
	const byDate = notesByDate(plugin, project);
	const used = [...byDate.values()].sort((a, b) => b.length - a.length).map(([r]) => r.storyDate);
	const found = suggestDates(value, cal, used, activeLocale()).slice(0, MAX_SUGGESTIONS);
	return (
		<SuggestInput
			className="loom-date-input"
			placeholder={t('storyDate.placeholder')}
			value={value}
			freeText
			autoFocus
			options={found.map((s) => s.text)}
			hints={found.map((s) =>
				s.kind === 'used'
					? tn('storyDate.used', byDate.get(dateKey(s.text))?.length ?? 1)
					: t(`storyDate.hint.${s.kind}`)
			)}
			completes={found[0]?.completes}
			onChange={onChange}
			onPick={onPick}
			onBlur={onBlur}
			onEnter={onEnter}
			action={
				hasCalendar(project.config.calendar)
					? undefined
					: { label: t('storyDate.setUpCalendar'), onPick: () => new CalendarModal(plugin, project).open(), last: true }
			}
		/>
	);
}

/** A page header's story date: a quiet offer to add one, then a chip. */
export function StoryDateChip({
	plugin,
	project,
	record,
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	record: EntityRecord;
}) {
	/** The text being typed; null while not editing. */
	const [draft, setDraft] = useState<string | null>(null);
	/** Leaving the field and picking a suggestion both save: once is enough. */
	const saved = useRef(false);
	const chipRef = useRef<HTMLSpanElement>(null);
	const label = storyDateLabel(record);
	const place =
		label === ''
			? null
			: placeOf(notesByDate(plugin, project).get(dateKey(record.storyDate)) ?? [record], storyCalendar(plugin.indexer, project));
	const unplaced = label !== '' && place === null;
	useEffect(() => {
		if (chipRef.current) setTooltip(chipRef.current, unplaced ? t('storyDate.unplaced') : '');
	}, [unplaced, draft, label]);

	const edit = () => {
		saved.current = false;
		setDraft(record.storyDate);
	};
	const save = (text: string) => {
		if (saved.current) return;
		saved.current = true;
		setDraft(null);
		if (text.trim() !== record.storyDate) void setStoryDate(plugin, project, [record], text);
	};

	if (draft !== null) {
		return (
			<div
				onKeyDown={(e) => {
					if (e.key === 'Escape') save(record.storyDate);
				}}
			>
				<StoryDateInput
					plugin={plugin}
					project={project}
					value={draft}
					onChange={setDraft}
					onPick={save}
					onBlur={() => save(draft)}
				/>
			</div>
		);
	}
	if (label === '') {
		return (
			<AddButton
				icon="calendar-plus"
				label={t(record.type === 'session' ? 'storyDate.addInWorld' : 'storyDate.add')}
				onClick={edit}
			/>
		);
	}
	return (
		<span className="loom-chip" ref={chipRef}>
			<button className="clickable-icon loom-chip-name" onClick={edit}>
				<Icon name="calendar" />
				<span className="loom-chip-text">{label}</span>
			</button>
			<button
				className="clickable-icon loom-chip-remove"
				aria-label={t('storyDate.remove')}
				onClick={() => void writeStoryDate(plugin, [record], '', null)}
			>
				<Icon name="x" />
			</button>
		</span>
	);
}

/** Asks for a story date away from a page header: a list row's menu, a date on
 *  the World timeline. */
class StoryDateModal extends Modal {
	private root: Root | null = null;

	constructor(
		private plugin: LoomLoomPlugin,
		private project: ProjectDef,
		private opts: { title: string; initial: string; onSubmit: (text: string) => void }
	) {
		super(plugin.app);
	}

	onOpen(): void {
		// Its height follows the suggestions; anchored to the top, it stays put.
		this.containerEl.addClass('loom-modal-top');
		this.setTitle(this.opts.title);
		this.root = createRoot(this.contentEl.createDiv());
		this.root.render(
			<StoryDateForm
				plugin={this.plugin}
				project={this.project}
				initial={this.opts.initial}
				onSubmit={(text) => {
					this.close();
					this.opts.onSubmit(text);
				}}
			/>
		);
	}

	onClose(): void {
		this.root?.unmount();
		this.contentEl.empty();
	}
}

function StoryDateForm({
	plugin,
	project,
	initial,
	onSubmit,
}: {
	plugin: LoomLoomPlugin;
	project: ProjectDef;
	initial: string;
	onSubmit: (text: string) => void;
}) {
	const [text, setText] = useState(initial);
	return (
		<div className="loom-date-form">
			<StoryDateInput
				plugin={plugin}
				project={project}
				value={text}
				onChange={setText}
				onPick={onSubmit}
				onEnter={() => onSubmit(text)}
			/>
			<button className="mod-cta" onClick={() => onSubmit(text)}>
				{t('project.common.save')}
			</button>
		</div>
	);
}

/** The project's optional calendar, and how its session dates are written. */
export class CalendarModal extends Modal {
	constructor(
		private plugin: LoomLoomPlugin,
		private project: ProjectDef
	) {
		super(plugin.app);
	}

	onOpen(): void {
		const { contentEl, project } = this;
		const { config } = project;
		let { dateFormat } = config;
		let { present } = config.calendar;
		let months = config.calendar.months.join('\n');
		let eras = config.calendar.eras.join('\n');
		this.setTitle(t('calendar.title'));
		contentEl.createEl('p', { cls: 'setting-item-description', text: t('calendar.intro') });

		new Setting(contentEl)
			.setName(t('calendar.present'))
			.setDesc(t('calendar.presentDesc'))
			.addText((text) =>
				text
					.setPlaceholder(storyCalendar(this.plugin.indexer, project).present || t('calendar.presentPlaceholder'))
					.setValue(present)
					.onChange((v) => (present = v.trim()))
			);
		const names = (name: string, desc: string, value: string, onChange: (v: string) => void) =>
			new Setting(contentEl)
				.setClass('loom-modal-wide')
				.setName(name)
				.setDesc(desc)
				.addTextArea((area) => area.setValue(value).onChange(onChange));
		names(t('calendar.months'), t('calendar.monthsDesc'), months, (v) => (months = v));
		names(t('calendar.eras'), t('calendar.erasDesc'), eras, (v) => (eras = v));

		if (projectTypes(config).includes('session')) {
			const sample = parseLoomDate('2003-03-04');
			const labels = DATE_FORMATS.map((f) => (sample ? formatLoomDate(sample, { ...config, dateFormat: f }) : f));
			new Setting(contentEl)
				.setName(t('calendar.sessionDates'))
				.setDesc(t('calendar.sessionDatesDesc'))
				.addDropdown((dd) => {
					DATE_FORMATS.forEach((f, i) => void dd.addOption(f, labels[i]));
					dd.setValue(dateFormat).onChange((v) => (dateFormat = v as DateFormat));
					dd.selectEl.setCssProps({ width: `${Math.max(...labels.map((l) => l.length)) + 6}ch` });
				});
		}

		const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText(t('project.common.save'))
				.setCta()
				.onClick(() => {
					this.close();
					const calendar = { present, months: lines(months), eras: lines(eras) };
					void editVaultFile(
						this.app,
						project.loomPath,
						(text) => serializeProjectConfig({ ...parseProjectConfig(text), calendar, dateFormat }),
						'project calendar',
						() => new Notice(t('calendar.saveFailed'))
					);
				})
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
