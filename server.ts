import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  checkDatabaseHealth,
  closeDatabase,
  createEvent,
  createTask,
  deleteEvent,
  deleteTask,
  getActiveDatabasePath,
  importHubData,
  initDatabase,
  listEvents,
  listTasks,
  moveTask,
  updateEvent,
  updateTask,
} from './server/db.ts';
import type {
  AgendaEvent,
  AgendaEventInput,
  EventColor,
  Task,
  TaskInput,
  TaskStatus,
} from './src/types/hub.ts';

const VALID_STATUSES = new Set<TaskStatus>(['open', 'in_progress', 'done']);
const VALID_COLORS = new Set<EventColor>(['blue', 'indigo', 'purple', 'violet', 'sky']);

function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

function isValidTimeString(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validateIdParam(rawId: string | string[] | undefined): string | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 100) return null;
  return trimmed;
}

function sanitizeOptionalString(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLen) return null;
  return trimmed;
}

function parseTaskPayload(
  body: unknown,
  requireStatus: boolean
): { data?: TaskInput & { status: TaskStatus }; error?: string } {
  if (!body || typeof body !== 'object') {
    return { error: 'Ongeldige aanvraaggegevens.' };
  }
  const raw = body as Record<string, unknown>;

  if (typeof raw.title !== 'string' || !raw.title.trim()) {
    return { error: 'Vul een geldige taaknaam in.' };
  }
  const title = raw.title.trim();
  if (title.length > 200) {
    return { error: 'De taaknaam mag maximaal 200 tekens bevatten.' };
  }

  const description = sanitizeOptionalString(raw.description, 5000);
  if (description === null) {
    return { error: 'De omschrijving is ongeldig of te lang (max. 5000 tekens).' };
  }

  const requester = sanitizeOptionalString(raw.requester, 200);
  if (requester === null) {
    return { error: 'Het aanvragerveld is ongeldig of te lang (max. 200 tekens).' };
  }

  const assignee = sanitizeOptionalString(raw.assignee, 200);
  if (assignee === null) {
    return { error: 'Het uitvoerderveld is ongeldig of te lang (max. 200 tekens).' };
  }

  let deadline: string | null = null;
  if (raw.deadline !== undefined && raw.deadline !== null && raw.deadline !== '') {
    if (!isValidDateString(raw.deadline)) {
      return { error: 'De opgegeven deadline is geen geldige datum (JJJJ-MM-DD).' };
    }
    deadline = raw.deadline;
  }

  let status: TaskStatus = 'open';
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string' || !VALID_STATUSES.has(raw.status as TaskStatus)) {
      return { error: 'Ongeldige taakstatus.' };
    }
    status = raw.status as TaskStatus;
  } else if (requireStatus) {
    return { error: 'Taakstatus is verplicht.' };
  }

  return {
    data: {
      title,
      description,
      requester,
      assignee,
      deadline,
      status,
    },
  };
}

