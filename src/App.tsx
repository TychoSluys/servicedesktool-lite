import { useState } from 'react';
import { AgendaView } from './components/AgendaView';
import { EventModal } from './components/EventModal';
import { Header } from './components/Header';
import { KanbanBoard } from './components/KanbanBoard';
import { TaskModal } from './components/TaskModal';
import { useHubStore } from './hooks/useHubStore';
import type { ActiveView, AgendaEvent, Task } from './types/hub';

export default function App() {
  const {
    tasks,
    events,
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    createEvent,
    updateEvent,
    deleteEvent,
  } = useHubStore();

  const [activeView, setActiveView] = useState<ActiveView>('takenbord');

  // Task modal state
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  // Event modal state
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<AgendaEvent | null>(null);
  const [eventInitialDate, setEventInitialDate] = useState<string | null>(null);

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
        {activeView === 'takenbord' ? (
          <KanbanBoard
            tasks={tasks}
            onMoveTask={moveTask}
            onSelectTask={openTaskDetailModal}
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
