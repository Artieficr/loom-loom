/**
 * Fountain screenplay parsing.
 *
 * Deliberately dependency-free and side-effect-free: it takes the text of a
 * `.fountain` file and returns its structure. Everything that touches the vault
 * (creating Scene notes, writing ids back) lives in the view, so the grammar
 * stays testable on its own.
 *
 * Two things about the format drive most of the design here:
 *
 * - **Fountain has no page concept.** Pagination is the renderer's job, computed
 *   from fixed screenplay metrics. So a scene's page range is DERIVED on every
 *   parse and never stored — which is exactly what makes it shift by itself when
 *   an earlier scene grows.
 * - **Notes are `[[…]]`**, which is also Obsidian's wikilink syntax. That's why
 *   the script is its own file extension rather than a markdown note, and it's
 *   also the slot we hide the scene id in (`[[loom:<id>]]`): non-exporting by
 *   spec, invisible in our editor, and it survives any rewrite or reorder.
 */

// --- Scene ids -------------------------------------------------------------

/** Marks a hidden loom note: `[[loom:a1b2c3d4]]`. */
const LOOM_ID_RE = /\[\[loom:([A-Za-z0-9]+)\]\]/;
export const LOOM_ID_RE_G = /\s*\[\[loom:[A-Za-z0-9]+\]\]/g;

export function newSceneId(): string {
	// Short, url-safe, and collision-resistant enough for one script: 8 chars of
	// base36 randomness plus a time component so two scenes created in the same
	// millisecond in different sessions still differ.
	const rand = Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0');
	const time = (Date.now() % 36 ** 4).toString(36).padStart(4, '0');
	return `${time}${rand}`;
}

/** The loom id carried by a line, or null. */
export function readLoomId(line: string): string | null {
	return LOOM_ID_RE.exec(line)?.[1] ?? null;
}

/**
 * Removes every `[[loom:…]]` marker from the text.
 *
 * For EXPORT only — producing a clean copy to hand to another tool or to render.
 * Never run this over the live file: "Open in external app" hands the real file
 * to an editor that writes back in place, and stripping there would destroy
 * every scene's identity on the first external save.
 */
export function stripLoomIds(text: string): string {
	return text.replace(LOOM_ID_RE_G, '');
}

// --- Annotation markers (comments / alternative text) -----------------------
//
// Paired siblings of the `[[loom:<id>]]` marker above — same non-exporting
// Fountain "Note" syntax, but wrapping a RANGE instead of tagging one line's
// end: `[[loom-comment:<id>]]`…`[[/loom-comment:<id>]]` marks a commented
// span, `[[loom-alt:<id>]]`…`[[/loom-alt:<id>]]` marks an alternative-text
// span. The wrapped text is always whatever's currently displayed — for a
// comment that's just the commented text, untouched; for alt-text it's
// whichever option is presently active (cycling REPLACES it with a different
// option's text as an ordinary document edit, see fountain-field.tsx), so
// there's nothing to "resolve" at export time beyond removing the two marker
// tokens (`stripAnnotationMarkers`, below the entity-link section).
//
// Position is never stored anywhere: the marker's location IS wherever the
// user's edits have left it. This also gives garbage collection for free —
// deleting the whole wrapped span (both markers included) removes them in
// the same edit, no special-case code needed; the only extra case is a LONE
// surviving marker (only one half of a pair got deleted), handled by
// `cleanAnnotationMarkers` below.

/** Exact marker token, no surrounding whitespace swallowed — used for span-
 *  boundary math (`findAnnotationSpans`) where `from`/`to` must land exactly
 *  on the bracket characters, and for classification/extraction stripping
 *  (`parseFountain`'s tokenizer, `parseSceneHeading`) where a marker can
 *  legitimately sit mid-sentence — unlike `LOOM_ID_RE_G`, this deliberately
 *  does NOT swallow adjacent whitespace, or removing a mid-sentence marker
 *  would eat a real space between two words. */
const ANNOTATION_MARKER_RE = /\[\[(\/?)loom-(comment|alt):([A-Za-z0-9]+)\]\]/g;

export interface AnnotationSpan {
	kind: 'comment' | 'alt';
	id: string;
	/** Whole marker pair: open marker's start through close marker's end. */
	from: number;
	to: number;
	/** The wrapped (= currently displayed) text's own span. */
	contentFrom: number;
	contentTo: number;
}

/**
 * Every well-formed `[[loom-comment:<id>]]`/`[[loom-alt:<id>]]` pair in
 * `text`, in document order. Character-offset-preserving like
 * `findEntityLinks` below — always call this with the FULL text whose
 * offsets you want to use (the live CM6 document, or a whole script string),
 * never a substring, since a substring's offsets wouldn't line up with
 * anything outside it.
 *
 * A marker with no matching partner (only the open or only the close half
 * survived some edit) is simply left out — see `findStrayAnnotationMarkers`
 * for finding those instead.
 */
export function findAnnotationSpans(text: string): AnnotationSpan[] {
	return pairAnnotationMarkers(text).spans;
}

/** Marker tokens with no matching partner — orphaned by a partial delete
 *  (only one half of a pair got removed, e.g. backspacing across just the
 *  close marker). Dead by definition: there's no content span left for them
 *  to describe, so they're pure clutter once left this way. Sorted
 *  back-to-front, so removing one doesn't shift the ones still to come. */
export function findStrayAnnotationMarkers(text: string): { from: number; to: number }[] {
	return pairAnnotationMarkers(text).strays;
}

/** One pass over every marker token: each close pairs with the latest open
 *  of the same kind+id. An open followed by a second open of the same id, a
 *  close with no open, an open never closed and everything after an id's first
 *  pair (a passage copied outside Loom) are strays. */
function pairAnnotationMarkers(text: string): { spans: AnnotationSpan[]; strays: { from: number; to: number }[] } {
	type Token = { kind: 'comment' | 'alt'; id: string; from: number; to: number };
	const open = new Map<string, Token>();
	const paired = new Set<string>();
	const spans: AnnotationSpan[] = [];
	const strays: { from: number; to: number }[] = [];
	for (const m of text.matchAll(ANNOTATION_MARKER_RE)) {
		const tok: Token = { kind: m[2] as 'comment' | 'alt', id: m[3], from: m.index ?? 0, to: (m.index ?? 0) + m[0].length };
		const key = `${tok.kind}:${tok.id}`;
		const opener = open.get(key);
		if (paired.has(key)) {
			strays.push({ from: tok.from, to: tok.to });
		} else if (m[1] !== '/') {
			if (opener) strays.push({ from: opener.from, to: opener.to });
			open.set(key, tok);
		} else if (opener) {
			open.delete(key);
			paired.add(key);
			spans.push({ kind: tok.kind, id: tok.id, from: opener.from, to: tok.to, contentFrom: opener.to, contentTo: tok.from });
		} else {
			strays.push({ from: tok.from, to: tok.to });
		}
	}
	for (const opener of open.values()) strays.push({ from: opener.from, to: opener.to });
	return { spans: spans.sort((a, b) => a.from - b.from), strays: strays.sort((a, b) => b.from - a.from) };
}

/**
 * Strips every STRAY marker token (leaves every well-formed pair, and the
 * text it wraps, completely untouched). The subtractive counterpart to
 * `ensureSceneIds` — pure, idempotent, safe to run on every commit. Together
 * with `findAnnotationSpans` naturally forgetting an id the moment BOTH its
 * markers are gone (the ordinary "delete the whole commented text" case,
 * which needs no special handling at all), this is what keeps a lone
 * surviving marker from lingering forever as invisible clutter.
 */
export function cleanAnnotationMarkers(text: string): { text: string; changed: boolean } {
	const strays = findStrayAnnotationMarkers(text);
	if (strays.length === 0) return { text, changed: false };
	// One pass, front-to-back, collecting the kept fragments between strays —
	// `strays` itself is sorted back-to-front (see findStrayAnnotationMarkers),
	// so walk it in reverse here to visit them in document order.
	const kept: string[] = [];
	let cursor = 0;
	for (let i = strays.length - 1; i >= 0; i--) {
		const s = strays[i];
		kept.push(text.slice(cursor, s.from));
		cursor = s.to;
	}
	kept.push(text.slice(cursor));
	return { text: kept.join(''), changed: true };
}

/** Marker ids currently backed by a COMPLETE pair — the annotation
 *  equivalent of `liveSceneIds`/`liveActIds` further down, feeding the
 *  sidecar-pruning GC pass in script-view.tsx's `pruneOrphanedAnnotations`
 *  (run after every successful `script-buffer.ts` flush). */
export function liveAnnotationIds(text: string): Set<string> {
	return new Set(findAnnotationSpans(text).map((s) => s.id));
}

// --- Entity links ------------------------------------------------------------

/**
 * An inline entity link: `@[Grandma's necklace|necklace]` (display text after
 * `|` is optional — bare `@[Name]` displays as the full name). Bracket-
 * delimited rather than a bare `@Name` because an entity's name can contain
 * spaces and punctuation with no other safe terminator.
 */
const ENTITY_LINK_RE = /@\[([^\]|]+)(?:\|([^\]]+))?\]/g;

/**
 * `= branch: <group-id>` — a plugin-specific convention marking a section as
 * one branch in a narrative choice point, using Fountain's own non-exporting
 * synopsis line so it reads as a plain nested outline in any compliant tool.
 * Sits directly beneath its section's heading line, no blank line between.
 */
const BRANCH_TAG_RE = /^=\s*branch:\s*(.+)$/i;

/**
 * `= gather` — a plugin-specific convention closing a branch group: everything
 * after it, until the next real section/scene heading, stops being attributed
 * to the last branch. Modeled on ink's "gather" concept (the dominant real
 * convention for "branches converge back to one thread" in interactive
 * narrative tooling) rather than invented from scratch, and — like `= branch:`
 * — rides Fountain's own non-exporting synopsis line syntax so it's inert in
 * any other Fountain app. No id: it always closes whichever branch frame is
 * currently open, never a specific one.
 */
const GATHER_TAG_RE = /^gather$/i;

/** Whether a synopsis element's own text (already `=`-stripped) is a `= gather` marker. */
export function isGatherText(text: string): boolean {
	return GATHER_TAG_RE.test(text.trim());
}

/**
 * Every `@[...]` span in `text`, with string offsets for decoration.
 *
 * `nameFrom`/`nameTo` and `displayFrom`/`displayTo` are the RAW (untrimmed)
 * offsets of the name and display segments within the source text — what a
 * live editor needs to hide the `@[`/`|`/`]` punctuation while leaving just
 * the display segment visible (`displayFrom`/`displayTo` equal the name span
 * when there's no `|Display`, since the name IS the display then).
 */
export function findEntityLinks(text: string): {
	from: number;
	to: number;
	name: string;
	display: string;
	nameFrom: number;
	nameTo: number;
	displayFrom: number;
	displayTo: number;
}[] {
	const out: ReturnType<typeof findEntityLinks> = [];
	for (const m of text.matchAll(ENTITY_LINK_RE)) {
		const from = m.index;
		const to = from + m[0].length;
		const nameFrom = from + 2;
		const nameTo = nameFrom + m[1].length;
		const hasDisplay = m[2] !== undefined;
		const displayFrom = hasDisplay ? nameTo + 1 : nameFrom;
		const displayTo = hasDisplay ? displayFrom + m[2].length : nameTo;
		out.push({
			from,
			to,
			name: m[1].trim(),
			display: (m[2] ?? m[1]).trim(),
			nameFrom,
			nameTo,
			displayFrom,
			displayTo,
		});
	}
	return out;
}

/**
 * Points every `@[oldName…]` mention at `newName`, keeping a `|Display` part
 * as written (without one, the shown name follows the rename). Matched
 * case-insensitively, like `syncScenes`. Null when nothing changed.
 */
export function renameEntityMentions(text: string, oldName: string, newName: string): string | null {
	return spliceMentions(text, oldName, (m) => [m.nameFrom, m.nameTo, newName]);
}

/** Shows `newAlias` in every `@[name|oldAlias]` mention. Null when `name` is
 *  never mentioned. */
export function renameMentionAlias(text: string, name: string, oldAlias: string, newAlias: string): string | null {
	return spliceMentions(text, name, (m) =>
		m.display === oldAlias ? [m.displayFrom, m.displayTo, newAlias] : [m.from, m.from, '']
	);
}

/** Replaces part of every `@[name…]` mention (case-insensitive name match)
 *  with what `edit` returns — `[from, to, insert]`; null when none matched. */
function spliceMentions(
	text: string,
	name: string,
	edit: (m: ReturnType<typeof findEntityLinks>[number]) => [number, number, string]
): string | null {
	const key = name.trim().toLowerCase();
	const hits = findEntityLinks(text).filter((m) => m.name.toLowerCase() === key);
	if (hits.length === 0) return null;
	return hits.reverse().reduce((out, m) => {
		const [from, to, insert] = edit(m);
		return out.slice(0, from) + insert + out.slice(to);
	}, text);
}

/**
 * Renames a character's dialogue cues (`ANDOR` → `ANDOR2`), keeping each
 * cue's `(V.O.)` extension, `^` dual mark and forced `@` as written. A cue
 * typed in capitals gets the new name in capitals. Without this, renaming a
 * character leaves cues under the old name, and the next sync creates a new
 * character for them. Null when nothing changed.
 */
export function renameCharacterCues(text: string, oldName: string, newName: string): string | null {
	const key = oldName.trim().toLowerCase();
	const lines = text.split('\n');
	let changed = false;
	for (const el of parseFountain(text).elements) {
		if (el.type !== 'character' || el.text.toLowerCase() !== key) continue;
		const line = lines[el.line];
		const at = line.toLowerCase().indexOf(key);
		if (at === -1) continue;
		const typed = line.slice(at, at + key.length);
		const name = typed === typed.toUpperCase() ? newName.trim().toUpperCase() : newName.trim();
		lines[el.line] = line.slice(0, at) + name + line.slice(at + key.length);
		changed = true;
	}
	return changed ? lines.join('\n') : null;
}

