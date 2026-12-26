import { ReactElement, ReactNode } from 'react';
import type { AnnotationSpan } from '../fountain';
import { LocaleKey, t } from '../i18n';
import { useCloseOnOutsideClick } from './common';
import { useRememberedScroll } from './hooks';
import type { UndecidedAltRow, UnresolvedCommentRow } from './script-notes';
import { IconButton, NameLink, cx } from './ui';

/**
 * The panel over the left edge of a writing page (the script, the book, and
 * the act, scene and chapter pages): where in the text to go, or what in it
 * still waits for a decision. One at a time, opened from the page's toolbar.
 */
export type WriterPanelKind = 'nav' | 'comments' | 'alt';

const PANELS: Record<WriterPanelKind, { icon: string; label: LocaleKey }> = {
	nav: { icon: 'table-of-contents', label: 'view.entity.script.contents' },
	comments: { icon: 'message-square', label: 'view.entity.script.unresolvedComments' },
	alt: { icon: 'arrow-right-left', label: 'view.entity.script.undecidedAlternatives' },
};

/** The toolbar's buttons for the panel. `nav` is off where the page is one
 *  stretch of text with nowhere to go in it, `marks` where nobody comments. */
export function WriterPanelToggles({
	open,
	onToggle,
	nav,
	marks = true,
}: {
	open: WriterPanelKind | null;
	onToggle: (next: WriterPanelKind | null) => void;
	nav: boolean;
	marks?: boolean;
}): ReactElement {
	return (
		<div className="loom-writer-panel-toggles">
			{(Object.keys(PANELS) as WriterPanelKind[]).map((kind) =>
				!(kind === 'nav' ? nav : marks) ? null : (
					<IconButton
						key={kind}
						icon={PANELS[kind].icon}
						label={t(PANELS[kind].label)}
						active={open === kind}
						onClick={() => onToggle(open === kind ? null : kind)}
					/>
				)
			)}
		</div>
	);
}

/** A place in the text to go to. `level` sets how it's written: an act, a part
 *  of one, or a scene or chapter. */
export function PanelRow({
	text,
	num,
	level = 'part',
	onOpen,
}: {
	text: string;
	num?: number;
	level?: 'act' | 'part' | 'branch';
	onOpen: () => void;
}): ReactElement {
	return (
		<div className={cx('loom-panel-row', `loom-panel-${level}`)}>
			{num !== undefined ? <span className="loom-writer-row-num">{num}</span> : null}
			<NameLink text={text} onOpen={onOpen} />
		</div>
	);
}

export function WriterPanel({
	open,
	onClose,
	comments,
	alternatives,
	onJump,
	scrollKey,
	children,
}: {
	open: WriterPanelKind | null;
	onClose: () => void;
	comments: UnresolvedCommentRow[];
	alternatives: UndecidedAltRow[];
	/** Goes to a commented passage, or to one with alternatives. */
	onJump: (span: AnnotationSpan) => void;
	/** localStorage key the contents' scroll position is kept under. */
	scrollKey?: string;
	/** The contents. */
	children?: ReactNode;
}): ReactElement | null {
	const scrollRef = useRememberedScroll(scrollKey ?? null);
	useCloseOnOutsideClick('.loom-script-nav, .loom-writer-panel-toggles', open !== null, onClose);
	if (open === null) return null;
	const nothing = (text: string) => <div className="loom-none">{text}</div>;
	return (
		<div className="loom-script-nav-sticky">
			<aside
				ref={open === 'nav' ? scrollRef : undefined}
				className="loom-script-nav"
				aria-label={t(PANELS[open].label)}
				// Whatever was picked is under the panel. A name keeps its click to itself,
				// so it's heard on the way down, and the panel goes once the name has it.
				onClickCapture={(e) => {
					if ((e.target as Element).closest('.loom-name')) e.currentTarget.win.setTimeout(onClose);
				}}
			>
				<div className="loom-panel-head">
					<h3 className="loom-field-label">{t(PANELS[open].label)}</h3>
					<IconButton icon="x" label={t('common.close')} onClick={onClose} />
				</div>
				{open === 'nav' ? (
					children
				) : open === 'comments' ? (
					comments.length === 0 ? (
						nothing(t('view.entity.script.noUnresolvedComments'))
					) : (
						comments.map(({ span, excerpt, unresolvedEntries }) => (
							<div key={span.id}>
								<PanelRow level="act" text={excerpt} onOpen={() => onJump(span)} />
								<div className="loom-panel-nest">
									{unresolvedEntries.map((entry) => (
										<PanelRow
											key={entry.id + entry.createdAt}
											text={entry.text.trim() === '' ? t('view.entity.script.emptyReply') : entry.text}
											onOpen={() => onJump(span)}
										/>
									))}
								</div>
							</div>
						))
					)
				) : alternatives.length === 0 ? (
					nothing(t('view.entity.script.everyAlternativeAccepted'))
				) : (
					alternatives.map(({ span, excerpt }) => (
						<PanelRow key={span.id} text={excerpt} onOpen={() => onJump(span)} />
					))
				)}
			</aside>
		</div>
	);
}
