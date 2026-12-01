import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import type {
  AgendaEvent,
  AgendaEventInput,
  EventColor,
  Task,
  TaskInput,
  TaskStatus,
} from '../src/types/hub.ts';

interface TaskRow {
  id: string;
  title: string;
  description: string;
  requester: string;
  assignee: string;
  deadline: string | null;
  status: TaskStatus;
  sort_order: number;
  created_at: string;
  completed_at: string | null;
}

interface EventRow {
  id: string;
  title: string;
  description: string;
  date: string;
  all_day: number;
  start_time: string;
  end_time: string;
  participants: string;
  color: EventColor;
  created_at: string;
}

let dbInstance: SqliteDatabase | null = null;
let activeDbPath = '';

export function resolveDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), 'data', 'hub.db');
}

function mapTaskRow(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    requester: row.requester,
    assignee: row.assignee,
    deadline: row.deadline,
    status: row.status,
    order: row.sort_order,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

function mapEventRow(row: EventRow): AgendaEvent {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    date: row.date,
    allDay: row.all_day === 1,
    startTime: row.start_time,
    endTime: row.end_time,
    participants: row.participants,
    color: row.color,
    createdAt: row.created_at,
  };
}

function runMigrations(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  if (!applied.has(1)) {
    const migrateV1 = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          requester TEXT NOT NULL DEFAULT '',
          assignee TEXT NOT NULL DEFAULT '',
          deadline TEXT,
          status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done')),
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_status_order
          ON tasks (status, sort_order);

        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          date TEXT NOT NULL,
          all_day INTEGER NOT NULL DEFAULT 1,
          start_time TEXT NOT NULL DEFAULT '',
          end_time TEXT NOT NULL DEFAULT '',
          participants TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT 'purple'
            CHECK (color IN ('blue', 'indigo', 'purple', 'violet', 'sky')),
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_events_date
          ON events (date);
      `);

      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        1,
        new Date().toISOString()
      );
    });
    migrateV1.immediate();
  }
}

export function initDatabase(): SqliteDatabase {
  if (dbInstance) {
    return dbInstance;
  }

  activeDbPath = resolveDatabasePath();
  fs.mkdirSync(path.dirname(activeDbPath), { recursive: true });

  const db = new Database(activeDbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  runMigrations(db);
  dbInstance = db;
  return db;
}

export function getDatabase(): SqliteDatabase {
  return dbInstance ?? initDatabase();
}

export function getActiveDatabasePath(): string {
  return activeDbPath || resolveDatabasePath();
}

export function closeDatabase(): void {
  if (dbInstance) {
    try {
      dbInstance.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // Ignore checkpoint error during shutdown
    }
    dbInstance.close();
    dbInstance = null;
  }
}

export function checkDatabaseHealth(): { ok: boolean; error?: string } {
  try {
    const db = getDatabase();
    const row = db.prepare('SELECT 1 AS alive').get() as { alive: number } | undefined;
    return { ok: row?.alive === 1 };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Onbekende databasefout',
    };
  }
}

function reindexStatusOrders(db: SqliteDatabase, status: TaskStatus): void {
  const rows = db
    .prepare('SELECT id FROM tasks WHERE status = ? ORDER BY sort_order ASC, created_at ASC')
    .all(status) as Array<{ id: string }>;
  const updateOrder = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
  for (let i = 0; i < rows.length; i += 1) {
    updateOrder.run(i, rows[i].id);
  }
}

export function listTasks(): Task[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, title, description, requester, assignee, deadline, status, sort_order, created_at, completed_at
       FROM tasks
       ORDER BY status ASC, sort_order ASC, created_at ASC`
    )
    .all() as TaskRow[];
  return rows.map(mapTaskRow);
}