/**
 * Turns every `@[name…]` mention into plain text — its display part, or the
 * name without one — for an entity that no longer exists. Null when nothing
 * changed.
 */
export function unlinkEntityMentions(text: string, name: string): string | null {
	return spliceMentions(text, name, (m) => [m.from, m.to, m.display]);
}

/**
 * Collapses every `@[Name|Display]` to just its display text (or `Name` with
 * no `|Display`) — for EXPORT/render only, never the live document, same
 * contract as `stripLoomIds`.
 */
export function stripEntityLinksForDisplay(text: string): string {
	return text.replace(ENTITY_LINK_RE, (_full, name: string, display?: string) => (display ?? name).trim());
}

/**
 * Removes every `[[loom-comment:…]]`/`[[/loom-comment:…]]`/`[[loom-alt:…]]`/
 * `[[/loom-alt:…]]` marker token, leaving the text between them untouched.
 *
 * Export/render only, same contract as `stripLoomIds`/
 * `stripEntityLinksForDisplay` above — never run over the live document.
 * Because cycling alt-text is a real document edit that replaces the wrapped
 * text in place (fountain-field.tsx), the text between the markers already
 * IS whatever's currently active — stripping the two tokens is the entire
 * "resolve to the active version" step, nothing further to compute.
 */
export function stripAnnotationMarkers(text: string): string {
	return text.replace(ANNOTATION_MARKER_RE, '');
}

/**
 * Takes Loom's hidden marks out of a text: heading ids, comments and other wordings.
 * `goes` can keep some of them, by id; an id of a heading comes with the kind `null`.
 */
export function stripMarks(text: string, goes: (id: string, kind: string | null) => boolean = () => true): string {
	return text
		.replace(ANNOTATION_MARKER_RE, (mark, _close: string, kind: string, id: string) => (goes(id, kind) ? '' : mark))
		.replace(LOOM_ID_RE_G, (mark) => (goes(readLoomId(mark) ?? '', null) ? '' : mark));
}

/** Matches a BALANCED marker pair — the backreference (`\1`/`\2`) ties a
 *  close to the open of the SAME kind+id, so nested spans of different ids
 *  each self-pair correctly regardless of what sits between them. */
const ANNOTATION_PAIR_RE = /\[\[loom-(comment|alt):([A-Za-z0-9]+)\]\]([\s\S]*?)\[\[\/loom-\1:\2\]\]/g;

/**
 * Render-only counterpart to `stripAnnotationMarkers`, for the interactive
 * Pages preview only: a BALANCED marker pair (both open and close present in
 * the given text — true whenever a comment/alt-text span doesn't cross an
 * ELEMENT boundary, which covers the overwhelming common case, since a
 * dialogue block's several physical lines already merge into one `element`)
 * becomes a real `<span>` wrapping its content instead of vanishing outright,
 * so the preview can box it with a dashed border the same way the live CM6
 * editor does. A marker with no partner IN THIS STRING (the span crosses
 * into a different element) has nothing to safely pair against here and is
 * just stripped same as `stripAnnotationMarkers` — no box, but no
 * mismatched/dangling tag either. Callers pass one element's own text at a
 * time (never a whole multi-element document), same contract as
 * `stripAnnotationMarkers`'s own call sites.
 */
export function wrapAnnotationMarkersForDisplay(
	text: string,
	/** Comment marker ids that still need attention (no replies yet, or at
	 *  least one unresolved) — mirrors the live CM6 editor's own persistent
	 *  tint for the same state (fountain-field.tsx's `buildDecorations`). A
	 *  plain `Set<string>`, not `Record<string, CommentEntry[]>`, so this
	 *  file never has to import a type from script-notes.ts (which pulls in
	 *  Obsidian) — the caller (`PagesPreviewBody`, script-view.tsx) computes
	 *  it once from its own `comments` prop. */
	unresolvedCommentIds: Set<string>
): string {
	const wrapped = text.replace(ANNOTATION_PAIR_RE, (_match, kind: string, id: string, inner: string) => {
		const cls =
			`loom-sp-annotation-span loom-sp-annotation-span-${kind}` +
			(kind === 'comment' && unresolvedCommentIds.has(id) ? ' loom-sp-annotation-span-unresolved' : '');
		return `<span class="${cls}" data-loom-annotation-content="${id}">${inner}</span>`;
	});
	return stripAnnotationMarkers(wrapped);
}

// --- Title page ------------------------------------------------------------

/**
 * The title page. Fountain's own keys, so a script round-trips exactly through
 * Better Fountain / Highland / Fade In — there is no sidecar for these.
 * `extra` keeps any key we don't model (and the original key order) so writing
 * the page back never drops what someone else put there.
 */
export interface TitlePage {
	title: string;
	credit: string;
	author: string;
	source: string;
	draftDate: string;
	contact: string;
	copyright: string;
	notes: string;
	/** Unmodelled keys, in the order they appeared. */
	extra: { key: string; value: string }[];
}

/** Whether the script carries a title page worth rendering as page 1. */
export function hasTitlePage(title: TitlePage): boolean {
	return title.title.trim() !== '' || title.author.trim() !== '' || title.credit.trim() !== '';
}

export function emptyTitlePage(): TitlePage {
	return {
		title: '',
		credit: '',
		author: '',
		source: '',
		draftDate: '',
		contact: '',
		copyright: '',
		notes: '',
		extra: [],
	};
}

/** Canonical key spellings, and the aliases Fountain accepts for them. */
const TITLE_KEYS: { field: keyof TitlePage; key: string; aliases: string[] }[] = [
	{ field: 'title', key: 'Title', aliases: [] },
	{ field: 'credit', key: 'Credit', aliases: [] },
	{ field: 'author', key: 'Author', aliases: ['authors'] },
	{ field: 'source', key: 'Source', aliases: [] },
	{ field: 'draftDate', key: 'Draft date', aliases: ['draft'] },
	{ field: 'contact', key: 'Contact', aliases: [] },
	{ field: 'copyright', key: 'Copyright', aliases: [] },
	{ field: 'notes', key: 'Notes', aliases: [] },
];

function titleFieldFor(key: string): keyof TitlePage | null {
	const k = key.trim().toLowerCase();
	for (const entry of TITLE_KEYS) {
		if (entry.key.toLowerCase() === k || entry.aliases.includes(k)) return entry.field;
	}
	return null;
}

const TITLE_KEY_RE = /^([A-Za-z][A-Za-z ]*):(.*)$/;

const isKnownTitleKey = (line: string): boolean => titleFieldFor(TITLE_KEY_RE.exec(line)?.[1] ?? '') !== null;

/** Whether a title page can begin with this line. Many scripts open with `FADE IN:`,
 *  so without a value only a known key counts, or one with indented lines under it. */
function opensTitlePage(lines: string[], i: number): boolean {
	const m = TITLE_KEY_RE.exec(lines[i]);
	return !!m && (m[2].trim() !== '' || isKnownTitleKey(lines[i]) || /^\s+\S/.test(lines[i + 1] ?? ''));
}

/**
 * Splits the title page off the body. A title page exists only if the very
 * first non-empty line is a `Key:` line; otherwise the whole text is body
 * (a script can legitimately start straight into a scene).
 *
 * Values may continue on following indented lines, which is how multi-line
 * Contact/Notes blocks are written.
 */
export function splitTitlePage(lines: string[]): { title: TitlePage; bodyStart: number } {
	const title = emptyTitlePage();
	let i = 0;
	while (i < lines.length && lines[i].trim() === '') i++;
	if (i >= lines.length || !opensTitlePage(lines, i)) return { title, bodyStart: 0 };

	const raw: { key: string; value: string }[] = [];
	let current: { key: string; value: string } | null = null;
	for (; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim() === '') {
			// A blank line ends the title page, unless a known key follows.
			let j = i + 1;
			while (j < lines.length && lines[j].trim() === '') j++;
			if (j >= lines.length || !isKnownTitleKey(lines[j])) {
				i = j;
				break;
			}
			i = j - 1;
			continue;
		}
		const m = TITLE_KEY_RE.exec(line);
		if (m) {
			current = { key: m[1].trim(), value: m[2].trim() };
			raw.push(current);
		} else if (current) {
			// Indented continuation of the previous value.
			current.value = current.value === '' ? line.trim() : `${current.value}\n${line.trim()}`;
		} else {
			break;
		}
	}

	for (const entry of raw) {
		const field = titleFieldFor(entry.key);
		if (field && field !== 'extra') title[field] = entry.value;
		else title.extra.push(entry);
	}
	return { title, bodyStart: i };
}

/** Renders a title page back to Fountain lines (empty fields are omitted). */
export function renderTitlePage(title: TitlePage): string[] {
	const out: string[] = [];
	const push = (key: string, value: string) => {
		if (value.trim() === '') return;
		const parts = value.split('\n');
		out.push(`${key}: ${parts[0]}`);
		// Continuations are indented, which is what marks them as part of the
		// same value rather than a new key.
		for (const extra of parts.slice(1)) out.push(`\t${extra}`);
	};
	for (const entry of TITLE_KEYS) push(entry.key, title[entry.field] as string);
	for (const entry of title.extra) push(entry.key, entry.value);
	return out;
}

// --- Elements --------------------------------------------------------------

export type ElementType =
	| 'scene-heading'
	| 'action'
	| 'character'
	| 'dialogue'
	| 'parenthetical'
	| 'transition'
	| 'section'
	| 'synopsis'
	| 'centered'
	| 'lyrics'
	| 'page-break';

export interface FountainElement {
	type: ElementType;
	/** Display text: forcing marks (`.`/`!`/`@`/`>`), scene numbers and loom ids removed. */
	text: string;
	/** 0-based line index in the file. */
	line: number;
	/** Sections only: 1 for `#`, 2 for `##`, … */
	level?: number;
	/** Characters only: `(V.O.)`-style extension, without the parentheses. */
	extension?: string;
	/** Characters only: `^` — this block plays alongside the previous one. */
	dual?: boolean;
	/** Scene headings only: production number from `#7#`, without the hashes. */
	sceneNumber?: string;
	/** Page breaks only: hidden `[[loom:…]]` marker, like a scene/section
	 *  heading's — see `ParsedScript.pageBreaks`. */
	loomId?: string | null;
	/** 1-based page this element renders on. Derived on every parse, never
	 *  stored — see the pagination note at the top of the file. */
	page?: number;
}

/** A scene heading's parts. `INT. HOUSE - DAY` → `INT.` + `HOUSE` + `DAY`. */
export interface SceneHeadingParts {
	/** `INT.`, `EXT.`, `EST.`, `INT./EXT.`, … as written; '' for a forced heading. */
	intExt: string;
	/** The place, uppercased as written — what resolves to a Location entity. */
	location: string;
	/** Trailing time of day (`DAY`, `NIGHT`, `CONTINUOUS`, …), or ''. */
	timeOfDay: string;
	/** Production scene number from `#7#`, or ''. */
	sceneNumber: string;
	/** Our hidden `[[loom:…]]` id, or null when the heading has none yet. */
	loomId: string | null;
}

/**
 * Scene-heading prefixes. A line starting with one of these (followed by a
 * space or a period) and preceded by a blank line is a scene heading; a leading
 * `.` forces one for anything else (`.BLACK SCREEN`).
 */
/** The scene-heading prefixes a Writer project offers, per its script
 *  language, each with the key that picks it in the prefix dropdown (the
 *  parser accepts every language's prefixes and more spellings,
 *  `SCENE_PREFIXES`). */
export const HEADING_PREFIX_KEYS = {
	en: [
		['i', 'INT.'],
		['e', 'EXT.'],
		['/', 'INT./EXT.'],
		['s', 'EST.'],
	],
	ru: [
		['и', 'ИНТ.'],
		['н', 'НАТ.'],
		['/', 'ИНТ./НАТ.'],
	],
} as const satisfies Record<string, readonly (readonly [string, string])[]>;
export type ScriptLanguage = keyof typeof HEADING_PREFIX_KEYS;
export const SCRIPT_LANGUAGES = Object.keys(HEADING_PREFIX_KEYS) as ScriptLanguage[];

export function headingPrefixes(lang: ScriptLanguage): string[] {
	return HEADING_PREFIX_KEYS[lang].map(([, prefix]) => prefix);
}

export function headingPrefixForKey(key: string, lang: ScriptLanguage): string | null {
	return HEADING_PREFIX_KEYS[lang].find(([k]) => k === key.toLowerCase())?.[1] ?? null;
}

const SCENE_PREFIXES = [
	'INT./EXT.', 'INT/EXT.', 'INT./EXT', 'I/E.', 'I/E', 'INT.', 'EXT.', 'EST.', 'INT', 'EXT', 'EST',
	'ИНТ./НАТ.', 'ИНТ/НАТ.', 'ИНТ./НАТ', 'ИНТ.', 'НАТ.', 'ИНТ', 'НАТ',
];

/** Prefixes Fountain itself reads as a scene heading; any other prefix is
 *  written behind a forcing `.` so other Fountain apps still see a heading. */
const FOUNTAIN_PREFIX_RE = /^(INT|EXT|EST|I\/E)/;

/** The scene-heading prefix a line starts with, or null. */
export function scenePrefixOf(line: string): string | null {
	const upper = line.trim().toUpperCase();
	for (const prefix of SCENE_PREFIXES) {
		if (!upper.startsWith(prefix)) continue;
		const rest = upper.slice(prefix.length);
		// "INTERIOR" must not match "INT" — the prefix has to end the word.
		if (rest !== '' && !rest.startsWith(' ') && !rest.startsWith('.')) continue;
		// "Нат" is also a name, so without its dot this one counts in capitals only.
		if (/^[А-Я]+$/.test(prefix) && !rest.startsWith('.') && !line.trim().startsWith(prefix)) continue;
		return prefix;
	}
	return null;
}

