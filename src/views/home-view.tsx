import type { TFile } from 'obsidian';
import { CSSProperties, Fragment, ReactElement } from 'react';
import {
	type EntityRecord,
	type EntityType,
	LOOM_EXTENSION,
	VIEW_GRAPH,
	VIEW_HOME,
	VIEW_PROJECTS,
	entityLabel,
	newEntityTitle,
} from '../types';
import { CreateEntityModal, createMenu } from '../project';
import { projectRoleType } from '../project-kind';
import { locationLabel, recordLabel } from '../display';
import { LoomFileReactView } from './react-view';
import { projectMenu } from './projects-view';
import {
	AddButton,
	EntityChip,
	Icon,
	IconButton,
	MoreButton,
	NavRail,
	SearchableSelect,
	StartCue,
	TutorialSpotlight,
	projectPlaces,
	showUnder,
	tutorialCueText,
} from './common';
import { currentTutorialStep, tutorialRouteKey } from '../tutorial';
import { useIndexVersion, useVaultFileText } from './hooks';
import { mapPageCount, mapsFilePath } from './map-view';
import { t } from '../i18n';
import type LoomLoomPlugin from '../main';

/**
 * Project home: a FileView over the project's .loom file, so every project
 * has a visible entry point in the file explorer (like .canvas/.base files)
 * and multiple projects can coexist in one vault.
 */
export class HomeView extends LoomFileReactView {
	getViewType(): string {
		return VIEW_HOME;
	}

	protected pageTitle(): string {
		return this.file?.basename ?? 'Loom Loom';
	}

	getIcon(): string {
		return 'home';
	}

	canAcceptExtension(extension: string): boolean {
		return extension === LOOM_EXTENSION;
	}

	protected renderReact(): ReactElement {
		return <Home view={this} />;
	}
}

/** How many of the notes last worked on Home offers. */
const RECENT = 6;

/** The radius of the wheel's middle circle and of the ones around it, in hundredths
 *  of its width. They grow under the pointer by as much as styles.css says. */
const SPOOL = 17;
const CARD = 11;
/** How far round an edge from the nearest point a thread is tied, in radians. */
const TIED_AT = 0.38;

/** The thread to a circle around the wheel, from edge to edge. It's tied to the same
 *  point of an edge whatever the circle's size, so it moves along with one that grows. */
function thread(x: number, y: number, spool: number, card: number): string {
	/** A point so far out towards the circle, and so far beside that line. */
	const at = (out: number, beside: number) =>
		`${(x * out - y * beside).toFixed(2)} ${(y * out + x * beside).toFixed(2)}`;
	const [cos, sin] = [Math.cos(TIED_AT), Math.sin(TIED_AT)];
	return `M${at(spool * cos, spool * sin)}Q${at(23, 7)} ${at(39 - card * cos, card * sin)}`;
}

/**
 * The project's map-page count for the wheel's Maps entry. Maps live in a JSON
 * file, not in the entity index, so this reads that file directly and re-reads it
 * whenever it changes — the index version never moves for a maps edit.
 */
function useMapPageCount(plugin: LoomLoomPlugin, project: { root: string; name: string } | undefined): number {
	return mapPageCount(useVaultFileText(plugin.app, project ? mapsFilePath(project) : null));
}

