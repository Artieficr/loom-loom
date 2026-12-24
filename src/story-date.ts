/**
 * Story dates: when something happened in the story's own world ("100 years
 * ago", "12 Frostfall 1204", "the long winter"). Free text, always kept as
 * typed. This module only works out where a date sits on the World timeline,
 * in years from the story's present: 0 is Now, negative is the past. A date it
 * can't read has no place until one is picked by hand.
 *
 * No imports and no side effects, so the reading can be checked on its own.
 */

/** A project's optional calendar. It helps sorting and suggests names; a date
 *  never has to follow it. */
export interface StoryCalendar {
	/** The story's present date, as typed; '' when it isn't set. */
	present: string;
	/** Month names in order; none = the real year's twelve. */
	months: string[];
	/** Era names, oldest first. */
	eras: string[];
}

export const EMPTY_CALENDAR: StoryCalendar = { present: '', months: [], eras: [] };

export function hasCalendar(cal: StoryCalendar): boolean {
	return cal.present !== '' || cal.months.length > 0 || cal.eras.length > 0;
}

/** Where a date sits on the World timeline. */
export interface StorySpot {
	/** Years from Now. */
	pos: number;
	/** Fixed on the calendar ("1204"), so its distance from Now changes when
	 *  the story's present does; "100 years ago" keeps it. */
	absolute: boolean;
}

/** Calendar dates count from here while the story's present is unknown: they
 *  sort among themselves, before everything said relative to Now. Places picked
 *  by hand among them are stored on this scale too, so they hold when the
 *  present is set or moves. */
const UNANCHORED = -1e9;
/** Eras have an order but no length: each starts this many years after the
 *  one before it. */
const ERA_YEARS = 1e6;
/** A present given only as a year stands at that year's end: what else is
 *  dated to it has mostly happened already. */
const YEAR_END = 0.9999;

interface CalendarReading {
	era: number | null;
	year: number | null;
	/** Share of the year gone by, 0–1; null when only the year is known. */
	part: number | null;
}
type Reading = { ago: number } | CalendarReading;

const UNITS: readonly [RegExp, number][] = [
	[/^(days?|день|дня|дней|дни|сутки|суток)$/, 1 / 365],
	[/^(weeks?|недел(я|и|ю|е|ь))$/, 7 / 365],
	[/^(months?|месяц(а|ев|е|ы)?)$/, 1 / 12],
	[/^(seasons?|сезон(а|ов|е)?)$/, 1 / 4],
	[/^(years?|yrs?|год(а|у|ы)?|лет)$/, 1],
	[/^(decades?|десятилети(е|я|й))$/, 10],
	[/^(generations?|поколени(е|я|й))$/, 25],
	[/^(century|centuries|век(а|ов|е)?|столети(е|и|я|й))$/, 100],
	[/^(millennium|millenniums|millennia|тысячелети(е|и|я|й))$/, 1000],
];
const unitYears = (word: string): number | null => UNITS.find(([re]) => re.test(word))?.[1] ?? null;
/** Units that name one after a plain number too: "12 century", "1204 год". */
const NAMED_UNIT = /^(century|millennium|году?|веке?|столети[еи]|тысячелети[еи])$/;

const COUNTS: Record<string, number> = {
	one: 1, two: 2, couple: 2, three: 3, few: 3, four: 4, five: 5, several: 5, six: 6, seven: 7, eight: 8, nine: 9,
	ten: 10, eleven: 11, twelve: 12, dozen: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50,
	sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, hundreds: 300, thousand: 1000, thousands: 3000,
	один: 1, одну: 1, два: 2, две: 2, пару: 2, три: 3, несколько: 3, четыре: 4, пять: 5, шесть: 6, семь: 7,
	восемь: 8, девять: 9, десять: 10, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, сто: 100, сотни: 300,
	двести: 200, триста: 300, пятьсот: 500, тысяча: 1000, тысячу: 1000, тысячи: 3000,
};
const PAST = /^(ago|back|earlier|before|prior|назад|ранее)$/;
const FUTURE = /^(in|from|later|after|hence|через|спустя|позже)$/;
const LAST = /^(last|past|прошл\p{L}+)$/u;
const NEXT = /^(next|следующ\p{L}+)$/u;
const FILLER =
	/^(a|an|the|of|on|at|in|now|and|about|around|circa|ca|c|over|almost|nearly|roughly|some|more|than|within|or|so|ad|ce|в|во|на|и|около|примерно|более|почти|нашей|эры|г|гг)$/;

