import { useCallback, useEffect, useState } from 'react';
import { generateUniqueId, localStorageHubStorage } from '../storage/hubStorage';
import type {
  AgendaEvent,
  AgendaEventInput,
  HubStoreData,
  Task,
  TaskInput,
  TaskStatus,
} from '../types/hub';

function reindexColumnOrders(tasks: Task[]): Task[] {
  const buckets: Record<TaskStatus, Task[]> = {
    open: [],
    in_progress: [],
    done: [],
  };
  for (const task of tasks) {
    buckets[task.status].push(task);
  }
  const result: Task[] = [];
  (['open', 'in_progress', 'done'] as const).forEach((status) => {
    const sorted = buckets[status].sort((a, b) => a.order - b.order);
    sorted.forEach((task, idx) => {
      result.push({ ...task, order: idx });
    });
  });
  return result;
}

export function useHubStore() {
  const [data, setData] = useState<HubStoreData>(() => localStorageHubStorage.load());

  useEffect(() => {
    return localStorageHubStorage.subscribe((nextData) => {
      setData(nextData);
    });
  }, []);

  const updateStore = useCallback((updater: (prev: HubStoreData) => HubStoreData) => {
    setData((prev) => {
      const next = updater(prev);
      localStorageHubStorage.save(next);
      return next;
    });
  }, []);

  const createTask = useCallback(
    (input: TaskInput): Task => {
      const status: TaskStatus = input.status ?? 'open';
      const now = new Date().toISOString();
      const newTask: Task = {
        id: generateUniqueId(),
        title: input.title.trim(),
        description: input.description.trim(),
        requester: input.requester.trim(),
        assignee: input.assignee.trim(),
        deadline: input.deadline || null,
        status,
        order: Date.now(),
        createdAt: now,
        completedAt: status === 'done' ? now : null,
      };

      updateStore((prev) => {
        const filtered = prev.tasks.filter((t) => t.id !== newTask.id);
        const maxOrder = filtered
          .filter((t) => t.status === status)
          .reduce((max, t) => Math.max(max, t.order), -1);
        const inserted: Task = { ...newTask, order: maxOrder + 1 };
        return {
          ...prev,
          tasks: reindexColumnOrders([...filtered, inserted]),
        };
      });

      return newTask;
    },
    [updateStore]
  );

  const updateTask = useCallback(
    (id: string, input: TaskInput & { status: TaskStatus }) => {
      const now = new Date().toISOString();
      updateStore((prev) => {
        const existing = prev.tasks.find((t) => t.id === id);
        if (!existing) return prev;

        const nextStatus = input.status;
        let completedAt = existing.completedAt;
        if (nextStatus === 'done' && existing.status !== 'done') {
          completedAt = now;
        } else if (nextStatus !== 'done') {
          completedAt = null;
        }

        const statusChanged = existing.status !== nextStatus;
        const maxOrderInTarget = statusChanged
          ? prev.tasks
              .filter((t) => t.status === nextStatus && t.id !== id)
              .reduce((max, t) => Math.max(max, t.order), -1) + 1
          : existing.order;

        const updatedTasks = prev.tasks.map((t) =>
          t.id === id
            ? {
                ...t,
                title: input.title.trim(),
                description: input.description.trim(),
                requester: input.requester.trim(),
                assignee: input.assignee.trim(),
                deadline: input.deadline || null,
                status: nextStatus,
                order: maxOrderInTarget,
                completedAt,
              }
            : t
        );

        return {
          ...prev,
          tasks: reindexColumnOrders(updatedTasks),
        };
      });
    },
    [updateStore]
  );

  const moveTask = useCallback(
    (taskId: string, targetStatus: TaskStatus, targetIndex?: number) => {
      const now = new Date().toISOString();
      updateStore((prev) => {
        const taskToMove = prev.tasks.find((t) => t.id === taskId);
        if (!taskToMove) return prev;

        let completedAt = taskToMove.completedAt;
        if (targetStatus === 'done' && taskToMove.status !== 'done') {
          completedAt = now;
        } else if (targetStatus !== 'done') {
          completedAt = null;
        }

        const updatedMovingTask: Task = {
          ...taskToMove,
          status: targetStatus,
          completedAt,
        };

        const otherTasks = prev.tasks.filter((t) => t.id !== taskId);
        const targetColumnTasks = otherTasks
          .filter((t) => t.status === targetStatus)
          .sort((a, b) => a.order - b.order);

        const clampedIndex =
          typeof targetIndex === 'number'
            ? Math.max(0, Math.min(targetIndex, targetColumnTasks.length))
            : targetColumnTasks.length;

        targetColumnTasks.splice(clampedIndex, 0, updatedMovingTask);

        const reindexedTarget = targetColumnTasks.map((t, idx) => ({
          ...t,
          order: idx,
        }));

        const untouchedTasks = otherTasks.filter((t) => t.status !== targetStatus);

        return {
          ...prev,
          tasks: reindexColumnOrders([...untouchedTasks, ...reindexedTarget]),
        };
      });
    },
    [updateStore]
  );

  const deleteTask = useCallback(
    (id: string) => {
      updateStore((prev) => ({
        ...prev,
        tasks: reindexColumnOrders(prev.tasks.filter((t) => t.id !== id)),
      }));
    },
    [updateStore]
  );

  const createEvent = useCallback(
    (input: AgendaEventInput): AgendaEvent => {
      const hasTime = Boolean(input.startTime || input.endTime);
      const isAllDay = input.allDay || !hasTime;
      const newEvent: AgendaEvent = {
        id: generateUniqueId(),
        title: input.title.trim(),
        description: input.description.trim(),
        date: input.date,
        allDay: isAllDay,
        startTime: isAllDay ? '' : input.startTime,
        endTime: isAllDay ? '' : input.endTime,
        participants: input.participants.trim(),
        color: input.color,
        createdAt: new Date().toISOString(),
      };

      updateStore((prev) => ({
        ...prev,
        events: [...prev.events.filter((e) => e.id !== newEvent.id), newEvent],
      }));

      return newEvent;
    },
    [updateStore]
  );

  const updateEvent = useCallback(
    (id: string, input: AgendaEventInput) => {
      const hasTime = Boolean(input.startTime || input.endTime);
      const isAllDay = input.allDay || !hasTime;
      updateStore((prev) => ({
        ...prev,
        events: prev.events.map((ev) =>
          ev.id === id
            ? {
                ...ev,
                title: input.title.trim(),
                description: input.description.trim(),
                date: input.date,
                allDay: isAllDay,
                startTime: isAllDay ? '' : input.startTime,
                endTime: isAllDay ? '' : input.endTime,
                participants: input.participants.trim(),
                color: input.color,
              }
            : ev
        ),
      }));
    },
    [updateStore]
  );

  const deleteEvent = useCallback(
    (id: string) => {
      updateStore((prev) => ({
        ...prev,
        events: prev.events.filter((ev) => ev.id !== id),
      }));
    },
    [updateStore]
  );

  return {
    tasks: data.tasks,
    events: data.events,
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    createEvent,
    updateEvent,
    deleteEvent,
  };
}
