import { notesTip, recordLabel } from '../display';
import type LoomLoomPlugin from '../main';
import { asElement } from './annotation-cm6';

/** How long the pointer rests on a name first: it often just passes over. */
const REST_MS = 400;

/**
 * Who or what a name stands for: how its note begins, shown while the pointer
 * rests on a chip or a link, or the keyboard is on one. A note without a text
 * shows nothing. One listener per window: a chip carries its note's path
 * (`data-loom-note`), a link in a text its target (`data-loom-link`).
 */
export function showNotesOnHover(plugin: LoomLoomPlugin, body: HTMLElement): void {
	const { doc, win } = body;
	let over: HTMLElement | null = null;
	let timer = 0;
	let card: HTMLElement | null = null;
	const hide = () => {
		win.clearTimeout(timer);
		card?.remove();
		card = null;
	};
	const rest = (el: HTMLElement | null, y: number) => {
		if (el === over) return;
		hide();
		over = el;
		if (!el) return;
		const { loomNote, loomLink } = el.dataset;
		const record =
			loomNote !== undefined ? plugin.indexer.get(loomNote) : plugin.indexer.resolve(loomLink ?? '', '');
		const says = record ? notesTip(record, plugin) : '';
		// Obsidian's tooltip with the rest of a chip's name that's cut off would lie
		// over this one, which has all of it. Never set on a link: an editor draws a
		// text again whose elements are changed.
		if (loomNote !== undefined) el.setCssProps({ '--no-tooltip': says === '' ? '' : 'true' });
		if (!record || says === '') return;
		timer = win.setTimeout(() => {
			if (!el.isConnected) return;
			card = body.createDiv({ cls: 'loom-tooltip' });
			const project = plugin.indexer.getProjectByRoot(record.project) ?? null;
			card.createDiv({ cls: 'loom-tooltip-name', text: recordLabel(record, project) });
			card.createDiv({ text: says });
			// A link can run over the end of a line: the part that's pointed at.
			const box =
				Array.from(el.getClientRects()).find((r) => r.top <= y && y <= r.bottom) ?? el.getBoundingClientRect();
			const half = card.offsetWidth / 2 + 8;
			const above = box.bottom + card.offsetHeight + 16 > win.innerHeight;
			card.toggleClass('loom-tooltip-above', above);
			card.setCssProps({
				left: `${Math.max(half, Math.min(box.left + box.width / 2, win.innerWidth - half))}px`,
				top: `${above ? box.top : box.bottom}px`,
			});
		}, REST_MS);
	};
	const nameAt = (target: EventTarget | null) => {
		const el = asElement(target)?.closest<HTMLElement>('[data-loom-note], [data-loom-link]');
		// An event's name in the story has that event's text right under it.
		return !el || el.closest('.loom-story .loom-md-h3') ? null : el;
	};
	// Only a pointer that moves: a page that opens or scrolls under one that lies
	// still says nothing.
	plugin.registerDomEvent(doc, 'pointermove', (e) => {
		if (e.pointerType === 'mouse' && e.buttons === 0) rest(nameAt(e.target), e.clientY);
	});
	plugin.registerDomEvent(doc.documentElement, 'pointerleave', () => rest(null, NaN));
	plugin.registerDomEvent(doc, 'focusin', (e) => {
		if (asElement(e.target)?.matches(':focus-visible')) rest(nameAt(e.target), NaN);
	});
	for (const type of ['pointerdown', 'keydown', 'wheel', 'scroll', 'focusout'] as const) {
		plugin.registerDomEvent(doc, type, hide, { capture: true, passive: true });
	}
	plugin.registerDomEvent(win, 'blur', hide);
	plugin.register(hide);
}