/**
 * Parses a scene-heading line into its parts.
 *
 * The time of day is split on the LAST ` - `, because a location can legitimately
 * contain a hyphen (`INT. SAINT-GERMAIN CAFE - NIGHT`). Note the separator is a
 * hyphen: Fountain has no em-dash form. A sublocation without a time of day
 * ends in one more hyphen (`INT. HOUSE - CELLAR -`), or it would read as the time.
 */
export function parseSceneHeading(rawLine: string): SceneHeadingParts {
	let line = rawLine.trim();
	// A comment/alt-text marker can legitimately wrap a whole heading (or sit
	// mid-heading) — stripped FIRST so every caller that hands this function
	// the raw source line (several do, reading straight from `lines[]`) gets
	// correct INT./EXT./location/time parsing regardless, without each of
	// them needing to remember to pre-strip it themselves.
	line = line.replace(ANNOTATION_MARKER_RE, '').trim();
	const loomId = readLoomId(line);
	line = line.replace(LOOM_ID_RE_G, '').trim();

	// Production scene number, at the END of the line: `INT. HOUSE - DAY #7#`.
	let sceneNumber = '';
	const numMatch = SCENE_NUMBER_RE.exec(line);
	if (numMatch) {
		sceneNumber = numMatch[1].trim();
		line = line.slice(0, numMatch.index).trim();
	}

	let intExt = '';
	if (line.startsWith('.') && !line.startsWith('..')) line = line.slice(1).trim(); // forced heading
	const prefix = scenePrefixOf(line);
	if (prefix) {
		intExt = line.slice(0, prefix.length).trim().toUpperCase();
		if (!intExt.endsWith('.')) intExt += '.';
		line = line.slice(prefix.length).replace(/^\.?\s*/, '').trim();
	}

	let location = line.replace(/ -$/, '');
	let timeOfDay = '';
	const dash = location === line ? line.lastIndexOf(' - ') : -1;
	if (dash > 0) {
		location = line.slice(0, dash).trim();
		timeOfDay = line.slice(dash + 3).trim();
	}
	return { intExt, location, timeOfDay, sceneNumber, loomId };
}

/** A scene heading as it's shown and printed. */
const headingText = (parts: SceneHeadingParts): string =>
	renderSceneHeading({ ...parts, sceneNumber: '', loomId: null }).replace(/^\.| -$/g, '');

/** Rebuilds a heading line from its parts (loom id appended last). */
export function renderSceneHeading(parts: SceneHeadingParts): string {
	const head =
		parts.intExt === ''
			? `.${parts.location}`
			: `${FOUNTAIN_PREFIX_RE.test(parts.intExt) ? '' : '.'}${parts.intExt} ${parts.location}`;
	let line = parts.timeOfDay !== '' ? `${head} - ${parts.timeOfDay}` : parts.location.includes(' - ') ? `${head} -` : head;
	if (parts.sceneNumber !== '') line += ` #${parts.sceneNumber}#`;
	if (parts.loomId !== null) line += ` [[loom:${parts.loomId}]]`;
	return line;
}

const CHARACTER_EXT_RE = /\(([^)]*)\)\s*\^?\s*$/;
const SCENE_NUMBER_RE = /#([^#\s][^#]*)#\s*$/;

/** Whether text is in capitals, in any alphabet that has them. One without
 *  (Arabic, Japanese) never is: a cue there needs its forcing `@`. */
export function isCapitals(text: string): boolean {
	return text === text.toUpperCase() && text !== text.toLowerCase();
}

/** Whether a line reads as a character cue. */
function looksLikeCharacter(line: string): boolean {
	return isCapitals(line.replace(CHARACTER_EXT_RE, '').replace(/\^\s*$/, '').trim());
}

/** Transitions are uppercase and end in `TO:` (`CUT TO:`, `DISSOLVE TO:`). */
function looksLikeTransition(line: string): boolean {
	const text = line.trim();
	return isCapitals(text) && /TO:$/.test(text);
}

/** Strips Fountain's own generic inline `[[note]]` syntax from displayed
 *  action/character/dialogue text — but never our own
 *  `[[loom:…]]`/`[[loom-comment:…]]`/`[[loom-alt:…]]` markers: `element.text`
 *  keeps them so the Pages preview (`wrapAnnotationMarkersForDisplay`) can
 *  still find comment/alt-text spans. */
function stripAnnotations(text: string): string {
	return text.replace(/\[\[(?!\/?loom[-:])[\s\S]*?\]\]/g, '').trim();
}

// --- Pagination ------------------------------------------------------------

/**
 * US screenplay metrics at 12pt Courier (10 characters per inch). Fountain
 * itself says nothing about pages — these are the standard render widths, and
 * they're what makes a page count mean roughly a minute of screen time.
 */
const LINES_PER_PAGE = 55;
const WIDTH: Record<ElementType, number> = {
	'scene-heading': 61,
	action: 61,
	character: 38,
	dialogue: 35,
	parenthetical: 26,
	transition: 61,
	section: 61,
	synopsis: 61,
	centered: 61,
	lyrics: 35,
	'page-break': 61,
};

/** How many rendered lines an element occupies once wrapped to its width. */
function renderedLines(element: FountainElement): number {
	// Sections and synopses are structural — they never reach the page.
	if (element.type === 'section' || element.type === 'synopsis') return 0;
	const width = WIDTH[element.type] ?? 61;
	const text = element.text;
	if (text.trim() === '') return 1;
	// Wrap on words, the way a renderer would.
	let lines = 0;
	for (const paragraph of text.split('\n')) {
		let used = 0;
		let count = 1;
		for (const word of paragraph.split(/\s+/).filter((w) => w !== '')) {
			const need = used === 0 ? word.length : used + 1 + word.length;
			if (need > width) {
				count++;
				used = word.length;
			} else {
				used = need;
			}
		}
		lines += count;
	}
	return lines;
}

// --- Scenes ----------------------------------------------------------------

export interface ParsedScene extends SceneHeadingParts {
	/** Heading as displayed (no scene number, no loom id). */
	heading: string;
	/** 0-based line of the heading. */
	line: number;
	/** 0-based line after the scene's last line (exclusive). */
	endLine: number;
	/** Enclosing section titles, outermost first — the acts a scene sits in. */
	sectionPath: string[];
	/** 1-based page the scene starts on. Derived, never stored. */
	firstPage: number;
	/** 1-based page the scene ends on. */
	lastPage: number;
	/** Character cues speaking in this scene, in first-appearance order. */
	characters: string[];
	/** 1-based position in the script, ignoring sections. */
	index: number;
	/** The nearest enclosing branch-tagged section's own loom id, or `null`
	 *  when this scene isn't inside a branch — the deepest ancestor with a
	 *  `branchGroup`, not just its immediate parent (a branch can nest inside
	 *  ordinary untagged sub-sections). */
	branchLoomId: string | null;
}

export interface ParsedSection {
	level: number;
	text: string;
	line: number;
	/** Hidden `[[loom:…]]` marker, like a scene heading's — what ties a top-level
	 *  section to its Act note across a rename or a move. */
	loomId: string | null;
	/** The branch group this section belongs to, from a `= branch: <id>`
	 *  synopsis line directly beneath its heading (no blank line) — an
	 *  ordinary nested `##`/`###` that ISN'T tagged has `branchGroup: null`
	 *  and is just structure, never a branch. Any number of sibling sections
	 *  sharing the same group id form one narrative choice point. */
	branchGroup: string | null;
}

/**
 * A page break (`===`) recognized as sitting BETWEEN two top-level acts —
 * see the derivation in `parseFountain` for the exact rule. A page break
 * anywhere else (mid-scene, between two scenes in the same act, right
 * after an act heading before its own first scene) is plain content and
 * never appears here.
 */
export interface ParsedPageBreak {
	line: number;
	/** Hidden `[[loom:…]]` marker, like a scene/section heading's — assigned
	 *  additively by `ensureSceneIds` once recognized, same lifecycle a scene
	 *  or act id has. */
	loomId: string | null;
}

export interface ParsedScript {
	titlePage: TitlePage;
	/** 0-based line the body starts on (after any title page). */
	bodyStart: number;
	lineCount: number;
	elements: FountainElement[];
	scenes: ParsedScene[];
	sections: ParsedSection[];
	/** Act-boundary page breaks — see `ParsedPageBreak`. */
	pageBreaks: ParsedPageBreak[];
	/** Distinct character cues across the script, alphabetical. */
	characters: string[];
	/** Distinct scene locations across the script, alphabetical. */
	locations: string[];
	/** Total derived page count. */
	pages: number;
}

/**
 * Parses a whole `.fountain` file.
 *
 * The element rules that actually matter, since they're the ones easy to get
 * wrong: a scene heading needs a blank line before it; a CHARACTER cue is an
 * uppercase line with a blank line before **and a non-blank line after** — that
 * trailing condition is the only thing separating `SARAH` from `CUT TO:`.
 */
