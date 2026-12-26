/**
 * Prose (Book) parsing — Writer/Prose's grammar for a project's single
 * `.loomprose` file.
 *
 * Dependency-free and side-effect-free, mirroring `fountain.ts`'s own
 * separation between grammar and vault-touching code. Deliberately much
 * simpler than Fountain: there is no element-by-element tokenization (no
 * scene headings, character cues, dialogue blocks, transitions) — the whole
 * grammar is two heading levels, `#` for an Act and `##` for a Chapter, each
 * carrying a hidden `[[loom:<id>]]` marker, the exact same non-exporting-note
 * convention Fountain's own `#` sections use (reusing `readLoomId`,
 * `collectLoomIds`, `stampMissingIds`, `trimTrailingBlankLines`, and
 * `PAGE_BREAK_RE` from fountain.ts directly rather than duplicating them —
 * they're already format-agnostic string/id utilities).
 * Everything between headings is opaque prose body text: bold/italic/
 * underline/strikethrough/wikilink markup stays literal here and is only
 * decorated (never tokenized) by `markdown-field.tsx` — Prose has no
 * dedicated CM6 field. **Page breaks** (`ParsedPageBreak`/`ParsedBook.pageBreaks`) are the
 * one exception recognized structurally, mirroring `fountain.ts`'s own
 * act-boundary-only rule exactly: a `===` line only becomes a page break when
 * the next non-blank line is an Act heading or EOF — anywhere else (mid-
 * chapter, right after an Act heading before its first Chapter) it stays
 * plain, undecorated body text.
 */

import {
	LOOM_ID_RE_G,
	PAGE_BREAK_RE,
	TopLevelEntry,
	actOrderKeepingBreaks,
	appendWithFreshId,
	collectLoomIds,
	stampMissingIds,
	mergeTopLevel,
	nextLineOf,
	readLoomId,
	relocateBlock,
	spliceInOrder,
} from './fountain';


export interface ParsedAct {
	title: string;
	loomId: string | null;
	line: number;
}

export interface ParsedChapter {
	title: string;
	loomId: string | null;
	line: number;
	/** The nearest enclosing Act's loom id, or null when this chapter sits
	 *  before any `#` heading in the file. */
	actId: string | null;
}

/** An act-boundary page break — a `===` line, but only when it sits
 *  immediately before the NEXT Act heading (or EOF). Mirrors
 *  `ParsedPageBreak`/`ParsedScript.pageBreaks` (fountain.ts): a `===`
 *  anywhere else (mid-chapter, right after an Act heading before its first
 *  Chapter) is left alone as plain body text, never recognized here. */
export interface ParsedPageBreak {
	line: number;
	loomId: string | null;
}

export interface ParsedBook {
	acts: ParsedAct[];
	chapters: ParsedChapter[];
	/** Act-boundary page breaks — see `ParsedPageBreak`. */
	pageBreaks: ParsedPageBreak[];
}

/** `# ` starts an act and `## ` a chapter. Deeper headings and `#tags` belong to
 *  the text, as the field shows them. */
