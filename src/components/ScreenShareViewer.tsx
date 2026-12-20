import { useEffect, useRef, useState } from 'react';
import { X, ExternalLink, Maximize2, GripHorizontal, Scissors } from 'lucide-react';
import { useAppStore, resolveClipsEnabled } from '../store/appStore';
import { useAuthStore } from '../store/authStore';
import VideoPlayer from './VideoPlayer';
import StreamPausedOverlay from './StreamPausedOverlay';
import type { RemoteAudioTrack } from 'livekit-client';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../lib/useEscapeKey';
import { videoClipEngine } from '../lib/video/videoClipEngine';

const PIP_RECT_STORAGE_KEY = 'drocsid-pip-rect';
const HEADER_HEIGHT = 36;
const MIN_PIP_WIDTH = 210;
const MIN_PIP_HEIGHT = 154;

interface PipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clampPipRect(rect: PipRect): PipRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxWidth = Math.max(MIN_PIP_WIDTH, vw - 16);
  const maxHeight = Math.max(MIN_PIP_HEIGHT, vh - 16);
  const width = Math.min(Math.max(rect.width, MIN_PIP_WIDTH), maxWidth);
  const height = Math.min(Math.max(rect.height, MIN_PIP_HEIGHT), maxHeight);
  const x = Math.min(Math.max(8, rect.x), Math.max(8, vw - width - 8));
  const y = Math.min(Math.max(8, rect.y), Math.max(8, vh - height - 8));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function getInitialPipRect(index: number): PipRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const defaultWidth = vw < 768 ? Math.min(240, vw - 24) : 340;
  const defaultHeight = Math.round((defaultWidth * 9) / 16) + HEADER_HEIGHT;

  if (index === 0) {
    try {
      const raw = localStorage.getItem(PIP_RECT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          typeof parsed?.x === 'number' &&
          typeof parsed?.y === 'number' &&
          typeof parsed?.width === 'number' &&
          typeof parsed?.height === 'number'
        ) {
          return clampPipRect(parsed);
        }
      }
    } catch {
      // Ignore invalid stored rect
    }
  }

  return clampPipRect({
    x: vw - defaultWidth - 16 - index * 20,
    y: (vw < 768 ? 56 : 16) + index * 28,
    width: defaultWidth,
    height: defaultHeight,
  });
}

function StreamAudioPlayer({
  ownerId,
  track,
  volume,
  muted,
  selectedSpeakerId,
}: {
  ownerId: string;
  track: RemoteAudioTrack;
  volume: number;
  muted: boolean;
  selectedSpeakerId?: string;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = document.createElement('audio');
    el.autoplay = true;
    el.setAttribute('playsinline', '');
    el.muted = muted;
    el.volume = Math.max(0, Math.min(1, volume));
    audioRef.current = el;

    track.attach(el);

    el.play().catch((e) => {
      console.error('[StreamAudio:viewer] playback failed', {
        ownerId,
        error: e?.message ?? e,
      });
    });

    return () => {
      el.muted = true;
      try {
        track.detach(el);
      } catch {
        // Ignore detach errors if track already ended
      }
      el.pause();
      el.srcObject = null;
      el.removeAttribute('src');
      el.load();
      audioRef.current = null;
    };
  }, [ownerId, track]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = Math.max(0, Math.min(1, volume));
  }, [volume]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    if (!audioRef.current) return;
    const speakerId = selectedSpeakerId || '';
    if (typeof (audioRef.current as any).setSinkId === 'function') {
      (audioRef.current as any).setSinkId(speakerId).catch((e: any) => {
        console.error('[StreamAudio:viewer] setSinkId error', e);
      });
    }
  }, [selectedSpeakerId]);

  return null;
}

type ResizeDirection = 'right' | 'left' | 'bottom' | 'bottom-right' | 'bottom-left';

