import { Menu, Notice, TFolder, WorkspaceLeaf } from 'obsidian';
import { ReactElement, useReducer } from 'react';
import { VIEW_PROJECTS } from '../types';
import {
	PROJECT_FORMS,
	PROJECT_FORM_META,
	PROJECT_KINDS,
	PROJECT_KIND_META,
	ProjectForm,
	ProjectKind,
	features,
	projectFormDescription,
	projectFormLabel,
	projectKindLabel,
} from '../project-kind';
import { ConfirmModal, SetupProjectModal, TextInputModal, moment, scriptLanguageName, setScriptLanguage, trash } from '../project';
import { CalendarModal } from './story-date-field';
import { SCRIPT_LANGUAGES } from '../fountain';
import { projectFileName } from '../naming';
import { SnapshotsModal } from '../snapshots';
import { TutorialPickModal } from '../tutorial-project';
import type { ProjectDef } from '../indexer';
import type LoomLoomPlugin from '../main';
import { t, tn } from '../i18n';
import { LoomReactView } from './react-view';
import { AddButton, Grip, Icon, MoreButton, NameLink, Section, moveItem, systemOpen, wantsNewTab } from './common';
import { useIndexVersion } from './hooks';

/**
 * Loom Loom's own project manager: every project grouped by kind, collapsible
 * groups, drag-to-reorder within a group. Opened as a main-area tab from the
 * ribbon, and optionally kept as a left-sidebar tab (settings →
 * `projectsSidebarTab`, applied by `LoomLoomPlugin.applyProjectsSidebarTab`).
 */
export class ProjectsView extends LoomReactView {
	getViewType(): string {
		return VIEW_PROJECTS;
	}

	protected pageTitle(): string {
		return t('view.projects.title');
	}

	getIcon(): string {
		return 'spool';
	}

	/** Where a clicked project opens. As a main-area tab this replaces itself
	 *  (Back returns here) or opens a new tab. In a sidebar it must never open
	 *  in place: `getLeaf(false)` reuses the active leaf whenever it can navigate,
	 *  and this view can, so a sidebar click goes to the most recent main-area
	 *  tab instead — what the file explorer does. */
	targetLeaf(newTab: boolean): WorkspaceLeaf {
		const { workspace } = this.app;
		if (newTab) return workspace.getLeaf('tab');
		if (this.leaf.getRoot() !== workspace.leftSplit && this.leaf.getRoot() !== workspace.rightSplit) {
			return workspace.getLeaf(false);
		}
		const recent = workspace.getMostRecentLeaf(workspace.rootSplit);
		return recent && !recent.getViewState().pinned ? recent : workspace.getLeaf('tab');
	}

	protected renderReact(): ReactElement {
		return <ProjectManager view={this} />;
	}
}

