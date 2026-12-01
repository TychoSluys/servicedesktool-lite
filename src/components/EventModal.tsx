import { Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { AgendaEvent, AgendaEventInput, EventColor } from '../types/hub';
import { getAmsterdamTodayString } from '../utils/dateUtils';
import { EVENT_COLOR_OPTIONS } from '../utils/visualUtils';

interface EventModalProps {
  isOpen: boolean;
  event: AgendaEvent | null; // null = create mode
  initialDate: string | null;
  onClose: () => void;
  onCreate: (input: AgendaEventInput) => Promise<unknown>;
  onUpdate: (id: string, input: AgendaEventInput) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
}

export function EventModal({
  isOpen,
  event,
  initialDate,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: EventModalProps) {
  const isEditing = event !== null;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState('');
  const [allDay, setAllDay] = useState(true);
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [participants, setParticipants] = useState('');
  const [color, setColor] = useState<EventColor>('purple');
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (event) {
      setTitle(event.title);
      setDescription(event.description);
      setDate(event.date);
      setAllDay(event.allDay);
      setStartTime(event.startTime);
      setEndTime(event.endTime);
      setParticipants(event.participants);
      setColor(event.color);
    } else {
      setTitle('');
      setDescription('');
      setDate(initialDate || getAmsterdamTodayString());
      setAllDay(true);
      setStartTime('');
      setEndTime('');
      setParticipants('');
      setColor('purple');
    }
    setError('');
    setConfirmDelete(false);
    setIsSubmitting(false);
  }, [isOpen, event?.id, initialDate]);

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
      setError('Vul een titel voor het agendapunt in.');
      return;
    }
    if (!date) {
      setError('Kies een datum voor het agendapunt.');
      return;
    }

    if (!allDay) {
      if (endTime && !startTime) {
        setError('Vul een begintijd in wanneer je een eindtijd opgeeft.');
        return;
      }
      if (startTime && endTime && endTime < startTime) {
        setError('De eindtijd mag niet vóór de begintijd liggen.');
        return;
      }
    }

    const effectiveAllDay = allDay || (!startTime && !endTime);

    const payload: AgendaEventInput = {
      title: trimmedTitle,
      description,
      date,
      allDay: effectiveAllDay,
      startTime: effectiveAllDay ? '' : startTime,
      endTime: effectiveAllDay ? '' : endTime,
      participants,
      color,
    };

    setIsSubmitting(true);
    setError('');
    try {
      if (isEditing && event) {
        await onUpdate(event.id, payload);
      } else {
        await onCreate(payload);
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
    if (!event || isSubmitting) return;
    setIsSubmitting(true);
    setError('');
    try {
      await onDelete(event.id);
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
      aria-labelledby="event-modal-title"
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-[#383D50] bg-[#1B1E2B] shadow-2xl shadow-black/60"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 border-b border-[#2A2F42] px-5 py-4">
          <h2
            id="event-modal-title"
            className="font-[var(--font-display)] text-lg font-semibold text-[#F1F5F9]"
          >
            {isEditing ? 'Agendapunt beheren' : 'Nieuw agendapunt'}
          </h2>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Sluiten"
            className="rounded-lg p-1.5 text-[#9CA3AF] transition-colors hover:bg-[#252A3C] hover:text-[#F1F5F9] cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Title */}
          <div>
            <label
              htmlFor="event-title"
              className="block text-sm font-medium text-[#E2E8F0]"
            >
              Titel van het agendapunt <span className="text-rose-400">*</span>
            </label>
            <input
              id="event-title"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError('');
              }}
              placeholder="Bijv. Servicedesk weekoverleg"
              autoFocus
              className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#8B5CF6] focus:outline-none"
            />
          </div>

          {/* Description */}
          <div>
            <label
              htmlFor="event-description"
              className="block text-sm font-medium text-[#E2E8F0]"
            >
              Omschrijving
            </label>
            <textarea
              id="event-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optionele toelichting of aandachtspunten..."
              className="mt-1.5 w-full resize-y rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#8B5CF6] focus:outline-none"
            />
          </div>

          {/* Date & All day toggle */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end">
            <div>
              <label
                htmlFor="event-date"
                className="block text-sm font-medium text-[#E2E8F0]"
              >
                Datum <span className="text-rose-400">*</span>
              </label>
              <input
                id="event-date"
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (error) setError('');
                }}
                className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] transition-colors focus:border-[#8B5CF6] focus:outline-none"
              />
            </div>

            <label className="flex h-[42px] items-center gap-2.5 rounded-lg border border-[#383D50] bg-[#121521] px-3.5 text-sm text-[#E2E8F0] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setAllDay(checked);
                  if (checked) {
                    setError('');
                  }
                }}
                className="h-4 w-4 rounded border-[#383D50] bg-[#1B1E2B] accent-[#8B5CF6]"
              />
              <span>Hele dag</span>
            </label>
          </div>

          {/* Start & End time */}
          {!allDay && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="event-start-time"
                  className="block text-sm font-medium text-[#E2E8F0]"
                >
                  Begintijd
                </label>
                <input
                  id="event-start-time"
                  type="time"
                  value={startTime}
                  onChange={(e) => {
                    setStartTime(e.target.value);
                    if (error) setError('');
                  }}
                  className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] transition-colors focus:border-[#8B5CF6] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="event-end-time"
                  className="block text-sm font-medium text-[#E2E8F0]"
                >
                  Eindtijd
                </label>
                <input
                  id="event-end-time"
                  type="time"
                  value={endTime}
                  onChange={(e) => {
                    setEndTime(e.target.value);
                    if (error) setError('');
                  }}
                  className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] transition-colors focus:border-[#8B5CF6] focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Participants */}
          <div>
            <label
              htmlFor="event-participants"
              className="block text-sm font-medium text-[#E2E8F0]"
            >
              Betrokken persoon of personen
            </label>
            <input
              id="event-participants"
              type="text"
              value={participants}
              onChange={(e) => setParticipants(e.target.value)}
              placeholder="Bijv. Thomas, Sanne of hele team"
              className="mt-1.5 w-full rounded-lg border border-[#383D50] bg-[#121521] px-3.5 py-2.5 text-sm text-[#F1F5F9] placeholder-[#6B7280] transition-colors focus:border-[#8B5CF6] focus:outline-none"
            />
          </div>

          {/* Color picker (subtle blues & purples) */}
          <div>
            <span className="block text-sm font-medium text-[#E2E8F0]">Kleur</span>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {EVENT_COLOR_OPTIONS.map((option) => {
                const selected = color === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setColor(option.id)}
                    className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      selected
                        ? 'border-[#F1F5F9]/60 bg-[#252A3C] text-[#F1F5F9]'
                        : 'border-[#383D50] bg-[#121521] text-[#9CA3AF] hover:border-[#4F5670] hover:text-[#F1F5F9]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 rounded-full ${option.swatchClass}`}
                    />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          {/* Delete confirmation panel */}
          {isEditing && confirmDelete && event && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3.5">
              <p className="text-sm font-medium text-rose-200">
                Weet je zeker dat je dit agendapunt definitief wilt verwijderen?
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

          {/* Footer */}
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
                className="rounded-lg bg-[#8B5CF6] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#7C3AED] cursor-pointer disabled:opacity-50"
              >
                {isSubmitting ? 'Opslaan...' : 'Opslaan'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