export function parseFountain(text: string): ParsedScript {
	// What's inside `/* … */` counts as not there; the lines keep their numbers.
	const lines = text.replace(/\/\*[\s\S]*?\*\//g, (cut) => cut.replace(/[^\n]/g, '')).split(/\r?\n/);
	const { title, bodyStart } = splitTitlePage(lines);

	const elements: FountainElement[] = [];
	const sections: ParsedSection[] = [];

	const isBlank = (i: number) => i < 0 || i >= lines.length || lines[i].trim() === '';

	let i = bodyStart;
	while (i < lines.length) {
		const rawLine = lines[i];
		const line = rawLine.trim();
		// Every classification test below (`startsWith`, `scenePrefixOf`,
		// `looksLikeCharacter`/`looksLikeTransition`'s uppercase check) has to
		// see PAST a comment/alt-text marker — one can legitimately open right
		// at a line's start (commenting a whole scene heading or character cue
		// is ordinary), and without this the real content gets pushed out of
		// position and silently misclassified as plain action text. `cls` is
		// `line` with every marker token removed EXACTLY (no whitespace
		// swallowed, since a marker can sit mid-sentence) — used only for
		// classification/extraction here; nothing below needs the original
		// `line` back once `cls` exists, since `stripAnnotations` already
		// strips ANY `[[...]]` from action/character/dialogue text regardless
		// of position, and `parseSceneHeading` now strips markers internally.
		const cls = line.replace(ANNOTATION_MARKER_RE, '');
		// A loom-marker-preserving view of the line, for EXTRACTING `text` on the
		// element types that slice straight from it (synopsis/centered/
		// transition/lyrics) so they keep their annotation markers too.
		// Classification stays on `cls`, so a marker at a line's start can't
		// throw off the `startsWith` checks.
		const clsKeepLoom = stripAnnotations(line);

		if (line === '') {
			i++;
			continue;
		}

		// Page break: three or more `=`, optionally carrying a hidden loom id
		// (only ones recognized as sitting BETWEEN acts ever get one — see
		// the `pageBreaks` derivation below). Checked before synopsis, `=`.
		if (PAGE_BREAK_RE.test(cls.replace(LOOM_ID_RE_G, '').trim())) {
			elements.push({ type: 'page-break', text: '', line: i, loomId: readLoomId(rawLine) });
			i++;
			continue;
		}
		// Section — structural only, never exported. This is why an act that
		// must appear in the PDF also needs a centered-bold title. Like every
		// heading it needs a title or an id: a bare `#` is still being typed.
		const level = /^#*/.exec(cls)?.[0].length ?? 0;
		const loomId = readLoomId(line);
		const sectionTitle = cls.slice(level).replace(LOOM_ID_RE_G, '').trim();
		if (level > 0 && (sectionTitle !== '' || loomId !== null)) {
			// A `= branch: <id>` tag directly beneath (no blank line) — consumed
			// here rather than left to fall through to the generic synopsis
			// handling below, so it doesn't also surface as a floating note.
			let branchGroup: string | null = null;
			let consumed = 1;
			if (i + 1 < lines.length) {
				const branchMatch = BRANCH_TAG_RE.exec(lines[i + 1].trim());
				if (branchMatch) {
					branchGroup = branchMatch[1].trim();
					consumed = 2;
				}
			}
			const heading: ParsedSection = {
				level,
				text: sectionTitle,
				line: i,
				loomId,
				branchGroup,
			};
			sections.push(heading);
			elements.push({ type: 'section', text: heading.text, line: i, level });
			i += consumed;
			continue;
		}
		if (cls.startsWith('=')) {
			elements.push({ type: 'synopsis', text: clsKeepLoom.slice(1).trim(), line: i });
			i++;
			continue;
		}
		// Centered: `> text <`. Must be checked before forced transitions.
		if (cls.startsWith('>') && cls.endsWith('<')) {
			elements.push({ type: 'centered', text: clsKeepLoom.slice(1, -1).trim(), line: i });
			i++;
			continue;
		}
		if (cls.startsWith('>')) {
			elements.push({ type: 'transition', text: clsKeepLoom.slice(1).trim(), line: i });
			i++;
			continue;
		}
		if (cls.startsWith('!')) {
			elements.push({ type: 'action', text: stripAnnotations(clsKeepLoom.slice(1)), line: i });
			i++;
			continue;
		}
		if (cls.startsWith('~')) {
			elements.push({ type: 'lyrics', text: clsKeepLoom.slice(1).trim(), line: i });
			i++;
			continue;
		}

		// Scene heading: a prefix, or a forcing `.` before a letter or digit (never an
		// ellipsis), with a blank line before it, and a place or an id behind it.
		const forced = loomId !== null ? /^\.(?!\.)/.test(cls) : /^\.[\p{L}\p{N}]/u.test(cls);
		const parts = (forced || scenePrefixOf(cls) !== null) && isBlank(i - 1) ? parseSceneHeading(line) : null;
		if (parts && (parts.location !== '' || loomId !== null)) {
			// DISPLAY text: the hidden loom id and the forcing `.` are stripped,
			// so nothing that renders this (preview, HTML export) can leak the
			// id. The scene derivation below re-parses the RAW line instead, and
			// that is where the id is read from.
			elements.push({
				type: 'scene-heading',
				text: headingText(parts),
				line: i,
				sceneNumber: parts.sceneNumber || undefined,
			});
			i++;
			continue;
		}

		// Character cue: uppercase, blank line before, non-blank line after.
		// `@[` is an entity link (see ENTITY_LINK_RE above), not a forced cue.
		const forcedCharacter = cls.startsWith('@') && cls.charAt(1) !== '[';
		const cueLine = forcedCharacter ? cls.slice(1).trim() : cls;
		if (
			(forcedCharacter || (looksLikeCharacter(cueLine) && !looksLikeTransition(cueLine))) &&
			isBlank(i - 1) &&
			!isBlank(i + 1)
		) {
			const dual = /\^\s*$/.test(cueLine);
			const withoutDual = cueLine.replace(/\^\s*$/, '').trim();
			const extension = CHARACTER_EXT_RE.exec(withoutDual)?.[1].trim();
			const name = stripAnnotations(withoutDual.replace(CHARACTER_EXT_RE, '')).trim();
			elements.push({ type: 'character', text: name, line: i, extension, dual });
			i++;
			// Everything up to the next blank line belongs to this cue. Per the
			// Fountain spec, successive dialogue lines are NOT separate
			// paragraphs the way action lines are — they're one continuous
			// speech, so consecutive non-parenthetical lines are joined into a
			// single dialogue element (only a parenthetical breaks the run).
			let dialogue: string[] = [];
			let dialogueLine = i;
			const flushDialogue = () => {
				if (dialogue.length === 0) return;
				elements.push({ type: 'dialogue', text: dialogue.join('\n'), line: dialogueLine });
				dialogue = [];
			};
			while (i < lines.length && lines[i].trim() !== '') {
				const block = lines[i].trim();
				// Same reasoning as the outer `cls` — a fully-commented
				// parenthetical (`[[loom-comment:x]](beat)[[/loom-comment:x]]`)
				// no longer starts/ends with its parens once wrapped, so the
				// classification test needs the marker-stripped view too; the
				// stored text uses it as well, same as every other element type.
				const blockCls = block.replace(ANNOTATION_MARKER_RE, '');
				if (blockCls.startsWith('(') && blockCls.endsWith(')')) {
					flushDialogue();
					elements.push({ type: 'parenthetical', text: blockCls, line: i });
					dialogueLine = i + 1;
				} else {
					if (dialogue.length === 0) dialogueLine = i;
					dialogue.push(stripAnnotations(block));
				}
				i++;
			}
			flushDialogue();
			continue;
		}

		// Unforced transition: uppercase, ends in TO:, blank lines both sides.
		if (looksLikeTransition(cls) && isBlank(i - 1) && isBlank(i + 1)) {
			elements.push({ type: 'transition', text: cls, line: i });
			i++;
			continue;
		}

		const action = stripAnnotations(rawLine);
		if (action !== '') elements.push({ type: 'action', text: action, line: i });
		i++;
	}

	// --- Derive scenes, their page ranges and their casts --------------------
	//
	// Page numbers are computed here and thrown away with the parse: nothing is
	// stored, so adding five pages to an earlier scene shifts every later scene
	// automatically, which is the whole point.
	const scenes: ParsedScene[] = [];
	const sectionStack: { level: number; text: string; loomId: string | null; branchGroup: string | null }[] = [];
	/** Pops every open branch frame off the top of `sectionStack`. */
	const closeBranchFrames = () => {
		while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].branchGroup !== null) sectionStack.pop();
	};
	// Built once rather than `sections.find(...)` per section element below —
	// `sections` was already fully collected in the tokenizer pass above, so
	// re-scanning it per element would be an avoidable O(sections²).
	const sectionsByLine = new Map(sections.map((s) => [s.line, s]));
	let usedLines = 0;
	let current: ParsedScene | null = null;

	const closeScene = (endLine: number) => {
		if (!current) return;
		current.endLine = endLine;
		current.lastPage = Math.max(current.firstPage, Math.floor(usedLines / LINES_PER_PAGE) + 1);
		scenes.push(current);
		current = null;
	};

	for (const element of elements) {
		if (element.type === 'section') {
			while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].level >= (element.level ?? 1)) {
				sectionStack.pop();
			}
			const sec = sectionsByLine.get(element.line);
			sectionStack.push({
				level: element.level ?? 1,
				text: element.text,
				loomId: sec?.loomId ?? null,
				branchGroup: sec?.branchGroup ?? null,
			});
			continue;
		}
		if (element.type === 'synopsis' && isGatherText(element.text)) {
			// Closes whichever branch frame is currently open — doesn't close the
			// current SCENE (a gather resumes the same scene's main thread, it
			// never starts a new one) and creates no element of its own. This is
			// what keeps the text after a choice from counting as part of its last
			// branch (`branchLoomId`, below), as a new scene heading does.
			closeBranchFrames();
			continue;
		}
		if (element.type === 'page-break') {
			usedLines = Math.ceil((usedLines + 1) / LINES_PER_PAGE) * LINES_PER_PAGE;
			element.page = Math.floor(usedLines / LINES_PER_PAGE) + 1;
			continue;
		}
		element.page = Math.floor(usedLines / LINES_PER_PAGE) + 1;
		if (element.type === 'scene-heading') {
			closeScene(element.line);
			// A scene heading always belongs to the nearest REAL (non-branch)
			// section — a branch holds prose, never a further scene heading of
			// its own — so hitting one closes any currently open branch frame
			// first. Without this, a scene written right after a branch (once
			// its choice point has resolved) stayed nested inside that branch.
			closeBranchFrames();
			// From the raw line, so the loom id is seen — the element's own text
			// has already had it stripped for display.
			const parts = parseSceneHeading(lines[element.line]);
			current = {
				...parts,
				heading: headingText(parts),
				line: element.line,
				endLine: element.line + 1,
				sectionPath: sectionStack.map((s) => s.text),
				firstPage: Math.floor(usedLines / LINES_PER_PAGE) + 1,
				lastPage: Math.floor(usedLines / LINES_PER_PAGE) + 1,
				characters: [],
				index: scenes.length + 1,
				branchLoomId: [...sectionStack].reverse().find((s) => s.branchGroup !== null)?.loomId ?? null,
			};
		}
		if (current && element.type === 'character' && !current.characters.includes(element.text)) {
			current.characters.push(element.text);
		}
		// Elements are separated by a blank line in the render.
		usedLines += renderedLines(element) + (element.type === 'dialogue' || element.type === 'parenthetical' ? 0 : 1);
	}
	closeScene(lines.length);

	const characters = [
		...new Set(elements.filter((e) => e.type === 'character').map((e) => e.text)),
	].sort((a, b) => a.localeCompare(b));
	const locations = [...new Set(scenes.map((s) => s.location).filter((l) => l !== ''))].sort((a, b) =>
		a.localeCompare(b)
	);

	// A page break counts as sitting BETWEEN acts — and is promoted to its
	// own Outline entry — only when the next NON-page-break element (blanks
	// are already skipped everywhere in `elements`; several page breaks in a
	// row are skipped too, so a whole run is judged as one unit) is a
	// top-level act heading, or there simply isn't one (end of file).
	// Anywhere else — between two scenes, mid-scene, right after an act
	// heading before its own first scene — it's plain content and stays
	// exactly where it was typed.
	const pageBreaks: ParsedPageBreak[] = [];
	elements.forEach((el, idx) => {
		if (el.type !== 'page-break') return;
		let j = idx;
		while (j + 1 < elements.length && elements[j + 1].type === 'page-break') j++;
		const next = elements[j + 1];
		const isBoundary = !next || (next.type === 'section' && next.level === 1);
		if (isBoundary) pageBreaks.push({ line: el.line, loomId: el.loomId ?? null });
	});

	return {
		titlePage: title,
		bodyStart,
		lineCount: lines.length,
		elements,
		scenes,
		sections,
		pageBreaks,
		characters,
		locations,
		pages: Math.max(1, Math.floor(usedLines / LINES_PER_PAGE) + 1),
	};
}

/**
 * Gives every scene heading, act-tracking section, and act-boundary
 * page break a `[[loom:…]]` id, returning the rewritten text.
 *
 * This is the one write that has to happen before scenes can be mirrored into
 * entity notes — an id is what survives a rename-and-move that heuristics would
 * lose. It only ever ADDS: an existing id is never changed or removed, so the
 * operation is idempotent and safe to run on every load.
 */
/** Every loom id anywhere across the given groups (scenes/sections/page
 *  breaks, or prose's acts/chapters/page breaks — anything sharing the one
 *  `[[loom:…]]` namespace within its own document) — shared by fountain.ts's
 *  `allLoomIds` and prose.ts's `allBookLoomIds` so a fresh id always checks
 *  against every group at once, whichever format it's issued for. */
export function collectLoomIds(...groups: { loomId: string | null }[][]): Set<string> {
	return new Set(
		groups
			.flat()
			.map((s) => s.loomId)
			.filter((id): id is string => id !== null)
	);
}

/** Every loom id currently in use anywhere in the script — scenes, sections
 *  (acts and branch-tagged sub-sections), and act-boundary page
 *  breaks all share one `[[loom:…]]` namespace, so any op that's about to
 *  hand out a fresh id has to check against all three first. */
function allLoomIds(parsed: ParsedScript): Set<string> {
	return collectLoomIds(parsed.scenes, parsed.sections, parsed.pageBreaks);
}

/** A fresh id guaranteed not to collide with anything in `seen` —
 *  `newSceneId()`'s own collision-resistance is already high, but every id
 *  already in the document is a hard constraint regardless (a genuine
 *  duplicate would silently conflate two different things), so every
 *  id-issuing op re-rolls against the document's actual current ids. Shared
 *  by fountain.ts (scenes/sections/page breaks) and prose.ts (acts/chapters/
 *  page breaks) — the collision check is format-agnostic. */
export function freshLoomId(seen: Set<string>): string {
	let id = newSceneId();
	while (seen.has(id)) id = newSceneId();
	idsMadeHere.add(id);
	return id;
}

const idsMadeHere = new Set<string>();

/** Whether `id` was made since the plugin loaded: its heading is new, so a
 *  note missing for it hasn't been made yet, never deleted. */
export function isNewLoomId(id: string): boolean {
	return idsMadeHere.has(id);
}

/** Everything in the script that carries an id of its own: scenes, acts, branches and
 *  the page breaks between acts. An act needs one for the same reason a scene does (a
 *  renamed and moved heading must keep its note), a branch because a scene's
 *  `loomSceneBranch` points at it. A page break inside a scene is plain text. */
function markable(parsed: ParsedScript): { line: number; loomId: string | null }[] {
	return [
		...parsed.scenes,
		...parsed.sections.filter((s) => s.level === 1 || s.branchGroup !== null),
		...parsed.pageBreaks,
	];
}

/** Whether something in the script waits for its id (`ensureSceneIds`). */
export function lacksIds(parsed: ParsedScript): boolean {
	return markable(parsed).some((m) => m.loomId === null);
}

export function ensureSceneIds(text: string): { text: string; changed: boolean } {
	return stampMissingIds(text, markable(parseFountain(text)));
}

/** Gives a new id to every one of the `marked` headings that has none of its own:
 *  none at all, or that of a heading above it (one copied in another app). */
export function stampMissingIds(
	text: string,
	marked: { line: number; loomId: string | null }[]
): { text: string; changed: boolean } {
	const seen = new Set<string>();
	const missing: number[] = [];
	for (const { line, loomId } of marked.sort((a, b) => a.line - b.line)) {
		if (loomId === null || seen.has(loomId)) missing.push(line);
		else seen.add(loomId);
	}
	if (missing.length === 0) return { text, changed: false };
	const lines = text.split(/\r?\n/);
	for (const line of missing) {
		const id = freshLoomId(seen);
		seen.add(id);
		lines[line] = `${stripLoomIds(lines[line]).trimEnd()} [[loom:${id}]]`;
	}
	return { text: lines.join('\n'), changed: true };
}

/** The first non-blank line after a section heading — after its `= branch:`
 *  tag line too, when `skipTag` — and whether it's a printed `>**…**<` label. */
function labelAfter(lines: string[], sectionLine: number, skipTag: boolean): { at: number; isLabel: boolean } {
	let at = sectionLine + 1;
	if (skipTag && at < lines.length && BRANCH_TAG_RE.test(lines[at].trim())) at++;
	while (at < lines.length && lines[at].trim() === '') at++;
	return { at, isLabel: at < lines.length && /^>.*<$/.test(lines[at].trim()) };
}

/** Removes `lines[at]` and the blank line directly above it, if that blank
 *  sits above `floor`. */
function removeLineAndBlankAbove(lines: string[], at: number, floor = 0): void {
	const from = at > floor && lines[at - 1]?.trim() === '' ? at - 1 : at;
	lines.splice(from, at - from + 1);
}

/** What each act prints right under its heading (its centred line, without marks), by the
 *  act's loom id: a script from elsewhere has its own, for the act's note to take over. */
export function printedActTitles(text: string): Map<string, string> {
	const lines = text.split(/\r?\n/);
	const titles = new Map<string, string>();
	for (const section of parseFountain(text).sections) {
		if (section.level !== 1 || section.loomId === null) continue;
		const { at, isLabel } = labelAfter(lines, section.line, false);
		if (!isLabel) continue;
		const title = lines[at].trim().slice(1, -1).replace(/\*+/g, '').replace(/^[_\s]+|[_\s]+$/g, '');
		if (title !== '') titles.set(section.loomId, title);
	}
	return titles;
}