function FloatingStreamCard({
  uid,
  stream,
  index,
  title,
  isOwnStream,
  isPaused,
  hasSeparateRemoteAudio,
  streamVolume,
  isMuted,
  onVolumeChange,
  onToggleMuted,
  onFocus,
  onPopOut,
  onClose,
  onClip,
  canClip,
  clipDisabled,
  clipTooltip,
  popOutLabel,
  closeLabel,
}: {
  uid: string;
  stream: MediaStream;
  index: number;
  title: string;
  isOwnStream: boolean;
  isPaused?: boolean;
  hasSeparateRemoteAudio: boolean;
  streamVolume: number;
  isMuted: boolean;
  onVolumeChange: (val: number) => void;
  onToggleMuted: () => void;
  onFocus: () => void;
  onPopOut: () => void;
  onClose: () => void;
  onClip?: () => void;
  canClip?: boolean;
  clipDisabled?: boolean;
  clipTooltip?: string;
  popOutLabel: string;
  closeLabel: string;
}) {
  const { t } = useTranslation();
  const [rect, setRect] = useState<PipRect>(() => getInitialPipRect(index));
  const [isInteracting, setIsInteracting] = useState(false);
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const suppressNextClickRef = useRef(false);
  const cleanupInteractionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const handleWindowResize = () => {
      setRect((prev) => clampPipRect(prev));
    };
    window.addEventListener('resize', handleWindowResize);
    return () => {
      window.removeEventListener('resize', handleWindowResize);
      cleanupInteractionRef.current?.();
    };
  }, []);

  const persistRect = (r: PipRect) => {
    if (index !== 0) return;
    try {
      localStorage.setItem(PIP_RECT_STORAGE_KEY, JSON.stringify(r));
    } catch {
      // Ignore storage quota errors
    }
  };

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = rectRef.current;
    let moved = false;
    setIsInteracting(true);

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
      }
      if (!moved) return;

      const next = clampPipRect({
        ...startRect,
        x: startRect.x + dx,
        y: startRect.y + dy,
      });
      setRect(next);
    };

    const cleanup = () => {
      setIsInteracting(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      cleanupInteractionRef.current = null;
    };

    const handleUp = () => {
      if (moved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 120);
        persistRect(rectRef.current);
      }
      cleanup();
    };

    cleanupInteractionRef.current?.();
    cleanupInteractionRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startResize = (dir: ResizeDirection) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = rectRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setIsInteracting(true);

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      let nextX = startRect.x;
      let nextWidth = startRect.width;
      let nextHeight = startRect.height;

      if (dir === 'right' || dir === 'bottom-right') {
        const maxW = vw - startRect.x - 8;
        nextWidth = Math.min(Math.max(MIN_PIP_WIDTH, startRect.width + dx), maxW);
      }

      if (dir === 'left' || dir === 'bottom-left') {
        const rightEdge = startRect.x + startRect.width;
        const proposedWidth = startRect.width - dx;
        const maxW = rightEdge - 8;
        nextWidth = Math.min(Math.max(MIN_PIP_WIDTH, proposedWidth), maxW);
        nextX = rightEdge - nextWidth;
      }

      if (dir === 'bottom' || dir === 'bottom-right' || dir === 'bottom-left') {
        const maxH = vh - startRect.y - 8;
        nextHeight = Math.min(Math.max(MIN_PIP_HEIGHT, startRect.height + dy), maxH);
      }

      setRect(
        clampPipRect({
          x: nextX,
          y: startRect.y,
          width: nextWidth,
          height: nextHeight,
        })
      );
    };

    const cleanup = () => {
      setIsInteracting(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      cleanupInteractionRef.current = null;
    };

    const handleUp = () => {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 120);
      persistRect(rectRef.current);
      cleanup();
    };

    cleanupInteractionRef.current?.();
    cleanupInteractionRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  return (
    <div
      key={uid}
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      }}
      className={`fixed z-50 bg-zinc-900 rounded-lg shadow-2xl overflow-hidden border flex flex-col ${
        isInteracting
          ? 'border-indigo-500 ring-2 ring-indigo-500/40 select-none'
          : 'border-zinc-700 hover:ring-2 hover:ring-indigo-500 transition-shadow'
      }`}
      onClick={() => {
        if (suppressNextClickRef.current) return;
        onFocus();
      }}
    >
      {/* Barre de titre déplaçable */}
      <div
        onPointerDown={startDrag}
        className="h-9 bg-zinc-800 px-2.5 flex items-center justify-between gap-2 shrink-0 cursor-grab active:cursor-grabbing select-none touch-none border-b border-zinc-700/60"
        title={t('voice.dragToMove', 'Glisser pour déplacer')}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="text-xs font-medium text-zinc-200 truncate">{title}</span>
        </div>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {canClip && onClip && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClip();
              }}
              className={`p-1 rounded transition-colors ${
                clipDisabled
                  ? 'text-zinc-500 opacity-70 hover:text-zinc-300 hover:bg-zinc-700/60'
                  : 'text-indigo-300 hover:text-white hover:bg-indigo-500/30'
              }`}
              title={clipTooltip}
            >
              <Scissors className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocus();
            }}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/60 transition-colors"
            title={t('voice.expandStream', 'Agrandir')}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPopOut();
            }}
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/60 transition-colors"
            title={popOutLabel}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="p-1 rounded text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
            title={closeLabel}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Zone vidéo */}
      <div className="flex-1 min-h-0 bg-black relative cursor-pointer">
        <VideoPlayer
          stream={stream}
          muted={isOwnStream}
          showVolumeControls={!isOwnStream}
          forceHasAudio={hasSeparateRemoteAudio}
          externalVolume={streamVolume}
          externalMuted={isMuted}
          onVolumeChange={onVolumeChange}
          onToggleMuted={onToggleMuted}
          showFullscreenButton={true}
        />
        {isPaused && <StreamPausedOverlay isOwnStream={isOwnStream} compact />}
      </div>

      {/* Poignées de redimensionnement */}
      <div
        onPointerDown={startResize('left')}
        onClick={(e) => e.stopPropagation()}
        className="absolute top-9 bottom-3 left-0 w-1.5 cursor-ew-resize touch-none z-40"
        title={t('voice.resizeStream', 'Redimensionner')}
      />
      <div
        onPointerDown={startResize('right')}
        onClick={(e) => e.stopPropagation()}
        className="absolute top-9 bottom-3 right-0 w-1.5 cursor-ew-resize touch-none z-40"
        title={t('voice.resizeStream', 'Redimensionner')}
      />
      <div
        onPointerDown={startResize('bottom')}
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize touch-none z-40"
        title={t('voice.resizeStream', 'Redimensionner')}
      />
      <div
        onPointerDown={startResize('bottom-left')}
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-0 left-0 w-3.5 h-3.5 cursor-nesw-resize touch-none z-40 flex items-end justify-start p-0.5"
        title={t('voice.resizeStream', 'Redimensionner')}
      >
        <span className="w-1.5 h-1.5 border-l-2 border-b-2 border-zinc-400/70 rounded-bl-[1px]" />
      </div>
      <div
        onPointerDown={startResize('bottom-right')}
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-0 right-0 w-3.5 h-3.5 cursor-nwse-resize touch-none z-40 flex items-end justify-end p-0.5"
        title={t('voice.resizeStream', 'Redimensionner')}
      >
        <span className="w-1.5 h-1.5 border-r-2 border-b-2 border-zinc-400/70 rounded-br-[1px]" />
      </div>
    </div>
  );
}