const SEASONS: readonly [RegExp, number][] = [
	[/^(spring|весн(а|ой|ы|у))$/, 0.2],
	[/^((mid)?summer|лето|летом|лета)$/, 0.45],
	[/^(autumn|fall|осен(ь|ью|и))$/, 0.7],
	[/^((mid)?winter|зим(а|ой|ы|у))$/, 0.95],
];
const seasonPart = (word: string): number | null => SEASONS.find(([re]) => re.test(word))?.[1] ?? null;
const STAGES: readonly [RegExp, number][] = [
	[/^(early|начал(о|е))$/, 0.05],
	[/^(mid|middle|середин(а|е))$/, 0.5],
	[/^(late|end|кон(ец|це))$/, 0.9],
];

/** The real year's month names, in the languages dates are read in, in the
 *  form a name stands in alone and the one it takes after a day. */
const REAL_MONTHS: string[][] = Array.from({ length: 12 }, (_, i) =>
	['en', 'ru'].flatMap((lang) => {
		const day = new Date(2000, i, 1);
		const alone = new Intl.DateTimeFormat(lang, { month: 'long' }).format(day);
		const dated = new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric' })
			.formatToParts(day)
			.find((p) => p.type === 'month')?.value;
		return [alone, dated ?? alone].map((name) => name.toLowerCase());
	})
);

/** Index of the month `word` names: written out, shortened to three letters or
 *  more, or with another ending. */
function monthIndex(word: string, cal: StoryCalendar): number {
	const names = cal.months.length > 0 ? cal.months.map((m) => [m.toLowerCase()]) : REAL_MONTHS;
	const matches = (name: string): boolean => {
		if (name === word || (word.length >= 3 && name.startsWith(word))) return true;
		let same = 0;
		while (same < word.length && word[same] === name[same]) same++;
		return same >= Math.max(4, name.length - 3) && word.length <= name.length + 2;
	};
	const exact = names.findIndex((forms) => forms.includes(word));
	return exact >= 0 ? exact : names.findIndex((forms) => forms.some(matches));
}

/** "100 years ago", "in 5 days", "last winter", "yesterday". */
function readRelative(words: string[]): number | null {
	if (words.length === 1) {
		if (/^(yesterday|вчера)$/.test(words[0])) return -1 / 365;
		if (/^(tomorrow|завтра)$/.test(words[0])) return 1 / 365;
		if (/^(today|now|сегодня|сейчас)$/.test(words[0])) return 0;
	}
	let count = 0;
	let unit: number | null = null;
	let sign = 0;
	for (const word of words) {
		const n = /^\d+(\.\d+)?$/.test(word) ? Number(word) : COUNTS[word];
		const u = unitYears(word) ?? (LAST.test(words[0]) || NEXT.test(words[0]) ? (seasonPart(word) !== null ? 0.5 : null) : null);
		if (n !== undefined) count = n >= 100 && count > 0 ? count * n : count + n;
		else if (u !== null && unit === null) unit = u;
		else if (PAST.test(word) || LAST.test(word)) sign = -1;
		else if (FUTURE.test(word) || NEXT.test(word)) sign = sign || 1;
		else if (!FILLER.test(word)) return null;
	}
	return unit === null || sign === 0 ? null : sign * (count || 1) * unit;
}

