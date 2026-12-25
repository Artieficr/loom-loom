import { ViewStateResult } from 'obsidian';
import { CSSProperties, ReactElement, useEffect, useState } from 'react';
import {
	ENTITY_TYPES,
	EntityOrigin,
	EntityRecord,
	EntityType,
	FM,
	PC_GROUP_ICON,
	PC_GROUP_NAME,
	PC_TAG,
	VIEW_GROUP,
	entityPlural,
	pcGroupStub,
	bySeq,
	entityLabel,
} from '../types';
import { groupNameOf, serializeProjectConfig } from '../calendar';
import { projectRoleType, projectTypes, roleOf, isInvolvableType } from '../project-kind';
import { involveInFirstNote, setLoomKey, writeFmAt } from '../fm';
import { createAction } from '../project';
import { article, shortMonthNames, t } from '../i18n';
import { entityMenu } from './entity-menu';
import { LoomReactView } from './react-view';
import {
	AddButton,
	EntityChip,
	Field,
	Icon,
	IconButton,
	MoreButton,
	NameLink,
	NavRail,
	SearchField,
	SearchableSelect,
	Section,
	Toggle,
	cx,
	buildEntityLinkNames,
	buildLinkTargetLabels,
	noProjectMessage,
	openEntityLink,
	StartCue,
	TutorialSpotlight,
	TypeFilter,
} from './common';
import { TutorialStep, advanceTutorial, currentTutorialStep } from '../tutorial';
import { locationLabel, recordLabel } from '../display';
import { MarkdownField } from './markdown-field';
import type { LinkOption } from './markdown-field';
import { linkTargetOf } from '../indexer';
import { resolveProject, useIndexVersion } from './hooks';

/**
 * The virtual Group's page: the player hub, one click away from every page
 * (first rail entry + the home wheel). Mirrors the faction page layout, but
 * it is file-less — the (editable) name lives in the project's .loom config,
 * membership derives from the PC characters' own `alive`/`active` flags, and
 * the Events section lists every event/quest that touched the party: a
 * `group` snapshot on a note OR any PC (alive or not, active or not)
 * involved directly. Search covers event names and note texts; the PC-chip
 * filter narrows to notes involving every selected character (their group
 * snapshots count — a snapshot names exactly who was in the party then).
 */
export class GroupView extends LoomReactView {
	projectRoot: string | null = null;
	/** Where the page was opened from; its Back button returns there. */
	origin: EntityOrigin | null = null;

	getViewType(): string {
		return VIEW_GROUP;
	}

	protected pageTitle(): string {
		const project =
			this.projectRoot !== null ? this.plugin.indexer.getProjectByRoot(this.projectRoot) : undefined;
		return project ? groupNameOf(project.config) : PC_GROUP_NAME;
	}

	getIcon(): string {
		return PC_GROUP_ICON;
	}

	getState(): Record<string, unknown> {
		return { project: this.projectRoot, origin: this.origin };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const s = state as { project?: unknown; origin?: unknown } | null;
		if (typeof s?.project === 'string') this.projectRoot = s.project;
		// A missing origin keeps the previous one (e.g. re-clicking the rail's
		// own Group entry); a Group origin would make Back a loop — ignored.
		if (
			typeof s?.origin === 'object' &&
			s.origin !== null &&
			(s.origin as EntityOrigin).type !== VIEW_GROUP
		) {
			this.origin = s.origin as EntityOrigin;
		}
		await super.setState(state, result);
		this.renderNow();
	}

	protected renderReact(): ReactElement {
		return <GroupPage key={this.projectRoot ?? ''} view={this} projectRoot={this.projectRoot} />;
	}
}

/** One event/quest note that touched the party (mirror of LocNoteEntry). */
interface GroupNoteEntry {
	owner: EntityRecord;
	session: string | null;
	text: string;
	involved: string[];
	group: string[];
	places: string[];
}

