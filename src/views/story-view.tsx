import { MarkdownRenderer, Notice, ViewStateResult } from 'obsidian';
import { ReactElement, useEffect, useMemo, useRef, useState } from 'react';
import { linkNames, plainText, recordLabel } from '../display';
import { t } from '../i18n';
import { projectFileName } from '../naming';
import { printHtml } from '../pdf';
import { features } from '../project-kind';
import { type StoryPart, storySoFar } from '../story';
import { EntityRecord, STORY_ICON, VIEW_LIST, VIEW_STORY, storyLabel } from '../types';
import { copyText } from './clipboard';
import {
	AddButton,
	EmptyPage,
	IconButton,
	NameLink,
	Toggle,
	ViewShell,
	buildLinkTargetLabels,
	noProjectMessage,
	openEntityLink,
	saveExport,
	scrollIntoContainer,
} from './common';
import { FindBox, useFieldFind } from './find';
import { PerProject, resolveProject, useIndexVersion, usePersistedChoice } from './hooks';
import { MarkdownField } from './markdown-field';
import { LoomReactView } from './react-view';
import { PanelRow, WriterPanel, WriterPanelToggles, type WriterPanelKind } from './writer-panel';

/**
 * The story so far (`VIEW_STORY`): what was written about every session, one after
 * another on paper, to read, to copy into a message or to print. Nothing is typed
 * here; `storySoFar` (src/story.ts) decides what's in it.
 */
export class StoryView extends LoomReactView {
	projectRoot: string | null = null;

	getViewType(): string {
		return VIEW_STORY;
	}

	protected pageTitle(): string {
		return storyLabel();
	}

	getIcon(): string {
		return STORY_ICON;
	}

	getState(): Record<string, unknown> {
		return { project: this.projectRoot };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const s = state as { project?: unknown } | null;
		if (typeof s?.project === 'string') this.projectRoot = s.project;
		await super.setState(state, result);
		this.renderNow();
	}

	protected renderReact(): ReactElement {
		return (
			<PerProject indexer={this.plugin.indexer} root={this.projectRoot}>
				<Story view={this} />
			</PerProject>
		);
	}
}