export function createTask(input: TaskInput): Task {
  const db = getDatabase();
  const status: TaskStatus = input.status ?? 'open';
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  const run = db.transaction(() => {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM tasks WHERE status = ?')
      .get(status) as { max_order: number };
    const nextOrder = maxRow.max_order + 1;
    const completedAt = status === 'done' ? now : null;

    db.prepare(
      `INSERT INTO tasks (
        id, title, description, requester, assignee, deadline, status, sort_order, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.title,
      input.description,
      input.requester,
      input.assignee,
      input.deadline,
      status,
      nextOrder,
      now,
      completedAt
    );

    const created = db
      .prepare(
        `SELECT id, title, description, requester, assignee, deadline, status, sort_order, created_at, completed_at
         FROM tasks WHERE id = ?`
      )
      .get(id) as TaskRow;
    return mapTaskRow(created);
  });

  return run.immediate();
}

export function updateTask(
  id: string,
  input: TaskInput & { status: TaskStatus }
): Task | null {
  const db = getDatabase();
  const now = new Date().toISOString();

  const run = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, status, sort_order, completed_at
         FROM tasks WHERE id = ?`
      )
      .get(id) as { id: string; status: TaskStatus; sort_order: number; completed_at: string | null } | undefined;

    if (!existing) {
      return null;
    }

    const nextStatus = input.status;
    let completedAt = existing.completed_at;
    if (nextStatus === 'done' && existing.status !== 'done') {
      completedAt = now;
    } else if (nextStatus !== 'done') {
      completedAt = null;
    }

    const statusChanged = existing.status !== nextStatus;
    let nextOrder = existing.sort_order;
    if (statusChanged) {
      const maxRow = db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM tasks WHERE status = ? AND id != ?'
        )
        .get(nextStatus, id) as { max_order: number };
      nextOrder = maxRow.max_order + 1;
    }

    db.prepare(
      `UPDATE tasks
       SET title = ?, description = ?, requester = ?, assignee = ?, deadline = ?,
           status = ?, sort_order = ?, completed_at = ?
       WHERE id = ?`
    ).run(
      input.title,
      input.description,
      input.requester,
      input.assignee,
      input.deadline,
      nextStatus,
      nextOrder,
      completedAt,
      id
    );

    if (statusChanged) {
      reindexStatusOrders(db, existing.status);
      reindexStatusOrders(db, nextStatus);
    }

    const updated = db
      .prepare(
        `SELECT id, title, description, requester, assignee, deadline, status, sort_order, created_at, completed_at
         FROM tasks WHERE id = ?`
      )
      .get(id) as TaskRow;
    return mapTaskRow(updated);
  });

  return run.immediate();
}