function GroupPage({ view, projectRoot }: { view: GroupView; projectRoot: string | null }) {
	const plugin = view.plugin;
	useIndexVersion(plugin.indexer);
	const [query, setQuery] = useState('');
	/** The filter panel (behind the filter icon). */
	const [filterOpen, setFilterOpen] = useState(false);
	/** Paths of the entities the hub is filtered by (PCs or anything else). */
	const [entityFilter, setEntityFilter] = useState<readonly string[]>([]);
	/** Entity-type filter of the filter panel's own entity search. */
	const [filterType, setFilterType] = useState<EntityType | null>(null);
	/** Selected session months as "year-month" keys (multi, across years). */
	const [monthFilter, setMonthFilter] = useState<readonly string[]>([]);
	/** Year the month grid currently shows; null = latest session year. */
	const [filterYear, setFilterYear] = useState<number | null>(null);
	const project = resolveProject(plugin.indexer, projectRoot);
	// Tutorial: arriving here completes "open the Group"; its sections follow.
	const tutorialStep = currentTutorialStep(project?.config);
	useEffect(() => {
		if (project && tutorialStep === 'openGroup') advanceTutorial(plugin, project, 'openGroup');
	}, [tutorialStep, project, plugin]);
	if (!project) return <>{noProjectMessage()}</>;
	const tutLit = (step: TutorialStep) => (tutorialStep === step ? '' : undefined);
	const tutCue = (step: TutorialStep, text: string) =>
		tutorialStep === step ? (
			<StartCue key={step} inline text={text} onNext={() => advanceTutorial(plugin, project, step)} />
		) : null;

	const groupName = groupNameOf(project.config);
	const pcs = plugin.indexer
		.getAll('character', project.root)
		.filter((c) => c.loomTags.includes(PC_TAG))
		.sort((a, b) => a.name.localeCompare(b.name));
	const aliveActive = pcs.filter((c) => c.alive && c.active);
	const inactive = pcs.filter((c) => c.alive && !c.active);
	const dead = pcs.filter((c) => !c.alive);
	const pcPaths = new Set(pcs.map((c) => c.path));

	/** Writes the custom group name into the .loom config ('' = default). */
	const commitGroupName = (entered: string) => {
		const trimmed = entered.trim();
		if (trimmed === groupName) return;
		const file = plugin.app.vault.getFileByPath(project.loomPath);
		if (!file) return;
		void plugin.app.vault.process(file, () =>
			serializeProjectConfig({
				...project.config,
				groupName: trimmed === PC_GROUP_NAME ? '' : trimmed,
			})
		);
	};

	// The player hub: one entry per note carrying a group snapshot or a
	// directly involved PC, filtered by the search (event name OR note text),
	// the entity filter (every selected entity must be on the note — involved,
	// inside its group snapshot, or among its places) and the session-month
	// filter, then grouped/sorted exactly like the entity pages' Events
	// section (session groups by date, entries by loomSeq).
	const entryHasEntity = (en: GroupNoteEntry, path: string) =>
		[...en.involved, ...en.group, ...en.places].some(
			(lp) => plugin.indexer.resolve(lp, en.owner.path)?.path === path
		);
	const entrySession = (en: GroupNoteEntry): EntityRecord | null => {
		const ses = en.session !== null ? plugin.indexer.resolve(en.session, en.owner.path) : null;
		return ses && roleOf(ses.type) === 'anchor' ? ses : null;
	};
	const matchesMonths = (en: GroupNoteEntry) => {
		if (monthFilter.length === 0) return true;
		const d = entrySession(en)?.date;
		return d != null && monthFilter.includes(`${d.year}-${d.month}`);
	};
	const q = query.trim().toLowerCase();
	const allEntries: GroupNoteEntry[] = plugin.indexer
		.getAll(undefined, project.root)
		.filter((r) => roleOf(r.type) === 'beat' || r.type === 'quest')
		.flatMap((owner) =>
			owner.sessionNotes
				.map((n) => ({
					owner,
					session: n.session,
					text: n.text,
					involved: n.involved,
					group: n.group,
					places: n.places,
				}))
				.filter(
					(e) =>
						e.group.length > 0 ||
						e.involved.some((lp) => {
							const inv = plugin.indexer.resolve(lp, owner.path);
							return inv !== null && pcPaths.has(inv.path);
						})
				)
		);
	const entries = allEntries
		.filter(
			(e) =>
				q === '' || e.owner.name.toLowerCase().includes(q) || e.text.toLowerCase().includes(q)
		)
		.filter((e) => entityFilter.every((p) => entryHasEntity(e, p)))
		.filter(matchesMonths);
	const newestFirst = plugin.settings.notesNewestFirst;
	const groups = (() => {
		const map = new Map<string, { session: EntityRecord | null; entries: GroupNoteEntry[] }>();
		for (const e of entries) {
			const session = entrySession(e);
			const key = session?.path ?? 'none';
			if (!map.has(key)) map.set(key, { session, entries: [] });
			map.get(key)?.entries.push(e);
		}
		for (const g of map.values())
			g.entries.sort((a, b) => bySeq(a.owner, b.owner));
		return [...map.values()].sort((a, b) => {
			const ka = a.session?.date?.sortKey;
			const kb = b.session?.date?.sortKey;
			if (ka === undefined && kb === undefined) return 0;
			if (ka === undefined) return 1; // lore last
			if (kb === undefined) return -1;
			return newestFirst ? kb - ka : ka - kb;
		});
	})();

	const toggleNotesOrder = () => {
		plugin.settings.notesNewestFirst = !plugin.settings.notesNewestFirst;
		void plugin.saveSettings();
		plugin.indexer.refreshViews();
	};

	const toggleEntityFilter = (path: string) =>
		setEntityFilter(
			entityFilter.includes(path) ? entityFilter.filter((p) => p !== path) : [...entityFilter, path]
		);
	const toggleMonth = (key: string) =>
		setMonthFilter(
			monthFilter.includes(key) ? monthFilter.filter((m) => m !== key) : [...monthFilter, key]
		);
	// Sessions are always Gregorian; the month grid navigates the years that
	// actually hold dated sessions (falling back to the current year).
	const sessionYears = [
		...new Set(
			plugin.indexer
				.getAll(projectRoleType(project.config, 'anchor'), project.root)
				.map((s) => s.date?.year)
				.filter((y): y is number => y !== undefined)
		),
	].sort((a, b) => a - b);
	const shownYear =
		filterYear ??
		(sessionYears.length > 0 ? sessionYears[sessionYears.length - 1] : new Date().getFullYear());
	const filtersActive = entityFilter.length > 0 || monthFilter.length > 0;
	/** Non-PC entities picked in the filter search (PCs have their switches). */
	const pickedOthers = entityFilter
		.filter((p) => !pcPaths.has(p))
		.map((p) => plugin.indexer.get(p))
		.filter((r): r is EntityRecord => r !== undefined);

	// Note texts render with the shared live-preview field (read-only): links,
	// bold/italic, bullets — the same formatting the editors show.
	const linkNames: LinkOption[] = buildEntityLinkNames(plugin, project);
	const linkLabels = buildLinkTargetLabels(plugin, project);
	const openLinkFrom = (ownerPath: string) => (target: string, newTab = false) =>
		openEntityLink(plugin, view, ownerPath, target, newTab);

	const memberChip = (c: EntityRecord) => (
		<EntityChip key={c.path} plugin={plugin} record={c} onOpen={() => view.openEntity(c.path)} />
	);
	/** The party is everyone tagged PC: joining it is getting the tag. */
	const addToParty = (path: string) => {
		const character = plugin.indexer.get(path);
		if (!character) return;
		void writeFmAt(plugin.app, path, (fm) => setLoomKey(fm, FM.tags, [...character.loomTags, PC_TAG]));
	};

	/** What happened, to read here; it's written on the event's or the
	 *  session's page. */
	const entryCard = (en: GroupNoteEntry, i: number) => {
		const involved = en.involved
			.map((lp) => ({ lp, target: plugin.indexer.resolve(lp, en.owner.path) }))
			.sort(
				(a, b) =>
					(a.target ? ENTITY_TYPES.indexOf(a.target.type) : 99) -
						(b.target ? ENTITY_TYPES.indexOf(b.target.type) : 99) ||
					(a.target?.name ?? a.lp).localeCompare(b.target?.name ?? b.lp)
			);
		const places = en.places
			.map((lp) => ({ lp, target: plugin.indexer.resolve(lp, en.owner.path) }))
			.filter((p) => p.target?.type === 'location');
		const chip = ({ lp, target }: { lp: string; target: EntityRecord | null }) => (
			<EntityChip
				key={lp}
				plugin={plugin}
				record={target}
				label={target ? undefined : lp}
				onOpen={target ? () => view.openEntity(target.path) : undefined}
			/>
		);
		const menu = () => entityMenu(plugin, project, en.owner);
		return (
			<div key={en.owner.path + String(i)} className="loom-card loom-event">
				<div
					className="loom-card-head"
					onContextMenu={(e) => {
						e.preventDefault();
						menu().showAtMouseEvent(e.nativeEvent);
					}}
				>
					<NameLink text={en.owner.name} onOpen={(newTab) => view.openEntity(en.owner.path, newTab)} />
					<div className="loom-shell-spacer" />
					<MoreButton menu={menu} />
				</div>
				{en.text.trim() !== '' ? (
					<div className="loom-quiet-text">
						<MarkdownField
							app={plugin.app}
							value={en.text}
							names={linkNames}
							linkLabels={linkLabels}
							onOpenLink={openLinkFrom(en.owner.path)}
							onChange={() => undefined}
							readOnly
						/>
					</div>
				) : null}
				<dl className="loom-facts">
					<dt>{t('view.entity.events.involved')}</dt>
					<dd>
						<div className="loom-chips">
							{en.group.length > 0 ? (
								<EntityChip plugin={plugin} record={pcGroupStub(project.root, groupName)} label={groupName} />
							) : null}
							{involved.map(chip)}
						</div>
					</dd>
					{places.length > 0 ? (
						<>
							<dt>{t('view.entity.events.where')}</dt>
							<dd>
								<div className="loom-chips">{places.map(chip)}</div>
							</dd>
						</>
					) : null}
				</dl>
			</div>
		);
	};

	const beatType = projectRoleType(project.config, 'beat');
	return (
		<div className="loom-entity-row">
			<TutorialSpotlight plugin={plugin} project={project} />
			<NavRail navigator={view} project={project} active="group" tutorialPage="group" />
			<div className="loom-entity">
				<div className="loom-page">
					<div className="loom-page-head">
						{view.origin ? (
							<button
								className="clickable-icon loom-link"
								onClick={() => {
									const origin = view.origin;
									if (origin) view.navigateTo(origin.type, origin.state);
								}}
							>
								<Icon name="arrow-left" />
								{t('view.entity.common.back')}
							</button>
						) : null}
						<span
							className="loom-page-type"
							style={{ '--chip': plugin.settings.groupColor } as CSSProperties}
						>
							<Icon name={PC_GROUP_ICON} />
							{PC_GROUP_NAME}
						</span>
					</div>
					<div className="loom-page-title">
						<div className="loom-title-row">
							<textarea
								key={groupName}
								className="loom-quiet loom-title"
								rows={1}
								aria-label={t('view.entity.common.nameLabel')}
								defaultValue={groupName}
								onBlur={(e) => commitGroupName(e.target.value)}
								onKeyDown={(e) => {
									if (e.key !== 'Enter') return;
									e.preventDefault();
									e.currentTarget.blur();
								}}
							/>
						</div>
					</div>

					<div className="loom-cols">
						<aside className="loom-page-side">
							<Field
								label={t('project.createEntity.membersLabel')}
								count={aliveActive.length}
								info={pcs.length > 0 ? t('view.group.membersInfo') : undefined}
								lit={tutLit('groupMembers')}
							>
								{pcs.length === 0 ? <div className="loom-none">{t('view.group.membersInfo')}</div> : null}
								<div className="loom-chips">
									{aliveActive.map(memberChip)}
									<SearchableSelect
										quiet
										placeholder={t('view.group.addPlaceholder')}
										options={plugin.indexer
											.getAll('character', project.root)
											.filter((c) => !pcPaths.has(c.path))
											.sort((a, b) => a.name.localeCompare(b.name))
											.map((c) => ({ value: c.path, label: c.name }))}
										onPick={addToParty}
										action={createAction(plugin, 'character', project, {
											tag: PC_TAG,
											onCreated: () => undefined,
										})}
									/>
								</div>
								{tutCue('groupMembers', t('tutorial.groupMembers'))}
							</Field>
							{inactive.length > 0 ? (
								<Field label={t('view.group.inactive')} count={inactive.length}>
									<div className="loom-chips">{inactive.map(memberChip)}</div>
								</Field>
							) : null}
							{dead.length > 0 ? (
								<Field label={t('view.group.dead')} count={dead.length}>
									{dead.map((c) => {
										const death = c.deathSession !== null ? plugin.indexer.resolve(c.deathSession, c.path) : null;
										return (
											<div key={c.path} className="loom-chips">
												{memberChip(c)}
												{death && roleOf(death.type) === 'anchor' ? (
													<EntityChip
														plugin={plugin}
														record={death}
														label={recordLabel(death, project)}
														onOpen={() => view.openEntity(death.path)}
													/>
												) : null}
											</div>
										);
									})}
								</Field>
							) : null}
						</aside>

						<div className="loom-page-rest">
							<Section
								title={entityPlural('event')}
								count={entries.length}
								action={
									<>
										{/* Nobody to put on it while the party is empty. */}
										{aliveActive.length > 0 ? (
											<SearchableSelect
												quiet
												placeholder={`${t('view.list.addBeatTitle', {
													article: article(entityLabel(beatType)),
													beat: entityLabel(beatType).toLowerCase(),
												})}…`}
												options={plugin.indexer
													.getAll(beatType, project.root)
													.filter((ev) => !allEntries.some((e) => e.owner.path === ev.path))
													.sort((a, b) => a.name.localeCompare(b.name))
													.map((ev) => ({ value: ev.path, label: ev.name }))}
												onPick={(path) =>
													void writeFmAt(plugin.app, path, (fm) =>
														involveInFirstNote(fm, 'group', ...aliveActive.map((c) => `[[${linkTargetOf(c)}]]`))
													)
												}
												action={createAction(plugin, beatType, project, {
													defaultGroup: aliveActive.map((c) => linkTargetOf(c)),
													onCreated: () => undefined,
												})}
											/>
										) : null}
										{allEntries.length > 0 ? (
											<>
												<IconButton
													icon="filter"
													label={t('view.group.filterEventsAria')}
													active={filterOpen || filtersActive}
													onClick={() => setFilterOpen(!filterOpen)}
												/>
												<IconButton
													icon={newestFirst ? 'arrow-down-wide-narrow' : 'arrow-up-narrow-wide'}
													label={t(newestFirst ? 'view.entity.events.newOnTop' : 'view.entity.events.newOnBottom')}
													onClick={toggleNotesOrder}
												/>
											</>
										) : null}
									</>
								}
							>
								{allEntries.length > 0 ? (
									<SearchField placeholder={t('view.group.searchPlaceholder')} value={query} onChange={setQuery} />
								) : null}
								{filterOpen && allEntries.length > 0 ? (
									<div className="loom-card loom-group-filter">
										{pcs.length > 0 ? (
											<Field label={t('view.group.playerCharacters')}>
												<div className="loom-chips">
													{pcs.map((c) => (
														<Toggle
															key={c.path}
															label={c.name}
															on={entityFilter.includes(c.path)}
															onClick={() => toggleEntityFilter(c.path)}
														/>
													))}
												</div>
											</Field>
										) : null}
										<Field label={t('view.group.anyEntity')}>
											<div className="loom-chips">
												{pickedOthers.map((r) => (
													<EntityChip
														key={r.path}
														plugin={plugin}
														record={r}
														label={locationLabel(r, plugin)}
														onOpen={() => view.openEntity(r.path)}
														onRemove={() => toggleEntityFilter(r.path)}
														removeLabel={t('view.group.removeFromFilter')}
													/>
												))}
												<div className="loom-sec-add">
													<SearchableSelect
														placeholder={t('view.group.filterByEntityPlaceholder')}
														options={plugin.indexer
															.getAll(undefined, project.root)
															.filter((r) => isInvolvableType(r.type))
															.filter((r) => filterType === null || r.type === filterType)
															.filter((r) => !entityFilter.includes(r.path))
															.sort((a, b) => a.name.localeCompare(b.name))
															.map((r) => ({ value: r.path, label: locationLabel(r, plugin) }))}
														onPick={(path) => toggleEntityFilter(path)}
													/>
													<TypeFilter
														types={projectTypes(project.config).filter(isInvolvableType)}
														current={filterType}
														among={plugin.indexer.getAll(undefined, project.root).length}
														onPick={setFilterType}
													/>
												</div>
											</div>
										</Field>
										<Field label={t('view.group.sessionMonths')}>
											<div className="loom-group-year">
												<IconButton
													icon="chevron-left"
													label={t('view.group.previousYear')}
													onClick={() => setFilterYear(shownYear - 1)}
												/>
												<span className="loom-group-year-label">{shownYear}</span>
												<IconButton
													icon="chevron-right"
													label={t('view.group.nextYear')}
													onClick={() => setFilterYear(shownYear + 1)}
												/>
											</div>
											<div className="loom-month-grid">
												{shortMonthNames().map((label, m) => {
													const key = `${shownYear}-${m + 1}`;
													const on = monthFilter.includes(key);
													return (
														<button
															key={key}
															className={cx('clickable-icon loom-toggle loom-month', on && 'is-on')}
															aria-pressed={on}
															onClick={() => toggleMonth(key)}
														>
															{label}
														</button>
													);
												})}
											</div>
										</Field>
										{filtersActive ? (
											<AddButton
												icon="rotate-ccw"
												label={t('view.group.resetFilters')}
												onClick={() => {
													setEntityFilter([]);
													setMonthFilter([]);
													setFilterType(null);
													setFilterYear(null);
												}}
											/>
										) : null}
									</div>
								) : null}
								{groups.length > 0 ? (
									<div className="loom-thread" style={{ '--thread': plugin.settings.groupColor } as CSSProperties}>
										{groups.map((g) => (
											<div key={g.session?.path ?? 'none'} className="loom-thread-knot">
												<div className="loom-thread-head">
													{g.session ? (
														<EntityChip
															plugin={plugin}
															record={g.session}
															label={recordLabel(g.session, project)}
															onOpen={() => g.session && view.openEntity(g.session.path)}
														/>
													) : (
														<span className="loom-none">{t('view.entity.events.noSession')}</span>
													)}
												</div>
												<div className="loom-thread-items">{g.entries.map(entryCard)}</div>
											</div>
										))}
									</div>
								) : (
									<div className="loom-none">
										{t(allEntries.length > 0 ? 'common.noMatches' : 'view.group.noEvents')}
									</div>
								)}
							</Section>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