function Story({ view }: { view: StoryView }): ReactElement {
	const plugin = view.plugin;
	const version = useIndexVersion(plugin.indexer);
	const project = resolveProject(plugin.indexer, view.projectRoot);
	/** A game master's Notes are often plans, so they stay out until asked for. */
	const planning = features(project?.config).eventPlanning;
	const [notes, setNotes] = usePersistedChoice(
		project ? `loom-story-notes:${project.root}` : null,
		['with', 'without'],
		planning ? 'without' : 'with'
	);
	const [query, setQuery] = useState('');
	const [panel, setPanel] = useState<WriterPanelKind | null>(null);
	const find = useFieldFind();
	const stories = useMemo(
		() =>
			project
				? { with: storySoFar(plugin.indexer, project, true), without: storySoFar(plugin.indexer, project, false) }
				: { with: [], without: [] },
		[plugin, project, version]
	);
	const labels = useMemo(
		() => (project ? buildLinkTargetLabels(plugin, project) : new Map<string, string>()),
		[plugin, project, version]
	);

	/** The box the paper scrolls in. */
	const paper = useRef<HTMLDivElement | null>(null);
	const blockOf = (path: string) =>
		Array.from(paper.current?.querySelectorAll<HTMLElement>('[data-story-session]') ?? []).find(
			(el) => el.dataset.storySession === path
		);
	// Opens at the session that was read last: after a look at a note, and the next time.
	const placeKey = `loom-story-at:${project?.root ?? ''}`;
	const place = useRef(window.localStorage.getItem(placeKey) ?? '');
	useEffect(() => {
		const block = blockOf(place.current);
		if (paper.current && block) scrollIntoContainer(paper.current, block, 'instant');
	}, []);
	const rememberPlace = () => {
		const box = paper.current;
		if (!box) return;
		const line = box.getBoundingClientRect().top + box.clientHeight / 4;
		const read = Array.from(box.querySelectorAll<HTMLElement>('[data-story-session]'))
			.filter((el) => el.getBoundingClientRect().top <= line)
			.pop();
		const path = read?.dataset.storySession ?? '';
		if (path === place.current) return;
		place.current = path;
		window.localStorage.setItem(placeKey, path);
	};

	if (!project) return <>{noProjectMessage()}</>;
	const parts = stories[notes];
	const label = (record: EntityRecord) => recordLabel(record, project);
	const hits = find.hits(
		parts.map((part) => ({ id: part.session.path, text: part.text })),
		query,
		labels
	);

	const copy = async (chosen: StoryPart[]) => {
		const texts = chosen.map(
			(part) => `${label(part.session)}\n\n${plainText(part.text, part.session.path, plugin)}`
		);
		if (await copyText(view.contentEl.win, texts.join('\n\n\n'))) new Notice(t('view.story.copied'));
	};
	const print = async () => {
		const el = createDiv();
		const text = parts.map((part) => `## ${label(part.session)}\n\n${linkNames(part.text, part.session.path, plugin)}`);
		await MarkdownRenderer.render(plugin.app, [`# ${project.name}`, ...text].join('\n\n'), el, project.root, view);
		const font = view.contentEl.win.getComputedStyle(view.contentEl).getPropertyValue('--font-text');
		return printHtml(`<head><style>${printCss(font)}</style></head><body>${el.innerHTML}</body>`);
	};

	const empty = parts.length === 0;
	const notesToggle = stories.with.some((part, i) => part.text !== stories.without[i]?.text) ? (
		<Toggle
			label={t('view.story.withNotes')}
			on={notes === 'with'}
			onClick={() => setNotes(notes === 'with' ? 'without' : 'with')}
		/>
	) : null;
	return (
		<ViewShell
			view={view}
			project={project}
			title={storyLabel()}
			railActive="session"
			titleExtra={
				empty ? null : (
					<div className="loom-script-actions">
						<AddButton icon="copy" label={t('view.story.copy')} onClick={() => void copy(parts)} />
						<AddButton
							icon="file-down"
							label={t('view.story.exportPdf')}
							onClick={() =>
								void saveExport(
									plugin.app,
									project.root,
									`${projectFileName(project.name)} ${storyLabel()}.pdf`,
									print(),
									'application/pdf'
								)
							}
						/>
					</div>
				)
			}
		>
			<div className="loom-writer-main">
				<div className="loom-writer-tabs">
					{empty ? (
						notesToggle
					) : (
						<>
							<WriterPanelToggles open={panel} onToggle={setPanel} nav={parts.length > 1} marks={false} />
							<FindBox
								placeholder={t('view.story.search')}
								query={query}
								onQuery={setQuery}
								count={() => hits.length}
								onGo={(i) => find.show(i === null ? null : hits[i])}
							/>
							{notesToggle}
						</>
					)}
				</div>
				{empty ? (
					<EmptyPage
						icon={STORY_ICON}
						color={plugin.settings.nodeColors.session}
						text={planning ? `${t('view.story.empty')} ${t('view.story.emptyPlanning')}` : t('view.story.empty')}
					>
						<button
							className="mod-cta"
							onClick={() => view.navigateTo(VIEW_LIST, { project: project.root, entityType: 'session' })}
						>
							{t('view.story.openSessions')}
						</button>
					</EmptyPage>
				) : (
					<div className="loom-screenplay" ref={paper} onScroll={rememberPlace}>
						<WriterPanel
							open={panel}
							onClose={() => setPanel(null)}
							comments={[]}
							alternatives={[]}
							onJump={() => {}}
							scrollKey={`loom-story-nav-scroll:${project.root}`}
						>
							{parts.map(({ session, events }) => (
								<div key={session.path}>
									<PanelRow
										level="act"
										text={label(session)}
										onOpen={() => {
											const block = blockOf(session.path);
											if (paper.current && block) scrollIntoContainer(paper.current, block, 'smooth');
										}}
									/>
									<div className="loom-panel-nest">
										{events.map(({ record, from }) => (
											<PanelRow
												key={record.path}
												text={record.name}
												onOpen={() => find.goTo(session.path, from)}
											/>
										))}
									</div>
								</div>
							))}
						</WriterPanel>
						<div className="loom-book-page loom-story">
							<h2 className="loom-book-heading">{project.name}</h2>
							{parts.map((part) => (
								<div key={part.session.path} className="loom-book-chapter" data-story-session={part.session.path}>
									<h3 className="loom-book-heading">
										<IconButton
											icon="copy"
											label={t('view.story.copySession')}
											className="loom-paper-btn loom-paper-open"
											onClick={() => void copy([part])}
										/>
										<NameLink
											text={label(part.session)}
											onOpen={(newTab) => view.openEntity(part.session.path, newTab)}
										/>
									</h3>
									<MarkdownField
										ref={find.field(part.session.path)}
										app={plugin.app}
										value={part.text}
										names={[]}
										linkLabels={labels}
										onOpenLink={(target, newTab) =>
											openEntityLink(plugin, view, part.session.path, target, newTab)
										}
										readOnly
										onChange={() => {}}
									/>
								</div>
							))}
						</div>
					</div>
				)}
			</div>
		</ViewShell>
	);
}

/** The printed story: the same sheet as on the page, in the same font. */
const printCss = (font: string): string => `
@page { size: A4; margin: 1in 1.1in; @bottom-center { content: counter(page); font: 10pt ${font} } }
body { margin: 0; font: 12pt/1.6 ${font} }
h1, h2, h3, h4 { margin: 1.2em 0 0; font-size: 1em; line-height: 1.3; break-after: avoid }
h1, h2 { margin-bottom: 0.8em; text-align: center }
h1 { margin-top: 0; font-size: 1.5em }
h2 { margin-top: 2em; font-size: 1.2em }
h4 { font-style: italic }
p, ul, ol, pre, table, blockquote, .callout { margin: 0 0 0.6em }
a { color: inherit; text-decoration: none }
blockquote, .callout { padding-left: 1em; border-left: 2pt solid #999 }
.callout-title { font-weight: bold }
pre { white-space: pre-wrap }
table { border-collapse: collapse }
td, th { padding: 0.1em 0.5em; border: 1px solid #999 }
.task-list-item { list-style: none }
input { margin: 0 0.5em 0 0 }
button, svg { display: none }
img { max-width: 100% }`;