/** "1204", "spring 1204", "12 Frostfall 1204, Second Age", "Day 12". */
function readCalendar(text: string, cal: StoryCalendar): CalendarReading | null {
	const monthCount = cal.months.length || 12;
	const inYear = (month: number, day: number) => (month + Math.min(day - 1, 40) / 41) / monthCount;

	const digits = /^(-?\d{1,6})[-./](\d{1,2})(?:[-./](\d{1,2}))?$/.exec(text) ?? null;
	const reversed = /^(\d{1,2})[-./](\d{1,2})[-./](\d{3,6})$/.exec(text);
	if (digits || reversed) {
		const [year, month, day] = reversed
			? [Number(reversed[3]), Number(reversed[2]), Number(reversed[1])]
			: [Number(digits?.[1]), Number(digits?.[2]), Number(digits?.[3] ?? 1)];
		if (month >= 1 && month <= monthCount) return { era: null, year, part: inYear(month - 1, day) };
	}
	const span = /^(\d{1,6})\s*[-–—]\s*\d{1,6}$/.exec(text);
	if (span) return { era: null, year: Number(span[1]), part: null };

	// Names of several words come out first: eras (or their initials), months.
	let rest = ` ${text} `;
	const take = (name: string): boolean => {
		const at = rest.indexOf(` ${name.toLowerCase()} `);
		if (name === '' || at < 0) return false;
		rest = rest.slice(0, at + 1) + rest.slice(at + name.length + 1);
		return true;
	};
	const byLength = (list: string[]) => list.map((name, i) => ({ name, i })).sort((a, b) => b.name.length - a.name.length);
	const initials = (name: string) => (name.includes(' ') ? name.split(/\s+/).map((w) => w[0]).join('') : '');
	const era = byLength(cal.eras).find(({ name }) => take(name) || take(initials(name)))?.i ?? null;
	let month = byLength(cal.months).find(({ name }) => name.includes(' ') && take(name))?.i ?? -1;

	const words = rest.trim().split(/\s+/).filter((w) => w !== '');
	const numbers: { value: number; long: boolean; nth: boolean }[] = [];
	let part: number | null = null;
	let stage: number | null = null;
	let unit: number | null = null;
	let before = false;
	let unknown = 0;
	for (const word of words) {
		const num = /^(-?\d+)(s|st|nd|rd|th|[-‑]?(го|й|е|я|ый|ой|ом))?$/.exec(word);
		if (num) numbers.push({ value: Number(num[1]), long: num[1].length >= 3, nth: num[2] !== undefined });
		else if (/^(bc|bce|до)$/.test(word)) before = true;
		else if (month < 0 && !FILLER.test(word) && monthIndex(word, cal) >= 0) month = monthIndex(word, cal);
		else if (seasonPart(word) !== null) part = seasonPart(word);
		else if (STAGES.some(([re]) => re.test(word))) stage = STAGES.find(([re]) => re.test(word))?.[1] ?? null;
		else if (unitYears(word) !== null) {
			// "Day 12" and "the 12th century" name a date; "12 days" is an
			// amount, with nothing here to count it from.
			const counted = numbers[numbers.length - 1];
			if (counted && !counted.nth && !NAMED_UNIT.test(word)) return null;
			unit ??= unitYears(word);
		} else if (!FILLER.test(word)) unknown++;
	}

	if (month >= 0) {
		const year = numbers.find((n) => n.long || n.value > 31) ?? (numbers.length > 1 ? numbers[numbers.length - 1] : undefined);
		const day = numbers.find((n) => n !== year);
		if (numbers.length > 2 || (unknown > 0 && !year?.long)) return null;
		return { era, year: year ? (before ? -year.value : year.value) : null, part: inYear(month, day?.value ?? 1) };
	}
	if (numbers.length > 1) return null;
	const [number] = numbers;
	if (!number) {
		// An era on its own, or a season of the present year.
		if (era !== null) return { era, year: Math.round((stage ?? 0) * ERA_YEARS), part: null };
		return part !== null && unknown === 0 ? { era, year: null, part } : null;
	}
	// A number among unknown words is a year only when it looks like one.
	if (unknown > 0 && !number.long && era === null) return null;
	if (unit !== null && unit !== 1) {
		if (unit >= 100) return { era, year: (before ? -1 : 1) * (number.value - 1) * unit, part: null };
		return unit < 1 ? { era, year: null, part: number.value * unit } : null;
	}
	return { era, year: before ? -number.value : number.value, part: part ?? stage };
}

