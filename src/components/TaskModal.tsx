import { Calendar, CheckCircle2, Clock, CircleDashed, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { Task, TaskInput, TaskStatus } from '../types/hub';
import { formatDutchTimestamp } from '../utils/dateUtils';

interface TaskModalProps {
  isOpen: boolean;
  task: Task | null; // null = create mode, Task = view/edit mode
  onClose: () => void;
  onCreate: (input: TaskInput) => Promise<unknown>;
  onUpdate: (id: string, input: TaskInput & { status: TaskStatus }) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
}

const STATUS_OPTIONS: { value: TaskStatus; label: string }[] = [
  { value: 'open', label: 'Openstaande taken' },
  { value: 'in_progress', label: 'In behandeling' },
  { value: 'done', label: 'Afgeronde taken' },
];

export function TaskModal({
  isOpen,
  task,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: TaskModalProps) {
  const isEditing = task !== null;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [requester, setRequester] = useState('');
  const [deadline, setDeadline] = useState('');
  const [assignee, setAssignee] = useState('');
  const [status, setStatus] = useState<TaskStatus>('open');
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (task) {
      setTitle(task.title);
      setDescription(task.description);
      setRequester(task.requester);
      setDeadline(task.deadline ?? '');
      setAssignee(task.assignee);
      setStatus(task.status);
    } else {
      setTitle('');
      setDescription('');
      setRequester('');
      setDeadline('');
      setAssignee('');
      setStatus('open');
    }
    setError('');
    setConfirmDelete(false);
    setIsSubmitting(false);
  }, [isOpen, task?.id]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        if (confirmDelete) {
          setConfirmDelete(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, confirmDelete, isSubmitting, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Vul een naam voor de taak in.');
      return;
    }

    setIsSubmitting(true);
    setError('');

    try {
      if (isEditing && task) {
        await onUpdate(task.id, {
          title: trimmedTitle,
          description,
          requester,
          assignee,
          deadline: deadline || null,
          status,
        });
      } else {
        await onCreate({
          title: trimmedTitle,
          description,
          requester,
          assignee,
          deadline: deadline || null,
          status: 'open',
        });
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Opslaan mislukt. Controleer de verbinding met de server.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!task || isSubmitting) return;
    setIsSubmitting(true);
    setError('');
    try {
      await onDelete(task.id);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Verwijderen mislukt. Controleer de verbinding met de server.'
      );
      setConfirmDelete(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="task-modal-title"
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-[#383D50] bg-[#1B1E2B] shadow-2xl shadow-black/60"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 border-b border-[#2A2F42] px-5 py-4">
          <h2
            id="task-modal-title"
            className="font-[var(--font-display)] text-lg font-semibold text-[#F1F5F9]"
          >
            {isEditing ? 'Taakgegevens' : 'Nieuwe taak'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Sluiten"
            className="rounded-lg p-1.5 text-[#9CA3AF] transition-colors hover:bg-[#252A3C] hover:text-[#F1F5F9] cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Task Title */}
          <div>
            <label
              htmlFor="task-title"
              className="block text-sm font-medium text-[#E2E8F0]"
            >
              Naam van de taak <span className="text-rose-400">*</span>
            </label>
            <input
              id="task-title"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError('');
              }}
              placeholder="Bijv. Laptop installeren voor nieuwe collega"
              autoFocus
              className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          {/* Description */}
          <div>
            <label
              htmlFor="task-description"
              className="block text-sm font-medium text-[#E2E8F0]"
            >
              Omschrijving
            </label>
            <textarea
              id="task-description"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Beschrijf kort de benodigde werkzaamheden..."
              className="mt-1.5 w-full resize-y rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          {/* Requester & Assignee */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="task-requester"
                className="block text-sm font-medium text-[#E2E8F0]"
              >
                {isEditing ? 'Aanvrager' : 'Voor wie wordt de taak uitgevoerd?'}
              </label>
              <input
                id="task-requester"
                type="text"
                value={requester}
                onChange={(e) => setRequester(e.target.value)}
                placeholder="Naam of afdeling"
                className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="task-assignee"
                className="block text-sm font-medium text-[#E2E8F0]"
              >
                Uitvoerder
              </label>
              <input
                id="task-assignee"
                type="text"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
                placeholder="Naam van medewerker/stagiair"
                className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
          </div>

          {/* Deadline */}
          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="task-deadline"
                className="block text-sm font-medium text-[#E2E8F0]"
              >
                Deadline
              </label>
              {deadline && (
                <button
                  type="button"
                  onClick={() => setDeadline('')}
                  className="text-xs text-[#9CA3AF] hover:text-[#F1F5F9] cursor-pointer"
                >
                  Deadline wissen
                </button>
              )}
            </div>
            <div className="relative mt-1.5">
              <input
                id="task-deadline"
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className="w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] transition-colors focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
          </div>

          {/* Status selector (Edit mode) */}
          {isEditing && (
            <div>
              <span className="block text-sm font-medium text-[#E2E8F0]">Status</span>
              <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {STATUS_OPTIONS.map((option) => {
                  const selected = status === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setStatus(option.value)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        selected
                          ? option.value === 'done'
                            ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                            : option.value === 'in_progress'
                            ? 'border-[#8B5CF6]/70 bg-[#8B5CF6]/15 text-[#DDD6FE]'
                            : 'border-[#3B82F6]/70 bg-[#3B82F6]/15 text-[#DBEAFE]'
                          : 'border-[#383D50] bg-[#121521] text-[#9CA3AF] hover:border-[#4F5670] hover:text-[#F1F5F9]'
                      }`}
                    >
                      {option.value === 'open' && <CircleDashed className="h-3.5 w-3.5" />}
                      {option.value === 'in_progress' && <Clock className="h-3.5 w-3.5" />}
                      {option.value === 'done' && <CheckCircle2 className="h-3.5 w-3.5" />}
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Timestamps metadata (Edit mode) */}
          {isEditing && task && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#2A2F42] pt-3 text-xs text-[#9CA3AF]">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Calendar className="h-3.5 w-3.5 text-[#6B7280]" aria-hidden="true" />
                Aangemaakt: {formatDutchTimestamp(task.createdAt)}
              </span>
              {task.completedAt && (
                <span className="inline-flex items-center gap-1.5 text-emerald-400 tabular-nums">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Afgerond: {formatDutchTimestamp(task.completedAt)}
                </span>
              )}
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          {/* Delete confirmation panel */}
          {isEditing && confirmDelete && task && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3.5">
              <p className="text-sm font-medium text-rose-200">
                Weet je zeker dat je deze taak definitief wilt verwijderen?
              </p>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg border border-[#383D50] bg-[#1B1E2B] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#252A3C] cursor-pointer disabled:opacity-50"
                >
                  Annuleren
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleConfirmDelete}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Verwijderen...' : 'Definitief verwijderen'}
                </button>
              </div>
            </div>
          )}

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#2A2F42] pt-4">
            <div>
              {isEditing && !confirmDelete && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm font-medium text-rose-300 transition-colors hover:bg-rose-500/20 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>Verwijderen</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5 ml-auto">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="rounded-lg border border-[#383D50] bg-transparent px-4 py-2 text-sm font-medium text-[#E2E8F0] transition-colors hover:bg-[#252A3C] cursor-pointer disabled:opacity-50"
              >
                Annuleren
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="rounded-lg bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2563EB] cursor-pointer disabled:opacity-50"
              >
                {isSubmitting
                  ? 'Opslaan...'
                  : isEditing
                  ? 'Wijzigingen opslaan'
                  : 'Taak aanmaken'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