function parseEventPayload(body: unknown): { data?: AgendaEventInput; error?: string } {
  if (!body || typeof body !== 'object') {
    return { error: 'Ongeldige aanvraaggegevens.' };
  }
  const raw = body as Record<string, unknown>;

  if (typeof raw.title !== 'string' || !raw.title.trim()) {
    return { error: 'Vul een geldige titel voor het agendapunt in.' };
  }
  const title = raw.title.trim();
  if (title.length > 200) {
    return { error: 'De titel mag maximaal 200 tekens bevatten.' };
  }

  const description = sanitizeOptionalString(raw.description, 5000);
  if (description === null) {
    return { error: 'De omschrijving is ongeldig of te lang (max. 5000 tekens).' };
  }

  if (!isValidDateString(raw.date)) {
    return { error: 'Kies een geldige datum (JJJJ-MM-DD).' };
  }

  const participants = sanitizeOptionalString(raw.participants, 200);
  if (participants === null) {
    return { error: 'Het deelnemersveld is ongeldig of te lang (max. 200 tekens).' };
  }

  let color: EventColor = 'purple';
  if (raw.color !== undefined) {
    if (typeof raw.color !== 'string' || !VALID_COLORS.has(raw.color as EventColor)) {
      return { error: 'Ongeldige kleurkeuze.' };
    }
    color = raw.color as EventColor;
  }

  const rawAllDay = typeof raw.allDay === 'boolean' ? raw.allDay : false;
  let startTime = '';
  let endTime = '';

  if (!rawAllDay) {
    if (raw.startTime !== undefined && raw.startTime !== null && raw.startTime !== '') {
      if (!isValidTimeString(raw.startTime)) {
        return { error: 'Ongeldige begintijd (UU:MM).' };
      }
      startTime = raw.startTime;
    }
    if (raw.endTime !== undefined && raw.endTime !== null && raw.endTime !== '') {
      if (!isValidTimeString(raw.endTime)) {
        return { error: 'Ongeldige eindtijd (UU:MM).' };
      }
      endTime = raw.endTime;
    }

    if (endTime && !startTime) {
      return { error: 'Vul een begintijd in wanneer je een eindtijd opgeeft.' };
    }
    if (startTime && endTime && endTime < startTime) {
      return { error: 'De eindtijd mag niet vóór de begintijd liggen.' };
    }
  }

  const effectiveAllDay = rawAllDay || (!startTime && !endTime);

  return {
    data: {
      title,
      description,
      date: raw.date,
      allDay: effectiveAllDay,
      startTime: effectiveAllDay ? '' : startTime,
      endTime: effectiveAllDay ? '' : endTime,
      participants,
      color,
    },
  };
}

function parseImportPayload(body: unknown): {
  tasks: Task[];
  events: AgendaEvent[];
} | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  const rawTasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  const rawEvents = Array.isArray(obj.events) ? obj.events : [];

  const tasks: Task[] = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const item = rawTasks[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id.trim() || rec.id.length > 100) continue;
    const parsed = parseTaskPayload(rec, false);
    if (!parsed.data) continue;
    const createdAt =
      typeof rec.createdAt === 'string' && rec.createdAt ? rec.createdAt : new Date().toISOString();
    const completedAt =
      parsed.data.status === 'done' && typeof rec.completedAt === 'string'
        ? rec.completedAt
        : null;
    tasks.push({
      id: rec.id.trim(),
      ...parsed.data,
      order: typeof rec.order === 'number' && Number.isFinite(rec.order) ? Math.trunc(rec.order) : i,
      createdAt,
      completedAt,
    });
  }

  const events: AgendaEvent[] = [];
  for (const item of rawEvents) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id.trim() || rec.id.length > 100) continue;
    const parsed = parseEventPayload(rec);
    if (!parsed.data) continue;
    const createdAt =
      typeof rec.createdAt === 'string' && rec.createdAt ? rec.createdAt : new Date().toISOString();
    events.push({
      id: rec.id.trim(),
      ...parsed.data,
      createdAt,
    });
  }

  return { tasks, events };
}

