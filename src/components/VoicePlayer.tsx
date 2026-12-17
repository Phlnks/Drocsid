import React, { useState, useRef, useEffect, useId, useCallback } from 'react';
import { Play, Pause, Volume2, AlertCircle, Download, Loader2 } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import {
  acquireCachedAudio,
  getCachedAudioDuration,
  notifyVoicePlay,
  releaseCachedAudio,
  resolveExactAudioDuration,
  setCachedAudioDuration,
  subscribeVoicePlay,
} from '../lib/audioCache';

interface VoicePlayerProps {
  url: string;
  filename?: string;
}

const SPEED_OPTIONS = [1, 1.5, 2] as const;
type PlaybackSpeed = (typeof SPEED_OPTIONS)[number];

export default function VoicePlayer({ url, filename }: VoicePlayerProps) {
  const playerId = useId();
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<PlaybackSpeed>(1);
  const [error, setError] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [audioSrc, setAudioSrc] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [hoverPercent, setHoverPercent] = useState<number | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);
  const seekBarRef = useRef<HTMLDivElement>(null);
  const pendingSeekTimeRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const playbackRateRef = useRef<PlaybackSpeed>(1);
  const durationRef = useRef(0);

  const { voiceSettings } = useAppStore();

  useEffect(() => {
    playbackRateRef.current = playbackRate;
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  useEffect(() => {
    durationRef.current = duration;
  }, [duration]);

  useEffect(() => {
    if (!audioRef.current) return;
    const speakerId = voiceSettings?.selectedSpeakerId || '';
    if (typeof (audioRef.current as any).setSinkId === 'function') {
      (audioRef.current as any).setSinkId(speakerId).catch(() => {});
    }
  }, [voiceSettings?.selectedSpeakerId, audioSrc]);

  // Pause this player if another voice player starts playback
  useEffect(() => {
    return subscribeVoicePlay((activeId) => {
      if (activeId !== playerId && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
    });
  }, [playerId]);

  useEffect(() => {
    setIsPlaying(false);
    setDuration(0);
    setCurrentTime(0);
    setError(false);
    setIsLoading(true);
    pendingSeekTimeRef.current = null;

    let isMounted = true;

    const loadFromCache = async () => {
      try {
        const entry = await acquireCachedAudio(url);
        if (!isMounted) {
          releaseCachedAudio(url);
          return;
        }
        if (entry.httpErrorStatus || !entry.objectUrl) {
          setAudioSrc('');
          setError(true);
          setIsLoading(false);
          return;
        }
        setAudioSrc(entry.objectUrl);
        if (entry.duration && Number.isFinite(entry.duration) && entry.duration > 0) {
          setDuration(entry.duration);
        } else {
          const cachedDur = getCachedAudioDuration(url);
          if (cachedDur && cachedDur > 0) {
            setDuration(cachedDur);
          }
        }
        setIsLoading(false);
      } catch {
        if (!isMounted) return;
        setAudioSrc('');
        setError(true);
        setIsLoading(false);
      }
    };

    void loadFromCache();

    return () => {
      isMounted = false;
      releaseCachedAudio(url);
    };
  }, [url]);

  useEffect(() => {
    if (audioSrc && audioRef.current) {
      audioRef.current.playbackRate = playbackRateRef.current;
    }
  }, [audioSrc]);

  const cyclePlaybackRate = (e: React.MouseEvent) => {
    e.stopPropagation();
    const currentIndex = SPEED_OPTIONS.indexOf(playbackRate);
    const nextRate = SPEED_OPTIONS[(currentIndex + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(nextRate);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const seekToTime = useCallback((targetTime: number) => {
    const knownDuration = durationRef.current;
    const clamped =
      knownDuration > 0
        ? Math.max(0, Math.min(knownDuration, targetTime))
        : Math.max(0, targetTime);

    setCurrentTime(clamped);

    const el = audioRef.current;
    if (!el) {
      pendingSeekTimeRef.current = clamped;
      return;
    }

    if (el.readyState >= 1) {
      try {
        el.currentTime = clamped;
        pendingSeekTimeRef.current = null;
      } catch {
        pendingSeekTimeRef.current = clamped;
      }
    } else {
      pendingSeekTimeRef.current = clamped;
    }
  }, []);

  const computeTimeFromClientX = useCallback((clientX: number): { ratio: number; time: number } | null => {
    const bar = seekBarRef.current;
    if (!bar) return null;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const dur = durationRef.current;
    return {
      ratio,
      time: dur > 0 ? ratio * dur : 0,
    };
  }, []);

  const handleSeekPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (error || isLoading || duration <= 0) return;

    isDraggingRef.current = true;
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture failures
    }

    const pos = computeTimeFromClientX(e.clientX);
    if (pos) {
      setCurrentTime(pos.time);
    }
  };

  const handleSeekPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pos = computeTimeFromClientX(e.clientX);
    if (!pos) return;
    setHoverPercent(pos.ratio * 100);
    if (isDraggingRef.current) {
      setCurrentTime(pos.time);
    }
  };

  const commitPointerSeek = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setIsDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const pos = computeTimeFromClientX(e.clientX);
    if (pos) {
      seekToTime(pos.time);
    }
  };

  const handleSeekKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (error || isLoading || duration <= 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      seekToTime(currentTime - 5);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seekToTime(currentTime + 5);
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      seekToTime(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      seekToTime(duration);
    }
  };

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = audioRef.current;
    if (!el) return;

    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      return;
    }

    notifyVoicePlay(playerId);
    el.playbackRate = playbackRateRef.current;

    if (pendingSeekTimeRef.current !== null && el.readyState >= 1) {
      try {
        el.currentTime = pendingSeekTimeRef.current;
        pendingSeekTimeRef.current = null;
      } catch {
        // ignore
      }
    }

    const playPromise = el.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          el.playbackRate = playbackRateRef.current;
          setIsPlaying(true);
          setError(false);
        })
        .catch((err) => {
          console.error('Audio playback error:', err);
          setError(true);
          setIsPlaying(false);
        });
    } else {
      setIsPlaying(true);
    }
  };

  const onLoadedMetadata = () => {
    const el = audioRef.current;
    if (!el) return;
    el.playbackRate = playbackRateRef.current;

    const dur = el.duration;
    if (Number.isFinite(dur) && dur > 0) {
      setDuration(dur);
      setCachedAudioDuration(url, dur);
    } else {
      // WebM/Opus recordings often lack container duration; decode from cached blob
      void resolveExactAudioDuration(url).then((decodedDur) => {
        if (decodedDur && decodedDur > 0) {
          setDuration(decodedDur);
        }
      });
    }

    if (pendingSeekTimeRef.current !== null) {
      try {
        el.currentTime = pendingSeekTimeRef.current;
        pendingSeekTimeRef.current = null;
      } catch {
        // ignore
      }
    }

    setError(false);
  };

  const onDurationChange = () => {
    const el = audioRef.current;
    if (!el) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
      setCachedAudioDuration(url, el.duration);
    }
  };

  const onTimeUpdate = () => {
    const el = audioRef.current;
    if (!el) return;
    if (!isDraggingRef.current) {
      setCurrentTime(el.currentTime);
    }

    if (
      (!Number.isFinite(durationRef.current) || durationRef.current <= 0) &&
      Number.isFinite(el.duration) &&
      el.duration > 0
    ) {
      setDuration(el.duration);
      setCachedAudioDuration(url, el.duration);
    } else if (durationRef.current <= 0 && el.currentTime > 0) {
      setDuration(el.currentTime);
    }
  };

  const onEnded = () => {
    setIsPlaying(false);
    setCurrentTime(0);
    pendingSeekTimeRef.current = null;
    if (audioRef.current) {
      audioRef.current.currentTime = 0;
      if (Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
        setDuration(audioRef.current.duration);
        setCachedAudioDuration(url, audioRef.current.duration);
      }
    }
  };

  const onError = () => {
    setError(true);
    setIsPlaying(false);
    setIsLoading(false);
  };

  const formatTime = (time: number) => {
    if (!time || !Number.isFinite(time) || time < 0) return '0:00';
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const progressRatio = duration > 0 ? Math.max(0, Math.min(currentTime / duration, 1)) : 0;
  const hoverTime = hoverPercent !== null && duration > 0 ? (hoverPercent / 100) * duration : null;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="bg-zinc-800 border border-zinc-700/60 rounded-2xl p-3 mt-2 w-full max-w-sm flex items-center gap-3.5 shadow-sm group hover:border-zinc-600/80 transition-all select-none"
    >
      <audio
        ref={audioRef}
        src={audioSrc || undefined}
        preload="auto"
        onLoadedMetadata={onLoadedMetadata}
        onDurationChange={onDurationChange}
        onTimeUpdate={onTimeUpdate}
        onEnded={onEnded}
        onError={onError}
        className="hidden"
      />

      <button
        type="button"
        onClick={togglePlay}
        disabled={error || isLoading}
        aria-label={isPlaying ? 'Pause' : 'Lecture'}
        className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors shrink-0 shadow-lg ${
          error
            ? 'bg-red-500/20 text-red-500 cursor-not-allowed'
            : isLoading
            ? 'bg-zinc-700 text-zinc-400 cursor-wait'
            : 'bg-indigo-500 text-white hover:bg-indigo-600 shadow-indigo-500/20'
        }`}
      >
        {isLoading ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : error ? (
          <AlertCircle className="w-5 h-5 opacity-80" />
        ) : isPlaying ? (
          <Pause className="w-5 h-5 fill-current" />
        ) : (
          <Play className="w-5 h-5 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex-1 flex flex-col gap-1 min-w-0">
        <div className="flex justify-between items-center gap-2">
          <div
            className="text-[11px] font-medium text-zinc-400 truncate"
            title={filename || 'Audio'}
          >
            {filename || 'Message vocal'}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cyclePlaybackRate}
              disabled={error || isLoading}
              title="Vitesse de lecture"
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors border ${
                playbackRate !== 1
                  ? 'bg-indigo-500/25 text-indigo-300 border-indigo-500/40 hover:bg-indigo-500/35'
                  : 'bg-zinc-900/70 text-zinc-300 border-zinc-700/80 hover:bg-zinc-700 hover:text-zinc-100'
              } disabled:opacity-40`}
            >
              {playbackRate}x
            </button>
            <a
              href={audioSrc || url}
              target="_blank"
              rel="noopener noreferrer"
              download={filename || 'audio_file'}
              onClick={(e) => e.stopPropagation()}
              className={`p-1 rounded transition-colors ${
                error
                  ? 'text-indigo-400 hover:text-indigo-300'
                  : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-700/60'
              }`}
              title="Télécharger l'audio"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Interactive Seek Bar */}
        <div
          ref={seekBarRef}
          role="slider"
          tabIndex={error || isLoading ? -1 : 0}
          aria-label="Position de lecture"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onPointerDown={handleSeekPointerDown}
          onPointerMove={handleSeekPointerMove}
          onPointerUp={commitPointerSeek}
          onPointerCancel={commitPointerSeek}
          onMouseLeave={() => setHoverPercent(null)}
          onKeyDown={handleSeekKeyDown}
          className={`relative h-5 flex items-center touch-none group/seek focus:outline-none ${
            error || isLoading || duration <= 0 ? 'cursor-default' : 'cursor-pointer'
          }`}
        >
          {hoverTime !== null && !isLoading && !error && duration > 0 && (
            <div
              className="pointer-events-none absolute -top-5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-zinc-950/95 border border-zinc-700 text-[10px] font-mono text-zinc-200 shadow opacity-0 group-hover/seek:opacity-100 transition-opacity"
              style={{ left: `${hoverPercent}%` }}
            >
              {formatTime(hoverTime)}
            </div>
          )}

          <div className="relative w-full h-1.5 group-hover/seek:h-2 transition-all bg-zinc-700 rounded-full overflow-hidden">
            <div
              className={`absolute top-0 left-0 h-full bg-indigo-400 ${
                isDragging ? '' : 'transition-[width] duration-75 ease-linear'
              }`}
              style={{ width: `${progressRatio * 100}%` }}
            />
          </div>

          {!error && !isLoading && duration > 0 && (
            <div
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white shadow-md ring-2 ring-indigo-500 transition-transform ${
                isDragging
                  ? 'scale-110 opacity-100'
                  : 'opacity-0 scale-75 group-hover/seek:opacity-100 group-hover/seek:scale-100 group-focus-visible/seek:opacity-100'
              }`}
              style={{ left: `${progressRatio * 100}%` }}
            />
          )}
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[10px] font-mono font-medium text-indigo-300 tabular-nums">
            {formatTime(currentTime)}
          </span>
          <div className="flex items-center gap-1">
            <Volume2 className="w-3 h-3 text-zinc-500" />
            <span className="text-[10px] font-mono font-medium text-zinc-500 tabular-nums">
              {error ? 'Erreur' : isLoading ? 'Chargement...' : formatTime(duration)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
