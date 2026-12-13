const oneDay = 86_400_000;
const recentDays = 28;
const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'always' });

export function calendarDay(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(date);
  const number = (type: 'year' | 'month' | 'day') => Number(parts.find(part => part.type === type)?.value);
  return Date.UTC(number('year'), number('month') - 1, number('day')) / oneDay;
}

export function memoryDateLabel(created: string, today: number, timeZone: string) {
  const date = new Date(created);
  if (Number.isNaN(date.valueOf())) return '';
  const days = today - calendarDay(date, timeZone);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days >= 2 && days < 7) return relative.format(-days, 'day');
  if (days >= 7 && days < recentDays) return relative.format(-Math.floor(days / 7), 'week');
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone }).format(date);
}