/**
 * Writes each act's display title into the script as a centered-bold line
 * under its section.
 *
 * Fountain sections never export, so an act title that has to appear in the
 * PDF must be emitted separately — `>**ACT ONE**<` is the convention. That
 * makes the note's `loomDisplayTitle` the source of truth for this one line,
 * and this function is what keeps the script matching it. Passing '' removes
 * the line again.
 *
 * Only ever touches the centered line directly beneath a section, so nothing
 * else in the script can be disturbed.
 */
export function applyDisplayTitles(
	text: string,
	/** Display title per top-level section loom id; '' or absent removes it. */
	titles: Map<string, string>
): string {
	const parsed = parseFountain(text);
	const lines = text.split(/\r?\n/);
	// Back to front, so earlier line numbers stay valid as lines are spliced.
	const sections = parsed.sections
		.filter((sec) => sec.level === 1 && sec.loomId !== null)
		.sort((a, b) => b.line - a.line);

	for (const section of sections) {
		const wanted = (titles.get(section.loomId as string) ?? '').trim();
		// The centered line immediately below, skipping blanks.
		const { at, isLabel } = labelAfter(lines, section.line, false);
		const existing = isLabel ? at : -1;

		if (wanted === '') {
			if (existing !== -1) {
				lines.splice(existing, lines[existing + 1]?.trim() === '' ? 2 : 1);
			}
			continue;
		}
		const rendered = `>**${wanted}**<`;
		if (existing !== -1) {
			if (lines[existing].trim() !== rendered) lines[existing] = rendered;
		} else {
			lines.splice(section.line + 1, 0, '', rendered);
		}
	}
	return lines.join('\n');
}

/**
 * Writes a printed marker under every branch-tagged section (`= branch:
 * <id>`) so an exported screenplay shows a visual separator between branches
 * instead of every branch's content running together with no indication a
 * choice point even exists — Fountain sections never export, same reasoning
 * as `applyDisplayTitles` for acts, but auto-derived from the section's
 * own title text rather than a note field (a branch has no backing note).
 * Kept in sync on every call, so renaming `## Branch A` to `## Branch A:
 * Fight` updates the printed line too.
 */
export function applyBranchLabels(text: string): string {
	const parsed = parseFountain(text);
	const lines = text.split(/\r?\n/);
	// Back to front, so earlier line numbers stay valid as lines are spliced.
	const sections = parsed.sections.filter((sec) => sec.branchGroup !== null).sort((a, b) => b.line - a.line);

	for (const section of sections) {
		// Past the `= branch: <id>` tag — real text in the file; the parser
		// only leaves it out of the rendered element stream.
		const { at, isLabel } = labelAfter(lines, section.line, true);
		const existing = isLabel ? at : -1;
		const wanted = `>**${section.text}**<`;
		if (existing !== -1) {
			if (lines[existing].trim() !== wanted) lines[existing] = wanted;
		} else {
			lines.splice(at, 0, '', wanted);
		}
	}
	return lines.join('\n');
}

/** The scene a line falls inside, or null. */
export function sceneAtLine(parsed: ParsedScript, line: number): ParsedScene | null {
	return parsed.scenes.find((s) => line >= s.line && line < sceneEndLine(parsed, s)) ?? null;
}

/** A scene EXCERPT's body starts after its own heading line (line 0), plus
 *  however many blank lines separate the two. This is the line-numbering
 *  translation between a heading-included excerpt (what `sceneScriptText`
 *  returns, and what Pages preview/pagination render from) and the
 *  heading-stripped BODY the live editor actually holds. */
export function sceneBodyLineOffset(excerpt: string): number {
	const afterHeading = excerpt.split('\n').slice(1);
	let blanks = 0;
	while (blanks < afterHeading.length && afterHeading[blanks].trim() === '') blanks++;
	// An all-blank body (a brand-new scene) has no first non-blank line:
	// clamp to the excerpt's own last line. One past it would point into
	// whatever follows in the whole document (the next scene's heading, a
	// page break, EOF) for every caller translating excerpt lines back.
	if (blanks >= afterHeading.length) return 1 + Math.max(afterHeading.length - 1, 0);
	return 1 + blanks;
}

/**
 * Scene loom ids currently backed by a heading in the script — what tells a
 * Scene note apart from an "orphan" (its heading was rewritten or deleted
 * directly in the script text, rather than through the Scene page's own
 * fields, which keep the same id across a rename). Shared by the Script
 * view's own orphan panel and the Scenes list's "Not in the script" filter,
 * so the two never drift.
 */
export function liveSceneIds(parsed: ParsedScript): Set<string> {
	return collectLoomIds(parsed.scenes);
}

/** Act (top-level section) loom ids currently backed by a `#` line —
 *  the Act equivalent of `liveSceneIds`. */
export function liveActIds(parsed: ParsedScript): Set<string> {
	return collectLoomIds(parsed.sections.filter((s) => s.level === 1));
}

// --- Rendering -------------------------------------------------------------

/**
 * An element's full display text. A character cue keeps its `(V.O.)`-style
 * extension, which the parser splits off into its own field — every renderer
 * has to put it back or the printed cue reads as a different character.
 */
export function elementText(element: FountainElement): string {
	if (element.type === 'character' && element.extension !== undefined && element.extension !== '') {
		return `${element.text} (${element.extension})`;
	}
	return element.text;
}

export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * Fountain's inline emphasis: `**bold**`, `*italic*`, `_underline_`. Applied
 * after escaping, so script text can contain `<` and `&` safely.
 *
 * A backslash-escaped `\*`, `\_` or `\\` (e.g. `Colour\_DP-01`) is swapped for
 * a placeholder before the emphasis regexes run, so it can never be mistaken
 * for a delimiter, then restored as the literal character afterward.
 */
export function renderInline(text: string): string {
	return withEscapes(
		text,
		(t) =>
			escapeHtml(t)
				.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
				.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
				.replace(/\*(.+?)\*/g, '<em>$1</em>')
				.replace(/_(.+?)_/g, '<u>$1</u>'),
		escapeHtml
	);
}

/** Runs `transform` with every backslash-escaped `\*`, `\_` or `\\` hidden
 *  behind a placeholder (so it can't open or close emphasis), then puts each
 *  escaped character back — without its backslash — through `restore`. */
export function withEscapes(
	text: string,
	transform: (text: string) => string,
	restore: (ch: string) => string = (ch) => ch
): string {
	const escapedChars: string[] = [];
	const withPlaceholders = text.replace(/\\([*_\\])/g, (_, ch: string) => {
		escapedChars.push(ch);
		return `\uE000${escapedChars.length - 1}\uE000`;
	});
	return transform(withPlaceholders).replace(/\uE000(\d+)\uE000/g, (_, i: string) => restore(escapedChars[Number(i)] ?? ''));
}

// --- Orphan prevention -------------------------------------------------

/**
 * English articles, one-letter words, and short prepositions/conjunctions \u2014
 * the class of "glue" word a compositor never wants left alone at the end of
 * a wrapped line (`...what does a` / `swear mean...` instead of `...what
 * does` / `a swear mean...`). Shared by every rendering surface that wraps
 * prose: the Pages-preview renderer (`preventOrphans`, below \u2014 glues with a
 * non-breaking space, safe since it's throwaway generated HTML/PDF text) and
 * the live-preview editor (`findOrphanPairs` \u2014 glues visually via a
 * `nowrap` decoration in `fountain-field.tsx` instead, since it must never
 * alter the actual document text).
 */
export const ORPHAN_WORDS = new Set([
	'a',
	'an',
	'the',
	'i',
	'of',
	'in',
	'on',
	'at',
	'by',
	'to',
	'up',
	'as',
	'is',
	'it',
	'or',
	'if',
	'so',
	'no',
	'and',
	'but',
	'nor',
	'yet',
	'for',
]);

const ORPHAN_PAIR_RE = /\b([A-Za-z]+)( )([A-Za-z]+)/g;

/** A page-break line: three or more `=`, nothing else once a loom id marker
 *  is stripped. Shared with prose.ts's own page-break recognition (identical
 *  rule, just applied to a different heading grammar). */
export const PAGE_BREAK_RE = /^={3,}$/;

/**
 * Finds every `<glue word> <next word>` run and returns the whole pair's
 * span (word, the space, and the following word) \u2014 for a caller that wants
 * to mark it non-breaking without touching the underlying text.
 */
export function findOrphanPairs(text: string): { from: number; to: number }[] {
	const spans: { from: number; to: number }[] = [];
	for (const m of text.matchAll(ORPHAN_PAIR_RE)) {
		if (!ORPHAN_WORDS.has(m[1].toLowerCase())) continue;
		spans.push({ from: m.index, to: m.index + m[0].length });
	}
	return spans;
}

/**
 * Replaces the space after a short "glue" word with a non-breaking space, so
 * wrapping can never strand it alone at the end of a line. For generated
 * preview text ONLY (call before `renderInline`) \u2014 never written
 * back into the script itself.
 */
export function preventOrphans(text: string): string {
	return text.replace(ORPHAN_PAIR_RE, (match, word: string) =>
		ORPHAN_WORDS.has(word.toLowerCase()) ? match.replace(' ', '\u00A0') : match
	);
}

// --- Import ----------------------------------------------------------------

/** Groups `pool` entries into order-preserving queues keyed by their
 *  normalized (trim + lowercase) heading/title — lets `reattachSceneIds`/
 *  `reattachSectionIds` claim the next unclaimed entry for a given heading in
 *  O(1) (`queue.shift()`) instead of a linear `pool.find` scan re-normalizing
 *  every remaining candidate for every incoming scene/section (O(n·m) over a
 *  reimport's full scene/section count, the exact case where this runs). */
function buildReattachQueues<T>(pool: T[], keyOf: (item: T) => string): Map<string, T[]> {
	const queues = new Map<string, T[]>();
	for (const item of pool) {
		const key = keyOf(item).trim().toLowerCase();
		const queue = queues.get(key);
		if (queue) queue.push(item);
		else queues.set(key, [item]);
	}
	return queues;
}

/** Appends `[[loom:<id>]]` to each target heading line whose text matches a
 *  `pool` entry (case-insensitive, each entry used once, in script order).
 *  Returns how many matched. */
function stampKnownIds(lines: string[], targets: { line: number; key: string }[], pool: { id: string; key: string }[]): number {
	const queues = buildReattachQueues(pool, (k) => k.key);
	let matched = 0;
	for (const t of targets) {
		const hit = queues.get(t.key.trim().toLowerCase())?.shift();
		if (!hit) continue;
		matched++;
		lines[t.line] = `${lines[t.line].trimEnd()} [[loom:${hit.id}]]`;
	}
	return matched;
}

/**
 * Re-attaches an incoming script's scenes to the ids they had before.
 *
 * This is the ONE place heuristic matching belongs: a script that went out
 * through export, got edited elsewhere and came back has had its `[[loom:…]]`
 * markers stripped, so there is nothing else left to match on. Everywhere else, identity is the marker and only the marker.
 *
 * Matching is conservative — an incoming scene claims an old id only when its
 * heading text is an exact (case-insensitive) match and that id hasn't already
 * been claimed, walking in script order so repeated headings ("INT. HOUSE -
 * DAY" three times) pair up in sequence rather than all grabbing the first.
 * Anything unmatched is left alone and simply becomes a new scene.
 */
export function reattachSceneIds(
	incoming: string,
	/** Existing scenes' ids keyed in script order: `{ id, heading }`. */
	known: { id: string; heading: string }[]
): { text: string; matched: number; added: number; orphaned: number } {
	const parsed = parseFountain(incoming);
	const lines = incoming.split(/\r?\n/);
	const taken = liveSceneIds(parsed);
	const matched = stampKnownIds(
		lines,
		parsed.scenes.filter((s) => s.loomId === null).map((s) => ({ line: s.line, key: s.heading })),
		known.filter((k) => !taken.has(k.id)).map((k) => ({ id: k.id, key: k.heading }))
	);
	return {
		text: lines.join('\n'),
		matched,
		added: parsed.scenes.length - matched - parsed.scenes.filter((s) => s.loomId !== null).length,
		orphaned: known.length - matched - [...taken].filter((id) => known.some((k) => k.id === id)).length,
	};
}

/**
 * Gives an incoming script's top-level sections (acts) the ids they had before: a
 * script exported, edited elsewhere and imported again has lost every `[[loom:…]]`
 * marker, and an act without its id would get a new note and leave the old one,
 * display title and all, behind.
 *
 * An incoming section takes an old id only on an exact title match (case aside),
 * walking in script order.
 */
export function reattachSectionIds(
	incoming: string,
	/** Existing acts' ids keyed in script order: `{ id, title }`. */
	known: { id: string; title: string }[]
): { text: string; matched: number } {
	const parsed = parseFountain(incoming);
	const lines = incoming.split(/\r?\n/);
	const taken = collectLoomIds(parsed.sections);
	const matched = stampKnownIds(
		lines,
		parsed.sections.filter((s) => s.level === 1 && s.loomId === null).map((s) => ({ line: s.line, key: s.text })),
		known.filter((k) => !taken.has(k.id)).map((k) => ({ id: k.id, key: k.title }))
	);
	return { text: lines.join('\n'), matched };
}

/**
 * Replaces a scene's body — everything after its heading line — leaving the
 * heading (and the hidden id on it) untouched.
 *
 * This is what lets a Scene page edit its own stretch of the script: the page
 * is a focused window onto the file, not a copy, so the heading stays owned by
 * the script and only the writing beneath it is editable from the note.
 */
export function replaceSceneBody(text: string, sceneId: string, body: string): string | null {
	const parsed = parseFountain(text);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	if (!scene) return null;
	const lines = text.split(/\r?\n/);
	const bodyLines = body.split('\n');
	// At least one trailing blank line, so whatever comes next (another
	// scene's heading, an act boundary) still parses as its own block — but
	// any extra ones the body already has are kept. The leading blank line
	// is unconditional: `body` never carries it (`sceneBodyOf` skips leading
	// blanks).
	if (bodyLines[bodyLines.length - 1]?.trim() !== '') bodyLines.push('');
	lines.splice(scene.line + 1, pageEndLine(parsed, scene) - scene.line - 1, '', ...bodyLines);
	return lines.join('\n');
}

