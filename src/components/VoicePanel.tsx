import { useEffect, useState, useRef, useCallback } from 'react';
import { supabase, getFreshAccessToken } from '../supabase';
import { useAuthStore } from '../store/authStore';
import { useAppStore, resolveClipsEnabled } from '../store/appStore';
import { PhoneOff, Mic, MicOff, SignalHigh, SignalMedium, SignalLow, SignalZero, Headphones, HeadphonesIcon, MonitorUp, MonitorOff, Settings2, Eye, Volume2, PauseCircle, Scissors, Disc, Square } from 'lucide-react';
import { playDisconnectSound, playMuteSound, playUnmuteSound, playDeafenSound, playUndeafenSound, playScreenShareStartSound, playScreenShareStopSound } from '../lib/sounds';
import clsx from 'clsx';
import ScreenSharePickerModal from './ui/ScreenSharePickerModal';
import SoundboardPicker from './SoundboardPicker';
import socket from '../lib/socket';
import { voiceClipEngine } from '../lib/audio/voiceClipEngine';
import { useTranslation } from 'react-i18next';
import { type DesktopSourceInfo } from '../vite-env';
import { useInstanceStore } from '../store/instanceStore';
import { useEscapeKey } from '../lib/useEscapeKey';
import { Tooltip } from './ui/Tooltip';

