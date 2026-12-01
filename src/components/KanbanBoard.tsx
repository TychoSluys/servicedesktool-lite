import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { CheckCircle2, CircleDashed, Clock } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Task, TaskStatus } from '../types/hub';
import { getAmsterdamTodayString } from '../utils/dateUtils';
import { KanbanColumn } from './KanbanColumn';
import { TaskCard } from './TaskCard';

interface KanbanBoardProps {
  tasks: Task[];
  onMoveTask: (taskId: string, targetStatus: TaskStatus, targetIndex?: number) => void;
  onSelectTask: (task: Task) => void;
  onDragActiveChange?: (isDragging: boolean) => void;
}

const COLUMN_DEFINITIONS: {
  status: TaskStatus;
  title: string;
  emptyMessage: string;
}[] = [
  {
    status: 'open',
    title: 'Openstaande taken',
    emptyMessage: 'Geen openstaande taken.',
  },
  {
    status: 'in_progress',
    title: 'In behandeling',
    emptyMessage: 'Er zijn nog geen taken in behandeling.',
  },
  {
    status: 'done',
    title: 'Afgeronde taken',
    emptyMessage: 'Geen afgeronde taken.',
  },
];

function isColumnStatus(id: unknown): id is TaskStatus {
  return id === 'open' || id === 'in_progress' || id === 'done';
}

export function KanbanBoard({
  tasks,
  onMoveTask,
  onSelectTask,
  onDragActiveChange,
}: KanbanBoardProps) {
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [overColumn, setOverColumn] = useState<TaskStatus | null>(null);

  const todayStr = getAmsterdamTodayString();

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const tasksByStatus = useMemo(() => {
    const grouped: Record<TaskStatus, Task[]> = {
      open: [],
      in_progress: [],
      done: [],
    };
    for (const task of tasks) {
      grouped[task.status].push(task);
    }
    grouped.open.sort((a, b) => a.order - b.order);
    grouped.in_progress.sort((a, b) => a.order - b.order);
    grouped.done.sort((a, b) => a.order - b.order);
    return grouped;
  }, [tasks]);

  const activeTask = useMemo(
    () => (activeTaskId ? tasks.find((t) => t.id === activeTaskId) ?? null : null),
    [activeTaskId, tasks]
  );

  const resolveColumnFromOverId = (overId: string | number | null): TaskStatus | null => {
    if (!overId) return null;
    if (isColumnStatus(overId)) return overId;
    const targetTask = tasks.find((t) => t.id === overId);
    return targetTask ? targetTask.status : null;
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveTaskId(String(event.active.id));
    onDragActiveChange?.(true);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const targetCol = resolveColumnFromOverId(event.over?.id ?? null);
    setOverColumn(targetCol);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveTaskId(null);
    setOverColumn(null);
    onDragActiveChange?.(false);

    if (!over) return;

    const draggedId = String(active.id);
    const overId = String(over.id);

    const targetStatus = resolveColumnFromOverId(overId);
    if (!targetStatus) return;

    if (isColumnStatus(overId)) {
      const targetList = tasksByStatus[targetStatus];
      onMoveTask(draggedId, targetStatus, targetList.length);
      return;
    }

    const fullTargetList = tasksByStatus[targetStatus];
    const isSameColumn = activeTask?.status === targetStatus;
    const referenceList = isSameColumn
      ? fullTargetList
      : fullTargetList.filter((t) => t.id !== draggedId);

    const overIndex = referenceList.findIndex((t) => t.id === overId);
    const targetIndex = overIndex >= 0 ? overIndex : referenceList.length;

    onMoveTask(draggedId, targetStatus, targetIndex);
  };

  const handleDragCancel = () => {
    setActiveTaskId(null);
    setOverColumn(null);
    onDragActiveChange?.(false);
  };

  const renderColumnIcon = (status: TaskStatus) => {
    if (status === 'open') {
      return <CircleDashed className="h-4 w-4 shrink-0 text-[#3B82F6]" aria-hidden="true" />;
    }
    if (status === 'in_progress') {
      return <Clock className="h-4 w-4 shrink-0 text-[#8B5CF6]" aria-hidden="true" />;
    }
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />;
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="flex gap-5 overflow-x-auto pb-4 lg:grid lg:grid-cols-3 lg:overflow-visible lg:pb-0">
        {COLUMN_DEFINITIONS.map((col) => (
          <KanbanColumn
            key={col.status}
            status={col.status}
            title={col.title}
            emptyMessage={col.emptyMessage}
            icon={renderColumnIcon(col.status)}
            tasks={tasksByStatus[col.status]}
            todayStr={todayStr}
            isDropTarget={overColumn === col.status && activeTask?.status !== col.status}
            onSelectTask={onSelectTask}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={{ duration: 150, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }}>
        {activeTask ? (
          <TaskCard
            task={activeTask}
            todayStr={todayStr}
            onSelect={() => {}}
            isOverlay
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