/**
 * Where the text on a scene's page ends. A heading, act or page break without an id was
 * just typed into that text and stays part of it until the field is left and it gets
 * one (`ensureSceneIds`). If it ended the text at once, every further key would write
 * the whole text in front of what follows the heading again.
 */
function pageEndLine(parsed: ParsedScript, scene: ParsedScene): number {
	const ends = [...parsed.scenes, ...parsed.sections.filter((s) => s.level === 1), ...parsed.pageBreaks];
	return nextLineOf(
		scene.line,
		parsed.lineCount,
		ends.filter((e) => e.loomId !== null)
	);
}

/** The lines of the script on one scene's page, heading included, by its loom id; null
 *  when the script has no such scene. Trailing blank lines are kept: ones the user left
 *  at the end of a scene are real landing lines for the cursor. */
export function sceneScriptText(script: string | null, sceneId: string): string | null {
	if (script === null || sceneId === '') return null;
	const parsed = parseFountain(script);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	if (!scene) return null;
	return script.split(/\r?\n/).slice(scene.line, pageEndLine(parsed, scene)).join('\n');
}

/** What the field on a scene's page holds: `sceneScriptText` without the heading and
 *  the blank lines under it. */
export function sceneBody(script: string, sceneId: string): string | null {
	const excerpt = sceneScriptText(script, sceneId);
	return excerpt === null ? null : excerpt.split('\n').slice(sceneBodyLineOffset(excerpt)).join('\n');
}

/** What `reconcileScriptText` (below) decided to do — `'echo'`/`'adopt'`
 *  need no further action beyond updating the buffer's own bookkeeping;
 *  `'merged'`/`'local-wins'` both produce a NEW `text` that differs from
 *  what's now on disk and needs pushing back out via a flush. */
export type ScriptReconcileResult =
	| { kind: 'echo' }
	| { kind: 'adopt'; text: string }
	| { kind: 'merged'; text: string }
	| { kind: 'local-wins'; text: string };

/**
 * Folds a change of the script made outside this session (a sync, another app)
 * into the text in memory (`script-buffer.ts`), which may hold an edit that
 * isn't on disk yet.
 *
 * `lastFlushed` is the text as last written. A file that equals it is our own
 * write landing back, whatever tool the event came from.
 *
 * With nothing waiting, the file's text is taken as it is. Otherwise only the
 * scene whose page is open is merged (`activeRegion`, `registerActiveRegion`):
 * its body goes into the file's text, as `replaceSceneBody` does on the way
 * out, and anything else that was waiting gives way. With no scene open the
 * text in memory wins as a whole and goes out with the next flush. Both windows
 * are short: only what's typed in a scene waits for a pause, every other edit is
 * written at once.
 */
export function reconcileScriptText(
	local: string,
	lastFlushed: string,
	external: string,
	activeRegion: { sceneId: string } | null
): ScriptReconcileResult {
	if (external === lastFlushed) return { kind: 'echo' };
	if (local === lastFlushed) return { kind: 'adopt', text: external };
	if (activeRegion) {
		const localBody = sceneBody(local, activeRegion.sceneId);
		if (localBody !== null) {
			const merged = replaceSceneBody(external, activeRegion.sceneId, localBody);
			if (merged !== null) return { kind: 'merged', text: merged };
		}
	}
	return { kind: 'local-wins', text: local };
}

/** Removes a scene — heading and body — from the script entirely. */
export function removeScene(text: string, sceneId: string): string | null {
	const parsed = parseFountain(text);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	if (!scene) return null;
	const lines = text.split(/\r?\n/);
	lines.splice(scene.line, sceneEndLine(parsed, scene) - scene.line);
	return lines.join('\n');
}

/** Removes an act — its `#` section line and everything beneath it (every
 *  scene it holds included) — from the script entirely. Mirrors `removeScene`
 *  one level up, bounded by `nextTopSectionLine`, so it can never reach into
 *  the next act. */
export function removeAct(text: string, actId: string): string | null {
	const parsed = parseFountain(text);
	const section = parsed.sections.find((sec) => sec.level === 1 && sec.loomId === actId);
	if (!section) return null;
	const lines = text.split(/\r?\n/);
	const endLine = nextTopSectionLine(parsed, section.line) ?? lines.length;
	lines.splice(section.line, endLine - section.line);
	return lines.join('\n');
}

/** Removes an act-boundary page break — its one line, plus a following
 *  blank line if there is one (mirrors the same tidy-up `applyDisplayTitles`
 *  does removing its own centered-title line) — from the script entirely. */
export function removePageBreak(text: string, id: string): string | null {
	const parsed = parseFountain(text);
	const pb = parsed.pageBreaks.find((p) => p.loomId === id);
	if (!pb) return null;
	const lines = text.split(/\r?\n/);
	lines.splice(pb.line, lines[pb.line + 1]?.trim() === '' ? 2 : 1);
	return lines.join('\n');
}

/**
 * The line where a top-level section's content ends: the next top-level
 * section's own line, OR a qualifying act-boundary page break's line —
 * whichever comes first — or `null` when neither follows (the caller
 * substitutes the file's line count). A structural edit bounded to ONE
 * act must cap here rather than trusting a scene's `endLine` (the parser
 * extends the LAST scene's `endLine` to whatever scene heading comes next in
 * the WHOLE file, act boundary or not) — shared by every op that needs
 * "don't reach into the next act". Stopping at a page break too is what
 * keeps one from being swept into the PRECEDING act's own content (its
 * own scenes, the Act page's Script section, …) the moment it's typed —
 * see `ParsedPageBreak`.
 */
export function nextTopSectionLine(parsed: ParsedScript, afterLine: number): number | null {
	const candidates = [
		...parsed.sections.filter((sec) => sec.level === 1 && sec.line > afterLine).map((sec) => sec.line),
		...parsed.pageBreaks.filter((pb) => pb.line > afterLine).map((pb) => pb.line),
	];
	return candidates.length > 0 ? Math.min(...candidates) : null;
}

/**
 * Where a section inside a scene ends, a branch for one, however deep it's
 * nested: at the next section as high as itself or higher, the next scene (its
 * heading closes any open choice), a page break between acts, or the end of
 * the script. The scenes after a choice without its `= gather` never count as
 * part of its last branch.
 */
export function branchEndLine(parsed: ParsedScript, section: ParsedSection): number {
	return nextLineOf(
		section.line,
		parsed.lineCount,
		parsed.sections.filter((sec) => sec.level <= section.level),
		parsed.scenes,
		parsed.pageBreaks
	);
}

/** The first line after `line` that holds any of `groups`' items, else `end`. */
export function nextLineOf(line: number, end: number, ...groups: { line: number }[][]): number {
	return Math.min(end, ...groups.flat().map((i) => i.line).filter((l) => l > line));
}

/**
 * Where a scene's own content actually ends — its raw `endLine`, capped at
 * the next top-level boundary (`nextTopSectionLine`). `ParsedScene.endLine`
 * extends to whatever scene heading comes next in the WHOLE file, act
 * boundary or not, so trusting it directly for the LAST scene in an act
 * sweeps in everything up to the next act's own first scene — its
 * heading, display title, any page break sitting between them, all of it.
 * Every op that reads, removes, or moves a scene's own span goes through
 * this instead.
 */
export function sceneEndLine(parsed: ParsedScript, scene: ParsedScene): number {
	const cap = nextTopSectionLine(parsed, scene.line);
	return cap === null ? scene.endLine : Math.min(scene.endLine, cap);
}

/** Drops trailing blank lines off a captured block of raw lines. A captured
 *  span often ends with the blank line that separated it from what followed,
 *  and re-inserting that verbatim would double up with the blank line each
 *  re-splice adds back itself (`relocateBlock`, `spliceInOrder`, prose.ts). */
export function trimTrailingBlankLines(block: string[]): string[] {
	const clean = [...block];
	while (clean.length > 0 && clean[clean.length - 1].trim() === '') clean.pop();
	return clean;
}

/** Takes `lines[from, to)` out and returns them. An empty line stays where two
 *  texts would touch: a scene's heading isn't one without it. */
function takeOut(lines: string[], from: number, to: number): string[] {
	const touching = !!lines[from - 1]?.trim() && !!lines[to]?.trim();
	return lines.splice(from, to - from, ...(touching ? [''] : []));
}

/** Lifts `lines[from, to)` out and re-inserts it at `insertAt` (an index
 *  measured before the removal), trailing blanks trimmed and one blank line
 *  either side; blank lines just above the insertion point are absorbed so
 *  the padding never stacks. Mutates `lines`; returns the joined text. */
export function relocateBlock(lines: string[], from: number, to: number, insertAt: number): string {
	const block = lines.slice(from, to);
	lines.splice(from, to - from);
	if (insertAt > from) insertAt -= to - from;
	while (insertAt > 0 && lines[insertAt - 1]?.trim() === '') insertAt--;
	const after = lines[insertAt]?.trim() === '' ? [] : [''];
	lines.splice(insertAt, 0, '', ...trimTrailingBlankLines(block), ...after);
	return lines.join('\n');
}

/** Replaces `lines[start, end)` with captured `blocks` in `requested` order
 *  (ids not requested follow in `natural` order), each trimmed of trailing
 *  blanks and passed through `pad`, then `tail`. Mutates `lines`; returns
 *  the joined text. The blocks have to hold every line of the stretch, or
 *  nothing moves: with one id on two of them, a text would go missing. */
export function spliceInOrder(
	lines: string[],
	start: number,
	end: number,
	blocks: Map<string, string[]>,
	natural: string[],
	requested: string[],
	pad: (clean: string[]) => string[],
	tail: string[] = []
): string {
	const held = [...blocks.values()].reduce((n, block) => n + block.length, 0);
	if (natural.length !== blocks.size || held !== end - start) return lines.join('\n');
	const order = [...new Set([...requested.filter((id) => blocks.has(id)), ...natural])];
	const rebuilt = order.flatMap((id) => pad(trimTrailingBlankLines(blocks.get(id) as string[])));
	lines.splice(start, end - start, ...rebuilt, ...tail);
	return lines.join('\n');
}

/**
 * Moves a scene into an act: its whole block is lifted out and re-inserted in
 * front of the act's scene `beforeId`, or at the act's end without one. A
 * scene belongs to whichever section its text sits under, so this is all there
 * is to changing its act or its place.
 */
export function moveSceneToSection(
	text: string,
	sceneId: string,
	sectionId: string,
	beforeId?: string | null
): string | null {
	const parsed = parseFountain(text);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	const target = parsed.sections.find((sec) => sec.loomId === sectionId);
	if (!scene || !target) return null;

	const lines = text.split(/\r?\n/);
	const before = beforeId ? parsed.scenes.find((sc) => sc.loomId === beforeId) : undefined;
	return relocateBlock(
		lines,
		scene.line,
		sceneEndLine(parsed, scene),
		before?.line ?? nextTopSectionLine(parsed, target.line) ?? lines.length
	);
}

/** The first of these scenes or chapters whose text is there, to put another in front of it.
 *  A list of notes also holds those whose text is gone. */
export function firstInText(text: string, ids: readonly string[]): string | undefined {
	return ids.find((id) => id !== '' && text.includes(`[[loom:${id}]]`));
}

/**
 * Splits a scene heading's location text into a main location and an
 * optional sublocation — `"CAFE - COUNTER"` → `{ main: "CAFE", sub:
 * "COUNTER" }`. Splits on the FIRST ` - `, mirroring the time-of-day split
 * (which uses the LAST): a location name that itself contains ` - ` is an
 * accepted, documented limitation, the same class of tradeoff already made
 * there.
 */
export function splitLocationSub(location: string): { main: string; sub: string } {
	const dash = location.indexOf(' - ');
	if (dash < 0) return { main: location.trim(), sub: '' };
	return { main: location.slice(0, dash).trim(), sub: location.slice(dash + 3).trim() };
}

/** Composes a scene heading's location text from a main location and an
 *  optional sublocation — the inverse of `splitLocationSub`. */
export function joinLocationSub(main: string, sub: string): string {
	return sub.trim() === '' ? main.trim() : `${main.trim()} - ${sub.trim()}`;
}

/**
 * Rewrites a scene heading's editable parts (INT./EXT., location, time of
 * day) — what the Scene page's modular heading editor writes through. The
 * production number and hidden loom id are read straight off the RAW line and
 * carried over untouched, so nothing here can lose or duplicate either.
 */
export function setSceneHeadingParts(
	text: string,
	sceneId: string,
	updates: Partial<Pick<SceneHeadingParts, 'intExt' | 'location' | 'timeOfDay'>>
): string | null {
	const parsed = parseFountain(text);
	const scene = parsed.scenes.find((sc) => sc.loomId === sceneId);
	if (!scene) return null;
	const lines = text.split(/\r?\n/);
	const current = parseSceneHeading(lines[scene.line]);
	lines[scene.line] = renderSceneHeading({
		...current,
		...updates,
		location: updates.location?.toUpperCase() ?? current.location,
	});
	return lines.join('\n');
}

/**
 * Reorders every scene within one act (top-level section) to match
 * `orderedSceneIds` exactly, in one pass — the Act page's drag-to-reorder
 * uses this (rather than one `moveSceneToSection` call) because a big jump (the
 * last scene dragged to the front) is one atomic rewrite instead of an
 * "insert before this computed sibling" reasoned from a single moved scene,
 * which is more failure-prone as the distance grows.
 *
 * Only scenes already in this section are touched. A scene's own block
 * (heading + everything up to the next scene) is captured BEFORE the removal,
 * so nested content between scenes travels with the scene it follows — the
 * removal/reinsertion is bounded to the section (the next top-level `#`, or
 * the file end), never reaching into a following act, since the LAST
 * scene in a section has its raw `endLine` extended by the parser to
 * whatever scene-heading comes next in the whole file, act boundary or
 * not.
 */