export default function VoicePanel() {
  const { t } = useTranslation();
  const { user: currentUser } = useAuthStore();
  const { getCurrentInstance } = useInstanceStore();
    const {
    connectedVoiceChannelId,
    setConnectedVoiceChannelId,
    isVoiceMuted,
    setIsVoiceMuted,
    isDeafened,
    setIsDeafened,
    isScreenSharing,
    setIsScreenSharing,
    setScreenShareQuality,
    viewingScreenShares,
    setViewingScreenShares,
    setActiveStreamFocus,
    localScreenShareStream,
    setSelectedDmId,
    setSelectedServerId,
    setSelectedChannelId,
    selectedServerId,
    connectedVoiceServerId,
    setIsMobileNavOpen,

    activeShareSource,
    setActiveShareSource,
    loopbackStatus,
    setLoopbackStatus,
    loopbackOutputPath,
    setLoopbackOutputPath,
    loopbackError,
    setLoopbackError,
    setScreenShareHasAudio,
    voiceSettings,
    voiceNetworkStats,
  } = useAppStore();

  const [channelName, setChannelName] = useState('Voice Channel');
  const [channelServerId, setChannelServerId] = useState<string | null>(null);
  const [callDuration, setCallDuration] = useState(0);
  const [isCall, setIsCall] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [showSoundboard, setShowSoundboard] = useState(false);
  const [pendingQuality, setPendingQuality] = useState<any>(null);
  const [streamViewers, setStreamViewers] = useState<any[]>([]);
  const [isStreamPaused, setIsStreamPaused] = useState(false);
  const [isWindowFrozen, setIsWindowFrozen] = useState(false);
  
  

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const userStoppedRef = useRef(false);

  // Détection Electron une seule fois
  const isElectron = navigator.userAgent.toLowerCase().includes('electron');
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const supportsDisplayMedia = !!navigator.mediaDevices?.getDisplayMedia;

  const voiceParticipantsMap = useAppStore(state => state.voiceParticipants);
  const voiceParticipants = voiceParticipantsMap[connectedVoiceChannelId || ''] || [];
  const activeRecording = useAppStore(state =>
    connectedVoiceChannelId ? state.activeVoiceRecordings[connectedVoiceChannelId] || null : null
  );
  const isSessionRecordingLocal = useAppStore(state => state.isSessionRecordingLocal);
  const serverDataCache = useAppStore(state => state.serverDataCache);
  const serverChannels = useAppStore(state => state.serverChannels);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);

  useEffect(() => {
    if (!activeRecording?.startedAt) {
      setRecordingElapsedSec(0);
      return;
    }
    const startMs = new Date(activeRecording.startedAt).getTime();
    const tick = () => {
      if (!Number.isFinite(startMs)) {
        setRecordingElapsedSec(0);
        return;
      }
      setRecordingElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [activeRecording?.startedAt]);

  const formatRecDuration = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  // ─── Vidéo locale keep-alive ───────────────────────────────────────────────
  useEffect(() => {
    if (localVideoRef.current && localScreenShareStream) {
      localVideoRef.current.srcObject = localScreenShareStream;
      localVideoRef.current.play().catch(console.error);
    } else if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    return () => {
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = null;
      }
    };
  }, [localScreenShareStream]);

  // ─── Détection fenêtre masquée / réduite / figée (Electron window share) ───
  useEffect(() => {
    if (
      !isElectron ||
      !isScreenSharing ||
      isStreamPaused ||
      activeShareSource?.type !== 'window' ||
      !localScreenShareStream
    ) {
      setIsWindowFrozen(false);
      return;
    }

    const videoTrack = localScreenShareStream.getVideoTracks()[0];
    if (!videoTrack) {
      setIsWindowFrozen(false);
      return;
    }

    let disposed = false;
    let lastFrameAt = Date.now();
    let lastTotalFrames = 0;
    let rvfcId: number | null = null;
    let osMinimized = false;
    let isPollingWindowState = false;
    let isCurrentlyFrozen = Boolean(videoTrack.muted);

    if (isCurrentlyFrozen) {
      setIsWindowFrozen(true);
    }

    const setFrozen = (next: boolean) => {
      if (disposed || isCurrentlyFrozen === next) return;
      isCurrentlyFrozen = next;
      setIsWindowFrozen(next);
    };

    const handleMute = () => setFrozen(true);
    const handleUnmute = () => {
      lastFrameAt = Date.now();
      if (!osMinimized) {
        setFrozen(false);
      }
    };

    videoTrack.addEventListener('mute', handleMute);
    videoTrack.addEventListener('unmute', handleUnmute);

    const videoEl = localVideoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
      getVideoPlaybackQuality?: () => { totalVideoFrames: number };
    }) | null;

    const useRvfc = Boolean(videoEl && typeof videoEl.requestVideoFrameCallback === 'function');

    const onVideoFrame = () => {
      if (disposed) return;
      lastFrameAt = Date.now();
      if (!osMinimized && !videoTrack.muted) {
        setFrozen(false);
      }
      if (videoEl && typeof videoEl.requestVideoFrameCallback === 'function') {
        rvfcId = videoEl.requestVideoFrameCallback(onVideoFrame);
      }
    };

    if (useRvfc && videoEl && typeof videoEl.requestVideoFrameCallback === 'function') {
      rvfcId = videoEl.requestVideoFrameCallback(onVideoFrame);
    }

    const sourceHwnd =
      activeShareSource?.hwnd && /^\d{1,20}$/.test(activeShareSource.hwnd)
        ? activeShareSource.hwnd
        : (() => {
            const match = /^window:(\d{1,20}):\d+$/.exec(activeShareSource?.id || '');
            return match ? match[1] : null;
          })();

    const pollWindowState = async () => {
      if (disposed || isPollingWindowState || !sourceHwnd || !window.electron?.getWindowState) return;
      isPollingWindowState = true;
      try {
        const res = await window.electron.getWindowState(sourceHwnd);
        if (disposed || !res?.ok || res.supported === false) return;
        const nextMinimized = Boolean(res.minimized || !res.exists);
        if (nextMinimized !== osMinimized) {
          osMinimized = nextMinimized;
          if (osMinimized) {
            setFrozen(true);
          } else {
            lastFrameAt = Date.now();
            setFrozen(Boolean(videoTrack.muted));
          }
        }
      } catch {
        // Ignore transient IPC errors
      } finally {
        isPollingWindowState = false;
      }
    };

    let windowStateInterval: number | null = null;
    if (sourceHwnd && window.electron?.getWindowState) {
      void pollWindowState();
      windowStateInterval = window.setInterval(() => {
        void pollWindowState();
      }, 1500);
    }

    const FROZEN_THRESHOLD_MS = 3000;
    const interval = window.setInterval(() => {
      if (disposed) return;

      if (osMinimized) {
        setFrozen(true);
        return;
      }

      if (!useRvfc && videoEl && typeof videoEl.getVideoPlaybackQuality === 'function') {
        const total = videoEl.getVideoPlaybackQuality().totalVideoFrames;
        if (total > lastTotalFrames) {
          lastTotalFrames = total;
          lastFrameAt = Date.now();
          if (!videoTrack.muted) {
            setFrozen(false);
          }
          return;
        }
      }

      if (videoTrack.readyState !== 'live') return;

      if (videoTrack.muted || Date.now() - lastFrameAt >= FROZEN_THRESHOLD_MS) {
        setFrozen(true);
      }
    }, 1000);

    return () => {
      disposed = true;
      window.clearInterval(interval);
      if (windowStateInterval !== null) {
        window.clearInterval(windowStateInterval);
      }
      videoTrack.removeEventListener('mute', handleMute);
      videoTrack.removeEventListener('unmute', handleUnmute);
      if (rvfcId !== null && videoEl && typeof videoEl.cancelVideoFrameCallback === 'function') {
        try {
          videoEl.cancelVideoFrameCallback(rvfcId);
        } catch {
          // Ignore cancel errors
        }
      }
      setIsWindowFrozen(false);
    };
  }, [isElectron, isScreenSharing, isStreamPaused, activeShareSource?.type, activeShareSource?.hwnd, activeShareSource?.id, localScreenShareStream]);

  // ─── Sync état pause / fenêtre réduite vers le store (diffusé aux viewers) ─
  useEffect(() => {
    const { setIsLocalStreamPaused } = useAppStore.getState();
    const shouldPause = Boolean(isElectron && isScreenSharing && (isStreamPaused || isWindowFrozen));

    if (!shouldPause) {
      setIsLocalStreamPaused(false);
      return;
    }

    if (isStreamPaused) {
      setIsLocalStreamPaused(true);
      return;
    }

    const timer = window.setTimeout(() => {
      useAppStore.getState().setIsLocalStreamPaused(true);
    }, 600);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isElectron, isScreenSharing, isStreamPaused, isWindowFrozen]);

  useEffect(() => {
    return () => {
      useAppStore.getState().setIsLocalStreamPaused(false);
    };
  }, []);

  // ─── Infos channel ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser) return;
    setCallDuration(0);
    setIsCall(false);
    setChannelServerId(null);
    let isCancelled = false;

    const fetchChannelInfo = async (forceDb = false) => {
      const store = useAppStore.getState();
      let cachedChannel: any = null;
      if (!forceDb) {
        for (const entry of Object.values(store.serverDataCache) as any[]) {
          const found = entry?.channels?.find((c: any) => c.id === connectedVoiceChannelId);
          if (found) {
            cachedChannel = found;
            break;
          }
        }
        if (!cachedChannel) {
          for (const chs of Object.values(store.serverChannels) as any[][]) {
            const found = (chs || []).find((c: any) => c.id === connectedVoiceChannelId);
            if (found) {
              cachedChannel = found;
              break;
            }
          }
        }
      }

      if (cachedChannel) {
        if (!isCancelled) {
          setChannelName(cachedChannel.name);
          setChannelServerId(cachedChannel.server_id || null);
          setIsCall(false);
        }
        return;
      }

      const { data: channel } = await supabase
        .from('channels')
        .select('name, server_id')
        .eq('id', connectedVoiceChannelId)
        .maybeSingle();

      if (isCancelled) return;

      if (channel) {
        setChannelName(channel.name);
        setChannelServerId(channel.server_id || null);
        setIsCall(false);
      } else {
        setChannelServerId(null);
        const { data: dm } = await supabase
          .from('dms')
          .select('*')
          .eq('id', connectedVoiceChannelId)
          .maybeSingle();
        if (isCancelled) return;
        if (dm) {
          setIsCall(true);
          const otherIds = (dm.participants || []).filter(
            (id: string) => id && id !== currentUser.id
          );
          const missingIds = otherIds.filter(
            (id: string) => !useAppStore.getState().globalProfiles[id]
          );
          if (missingIds.length > 0) {
            await useAppStore.getState().ensureProfilesLoaded(missingIds);
          }
          if (isCancelled) return;
          const profilesMap = useAppStore.getState().globalProfiles;
          const names = otherIds
            .map((id: string) => profilesMap[id]?.username || profilesMap[id]?.display_name)
            .filter(Boolean);
          setChannelName(names.join(', ') || t('voice.privateCall'));
        }
      }
    };

    void fetchChannelInfo(false);
    // ✅ FIX: nom déterministe — Math.random() créait des channels zombies à chaque re-render
    const chanName = `voice_panel_channel_${connectedVoiceChannelId}_${currentUser.id}`;
    supabase.getChannels().forEach(c => {
      if (c.topic === `realtime:${chanName}`) supabase.removeChannel(c);
    });
    const channelSub = supabase.channel(chanName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'channels', filter: `id=eq.${connectedVoiceChannelId}` }, () => { void fetchChannelInfo(true); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dms', filter: `id=eq.${connectedVoiceChannelId}` }, () => { void fetchChannelInfo(true); })
      .subscribe();
    return () => {
      isCancelled = true;
      supabase.removeChannel(channelSub);
    };
  }, [connectedVoiceChannelId, currentUser]);

  // ─── Viewers ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser || !isScreenSharing) { setStreamViewers([]); return; }
    const myUid = currentUser.id;
    const viewers = voiceParticipants
      .filter((p: any) => p.id !== myUid && Array.isArray(p.viewingStreams) && p.viewingStreams.includes(myUid))
      .map(p => ({ id: p.id, name: p.name }));
    setStreamViewers(viewers);
  }, [connectedVoiceChannelId, isScreenSharing, currentUser, voiceParticipants]);

  // ─── Timer ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    let interval: any;
    if (connectedVoiceChannelId && isCall) interval = setInterval(() => setCallDuration(prev => prev + 1), 1000);
    return () => { if (interval) clearInterval(interval); };
  }, [connectedVoiceChannelId, isCall]);



  // ─── Wake Lock ─────────────────────────────────────────────────────────────
  useEffect(() => {
    let wakeLock: any = null;
    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator && connectedVoiceChannelId) {
          const status = await (navigator as any).permissions.query({ name: 'screen-wake-lock' }).catch(() => null);
          if (status && status.state === 'denied') return;
          wakeLock = await (navigator as any).wakeLock.request('screen');
        }
      } catch (err: any) {
        if (err.name !== 'NotAllowedError' && !err.message?.includes('permissions policy')) console.error("Wake Lock error:", err);
      }
    };
    if (connectedVoiceChannelId) requestWakeLock();
    const handleVisibilityChange = () => {
      if (wakeLock !== null && document.visibilityState === 'visible') requestWakeLock();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock !== null) wakeLock.release().catch(console.error);
    };
  }, [connectedVoiceChannelId]);

	useEffect(() => {
	  if (!isElectron || !isScreenSharing || activeShareSource?.type !== 'window') return;

	  const interval = setInterval(async () => {
		try {
		  const status = await window.electron?.getLoopbackTestStatus?.();
		  if (status?.ok) {
			setLoopbackStatus(status.status ?? 'idle');
			setLoopbackOutputPath((status as any).outputPath ?? null);
		  }
		} catch {}
	  }, 1500);

	  return () => clearInterval(interval);
	}, [isElectron, isScreenSharing, activeShareSource]);


  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const handleDisconnect = async () => { playDisconnectSound(); setConnectedVoiceChannelId(null); };

  const toggleMute = () => {
    if (isDeafened) return;
    if (isVoiceMuted) playUnmuteSound(); else playMuteSound();
    setIsVoiceMuted(!isVoiceMuted);
  };

  const toggleDeafen = () => {
    if (isDeafened) { playUndeafenSound(); setIsDeafened(false); }
    else { playDeafenSound(); setIsDeafened(true); if (!isVoiceMuted) setIsVoiceMuted(true); }
  };


	// Token livekit
	const fetchLivekitAppAudioToken = async () => {
	  const currentInstance = getCurrentInstance();
	  const livekitUrl = currentInstance?.livekitUrl || import.meta.env.VITE_LIVEKIT_URL;
	  if (!livekitUrl) {
		throw new Error('VITE_LIVEKIT_URL is not set.');
	  }

	  const tokenEndpoint =
		currentInstance?.livekitTokenEndpoint ||
		import.meta.env.VITE_LIVEKIT_TOKEN_ENDPOINT ||
		'/api/livekit/token';

	  let finalTokenEndpoint = tokenEndpoint;

	  if (finalTokenEndpoint.startsWith('/')) {
		let baseUrl = currentInstance?.socketUrl || window.location.origin;
		if (baseUrl.includes('file://') || baseUrl.includes('drocsid://')) {
		  baseUrl =
			import.meta.env.VITE_BACKEND_URL ||
			import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';
		}
		baseUrl = baseUrl.replace(/\/+$/, '');
		finalTokenEndpoint = baseUrl + tokenEndpoint;
	  }

	  const { currentUserProfile } = useAuthStore.getState();
	  const { isVoiceMuted, isDeafened } = useAppStore.getState();
	  const payloadBody = JSON.stringify({
		roomName: connectedVoiceChannelId,
		participantIdentity: `${currentUser.id}-appaudio`,
		participantName: `${(currentUser as any).user_metadata?.username || 'Utilisateur'} (App Audio)`,
		userProfile: {
		  ...currentUserProfile,
		  name:
			currentUserProfile?.username ||
			(currentUser as any).user_metadata?.username ||
			'Utilisateur',
		  avatarUrl: currentUserProfile?.avatar_url,
		  isMuted: isVoiceMuted,
		  isDeafened: isDeafened,
		  isAppAudioPublisher: true,
		},
	  });

	  let accessToken = await getFreshAccessToken();
	  if (!accessToken) {
		accessToken = await getFreshAccessToken(true);
	  }
	  if (!accessToken) {
		throw new Error('Missing authentication token for LiveKit.');
	  }

	  let res = await fetch(finalTokenEndpoint, {
		method: 'POST',
		headers: {
		  'Content-Type': 'application/json',
		  'Authorization': `Bearer ${accessToken}`,
		},
		body: payloadBody,
	  });

	  if (res.status === 401) {
		const refreshedToken = await getFreshAccessToken(true);
		if (refreshedToken) {
		  res = await fetch(finalTokenEndpoint, {
			method: 'POST',
			headers: {
			  'Content-Type': 'application/json',
			  'Authorization': `Bearer ${refreshedToken}`,
			},
			body: payloadBody,
		  });
		}
	  }

	  if (!res.ok) {
		throw new Error(await res.text());
	  }

	  const data = await res.json();
	  const token = data.participantToken || data.token;

	  if (!token) {
		throw new Error('LiveKit app audio token missing in response');
	  }

	  return { livekitUrl, token };
	};

  // ─── Lancement du partage d'écran ─────────────────────────────────────────
  const handleScreenShare = async (quality: { width: number; height: number; frameRate: number },source?: DesktopSourceInfo) => {
	  try {
		let stream: MediaStream;

		if (isElectron && source) {
		  await new Promise(resolve => setTimeout(resolve, 300));

		  const sourceId = source.id;
		  const isScreen = source.type === 'screen';
		  const isWindow = source.type === 'window';
		  const sourcePid = source.pid ?? null;

		  console.log('[VoicePanel] Source sélectionnée', {
			id: source.id,
			name: source.name,
			type: source.type,
			hwnd: source.hwnd,
			pid: source.pid,
			canShareAppAudio: source.canShareAppAudio
		  });

		  setActiveShareSource(source);
		  setLoopbackError(null);
		  setLoopbackOutputPath(null);
		  setLoopbackStatus('idle');

		  try {
			if (!isScreen) throw new Error('System audio only available for full screen');

			stream = await navigator.mediaDevices.getUserMedia({
			  audio: { mandatory: { chromeMediaSource: 'desktop' } },
			  video: {
				mandatory: {
				  chromeMediaSource: 'desktop',
				  chromeMediaSourceId: sourceId,
				  maxWidth: quality.width,
				  maxHeight: quality.height,
				  maxFrameRate: quality.frameRate
				}
			  }
			} as any);
		  } catch {
			stream = await navigator.mediaDevices.getUserMedia({
			  audio: false,
			  video: {
				mandatory: {
				  chromeMediaSource: 'desktop',
				  chromeMediaSourceId: sourceId,
				  maxWidth: quality.width,
				  maxHeight: quality.height,
				  maxFrameRate: quality.frameRate
				}
			  }
			} as any);
		  }

			if (isWindow && sourcePid && sourcePid > 0) {
			  try {
				setLoopbackStatus('launching');
				setLoopbackError(null);
				setLoopbackOutputPath(null);

				const { livekitUrl, token } = await fetchLivekitAppAudioToken();

				const configResult = await window.electron?.configureLivekitAppAudio?.({
				  url: livekitUrl,
				  token,
				});

				console.log('[VoicePanel] configureLivekitAppAudio result', configResult);

				if (!configResult?.ok) {
				  setLoopbackStatus('error');
				  setLoopbackError(configResult?.error ?? "Impossible de configurer LiveKit pour l'audio applicatif");
				  throw new Error(configResult?.error ?? 'configureLivekitAppAudio failed');
				}

				const loopbackResult = await window.electron?.launchLoopbackTest?.(sourcePid);
				console.log('[VoicePanel] launchLoopbackTest result', loopbackResult);

				if (loopbackResult?.ok) {
				  setLoopbackStatus(loopbackResult.status ?? 'launching');
				  setLoopbackOutputPath((loopbackResult as any).outputPath ?? null);
				  setLoopbackError(null);
				} else {
				  setLoopbackStatus(loopbackResult?.status ?? 'error');
				  setLoopbackError(loopbackResult?.error ?? "Impossible de lancer l'audio applicatif");
				}
			  } catch (loopbackErr: any) {
				console.error('[VoicePanel] app audio setup failed', loopbackErr);
				setLoopbackStatus('error');
				setLoopbackError(loopbackErr?.message ?? "Erreur inconnue lors du lancement du loopback");
			  }
			} else {
			  setLoopbackStatus('idle');
			  setLoopbackOutputPath(null);
			  setLoopbackError(null);
			}
		} else {
		  stream = await navigator.mediaDevices.getDisplayMedia({
			video: {
			  width: { ideal: quality.width, max: 2560 },
			  height: { ideal: quality.height, max: 1440 },
			  frameRate: { ideal: quality.frameRate, max: 60 },
			  displaySurface: 'monitor'
			},
			audio: {
			  echoCancellation: true,
			  noiseSuppression: true,
			  autoGainControl: true,
			  suppressLocalAudioPlayback: false
			}
		  } as any);
		}

		const videoTrack = stream.getVideoTracks()[0];
		if (videoTrack && 'contentHint' in videoTrack) {
		  (videoTrack as any).contentHint = 'motion';
		}

		userStoppedRef.current = false;
		setIsStreamPaused(false);

		videoTrack.onended = async () => {
		  if (userStoppedRef.current) return;

		  if (isElectron) {
			console.log('[VoicePanel] track ended (Electron) → paused');
			setIsStreamPaused(true);
		  } else {
			console.log('[VoicePanel] track ended (browser) → stopping cleanly');
			userStoppedRef.current = true;
			setIsStreamPaused(false);
			setIsScreenSharing(false);
			setViewingScreenShares(new Set());
			setActiveStreamFocus(null);
			setActiveShareSource(null);
			setLoopbackStatus('idle');
			setLoopbackOutputPath(null);
			setLoopbackError(null);
			setScreenShareHasAudio(false);
			playScreenShareStopSound();

			const s = useAppStore.getState().localScreenShareStream;
			if (s) s.getTracks().forEach(t => t.stop());
			useAppStore.getState().setLocalScreenShareStream(null);
		  }

		  try {
			await window.electron?.stopLoopbackTest?.();
		  } catch (e) {
			console.warn('[VoicePanel] stopLoopbackTest failed on track end', e);
		  }
		};

		const hasSystemAudio = stream.getAudioTracks().length > 0;

		playScreenShareStartSound();
		setScreenShareQuality(quality);
		setShowQualityMenu(false);
		setShowPicker(false);

		useAppStore.getState().setLocalScreenShareStream(stream);
		useAppStore.getState().setIsScreenSharing(true);
		setScreenShareHasAudio(hasSystemAudio);

	  } catch (err: any) {
		if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
		  console.error('Error sharing screen', err);
		}

		try {
		  await window.electron?.stopLoopbackTest?.();
		} catch {}

		useAppStore.getState().setIsScreenSharing(false);
		useAppStore.getState().setLocalScreenShareStream(null);
		setActiveShareSource(null);
		setLoopbackStatus('idle');
		setLoopbackOutputPath(null);
		setLoopbackError(null);
		setScreenShareHasAudio(false);
	  }
	};

  const startScreenShareFlow = (quality: { width: number, height: number, frameRate: number }) => {
    if (isElectron) {
      // Electron : ouvrir le picker (écrans + fenêtres d'applications)
      setPendingQuality(quality);
      setShowPicker(true);
      setShowQualityMenu(false);
    } else {
      // Navigateur : lancer directement getDisplayMedia (écran entier seulement)
      handleScreenShare(quality);
    }
  };

  const toggleScreenShare = () => {
  if (isMobile || (!isElectron && !supportsDisplayMedia)) return;
    if (isScreenSharing) {
	  userStoppedRef.current = true;
	  setIsStreamPaused(false);
	  setIsScreenSharing(false);
	  setViewingScreenShares(new Set());
	  setActiveStreamFocus(null);
	  setActiveShareSource(null);
	  setLoopbackStatus('idle');
	  setLoopbackOutputPath(null);
	  setLoopbackError(null);
	  setScreenShareHasAudio(false);
	  playScreenShareStopSound();

	  const stream = useAppStore.getState().localScreenShareStream;
	  if (stream) {
		stream.getTracks().forEach(track => track.stop());
		useAppStore.getState().setLocalScreenShareStream(null);
	  }

	  window.electron?.stopLoopbackTest?.().catch((err: any) => {
		console.warn('[VoicePanel] stopLoopbackTest failed', err);
	  });
	} else {
      setShowQualityMenu(!showQualityMenu);
    }
  };

  const stopWatchingAll = () => { setViewingScreenShares(new Set()); setActiveStreamFocus(null); };

  useEscapeKey(showQualityMenu && !isScreenSharing && !showPicker && !showSoundboard, () => setShowQualityMenu(false), 40);

  if (!connectedVoiceChannelId) return null;

  const targetServerId = channelServerId || connectedVoiceServerId;
  const canNavigateToChannel = Boolean(connectedVoiceChannelId && (isCall || targetServerId));

  const handlePanelClick = () => {
    if (!connectedVoiceChannelId) return;
    if (isCall) {
      setSelectedServerId(null);
      setSelectedDmId(connectedVoiceChannelId);
      setIsMobileNavOpen(false);
      return;
    }
    if (targetServerId) {
      setSelectedServerId(targetServerId);
      setSelectedChannelId(connectedVoiceChannelId);
      setIsMobileNavOpen(false);
    }
  };

  const isAfk = channelName.endsWith(' [AFK]');
  const displayChannelName = isAfk ? channelName.replace(' [AFK]', '') : channelName;

  const resolvedServerForClips = targetServerId ? (serverDataCache as any)[targetServerId]?.server || null : null;
  const resolvedChannelForClips = (() => {
    if (!connectedVoiceChannelId) return null;
    if (targetServerId) {
      const fromCache = (serverDataCache as any)[targetServerId]?.channels?.find((c: any) => c.id === connectedVoiceChannelId);
      if (fromCache) return fromCache;
      const fromMap = (serverChannels as any)[targetServerId]?.find((c: any) => c.id === connectedVoiceChannelId);
      if (fromMap) return fromMap;
    }
    return null;
  })();
  const isClipsAllowed = Boolean(
    isElectron &&
    !isCall &&
    !isAfk &&
    targetServerId &&
    resolveClipsEnabled(resolvedServerForClips, resolvedChannelForClips)
  );
  const isRecordingOwner = Boolean(
    isSessionRecordingLocal || (activeRecording && currentUser && activeRecording.userId === currentUser.id)
  );
  const isRecordingByOther = Boolean(
    activeRecording && currentUser && activeRecording.userId !== currentUser.id
  );
  const isClipBufferEnabled = voiceSettings?.audioClipBufferEnabled !== false;

  const handleCaptureAudioClip = () => {
    void voiceClipEngine.captureAudioClip();
  };

  const handleToggleSessionRecording = () => {
    if (isRecordingOwner) {
      void voiceClipEngine.stopSessionRecording({ reason: 'manual' });
    } else if (!isRecordingByOther && connectedVoiceChannelId && targetServerId) {
      const { currentUserProfile } = useAuthStore.getState();
      const userName =
        currentUserProfile?.username ||
        currentUserProfile?.display_name ||
        (currentUser as any)?.user_metadata?.username ||
        currentUser?.email?.split('@')[0] ||
        'Utilisateur';
      void voiceClipEngine.startSessionRecording({
        channelId: connectedVoiceChannelId,
        serverId: targetServerId,
        userName,
      });
    }
  };
    const getShareStatusMeta = () => {
    if (!isScreenSharing) return null;

    const sourceType = activeShareSource?.type;
    const sourceName = activeShareSource?.name?.trim();

    const cleanName =
      sourceName && sourceName !== 'Entire Screen' && sourceName !== 'Screen 1'
        ? sourceName
        : null;

    const isWindowShare = isElectron && sourceType === 'window';
    const isScreenShare = (isElectron && sourceType === 'screen') || (!isElectron && !activeShareSource);

    let title = t('voice.shareActive');
    let subtitle = t('voice.shareRunning');

    if (isWindowShare) {
      title = cleanName ? cleanName : t('voice.sharedWindow');
      if (loopbackStatus === 'process_running') {
        subtitle = t('voice.appAudioRunning');
      } else if (loopbackStatus === 'launching') {
        subtitle = t('voice.appAudioStarting');
      } else if (loopbackStatus === 'error') {
        subtitle = loopbackError || t('voice.appAudioUnavailable');
      } else {
        subtitle = t('voice.windowShareActive');
      }
    } else if (isScreenShare) {
      title = cleanName ? cleanName : t('voice.sharedScreen');
      subtitle = t('voice.screenShareActive');
    } else {
      title = cleanName ? cleanName : t('voice.shareActive');
      subtitle = t('voice.shareRunning');
    }

    if (!isElectron && supportsDisplayMedia) {
      subtitle = t('voice.browserShareActive');
    }

    return {
      title,
      subtitle,
      badge: isWindowShare
        ? t('voice.window')
        : isScreenShare
          ? t('voice.screen')
          : t('voice.live'),
      hasError: loopbackStatus === 'error',
      hasAudio:
        isWindowShare
          ? loopbackStatus === 'process_running'
          : true,
    };
  };

  const shareStatusMeta = getShareStatusMeta();

  const getNetworkMeta = () => {
    const { pingMs, packetLossPct, quality } = voiceNetworkStats;

    const isLost = quality === 'lost';
    const isPoor =
      quality === 'poor' ||
      (pingMs !== null && pingMs >= 180) ||
      (packetLossPct !== null && packetLossPct >= 5);
    const isMedium =
      !isLost &&
      !isPoor &&
      ((quality === 'good' && pingMs !== null && pingMs >= 90) ||
        (quality === 'unknown' && pingMs !== null && pingMs >= 90) ||
        (packetLossPct !== null && packetLossPct >= 1.5));

    if (isLost) {
      return {
        colorClass: 'text-red-500',
        dotClass: 'bg-red-500',
        Icon: SignalZero,
        label: t('voice.networkLost', 'Connexion perdue'),
      };
    }
    if (isPoor) {
      return {
        colorClass: 'text-red-400',
        dotClass: 'bg-red-400',
        Icon: SignalLow,
        label: t('voice.networkPoor', 'Qualité faible'),
      };
    }
    if (isMedium) {
      return {
        colorClass: 'text-amber-400',
        dotClass: 'bg-amber-400',
        Icon: SignalMedium,
        label: t('voice.networkMedium', 'Qualité moyenne'),
      };
    }
    if (quality === 'good') {
      return {
        colorClass: 'text-emerald-400',
        dotClass: 'bg-emerald-400',
        Icon: SignalHigh,
        label: t('voice.networkGood', 'Bonne qualité'),
      };
    }
    if (quality === 'excellent') {
      return {
        colorClass: 'text-emerald-500',
        dotClass: 'bg-emerald-500',
        Icon: SignalHigh,
        label: t('voice.networkExcellent', 'Excellente'),
      };
    }
    if (pingMs !== null) {
      return {
        colorClass: 'text-emerald-500',
        dotClass: 'bg-emerald-500',
        Icon: SignalHigh,
        label: t('voice.networkGood', 'Bonne qualité'),
      };
    }
    return {
      colorClass: 'text-emerald-500',
      dotClass: 'bg-zinc-400',
      Icon: SignalHigh,
      label: t('voice.networkMeasuring', 'Mesure en cours...'),
    };
  };

  const networkMeta = getNetworkMeta();
  const NetworkIcon = networkMeta.Icon;

  return (
    <div className="bg-zinc-950 border-t border-zinc-800 p-2 flex flex-col gap-2 shrink-0 relative">
      {/* Vidéo cachée keep-alive */}
      <video
        ref={localVideoRef}
        autoPlay playsInline muted
        className="fixed -left-[2000px] -top-[2000px] w-10 h-10 opacity-[0.05] pointer-events-none z-[-1]"
      />

      <div className="hidden md:flex items-center justify-between px-2">
        <div
          className={clsx(
            "relative group/net flex items-center gap-2 min-w-0",
            networkMeta.colorClass,
            canNavigateToChannel && "cursor-pointer"
          )}
          onClick={handlePanelClick}
          title={
            canNavigateToChannel
              ? isCall
                ? t('voice.goToCall', 'Revenir à l’appel')
                : t('voice.goToChannel', 'Aller au salon vocal')
              : undefined
          }
        >
          <NetworkIcon className="w-4 h-4 shrink-0" />
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-bold leading-tight">
              {isCall ? t('voice.inCall', { duration: formatDuration(callDuration) }) : t('voice.voiceConnected')}
            </span>
            <span
              className={clsx(
                "text-[10px] text-zinc-400 truncate max-w-[145px] leading-tight transition-colors",
                canNavigateToChannel && "hover:text-zinc-100 hover:underline underline-offset-2"
              )}
            >
              {displayChannelName}
            </span>
          </div>

          {/* Infobulle réseau LiveKit au survol */}
          <div
            role="tooltip"
            className="pointer-events-none opacity-0 invisible group-hover/net:opacity-100 group-hover/net:visible transition-all duration-150 absolute bottom-full left-0 mb-2 w-52 rounded-lg bg-zinc-900 border border-zinc-700/80 shadow-2xl p-2.5 z-50 text-zinc-100"
          >
            <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-zinc-800">
              <span className="text-[11px] font-semibold text-zinc-300">
                {t('voice.networkStats', 'Connexion vocale')}
              </span>
              <span className={clsx('inline-flex items-center gap-1.5 text-[11px] font-bold', networkMeta.colorClass)}>
                <span className={clsx('w-1.5 h-1.5 rounded-full', networkMeta.dotClass)} />
                {networkMeta.label}
              </span>
            </div>
            <div className="space-y-1 text-[11px]">
              <div className="flex items-center justify-between text-zinc-400">
                <span>{t('voice.latency', 'Latence')}</span>
                <span className="font-mono font-semibold text-zinc-100">
                  {voiceNetworkStats.pingMs !== null ? `${voiceNetworkStats.pingMs} ms` : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between text-zinc-400">
                <span>{t('voice.packetLoss', 'Perte de paquets')}</span>
                <span className="font-mono font-semibold text-zinc-100">
                  {voiceNetworkStats.packetLossPct !== null
                    ? `${voiceNetworkStats.packetLossPct.toFixed(1)} %`
                    : '0.0 %'}
                </span>
              </div>
            </div>
          </div>
        </div>
        <Tooltip content={t('voice.disconnect')} side="top">
          <button onClick={handleDisconnect} className="p-1.5 bg-red-500/10 hover:bg-red-500/20 rounded-md text-red-500 transition-colors">
            <PhoneOff className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

      {/* Bannière d'enregistrement de session actif (visible Web & Electron) */}
      {activeRecording && (
        <div className="px-2">
          <div className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 bg-red-500/15 text-red-300 rounded-md text-xs font-medium border border-red-500/30">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
              <span className="truncate">
                {t('voice.recordingInProgress', {
                  name: activeRecording.userName,
                  defaultValue: 'REC • {{name}}',
                })}
              </span>
            </div>
            <span className="font-mono tabular-nums text-[11px] text-red-200 shrink-0">
              {formatRecDuration(recordingElapsedSec)}
            </span>
          </div>
        </div>
      )}

      {/* Bannière "Stream en pause" — visible seulement sur Electron (fenêtre minimisée) */}
      {isElectron && isScreenSharing && isStreamPaused && (
        <div className="px-2">
          <div className="w-full flex items-center justify-center gap-2 py-1.5 bg-yellow-500/10 text-yellow-400 rounded-md text-xs font-medium border border-yellow-500/20 animate-pulse">
            <PauseCircle className="w-3 h-3" />
            {t('voice.streamPaused')}
          </div>
        </div>
      )}

      {/* Bannière d'avertissement — fenêtre masquée, réduite ou figée */}
      {isElectron && isScreenSharing && !isStreamPaused && activeShareSource?.type === 'window' && isWindowFrozen && (
        <div className="px-2">
          <div className="w-full flex items-center gap-2 px-2.5 py-1.5 bg-amber-500/10 text-amber-300 rounded-md text-xs font-medium border border-amber-500/25">
            <PauseCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="leading-snug">{t('voice.windowHiddenWarning')}</span>
          </div>
        </div>
      )}

      {viewingScreenShares.size > 0 && (
        <div className="px-2">
          <button onClick={stopWatchingAll} className="w-full flex items-center justify-center gap-2 py-1.5 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 rounded-md text-xs font-medium transition-colors border border-indigo-500/20">
            <MonitorOff className="w-3 h-3" />
            {t('voice.leaveStreamCount', { count: viewingScreenShares.size })}
          </button>
        </div>
      )}
	  
	        {isScreenSharing && shareStatusMeta && (
        <div className="px-2">
          <div
            className={clsx(
              'w-full rounded-md border px-3 py-2 text-xs',
              shareStatusMeta.hasError
                ? 'border-red-500/20 bg-red-500/10'
                : 'border-indigo-500/20 bg-indigo-500/10'
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div
                  className={clsx(
                    'font-semibold truncate',
                    shareStatusMeta.hasError ? 'text-red-300' : 'text-indigo-300'
                  )}
                >
                  {shareStatusMeta.title}
                </div>

                <div
                  className={clsx(
                    'truncate mt-0.5',
                    shareStatusMeta.hasError ? 'text-red-200/90' : 'text-zinc-400'
                  )}
                >
                  {shareStatusMeta.subtitle}
                </div>
              </div>

              <div
                className={clsx(
                  'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
                  shareStatusMeta.hasError
                    ? 'bg-red-500/15 text-red-300'
                    : 'bg-indigo-500/15 text-indigo-300'
                )}
              >
                {shareStatusMeta.badge}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 px-1">
        <div className="relative flex-1 hidden md:block">
          <Tooltip content={isScreenSharing ? t('voice.stopSharing') : (isAfk ? t('voice.afkRestricted') : t('voice.shareScreen'))} side="top">
            <button
              onClick={toggleScreenShare}
              disabled={isAfk}
              className={`w-full flex items-center justify-center py-1.5 rounded-md transition-colors ${
                isScreenSharing && isElectron && isStreamPaused
                  ? 'bg-yellow-500/20 text-yellow-400 hover:bg-yellow-500/30'
                  : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100'
              } ${isAfk ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              {isScreenSharing ? (
                isElectron && isStreamPaused ? (
                  <PauseCircle className="w-4 h-4" />
                ) : (
                  <span className="relative inline-flex items-center justify-center w-4 h-4">
                    <MonitorUp className="w-4 h-4" />
                    <svg
                      className="absolute -inset-0.5 w-5 h-5 pointer-events-none"
                      viewBox="0 0 20 20"
                      aria-hidden="true"
                    >
                      <line
                        x1="3"
                        y1="3"
                        x2="17"
                        y2="17"
                        className="stroke-zinc-800"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                      />
                      <line
                        x1="3"
                        y1="3"
                        x2="17"
                        y2="17"
                        className="stroke-red-500"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                )
              ) : (
                <MonitorUp className="w-4 h-4" />
              )}
            </button>
          </Tooltip>
          {isScreenSharing && streamViewers.length > 0 && (
            <Tooltip content={streamViewers.map(v => v.name).join(', ')} side="top">
              <div className="absolute -top-2 -right-2 bg-indigo-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full flex items-center gap-1 shadow-md">
                <Eye className="w-3 h-3" />
                {streamViewers.length}
              </div>
            </Tooltip>
          )}
        </div>

        <button onClick={toggleMute} disabled={isAfk}
          className={`flex-1 md:hidden flex items-center justify-center py-1.5 rounded-md transition-colors ${isVoiceMuted ? 'bg-red-500/20 text-red-500 hover:bg-red-500/30' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100'} ${isDeafened || isAfk ? 'opacity-50 cursor-not-allowed' : ''}`}>
          {isVoiceMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        <button onClick={toggleDeafen} disabled={isAfk}
          className={`flex-1 md:hidden flex items-center justify-center py-1.5 rounded-md transition-colors ${isDeafened ? 'bg-red-500/20 text-red-500 hover:bg-red-500/30' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100'} ${isAfk ? 'opacity-50 cursor-not-allowed' : ''}`}>
          {isDeafened ? <HeadphonesIcon className="w-4 h-4" /> : <Headphones className="w-4 h-4" />}
        </button>

        <button onClick={() => setShowSoundboard(!showSoundboard)}
          className={`flex-1 flex items-center justify-center py-1.5 rounded-md transition-colors ${showSoundboard ? 'bg-zinc-700 text-zinc-100' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100'}`}>
          <Volume2 className="w-4 h-4" />
        </button>

        {isClipsAllowed && (
          <>
            <Tooltip
              content={
                isClipBufferEnabled
                  ? t('clips.clipButtonTooltip', 'Clipper les 2 dernières minutes')
                  : t('clips.bufferDisabledTooltip', 'Tampon audio désactivé dans Paramètres → Clips')
              }
              side="top"
            >
              <button
                type="button"
                onClick={handleCaptureAudioClip}
                disabled={!isClipBufferEnabled}
                className={clsx(
                  'hidden md:flex flex-1 items-center justify-center py-1.5 rounded-md transition-colors',
                  isClipBufferEnabled
                    ? 'bg-zinc-800 text-indigo-300 hover:bg-indigo-500/20 hover:text-indigo-200'
                    : 'bg-zinc-800/50 text-zinc-500 opacity-50 cursor-not-allowed'
                )}
              >
                <Scissors className="w-4 h-4" />
              </button>
            </Tooltip>

            <Tooltip
              content={
                isRecordingOwner
                  ? t('clips.stopRecordingTooltip', 'Arrêter l’enregistrement de la session')
                  : isRecordingByOther
                    ? t('clips.alreadyRecording', {
                        name: activeRecording?.userName || '...',
                        defaultValue: '{{name}} enregistre déjà ce salon vocal.',
                      })
                    : t('clips.startRecordingTooltip', 'Enregistrer la session (max 1 h)')
              }
              side="top"
            >
              <button
                type="button"
                onClick={handleToggleSessionRecording}
                disabled={isRecordingByOther}
                className={clsx(
                  'hidden md:flex flex-1 items-center justify-center py-1.5 rounded-md transition-colors',
                  isRecordingOwner
                    ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 border border-red-500/40 animate-pulse'
                    : isRecordingByOther
                      ? 'bg-zinc-800/50 text-zinc-500 opacity-50 cursor-not-allowed'
                      : 'bg-zinc-800 text-zinc-300 hover:bg-red-500/15 hover:text-red-300'
                )}
              >
                {isRecordingOwner ? <Square className="w-3.5 h-3.5 fill-current" /> : <Disc className="w-4 h-4" />}
              </button>
            </Tooltip>
          </>
        )}

        <button onClick={handleDisconnect}
          className="flex-1 md:hidden flex items-center justify-center py-1.5 bg-red-500/10 hover:bg-red-500/20 rounded-md text-red-500 transition-colors">
          <PhoneOff className="w-4 h-4" />
        </button>
      </div>

      <SoundboardPicker isOpen={showSoundboard} onClose={() => setShowSoundboard(false)} channelId={connectedVoiceChannelId} serverId={selectedServerId} />

      {/* Menu qualité — visible uniquement si pas encore en train de partager */}
      {showQualityMenu && !isScreenSharing && (
        <div className="absolute bottom-full left-2 mb-2 w-56 bg-zinc-800 border border-zinc-700 rounded-md shadow-lg overflow-hidden z-50 hidden md:block">
          <div className="px-3 py-2 border-b border-zinc-700 bg-zinc-900/50 flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-zinc-400" />
            <span className="text-xs font-medium text-zinc-300">{t('voice.qualityTitle')}</span>
          </div>
          {/* Note audio — uniquement sur navigateur web */}
          {!isElectron && (
            <div className="px-3 py-2 text-[10px] text-zinc-500 border-b border-zinc-700 leading-tight">
              <span className="block text-yellow-500/80">
                {t('voice.browserWarning')}
              </span>
            </div>
          )}
          <button onClick={() => startScreenShareFlow({ width: 1280, height: 720, frameRate: 30 })} className="w-full text-left px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 transition-colors">{t('voice.standard')}</button>
          <button onClick={() => startScreenShareFlow({ width: 1920, height: 1080, frameRate: 60 })} className="w-full text-left px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 transition-colors">{t('voice.high')}</button>
          <button onClick={() => startScreenShareFlow({ width: 2560, height: 1440, frameRate: 60 })} className="w-full text-left px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 transition-colors">{t('voice.ultra')}</button>
        </div>
      )}

      {/* Picker Electron — écrans ET fenêtres d'applications */}
      <ScreenSharePickerModal
	    isOpen={showPicker}
	    onClose={() => setShowPicker(false)}
	    onSelect={(source) => handleScreenShare(pendingQuality, source)}
	  />
    </div>
  );
}