function Home({ view }: { view: HomeView }) {
	const plugin = view.plugin;
	useIndexVersion(plugin.indexer);

	const loomPath = view.file?.path;
	const project = loomPath ? plugin.indexer.getProjectByLoomPath(loomPath) : undefined;
	// Before the early return — hooks can't live behind a condition.
	const mapCount = useMapPageCount(plugin, project);
	if (!project) {
		return <div className="loom-empty">{t('view.home.loadingProject')}</div>;
	}

	// The tutorial goes on through the satellite leading to its step.
	const tutorialStep = currentTutorialStep(project.config);
	const tutorialSatellite = tutorialStep ? tutorialRouteKey(tutorialStep, project.config) : null;

	const records = plugin.indexer.getAll(undefined, project.root);
	const open = (path: string) => view.openEntity(path);
	const label = (r: EntityRecord) => (r.type === 'location' ? locationLabel(r, plugin) : recordLabel(r, project));
	const recent = [...records].sort((a, b) => b.modified - a.modified).slice(0, RECENT);

	/** How much each place holds, shown once there's something. A project has one
	 *  script or book, so a "1" on it would say nothing. */
	const countOf = (key: string): number => {
		if (key === 'script' || key === 'book') return 0;
		if (key === 'maps') return mapCount;
		if (key === 'group') return plugin.indexer.getGroupMembers(project.root).length;
		return records.filter((r) => r.type === key).length;
	};
	// The wheel's satellites, clockwise from 12 o'clock.
	const { story, world } = projectPlaces(view, project);
	const satellites = [...story, ...world].map((place, i, all) => {
		const angle = ((-90 + (360 / all.length) * i) * Math.PI) / 180;
		return { ...place, x: Math.cos(angle), y: Math.sin(angle), count: countOf(place.key) };
	});

	const opened = { onCreated: (file: TFile) => view.openEntity(file.path) };
	const create = (type: EntityType) => new CreateEntityModal(plugin, type, project, opened).open();
	/** What a new project usually starts with: a player with the session just
	 *  played, the others with something to happen. */
	const first = projectRoleType(project.config, project.config.kind === 'player' ? 'anchor' : 'beat');

	// Loom button colors: "original" carries no inline colors — CSS supplies
	// the plum/cream pair and flips it with the app theme (body.theme-dark),
	// live. Custom pins the user's own pair.
	const loomCustom = plugin.settings.loomButtonStyle === 'custom';

	return (
		<div className="loom-shell-row">
		<TutorialSpotlight project={project} />
		{/* The wheel is Home's way around, so the rail holds only Quick Notes. */}
		<NavRail navigator={view} project={project} minimal tutorialPage="home" />
		<div className="loom-home">
			<button className="clickable-icon loom-link loom-home-up" onClick={() => view.navigateTo(VIEW_PROJECTS)}>
				<Icon name="arrow-left" />
				{t('view.home.allProjects')}
			</button>
			<div className="loom-home-head">
				<h2 className="loom-home-title">{project.name}</h2>
				<MoreButton menu={() => projectMenu(plugin, project)} />
			</div>
			{records.length > 0 ? (
				<>
					<div className="loom-home-find">
						<SearchableSelect
							search
							placeholder={t('view.home.find')}
							options={records
								.map((r) => ({ value: r.path, label: label(r), hint: entityLabel(r.type) }))
								.sort((x, y) => x.label.localeCompare(y.label))}
							onPick={open}
						/>
						<IconButton
							icon="plus"
							label={t('view.graph.newHint')}
							name={t('view.graph.newName')}
							onClick={(e) => showUnder(createMenu(plugin, project, opened), e.currentTarget)}
						/>
					</div>
					<div className="loom-home-recent">
						<h3 className="loom-field-label">{t('view.home.recent')}</h3>
						<div className="loom-chips">
							{recent.map((r) => (
								<EntityChip key={r.path} plugin={plugin} record={r} label={label(r)} onOpen={() => open(r.path)} />
							))}
						</div>
					</div>
				</>
			) : (
				<>
					<p className="loom-home-start">{t('view.home.start')}</p>
					<div className="loom-empty-actions">
						<button className="mod-cta" onClick={() => create(first)}>
							{newEntityTitle(first)}
						</button>
						<AddButton label={newEntityTitle('character')} onClick={() => create('character')} />
						<AddButton label={newEntityTitle('location')} onClick={() => create('location')} />
					</div>
				</>
			)}
			<div className="loom-home-space">
				<div className="loom-home-wheel">
					<button
						className={
							loomCustom
								? 'loom-wheel-btn loom-wheel-center'
								: 'loom-wheel-btn loom-wheel-center loom-wheel-center-original'
						}
						style={
							loomCustom
								? ({
										'--wheel-center-bg': plugin.settings.loomButtonBg,
										'--wheel-center-icon': plugin.settings.loomButtonIcon,
									} as CSSProperties)
								: undefined
						}
						onClick={() => view.navigateTo(VIEW_GRAPH, { project: project.root })}
						data-tutorial-target={tutorialSatellite === 'graph' ? '' : undefined}
					>
						<Icon name="spool" />
						<span className="loom-wheel-btn-label">{t('common.loomGraph')}</span>
						<span className="loom-wheel-btn-count">{t('view.home.loomHint')}</span>
					</button>
					{tutorialSatellite === 'graph' ? (
						<div className="loom-wheel-cue loom-wheel-cue-center">
							<StartCue inline text={tutorialCueText(tutorialStep)} />
						</div>
					) : null}
					{satellites.map((s) => {
						const style = {
							'--wheel-x': s.x.toFixed(4),
							'--wheel-y': s.y.toFixed(4),
							'--wheel-color': s.color,
							'--thread-card-grown': `path("${thread(s.x, s.y, SPOOL, CARD * 1.18)}")`,
							'--thread-spool-grown': `path("${thread(s.x, s.y, SPOOL * 1.12, CARD)}")`,
						} as CSSProperties;
						const lit = s.key === tutorialSatellite;
						return (
							<Fragment key={s.key}>
								<button
									className="loom-wheel-btn loom-wheel-card"
									style={style}
									onClick={s.open}
									data-tutorial-target={lit ? '' : undefined}
								>
									<Icon name={s.icon} />
									<span className="loom-wheel-btn-label">{s.label}</span>
									{s.count ? <span className="loom-wheel-btn-count">{s.count}</span> : null}
								</button>
								<svg className="loom-wheel-thread" style={style} viewBox="-50 -50 100 100" aria-hidden="true">
									<path d={thread(s.x, s.y, SPOOL, CARD)} />
								</svg>
								{lit ? (
									<div className="loom-wheel-cue" style={style}>
										<StartCue side="left" text={tutorialCueText(tutorialStep)} />
									</div>
								) : null}
							</Fragment>
						);
					})}
				</div>
			</div>
		</div>
		</div>
	);
}
