import type { AgendaEvent, EventColor, HubStoreData, Task, TaskStatus } from '../types/hub';

const STORAGE_KEY = 'servicedesk_hub_lite_data_v1';

const VALID_STATUSES: ReadonlySet<TaskStatus> = new Set(['open', 'in_progress', 'done']);
const VALID_COLORS: ReadonlySet<EventColor> = new Set(['blue', 'indigo', 'purple', 'violet', 'sky']);

export interface HubStorageAdapter {
  load(): HubStoreData;
  save(data: HubStoreData): void;
  subscribe(listener: (data: HubStoreData) => void): () => void;
}

export function generateUniqueId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function deduplicateById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (item && typeof item.id === 'string' && item.id.trim() !== '' && !seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

function sanitizeTask(raw: unknown, fallbackOrder: number): Task | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return null;

  const status: TaskStatus =
    typeof obj.status === 'string' && VALID_STATUSES.has(obj.status as TaskStatus)
      ? (obj.status as TaskStatus)
      : 'open';

  const deadline =
    typeof obj.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.deadline)
      ? obj.deadline
      : null;

  return {
    id: obj.id,
    title: obj.title.trim(),
    description: typeof obj.description === 'string' ? obj.description : '',
    requester: typeof obj.requester === 'string' ? obj.requester : '',
    assignee: typeof obj.assignee === 'string' ? obj.assignee : '',
    deadline,
    status,
    order: typeof obj.order === 'number' && Number.isFinite(obj.order) ? obj.order : fallbackOrder,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    completedAt:
      status === 'done' && typeof obj.completedAt === 'string' ? obj.completedAt : null,
  };
}

function sanitizeEvent(raw: unknown): AgendaEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return null;
  if (typeof obj.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.date)) return null;

  const startTime =
    typeof obj.startTime === 'string' && /^\d{2}:\d{2}$/.test(obj.startTime)
      ? obj.startTime
      : '';
  const endTime =
    typeof obj.endTime === 'string' && /^\d{2}:\d{2}$/.test(obj.endTime) ? obj.endTime : '';
  const hasTime = startTime !== '' || endTime !== '';
  const allDay = typeof obj.allDay === 'boolean' ? obj.allDay : !hasTime;

  const color: EventColor =
    typeof obj.color === 'string' && VALID_COLORS.has(obj.color as EventColor)
      ? (obj.color as EventColor)
      : 'purple';

  return {
    id: obj.id,
    title: obj.title.trim(),
    description: typeof obj.description === 'string' ? obj.description : '',
    date: obj.date,
    allDay: hasTime ? allDay : true,
    startTime: allDay ? '' : startTime,
    endTime: allDay ? '' : endTime,
    participants: typeof obj.participants === 'string' ? obj.participants : '',
    color,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
  };
}

function normalizeStoreData(raw: unknown): HubStoreData {
  if (!raw || typeof raw !== 'object') {
    return { tasks: [], events: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawTasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  const rawEvents = Array.isArray(obj.events) ? obj.events : [];

  const sanitizedTasks = rawTasks
    .map((item, idx) => sanitizeTask(item, idx))
    .filter((item): item is Task => item !== null);

  const sanitizedEvents = rawEvents
    .map((item) => sanitizeEvent(item))
    .filter((item): item is AgendaEvent => item !== null);

  return {
    tasks: deduplicateById(sanitizedTasks),
    events: deduplicateById(sanitizedEvents),
  };
}

export const localStorageHubStorage: HubStorageAdapter = {
  load(): HubStoreData {
    try {
      const serialized = window.localStorage.getItem(STORAGE_KEY);
      if (!serialized) {
        return { tasks: [], events: [] };
      }
      const parsed: unknown = JSON.parse(serialized);
      return normalizeStoreData(parsed);
    } catch {
      return { tasks: [], events: [] };
    }
  },

  save(data: HubStoreData): void {
    try {
      const cleanData: HubStoreData = {
        tasks: deduplicateById(data.tasks),
        events: deduplicateById(data.events),
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanData));
    } catch {
      // Storage quota exceeded or unavailable
    }
  },

  subscribe(listener: (data: HubStoreData) => void): () => void {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        listener(this.load());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  },
};
