import { useCallback, useEffect, useRef, useState } from 'react';
import { apiHubStorage } from '../storage/hubStorage';
import type {
  AgendaEvent,
  AgendaEventInput,
  HubStoreData,
  Task,
  TaskInput,
  TaskStatus,
} from '../types/hub';

const POLL_INTERVAL_MS = 5000;

function applyOptimisticMove(
  tasks: Task[],
  taskId: string,
  targetStatus: TaskStatus,
  targetIndex?: number
): Task[] {
  const taskToMove = tasks.find((t) => t.id === taskId);
  if (!taskToMove) return tasks;

  const now = new Date().toISOString();
  const completedAt =
    targetStatus === 'done'
      ? taskToMove.status === 'done'
        ? taskToMove.completedAt
        : now
      : null;

  const updatedMoving: Task = {
    ...taskToMove,
    status: targetStatus,
    completedAt,
  };

  const otherTasks = tasks.filter((t) => t.id !== taskId);
  const targetColumnTasks = otherTasks
    .filter((t) => t.status === targetStatus)
    .sort((a, b) => a.order - b.order);

  const clampedIndex =
    typeof targetIndex === 'number'
      ? Math.max(0, Math.min(targetIndex, targetColumnTasks.length))
      : targetColumnTasks.length;

  targetColumnTasks.splice(clampedIndex, 0, updatedMoving);

  const reindexedTarget = targetColumnTasks.map((t, idx) => ({ ...t, order: idx }));
  const untouched = otherTasks.filter((t) => t.status !== targetStatus);

  return [...untouched, ...reindexedTarget];
}

export function useHubStore(isSyncPaused: boolean) {
  const [data, setData] = useState<HubStoreData>({ tasks: [], events: [] });
  const [isLoading, setIsLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);

  const isSyncPausedRef = useRef(isSyncPaused);
  isSyncPausedRef.current = isSyncPaused;

  const isFetchingRef = useRef(false);
  const mutationVersionRef = useRef(0);
  const wasPausedRef = useRef(isSyncPaused);
  const tasksRef = useRef<Task[]>(data.tasks);
  tasksRef.current = data.tasks;

  const refresh = useCallback(async (showLoading = false) => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    if (showLoading) {
      setIsLoading(true);
    }

    const requestMutationVersion = mutationVersionRef.current;

    try {
      const nextData = await apiHubStorage.fetchAll();
      // Ignore stale poll results if a local mutation ran while fetching
      if (requestMutationVersion === mutationVersionRef.current) {
        setData(nextData);
        setSyncError(null);
      }
    } catch (err) {
      setSyncError(
        err instanceof Error
          ? err.message
          : 'De server is niet bereikbaar. Wijzigingen kunnen tijdelijk niet worden opgehaald.'
      );
    } finally {
      isFetchingRef.current = false;
      setIsLoading(false);
    }
  }, []);

  // Initial load
  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  // 5-second background polling, paused during open forms or active drag-and-drop
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !isSyncPausedRef.current) {
        void refresh(false);
      }
    }, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !isSyncPausedRef.current) {
        void refresh(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refresh]);

  // Trigger immediate sync right after an open form closes or a drag finishes
  useEffect(() => {
    if (wasPausedRef.current && !isSyncPaused) {
      void refresh(false);
    }
    wasPausedRef.current = isSyncPaused;
  }, [isSyncPaused, refresh]);

  const createTask = useCallback(async (input: TaskInput): Promise<Task> => {
    mutationVersionRef.current += 1;
    try {
      const created = await apiHubStorage.createTask(input);
      setData((prev) => ({
        ...prev,
        tasks: [...prev.tasks.filter((t) => t.id !== created.id), created],
      }));
      setSyncError(null);
      return created;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'De taak kon niet worden aangemaakt.';
      setSyncError(message);
      throw err;
    }
  }, []);

  const updateTask = useCallback(
    async (id: string, input: TaskInput & { status: TaskStatus }): Promise<Task> => {
      mutationVersionRef.current += 1;
      try {
        const updated = await apiHubStorage.updateTask(id, input);
        setData((prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) => (t.id === id ? updated : t)),
        }));
        setSyncError(null);
        return updated;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'De taak kon niet worden bijgewerkt.';
        setSyncError(message);
        throw err;
      }
    },
    []
  );

  const moveTask = useCallback(
    async (taskId: string, targetStatus: TaskStatus, targetIndex?: number): Promise<void> => {
      mutationVersionRef.current += 1;
      const previousTasks = tasksRef.current;

      setData((prev) => ({
        ...prev,
        tasks: applyOptimisticMove(prev.tasks, taskId, targetStatus, targetIndex),
      }));

      try {
        const authoritativeTasks = await apiHubStorage.moveTask(
          taskId,
          targetStatus,
          targetIndex
        );
        setData((prev) => ({
          ...prev,
          tasks: authoritativeTasks,
        }));
        setSyncError(null);
      } catch (err) {
        setData((prev) => ({
          ...prev,
          tasks: previousTasks,
        }));
        setSyncError(
          err instanceof Error
            ? err.message
            : 'De taak kon niet worden verplaatst omdat de server onbereikbaar is.'
        );
      }
    },
    []
  );

  const deleteTask = useCallback(async (id: string): Promise<void> => {
    mutationVersionRef.current += 1;
    try {
      await apiHubStorage.deleteTask(id);
      setData((prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== id),
      }));
      setSyncError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'De taak kon niet worden verwijderd.';
      setSyncError(message);
      throw err;
    }
  }, []);

  const createEvent = useCallback(async (input: AgendaEventInput): Promise<AgendaEvent> => {
    mutationVersionRef.current += 1;
    try {
      const created = await apiHubStorage.createEvent(input);
      setData((prev) => ({
        ...prev,
        events: [...prev.events.filter((e) => e.id !== created.id), created],
      }));
      setSyncError(null);
      return created;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Het agendapunt kon niet worden opgeslagen.';
      setSyncError(message);
      throw err;
    }
  }, []);

  const updateEvent = useCallback(
    async (id: string, input: AgendaEventInput): Promise<AgendaEvent> => {
      mutationVersionRef.current += 1;
      try {
        const updated = await apiHubStorage.updateEvent(id, input);
        setData((prev) => ({
          ...prev,
          events: prev.events.map((ev) => (ev.id === id ? updated : ev)),
        }));
        setSyncError(null);
        return updated;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Het agendapunt kon niet worden bijgewerkt.';
        setSyncError(message);
        throw err;
      }
    },
    []
  );

  const deleteEvent = useCallback(async (id: string): Promise<void> => {
    mutationVersionRef.current += 1;
    try {
      await apiHubStorage.deleteEvent(id);
      setData((prev) => ({
        ...prev,
        events: prev.events.filter((ev) => ev.id !== id),
      }));
      setSyncError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Het agendapunt kon niet worden verwijderd.';
      setSyncError(message);
      throw err;
    }
  }, []);

  return {
    tasks: data.tasks,
    events: data.events,
    isLoading,
    syncError,
    refresh: () => refresh(false),
    clearSyncError: () => setSyncError(null),
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    createEvent,
    updateEvent,
    deleteEvent,
  };
}