export function moveTask(
  id: string,
  targetStatus: TaskStatus,
  targetIndex?: number
): Task[] | null {
  const db = getDatabase();
  const now = new Date().toISOString();

  const run = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, status, completed_at
         FROM tasks WHERE id = ?`
      )
      .get(id) as { id: string; status: TaskStatus; completed_at: string | null } | undefined;

    if (!existing) {
      return null;
    }

    let completedAt = existing.completed_at;
    if (targetStatus === 'done' && existing.status !== 'done') {
      completedAt = now;
    } else if (targetStatus !== 'done') {
      completedAt = null;
    }

    const targetRows = db
      .prepare(
        'SELECT id FROM tasks WHERE status = ? AND id != ? ORDER BY sort_order ASC, created_at ASC'
      )
      .all(targetStatus, id) as Array<{ id: string }>;

    const clampedIndex =
      typeof targetIndex === 'number' && Number.isFinite(targetIndex)
        ? Math.max(0, Math.min(Math.trunc(targetIndex), targetRows.length))
        : targetRows.length;

    const orderedIds = targetRows.map((r) => r.id);
    orderedIds.splice(clampedIndex, 0, id);

    db.prepare('UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?').run(
      targetStatus,
      completedAt,
      id
    );

    const setOrder = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
    for (let i = 0; i < orderedIds.length; i += 1) {
      setOrder.run(i, orderedIds[i]);
    }

    if (existing.status !== targetStatus) {
      reindexStatusOrders(db, existing.status);
    }

    return listTasks();
  });

  return run.immediate();
}

export function deleteTask(id: string): boolean {
  const db = getDatabase();
  const run = db.transaction(() => {
    const existing = db
      .prepare('SELECT status FROM tasks WHERE id = ?')
      .get(id) as { status: TaskStatus } | undefined;
    if (!existing) {
      return false;
    }
    const result = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    if (result.changes > 0) {
      reindexStatusOrders(db, existing.status);
      return true;
    }
    return false;
  });
  return run.immediate();
}

export function listEvents(): AgendaEvent[] {
  const db = getDatabase();
  const rows = db
    .prepare(
      `SELECT id, title, description, date, all_day, start_time, end_time, participants, color, created_at
       FROM events
       ORDER BY date ASC, all_day DESC, start_time ASC, created_at ASC`
    )
    .all() as EventRow[];
  return rows.map(mapEventRow);
}

export function createEvent(input: AgendaEventInput): AgendaEvent {
  const db = getDatabase();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const hasTime = Boolean(input.startTime || input.endTime);
  const allDay = input.allDay || !hasTime;

  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO events (
        id, title, description, date, all_day, start_time, end_time, participants, color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.title,
      input.description,
      input.date,
      allDay ? 1 : 0,
      allDay ? '' : input.startTime,
      allDay ? '' : input.endTime,
      input.participants,
      input.color,
      now
    );

    const created = db
      .prepare(
        `SELECT id, title, description, date, all_day, start_time, end_time, participants, color, created_at
         FROM events WHERE id = ?`
      )
      .get(id) as EventRow;
    return mapEventRow(created);
  });

  return run.immediate();
}

export function updateEvent(id: string, input: AgendaEventInput): AgendaEvent | null {
  const db = getDatabase();
  const hasTime = Boolean(input.startTime || input.endTime);
  const allDay = input.allDay || !hasTime;

  const run = db.transaction(() => {
    const existing = db.prepare('SELECT id FROM events WHERE id = ?').get(id) as
      | { id: string }
      | undefined;
    if (!existing) {
      return null;
    }

    db.prepare(
      `UPDATE events
       SET title = ?, description = ?, date = ?, all_day = ?,
           start_time = ?, end_time = ?, participants = ?, color = ?
       WHERE id = ?`
    ).run(
      input.title,
      input.description,
      input.date,
      allDay ? 1 : 0,
      allDay ? '' : input.startTime,
      allDay ? '' : input.endTime,
      input.participants,
      input.color,
      id
    );

    const updated = db
      .prepare(
        `SELECT id, title, description, date, all_day, start_time, end_time, participants, color, created_at
         FROM events WHERE id = ?`
      )
      .get(id) as EventRow;
    return mapEventRow(updated);
  });

  return run.immediate();
}

export function deleteEvent(id: string): boolean {
  const db = getDatabase();
  const run = db.transaction(() => {
    const result = db.prepare('DELETE FROM events WHERE id = ?').run(id);
    return result.changes > 0;
  });
  return run.immediate();
}

export function importHubData(
  tasks: Task[],
  events: AgendaEvent[]
): { importedTasks: number; importedEvents: number } {
  const db = getDatabase();

  const run = db.transaction(() => {
    let importedTasks = 0;
    let importedEvents = 0;

    const insertTask = db.prepare(
      `INSERT OR IGNORE INTO tasks (
        id, title, description, requester, assignee, deadline, status, sort_order, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const t of tasks) {
      const res = insertTask.run(
        t.id,
        t.title,
        t.description,
        t.requester,
        t.assignee,
        t.deadline,
        t.status,
        t.order,
        t.createdAt,
        t.completedAt
      );
      if (res.changes > 0) {
        importedTasks += 1;
      }
    }

    const insertEvent = db.prepare(
      `INSERT OR IGNORE INTO events (
        id, title, description, date, all_day, start_time, end_time, participants, color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const ev of events) {
      const res = insertEvent.run(
        ev.id,
        ev.title,
        ev.description,
        ev.date,
        ev.allDay ? 1 : 0,
        ev.allDay ? '' : ev.startTime,
        ev.allDay ? '' : ev.endTime,
        ev.participants,
        ev.color,
        ev.createdAt
      );
      if (res.changes > 0) {
        importedEvents += 1;
      }
    }

    reindexStatusOrders(db, 'open');
    reindexStatusOrders(db, 'in_progress');
    reindexStatusOrders(db, 'done');

    return { importedTasks, importedEvents };
  });

  return run.immediate();
}
