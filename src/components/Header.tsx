import { CalendarDays, Columns3, Plus } from 'lucide-react';
import type { ActiveView } from '../types/hub';

interface HeaderProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  onNewTask: () => void;
}

export function Header({ activeView, onSelectView, onNewTask }: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#25293A] bg-[#10121C]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
        {/* Brand */}
        <div className="flex items-center gap-3 shrink-0">
          <div
            aria-hidden="true"
            className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#3B82F6]/15 border border-[#3B82F6]/30 text-[#93C5FD]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-5 w-5"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4" y="4" width="16" height="6" rx="2" className="text-[#8B5CF6]" />
              <rect x="4" y="14" width="7" height="6" rx="1.5" className="text-[#3B82F6]" />
              <rect x="13" y="14" width="7" height="6" rx="1.5" className="text-[#3B82F6]" />
            </svg>
          </div>
          <span className="font-[var(--font-display)] text-base sm:text-lg font-semibold tracking-tight text-[#F1F5F9] whitespace-nowrap">
            Servicedesk Hub <span className="text-[#8B5CF6]">Lite</span>
          </span>
        </div>

        {/* Navigation: strictly Takenbord and Agenda */}
        <nav
          aria-label="Hoofdnavigatie"
          className="flex items-center gap-1 rounded-lg border border-[#25293A] bg-[#151824] p-1"
        >
          <button
            type="button"
            onClick={() => onSelectView('takenbord')}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] ${
              activeView === 'takenbord'
                ? 'bg-[#1F2436] text-[#F1F5F9] shadow-xs'
                : 'text-[#9CA3AF] hover:text-[#F1F5F9]'
            }`}
          >
            <Columns3 className="h-4 w-4 text-[#3B82F6]" aria-hidden="true" />
            <span>Takenbord</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectView('agenda')}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${
              activeView === 'agenda'
                ? 'bg-[#1F2436] text-[#F1F5F9] shadow-xs'
                : 'text-[#9CA3AF] hover:text-[#F1F5F9]'
            }`}
          >
            <CalendarDays className="h-4 w-4 text-[#8B5CF6]" aria-hidden="true" />
            <span>Agenda</span>
          </button>
        </nav>

        {/* Primary Action */}
        <button
          type="button"
          onClick={onNewTask}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-[#2563EB] active:translate-y-px whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#10121C]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Nieuwe taak</span>
          <span className="sm:hidden">Taak</span>
        </button>
      </div>
    </header>
  );
}