export default function ScreenShareViewer() {
  const { t } = useTranslation();
  const { user: currentUser } = useAuthStore();
  const {
    remoteScreenShares,
    remoteScreenShareAudioTracks,
    localScreenShareStream,
    viewingScreenShares,
    activeStreamFocus,
    streamVolume,
    isStreamVolumeMuted,
    voiceSettings,
    connectedVoiceChannelId,
    connectedVoiceServerId,
    serverDataCache,
    serverChannels,
    videoClipBufferActive,
    activeClipStreamId,
    isLocalStreamPaused,
    voiceParticipants,
    setStreamVolume,
    setIsStreamVolumeMuted,
    setViewingScreenShares,
    setActiveStreamFocus,
    setIsRightSidebarOpen,
  } = useAppStore();

  const isElectron =
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('electron');

  const [poppedOutStreams, setPoppedOutStreams] = useState<Set<string>>(new Set());
  const pipWindowsRef = useRef<Map<string, { win: Window; video: HTMLVideoElement }>>(new Map());

  // Resolve server/channel clip permission for the currently connected voice channel
  let resolvedServerId: string | null = null;
  let resolvedServer: any = null;
  let resolvedChannel: any = null;
  if (connectedVoiceChannelId) {
    for (const [sid, entry] of Object.entries(serverDataCache) as [string, any][]) {
      const found = entry?.channels?.find((c: any) => c.id === connectedVoiceChannelId);
      if (found) {
        resolvedChannel = found;
        resolvedServerId = found.server_id || sid;
        resolvedServer = entry?.server || null;
        break;
      }
    }
    if (!resolvedChannel) {
      for (const [sid, chs] of Object.entries(serverChannels) as [string, any[]][]) {
        const found = (chs || []).find((c: any) => c.id === connectedVoiceChannelId);
        if (found) {
          resolvedChannel = found;
          resolvedServerId = found.server_id || sid;
          resolvedServer = (serverDataCache as any)[resolvedServerId]?.server || null;
          break;
        }
      }
    }
    if (!resolvedServerId && connectedVoiceServerId) {
      resolvedServerId = connectedVoiceServerId;
      resolvedServer = (serverDataCache as any)[connectedVoiceServerId]?.server || null;
    }
  }
  const clipsAllowed = Boolean(
    isElectron &&
    connectedVoiceChannelId &&
    resolvedServerId &&
    resolveClipsEnabled(resolvedServer, resolvedChannel)
  );
  const videoBufferEnabled = Boolean(voiceSettings.videoClipBufferEnabled);
  const videoDurationSec = (voiceSettings.videoClipDurationSec || 30) as 30 | 60 | 120;
  const videoQuality = (voiceSettings.videoClipQuality || '720p30') as '720p30' | 'native';
  const videoIncludeVoice = voiceSettings.videoClipIncludeVoice !== false;

  // Determine primary stream to buffer (focused stream has priority, else first viewed stream)
  const getStreamByUid = (uid: string | null): MediaStream | null => {
    if (!uid) return null;
    if (uid === currentUser?.id) return localScreenShareStream;
    return remoteScreenShares[uid] || null;
  };

  let primaryClipUid: string | null = null;
  let primaryClipStream: MediaStream | null = null;
  if (activeStreamFocus && getStreamByUid(activeStreamFocus)) {
    primaryClipUid = activeStreamFocus;
    primaryClipStream = getStreamByUid(activeStreamFocus);
  } else {
    for (const uid of Array.from(viewingScreenShares as Set<string>)) {
      const s = getStreamByUid(uid);
      if (s) {
        primaryClipUid = uid;
        primaryClipStream = s;
        break;
      }
    }
  }
  // Include own -appaudio track for video clip recording only;
  // live playback remains excluded via audibleStreamIds (uid !== currentUser?.id) and muted={isOwnStream}.
  const primaryClipRemoteAudio = primaryClipUid
    ? (remoteScreenShareAudioTracks[primaryClipUid] as RemoteAudioTrack | undefined) || null
    : null;

  useEffect(() => {
    if (!isElectron) return;
    videoClipEngine.updateContext({
      streamUid: primaryClipUid,
      stream: primaryClipStream,
      remoteAudioTrack: primaryClipRemoteAudio,
      channelId: connectedVoiceChannelId,
      serverId: resolvedServerId,
      clipsAllowed,
      bufferEnabled: videoBufferEnabled,
      durationSec: videoDurationSec,
      quality: videoQuality,
      includeVoice: videoIncludeVoice,
    });
  }, [
    isElectron,
    primaryClipUid,
    primaryClipStream,
    primaryClipRemoteAudio,
    connectedVoiceChannelId,
    resolvedServerId,
    clipsAllowed,
    videoBufferEnabled,
    videoDurationSec,
    videoQuality,
    videoIncludeVoice,
  ]);

  useEffect(() => {
    if (!connectedVoiceChannelId) {
      setViewingScreenShares(new Set());
      setActiveStreamFocus(null);
      setPoppedOutStreams(new Set());
      if (isElectron) {
        videoClipEngine.destroy();
      }
    }
  }, [connectedVoiceChannelId, setViewingScreenShares, setActiveStreamFocus, isElectron]);

  useEffect(() => {
    return () => {
      if (isElectron) {
        videoClipEngine.destroy();
      }
    };
  }, [isElectron]);

  const closePipWindow = (uid: string) => {
    const entry = pipWindowsRef.current.get(uid);
    if (!entry) return;
    pipWindowsRef.current.delete(uid);
    try {
      entry.video.muted = true;
      entry.video.pause();
      entry.video.srcObject = null;
      entry.video.removeAttribute('src');
      entry.video.load();
    } catch {
      // Ignore cleanup errors on closing PiP window
    }
    try {
      if (!entry.win.closed) entry.win.close();
    } catch {
      // Ignore close errors
    }
  };

  useEffect(() => {
    for (const uid of Array.from(pipWindowsRef.current.keys())) {
      if (!connectedVoiceChannelId || !viewingScreenShares.has(uid)) {
        closePipWindow(uid);
        setPoppedOutStreams((prev) => {
          if (!prev.has(uid)) return prev;
          const next = new Set(prev);
          next.delete(uid);
          return next;
        });
      }
    }
  }, [connectedVoiceChannelId, viewingScreenShares]);

  useEffect(() => {
    return () => {
      for (const uid of Array.from(pipWindowsRef.current.keys())) {
        closePipWindow(uid);
      }
    };
  }, []);

  const handlePopOut = async (uid: string, stream: MediaStream) => {
    if (!connectedVoiceChannelId) return;

    if ('documentPictureInPicture' in window) {
      try {
        closePipWindow(uid);
        const pipWindow = await (window as any).documentPictureInPicture.requestWindow({
          width: 800,
          height: 600,
        });

        const wrapper = pipWindow.document.createElement('div');
        wrapper.style.width = '100%';
        wrapper.style.height = '100%';
        wrapper.style.position = 'relative';
        wrapper.style.background = '#000';

        const video = pipWindow.document.createElement('video');
        video.srcObject = stream;
        video.autoplay = true;
        video.playsInline = true;
        video.muted = uid === currentUser?.id;
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'contain';
        video.style.backgroundColor = '#000';

        wrapper.appendChild(video);
        pipWindow.document.body.style.margin = '0';
        pipWindow.document.body.style.backgroundColor = '#000';
        pipWindow.document.body.appendChild(wrapper);

        pipWindowsRef.current.set(uid, { win: pipWindow, video });
        setPoppedOutStreams(prev => new Set(prev).add(uid));

        pipWindow.addEventListener('pagehide', () => {
          pipWindowsRef.current.delete(uid);
          video.muted = true;
          video.pause();
          video.srcObject = null;
          video.removeAttribute('src');
          video.load();
          setPoppedOutStreams(prev => {
            const next = new Set(prev);
            next.delete(uid);
            return next;
          });
        });
      } catch (err) {
        console.error('Failed to open PiP window:', err);
        fallbackPopOut(uid);
      }
    } else {
      fallbackPopOut(uid);
    }
  };

  const fallbackPopOut = (uid: string) => {
    if (!connectedVoiceChannelId) return;

    setPoppedOutStreams(prev => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const allStreams = [
    ...(localScreenShareStream && currentUser && viewingScreenShares.has(currentUser.id)
      ? [[currentUser.id, localScreenShareStream] as const]
      : []),
    ...Array.from(Object.entries(remoteScreenShares)).filter(([uid]) =>
      viewingScreenShares.has(uid)
    ),
  ].filter(([uid]) => uid !== activeStreamFocus);

  const audibleStreamIds = connectedVoiceChannelId
    ? Array.from(viewingScreenShares as Set<string>).filter(
        (uid) => uid !== currentUser?.id && !!remoteScreenShareAudioTracks[uid]
      )
    : [];

  const hasFallbackModal = Array.from(poppedOutStreams).filter(uid => !('documentPictureInPicture' in window)).length > 0;
  useEscapeKey(!!connectedVoiceChannelId && hasFallbackModal, () => setPoppedOutStreams(new Set()), 90);

  if (!connectedVoiceChannelId) return null;
  if (allStreams.length === 0 && audibleStreamIds.length === 0) return null;

  const visibleFloatingStreams = allStreams.filter(([uid]) => !poppedOutStreams.has(uid));

  return (
    <>
      {audibleStreamIds.map((uid) => {
        const audioTrack = remoteScreenShareAudioTracks[uid] as RemoteAudioTrack | undefined;
        if (!audioTrack) return null;

        return (
          <StreamAudioPlayer
            key={`stream-audio-${uid}`}
            ownerId={uid}
            track={audioTrack}
            volume={streamVolume}
            muted={isStreamVolumeMuted}
            selectedSpeakerId={voiceSettings.selectedSpeakerId}
          />
        );
      })}

      {visibleFloatingStreams.map(([uid, stream], idx) => {
        const isOwnStream = uid === currentUser?.id;
        const hasSeparateRemoteAudio = !isOwnStream && !!remoteScreenShareAudioTracks[uid];
        const streamOwnerParticipant = connectedVoiceChannelId
          ? (voiceParticipants[connectedVoiceChannelId] || []).find((p: any) => p.id === uid)
          : null;
        const isPaused = isOwnStream
          ? isLocalStreamPaused
          : Boolean(streamOwnerParticipant?.isStreamPaused);

        return (
          <FloatingStreamCard
            key={uid}
            uid={uid}
            stream={stream}
            index={idx}
            title={isOwnStream ? t('voice.yourScreenShare') : t('voice.screenShare')}
            isOwnStream={isOwnStream}
            isPaused={isPaused}
            hasSeparateRemoteAudio={hasSeparateRemoteAudio}
            streamVolume={streamVolume}
            isMuted={isStreamVolumeMuted}
            onVolumeChange={setStreamVolume}
            onToggleMuted={() => setIsStreamVolumeMuted(!isStreamVolumeMuted)}
            onFocus={() => {
              if (!connectedVoiceChannelId) return;
              setActiveStreamFocus(uid);
              setIsRightSidebarOpen(false);
            }}
            onPopOut={() => handlePopOut(uid, stream)}
            canClip={clipsAllowed && (!videoBufferEnabled || uid === primaryClipUid || activeClipStreamId === uid)}
            clipDisabled={!videoBufferEnabled || !videoClipBufferActive}
            clipTooltip={
              !videoBufferEnabled
                ? t('clips.videoBufferDisabledTooltip', 'Activez le buffer vidéo dans Paramètres → Clips')
                : t('clips.clipVideoTooltip', {
                    duration: videoDurationSec === 120 ? '2 min' : `${videoDurationSec} s`,
                    defaultValue: 'Clipper les dernières {{duration}}',
                  })
            }
            onClip={() => {
              void videoClipEngine.captureVideoClip();
            }}
            onClose={() => {
              setViewingScreenShares(prev => {
                const next = new Set(prev);
                next.delete(uid);
                return next;
              });
            }}
            popOutLabel={t('voice.openInNewWindow')}
            closeLabel={t('common.closeStream')}
          />
        );
      })}

      {hasFallbackModal && (
        <div className="fixed inset-4 z-[100] bg-zinc-900 rounded-lg shadow-2xl overflow-hidden pointer-events-auto border border-zinc-700 flex flex-col">
          <div className="bg-zinc-800 px-4 py-3 flex items-center justify-between shrink-0">
            <span className="text-sm font-medium text-zinc-200">
              {t('voice.fullscreenShares')}
            </span>
            <button
              onClick={() =>
                setPoppedOutStreams(prev => {
                  const next = new Set(prev);
                  allStreams.forEach(([uid]) => next.delete(uid));
                  return next;
                })
              }
              className="p-1 hover:bg-zinc-700 rounded-md text-zinc-400 hover:text-zinc-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            className="flex-1 bg-black p-2 grid gap-2"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}
          >
            {allStreams.map(([uid, stream]) => {
              if (!poppedOutStreams.has(uid) || 'documentPictureInPicture' in window) return null;

              const isOwnStream = uid === currentUser?.id;
              const hasSeparateRemoteAudio = !isOwnStream && !!remoteScreenShareAudioTracks[uid];
              const streamOwnerParticipant = connectedVoiceChannelId
                ? (voiceParticipants[connectedVoiceChannelId] || []).find((p: any) => p.id === uid)
                : null;
              const isPaused = isOwnStream
                ? isLocalStreamPaused
                : Boolean(streamOwnerParticipant?.isStreamPaused);

              return (
                <div
                  key={`fallback-${uid}`}
                  className="relative bg-zinc-900 rounded border border-zinc-800 overflow-hidden flex flex-col"
                >
                  <div className="absolute top-2 left-2 z-10 bg-black/60 px-2 py-1 rounded text-xs text-white">
                    {isOwnStream ? t('voice.you') : t('voice.participant')}
                  </div>
                  <button
                    onClick={() => fallbackPopOut(uid)}
                    className="absolute top-2 right-2 z-10 p-1 bg-black/60 hover:bg-black/80 rounded text-white transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>

                  <VideoPlayer
                    stream={stream}
                    muted={isOwnStream}
                    showVolumeControls={!isOwnStream}
                    forceHasAudio={hasSeparateRemoteAudio}
                    externalVolume={streamVolume}
                    externalMuted={isStreamVolumeMuted}
                    onVolumeChange={setStreamVolume}
                    onToggleMuted={() => setIsStreamVolumeMuted(!isStreamVolumeMuted)}
                  />
                  {isPaused && <StreamPausedOverlay isOwnStream={isOwnStream} compact />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}