export function reorderScenesInSection(
	text: string,
	sectionId: string,
	orderedSceneIds: string[]
): string | null {
	const parsed = parseFountain(text);
	const section = parsed.sections.find((sec) => sec.loomId === sectionId);
	if (!section) return null;
	const lines = text.split(/\r?\n/);
	const sectionEnd = nextTopSectionLine(parsed, section.line) ?? lines.length;

	const inSection = parsed.scenes
		.filter((sc) => sc.line > section.line && sc.line < sectionEnd)
		.sort((a, b) => a.line - b.line);
	if (inSection.length === 0) return null;
	const trueEnd = (sc: ParsedScene) => sceneEndLine(parsed, sc);
	const blocks = new Map<string, string[]>(
		inSection.map((sc) => [sc.loomId as string, lines.slice(sc.line, trueEnd(sc))])
	);
	return spliceInOrder(
		lines,
		inSection[0].line,
		trueEnd(inSection[inSection.length - 1]),
		blocks,
		inSection.map((sc) => sc.loomId as string),
		orderedSceneIds,
		(clean) => ['', ...clean, '']
	);
}

/** The part of a choice's name that several choices can share, `DOOR-A` of `DOOR-A-01`:
 *  the number behind it tells them apart. A name of any other shape counts whole. */
export function branchComboKey(value: string): string {
	const parts = decomposeBranchValue(value);
	return parts ? `${parts.identifier}-${parts.subidentifier}` : value;
}

/** The number at the end of a choice's name, or null: a word there (`DOOR-A-KEY`)
 *  or a name of another shape. */
function branchNumber(value: string): number | null {
	const number = decomposeBranchValue(value)?.number ?? '';
	return /^\d+$/.test(number) ? Number(number) : null;
}

/** The three parts of a choice's name (`DOOR-A-01`), or null when it hasn't three. */
export function decomposeBranchValue(value: string): { identifier: string; subidentifier: string; number: string } | null {
	const parts = value.split('-');
	if (parts.length === 3 && parts.every((p) => p.trim() !== '')) {
		return { identifier: parts[0], subidentifier: parts[1], number: parts[2] };
	}
	return null;
}

/** A choice in the story, read from the text and never stored. */
export interface BranchGroup {
	/** What each of its branches has behind `= branch:`. */
	name: string;
	/** In document order, each up to the next one or the choice's end (`end`, exclusive). */
	branches: (ParsedSection & { end: number })[];
	start: number;
	/** Exclusive: right behind the gather, else where the last branch ends. */
	end: number;
	gatherLine: number | null;
}

/**
 * The script's choices in document order: neighbouring branches with the same name, up to
 * their `= gather`. Without one, a choice ends at the next heading as high as its branches,
 * scene, act or page break between acts. The same name further on is another choice. A scene
 * or act without an id is still being typed and ends nothing (see `pageEndLine`).
 */
export function branchGroups(parsed: ParsedScript): BranchGroup[] {
	const groups: BranchGroup[] = [];
	/** Those that haven't ended yet, the innermost last. */
	const open: BranchGroup[] = [];
	const endFrom = (index: number, line: number, gather = false) => {
		for (const group of index < 0 ? [] : open.splice(index)) {
			group.branches[group.branches.length - 1].end = line;
			group.end = gather ? line + 1 : line;
			if (gather) group.gatherLine = line;
		}
	};
	const marks: { line: number; section?: ParsedSection; gather?: boolean }[] = [
		...[...parsed.scenes, ...parsed.pageBreaks].filter((m) => m.loomId !== null).map(({ line }) => ({ line })),
		...parsed.sections
			.filter((s) => s.level > 1 || s.branchGroup !== null || s.loomId !== null)
			.map((section) => ({ line: section.line, section })),
		...parsed.elements
			.filter((el) => el.type === 'synopsis' && isGatherText(el.text))
			.map(({ line }) => ({ line, gather: true })),
	];
	for (const { line, section, gather } of marks.sort((a, b) => a.line - b.line)) {
		if (!section) {
			endFrom(gather ? open.length - 1 : 0, line, gather);
			continue;
		}
		const name = section.branchGroup;
		const own = name === null ? -1 : open.map((g) => g.name).lastIndexOf(name);
		if (own >= 0) {
			endFrom(own + 1, line);
			open[own].branches[open[own].branches.length - 1].end = line;
			open[own].branches.push({ ...section, end: line });
			continue;
		}
		endFrom(open.findIndex((g) => g.branches[0].level >= section.level), line);
		if (name === null) continue;
		const group: BranchGroup = { name, branches: [{ ...section, end: line }], start: line, end: line, gatherLine: null };
		groups.push(group);
		open.push(group);
	}
	endFrom(0, parsed.lineCount);
	return groups;
}

/** The choice a branch belongs to. */
export function branchGroupOf(parsed: ParsedScript, branchId: string): BranchGroup | null {
	return branchGroups(parsed).find((g) => g.branches.some((b) => b.loomId === branchId)) ?? null;
}

/** The choice that line `line` (0-based) is in, its gather included; the innermost one. */
export function branchGroupAtLine(parsed: ParsedScript, line: number): BranchGroup | null {
	return branchGroups(parsed).filter((g) => line >= g.start && line < g.end).pop() ?? null;
}

/** Writes a name on the line under a branch's heading. */
function setBranchTag(lines: string[], branch: ParsedSection, name: string): void {
	if (BRANCH_TAG_RE.test(lines[branch.line + 1]?.trim() ?? '')) lines[branch.line + 1] = `= branch: ${name}`;
}

/** A decision point's number as it's written: two digits, or as many as the
 *  one it replaces has. */
const comboNumber = (n: number, like = '01'): string => String(n).padStart(like.length, '0');

/** The number for a new choice called `comboKey`: one more than the highest one so far. */
export function nextComboNumber(parsed: ParsedScript, comboKey: string): string {
	const taken = parsed.sections.map(({ branchGroup: name }) =>
		name !== null && branchComboKey(name) === comboKey ? (branchNumber(name) ?? 0) : 0
	);
	return comboNumber(Math.max(0, ...taken) + 1);
}

/**
 * Keeps the numbers of choices that share a name (`DOOR-A-01`, `DOOR-A-02`) in the order the
 * choices stand in, so a number that's there twice puts itself right. A word in place of the
 * number stays and takes none. A script written by hand can go on with a choice behind the
 * next scene heading: without a gather in between, the same name keeps the same number.
 */
export function renumberBranchGroups(text: string): string {
	const lines = text.split(/\r?\n/);
	const last = new Map<string, number>();
	/** Names that had no gather yet, with their number. */
	const goesOn = new Map<string, number>();
	for (const { name, branches, gatherLine } of branchGroups(parseFountain(text))) {
		const number = branchNumber(name);
		if (number === null) continue;
		const key = branchComboKey(name);
		const n = goesOn.get(name) ?? (last.get(key) ?? 0) + 1;
		last.set(key, Math.max(n, last.get(key) ?? 0));
		if (gatherLine === null) goesOn.set(name, n);
		else goesOn.delete(name);
		// Compared as numbers, and a new one is as long as the one it replaces: "1" and
		// "01" both stay the way they were written.
		if (n === number) continue;
		for (const b of branches) setBranchTag(lines, b, `${key}-${comboNumber(n, name.split('-')[2])}`);
	}
	return lines.join('\n');
}

/**
 * Takes one branch out of its choice. Where only one stays there's nothing left to choose:
 * it becomes an ordinary section, without the name, the printed title and the gather.
 */
export function removeBranchFromGroup(text: string, branchId: string): string | null {
	const group = branchGroupOf(parseFountain(text), branchId);
	if (!group) return null;
	const { branches, gatherLine } = group;
	const lines = text.split(/\r?\n/);
	const isChoice = branches.length > 2;
	const lastGoes = branches[branches.length - 1].loomId === branchId;
	// From the bottom up, so the lines above keep their numbers.
	if (!isChoice && gatherLine !== null && !lastGoes) removeLineAndBlankAbove(lines, gatherLine);
	for (const { line, end, loomId } of [...branches].reverse()) {
		if (loomId === branchId) {
			takeOut(lines, line, !isChoice && gatherLine === end ? end + 1 : end);
		} else if (!isChoice) {
			lines.splice(line + 1, 1);
			const { at, isLabel } = labelAfter(lines, line, false);
			if (isLabel) removeLineAndBlankAbove(lines, at, line + 1);
		}
	}
	return lines.join('\n');
}

/** Puts the branches of a choice in the order of `orderedIds`, each with everything in it.
 *  The gather stays behind the last one. */
export function reorderBranchGroup(text: string, orderedIds: string[]): string | null {
	const group = branchGroupOf(parseFountain(text), orderedIds[0]);
	if (!group) return null;
	const lines = text.split(/\r?\n/);
	const ids = group.branches.map((b) => b.loomId ?? '');
	const blocks = new Map(group.branches.map((b) => [b.loomId ?? '', lines.slice(b.line, b.end)]));
	return spliceInOrder(lines, group.start, group.gatherLine ?? group.end, blocks, ids, orderedIds, (clean) => [...clean, '']);
}

/** Gives a choice another name, written at each of its branches. */
export function renameBranchGroup(text: string, branchId: string, name: string): string | null {
	const group = branchGroupOf(parseFountain(text), branchId);
	if (!group || group.name === name) return null;
	const lines = text.split(/\r?\n/);
	for (const b of group.branches) setBranchTag(lines, b, name);
	return lines.join('\n');
}

/** The lines of a new branch: its rows, then one to write on between two empty ones, which
 *  keep its first and last words apart from the rows. */
const newBranchLines = (level: number, title: string, id: string, name: string): string[] => [
	`${'#'.repeat(level)} ${title} [[loom:${id}]]`,
	`= branch: ${name}`,
	`>**${title}**<`,
	'',
	'',
	'',
];

/**
 * Writes a new branch. `{ line, name }` begins a choice under the empty line `line`;
 * `{ beside }` adds one more to the choice of the branch with that id, behind the last one
 * and as deep. A choice gets its gather with its first branch: without it, the text below
 * would count as that branch's own. Null when the place isn't there any more.
 */
export function insertBranch(
	text: string,
	anchor: { line: number; name: string } | { beside: string },
	title: string
): string | null {
	const parsed = parseFountain(text);
	const lines = text.split(/\r?\n/);
	const group = 'beside' in anchor ? branchGroupOf(parsed, anchor.beside) : null;
	const name = 'beside' in anchor ? group?.name : anchor.name;
	const at = 'beside' in anchor ? (group?.gatherLine ?? group?.end ?? -1) : anchor.line + 1;
	if (name === undefined || at < 1 || at > lines.length) return null;
	const id = freshLoomId(allLoomIds(parsed));
	const branch = newBranchLines(group?.branches[0].level ?? 3, title.trim(), id, name);
	const gather = group && group.gatherLine !== null ? [] : ['= gather', ''];
	lines.splice(at, 0, ...(lines[at - 1].trim() !== '' ? [''] : []), ...branch, ...gather);
	return lines.join('\n');
}

/**
 * Turns a heading and the `= branch:` just typed under it into the first branch of a choice,
 * the same lines `insertBranch` writes, in their place. It gets a stand-in name, since a
 * branch needs one to count as one; the caller puts the cursor in the field for it. `id` is
 * the new branch's.
 */
export function promoteTypedBranch(
	text: string,
	headingLine0: number,
	level: number,
	title: string
): { text: string; id: string } | null {
	const lines = text.split(/\r?\n/);
	if (headingLine0 < 0 || headingLine0 + 1 >= lines.length) return null;
	const parsed = parseFountain(text);
	const id = freshLoomId(allLoomIds(parsed));
	const name = `ID-SUB-${nextComboNumber(parsed, 'ID-SUB')}`;
	lines.splice(headingLine0, 2, ...newBranchLines(Math.max(1, level), title.trim(), id, name), '= gather', '');
	return { text: lines.join('\n'), id };
}

/**
 * Collapses to ZERO the blank-line run (if any) between a branch's own
 * `= branch: <value>` tag line and its `>**Title**<` preview line
 * (`applyBranchLabels`'s output) — the two sit adjacent. Idempotent and safe
 * to run on every commit, same as `renumberBranchGroups`/
 * `cleanAnnotationMarkers`. The blank line between the preview and where the
 * body starts is deliberate breathing room and is left alone (same as
 * `branchLabelEndLine`'s body-start convention).
 */
export function collapseBranchBlankLines(text: string): string {
	const parsed = parseFountain(text);
	const lines = text.split(/\r?\n/);
	// Descending line order so an earlier splice never invalidates a LATER
	// section's own already-computed line index.
	const branchSections = parsed.sections.filter((s) => s.branchGroup !== null).sort((a, b) => b.line - a.line);
	for (const sec of branchSections) {
		const tagLine = sec.line + 1;
		if (tagLine >= lines.length || !BRANCH_TAG_RE.test(lines[tagLine]?.trim() ?? '')) continue;
		const { at, isLabel } = labelAfter(lines, sec.line, true);
		if (isLabel && at > tagLine + 1) lines.splice(tagLine + 1, at - (tagLine + 1));
	}
	return lines.join('\n');
}

/** Takes a whole choice out, its gather included: the text without it, and what was cut. */
export function cutBranchGroup(text: string, branchId: string): { text: string; cut: string } | null {
	const group = branchGroupOf(parseFountain(text), branchId);
	if (!group) return null;
	const lines = text.split(/\r?\n/);
	const cut = trimTrailingBlankLines(takeOut(lines, group.start, group.end)).join('\n');
	return { text: lines.join('\n'), cut };
}

/**
 * A pasted text made to fit between `before` and `after`. A choice in it gets an empty line
 * on both sides, a gather if it has none, and an id for each branch. Null inside another
 * choice, which it would cut in two; branches of that same choice may go in. Writing goes
 * on behind the text that's returned.
 */
