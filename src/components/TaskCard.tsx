import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertCircle, Calendar, CheckCircle2, Clock, User } from 'lucide-react';
import type { Task } from '../types/hub';
import { formatDutchShortDate, getDeadlineState } from '../utils/dateUtils';
import { getAssigneeAvatarTone, getInitials } from '../utils/visualUtils';

interface TaskCardProps {
  task: Task;
  todayStr: string;
  onSelect: (task: Task) => void;
  isOverlay?: boolean;
}

export function TaskCard({ task, todayStr, onSelect, isOverlay = false }: TaskCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: task.id,
    data: {
      type: 'Task',
      task,
    },
    disabled: isOverlay,
  });

  const style = isOverlay
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition,
      };

  const deadlineState = getDeadlineState(task.deadline, task.status, todayStr);
  const hasAssignee = task.assignee.trim().length > 0;
  const hasRequester = task.requester.trim().length > 0;

  return (
    <article
      ref={isOverlay ? undefined : setNodeRef}
      style={style}
      {...(isOverlay ? {} : attributes)}
      {...(isOverlay ? {} : listeners)}
      onClick={() => {
        if (!isDragging) onSelect(task);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(task);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Taak: ${task.title}`}
      className={`group rounded-xl border bg-[#1B1E2B] p-4 text-left transition-all duration-150 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] ${
        isOverlay
          ? 'border-[#3B82F6] shadow-xl shadow-black/50 cursor-grabbing rotate-[0.5deg]'
          : isDragging
          ? 'opacity-35 border-[#3B82F6]/60 cursor-grabbing'
          : 'border-[#383D50] hover:border-[#525A75] hover:bg-[#1E2231] shadow-sm shadow-black/20 cursor-grab active:cursor-grabbing'
      }`}
    >
      {/* Title */}
      <h3 className="text-[15px] font-semibold leading-snug text-[#F1F5F9] break-words">
        {task.title}
      </h3>

      {/* Short Description (truncated on board) */}
      {task.description && (
        <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-[#9CA3AF] break-words">
          {task.description}
        </p>
      )}

      {/* Requester */}
      {hasRequester && (
        <p className="mt-2.5 flex items-center gap-1.5 text-xs text-[#9CA3AF] truncate">
          <User className="h-3.5 w-3.5 shrink-0 text-[#6B7280]" aria-hidden="true" />
          <span className="truncate">Voor: {task.requester}</span>
        </p>
      )}

      {/* Divider + Footer metadata */}
      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[#2A2F42] pt-3">
        {/* Assignee */}
        <div className="flex min-w-0 items-center gap-2">
          {hasAssignee ? (
            <>
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${getAssigneeAvatarTone(
                  task.assignee
                )}`}
              >
                {getInitials(task.assignee)}
              </span>
              <span className="truncate text-xs font-medium text-[#E2E8F0]">
                {task.assignee}
              </span>
            </>
          ) : (
            <span className="truncate text-xs text-[#6B7280]">Niet toegewezen</span>
          )}
        </div>

        {/* Deadline with semantic color + explicit text label */}
        <div className="shrink-0">
          {deadlineState === 'completed' && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {task.deadline ? `Afgerond · ${formatDutchShortDate(task.deadline)}` : 'Afgerond'}
              </span>
            </span>
          )}

          {deadlineState === 'overdue' && task.deadline && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-400 tabular-nums">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Verlopen · {formatDutchShortDate(task.deadline)}</span>
            </span>
          )}

          {deadlineState === 'today' && task.deadline && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 tabular-nums">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Vandaag · {formatDutchShortDate(task.deadline)}</span>
            </span>
          )}

          {deadlineState === 'upcoming' && task.deadline && (
            <span className="inline-flex items-center gap-1.5 text-xs text-[#9CA3AF] tabular-nums">
              <Calendar className="h-3.5 w-3.5 shrink-0 text-[#6B7280]" aria-hidden="true" />
              <span>{formatDutchShortDate(task.deadline)}</span>
            </span>
          )}

          {deadlineState === 'none' && (
            <span className="text-xs text-[#6B7280]">Geen deadline</span>
          )}
        </div>
      </div>
    </article>
  );
}
