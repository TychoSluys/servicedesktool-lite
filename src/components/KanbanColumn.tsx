import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { ReactNode } from 'react';
import type { Task, TaskStatus } from '../types/hub';
import { TaskCard } from './TaskCard';

interface KanbanColumnProps {
  status: TaskStatus;
  title: string;
  emptyMessage: string;
  icon: ReactNode;
  tasks: Task[];
  todayStr: string;
  isDropTarget: boolean;
  onSelectTask: (task: Task) => void;
}

export function KanbanColumn({
  status,
  title,
  emptyMessage,
  icon,
  tasks,
  todayStr,
  isDropTarget,
  onSelectTask,
}: KanbanColumnProps) {
  const { setNodeRef } = useDroppable({
    id: status,
    data: {
      type: 'Column',
      status,
    },
  });

  const taskIds = tasks.map((t) => t.id);

  return (
    <section
      aria-label={title}
      className={`flex min-w-[300px] flex-1 shrink-0 flex-col rounded-xl border transition-colors duration-150 lg:min-w-0 ${
        isDropTarget
          ? 'border-[#3B82F6]/65 bg-[#171B2B]'
          : 'border-[#25293A] bg-[#141724]'
      }`}
    >
      {/* Column Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[#25293A] px-4 py-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          {icon}
          <h2 className="truncate font-[var(--font-display)] text-sm font-semibold text-[#F1F5F9]">
            {title}
          </h2>
        </div>
        <span className="font-mono text-xs font-medium text-[#9CA3AF] tabular-nums">
          {tasks.length}
        </span>
      </div>

      {/* Droppable Task List */}
      <div
        ref={setNodeRef}
        className="flex min-h-[260px] flex-1 flex-col gap-3 p-3.5 sm:min-h-[380px]"
      >
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {tasks.length === 0 ? (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-[#2A2E40] px-4 py-10 text-center">
              <p className="text-sm text-[#6B7280]">{emptyMessage}</p>
            </div>
          ) : (
            tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                todayStr={todayStr}
                onSelect={onSelectTask}
              />
            ))
          )}
        </SortableContext>
      </div>
    </section>
  );
}