function readDate(text: string, cal: StoryCalendar): Reading | null {
	const clean = text
		.toLowerCase()
		.replace(/(\d)[,\u00a0'](?=\d{3}(?!\d))/g, '$1')
		.replace(/[,;:()"“”«»~?!]/g, ' ')
		.replace(/(\p{L})\./gu, '$1 ')
		.replace(/\s+/g, ' ')
		.trim();
	if (clean === '') return null;
	const ago = readRelative(clean.split(' '));
	return ago !== null ? { ago } : readCalendar(clean, cal);
}

/** The story's present, when it's set to a date on the calendar. */
function readPresent(cal: StoryCalendar): CalendarReading | null {
	const now = readDate(cal.present, cal);
	return now && !('ago' in now) ? now : null;
}

/** Era and year as one number. A year with no era is in the present one. */
function yearsOf(date: CalendarReading, cal: StoryCalendar, now: CalendarReading | null, part = 0): number {
	const era = date.era ?? now?.era ?? Math.max(0, cal.eras.length - 1);
	return era * ERA_YEARS + (date.year ?? 0) + (date.part ?? part);
}

/** Now on the calendar, or null when the present isn't known to the year. */
function presentYears(cal: StoryCalendar): number | null {
	const now = readPresent(cal);
	return now && now.year !== null ? yearsOf(now, cal, null, YEAR_END) : null;
}

/** The present's year, for completing a month as it's typed. */
export function presentYear(cal: StoryCalendar): number | null {
	return readPresent(cal)?.year ?? null;
}

/** Where a date reads as sitting; null when it can't be read. */
export function dateSpot(text: string, cal: StoryCalendar): StorySpot | null {
	// The story's present is Now however it's written.
	if (dateKey(text) !== '' && dateKey(text) === dateKey(cal.present)) return { pos: 0, absolute: true };
	const date = readDate(text, cal);
	if (!date) return null;
	if ('ago' in date) return { pos: date.ago, absolute: false };
	const now = readPresent(cal);
	// A day with no year is one of the present year.
	if (date.year === null && date.era === null && now) {
		return { pos: (date.part ?? 0) - (now.part ?? YEAR_END), absolute: true };
	}
	const present = presentYears(cal);
	const years = yearsOf(date, cal, now);
	return { pos: present !== null ? years - present : UNANCHORED + years, absolute: true };
}

/** Whether a spot really is that far from Now. A calendar date isn't while the
 *  story's present is unknown. */
export function isSettled(spot: StorySpot): boolean {
	return spot.pos > UNANCHORED / 2;
}

/** Where a place stored in a note is now. */
export function storedSpot(stored: number, cal: StoryCalendar): StorySpot {
	if (stored > UNANCHORED / 2) return { pos: stored, absolute: false };
	const present = presentYears(cal);
	return { pos: present !== null ? stored - UNANCHORED - present : stored, absolute: true };
}

/** What a note stores for a place, so it keeps its neighbours when the story's
 *  present moves. */
export function storeSpot(spot: StorySpot, cal: StoryCalendar): number {
	const present = presentYears(cal);
	return spot.absolute && present !== null && spot.pos > UNANCHORED / 2 ? UNANCHORED + spot.pos + present : spot.pos;
}

/** A place between two others (null = past the end of the line). */
export function spotBetween(left: StorySpot | null, right: StorySpot | null): StorySpot {
	if (!left && !right) return { pos: -1, absolute: false };
	if (!left) return { pos: (right?.pos ?? 0) - 1, absolute: right?.absolute ?? false };
	// Halfway from a calendar date to one told from Now means nothing while the
	// present is unknown: stay right behind the calendar date.
	const apart = right !== null && left.pos < UNANCHORED / 2 && right.pos > UNANCHORED / 2;
	if (!right || apart) return { pos: left.pos + 1, absolute: left.absolute };
	return { pos: (left.pos + right.pos) / 2, absolute: left.absolute || right.absolute };
}

/** One spelling for "the same date": case and spacing don't tell dates apart. */
export function dateKey(text: string): string {
	return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface DateSuggestion {
	text: string;
	kind: 'past' | 'future' | 'calendar' | 'used';
	/** What's typed is only the beginning of this one, so Enter takes it. */
	completes: boolean;
}

/** What `typed` may be on its way to: a distance from Now, a month or era of
 *  the project's calendar, a date other notes already have (`used`). */
export function suggestDates(
	typed: string,
	cal: StoryCalendar,
	used: readonly string[],
	locale: string
): DateSuggestion[] {
	const key = dateKey(typed);
	const words = key.split(' ');
	const found: DateSuggestion[] = [];

	const amount = words.find((w) => /^\d{1,9}$/.test(w));
	if (amount !== undefined) {
		// "in 100 years" goes on from "100 y": every word typed starts one of
		// its words, in order.
		const goesOn = (label: string) => {
			const rest = label.split(' ');
			return words.every((word) => {
				const at = rest.findIndex((w) => (word === amount ? w === word : w.startsWith(word)));
				return at >= 0 && rest.splice(0, at + 1).length > 0;
			});
		};
		// A number alone may still become a year of the calendar.
		const alone = words.length === 1;
		const format = new Intl.RelativeTimeFormat(locale);
		for (const unit of alone ? (['year'] as const) : (['year', 'month', 'week', 'day'] as const)) {
			for (const kind of ['past', 'future'] as const) {
				// Long numbers come grouped ("1,000"); a date is typed without.
				const text = format
					.formatToParts(kind === 'past' ? -Number(amount) : Number(amount), unit)
					.map((p) => (p.type === 'group' ? '' : p.value))
					.join('');
				if (goesOn(text.toLowerCase())) found.push({ text, kind, completes: !alone });
			}
		}
	}

	// A month or an era that the last words begin; a month gets the present year.
	const ends = words.map((_, i) => words.slice(i).join(' '));
	const months = cal.months.length;
	[...cal.months, ...cal.eras].forEach((name, n) => {
		const at = ends.findIndex((end) => end.length >= 2 && !/^\d/.test(end) && name.toLowerCase().startsWith(end));
		if (at < 0) return;
		const before = typed.trim().split(/\s+/).slice(0, at);
		const year = n < months && !before.some((w) => /\d{3,}/.test(w)) ? presentYear(cal) : null;
		found.push({
			text: [...before, name, ...(year === null ? [] : [year])].join(' '),
			kind: 'calendar',
			completes: name.toLowerCase() !== ends[at],
		});
	});

	for (const text of used) {
		if (dateKey(text).includes(key)) found.push({ text, kind: 'used', completes: false });
	}
	const seen = new Set([key]);
	return found.filter(({ text }) => !seen.has(dateKey(text)) && seen.add(dateKey(text)));
}
