import { Menu } from 'obsidian';
import { ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';
import { CommentEntry } from './script-notes';
import { autoGrowTextarea } from '../display';
import { IconButton, MoreButton } from './ui';

const POPOVER_W = 320;

/**
 * A comment's card, under the margin icon that opened it (over it where there's
 * more room above): what was said so far, each with "resolved" and a menu, and
 * a box for the next one. `entries` is empty for a comment just being made.
 *
 * What's typed is kept however the card is left; only Cancel drops an edit.
 * Portalled to the body: a leaf's CSS containment would re-base
 * `position: fixed`.
 */
export function CommentPopover({
	anchorRect,
	entries,
	onSaveEntry,
	onToggleResolvedEntry,
	onDeleteEntry,
	onAddEntry,
	onClose,
}: {
	anchorRect: DOMRect;
	entries: CommentEntry[];
	onSaveEntry: (index: number, text: string) => void;
	onToggleResolvedEntry: (index: number) => void;
	onDeleteEntry: (index: number) => void;
	onAddEntry: (text: string) => void;
	onClose: () => void;
}): ReactElement {
	/** The comment being reworded, one at a time. */
	const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
	const [reply, setReply] = useState('');
	const rootRef = useRef<HTMLDivElement | null>(null);

	const save = () => {
		if (editing && editing.text.trim() !== '' && editing.text !== entries[editing.index]?.text) {
			onSaveEntry(editing.index, editing.text);
		}
		setEditing(null);
	};
	const add = () => {
		if (reply.trim() !== '') onAddEntry(reply);
		setReply('');
	};
	const left = useRef(false);
	const leave = () => {
		if (left.current) return;
		left.current = true;
		save();
		add();
		onClose();
	};
	const leaveRef = useRef(leave);
	useLayoutEffect(() => {
		leaveRef.current = leave;
	});

	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		// For the keyboard: Tab goes on from here, Escape goes back.
		if (!root.contains(root.doc.activeElement)) root.focus({ preventScroll: true });
		const onDocMouseDown = (e: MouseEvent) => {
			const target = e.target as Node;
			// The rows' menus are drawn outside the card.
			if (root.contains(target) || (target.instanceOf(Element) && target.closest('.menu'))) return;
			leaveRef.current();
		};
		// Before the click itself, which may open another comment.
		root.doc.addEventListener('mousedown', onDocMouseDown, true);
		return () => {
			root.doc.removeEventListener('mousedown', onDocMouseDown, true);
			// Scrolled out of sight, or the tab was closed.
			leaveRef.current();
		};
	}, []);

	// Opened by a click, so the active window is the one it belongs in.
	const win = activeWindow;
	const below = win.innerHeight - anchorRect.bottom;
	const over = below < 260 && anchorRect.top > below;

	const field = (text: string, onText: (text: string) => void, onDone: () => void, autoFocus: boolean) => (
		<textarea
			ref={autoGrowTextarea}
			rows={2}
			value={text}
			placeholder={t('view.script.comment.leaveCommentPlaceholder')}
			autoFocus={autoFocus}
			onChange={(e) => onText(e.target.value)}
			onKeyDown={(e) => {
				if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onDone();
			}}
		/>
	);

	return createPortal(
		<div
			ref={rootRef}
			className="loom-comment-card"
			tabIndex={-1}
			style={{
				left: Math.max(8, Math.min(anchorRect.right - POPOVER_W, win.innerWidth - POPOVER_W - 8)),
				width: POPOVER_W,
				maxHeight: (over ? anchorRect.top : below) - 12,
				...(over ? { bottom: win.innerHeight - anchorRect.top + 4 } : { top: anchorRect.bottom + 4 }),
			}}
			onKeyDown={(e) => {
				if (e.key !== 'Escape') return;
				e.stopPropagation();
				leave();
			}}
		>
			{entries.map((entry, i) => (
				<div key={entry.id + i} className="loom-comment">
					{editing?.index === i ? (
						<>
							{field(editing.text, (text) => setEditing({ index: i, text }), save, true)}
							<div className="loom-comment-actions">
								<button onClick={() => setEditing(null)}>{t('project.common.cancel')}</button>
								<button className="mod-cta" onClick={save}>
									{t('project.common.save')}
								</button>
							</div>
						</>
					) : (
						<>
							<div className="loom-comment-text">{entry.text}</div>
							<IconButton
								icon={entry.resolved ? 'circle-check' : 'check'}
								label={
									!entry.resolved
										? t('view.script.comment.resolveThisAria')
										: entry.resolvedAt
											? t('view.script.comment.resolvedOnAria', {
													date: new Date(entry.resolvedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
												})
											: t('view.script.comment.resolvedAria')
								}
								active={entry.resolved}
								onClick={() => onToggleResolvedEntry(i)}
							/>
							<MoreButton
								menu={() =>
									new Menu()
										.addItem((item) =>
											item
												.setTitle(t('view.script.comment.edit'))
												.setIcon('pencil')
												.onClick(() => setEditing({ index: i, text: entry.text }))
										)
										.addItem((item) =>
											item
												.setTitle(t('project.common.delete'))
												.setIcon('trash-2')
												.setWarning(true)
												.onClick(() => onDeleteEntry(i))
										)
								}
							/>
						</>
					)}
				</div>
			))}
			<div className="loom-comment">
				{field(reply, setReply, add, entries.length === 0)}
				<div className="loom-comment-actions">
					<button className="mod-cta" disabled={reply.trim() === ''} onClick={add}>
						{t('view.script.comment.addReply')}
					</button>
				</div>
			</div>
		</div>,
		win.document.body
	);
}