const HEADING_RE = /^(##?)(?:\s|$)/;

/** The heading on a line of the book, or null. It needs a title or an id: a bare `#` is
 *  still being typed. */
function headingOf(rawLine: string): { level: number; title: string; loomId: string | null } | null {
	const line = rawLine.trim();
	const level = HEADING_RE.exec(line)?.[1].length;
	if (level === undefined) return null;
	const title = line.slice(level).replace(LOOM_ID_RE_G, '').trim();
	const loomId = readLoomId(line);
	return title === '' && loomId === null ? null : { level, title, loomId };
}

/** Parses a whole `.loomprose` file. */
export function parseBook(text: string): ParsedBook {
	const lines = text.split(/\r?\n/);
	const acts: ParsedAct[] = [];
	const chapters: ParsedChapter[] = [];
	const pageBreaks: ParsedPageBreak[] = [];
	let currentActId: string | null = null;
	for (let i = 0; i < lines.length; i++) {
		const heading = headingOf(lines[i]);
		if (heading) {
			const { level, title, loomId } = heading;
			if (level === 2) chapters.push({ title, loomId, line: i, actId: currentActId });
			else {
				acts.push({ title, loomId, line: i });
				// One just typed takes no chapters from the act it stands in yet.
				if (loomId !== null) currentActId = loomId;
			}
		} else if (PAGE_BREAK_RE.test(lines[i].replace(LOOM_ID_RE_G, '').trim())) {
			let j = i + 1;
			while (j < lines.length && lines[j].trim() === '') j++;
			const isBoundary = j >= lines.length || headingOf(lines[j])?.level === 1;
			if (isBoundary) pageBreaks.push({ line: i, loomId: readLoomId(lines[i]) });
		}
	}
	return { acts, chapters, pageBreaks };
}

/** Every loom id currently in use anywhere in the book — acts, chapters, and
 *  page breaks all share one `[[loom:…]]` namespace, so a fresh id has to
 *  check against all three before it's handed out. Thin wrapper over
 *  fountain.ts's shared `collectLoomIds`. */
function allBookLoomIds(parsed: ParsedBook): Set<string> {
	return collectLoomIds(parsed.acts, parsed.chapters, parsed.pageBreaks);
}

/** Normalizes blank lines immediately around an Act/Chapter heading, once,
 *  after the fact — several structural ops each pad the block they place
 *  with blank lines independently:
 *
 * - Directly AFTER a heading: the blank run collapses to nothing (the
 *   heading's CSS `padding-bottom` supplies the gap).
 * - Directly BEFORE a heading: a run of 2+ collapses to one (a single blank
 *   line is the normal separator between sections).
 *
 * Regex-based, so no shifting indices; heading-adjacent runs only, so blank
 * lines inside the user's prose are untouched. Run from both Prose write
 * paths — `ensureBookIds` (`editBookAndSync`) and project.ts's
 * `editBookFile` (the creation modals). */
function collapseHeadingBlankRuns(text: string): string {
	return text.replace(/^(#{1,2} .*)\n+/gm, '$1\n').replace(/\n{3,}(#{1,2} .*)/gm, '\n\n$1');
}

/** Gives text that stands outside every chapter, above the first one or right under an
 *  act's heading, a chapter called `untitled`: no page shows it otherwise. */
function houseLooseText(text: string, untitled: string): string {
	const parsed = parseBook(text);
	const lines = text.split(/\r?\n/);
	// Back to front, so earlier line numbers stay valid.
	for (const start of [-1, ...parsed.acts.map((a) => a.line)].reverse()) {
		const end = nextLineOf(start, lines.length, parsed.acts, parsed.chapters);
		const at = lines.findIndex((l, i) => i > start && i < end && !/^=*$/.test(l.replace(LOOM_ID_RE_G, '').trim()));
		if (at >= 0) lines.splice(at, 0, `## ${untitled}`);
	}
	return lines.join('\n');
}

/** Gives every act, chapter and page break between acts that has none its id, which makes
 *  it one of its own, and brings the book in order: loose text gets a chapter called
 *  `untitled`, blank lines around headings are evened out. Safe to run on every load.
 *  Never on a text that's being typed: see `pageEndLine`. */
export function ensureBookIds(text: string, untitled: string): { text: string; changed: boolean } {
	const tidy = collapseHeadingBlankRuns(houseLooseText(text, untitled));
	const parsed = parseBook(tidy);
	const stamped = stampMissingIds(tidy, [...parsed.acts, ...parsed.chapters, ...parsed.pageBreaks]).text;
	return { text: stamped, changed: stamped !== text };
}

/** An act ends at the next Act heading or qualifying page break — so a
 *  TRAILING page break (meant to start the NEXT act on a fresh page) isn't
 *  swept into the act before it. Mirrors `nextTopSectionLine`. */
function actEndLine(parsed: ParsedBook, act: ParsedAct, totalLines: number): number {
	return nextLineOf(act.line, totalLines, parsed.acts, parsed.pageBreaks);
}

/** A chapter ends at the next chapter, act, or page break, whichever comes first. */
function chapterEndLine(parsed: ParsedBook, chapter: ParsedChapter, totalLines: number): number {
	return nextLineOf(chapter.line, totalLines, parsed.acts, parsed.chapters, parsed.pageBreaks);
}

/** Where the text on a chapter's page ends: a heading or page break without an id was
 *  just typed into it and stays part of it until the field is left and it gets one
 *  (`ensureBookIds`). Mirrors `pageEndLine` (fountain.ts). */
function pageEndLine(parsed: ParsedBook, chapter: ParsedChapter, totalLines: number): number {
	const ends = [...parsed.acts, ...parsed.chapters, ...parsed.pageBreaks];
	return nextLineOf(
		chapter.line,
		totalLines,
		ends.filter((e) => e.loomId !== null)
	);
}

const WIKILINK_MENTION_RE = /\[\[([^[\]\n|]+)(?:\|[^[\]\n]*)?\]\]/g;

/** Every plain `[[Name]]`/`[[Name|Display]]` wikilink target named anywhere
 *  in `text` — the Prose analogue of fountain.ts's `findEntityLinks`. Fountain
 *  needs `@[...]` because `[[...]]` is its own note syntax; in Prose an
 *  ordinary wikilink IS the mention. Excludes the hidden `[[loom:<id>]]`
 *  and `[[loom-comment:<id>]]`/`[[loom-alt:<id>]]` markers. */
export function findChapterMentions(text: string): string[] {
	const out: string[] = [];
	WIKILINK_MENTION_RE.lastIndex = 0;
	for (const m of text.matchAll(WIKILINK_MENTION_RE)) {
		const target = m[1].trim();
		if (/^\/?loom(-comment|-alt)?:/.test(target)) continue;
		out.push(target);
	}
	return out;
}

/** A chapter's own body text — everything after its `##` heading up to the
 *  next chapter/act heading (or EOF), heading-stripped. Mirrors
 *  `sceneScriptText`. */
export function chapterBookText(text: string, chapterId: string): string | null {
	const parsed = parseBook(text);
	const chapter = parsed.chapters.find((c) => c.loomId === chapterId);
	if (!chapter) return null;
	const lines = text.split(/\r?\n/);
	const end = pageEndLine(parsed, chapter, lines.length);
	return lines
		.slice(chapter.line + 1, end)
		.join('\n')
		.trim();
}

/** Replaces a chapter's own body, leaving its `##` heading (and hidden id)
 *  untouched. Mirrors `replaceSceneBody`. */
export function replaceBookChapterBody(text: string, chapterId: string, body: string): string | null {
	const parsed = parseBook(text);
	const chapter = parsed.chapters.find((c) => c.loomId === chapterId);
	if (!chapter) return null;
	const lines = text.split(/\r?\n/);
	const end = pageEndLine(parsed, chapter, lines.length);
	const next = body.replace(/\s+$/, '').split('\n');
	lines.splice(chapter.line + 1, end - chapter.line - 1, ...next, '');
	return lines.join('\n');
}

/** Removes a chapter — heading and body — from the book entirely. Mirrors
 *  `removeScene`. */
export function removeBookChapter(text: string, chapterId: string): string | null {
	const parsed = parseBook(text);
	const chapter = parsed.chapters.find((c) => c.loomId === chapterId);
	if (!chapter) return null;
	const lines = text.split(/\r?\n/);
	const end = chapterEndLine(parsed, chapter, lines.length);
	lines.splice(chapter.line, end - chapter.line);
	return lines.join('\n');
}

/** Removes an act — its `#` heading and everything beneath it, every
 *  chapter it holds included — from the book entirely. Mirrors `removeAct`. */
export function removeBookAct(text: string, actId: string): string | null {
	const parsed = parseBook(text);
	const act = parsed.acts.find((a) => a.loomId === actId);
	if (!act) return null;
	const lines = text.split(/\r?\n/);
	const end = actEndLine(parsed, act, lines.length);
	lines.splice(act.line, end - act.line);
	return lines.join('\n');
}

export function renameBookActTitle(text: string, actId: string, newTitle: string): string | null {
	const parsed = parseBook(text);
	const act = parsed.acts.find((a) => a.loomId === actId);
	if (!act) return null;
	const lines = text.split(/\r?\n/);
	lines[act.line] = `# ${newTitle.trim()} [[loom:${actId}]]`;
	return lines.join('\n');
}

export function renameBookChapterTitle(text: string, chapterId: string, newTitle: string): string | null {
	const parsed = parseBook(text);
	const chapter = parsed.chapters.find((c) => c.loomId === chapterId);
	if (!chapter) return null;
	const lines = text.split(/\r?\n/);
	lines[chapter.line] = `## ${newTitle.trim()} [[loom:${chapterId}]]`;
	return lines.join('\n');
}

/** Appends a new, empty Act to the very end of the book, id already
 *  attached — mirrors `appendAct`. What the Chapter/Act creation modals'
 *  "+ New act" affordance writes through, giving the book the section first
 *  so `syncActsChapters` creates the note FROM it on the next commit rather
 *  than the note starting orphaned. */
export function appendBookAct(text: string, title: string): string {
	return appendWithFreshId(text, allBookLoomIds(parseBook(text)), (id) => `# ${title.trim()} [[loom:${id}]]`);
}

/** Appends a new, empty Chapter to the very end of the book, id already
 *  attached — mirrors `appendScene`. Lands inside whichever act is LAST (an
 *  act's content is simply "everything up to the next `#` line or EOF"),
 *  actless if there's no act yet, same as typing one in by hand. */
export function appendBookChapter(text: string, title: string): string {
	return appendWithFreshId(text, allBookLoomIds(parseBook(text)), (id) => `## ${title.trim()} [[loom:${id}]]`);
}

/** Appends a new act-boundary page break to the very end of the book, id
 *  already attached — mirrors `appendPageBreak`. Lands after the last act
 *  where it's immediately recognized as a boundary break (nothing follows
 *  it, so the "next non-blank line is an Act heading or EOF" rule is
 *  satisfied by EOF); a page break typed by hand elsewhere already works the
 *  same way once the next commit re-parses. */
export function appendBookPageBreak(text: string): string {
	return appendWithFreshId(text, allBookLoomIds(parseBook(text)), (id) => `=== [[loom:${id}]]`);
}

/** Removes an act-boundary page break — its one line, plus a following
 *  blank line if there is one. Mirrors `removePageBreak`. */
export function removeBookPageBreak(text: string, id: string): string | null {
	const parsed = parseBook(text);
	const pb = parsed.pageBreaks.find((p) => p.loomId === id);
	if (!pb) return null;
	const lines = text.split(/\r?\n/);
	lines.splice(pb.line, lines[pb.line + 1]?.trim() === '' ? 2 : 1);
	return lines.join('\n');
}

/** Moves a chapter into an act: its whole block lifts out and re-inserts in
 *  front of the act's chapter `beforeId`, or at the act's end without one.
 *  Mirrors `moveSceneToSection`. */
export function moveBookChapterToAct(
	text: string,
	chapterId: string,
	actId: string,
	beforeId?: string | null
): string | null {
	const parsed = parseBook(text);
	const chapter = parsed.chapters.find((c) => c.loomId === chapterId);
	const target = parsed.acts.find((a) => a.loomId === actId);
	if (!chapter || !target) return null;
	const lines = text.split(/\r?\n/);
	const before = beforeId ? parsed.chapters.find((c) => c.loomId === beforeId) : undefined;
	return relocateBlock(
		lines,
		chapter.line,
		chapterEndLine(parsed, chapter, lines.length),
		before?.line ?? actEndLine(parsed, target, lines.length)
	);
}

/** Reorders every chapter within ONE act to match `orderedChapterIds`
 *  exactly, in one bounded splice — the Act page's own Outline uses this.
 *  Mirrors `reorderScenesInSection`. Entries this parse found but the order
 *  omits keep their original relative position, appended after the ones
 *  that were placed. */
export function reorderBookChaptersInAct(
	text: string,
	actId: string,
	orderedChapterIds: string[]
): string | null {
	const parsed = parseBook(text);
	const act = parsed.acts.find((a) => a.loomId === actId);
	if (!act) return null;
	const lines = text.split(/\r?\n/);
	const actEnd = actEndLine(parsed, act, lines.length);

	const inAct = parsed.chapters
		.filter((c) => c.line > act.line && c.line < actEnd)
		.sort((a, b) => a.line - b.line);
	if (inAct.length === 0) return null;
	const trueEnd = (c: ParsedChapter) => Math.min(chapterEndLine(parsed, c, lines.length), actEnd);

	const blocks = new Map<string, string[]>(
		inAct.map((c) => [c.loomId as string, lines.slice(c.line, trueEnd(c))])
	);
	return spliceInOrder(
		lines,
		inAct[0].line,
		trueEnd(inAct[inAct.length - 1]),
		blocks,
		inAct.map((c) => c.loomId as string),
		orderedChapterIds,
		(clean) => ['', ...clean, '']
	);
}

/** One entry in the book's top-level sequence — an Act (its whole block,
 *  chapters included) or a page break sitting between them, in document
 *  order. What `reorderBookTopLevelEntries`/`reorderBookActs` reorder.
 *  Mirrors `TopLevelEntry` (fountain.ts). */
export type BookTopLevelEntry = TopLevelEntry;

/** The current top-level sequence — acts and act-boundary page breaks — in
 *  document order. Mirrors `topLevelEntries` (fountain.ts). */
export function bookTopLevelEntries(parsed: ParsedBook): BookTopLevelEntry[] {
	return mergeTopLevel(parsed.acts, parsed.pageBreaks);
}

/** Shared splice-rebuild behind `reorderBookActs`/`reorderBookTopLevelEntries`
 *  — captures every top-level entry's block up front (an act through
 *  `actEndLine` — chapters included — a page break up to its act), removes the WHOLE span from the first entry through the last in
 *  ONE bounded splice, then reinserts every block in `order`. Entries this
 *  parse found but `order` omits keep their original relative position,
 *  appended after the ones that were placed. Mirrors `rebuildTopLevel`
 *  (fountain.ts). */
function rebuildBookTopLevel(text: string, parsed: ParsedBook, order: string[]): string | null {
	const entries = bookTopLevelEntries(parsed);
	if (entries.length === 0) return null;
	const lines = text.split(/\r?\n/);
	const lineOf = new Map<string, number>();
	for (const a of parsed.acts) if (a.loomId) lineOf.set(a.loomId, a.line);
	for (const pb of parsed.pageBreaks) if (pb.loomId) lineOf.set(pb.loomId, pb.line);

	const blockEnd = (id: string): number =>
		nextLineOf(lineOf.get(id) as number, lines.length, parsed.acts, parsed.pageBreaks);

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
 * Reorders the ENTIRE top-level sequence — acts (their whole block, chapters
 * included) and the page breaks sitting between them — to `order` exactly,
 * in one pass. The Book Outline's own drag uses this: dragging there always
 * works over the FULL mixed list, so `order` already says exactly where
 * every entry, act or page break, lands. Mirrors `reorderTopLevelEntries`.
 */
export function reorderBookTopLevelEntries(text: string, order: string[]): string | null {
	return rebuildBookTopLevel(text, parseBook(text), order);
}

/**
 * Reorders every top-level Act in the book to match `orderedActIds` exactly,
 * in one pass — each act's ENTIRE block (its `#` line through every chapter
 * it holds) travels as one unit. What the Act creation modal's own acts-only
 * position picker uses (project.ts), mirroring `reorderScenesInSection` one
 * level up.
 *
 * Unlike `reorderBookTopLevelEntries`, this NEVER drops or strands an
 * existing page break, which is what makes it safe for a caller that only
 * has an opinion about acts: every page break stays attached to whichever
 * act immediately follows it in the CURRENT document (a page break's whole
 * point is "start the NEXT act on a fresh page", so that's what it keeps
 * doing as acts move around it); one with nothing after it (trailing) stays
 * at the very end. Mirrors `reorderTopSections`.
 *
 * Only acts already carrying a loom id are touched.
 */
export function reorderBookActs(text: string, orderedActIds: string[]): string | null {
	const parsed = parseBook(text);
	const fullOrder = actOrderKeepingBreaks(bookTopLevelEntries(parsed), orderedActIds);
	return fullOrder ? rebuildBookTopLevel(text, parsed, fullOrder) : null;
}

/** Act loom ids currently backed by a `#` line — mirrors `liveActIds`. */
export function liveBookActIds(parsed: ParsedBook): Set<string> {
	return collectLoomIds(parsed.acts);
}

/** Chapter loom ids currently backed by a `##` line — mirrors `liveSceneIds`. */
export function liveBookChapterIds(parsed: ParsedBook): Set<string> {
	return collectLoomIds(parsed.chapters);
}
