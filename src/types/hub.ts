export type TaskStatus = 'open' | 'in_progress' | 'done';

export interface Task {
  id: string;
  title: string;
  description: string;
  requester: string;
  assignee: string;
  deadline: string | null; // YYYY-MM-DD
  status: TaskStatus;
  order: number;
  createdAt: string; // ISO timestamp
  completedAt: string | null; // ISO timestamp
}

export type EventColor = 'blue' | 'indigo' | 'purple' | 'violet' | 'sky';

export interface AgendaEvent {
  id: string;
  title: string;
  description: string;
  date: string; // YYYY-MM-DD
  allDay: boolean;
  startTime: string; // HH:mm or ''
  endTime: string; // HH:mm or ''
  participants: string;
  color: EventColor;
  createdAt: string; // ISO timestamp
}

export interface HubStoreData {
  tasks: Task[];
  events: AgendaEvent[];
}

export type ActiveView = 'takenbord' | 'agenda';

export interface TaskInput {
  title: string;
  description: string;
  requester: string;
  assignee: string;
  deadline: string | null;
  status?: TaskStatus;
}

export interface AgendaEventInput {
  title: string;
  description: string;
  date: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  participants: string;
  color: EventColor;
}
