/**
 * Finding notes' names in running text, also declined ones ("Анны", "Анной" for
 * "Анна"). No imports, so it runs in Node.
 *
 * Cyrillic names are matched in every case; other names only as they're spelled.
 * ponytail: goes by the endings, so a name that changes in the middle ("Лев" →
 * "Льва") is only found as it stands. A list of such names if they're missed.
 */

/** What a word can end in once it's declined, by what it ends in by itself: the
 *  first line that fits is cut off, and the word may end in any of the second
 *  (a space at its start: in nothing, too). */
const CASES: readonly (readonly [RegExp, string])[] = [
	[/(?:ый|ой|ое|ая)$/, 'ый ой ое ая ого ому ым ом ую ою ые ых ыми оя оем'],
	[/(?:ее|яя)$/, 'ий ее яя его ему им ем ей юю ею ие их ими'],
	[/ий$/, 'ий ия ию ием ии иев иям иями иях ее яя ое ая его ему ого ому им ем ом ей ой юю ую ие их ими'],
	[/ия$/, 'ия ии ию ией иею ий иям иями иях'],
	[/ие$/, 'ие ия ию ием ии ий иям иями иях их им ими'],
	[/ые$/, 'ые ых ым ыми'],
	[/й$/, 'й я ю ем ём е и ев ям ями ях'],
	[/ь$/, 'ь я ю ем ём е и ей ью ям ями ях'],
	[/я$/, 'я и е ю ей ёй ею ь й ям ями ях'],
	[/а$/, 'а ы и е у ой ей ою ею ам ами ах'],
	[/о$/, 'о а у ом е ам ами ах'],
	[/е$/, 'е я ю ем и ей а у ям ями ях ам ами ах'],
	[/ы$/, ' ы ов ам ами ах'],
	[/и$/, ' и ов ей ь ам ами ах ям ями ях'],
	[/(?=[бвгджзклмнпрстфхцчшщ]$)/, 'а у ом ем е ы и ов ев ей ам ами ах ым ых ыми ой'],
];

/** "рынок" → "рынк", "камень" → "камн": the vowel that goes once the word is
 *  declined. */
const FLEETING = /^(.{2,})(?:[ео]([кцлнрт])|е(н)ь)$/;

const plain = (word: string): string => word.toLowerCase().replace(/ё/g, 'е');

/** Every form of a word, all in small letters and with "е" for "ё". */
function forms(word: string): Set<string> {
	const base = plain(word);
	const all = new Set([base]);
	const rule = CASES.find(([ends]) => ends.test(base));
	if (!rule) return all;
	const stem = base.replace(rule[0], '');
	if (stem.length < 2) return all;
	const short = FLEETING.exec(base);
	for (const end of rule[1].split(' ')) {
		all.add(plain(stem + end));
		if (short) all.add(plain(short[1] + (short[2] ?? short[3]) + end));
	}
	return all;
}

const WORD = /[\p{L}\p{N}]+/gu;

interface Word {
	text: string;
	from: number;
	to: number;
}

const wordsOf = (text: string): Word[] =>
	Array.from(text.matchAll(WORD), (m) => ({ text: m[0], from: m.index, to: m.index + m[0].length }));

