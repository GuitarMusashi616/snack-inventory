// Calendar days are 'YYYY-MM-DD' strings. Arithmetic runs in UTC so clock changes can't shift a day.
const DAY = 86_400_000;
const pad = (n, width = 2) => String(n).padStart(width, '0');

const parse = day => {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

/** The local calendar day of a moment. */
export function localDay(date) {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const addDays = (day, n) => new Date(parse(day) + n * DAY).toISOString().slice(0, 10);

export const daysBetween = (from, to) => Math.round((parse(to) - parse(from)) / DAY);

export function isDay(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  return new Date(parse(value)).toISOString().slice(0, 10) === value;
}

/** 'Jan 5', for messages. */
export const shortDay = day =>
  new Date(parse(day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
