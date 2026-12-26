import { PointerEvent as ReactPointerEvent, memo, useRef, useState } from 'react';
import { Connection, ENTITY_TYPES, EntityRecord, EntityType, entityPlural } from '../types';
import { connectionText, noteTexts } from '../display';
import { EntityChip, IconButton, SectionHeader } from '../views/common';
import { MarkdownField } from '../views/markdown-field';
import type { LinkOption } from '../views/markdown-field';
import { t } from '../i18n';
import type LoomLoomPlugin from '../main';

/** The panel's original fixed width — resizing can only widen it. */
export const PANEL_MIN = 260;
export const PANEL_MAX = 640;

function Group({
	plugin,
	label,
	entries,
	threshold,
	connectionLabel,
	onOpen,
	onCreate,
}: {
	plugin: LoomLoomPlugin;
	label: string;
	entries: Connection[];
	threshold: number;
	connectionLabel: (record: EntityRecord) => string;
	onOpen: (path: string) => void;
	onCreate: () => void;
}) {
	const [open, setOpen] = useState(entries.length <= threshold);
	return (
		<div className="loom-group">
			<div className="loom-sidepanel-group-head">
				<SectionHeader open={open} onToggle={() => setOpen(!open)} label={label} count={entries.length} />
				<IconButton
					icon="plus"
					label={t('view.graph.newConnectedType', { label: label.toLowerCase() })}
					onClick={onCreate}
				/>
			</div>
			{open
				? entries.map((conn) => {
						const how = connectionText(conn);
						return (
							<div key={conn.record.path + conn.relType} className="loom-sidepanel-row">
								<EntityChip
									plugin={plugin}
									record={conn.record}
									label={connectionLabel(conn.record)}
									onOpen={() => onOpen(conn.record.path)}
								/>
								{how ? <span className="loom-none">{how}</span> : null}
							</div>
						);
					})
				: null}
		</div>
	);
}

// Memoized so a graph drag/spring frame (which re-renders the graph) doesn't
// re-render the whole connections list while a node is selected — the parent
// passes stable, memoized props (connections array + callbacks) so the shallow
// compare skips it until the selection or index actually changes.
export const GraphSidePanel = memo(function GraphSidePanel({
	plugin,
	record,
	label,
	connections,
	connectionLabel,
	threshold,
	names,
	linkLabels,
	onOpenLink,
	width,
	onWidthChange,
	onOpen,
	onClose,
	onCreate,
	pinned,
	onPin,
	tutorialTarget,
}: {
	plugin: LoomLoomPlugin;
	record: EntityRecord;
	label: string;
	connections: Connection[];
	connectionLabel: (record: EntityRecord) => string;
	threshold: number;
	/** Link vocabulary for the read-only description's rendered links. */
	names: LinkOption[];
	/** Clean display names for wikilink targets — `MarkdownField`'s own
	 *  `linkLabels` prop, passed straight through. */
	linkLabels?: Map<string, string>;
	/** Opens a wikilink target from the rendered description. */
	onOpenLink: (target: string, newTab?: boolean) => void;
	/** Current panel width (px), owned by the graph view so it persists. */
	width: number;
	onWidthChange: (width: number) => void;
	onOpen: (path: string) => void;
	onClose: () => void;
	/** Create a new entity of the given type, connected to `record`. */
	onCreate: (type: EntityType) => void;
	/** Held where it is on the canvas. */
	pinned: boolean;
	onPin: (path: string) => void;
	/** Lit by the tutorial's spotlight. */
	tutorialTarget?: boolean;
}) {
	const resize = useRef<{ pointerId: number; startX: number; startW: number } | null>(null);
	const onHandlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		e.currentTarget.setPointerCapture(e.pointerId);
		resize.current = { pointerId: e.pointerId, startX: e.clientX, startW: width };
	};
	const onHandlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		const drag = resize.current;
		if (!drag || drag.pointerId !== e.pointerId) return;
		const next = drag.startW + (drag.startX - e.clientX);
		onWidthChange(Math.max(PANEL_MIN, Math.min(PANEL_MAX, next)));
	};
	const onHandlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (resize.current?.pointerId === e.pointerId) resize.current = null;
	};

	// Reciprocal typed relationships collapse to what THIS node declares: if the
	// selected node has an outgoing connection to a target, its incoming ones to
	// the same target are dropped (A→B "husband" hides B→A "wife" on A's panel).
	// Targets the node only receives connections from keep those as-is.
	const byTarget = new Map<string, Connection[]>();
	for (const conn of connections) {
		const list = byTarget.get(conn.record.path) ?? [];
		list.push(conn);
		byTarget.set(conn.record.path, list);
	}
	const deduped: Connection[] = [];
	for (const list of byTarget.values()) {
		const outgoing = list.filter((c) => c.direction === 'outgoing');
		deduped.push(...(outgoing.length > 0 ? outgoing : list));
	}

	/** How what the note says begins. */
	const firstLine = noteTexts(record)[0]?.split('\n').find((l) => l.trim() !== '');

	const groups = new Map<EntityType, Connection[]>();
	for (const conn of deduped) {
		const list = groups.get(conn.record.type) ?? [];
		list.push(conn);
		groups.set(conn.record.type, list);
	}

	return (
		<div className="loom-sidepanel" style={{ width }} data-tutorial-target={tutorialTarget ? '' : undefined}>
			<div
				className="loom-sidepanel-handle"
				onPointerDown={onHandlePointerDown}
				onPointerMove={onHandlePointerMove}
				onPointerUp={onHandlePointerUp}
			/>
			<div className="loom-sidepanel-scroll">
				<div className="loom-sidepanel-header">
					<EntityChip plugin={plugin} record={record} label={label} onOpen={() => onOpen(record.path)} />
					<div className="loom-shell-spacer" />
					<IconButton
						icon="pin"
						label={t(pinned ? 'view.graph.unpinNode' : 'view.graph.pinNode')}
						active={pinned}
						onClick={() => onPin(record.path)}
					/>
					<IconButton icon="x" label={t('view.graph.closePanel')} onClick={onClose} />
				</div>
				{firstLine !== undefined ? (
					// Kept as markdown so its links stay live.
					<div className="loom-sidepanel-desc loom-quiet-text">
						<MarkdownField
							app={plugin.app}
							value={firstLine}
							names={names}
							linkLabels={linkLabels}
							onOpenLink={onOpenLink}
							onChange={() => undefined}
							readOnly
						/>
					</div>
				) : null}
				{deduped.length === 0 ? (
					<div className="loom-none">{t('view.graph.noConnections')}</div>
				) : (
					// key on record.path so open/collapsed state resets per selection
					ENTITY_TYPES.filter((et) => groups.has(et)).map((et) => (
						<Group
							key={record.path + et}
							plugin={plugin}
							label={entityPlural(et)}
							entries={groups.get(et) ?? []}
							threshold={threshold}
							connectionLabel={connectionLabel}
							onOpen={onOpen}
							onCreate={() => onCreate(et)}
						/>
					))
				)}
			</div>
		</div>
	);
});
