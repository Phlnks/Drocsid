import { useEffect, useState } from 'react';
import { AlertOctagon, AlertTriangle, Clock, Info, Check } from 'lucide-react';
import clsx from 'clsx';
import { useAppStore } from '../store/appStore';

function formatRemainingTime(targetIso: string, nowMs: number): string {
  const diffMs = Date.parse(targetIso) - nowMs;
  if (!Number.isFinite(diffMs)) return '';
  if (diffMs <= 0) return 'Imminent';

  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return `${days}j ${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export default function GlobalAnnouncementBanner() {
  const globalAnnouncement = useAppStore((s) => s.globalAnnouncement);
  const dismissedAnnouncementId = useAppStore((s) => s.dismissedAnnouncementId);
  const dismissGlobalAnnouncement = useAppStore((s) => s.dismissGlobalAnnouncement);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!globalAnnouncement?.expiresAt) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [globalAnnouncement?.id, globalAnnouncement?.expiresAt]);

  if (!globalAnnouncement || dismissedAnnouncementId === globalAnnouncement.id) {
    return null;
  }

  const remaining = globalAnnouncement.expiresAt
    ? formatRemainingTime(globalAnnouncement.expiresAt, nowMs)
    : null;

  const isUrgent = globalAnnouncement.severity === 'urgent';
  const isWarning = globalAnnouncement.severity === 'warning';

  const containerClasses = isUrgent
    ? 'bg-red-600/95 border-red-400/40 text-white'
    : isWarning
    ? 'bg-amber-600/95 border-amber-400/40 text-amber-50'
    : 'bg-indigo-600/95 border-indigo-400/40 text-white';

  const badgeLabel = isUrgent ? 'URGENT' : isWarning ? 'AVERTISSEMENT' : 'INFO';
  const Icon = isUrgent ? AlertOctagon : isWarning ? AlertTriangle : Info;

  return (
    <div
      role="status"
      aria-live="polite"
      className={clsx(
        'w-full px-3 py-1.5 border-b text-xs flex flex-wrap items-center justify-between gap-2 shrink-0 z-30 shadow-sm',
        containerClasses
      )}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <Icon className="w-4 h-4 shrink-0" />
        <span className="px-1.5 py-0.5 rounded bg-black/25 font-bold uppercase tracking-wider text-[10px] shrink-0">
          {badgeLabel}
        </span>
        <span className="font-medium break-words leading-snug">
          {globalAnnouncement.message}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0 ml-auto">
        {remaining && (
          <span
            title={new Date(globalAnnouncement.expiresAt!).toLocaleString()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/25 font-mono text-[11px] font-semibold tabular-nums"
          >
            <Clock className="w-3 h-3" />
            {remaining}
          </span>
        )}
        <button
          type="button"
          onClick={() => dismissGlobalAnnouncement(globalAnnouncement.id)}
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-black/25 hover:bg-black/40 text-white font-medium transition-colors whitespace-nowrap"
        >
          <Check className="w-3 h-3" />
          <span>J'ai compris</span>
        </button>
      </div>
    </div>
  );
}
