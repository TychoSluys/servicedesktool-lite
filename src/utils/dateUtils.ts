import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  parseISO,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import { nl } from 'date-fns/locale';
import type { TaskStatus } from '../types/hub';

export const AMSTERDAM_TIMEZONE = 'Europe/Amsterdam';

export interface CalendarDay {
  dateStr: string; // YYYY-MM-DD
  dayNumber: number;
  isCurrentMonth: boolean;
  isToday: boolean;
}

export type DeadlineState = 'none' | 'completed' | 'overdue' | 'today' | 'upcoming';

/**
 * Returns the current date in Europe/Amsterdam formatted as YYYY-MM-DD.
 * Automatically handles CET/CEST daylight saving transitions.
 */
export function getAmsterdamTodayString(): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: AMSTERDAM_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

/**
 * Returns the current { year, month } (month 0-11) in Europe/Amsterdam.
 */
export function getAmsterdamCurrentYearMonth(): { year: number; month: number } {
  const todayStr = getAmsterdamTodayString();
  const [yearStr, monthStr] = todayStr.split('-');
  return {
    year: Number(yearStr),
    month: Number(monthStr) - 1,
  };
}

/**
 * Generates all day cells for a Dutch Monday-first month calendar grid.
 * Relies on date-fns for exact month lengths and leap years.
 */
export function getMonthCalendarDays(year: number, month: number): CalendarDay[] {
  const monthStart = startOfMonth(new Date(year, month, 1));
  const monthEnd = endOfMonth(monthStart);
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const gridEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const todayStr = getAmsterdamTodayString();

  return eachDayOfInterval({ start: gridStart, end: gridEnd }).map((dayDate) => {
    const dateStr = format(dayDate, 'yyyy-MM-dd');
    return {
      dateStr,
      dayNumber: dayDate.getDate(),
      isCurrentMonth: dayDate.getMonth() === month && dayDate.getFullYear() === year,
      isToday: dateStr === todayStr,
    };
  });
}

export function stepYearMonth(
  year: number,
  month: number,
  delta: 1 | -1
): { year: number; month: number } {
  const current = new Date(year, month, 1);
  const next = delta === 1 ? addMonths(current, 1) : subMonths(current, 1);
  return {
    year: next.getFullYear(),
    month: next.getMonth(),
  };
}

export function formatDutchMonthYear(year: number, month: number): string {
  const formatted = format(new Date(year, month, 1), 'MMMM yyyy', { locale: nl });
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export function formatDutchShortDate(dateStr: string): string {
  const parsed = parseISO(dateStr);
  return format(parsed, 'd MMM', { locale: nl });
}

export function formatDutchLongDate(dateStr: string): string {
  const parsed = parseISO(dateStr);
  const formatted = format(parsed, 'EEEE d MMMM yyyy', { locale: nl });
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export function formatDutchTimestamp(isoStr: string): string {
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('nl-NL', {
    timeZone: AMSTERDAM_TIMEZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function getDeadlineState(
  deadline: string | null,
  status: TaskStatus,
  todayStr: string = getAmsterdamTodayString()
): DeadlineState {
  if (!deadline) {
    return status === 'done' ? 'completed' : 'none';
  }
  if (status === 'done') {
    return 'completed';
  }
  if (deadline < todayStr) {
    return 'overdue';
  }
  if (deadline === todayStr) {
    return 'today';
  }
  return 'upcoming';
}

export const DUTCH_WEEKDAYS = ['Ma', 'Di', 'Wo', 'Do', 'Vr', 'Za', 'Zo'] as const;
