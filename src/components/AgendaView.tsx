import {
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Plus,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AgendaEvent, Task } from '../types/hub';
import {
  DUTCH_WEEKDAYS,
  formatDutchLongDate,
  formatDutchMonthYear,
  getAmsterdamCurrentYearMonth,
  getAmsterdamTodayString,
  getDeadlineState,
  getMonthCalendarDays,
  stepYearMonth,
} from '../utils/dateUtils';
import { getEventColorMeta } from '../utils/visualUtils';

interface AgendaViewProps {
  tasks: Task[];
  events: AgendaEvent[];
  onCreateEventForDate: (dateStr: string) => void;
  onSelectEvent: (event: AgendaEvent) => void;
  onSelectTask: (task: Task) => void;
}

export function AgendaView({
  tasks,
  events,
  onCreateEventForDate,
  onSelectEvent,
  onSelectTask,
}: AgendaViewProps) {
  const initialYM = getAmsterdamCurrentYearMonth();
  const [viewYear, setViewYear] = useState(initialYM.year);
  const [viewMonth, setViewMonth] = useState(initialYM.month);

  const todayStr = getAmsterdamTodayString();

  const days = useMemo(
    () => getMonthCalendarDays(viewYear, viewMonth),
    [viewYear, viewMonth]
  );

  const eventsByDate = useMemo(() => {
    const map = new Map<string, AgendaEvent[]>();
    for (const ev of events) {
      const list = map.get(ev.date) ?? [];
      list.push(ev);
      map.set(ev.date, list);
    }
    for (const [key, list] of map.entries()) {
      list.sort((a, b) => {
        if (a.allDay && !b.allDay) return -1;
        if (!a.allDay && b.allDay) return 1;
        return a.startTime.localeCompare(b.startTime);
      });
      map.set(key, list);
    }
    return map;
  }, [events]);

  const tasksByDeadline = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.deadline) continue;
      const list = map.get(task.deadline) ?? [];
      list.push(task);
      map.set(task.deadline, list);
    }
    return map;
  }, [tasks]);

  const monthItemsSummary = useMemo(() => {
    const items: Array<
      | { kind: 'event'; date: string; event: AgendaEvent }
      | { kind: 'task'; date: string; task: Task }
    > = [];

    for (const day of days) {
      if (!day.isCurrentMonth) continue;
      const dayEvents = eventsByDate.get(day.dateStr) ?? [];
      const dayTasks = tasksByDeadline.get(day.dateStr) ?? [];
      for (const ev of dayEvents) {
        items.push({ kind: 'event', date: day.dateStr, event: ev });
      }
      for (const task of dayTasks) {
        items.push({ kind: 'task', date: day.dateStr, task });
      }
    }
    return items;
  }, [days, eventsByDate, tasksByDeadline]);

  const hasAnyItemInGrid = useMemo(() => {
    return days.some(
      (day) =>
        (eventsByDate.get(day.dateStr)?.length ?? 0) > 0 ||
        (tasksByDeadline.get(day.dateStr)?.length ?? 0) > 0
    );
  }, [days, eventsByDate, tasksByDeadline]);

  const handlePrevMonth = () => {
    const next = stepYearMonth(viewYear, viewMonth, -1);
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  const handleNextMonth = () => {
    const next = stepYearMonth(viewYear, viewMonth, 1);
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  const handleGoToday = () => {
    const current = getAmsterdamCurrentYearMonth();
    setViewYear(current.year);
    setViewMonth(current.month);
  };

  const getTaskChipStyle = (task: Task) => {
    const state = getDeadlineState(task.deadline, task.status, todayStr);
    if (state === 'completed') {
      return 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25';
    }
    if (state === 'overdue') {
      return 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25';
    }
    if (state === 'today') {
      return 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25';
    }
    return 'border-[#3B82F6]/40 bg-[#3B82F6]/18 text-[#DBEAFE] hover:bg-[#3B82F6]/28';
  };

  return (
    <div className="space-y-4">
      {/* Calendar Container */}
      <section className="overflow-hidden rounded-xl border border-[#2A2F42] bg-[#141724] shadow-sm shadow-black/25">
        {/* Calendar Header Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#25293A] bg-[#181B29] px-4 py-3.5 sm:px-6">
          <h1 className="font-[var(--font-display)] text-lg font-semibold tracking-tight text-[#F1F5F9] sm:text-xl">
            {formatDutchMonthYear(viewYear, viewMonth)}
          </h1>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-lg border border-[#383D50] bg-[#121521] p-0.5">
              <button
                type="button"
                onClick={handlePrevMonth}
                aria-label="Vorige maand"
                className="rounded-md p-1.5 text-[#9CA3AF] transition-colors hover:bg-[#1E2231] hover:text-[#F1F5F9] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleGoToday}
                className="rounded-md px-3 py-1 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#1E2231] cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
              >
                Vandaag
              </button>
              <button
                type="button"
                onClick={handleNextMonth}
                aria-label="Volgende maand"
                className="rounded-md p-1.5 text-[#9CA3AF] transition-colors hover:bg-[#1E2231] hover:text-[#F1F5F9] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => onCreateEventForDate(todayStr)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#8B5CF6] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#7C3AED] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Agendapunt</span>
            </button>
          </div>
        </div>

        {/* Weekday Header */}
        <div className="grid grid-cols-7 border-b border-[#25293A] bg-[#171A28]">
          {DUTCH_WEEKDAYS.map((weekday) => (
            <div
              key={weekday}
              className="py-2.5 text-center text-xs font-medium text-[#9CA3AF]"
            >
              {weekday}
            </div>
          ))}
        </div>

        {/* Month Grid */}
        <div className="grid grid-cols-7 divide-x divide-y divide-[#232738]">
          {days.map((day) => {
            const dayEvents = eventsByDate.get(day.dateStr) ?? [];
            const dayTasks = tasksByDeadline.get(day.dateStr) ?? [];
            const totalItems = dayEvents.length + dayTasks.length;

            return (
              <div
                key={day.dateStr}
                role="button"
                tabIndex={0}
                onClick={() => onCreateEventForDate(day.dateStr)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onCreateEventForDate(day.dateStr);
                  }
                }}
                aria-label={`${formatDutchLongDate(day.dateStr)}. Klik om een agendapunt toe te voegen.`}
                className={`group relative flex min-h-[76px] flex-col p-1.5 text-left transition-colors sm:min-h-[116px] sm:p-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#8B5CF6] ${
                  day.isToday
                    ? 'bg-[#3B82F6]/[0.08] hover:bg-[#3B82F6]/[0.13]'
                    : day.isCurrentMonth
                    ? 'bg-[#141724] hover:bg-[#191D2D]'
                    : 'bg-[#10121C]/70 hover:bg-[#151826]'
                }`}
              >
                {/* Day Number Header */}
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-xs font-medium tabular-nums sm:h-7 sm:w-7 sm:text-sm ${
                      day.isToday
                        ? 'bg-[#3B82F6] text-white font-semibold'
                        : day.isCurrentMonth
                        ? 'text-[#E2E8F0]'
                        : 'text-[#52586B]'
                    }`}
                  >
                    {day.dayNumber}
                  </span>

                  <span
                    aria-hidden="true"
                    className="hidden h-5 w-5 items-center justify-center rounded text-[#6B7280] opacity-0 transition-opacity group-hover:opacity-100 sm:inline-flex"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </span>
                </div>

                {/* Desktop / Tablet items inside grid cell */}
                <div className="mt-1.5 hidden flex-col gap-1 sm:flex">
                  {dayEvents.map((ev) => {
                    const colorMeta = getEventColorMeta(ev.color);
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectEvent(ev);
                        }}
                        title={
                          ev.allDay
                            ? `${ev.title} (Hele dag)`
                            : `${ev.startTime}${ev.endTime ? `–${ev.endTime}` : ''} ${ev.title}`
                        }
                        className={`flex w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors cursor-pointer ${colorMeta.chipClass}`}
                      >
                        <CalendarIcon className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
                        {!ev.allDay && ev.startTime && (
                          <span className="shrink-0 font-mono text-[10px] opacity-85 tabular-nums">
                            {ev.startTime}
                          </span>
                        )}
                        <span className="truncate">{ev.title}</span>
                      </button>
                    );
                  })}

                  {dayTasks.map((task) => {
                    const isDone = task.status === 'done';
                    return (
                      <button
                        key={task.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectTask(task);
                        }}
                        title={`Taakdeadline: ${task.title}${isDone ? ' (Afgerond)' : ''}`}
                        className={`flex w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors cursor-pointer ${getTaskChipStyle(
                          task
                        )}`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <ClipboardList className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        <span className={`truncate ${isDone ? 'line-through opacity-85' : ''}`}>
                          {task.title}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Compact Mobile Dots / Count inside small cell */}
                {totalItems > 0 && (
                  <div className="mt-auto flex flex-wrap items-center gap-1 pt-1 sm:hidden">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <span
                        key={ev.id}
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${getEventColorMeta(ev.color).swatchClass}`}
                      />
                    ))}
                    {dayTasks.slice(0, 3).map((task) => (
                      <span
                        key={task.id}
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-xs ${
                          task.status === 'done' ? 'bg-emerald-400' : 'bg-[#3B82F6]'
                        }`}
                      />
                    ))}
                    {totalItems > 6 && (
                      <span className="text-[9px] text-[#9CA3AF] tabular-nums">
                        +{totalItems - 6}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer Legend & Empty state */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#25293A] bg-[#181B29] px-4 py-3 text-xs text-[#9CA3AF] sm:px-6">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <ClipboardList className="h-3.5 w-3.5 text-[#3B82F6]" aria-hidden="true" />
              <span>Taakdeadline</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <CalendarIcon className="h-3.5 w-3.5 text-[#8B5CF6]" aria-hidden="true" />
              <span>Agendapunt</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>Afgeronde taak</span>
            </span>
          </div>

          {!hasAnyItemInGrid && (
            <p className="text-xs text-[#9CA3AF]">Er zijn geen activiteiten gepland.</p>
          )}
        </div>
      </section>

      {/* Mobile readable agenda list for current month */}
      <section className="rounded-xl border border-[#2A2F42] bg-[#141724] p-4 sm:hidden">
        <h2 className="font-[var(--font-display)] text-sm font-semibold text-[#F1F5F9]">
          Activiteiten in {formatDutchMonthYear(viewYear, viewMonth).toLowerCase()}
        </h2>
        {monthItemsSummary.length === 0 ? (
          <p className="mt-2 text-sm text-[#6B7280]">Er zijn geen activiteiten gepland.</p>
        ) : (
          <div className="mt-3 space-y-2">
            {monthItemsSummary.map((item) => {
              if (item.kind === 'event') {
                const ev = item.event;
                const colorMeta = getEventColorMeta(ev.color);
                return (
                  <button
                    key={`m-ev-${ev.id}`}
                    type="button"
                    onClick={() => onSelectEvent(ev)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs ${colorMeta.chipClass}`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <CalendarIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate font-medium">{ev.title}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] opacity-85 tabular-nums">
                      {ev.date.slice(8, 10)}/{ev.date.slice(5, 7)}
                      {!ev.allDay && ev.startTime ? ` · ${ev.startTime}` : ''}
                    </span>
                  </button>
                );
              }
              const task = item.task;
              const isDone = task.status === 'done';
              return (
                <button
                  key={`m-task-${task.id}`}
                  type="button"
                  onClick={() => onSelectTask(task)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs ${getTaskChipStyle(
                    task
                  )}`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isDone ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ClipboardList className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className={`truncate font-medium ${isDone ? 'line-through' : ''}`}>
                      {task.title}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] opacity-85 tabular-nums">
                    {item.date.slice(8, 10)}/{item.date.slice(5, 7)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