export function pasteIntoScript(before: string, pasted: string, after: string): string | null {
	const parsed = parseFountain(pasted);
	const groups = branchGroups(parsed);
	if (groups.length === 0) return pasted;
	const around = branchGroupAtLine(parseFountain(before + after), before.split('\n').length - 1);
	const joins = groups.every((g) => g.name === around?.name && g.gatherLine === null);
	if (around && !joins) return null;

	let text = pasted;
	if (/^\s*#/.test(pasted) && before.trim() !== '') {
		const breaks = (/\s*$/.exec(before)?.[0].split('\n').length ?? 1) - 1;
		text = '\n'.repeat(Math.max(0, 2 - breaks)) + pasted.trimStart();
	}
	const endless = joins ? 0 : groups.filter((g) => g.gatherLine === null && g.end === parsed.lineCount).length;
	if (endless > 0) text = text.trimEnd() + '\n\n= gather'.repeat(endless);
	if (isGatherText(/\n=([^\n]*)$/.exec(text.trimEnd())?.[1] ?? '')) text = `${text.trimEnd()}\n\n`;
	return stampMissingIds(text, parseFountain(text).sections.filter((s) => s.branchGroup !== null)).text;
}

/** The line after a branch's heading, `= branch:` tag and printed title
 *  (whichever of the last two are there). It doesn't go past the empty lines
 *  before the text: which of them belong to the text can't be told here. */
export function branchLabelEndLine(lines: string[], sectionLine: number): number {
	const { at, isLabel } = labelAfter(lines, sectionLine, true);
	return isLabel ? at + 1 : at;
}

/** The lines a choice's rows are drawn over in the editor, as runs of neighbours
 *  (0-based, `last` included): each branch's heading, id and printed title, and
 *  the gather line. `whole` is the choice from its first line to its last. */
export function branchRowRuns(text: string): { first: number; last: number; whole: [number, number] }[] {
	const parsed = parseFountain(text);
	const lines = text.split(/\r?\n/);
	const runs: { first: number; last: number; whole: [number, number] }[] = [];
	const add = (first: number, last: number, whole: [number, number]) => {
		const before = runs[runs.length - 1];
		if (before?.whole === whole && before.last + 1 === first) before.last = last;
		else runs.push({ first, last, whole });
	};
	for (const { branches, start, end, gatherLine } of branchGroups(parsed)) {
		const whole: [number, number] = [start, end - 1];
		// One without an id has no rows yet: it was pasted or typed as text just now.
		const drawn = branches.filter((b) => b.loomId !== null);
		for (const branch of drawn) {
			const label = Math.min(branchLabelEndLine(lines, branch.line), branch.end) - 1;
			const labelled = label > branch.line + 1 && /^>.*<$/.test(lines[label].trim());
			add(branch.line, labelled ? label : branch.line + 1, whole);
		}
		if (gatherLine !== null && drawn.length > 0) add(gatherLine, gatherLine, whole);
	}
	return runs;
}

/** One entry in the top-level document sequence — an act (its whole
 *  block, scenes included) or a page break sitting between two acts —
 *  in document order. What `reorderTopLevelEntries`/`reorderTopSections`
 *  reorder. */
export interface TopLevelEntry {
	kind: 'act' | 'page-break';
	id: string;
}

/** The current top-level sequence — acts and act-boundary page
 *  breaks — in document order. */
export function topLevelEntries(parsed: ParsedScript): TopLevelEntry[] {
	return mergeTopLevel(
		parsed.sections.filter((sec) => sec.level === 1),
		parsed.pageBreaks
	);
}

/** Id-carrying acts and page breaks merged into one list in document order —
 *  shared with prose.ts's `bookTopLevelEntries`. */
export function mergeTopLevel(
	acts: { loomId: string | null; line: number }[],
	breaks: { loomId: string | null; line: number }[]
): TopLevelEntry[] {
	const tag = (kind: TopLevelEntry['kind'], items: { loomId: string | null; line: number }[]) =>
		items.flatMap((i) => (i.loomId !== null ? [{ kind, id: i.loomId, line: i.line }] : []));
	return [...tag('act', acts), ...tag('page-break', breaks)]
		.sort((a, b) => a.line - b.line)
		.map(({ kind, id }) => ({ kind, id }));
}

/** The full top-level order for an acts-only reorder: acts follow
 *  `orderedActIds` (unlisted ones after, in document order), and each page
 *  break stays in front of the act it preceded — a trailing one stays at
 *  the end. Null when there are no acts. Shared with prose.ts. */
export function actOrderKeepingBreaks(entries: TopLevelEntry[], orderedActIds: string[]): string[] | null {
	const actIds = entries.filter((e) => e.kind === 'act').map((e) => e.id);
	if (actIds.length === 0) return null;
	const attachedBefore = new Map<string, string[]>();
	let pending: string[] = [];
	for (const e of entries) {
		if (e.kind === 'page-break') {
			pending.push(e.id);
			continue;
		}
		if (pending.length > 0) {
			attachedBefore.set(e.id, [...(attachedBefore.get(e.id) ?? []), ...pending]);
			pending = [];
		}
	}
	const actOrder = [
		...orderedActIds.filter((id) => actIds.includes(id)),
		...actIds.filter((id) => !orderedActIds.includes(id)),
	];
	return [...actOrder.flatMap((id) => [...(attachedBefore.get(id) ?? []), id]), ...pending];
}

/**
 * Shared splice-rebuild behind `reorderTopSections`/`reorderTopLevelEntries`:
 * captures every top-level entry's block UP FRONT (an act through
 * `nextTopSectionLine` — scenes and nested structure included — a page break
 * with any note before its act), removes the WHOLE span from the first entry
 * through the last in ONE bounded splice, then reinserts every block in
 * `order`. Entries this parse found but `order` omits keep their original
 * relative position, appended after the ones that were placed.
 */
function rebuildTopLevel(text: string, parsed: ParsedScript, order: string[]): string | null {
	const entries = topLevelEntries(parsed);
	if (entries.length === 0) return null;
	const lines = text.split(/\r?\n/);
	const lineOf = new Map<string, number>();
	for (const sec of parsed.sections) if (sec.level === 1 && sec.loomId) lineOf.set(sec.loomId, sec.line);
	for (const pb of parsed.pageBreaks) if (pb.loomId) lineOf.set(pb.loomId, pb.line);

	const blockEnd = (id: string): number => nextTopSectionLine(parsed, lineOf.get(id) as number) ?? lines.length;

	const sorted = entries.slice().sort((a, b) => (lineOf.get(a.id) as number) - (lineOf.get(b.id) as number));
	const blocks = new Map<string, string[]>(
		sorted.map((e) => [e.id, lines.slice(lineOf.get(e.id) as number, blockEnd(e.id))])
	);
	return spliceInOrder(
		lines,
		lineOf.get(sorted[0].id) as number,
		blockEnd(sorted[sorted.length - 1].id),
		blocks,
		sorted.map((e) => e.id),
		order,
		(clean) => [...clean, '']
	);
}

/**
 * Reorders the ENTIRE top-level sequence — acts (their whole block,
 * scenes included) and the page breaks sitting between them — to `order`
 * exactly, in one pass. The Script view's own Outline uses this: dragging
 * there always works over the FULL mixed list, so `order` already says
 * exactly where every entry, act or page break, lands.
 */
export function reorderTopLevelEntries(text: string, order: string[]): string | null {
	return rebuildTopLevel(text, parseFountain(text), order);
}

/**
 * Reorders every top-level section (act) in the whole script to match
 * `orderedSectionIds` exactly, in one pass — the Act creation modal's own
 * position picker uses this, mirroring `reorderScenesInSection` one level up:
 * an act's ENTIRE block (its `#` line through everything up to the next
 * top-level entry, scenes and nested structure included) travels as one unit
 * rather than being reasoned about scene by scene.
 *
 * Unlike `reorderTopLevelEntries`, this NEVER drops or strands an existing
 * page break, which is what makes it safe for a caller that only has an
 * opinion about acts: every page break stays attached to whichever
 * act immediately follows it in the CURRENT document (a page break's
 * whole point is "start the NEXT act on a fresh page", so that's what it
 * keeps doing as acts move around it); one with nothing after it
 * (trailing) stays at the very end.
 *
 * Only sections already carrying a loom id are touched — `ensureSceneIds`
 * guarantees every level-1 section has one before this can run. Anything
 * before the first top-level entry (a stray scene with no `#`/`===` above
 * it) is left exactly where it is.
 */
export function reorderTopSections(text: string, orderedSectionIds: string[]): string | null {
	const parsed = parseFountain(text);
	const fullOrder = actOrderKeepingBreaks(topLevelEntries(parsed), orderedSectionIds);
	return fullOrder ? rebuildTopLevel(text, parsed, fullOrder) : null;
}

/**
 * Renumbers scenes to keep an existing production-numbering scheme (`#N#`)
 * sequential and gapless.
 *
 * Production numbers are traditionally LOCKED in screenwriting (hence 12A,
 * 12B on a real set) precisely so they don't move — but this app's reorder
 * actions (act drag reorder, move to another act, or simply typing a
 * new scene above an already-numbered one) physically relocate a scene's
 * whole block, number included, which would otherwise leave a stale number
 * sitting on the wrong scene. If NO scene is numbered at all, this is a
 * no-op — it never starts a numbering scheme from nothing. But once at least
 * one scene carries a number, every scene from the very start of the script
 * through the last currently-numbered scene is treated as part of that
 * scheme (including scenes that had no number yet, e.g. one just inserted
 * before `#1#`) and renumbered 1..N in document order. A scene AFTER
 * the last numbered one is left alone — the numbered zone never grows past
 * where the writer has actually placed a number.
 */
export function renumberScenes(text: string): string {
	const parsed = parseFountain(text);
	const lastNumberedIdx = parsed.scenes.reduce((last, sc, i) => (sc.sceneNumber !== '' ? i : last), -1);
	if (lastNumberedIdx === -1) return text;
	const inScheme = parsed.scenes.slice(0, lastNumberedIdx + 1);
	const lines = text.split(/\r?\n/);
	inScheme.forEach((sc, i) => {
		const parts = parseSceneHeading(lines[sc.line]);
		const wanted = String(i + 1);
		if (parts.sceneNumber === wanted) return;
		lines[sc.line] = renderSceneHeading({ ...parts, sceneNumber: wanted });
	});
	return lines.join('\n');
}

/**
 * Renames a top-level section's (act's) title — the text of its `#` line
 * — leaving its level, nesting and hidden loom id untouched.
 *
 * The Act page's Title field writes through this: acts are otherwise
 * "named by the script" (the note reads the section, never the other way),
 * but that direction of truth is about not authoring a RIVAL copy of the
 * text, not about the field being read-only — same relationship the Scene
 * page's modular heading fields have with the scene heading.
 */
export function renameSectionTitle(text: string, sectionId: string, newTitle: string): string | null {
	const parsed = parseFountain(text);
	const section = parsed.sections.find((sec) => sec.loomId === sectionId);
	if (!section) return null;
	const lines = text.split(/\r?\n/);
	const level = /^#+/.exec(lines[section.line].trim())?.[0].length ?? section.level;
	lines[section.line] = `${'#'.repeat(level)} ${newTitle.trim()} [[loom:${sectionId}]]`;
	return lines.join('\n');
}

/**
 * Appends a new, empty top-level act to the end of the script, with its
 * `[[loom:…]]` id already attached.
 *
 * The Script view's Acts panel "+ New act" button uses this rather
 * than creating a bare Act note the way the generic entity-creation
 * modal would — an Act note with nothing backing it in the script is an
 * orphan the moment it's made (see `liveActIds`), so this gives the
 * script itself the new section first; `syncScenes` then creates the note
 * FROM that section on the next commit, the same path a `# Act` line
 * typed by hand takes.
 */
export function appendAct(text: string, title: string): string {
	return appendWithFreshId(text, allLoomIds(parseFountain(text)), (id) => `# ${title.trim()} [[loom:${id}]]`);
}

/** Appends `line(freshId)` as the document's new last line, one blank line
 *  after the existing (trailing-whitespace-trimmed) text. Shared by every
 *  append op here and in prose.ts. */
export function appendWithFreshId(text: string, usedIds: Set<string>, line: (id: string) => string): string {
	const body = text.trimEnd();
	return `${body === '' ? '' : `${body}\n\n`}${line(freshLoomId(usedIds))}\n`;
}

/**
 * Appends a new, empty act-boundary page break to the very end of the
 * script, with its `[[loom:…]]` id already attached — the Outline panel's
 * "+ New page breaker" button uses this (mirrors `appendAct`). Landing
 * after the last act means nothing follows it yet, which is exactly what
 * makes it immediately qualify as an act-boundary break (see the
 * `pageBreaks` derivation in `parseFountain`) and show up in the Outline
 * right away, draggable to wherever it's actually meant to sit.
 */
export function appendPageBreak(text: string): string {
	return appendWithFreshId(text, allLoomIds(parseFountain(text)), (id) => `=== [[loom:${id}]]`);
}

/**
 * Appends a new, empty scene to the very end of the script, with its
 * `[[loom:…]]` id already attached — the Outline panel's "+ New scene"
 * button uses this. Appending at the true end (rather than needing a target
 * act) lands it in whichever act is LAST, the same way typing a new
 * heading at the bottom of the file would — an act's own content is
 * simply "everything up to the next `#` line or EOF" (see
 * `nextTopSectionLine`), so there's nothing extra to wire up. With no
 * act at all yet, it lands as an actless scene, same as typing one in
 * by hand.
 */
export function appendScene(text: string, location: string): string {
	const heading = location.trim() === '' ? 'NEW LOCATION' : location.trim().toUpperCase();
	return appendWithFreshId(text, allLoomIds(parseFountain(text)), (id) => `INT. ${heading} - DAY [[loom:${id}]]`);
}
