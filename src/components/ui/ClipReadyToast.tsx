import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Scissors,
  FolderOpen,
  Send,
  X,
  Check,
  AlertTriangle,
  Radio,
  Hash,
  Play,
  Pause,
  Film,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useAppStore } from '../../store/appStore';
import { useAuthStore } from '../../store/authStore';
import { sendMessageOptimistic } from '../../lib/sendMessage';
import {
  encodePcmRangeToWav,
  formatClipBytes,
  formatClipDuration,
  MAX_CHAT_CLIP_BYTES,
} from '../../lib/audio/voiceClipEngine';
import { buildPlayableWebm } from '../../lib/video/webmRingBuffer';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { supabase } from '../../supabase';

const COUNTDOWN_SECONDS = 10;

interface TextChannelOption {
  id: string;
  name: string;
  position?: number;
}

function pickDefaultTextChannel(channels: TextChannelOption[]): string {
  if (channels.length === 0) return '';
  const general = channels.find((c) => {
    const n = (c.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return n === 'general';
  });
  return general ? general.id : channels[0].id;
}

export default function ClipReadyToast() {
  const { t } = useTranslation();
  const { user, currentUserProfile } = useAuthStore();
  const pendingClip = useAppStore((s) => s.pendingClip);
  const setPendingClip = useAppStore((s) => s.setPendingClip);
  const serverDataCache = useAppStore((s) => s.serverDataCache);
  const serverChannels = useAppStore((s) => s.serverChannels);
  const addNotification = useAppStore((s) => s.addNotification);

  const [secondsLeft, setSecondsLeft] = useState(COUNTDOWN_SECONDS);
  const [isPaused, setIsPaused] = useState(false);
  const [isTrimmerOpen, setIsTrimmerOpen] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isSavingTrim, setIsSavingTrim] = useState(false);
  const [selectedChannelId, setSelectedChannelId] = useState('');
  const [fallbackChannels, setFallbackChannels] = useState<TextChannelOption[]>([]);

  // Trimmer state
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const cachedTextChannels = useMemo<TextChannelOption[]>(() => {
    if (!pendingClip?.serverId) return [];
    const fromCache = (serverDataCache as any)[pendingClip.serverId]?.channels;
    const fromMap = (serverChannels as any)[pendingClip.serverId];
    const source: any[] = Array.isArray(fromCache) && fromCache.length > 0
      ? fromCache
      : Array.isArray(fromMap)
        ? fromMap
        : [];
    return source
      .filter((c: any) => c && (!c.type || String(c.type).toUpperCase() === 'TEXT'))
      .sort((a: any, b: any) => (a.order ?? a.position ?? 0) - (b.order ?? b.position ?? 0))
      .map((c: any) => ({ id: c.id, name: c.name, position: c.order ?? c.position ?? 0 }));
  }, [pendingClip?.serverId, serverDataCache, serverChannels]);

  const textChannels = cachedTextChannels.length > 0 ? cachedTextChannels : fallbackChannels;

  // Reset state whenever a new clip arrives
  useEffect(() => {
    if (!pendingClip) {
      setIsTrimmerOpen(false);
      setIsPaused(false);
      setSecondsLeft(COUNTDOWN_SECONDS);
      setFallbackChannels([]);
      setIsPlayingPreview(false);
      return;
    }

    setSecondsLeft(COUNTDOWN_SECONDS);
    setIsPaused(false);
    setIsTrimmerOpen(false);
    setTrimStart(0);
    setTrimEnd(Math.max(0.5, Number(pendingClip.durationSec.toFixed(1))));
    setIsPlayingPreview(false);

    if (cachedTextChannels.length > 0) {
      setSelectedChannelId(pickDefaultTextChannel(cachedTextChannels));
    } else if (pendingClip.serverId) {
      setSelectedChannelId('');
      let cancelled = false;
      supabase
        .from('channels')
        .select('id, name, type, "order"')
        .eq('server_id', pendingClip.serverId)
        .eq('type', 'TEXT')
        .order('order', { ascending: true })
        .then(({ data, error }) => {
          if (error) {
            console.warn('[ClipReadyToast] Failed to load text channels:', error);
            return;
          }
          if (cancelled || !data) return;
          const mapped = data.map((c: any) => ({ id: c.id, name: c.name, position: c.order ?? 0 }));
          setFallbackChannels(mapped);
          setSelectedChannelId(pickDefaultTextChannel(mapped));
        });
      return () => {
        cancelled = true;
      };
    }
  }, [pendingClip?.id]);

  // Auto-select default text channel if list populates after toast mount
  useEffect(() => {
    if (!pendingClip || textChannels.length === 0) return;
    if (!selectedChannelId || !textChannels.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId(pickDefaultTextChannel(textChannels));
    }
  }, [pendingClip?.id, textChannels, selectedChannelId]);

  // Manage object URL for audio/video preview
  useEffect(() => {
    if (!pendingClip?.blob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(pendingClip.blob);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [pendingClip?.blob]);

  // 10-second non-blocking countdown — NEVER auto-publishes on timeout, keeps local file only
  useEffect(() => {
    if (!pendingClip || isPaused || isTrimmerOpen || isPublishing) return;

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 0.1) {
          window.clearInterval(timer);
          useAppStore.getState().setPendingClip(null);
          return 0;
        }
        return Math.max(0, Number((prev - 0.1).toFixed(1)));
      });
    }, 100);

    return () => window.clearInterval(timer);
  }, [pendingClip?.id, isPaused, isTrimmerOpen, isPublishing]);

  const isVideo = pendingClip?.kind === 'video-clip';
  const isSession = pendingClip?.kind === 'session-recording';

  // Sync media playback bounds during trim preview
  useEffect(() => {
    const media = isVideo ? videoRef.current : audioRef.current;
    if (!media || !isTrimmerOpen) return;

    const handleTimeUpdate = () => {
      if (trimEnd > 0 && media.currentTime >= trimEnd) {
        media.pause();
        media.currentTime = trimStart;
        setIsPlayingPreview(false);
      }
    };
    const handleEnded = () => setIsPlayingPreview(false);
    const handlePause = () => setIsPlayingPreview(false);
    const handlePlay = () => setIsPlayingPreview(true);

    media.addEventListener('timeupdate', handleTimeUpdate);
    media.addEventListener('ended', handleEnded);
    media.addEventListener('pause', handlePause);
    media.addEventListener('play', handlePlay);
    return () => {
      media.removeEventListener('timeupdate', handleTimeUpdate);
      media.removeEventListener('ended', handleEnded);
      media.removeEventListener('pause', handlePause);
      media.removeEventListener('play', handlePlay);
    };
  }, [isTrimmerOpen, isVideo, trimStart, trimEnd, previewUrl]);

  useEscapeKey(isTrimmerOpen, () => setIsTrimmerOpen(false), 60);

  // Instant size estimate for video cluster trimming (linear interpolation across clusters)
  const estimatedVideoTrimBytes = useMemo(() => {
    if (!pendingClip?.videoTrimData) return pendingClip?.sizeBytes || 0;
    const { clusters, initSegment } = pendingClip.videoTrimData;
    if (clusters.length === 0) return pendingClip.sizeBytes;
    const firstTs = clusters[0].timestampMs;
    const targetStartMs = firstTs + Math.max(0, trimStart * 1000);
    const targetEndMs = firstTs + Math.max(0, trimEnd * 1000);
    let startIdx = -1;
    for (let i = 0; i < clusters.length; i++) {
      if (clusters[i].hasKeyframe && clusters[i].timestampMs <= targetStartMs) {
        startIdx = i;
      }
      if (clusters[i].timestampMs > targetStartMs && startIdx >= 0) break;
    }
    if (startIdx < 0) startIdx = 0;
    let endIdx = clusters.length - 1;
    for (let i = startIdx; i < clusters.length; i++) {
      if (clusters[i].timestampMs >= targetEndMs) {
        endIdx = i;
        break;
      }
    }
    let total = initSegment.byteLength + 16;
    for (let i = startIdx; i <= endIdx; i++) {
      total += clusters[i].bytes.byteLength + 12;
    }
    return total;
  }, [pendingClip?.videoTrimData, pendingClip?.sizeBytes, trimStart, trimEnd]);

  if (!pendingClip) return null;

  const canTrimAudio = Boolean(
    !isVideo && pendingClip.pcmSnapshot && pendingClip.pcmSampleRate && pendingClip.durationSec > 1
  );
  const canTrimVideo = Boolean(
    isVideo &&
    pendingClip.videoTrimData &&
    pendingClip.videoTrimData.clusters.length > 1 &&
    pendingClip.durationSec > 2
  );
  const canTrim = canTrimAudio || canTrimVideo;

  const trimmedDurationSec = canTrim
    ? Math.max(0.5, trimEnd - trimStart)
    : pendingClip.durationSec;
  const isTrimModified = canTrim && (trimStart > 0.05 || trimEnd < pendingClip.durationSec - 0.05);

  const estimatedSizeBytes = isTrimModified
    ? isVideo
      ? estimatedVideoTrimBytes
      : pendingClip.pcmSampleRate
        ? Math.round(trimmedDurationSec * pendingClip.pcmSampleRate * 2) + 44
        : pendingClip.sizeBytes
    : pendingClip.sizeBytes;

  const isOriginalTooLarge = pendingClip.sizeBytes > MAX_CHAT_CLIP_BYTES;
  const isTooLargeForChat = estimatedSizeBytes > MAX_CHAT_CLIP_BYTES;
  const canPublish = Boolean(
    user && selectedChannelId && pendingClip.blob && !isTooLargeForChat && !isPublishing
  );

  const handleDismissKeepLocal = () => {
    setPendingClip(null);
  };

  const handleOpenFolder = async () => {
    try {
      await window.electron?.openClipsDirectory?.(pendingClip.directory || undefined);
    } catch {
      // ignore open folder errors
    }
  };

  const buildActiveFile = async (saveTrimmedLocally: boolean): Promise<{
    file: File;
    durationSec: number;
    sizeBytes: number;
    filePath: string;
    fileName: string;
    blob: Blob;
  } | null> => {
    if (!pendingClip) return null;

    if (isTrimModified && isVideo && pendingClip.videoTrimData) {
      const built = buildPlayableWebm(
        pendingClip.videoTrimData.initSegment,
        pendingClip.videoTrimData.clusters,
        trimStart,
        trimEnd
      );
      if (!built) return null;
      const baseName = pendingClip.fileName.replace(/\.webm$/i, '');
      const trimmedName = `${baseName}-trim.webm`;
      let finalPath = pendingClip.filePath;

      if (saveTrimmedLocally && window.electron?.saveClipFile) {
        const saved = await window.electron.saveClipFile({
          fileName: trimmedName,
          buffer: built.bytes,
        });
        if (saved?.ok && saved.filePath) {
          finalPath = saved.filePath;
        }
      }

      const file = new File([built.blob], trimmedName, { type: 'video/webm' });
      return {
        file,
        durationSec: built.durationSec,
        sizeBytes: built.blob.size,
        filePath: finalPath,
        fileName: trimmedName,
        blob: built.blob,
      };
    }

    if (isTrimModified && !isVideo && pendingClip.pcmSnapshot && pendingClip.pcmSampleRate) {
      const { wavBytes, blob, durationSec } = encodePcmRangeToWav(
        pendingClip.pcmSnapshot,
        pendingClip.pcmSampleRate,
        trimStart,
        trimEnd
      );
      const baseName = pendingClip.fileName.replace(/\.wav$/i, '');
      const trimmedName = `${baseName}-trim.wav`;
      let finalPath = pendingClip.filePath;

      if (saveTrimmedLocally && window.electron?.saveClipFile) {
        const saved = await window.electron.saveClipFile({
          fileName: trimmedName,
          buffer: wavBytes,
        });
        if (saved?.ok && saved.filePath) {
          finalPath = saved.filePath;
        }
      }

      const file = new File([blob], trimmedName, { type: 'audio/wav' });
      return {
        file,
        durationSec,
        sizeBytes: blob.size,
        filePath: finalPath,
        fileName: trimmedName,
        blob,
      };
    }

    if (!pendingClip.blob) return null;
    const defaultMime = isVideo ? 'video/webm' : 'audio/wav';
    const file = new File([pendingClip.blob], pendingClip.fileName, {
      type: pendingClip.blob.type || defaultMime,
    });
    return {
      file,
      durationSec: pendingClip.durationSec,
      sizeBytes: pendingClip.blob.size,
      filePath: pendingClip.filePath,
      fileName: pendingClip.fileName,
      blob: pendingClip.blob,
    };
  };

  const handleSaveTrimLocal = async () => {
    if (!isTrimModified) return;
    setIsSavingTrim(true);
    try {
      const result = await buildActiveFile(true);
      if (result) {
        setPendingClip({
          ...pendingClip,
          fileName: result.fileName,
          filePath: result.filePath,
          blob: result.blob,
          sizeBytes: result.sizeBytes,
          durationSec: result.durationSec,
          pcmSnapshot: undefined,
          pcmSampleRate: undefined,
          videoTrimData: undefined,
        });
        addNotification(
          t('clips.trimSavedLocal', 'Clip découpé enregistré localement.'),
          'success'
        );
        setIsTrimmerOpen(false);
      }
    } catch {
      addNotification(
        t('clips.saveFailed', 'Impossible d’enregistrer le clip localement.'),
        'error'
      );
    } finally {
      setIsSavingTrim(false);
    }
  };

  const handlePublish = async () => {
    if (!canPublish || !user) return;
    setIsPublishing(true);
    try {
      const active = await buildActiveFile(isTrimModified);
      if (!active) {
        addNotification(
          t('clips.publishUnavailable', 'Ce fichier est uniquement disponible en local.'),
          'info'
        );
        return;
      }

      if (active.sizeBytes > MAX_CHAT_CLIP_BYTES) {
        addNotification(
          t('clips.tooLargeForChat', 'Ce fichier dépasse 20 Mo et reste enregistré en local.'),
          'info'
        );
        return;
      }

      const targetChannel = textChannels.find((c) => c.id === selectedChannelId);
      const cachedMembers = (serverDataCache as any)[pendingClip.serverId]?.members || [];

      const ok = await sendMessageOptimistic({
        channelId: selectedChannelId,
        serverId: pendingClip.serverId,
        isDM: false,
        user,
        currentUserProfile,
        users: cachedMembers,
        textToSend: '',
        files: [active.file],
        forcedType: isVideo ? 'video' : 'audio',
        t,
      });

      if (ok) {
        addNotification(
          t('clips.publishedSuccess', {
            channel: targetChannel?.name || 'general',
            defaultValue: 'Clip publié dans #{{channel}}',
          }),
          'success'
        );
      }
      setPendingClip(null);
    } catch {
      addNotification(
        t('clips.publishFailed', 'Impossible de publier le clip dans le salon.'),
        'error'
      );
    } finally {
      setIsPublishing(false);
    }
  };

  const togglePreviewPlay = () => {
    const media = isVideo ? videoRef.current : audioRef.current;
    if (!media) return;
    if (isPlayingPreview) {
      media.pause();
    } else {
      if (media.currentTime < trimStart || media.currentTime >= trimEnd - 0.05) {
        media.currentTime = trimStart;
      }
      media.play().catch(() => {});
    }
  };

  const progressPct = Math.max(0, Math.min(100, (secondsLeft / COUNTDOWN_SECONDS) * 100));

  return (
    <>
      <AnimatePresence>
        {!isTrimmerOpen && (
          <motion.div
            key={pendingClip.id}
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            onMouseEnter={() => setIsPaused(true)}
            onMouseLeave={() => setIsPaused(false)}
            onFocusCapture={() => setIsPaused(true)}
            onBlurCapture={() => setIsPaused(false)}
            className="fixed bottom-4 right-4 z-[9990] w-[350px] max-w-[calc(100vw-2rem)] rounded-xl bg-zinc-900 border border-zinc-700/80 shadow-2xl overflow-hidden text-zinc-100"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-2 px-3.5 pt-3 pb-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={clsx(
                    'w-8 h-8 rounded-lg flex items-center justify-center shrink-0',
                    isSession
                      ? 'bg-red-500/15 text-red-400 border border-red-500/25'
                      : isVideo
                        ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/25'
                        : 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/25'
                  )}
                >
                  {isSession ? (
                    <Radio className="w-4 h-4" />
                  ) : isVideo ? (
                    <Film className="w-4 h-4" />
                  ) : (
                    <Scissors className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold leading-tight truncate">
                    {isSession
                      ? t('clips.sessionSavedTitle', 'Session enregistrée')
                      : isVideo
                        ? t('clips.videoSavedTitle', 'Clip vidéo sauvegardé')
                        : t('clips.clipSavedTitle', 'Clip audio sauvegardé')}
                  </div>
                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5 mt-0.5 tabular-nums">
                    <span>{formatClipDuration(pendingClip.durationSec)}</span>
                    <span>•</span>
                    <span>{formatClipBytes(pendingClip.sizeBytes)}</span>
                    <span className="text-emerald-400 inline-flex items-center gap-0.5 ml-1">
                      <Check className="w-3 h-3" />
                      {t('clips.localSaved', 'Local')}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDismissKeepLocal}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
                title={t('clips.keepLocal', 'Garder en local')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Destination channel selector OR > 20 MB warning */}
            <div className="px-3.5 pb-2.5 space-y-2">
              {isOriginalTooLarge ? (
                <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-2 text-[11px] text-amber-200">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    {t('clips.videoTooLargeNotice', {
                      size: formatClipBytes(pendingClip.sizeBytes),
                      defaultValue: 'Clip sauvegardé en local ({{size}} — limite chat 20 Mo).',
                    })}
                  </span>
                </div>
              ) : (
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-400 flex items-center gap-1">
                    <Hash className="w-3 h-3" />
                    {t('clips.destinationChannel', 'Salon de destination')}
                  </label>
                  <select
                    value={selectedChannelId}
                    onChange={(e) => setSelectedChannelId(e.target.value)}
                    disabled={textChannels.length === 0 || isPublishing}
                    className="w-full bg-zinc-950 border border-zinc-700/80 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50"
                  >
                    {textChannels.length === 0 ? (
                      <option value="" className="bg-zinc-950 text-zinc-400">
                        {t('clips.noTextChannels', 'Aucun salon texte')}
                      </option>
                    ) : (
                      textChannels.map((ch) => (
                        <option key={ch.id} value={ch.id} className="bg-zinc-950 text-zinc-100">
                          #{ch.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              {/* Actions */}
              <div className="flex items-center gap-1.5 pt-0.5">
                {pendingClip.blob && (
                  <button
                    type="button"
                    onClick={() => setIsTrimmerOpen(true)}
                    className={clsx(
                      'flex-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5',
                      isOriginalTooLarge && canTrim
                        ? 'bg-indigo-600 hover:bg-indigo-500 text-white font-semibold'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                    )}
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    {isOriginalTooLarge && canTrim
                      ? t('clips.shortenClip', 'Raccourcir')
                      : canTrim
                        ? t('clips.previewTrim', 'Aperçu / Couper')
                        : t('clips.preview', 'Aperçu')}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleOpenFolder}
                  className={clsx(
                    'rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-zinc-100 transition-colors flex items-center justify-center gap-1.5',
                    isOriginalTooLarge ? 'flex-1 px-2.5 py-1.5 text-xs font-medium' : 'p-1.5 shrink-0'
                  )}
                  title={t('settings.clips.openDirectory', 'Ouvrir le dossier')}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {isOriginalTooLarge && (
                    <span>{t('settings.clips.openDirectory', 'Ouvrir le dossier')}</span>
                  )}
                </button>

                {!isOriginalTooLarge && (
                  <button
                    type="button"
                    onClick={handlePublish}
                    disabled={!canPublish}
                    title={
                      !selectedChannelId
                        ? t('clips.noTextChannels', 'Aucun salon texte')
                        : undefined
                    }
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-white transition-colors flex items-center justify-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {isPublishing
                      ? t('clips.publishing', 'Envoi...')
                      : t('clips.publish', 'Publier')}
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-0.5">
                <span>
                  {isPaused
                    ? t('clips.countdownPaused', 'Compte à rebours en pause')
                    : t('clips.keepLocalCountdown', {
                        seconds: Math.ceil(secondsLeft),
                        defaultValue: 'Conservation locale uniquement ({{seconds}}s)',
                      })}
                </span>
                <button
                  type="button"
                  onClick={handleDismissKeepLocal}
                  className="text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
                >
                  {t('clips.keepLocal', 'Garder en local')}
                </button>
              </div>
            </div>

            {/* 10s countdown bar */}
            <div className="h-1 w-full bg-zinc-800">
              <div
                className={clsx(
                  'h-full transition-[width] duration-100 ease-linear',
                  isSession ? 'bg-red-500' : 'bg-indigo-500'
                )}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Preview / Mini-trimmer modal */}
      <AnimatePresence>
        {isTrimmerOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[9995] bg-black/75 flex items-center justify-center p-4"
            onClick={() => setIsTrimmerOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              onClick={(e) => e.stopPropagation()}
              className={clsx(
                'w-full rounded-xl bg-zinc-900 border border-zinc-700/80 shadow-2xl overflow-hidden text-zinc-100',
                isVideo ? 'max-w-2xl' : 'max-w-md'
              )}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
                <div className="flex items-center gap-2 min-w-0">
                  {isVideo ? (
                    <Film className="w-4 h-4 text-indigo-400 shrink-0" />
                  ) : (
                    <Scissors className="w-4 h-4 text-indigo-400 shrink-0" />
                  )}
                  <h3 className="text-sm font-semibold truncate">
                    {isVideo
                      ? canTrim
                        ? t('clips.videoTrimModalTitle', 'Aperçu et découpe vidéo')
                        : t('clips.videoPreviewModalTitle', 'Aperçu vidéo')
                      : canTrim
                        ? t('clips.trimModalTitle', 'Aperçu et découpe audio')
                        : t('clips.previewModalTitle', 'Aperçu audio')}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setIsTrimmerOpen(false)}
                  className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-4">
                <div className="text-xs text-zinc-400 truncate font-mono">
                  {pendingClip.fileName}
                </div>

                {previewUrl && isVideo && (
                  <div className="bg-black border border-zinc-800 rounded-lg overflow-hidden">
                    <video
                      ref={videoRef}
                      src={previewUrl}
                      controls
                      playsInline
                      className="w-full max-h-[320px] object-contain bg-black"
                    />
                  </div>
                )}

                {previewUrl && !isVideo && (
                  <div className="flex items-center gap-3 bg-zinc-950 border border-zinc-800 rounded-lg p-3">
                    <button
                      type="button"
                      onClick={togglePreviewPlay}
                      className="w-9 h-9 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center shrink-0 transition-colors"
                    >
                      {isPlayingPreview ? (
                        <Pause className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4 ml-0.5" />
                      )}
                    </button>
                    <audio
                      ref={audioRef}
                      src={previewUrl}
                      controls
                      className="w-full h-8"
                    />
                  </div>
                )}

                {canTrim && (
                  <div className="space-y-3 bg-zinc-950/60 border border-zinc-800 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-400">{t('clips.trimStart', 'Début')}</span>
                      <span className="font-mono tabular-nums text-zinc-200">
                        {formatClipDuration(trimStart)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.5, Number(pendingClip.durationSec.toFixed(1)))}
                      step={0.5}
                      value={trimStart}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setTrimStart(Math.min(val, trimEnd - 1));
                        const media = isVideo ? videoRef.current : audioRef.current;
                        if (media) media.currentTime = val;
                      }}
                      className="w-full accent-indigo-500"
                    />

                    <div className="flex items-center justify-between text-xs pt-1">
                      <span className="text-zinc-400">{t('clips.trimEnd', 'Fin')}</span>
                      <span className="font-mono tabular-nums text-zinc-200">
                        {formatClipDuration(trimEnd)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0.5, Number(pendingClip.durationSec.toFixed(1)))}
                      step={0.5}
                      value={trimEnd}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setTrimEnd(Math.max(val, trimStart + 1));
                      }}
                      className="w-full accent-indigo-500"
                    />

                    <div className="flex items-center justify-between text-[11px] text-zinc-400 pt-1 border-t border-zinc-800">
                      <span>{t('clips.selectedRange', 'Sélection')}</span>
                      <span
                        className={clsx(
                          'font-mono tabular-nums',
                          isTooLargeForChat ? 'text-amber-300' : 'text-indigo-300'
                        )}
                      >
                        {formatClipDuration(trimmedDurationSec)} • ~{formatClipBytes(estimatedSizeBytes)}
                      </span>
                    </div>

                    {isTooLargeForChat && (
                      <div className="text-[11px] text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {t('clips.trimBelowLimitHint', 'Raccourcissez la sélection pour passer sous 20 Mo et publier dans le chat.')}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {!isTooLargeForChat && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-zinc-400 flex items-center gap-1">
                      <Hash className="w-3 h-3" />
                      {t('clips.destinationChannel', 'Salon de destination')}
                    </label>
                    <select
                      value={selectedChannelId}
                      onChange={(e) => setSelectedChannelId(e.target.value)}
                      disabled={textChannels.length === 0 || isPublishing}
                      className="w-full bg-zinc-950 border border-zinc-700/80 rounded-lg px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    >
                      {textChannels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          #{ch.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleDismissKeepLocal}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-300 transition-colors"
                  >
                    {t('clips.keepLocal', 'Garder en local')}
                  </button>

                  {isTrimModified && (
                    <button
                      type="button"
                      onClick={handleSaveTrimLocal}
                      disabled={isSavingTrim}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-xs font-medium text-emerald-300 transition-colors"
                    >
                      {t('clips.saveTrim', 'Enregistrer la découpe')}
                    </button>
                  )}

                  {!isTooLargeForChat && (
                    <button
                      type="button"
                      onClick={handlePublish}
                      disabled={!canPublish}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white transition-colors flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {isPublishing
                        ? t('clips.publishing', 'Envoi...')
                        : t('clips.publish', 'Publier')}
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