/** What stands between two words, whichever dash or apostrophe it's written with. */
const between = (text: string, a: Word, b: Word): string =>
	text
		.slice(a.to, b.from)
		.replace(/[ \t\u00a0]+/g, '')
		.replace(/[‐-―−]/g, '-')
		.replace(/[‘’ʼ`´]/g, "'")
		.replace(/[«»„“”]/g, '"');

const isCapital = (word: string): boolean => word[0] !== word[0].toLowerCase();

/** A name to look for, and what goes by it. */
export interface NameEntry<T> {
	name: string;
	item: T;
	/** Someone may be called by a part of their name, if nobody else has it. */
	person?: boolean;
}

interface Name<T> {
	item: T;
	/** What each of its words can look like. */
	words: readonly ReadonlySet<string>[];
	/** What stands between them. */
	joins: readonly string[];
	/** A single word with a capital: only that tells Роза from a rose. */
	capital: boolean;
	/** A part of someone's name. */
	part: boolean;
}

/** Names by what their first word can look like. */
export type NameIndex<T> = ReadonlyMap<string, readonly Name<T>[]>;

const withoutArticle = (name: string): string => name.replace(/^(?:the|an?)\s+/i, '');

export function indexNames<T>(names: readonly NameEntry<T>[]): NameIndex<T> {
	const index = new Map<string, Name<T>[]>();
	const add = (name: string, item: T, part: boolean) => {
		const words = wordsOf(name);
		if (words.length === 0) return;
		const entry: Name<T> = {
			item,
			words: words.map((w) => forms(w.text)),
			joins: words.slice(1).map((w, i) => between(name, words[i], w)),
			capital: words.length === 1 && isCapital(words[0].text),
			part,
		};
		for (const form of entry.words[0]) {
			const list = index.get(form);
			if (list) list.push(entry);
			else index.set(form, [entry]);
		}
	};
	/** Whose name a word is in, null for one that several people have. A place or a
	 *  thing called after someone ("Pell's Lute") takes nothing from them. */
	const owners = new Map<string, T | null>();
	for (const { name, item, person } of names) {
		for (const { text } of person ? wordsOf(name) : []) {
			const owner = owners.get(plain(text));
			owners.set(plain(text), owner === undefined || owner === item ? item : null);
		}
	}
	for (const { name: full, item, person } of names) {
		const name = withoutArticle(full);
		add(name, item, false);
		const words = person ? wordsOf(name) : [];
		if (words.length < 2) continue;
		for (const { text } of words) {
			if (text.length > 2 && isCapital(text) && owners.get(plain(text)) === item) add(text, item, true);
		}
	}
	return index;
}

export interface NameHit<T> {
	from: number;
	to: number;
	/** What goes by the name: more than one when they share it. */
	items: T[];
}

/** The names in `text`, in its order. Where several fit, the longest counts. */
export function findNames<T>(text: string, index: NameIndex<T>): NameHit<T>[] {
	const words = wordsOf(text);
	const hits: NameHit<T>[] = [];
	for (let at = 0; at < words.length; ) {
		const first = words[at];
		const next = words[at + 1];
		/** "Captain Smith" isn't Captain Morgan. */
		const goesOn =
			next !== undefined && isCapital(next.text) && !index.has(plain(next.text)) && between(text, first, next) === '';
		let length = 0;
		let items: T[] = [];
		for (const name of index.get(plain(first.text)) ?? []) {
			if (name.words.length < length) continue;
			if ((name.capital && !isCapital(first.text)) || (name.part && goesOn)) continue;
			const fits = name.words.every((forms, i) => {
				const w = words[at + i];
				return (
					w !== undefined &&
					forms.has(plain(w.text)) &&
					(i === 0 || between(text, words[at + i - 1], w) === name.joins[i - 1])
				);
			});
			if (!fits) continue;
			if (name.words.length > length) items = [];
			length = name.words.length;
			if (!items.includes(name.item)) items.push(name.item);
		}
		if (length > 0) hits.push({ from: first.from, to: words[at + length - 1].to, items });
		at += length || 1;
	}
	return hits;
}

/** The longest name that `text` ends with. */
export function nameAtEnd<T>(text: string, names: readonly NameEntry<T>[]): NameHit<T> | null {
	const tail = wordsOf(text).slice(-6);
	if (tail.length === 0 || tail[tail.length - 1].to !== text.length) return null;
	// No case changes how a word begins.
	const start = (word: string | undefined) => plain(word ?? '').slice(0, 2);
	const starts = new Set(tail.map((w) => start(w.text)));
	const near = names.filter(({ name }) => starts.has(start(withoutArticle(name).match(WORD)?.[0])));
	const hits = findNames(text.slice(tail[0].from), indexNames(near));
	const last = hits[hits.length - 1];
	if (!last || tail[0].from + last.to !== text.length) return null;
	return { from: tail[0].from + last.from, to: text.length, items: last.items };
}