async function startServer() {
  initDatabase();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  // Healthcheck
  app.get('/api/health', (_req: Request, res: Response) => {
    const dbStatus = checkDatabaseHealth();
    if (!dbStatus.ok) {
      res.status(503).json({
        ok: false,
        status: 'unhealthy',
        database: 'disconnected',
        error: dbStatus.error,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    res.json({
      ok: true,
      status: 'healthy',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  });

  // Tasks API
  app.get('/api/tasks', (_req: Request, res: Response) => {
    res.json({ tasks: listTasks() });
  });

  app.post('/api/tasks', (req: Request, res: Response) => {
    const parsed = parseTaskPayload(req.body, false);
    if (!parsed.data) {
      res.status(400).json({ error: parsed.error ?? 'Ongeldige taakgegevens.' });
      return;
    }
    const created = createTask(parsed.data);
    res.status(201).json({ task: created });
  });

  app.put('/api/tasks/:id', (req: Request, res: Response) => {
    const id = validateIdParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Ongeldig taak-ID.' });
      return;
    }
    const parsed = parseTaskPayload(req.body, true);
    if (!parsed.data) {
      res.status(400).json({ error: parsed.error ?? 'Ongeldige taakgegevens.' });
      return;
    }
    const updated = updateTask(id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Taak niet gevonden. Mogelijk is deze verwijderd.' });
      return;
    }
    res.json({ task: updated });
  });

  app.patch('/api/tasks/:id/move', (req: Request, res: Response) => {
    const id = validateIdParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Ongeldig taak-ID.' });
      return;
    }
    if (!req.body || typeof req.body !== 'object') {
      res.status(400).json({ error: 'Ongeldige verplaatsingsgegevens.' });
      return;
    }
    const raw = req.body as Record<string, unknown>;
    if (typeof raw.status !== 'string' || !VALID_STATUSES.has(raw.status as TaskStatus)) {
      res.status(400).json({ error: 'Ongeldige doelkolom voor taak.' });
      return;
    }
    let targetIndex: number | undefined;
    if (raw.order !== undefined) {
      if (typeof raw.order !== 'number' || !Number.isFinite(raw.order) || raw.order < 0) {
        res.status(400).json({ error: 'Ongeldige positievolgorde.' });
        return;
      }
      targetIndex = Math.trunc(raw.order);
    }

    const tasks = moveTask(id, raw.status as TaskStatus, targetIndex);
    if (!tasks) {
      res.status(404).json({ error: 'Taak niet gevonden. Mogelijk is deze verwijderd.' });
      return;
    }
    res.json({ tasks });
  });

  app.delete('/api/tasks/:id', (req: Request, res: Response) => {
    const id = validateIdParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Ongeldig taak-ID.' });
      return;
    }
    const deleted = deleteTask(id);
    if (!deleted) {
      res.status(404).json({ error: 'Taak niet gevonden.' });
      return;
    }
    res.json({ ok: true });
  });

  // Events API
  app.get('/api/events', (_req: Request, res: Response) => {
    res.json({ events: listEvents() });
  });

  app.post('/api/events', (req: Request, res: Response) => {
    const parsed = parseEventPayload(req.body);
    if (!parsed.data) {
      res.status(400).json({ error: parsed.error ?? 'Ongeldige agendagegevens.' });
      return;
    }
    const created = createEvent(parsed.data);
    res.status(201).json({ event: created });
  });

  app.put('/api/events/:id', (req: Request, res: Response) => {
    const id = validateIdParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Ongeldig agendapunt-ID.' });
      return;
    }
    const parsed = parseEventPayload(req.body);
    if (!parsed.data) {
      res.status(400).json({ error: parsed.error ?? 'Ongeldige agendagegevens.' });
      return;
    }
    const updated = updateEvent(id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Agendapunt niet gevonden. Mogelijk is dit verwijderd.' });
      return;
    }
    res.json({ event: updated });
  });

  app.delete('/api/events/:id', (req: Request, res: Response) => {
    const id = validateIdParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Ongeldig agendapunt-ID.' });
      return;
    }
    const deleted = deleteEvent(id);
    if (!deleted) {
      res.status(404).json({ error: 'Agendapunt niet gevonden.' });
      return;
    }
    res.json({ ok: true });
  });

  // One-time import endpoint for existing LocalStorage exports
  app.post('/api/import', (req: Request, res: Response) => {
    const parsed = parseImportPayload(req.body);
    if (!parsed) {
      res.status(400).json({ error: 'Ongeldig importformaat.' });
      return;
    }
    const result = importHubData(parsed.tasks, parsed.events);
    res.json({ ok: true, ...result });
  });

  // Unknown API routes return JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API-eindpunt niet gevonden.' });
  });

  // Central API error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Serverfout:', err);
    res.status(500).json({ error: 'Interne serverfout bij het verwerken van de aanvraag.' });
  });

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      console.warn(
        `Waarschuwing: ${distDir}/index.html niet gevonden. Voer eerst 'npm run build' uit.`
      );
    }
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST?.trim() || '0.0.0.0';

  const server = app.listen(port, host, () => {
    console.log(
      `Servicedesk Hub Lite actief op http://${host}:${port} (${
        isProduction ? 'productie' : 'ontwikkeling'
      }) | SQLite: ${getActiveDatabasePath()}`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`Signaal ${signal} ontvangen, server en database worden netjes afgesloten...`);
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(1);
    }, 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Opstarten van Servicedesk Hub Lite mislukt:', err);
  closeDatabase();
  process.exit(1);
});