/** `settings.projectOrder` first, then anything not in it yet, by name. */
function sortedProjects(projects: ProjectDef[], order: string[]): ProjectDef[] {
	const rank = (p: ProjectDef) => {
		const i = order.indexOf(p.root);
		return i === -1 ? Infinity : i;
	};
	return [...projects].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** What can be done with a project: its row's menu here, and the "⋯" of its
 *  Home page. */
export function projectMenu(plugin: LoomLoomPlugin, project: ProjectDef): Menu {
	const menu = new Menu();
	const row = (title: string, icon: string, onClick: () => void) =>
		menu.addItem((item) => item.setTitle(title).setIcon(icon).onClick(onClick));
	row(t('view.list.rename'), 'pencil', () =>
		new TextInputModal(plugin.app, {
			title: t('view.list.renameTitle', { name: project.name }),
			desc: t('view.projects.renameDetail'),
			initial: project.name,
			cta: t('view.list.rename'),
			onSubmit: (name) => void plugin.renameProject(project, projectFileName(name)),
		}).open()
	);
	row(t('calendar.menu'), 'calendar', () => new CalendarModal(plugin, project).open());
	row(t('view.projects.snapshots'), 'history', () => new SnapshotsModal(plugin, project).open());
	row(t('common.showInSystemExplorer'), 'arrow-up-right', () => systemOpen(plugin.app, 'showInFolder', project.root));
	if (features(project.config).script) {
		menu.addSeparator();
		for (const lang of SCRIPT_LANGUAGES) {
			menu.addItem((item) =>
				item
					.setTitle(t('view.projects.scriptLanguage', { language: scriptLanguageName(lang) }))
					.setChecked(project.config.scriptLanguage === lang)
					.onClick(() => void setScriptLanguage(plugin, project, lang))
			);
		}
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(t('view.projects.delete'))
			.setIcon('trash-2')
			.setWarning(true)
			.onClick(() => confirmDelete(plugin, project))
	);
	return menu;
}

/** Moves the whole project folder to the trash (recoverable from there), with
 *  the outside-delete window held off — this delete is the user's own. */
function confirmDelete(plugin: LoomLoomPlugin, project: ProjectDef): void {
	new ConfirmModal(
		plugin.app,
		t('view.projects.deleteTitle'),
		t('view.projects.deleteDetail', { name: project.name }),
		async () => {
			const folder = plugin.app.vault.getAbstractFileByPath(project.root);
			// A project straight in the vault has no folder of its own to delete.
			if (!(folder instanceof TFolder)) {
				new Notice(t('view.projects.deleteFailed'));
				return;
			}
			plugin.deletePromptPause++;
			try {
				await trash(plugin.app, folder);
			} catch (err) {
				console.error('Loom Loom: failed to delete project', err);
				new Notice(t('view.projects.deleteFailed'));
				return;
			} finally {
				plugin.deletePromptPause--;
			}
			plugin.settings.projectOrder = plugin.settings.projectOrder.filter((r) => r !== project.root);
			await plugin.saveSettings();
		},
		t('project.common.delete')
	).open();
}

/** A project-manager group: one per kind, plus the tutorial projects. */
type ProjectGroup = ProjectKind | 'tutorial';
const PROJECT_GROUPS: readonly ProjectGroup[] = [...PROJECT_KINDS, 'tutorial'];
const groupOf = (project: ProjectDef): ProjectGroup => (project.config.tutorialProject ? 'tutorial' : project.config.kind);

function ProjectManager({ view }: { view: ProjectsView }) {
	const plugin = view.plugin;
	useIndexVersion(plugin.indexer);
	const settings = plugin.settings;
	// Settings are mutated in place; this just re-renders after a write.
	const [, redraw] = useReducer((n: number) => n + 1, 0);

	const all = sortedProjects(plugin.indexer.getProjects(), settings.projectOrder);
	const groups = PROJECT_GROUPS.map((group) => ({ group, projects: all.filter((p) => groupOf(p) === group) })).filter(
		(g) => g.projects.length > 0
	);

	const save = () => {
		void plugin.saveSettings();
		redraw();
	};
	const toggle = (group: ProjectGroup) => {
		const collapsed = settings.collapsedProjectKinds;
		settings.collapsedProjectKinds = collapsed.includes(group)
			? collapsed.filter((g) => g !== group)
			: [...collapsed, group];
		save();
	};
	/** Written whole from what's there, so roots of deleted projects drop out. */
	const reorder = (group: ProjectGroup, from: number, to: number) => {
		settings.projectOrder = groups.flatMap((g) =>
			(g.group === group ? moveItem(g.projects, from, to) : g.projects).map((p) => p.root)
		);
		save();
	};
	const newProject = (form?: ProjectForm) => new SetupProjectModal(plugin, form).open();
	const open = (project: ProjectDef, newTab: boolean) => {
		const file = plugin.app.vault.getFileByPath(project.loomPath);
		if (file) void view.targetLeaf(newTab).openFile(file, { active: true });
	};
	/** How much it holds, and when it was last worked on. */
	const about = (project: ProjectDef): string => {
		const records = plugin.indexer.getAll(undefined, project.root);
		const count = tn('view.projects.noteCount', records.length);
		return records.length === 0 ? count : `${count} · ${moment(Math.max(...records.map((r) => r.modified))).fromNow()}`;
	};

	return (
		<div
			className="loom-pm"
			onContextMenu={(e) => {
				e.preventDefault();
				new Menu()
					.addItem((item) => item.setTitle(t('view.projects.newProject')).setIcon('plus').onClick(() => newProject()))
					.showAtMouseEvent(e.nativeEvent);
			}}
		>
			<div className="loom-pm-header">
				<h2>{t('view.projects.title')}</h2>
				{groups.length > 0 ? (
					<button className="mod-cta" aria-label={t('view.projects.newProject')} onClick={() => newProject()}>
						<Icon name="plus" />
						<span>{t('view.projects.newProject')}</span>
					</button>
				) : null}
			</div>
			{groups.length === 0 ? (
				<>
					<p>{t('view.projects.empty')}</p>
					<div className="loom-choices">
						{PROJECT_FORMS.map((form) => (
							<button key={form} className="clickable-icon loom-choice" onClick={() => newProject(form)}>
								<Icon name={PROJECT_FORM_META[form].icon} />
								<span className="loom-choice-name">{projectFormLabel(form)}</span>
								<span className="loom-choice-desc">{projectFormDescription(form)}</span>
							</button>
						))}
					</div>
					<AddButton
						icon="graduation-cap"
						label={t('command.startTutorial')}
						onClick={() => new TutorialPickModal(plugin).open()}
					/>
				</>
			) : null}
			{groups.map(({ group, projects }) => (
				<Section
					key={group}
					title={
						<>
							<Icon name={group === 'tutorial' ? 'graduation-cap' : PROJECT_KIND_META[group].icon} />
							{group === 'tutorial' ? t('view.projects.tutorials') : projectKindLabel(group)}
						</>
					}
					count={projects.length}
					open={!settings.collapsedProjectKinds.includes(group)}
					onToggle={() => toggle(group)}
				>
					<div className="loom-list">
						{projects.map((project) => (
							<div
								key={project.root}
								className="loom-row"
								data-seq-row=""
								onClick={(e) => open(project, wantsNewTab(e))}
								onAuxClick={(e) => {
									if (e.button === 1) open(project, true);
								}}
								onContextMenu={(e) => {
									e.preventDefault();
									// Not the page's own "New project" menu.
									e.stopPropagation();
									projectMenu(plugin, project).showAtMouseEvent(e.nativeEvent);
								}}
							>
								<div className="loom-row-main">
									<Grip onMove={(from, to) => reorder(group, from, to)} />
									<NameLink className="loom-row-name" text={project.name} onOpen={(newTab) => open(project, newTab)} />
								</div>
								<div className="loom-row-rest">
									<span className="loom-row-desc">{about(project)}</span>
								</div>
								<MoreButton menu={() => projectMenu(plugin, project)} />
							</div>
						))}
					</div>
				</Section>
			))}
		</div>
	);
}
