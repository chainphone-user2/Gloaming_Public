/**
 * Lightweight native date/time formatting and duration humanizer replacing moment.js.
 * Uses standard Intl.DateTimeFormat and UTC-offset arithmetic with zero external dependencies.
 */

const enLongMonth = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
const enShortMonth = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const enLongWeekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
const enShortWeekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

const pad2 = (n: number) => String(n).padStart(2, '0');

function getDateParts(date: Date, utcOffsetHours?: number) {
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid date');
  if (utcOffsetHours !== undefined) {
    if (!Number.isFinite(utcOffsetHours) || utcOffsetHours < -24 || utcOffsetHours > 24) {
      throw new RangeError('UTC offset out of range');
    }
    const shifted = new Date(date.getTime() + utcOffsetHours * 3_600_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth(),
      day: shifted.getUTCDate(),
      weekday: shifted.getUTCDay(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
    };
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    weekday: date.getDay(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
  };
}

/** Formats a Date with Moment-compatible tokens (`YYYY`, `MM`, `DD`, `HH`, `mm`, `ss`, `LTS`, `LT`, `LLLL`, `LLL`, `LL`, `L`, etc.). */
export function formatDateTime(date: Date, pattern: string, utcOffsetHours?: number): string {
  const p = getDateParts(date, utcOffsetHours);
  const utcRef = new Date(Date.UTC(p.year, p.month, p.day, p.hour, p.minute, p.second));
  const hour12 = p.hour % 12 || 12;
  const ampm = p.hour < 12 ? 'AM' : 'PM';
  const monthLong = enLongMonth.format(utcRef);
  const monthShort = enShortMonth.format(utcRef);
  const weekdayLong = enLongWeekday.format(utcRef);
  const weekdayShort = enShortWeekday.format(utcRef);

  const lt = `${hour12}:${pad2(p.minute)} ${ampm}`;
  const lts = `${hour12}:${pad2(p.minute)}:${pad2(p.second)} ${ampm}`;
  const ll = `${monthLong} ${p.day}, ${p.year}`;
  const lll = `${ll} ${lt}`;
  const llll = `${weekdayLong}, ${lll}`;

  const tokenRe = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|s|LLLL|LLL|LTS|LT|LL|L|A|a/g;
  return pattern.replace(tokenRe, (token, literal: string | undefined) => {
    if (literal !== undefined) return literal;
    switch (token) {
      case 'YYYY': return String(p.year).padStart(4, '0');
      case 'YY': return String(p.year).slice(-2).padStart(2, '0');
      case 'MMMM': return monthLong;
      case 'MMM': return monthShort;
      case 'MM': return pad2(p.month + 1);
      case 'M': return String(p.month + 1);
      case 'DD': return pad2(p.day);
      case 'D': return String(p.day);
      case 'dddd': return weekdayLong;
      case 'ddd': return weekdayShort;
      case 'HH': return pad2(p.hour);
      case 'H': return String(p.hour);
      case 'hh': return pad2(hour12);
      case 'h': return String(hour12);
      case 'mm': return pad2(p.minute);
      case 'm': return String(p.minute);
      case 'ss': return pad2(p.second);
      case 's': return String(p.second);
      case 'A': return ampm;
      case 'a': return ampm.toLowerCase();
      case 'LTS': return lts;
      case 'LT': return lt;
      case 'LLLL': return llll;
      case 'LLL': return lll;
      case 'LL': return ll;
      case 'L': return `${pad2(p.month + 1)}/${pad2(p.day)}/${String(p.year).padStart(4, '0')}`;
      default: return token;
    }
  });
}

/** Parses common ISO / YYYY-MM-DD[ HH:mm[:ss]] / RFC date strings; returns null if invalid or calendar/clock rolls over. */
export function parseDateInput(input: string): Date | null {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) return null;
  const localMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (localMatch) {
    const [, ys, ms, ds, hs, mins, ss] = localMatch;
    const y = Number(ys), m = Number(ms), d = Number(ds);
    const h = hs ? Number(hs) : 0, min = mins ? Number(mins) : 0, s = ss ? Number(ss) : 0;
    if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59) return null;
    const parsed = new Date(y, m - 1, d, h, min, s);
    parsed.setFullYear(y);
    if (
      parsed.getFullYear() !== y ||
      parsed.getMonth() !== m - 1 ||
      parsed.getDate() !== d ||
      parsed.getHours() !== h ||
      parsed.getMinutes() !== min ||
      parsed.getSeconds() !== s
    ) return null;
    return parsed;
  }
  const isoDateCheck = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i);
  if (isoDateCheck) {
    const [, ys, ms, ds, hs, mins, ss] = isoDateCheck;
    const y = Number(ys), m = Number(ms), d = Number(ds);
    const h = hs ? Number(hs) : 0, min = mins ? Number(mins) : 0, s = ss ? Number(ss) : 0;
    if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59) return null;
    const probe = new Date(Date.UTC(y, m - 1, d, h, min, s));
    probe.setUTCFullYear(y);
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isNaN(timestamp)) return null;
  return new Date(timestamp);
}

/** Formats a millisecond delta into human-readable English text matching Moment duration humanize(). */
export function humanizeDurationMs(ms: number, withSuffix = false): string {
  if (!Number.isFinite(ms)) return 'a few seconds';
  const seconds = Math.round(Math.abs(ms) / 1000);
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);
  const months = Math.round(days / 30);
  const years = Math.round(days / 365);

  let text: string;
  if (seconds < 45) text = 'a few seconds';
  else if (seconds < 90) text = 'a minute';
  else if (minutes < 45) text = `${minutes} minutes`;
  else if (minutes < 90) text = 'an hour';
  else if (hours < 22) text = `${hours} hours`;
  else if (hours < 36) text = 'a day';
  else if (days < 26) text = `${days} days`;
  else if (days < 45) text = 'a month';
  else if (days < 320) text = `${Math.max(2, months)} months`;
  else if (days < 548) text = 'a year';
  else text = `${Math.max(2, years)} years`;

  if (!withSuffix) return text;
  return ms >= 0 ? `in ${text}` : `${text} ago`;
}
