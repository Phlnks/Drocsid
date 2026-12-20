import { PauseCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface StreamPausedOverlayProps {
  isOwnStream: boolean;
  compact?: boolean;
}

export default function StreamPausedOverlay({
  isOwnStream,
  compact = false,
}: StreamPausedOverlayProps) {
  const { t } = useTranslation();

  const message = compact
    ? t('voice.windowHiddenShort', 'Fenêtre réduite')
    : isOwnStream
      ? t(
          'voice.windowHiddenWarning',
          'Fenêtre masquée, réduite ou inactive — la vidéo peut sembler figée.'
        )
      : t(
          'voice.viewerWindowHiddenWarning',
          'Fenêtre réduite ou masquée chez le diffuseur — la vidéo est temporairement figée.'
        );

  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-3">
      <div
        className={
          compact
            ? 'flex max-w-[92%] items-center gap-1.5 rounded-md border border-amber-500/40 bg-zinc-950/75 px-2.5 py-1.5 text-xs font-medium text-amber-200 shadow-lg backdrop-blur-md'
            : 'flex max-w-md items-center gap-2.5 rounded-lg border border-amber-500/40 bg-zinc-950/80 px-4 py-2.5 text-center text-sm font-medium text-amber-200 shadow-xl backdrop-blur-md'
        }
      >
        <PauseCircle
          className={
            compact
              ? 'h-3.5 w-3.5 shrink-0 text-amber-400'
              : 'h-5 w-5 shrink-0 text-amber-400'
          }
        />
        <span className={compact ? 'truncate leading-tight' : 'leading-snug'}>
          {message}
        </span>
      </div>
    </div>
  );
}
