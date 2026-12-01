import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { AgendaView } from './components/AgendaView';
import { EventModal } from './components/EventModal';
import { Header } from './components/Header';
import { KanbanBoard } from './components/KanbanBoard';
import { TaskModal } from './components/TaskModal';
import { useHubStore } from './hooks/useHubStore';
import type { ActiveView, AgendaEvent, Task } from './types/hub';

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('takenbord');
  const [isDraggingTask, setIsDraggingTask] = useState(false);

  // Task modal state
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  // Event modal state
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<AgendaEvent | null>(null);
  const [eventInitialDate, setEventInitialDate] = useState<string | null>(null);

  const isSyncPaused = isDraggingTask || taskModalOpen || eventModalOpen;

  const {
    tasks,
    events,
    isLoading,
    syncError,
    refresh,
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    createEvent,
    updateEvent,
    deleteEvent,
  } = useHubStore(isSyncPaused);

  const openNewTaskModal = () => {
    setEditingTask(null);
    setTaskModalOpen(true);
  };

  const openTaskDetailModal = (task: Task) => {
    setEditingTask(task);
    setTaskModalOpen(true);
  };

  const closeTaskModal = () => {
    setTaskModalOpen(false);
    setEditingTask(null);
  };

  const openNewEventModalForDate = (dateStr: string) => {
    setEditingEvent(null);
    setEventInitialDate(dateStr);
    setEventModalOpen(true);
  };

  const openEventDetailModal = (event: AgendaEvent) => {
    setEditingEvent(event);
    setEventInitialDate(null);
    setEventModalOpen(true);
  };

  const closeEventModal = () => {
    setEventModalOpen(false);
    setEditingEvent(null);
    setEventInitialDate(null);
  };

  return (
    <div className="min-h-screen bg-[#10121C] text-[#F1F5F9]">
      <Header
        activeView={activeView}
        onSelectView={setActiveView}
        onNewTask={openNewTaskModal}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        {syncError && (
          <div
            role="alert"
            className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/12 px-4 py-3 text-sm text-rose-200"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{syncError}</span>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 transition-colors hover:bg-rose-500/30 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Opnieuw proberen</span>
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3" aria-busy="true">
            {[0, 1, 2].map((col) => (
              <div
                key={col}
                className="h-[420px] animate-pulse rounded-xl border border-[#25293A] bg-[#141724]"
              />
            ))}
          </div>
        ) : activeView === 'takenbord' ? (
          <KanbanBoard
            tasks={tasks}
            onMoveTask={moveTask}
            onSelectTask={openTaskDetailModal}
            onDragActiveChange={setIsDraggingTask}
          />
        ) : (
          <AgendaView
            tasks={tasks}
            events={events}
            onCreateEventForDate={openNewEventModalForDate}
            onSelectEvent={openEventDetailModal}
            onSelectTask={openTaskDetailModal}
          />
        )}
      </main>

      <TaskModal
        isOpen={taskModalOpen}
        task={editingTask}
        onClose={closeTaskModal}
        onCreate={createTask}
        onUpdate={updateTask}
        onDelete={deleteTask}
      />

      <EventModal
        isOpen={eventModalOpen}
        event={editingEvent}
        initialDate={eventInitialDate}
        onClose={closeEventModal}
        onCreate={createEvent}
        onUpdate={updateEvent}
        onDelete={deleteEvent}
      />
    </div>
  );
}
