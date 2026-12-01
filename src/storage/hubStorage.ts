import type {
  AgendaEvent,
  AgendaEventInput,
  HubStoreData,
  Task,
  TaskInput,
  TaskStatus,
} from '../types/hub';

export class ApiConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiConnectionError';
  }
}

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers ?? {}),
      },
      ...options,
    });
  } catch {
    throw new ApiConnectionError(
      'De server is momenteel niet bereikbaar. Controleer de verbinding met de servicedeskserver.'
    );
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const serverMessage =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Serverfout (${response.status}): de actie kon niet worden opgeslagen.`;
    throw new Error(serverMessage);
  }

  return payload as T;
}

export const apiHubStorage = {
  async fetchAll(): Promise<HubStoreData> {
    const [tasksRes, eventsRes] = await Promise.all([
      requestJson<{ tasks: Task[] }>('/api/tasks'),
      requestJson<{ events: AgendaEvent[] }>('/api/events'),
    ]);
    return {
      tasks: Array.isArray(tasksRes.tasks) ? tasksRes.tasks : [],
      events: Array.isArray(eventsRes.events) ? eventsRes.events : [],
    };
  },

  async createTask(input: TaskInput): Promise<Task> {
    const res = await requestJson<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.task;
  },

  async updateTask(id: string, input: TaskInput & { status: TaskStatus }): Promise<Task> {
    const res = await requestJson<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return res.task;
  },

  async moveTask(
    id: string,
    targetStatus: TaskStatus,
    targetIndex?: number
  ): Promise<Task[]> {
    const res = await requestJson<{ tasks: Task[] }>(
      `/api/tasks/${encodeURIComponent(id)}/move`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          status: targetStatus,
          ...(typeof targetIndex === 'number' ? { order: targetIndex } : {}),
        }),
      }
    );
    return res.tasks;
  },

  async deleteTask(id: string): Promise<void> {
    await requestJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  async createEvent(input: AgendaEventInput): Promise<AgendaEvent> {
    const res = await requestJson<{ event: AgendaEvent }>('/api/events', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.event;
  },

  async updateEvent(id: string, input: AgendaEventInput): Promise<AgendaEvent> {
    const res = await requestJson<{ event: AgendaEvent }>(
      `/api/events/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      }
    );
    return res.event;
  },

  async deleteEvent(id: string): Promise<void> {
    await requestJson<{ ok: boolean }>(`/api/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
