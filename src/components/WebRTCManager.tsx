import { useEffect, useRef, useState } from 'react';
import { supabase, getFreshAccessToken } from '../supabase';
import { useAuthStore } from '../store/authStore';
import { useAppStore, resolveClipsEnabled, type VoiceNetworkQuality } from '../store/appStore';
import { useInstanceStore } from '../store/instanceStore';
import { playConnectSound, playDisconnectSound, playScreenShareStartSound, playMuteSound, playUnmuteSound, playDeafenSound, playUndeafenSound } from '../lib/sounds';
import socket from '../lib/socket';
import { Room, RoomEvent, Participant, RemoteTrackPublication, RemoteTrack, Track, LocalTrack, LocalVideoTrack, LocalAudioTrack, ConnectionQuality } from 'livekit-client';
import { createNoiseFilterPipeline, NoiseFilterPipeline } from '../lib/audio/noiseFilter';
import { createVoiceActivityMeter } from '../lib/audio/voiceActivity';
import { voiceClipEngine } from '../lib/audio/voiceClipEngine';


import { RemoteAudioTrack } from 'livekit-client';

function AudioPlayer({ userId, track }: { userId: string; track: RemoteAudioTrack | null }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const { isDeafened, voiceSettings, voiceVolume, isVoiceVolumeMuted, peerVolumes } = useAppStore();
  const userPeerVolume = peerVolumes[userId] ?? 1.0;
  const keybinds = useAppStore(state => state.keybinds);

  // Utilize LiveKit's built-in track attaching (safely handles Web Audio and autoplay policies)
	useEffect(() => {
	  const el = audioRef.current;
	  if (!el || !track) return;
	  
	  console.warn('[AP 5] AudioPlayer mount | userId:', userId);
	  track.attach(el);

	  el.play()
		.then(() => {
		  console.warn('[AP 6] playback started | userId:', userId);
		})
		.catch((e) => {
		  console.error('[AP 6x] playback failed | userId:', userId, e);
		});
	  
	  return () => {
		console.warn('[AP 5b] AudioPlayer unmount | userId:', userId);
		track.detach(el);
		el.pause();
		el.srcObject = null;
	  };
	}, [track, userId]);

  // Volume global (0.0 - 1.0)
  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = Math.max(0, Math.min(1.0, voiceVolume));
  }, [voiceVolume]);

  // Volume individuel — clampé à 1.0, pas de boost Web Audio
  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = Math.max(0, Math.min(1.0, voiceVolume * userPeerVolume));
  }, [userPeerVolume, voiceVolume, userId]);

  // Mute / deafen
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = isDeafened || isVoiceVolumeMuted;
  }, [isDeafened, isVoiceVolumeMuted]);

  // Sortie audio (sinkId)
  useEffect(() => {
    if (!audioRef.current) return;
    const speakerId = voiceSettings.selectedSpeakerId || '';
    if (typeof (audioRef.current as any).setSinkId === 'function') {
      (audioRef.current as any).setSinkId(speakerId)
        .then(() => {
          console.log(`[AudioPlayer] 🔊 Output sink set to "${speakerId || 'default'}" for remote user: ${userId}`);
        })
        .catch((e: any) => {
          console.error('[AudioPlayer] Error setting output device (setSinkId)', e);
        });
    }
  }, [voiceSettings.selectedSpeakerId, userId]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}


export default function WebRTCManager() {
  const { getCurrentInstance } = useInstanceStore();
  const { user: currentUser } = useAuthStore();
  const {
	  connectedVoiceChannelId,
	  isVoiceMuted,
	  setIsVoiceMuted,
	  isDeafened,
	  setIsDeafened,
	  voiceSettings,
	  isPTTActive,
	  setConnectedVoiceChannelId,
	  isScreenSharing,
	  isLocalStreamPaused,
	  setIsScreenSharing,
	  screenShareQuality,
	  localScreenShareStream,
	  setLocalScreenShareStream,
	  setRemoteScreenShares,	  
	  viewingScreenShares,
	  setViewingScreenShares,
	  setActiveStreamFocus,
	  syncVoiceParticipantsWithLiveKit,
	  activeShareSource,
	  screenShareHasAudio,
	  setRemoteScreenShareAudioTracks,
	  keybinds,
	} = useAppStore();

  const roomRef = useRef<Room | null>(null);
  const [connectedRoom, setConnectedRoom] = useState<Room | null>(null);
  const silentAudioRef = useRef<HTMLAudioElement | null>(null);

  // Refs pour les tracks publiées — vidéo ET audio du screen share
  const publishedScreenTrackRef = useRef<LocalVideoTrack | null>(null);
  const publishedScreenAudioTrackRef = useRef<LocalAudioTrack | null>(null);
  const screenShareOpQueueRef = useRef<Promise<void>>(Promise.resolve());
  const isElectron = navigator.userAgent.toLowerCase().includes('electron');

  const noiseGateCtxRef = useRef<AudioContext | null>(null);
  const rawMicStreamRef = useRef<MediaStream | null>(null);
  const noiseFilterPipelineRef = useRef<NoiseFilterPipeline | null>(null);
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const analysisTimerRef = useRef<number | null>(null);
  const smoothedLevelRef = useRef(0);
  const lastTriggeredRef = useRef(0);
  const mutedSpeechAccumMsRef = useRef(0);
  const lastMutedFrameTimeRef = useRef(0);
  const lastMutedAlertShownAtRef = useRef(0);

  const isSwitchingMicRef = useRef(false);
  const activeMicConfigRef = useRef<{
    deviceId?: string;
    echoCancellation?: boolean;
    noiseSuppression?: boolean;
    autoGainControl?: boolean;
  }>({
    deviceId: voiceSettings.selectedMicrophoneId,
    echoCancellation: voiceSettings.echoCancellation,
    noiseSuppression: voiceSettings.noiseSuppression,
    autoGainControl: voiceSettings.autoGainControl,
  });

  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  const stopLocalSpeakingAnalysis = () => {
    if (analysisTimerRef.current !== null) {
      window.clearInterval(analysisTimerRef.current);
      analysisTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopLocalSpeakingAnalysis();
    };
  }, []);

  const startLocalSpeakingAnalysis = () => {
    stopLocalSpeakingAnalysis();
    if (!localAnalyserRef.current || !currentUser?.id) return;

    const analyser = localAnalyserRef.current;
    const meter = createVoiceActivityMeter(analyser);

    smoothedLevelRef.current = 0;
    lastTriggeredRef.current = 0;

    const checkVolume = () => {
      const activeAnalyser = localAnalyserRef.current;
      if (!activeAnalyser) return;

      const ctx = activeAnalyser.context as AudioContext | undefined;
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const appState = useAppStore.getState();
      if (!appState.connectedVoiceChannelId) {
        appState.setUserSpeaking(currentUser.id, false);
        return;
      }

      const isPttBlocking =
        appState.voiceSettings.inputMode === 'push_to_talk' &&
        !!appState.keybinds?.pushToTalk &&
        !appState.isPTTActive;
      const isMicBlocked = appState.isVoiceMuted || appState.isDeafened || isPttBlocking;

      const currentLevel = meter.sample();
      const SPEAKING_THRESHOLD = 20;

      // Fast attack (0.6) so words light up immediately, smoother release (0.25)
      const alpha = currentLevel > smoothedLevelRef.current ? 0.6 : 0.25;
      smoothedLevelRef.current =
        currentLevel * alpha + smoothedLevelRef.current * (1 - alpha);

      if (isMicBlocked) {
        appState.setUserSpeaking(currentUser.id, false);
        lastTriggeredRef.current = 0;

        // Alerte "Micro coupé" : détecter une parole soutenue uniquement si micro coupé manuellement (et non sourdine)
        if (
          appState.isVoiceMuted &&
          !appState.isDeafened &&
          appState.voiceSettings.mutedMicAlertEnabled !== false
        ) {
          const alertThreshold = Math.max(SPEAKING_THRESHOLD, 22);
          const now = Date.now();
          const dt =
            lastMutedFrameTimeRef.current > 0
              ? Math.min(now - lastMutedFrameTimeRef.current, 100)
              : 50;
          lastMutedFrameTimeRef.current = now;

          if (smoothedLevelRef.current > alertThreshold) {
            mutedSpeechAccumMsRef.current = Math.min(
              1000,
              mutedSpeechAccumMsRef.current + dt
            );
          } else {
            mutedSpeechAccumMsRef.current = Math.max(
              0,
              mutedSpeechAccumMsRef.current - dt * 0.8
            );
          }

          const COOLDOWN_MS = 25000;
          if (
            mutedSpeechAccumMsRef.current >= 550 &&
            !appState.isMutedMicAlertVisible &&
            now - lastMutedAlertShownAtRef.current > COOLDOWN_MS
          ) {
            mutedSpeechAccumMsRef.current = 0;
            lastMutedAlertShownAtRef.current = now;
            appState.setIsMutedMicAlertVisible(true);
          }
        } else {
          mutedSpeechAccumMsRef.current = 0;
          lastMutedFrameTimeRef.current = 0;
        }

        return;
      }

      // Micro actif : réinitialiser les accumulateurs d'alerte micro coupé
      mutedSpeechAccumMsRef.current = 0;
      lastMutedFrameTimeRef.current = 0;
      lastMutedAlertShownAtRef.current = 0;

      const isCurrentlyTriggered = smoothedLevelRef.current > SPEAKING_THRESHOLD;
      const now = Date.now();

      if (isCurrentlyTriggered) {
        lastTriggeredRef.current = now;
      }

      // Hangover logic: stay "speaking" for 400ms after the last trigger to avoid chopping syllables
      const isSpeaking = isCurrentlyTriggered || (now - lastTriggeredRef.current < 400);
      appState.setUserSpeaking(currentUser.id, isSpeaking);
    };

    checkVolume();
    // 50ms fixed interval keeps running reliably even when minimized/hidden in Windows tray
    analysisTimerRef.current = window.setInterval(checkVolume, 50);
  };

  const setupLocalAnalyser = async (pipelineOrStream: NoiseFilterPipeline | MediaStream) => {
    stopLocalSpeakingAnalysis();

    const isPipeline =
      pipelineOrStream &&
      typeof (pipelineOrStream as NoiseFilterPipeline).monitorAnalyser !== 'undefined';

    let ctx: AudioContext;
    let analyser: AnalyserNode;

    if (isPipeline) {
      const pipeline = pipelineOrStream as NoiseFilterPipeline;
      if (noiseGateCtxRef.current && noiseGateCtxRef.current.state !== 'closed') {
        noiseGateCtxRef.current.close().catch(() => {});
        noiseGateCtxRef.current = null;
      }
      ctx = pipeline.audioContext;
      analyser = pipeline.monitorAnalyser;
    } else {
      if (!noiseGateCtxRef.current || noiseGateCtxRef.current.state === 'closed') {
        noiseGateCtxRef.current = new AudioContext();
      }
      ctx = noiseGateCtxRef.current;
      const source = ctx.createMediaStreamSource(pipelineOrStream as MediaStream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
    }

    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    // ✅ Écouter les suspensions futures pour rattraper sans bloquer le micro ou la détection
    ctx.onstatechange = () => {
      const s = useAppStore.getState();
      const shouldKeepActive =
        !!s.connectedVoiceChannelId &&
        !s.isDeafened &&
        (!s.isVoiceMuted || s.voiceSettings.mutedMicAlertEnabled !== false);
      if (ctx.state === 'suspended' && shouldKeepActive) {
        console.warn('[WebRTC] AudioContext suspendu de façon inattendue, resume...');
        ctx.resume().catch(() => {});
      }
    };

    console.warn('[CTX] AudioContext state:', ctx.state);

    localAnalyserRef.current = analyser;
    startLocalSpeakingAnalysis();
  };

  const prevVoiceParticipantsRef = useRef<any[]>([]);
  const prevVoiceChannelRef = useRef<string | null>(null);
  const voiceParticipantsMap = useAppStore(state => state.voiceParticipants);
  const voiceParticipants = voiceParticipantsMap[connectedVoiceChannelId || ''] || [];
  const serverDataCache = useAppStore(state => state.serverDataCache);
  const serverChannels = useAppStore(state => state.serverChannels);
  const connectedVoiceServerId = useAppStore(state => state.connectedVoiceServerId);

  const [remoteTracks, setRemoteTracks] = useState<Map<string, RemoteAudioTrack>>(new Map());


  // ─── Broadcast sounds join/leave/screenshare ───────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser) {
      prevVoiceParticipantsRef.current = [];
      prevVoiceChannelRef.current = null;
      return;
    }
    const currentParticipants = voiceParticipants;
    const prevParticipants = prevVoiceParticipantsRef.current;
    if (prevVoiceChannelRef.current === connectedVoiceChannelId && prevParticipants.length > 0) {
      const currentUids = new Set(currentParticipants.map(p => p.id));
      const prevUids = new Set(prevParticipants.map(p => p.id));
      let joined = false, left = false, startedStream = false;
      currentParticipants.forEach(p => { if (!prevUids.has(p.id) && p.id !== currentUser.id) joined = true; });
      prevParticipants.forEach(p => { if (!currentUids.has(p.id) && p.id !== currentUser.id) left = true; });
      currentParticipants.forEach(curr => {
        const prev = prevParticipants.find(p => p.id === curr.id);
        if (prev && curr.id !== currentUser.id && curr.isStreaming && !prev.isStreaming) startedStream = true;
      });
      if (joined) playConnectSound();
      if (left && !joined) playDisconnectSound();
      if (startedStream) playScreenShareStartSound();
    }
    prevVoiceParticipantsRef.current = currentParticipants;
    prevVoiceChannelRef.current = connectedVoiceChannelId;
  }, [voiceParticipants, connectedVoiceChannelId, currentUser]);


  // ─── Force move / force mute ───────────────────────────────────────────────
  useEffect(() => {
    const handleForceMove = async (data: { channelId: string | null, serverId?: string | null }) => {
      if (data.channelId) {
        try {
          if (data.serverId) { setConnectedVoiceChannelId(data.channelId, data.serverId); }
          else {
            const state = useAppStore.getState();
            let resolvedServerId: string | null | undefined = null;
            for (const entry of Object.values(state.serverDataCache) as any[]) {
              const found = entry?.channels?.find((c: any) => c.id === data.channelId);
              if (found?.server_id) {
                resolvedServerId = found.server_id;
                break;
              }
            }
            if (!resolvedServerId) {
              for (const [sid, chs] of Object.entries(state.serverChannels) as [string, any[]][]) {
                if ((chs || []).some((c: any) => c.id === data.channelId)) {
                  resolvedServerId = sid;
                  break;
                }
              }
            }
            if (resolvedServerId) {
              setConnectedVoiceChannelId(data.channelId, resolvedServerId);
            } else {
              const { data: channel } = await supabase.from('channels').select('server_id').eq('id', data.channelId).maybeSingle();
              setConnectedVoiceChannelId(data.channelId, channel?.server_id);
            }
          }
        } catch (e) { setConnectedVoiceChannelId(data.channelId); }
      } else { setConnectedVoiceChannelId(null); }
    };
    const handleForceMute = (data: { mute: boolean }) => {
      const state = useAppStore.getState();
      const nextMuted = Boolean(data.mute);
      if (nextMuted && !state.isVoiceMuted) {
        playMuteSound();
        setIsVoiceMuted(true);
      } else if (!nextMuted && state.isVoiceMuted) {
        playUnmuteSound();
        setIsVoiceMuted(false);
      }
      if (state.connectedVoiceChannelId && currentUser) {
        socket.emit('voice-state-update', {
          channelId: state.connectedVoiceChannelId,
          userId: currentUser.id,
          updates: { isMuted: nextMuted, isDeafened: state.isDeafened },
        });
      }
    };
    socket.on('force-move', handleForceMove);
    socket.on('force-mute', handleForceMute);
    return () => { socket.off('force-move', handleForceMove); socket.off('force-mute', handleForceMute); };
  }, [setConnectedVoiceChannelId, setIsVoiceMuted, currentUser]);


	// ─── LiveKit <-> UI Sync ───────────────────────────────────────────────────
	// LiveKit = source de vérité pour la présence ET l'état micro réel.
	useEffect(() => {
	  if (!connectedVoiceChannelId || !connectedRoom || !currentUser) return;

	  const room = connectedRoom;

	  const syncPresenceOnly = () => {
		if (room.state !== 'connected' || !connectedVoiceChannelId) return;

		const identities = Array.from(
		  new Set([
			currentUser.id,
			...Array.from(room.remoteParticipants.values())
			  .map(p => p.identity)
			  .filter((id): id is string => !!id && !id.endsWith('-appaudio'))
		  ])
		);

		syncVoiceParticipantsWithLiveKit(connectedVoiceChannelId, identities);
	  };

	  const syncMuteStateFromLiveKit = () => {
		if (room.state !== 'connected' || !connectedVoiceChannelId) return;

		socket.emit('voice-state-update', {
		  channelId: connectedVoiceChannelId,
		  userId: currentUser.id,
		  updates: {
			isMuted: useAppStore.getState().isVoiceMuted,
			isDeafened: useAppStore.getState().isDeafened,
		  },
		});
	  };

	  const syncFull = () => {
		syncPresenceOnly();
		syncMuteStateFromLiveKit();
	  };

	  room.on(RoomEvent.ParticipantConnected, syncFull);
	  room.on(RoomEvent.ParticipantDisconnected, syncPresenceOnly);
	  room.on(RoomEvent.Connected, syncFull);
	  room.on(RoomEvent.Reconnected, syncFull);

	  syncFull();

	  const interval = setInterval(syncPresenceOnly, 15000);

	  return () => {
		room.off(RoomEvent.ParticipantConnected, syncFull);
		room.off(RoomEvent.ParticipantDisconnected, syncPresenceOnly);
		room.off(RoomEvent.Connected, syncFull);
		room.off(RoomEvent.Reconnected, syncFull);
		clearInterval(interval);
	  };
	}, [connectedRoom, connectedVoiceChannelId, syncVoiceParticipantsWithLiveKit, currentUser]);


  // ─── Mute local mic ────────────────────────────────────────────────────────   
	// Mute local mic — version instrumentée + gestion PTT sans touche
	useEffect(() => {
	  console.warn(
		'[WebRTC] 🟡 MUTE EFFECT triggered — isVoiceMuted:',
		isVoiceMuted,
		'| isDeafened:',
		isDeafened,
		'| isElectron:',
		isElectron,
	  );

	  const run = async () => {
		if (connectedVoiceChannelId && currentUser) {
		  socket.emit('voice-state-update', {
			channelId: connectedVoiceChannelId,
			userId: currentUser.id,
			updates: {
			  isMuted: isVoiceMuted,
			  isDeafened,
			  clipsOptOut: Boolean(voiceSettings.clipsOptOut),
			},
		  });
		}

		const room = connectedRoom || roomRef.current;
		const lp = room?.localParticipant;

		console.warn(
		  '[WebRTC] 🔍 run() — roomRef:',
		  !!room,
		  '| localParticipant:',
		  !!lp,
		  '| isElectron:',
		  isElectron,
		);

		if (!room || !lp || room.state !== 'connected') return;

		// Si le mode est PTT mais qu'il n'y a pas de touche configurée,
		// on se comporte comme en voice_activity (toujours ON côté LiveKit).
		const hasPttKey = !!keybinds?.pushToTalk;

		const micShouldBeEnabled =
		  !isVoiceMuted &&
		  !isDeafened &&
		  (
			voiceSettings.inputMode !== 'push_to_talk' || !hasPttKey
			  ? true
			  : isPTTActive
		  );

		const beforePub = lp.getTrackPublication(Track.Source.Microphone) as any;
		const beforeTrack = beforePub?.track as LocalAudioTrack | undefined;

		if (beforeTrack) {
		  try {
			if (micShouldBeEnabled) {
			  await beforeTrack.unmute();
			} else {
			  await beforeTrack.mute();
			}
		  } catch (e) {
			console.error('[WebRTC] localAudioTrack mute/unmute failed:', e);
		  }
		}
	  };

	  run();
	}, [
	  connectedRoom,
	  isVoiceMuted,
	  isDeafened,
	  isPTTActive,
	  voiceSettings.inputMode,
	  keybinds.pushToTalk,          // ⬅️ important
	  connectedVoiceChannelId,
	  currentUser,
	]);


  // ─── AFK ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId) return;
    const checkChannelAfk = async () => {
      const state = useAppStore.getState();
      let channelName: string | undefined;
      for (const entry of Object.values(state.serverDataCache) as any[]) {
        const found = entry?.channels?.find((c: any) => c.id === connectedVoiceChannelId);
        if (found?.name) {
          channelName = found.name;
          break;
        }
      }
      if (!channelName) {
        for (const chs of Object.values(state.serverChannels) as any[][]) {
          const found = (chs || []).find((c: any) => c.id === connectedVoiceChannelId);
          if (found?.name) {
            channelName = found.name;
            break;
          }
        }
      }
      if (!channelName) {
        const { data: channel } = await supabase.from('channels').select('name').eq('id', connectedVoiceChannelId).maybeSingle();
        channelName = channel?.name;
      }
      if (channelName?.endsWith(' [AFK]')) {
        if (!isVoiceMuted) setIsVoiceMuted(true);
        if (!isDeafened) setIsDeafened(true);
      }
    };
    checkChannelAfk();
  }, [connectedVoiceChannelId, isVoiceMuted, isDeafened, setIsVoiceMuted, setIsDeafened]);


  // ─── Dynamic toggle of RNNoise AI Noise Filter ─────────────────────────────
  useEffect(() => {
    if (noiseFilterPipelineRef.current) {
      noiseFilterPipelineRef.current.setEnabled(voiceSettings.rnnoiseEnabled !== false);
    }
  }, [voiceSettings.rnnoiseEnabled]);

  // ─── Sync clipsOptOut flag to voice room participants ──────────────────────
  useEffect(() => {
    if (connectedVoiceChannelId && currentUser) {
      socket.emit('voice-state-update', {
        channelId: connectedVoiceChannelId,
        userId: currentUser.id,
        updates: { clipsOptOut: Boolean(voiceSettings.clipsOptOut) },
      });
    }
  }, [voiceSettings.clipsOptOut, connectedVoiceChannelId, currentUser]);

  // ─── Dynamic update of Microphone Input Gain ───────────────────────────────
  useEffect(() => {
    if (noiseFilterPipelineRef.current) {
      noiseFilterPipelineRef.current.setGain(voiceSettings.micGain ?? 100);
    }
  }, [voiceSettings.micGain]);

  // ─── Hot-swap microphone & audio constraints in active room ────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !roomRef.current || !currentUser) {
      activeMicConfigRef.current = {
        deviceId: voiceSettings.selectedMicrophoneId,
        echoCancellation: voiceSettings.echoCancellation,
        noiseSuppression: voiceSettings.noiseSuppression,
        autoGainControl: voiceSettings.autoGainControl,
      };
      return;
    }

    const prevConfig = activeMicConfigRef.current;
    const hasChanged =
      prevConfig.deviceId !== voiceSettings.selectedMicrophoneId ||
      prevConfig.echoCancellation !== voiceSettings.echoCancellation ||
      prevConfig.noiseSuppression !== voiceSettings.noiseSuppression ||
      prevConfig.autoGainControl !== voiceSettings.autoGainControl;

    if (!hasChanged) return;

    activeMicConfigRef.current = {
      deviceId: voiceSettings.selectedMicrophoneId,
      echoCancellation: voiceSettings.echoCancellation,
      noiseSuppression: voiceSettings.noiseSuppression,
      autoGainControl: voiceSettings.autoGainControl,
    };

    const switchMic = async () => {
      if (isSwitchingMicRef.current) return;
      isSwitchingMicRef.current = true;
      console.log('[WebRTC] 🎙️ Hot-swapping microphone device to:', voiceSettings.selectedMicrophoneId || 'Default');

      try {
        let newStream: MediaStream | null = null;
        try {
          newStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: voiceSettings.echoCancellation ?? true,
              noiseSuppression: voiceSettings.noiseSuppression ?? true,
              autoGainControl: voiceSettings.autoGainControl ?? true,
              ...(voiceSettings.selectedMicrophoneId ? { deviceId: { exact: voiceSettings.selectedMicrophoneId } } : {})
            }
          });
        } catch (err: any) {
          console.warn('[WebRTC] Failed to capture selected microphone with exact constraint, falling back to soft constraint:', err);
          try {
            newStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: voiceSettings.echoCancellation ?? true,
                noiseSuppression: voiceSettings.noiseSuppression ?? true,
                autoGainControl: voiceSettings.autoGainControl ?? true,
                ...(voiceSettings.selectedMicrophoneId ? { deviceId: voiceSettings.selectedMicrophoneId } : {})
              }
            });
          } catch (softErr) {
            console.warn('[WebRTC] Failed with soft constraint, falling back to default device:', softErr);
            try {
              newStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: voiceSettings.echoCancellation ?? true,
                  noiseSuppression: voiceSettings.noiseSuppression ?? true,
                  autoGainControl: voiceSettings.autoGainControl ?? true,
                }
              });
            } catch (fatalErr) {
              console.error('[WebRTC] Could not capture any microphone stream:', fatalErr);
              isSwitchingMicRef.current = false;
              return;
            }
          }
        }

        if (!newStream) {
          isSwitchingMicRef.current = false;
          return;
        }

        const newAudioTrack = newStream.getAudioTracks()[0];
        if (!newAudioTrack) {
          newStream.getTracks().forEach(t => t.stop());
          isSwitchingMicRef.current = false;
          return;
        }

        const room = roomRef.current;
        if (!room) {
          newStream.getTracks().forEach(t => t.stop());
          isSwitchingMicRef.current = false;
          return;
        }

        // 1. Configurer le pipeline de réduction de bruit RNNoise (48kHz)
        if (noiseFilterPipelineRef.current) {
          noiseFilterPipelineRef.current.destroy();
          noiseFilterPipelineRef.current = null;
        }

        const rnnoiseEnabled = voiceSettings.rnnoiseEnabled !== false;
        const pipeline = await createNoiseFilterPipeline(
          newStream,
          rnnoiseEnabled,
          useAppStore.getState().voiceSettings.micGain ?? 100
        );
        noiseFilterPipelineRef.current = pipeline;
        voiceClipEngine.syncLocalStream(pipeline.outputStream);
        const audioTrackToPublish = pipeline.outputTrack;

        const lp = room.localParticipant;
        const micPub = lp?.getTrackPublication(Track.Source.Microphone);
        const currentLocalTrack = micPub?.track as LocalAudioTrack | undefined;

        // 2. Remplacer la piste LiveKit à chaud
        if (currentLocalTrack && typeof currentLocalTrack.replaceTrack === 'function') {
          try {
            await currentLocalTrack.replaceTrack(audioTrackToPublish);
            console.log('[WebRTC] ✅ Microphone track successfully hot-swapped on LiveKit via replaceTrack');
          } catch (repErr) {
            console.warn('[WebRTC] replaceTrack failed, attempting unpublish & republish:', repErr);
            try {
              await lp.unpublishTrack(currentLocalTrack);
              const newLocalTrack = new LocalAudioTrack(audioTrackToPublish);
              const isMuted = useAppStore.getState().isVoiceMuted || useAppStore.getState().isDeafened;
              if (isMuted) {
                await newLocalTrack.mute();
              }
              await lp.publishTrack(newLocalTrack, {
                source: Track.Source.Microphone,
                red: true,
                dtx: true,
              });
            } catch (pubErr) {
              console.error('[WebRTC] Failed to republish new microphone track:', pubErr);
            }
          }
        } else if (lp) {
          try {
            const newLocalTrack = new LocalAudioTrack(audioTrackToPublish);
            const isMuted = useAppStore.getState().isVoiceMuted || useAppStore.getState().isDeafened;
            if (isMuted) {
              await newLocalTrack.mute();
            }
            await lp.publishTrack(newLocalTrack, {
              source: Track.Source.Microphone,
              red: true,
              dtx: true,
            });
          } catch (pubErr) {
            console.error('[WebRTC] Failed to publish new microphone track:', pubErr);
          }
        }

        // 3. Réattacher l'analyseur audio local avec le flux filtré intégré
        const oldStream = rawMicStreamRef.current;
        rawMicStreamRef.current = newStream;

        try {
          await setupLocalAnalyser(pipeline);
        } catch (analyserErr) {
          console.warn('[WebRTC] Error updating local analyser on mic switch:', analyserErr);
        }

        // 3. Arrêter proprement l'ancien stream
        if (oldStream && oldStream !== newStream) {
          oldStream.getTracks().forEach(t => t.stop());
        }
      } catch (err) {
        console.error('[WebRTC] Unexpected error during microphone hot-swap:', err);
      } finally {
        isSwitchingMicRef.current = false;
      }
    };

    const timeout = setTimeout(switchMic, 150);
    return () => clearTimeout(timeout);
  }, [
    voiceSettings.selectedMicrophoneId,
    voiceSettings.echoCancellation,
    voiceSettings.noiseSuppression,
    voiceSettings.autoGainControl,
    connectedVoiceChannelId,
    currentUser,
  ]);


  // ─── Hot-swap speaker output device on LiveKit Room ────────────────────────
  useEffect(() => {
    const speakerId = voiceSettings.selectedSpeakerId || 'default';
    console.log(`[WebRTC] 🔊 Switching speaker output to: ${speakerId}`);
    if (roomRef.current && typeof roomRef.current.switchActiveDevice === 'function') {
      roomRef.current.switchActiveDevice('audiooutput', speakerId)
        .then(() => {
          console.log(`[WebRTC] ✅ LiveKit room audio output switched to: ${speakerId}`);
        })
        .catch((e: any) => {
          console.warn('[WebRTC] Room switchActiveDevice audiooutput error:', e);
        });
    }
  }, [voiceSettings.selectedSpeakerId]);


  // Screen share publish vidéo / audio (file séquentielle pour éviter toute course unpublish/publish)
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser || !connectedRoom || connectedRoom.state !== 'connected') return;

    let cancelled = false;
    const targetStream = localScreenShareStream;
    const targetShareSource = activeShareSource;
    const targetHasAudio = screenShareHasAudio;

    const updateScreenshare = async () => {
      try {
        if (connectedRoom.state !== 'connected') return;
        const participant = connectedRoom.localParticipant;
        if (!participant) return;

        if (targetStream) {
          // Ne pas publier un flux déjà remplacé pendant l'attente dans la file
          if (cancelled) return;

          const videoTrack = targetStream.getVideoTracks()[0];
          const browserScreenAudioTrack = targetStream.getAudioTracks()[0];

          const isNativeWindowAppAudio =
            targetShareSource?.type === 'window';

          const shouldPublishBrowserScreenAudio =
            !isNativeWindowAppAudio &&
            !!targetHasAudio &&
            !!browserScreenAudioTrack;

          // Vidéo
          if (videoTrack) {
            if (publishedScreenTrackRef.current) {
              try {
                await publishedScreenTrackRef.current.replaceTrack(videoTrack);
                console.log('[WebRTC] Screen video track replaced (hot swap)');
              } catch (e) {
                console.warn('[WebRTC] replaceTrack failed, republishing video', e);
                const oldTrack = publishedScreenTrackRef.current;
                publishedScreenTrackRef.current = null;
                (useAppStore.getState() as any).publishedScreenTrack = null;
                await participant.unpublishTrack(oldTrack).catch((unpubErr) => {
                  console.warn('[WebRTC] unpublish old screen track failed:', unpubErr);
                });

                if (cancelled || connectedRoom.state !== 'connected') return;

                const lvt = new LocalVideoTrack(videoTrack, undefined, false);
                publishedScreenTrackRef.current = lvt;
                (useAppStore.getState() as any).publishedScreenTrack = lvt;
                await participant.publishTrack(lvt, {
                  name: 'screen',
                  source: Track.Source.ScreenShare,
                  simulcast: false,
                  videoEncoding: {
                    maxBitrate: 3000000,
                    maxFramerate: 30,
                    priority: 'high',
                  },
                });
              }
            } else {
              const lvt = new LocalVideoTrack(videoTrack, undefined, false);
              publishedScreenTrackRef.current = lvt;
              (useAppStore.getState() as any).publishedScreenTrack = lvt;
              try {
                await participant.publishTrack(lvt, {
                  name: 'screen',
                  source: Track.Source.ScreenShare,
                  simulcast: false,
                  videoEncoding: {
                    maxBitrate: 3000000,
                    maxFramerate: 60,
                    priority: 'high',
                  },
                });
                console.log('[WebRTC] Screen video track published');
              } catch (pubErr) {
                if (publishedScreenTrackRef.current === lvt) {
                  publishedScreenTrackRef.current = null;
                  (useAppStore.getState() as any).publishedScreenTrack = null;
                }
                throw pubErr;
              }
            }
          }

          if (cancelled || connectedRoom.state !== 'connected') return;

          // Audio navigateur / desktop classique
          if (shouldPublishBrowserScreenAudio && browserScreenAudioTrack) {
            if (!publishedScreenAudioTrackRef.current) {
              const lat = new LocalAudioTrack(browserScreenAudioTrack, undefined, false);
              publishedScreenAudioTrackRef.current = lat;
              try {
                await participant.publishTrack(lat, {
                  name: 'screen-audio',
                  source: Track.Source.ScreenShareAudio,
                });
                console.log('[WebRTC] Screen audio track published');
              } catch (e) {
                if (publishedScreenAudioTrackRef.current === lat) {
                  publishedScreenAudioTrackRef.current = null;
                }
                console.warn('[WebRTC] Screen audio publish failed', e);
              }
            }
          } else if (publishedScreenAudioTrackRef.current) {
            const oldAudio = publishedScreenAudioTrackRef.current;
            try {
              await participant.unpublishTrack(oldAudio);
              console.log('[WebRTC] Screen audio unpublished');
            } catch (e) {
              console.warn('[WebRTC] Screen audio unpublish failed', e);
            } finally {
              if (publishedScreenAudioTrackRef.current === oldAudio) {
                publishedScreenAudioTrackRef.current = null;
              }
            }
          }
        } else {
          // Arrêt du partage : attendre la dépublication complète avant toute nouvelle publication
          const videoTracksToUnpublish = new Set<LocalTrack>();
          if (publishedScreenTrackRef.current) {
            videoTracksToUnpublish.add(publishedScreenTrackRef.current);
          }
          participant.getTrackPublications().forEach((pub) => {
            if (pub.source === Track.Source.ScreenShare && pub.track) {
              videoTracksToUnpublish.add(pub.track as LocalTrack);
            }
          });

          if (videoTracksToUnpublish.size > 0) {
            await Promise.allSettled(
              Array.from(videoTracksToUnpublish).map((t) => participant.unpublishTrack(t))
            );
            publishedScreenTrackRef.current = null;
            (useAppStore.getState() as any).publishedScreenTrack = null;
            console.log('[WebRTC] Screen video track unpublished');
          }

          const audioTracksToUnpublish = new Set<LocalTrack>();
          if (publishedScreenAudioTrackRef.current) {
            audioTracksToUnpublish.add(publishedScreenAudioTrackRef.current);
          }
          participant.getTrackPublications().forEach((pub) => {
            if (pub.source === Track.Source.ScreenShareAudio && pub.track) {
              audioTracksToUnpublish.add(pub.track as LocalTrack);
            }
          });

          if (audioTracksToUnpublish.size > 0) {
            await Promise.allSettled(
              Array.from(audioTracksToUnpublish).map((t) => participant.unpublishTrack(t))
            );
            publishedScreenAudioTrackRef.current = null;
            console.log('[WebRTC] Screen audio track unpublished');
          }
        }
      } catch (e) {
        console.error('[WebRTC] Screen share publish error:', e);
      }
    };

    screenShareOpQueueRef.current = screenShareOpQueueRef.current
      .catch(() => {})
      .then(updateScreenshare);

    return () => {
      cancelled = true;
    };
  }, [
    localScreenShareStream,
    connectedVoiceChannelId,
    currentUser,
    activeShareSource,
    screenShareHasAudio,
    connectedRoom,
  ]);


  
  // ─── Media Session API — metadata seulement ────────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser) {
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
      return;
    }

    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'Conversation Vocale',
          artist: 'Drocsid',
          album: isVoiceMuted ? 'Micro : OFF' : 'Micro : ON',
          artwork: []
        });

        navigator.mediaSession.playbackState = isVoiceMuted ? 'paused' : 'playing';

        try { navigator.mediaSession.setActionHandler('play', () => setIsVoiceMuted(false)); } catch {}
        try { navigator.mediaSession.setActionHandler('pause', () => setIsVoiceMuted(true)); } catch {}
        try { navigator.mediaSession.setActionHandler('stop', () => setConnectedVoiceChannelId(null)); } catch {}
        try { navigator.mediaSession.setActionHandler('previoustrack', () => { setIsDeafened(!isDeafened); }); } catch {}
      }
    } catch (e) {
      console.warn('[WebRTC] MediaSession update failed (non-fatal):', e);
    }
  }, [connectedVoiceChannelId, currentUser, isVoiceMuted, isDeafened, setIsVoiceMuted, setIsDeafened, setConnectedVoiceChannelId]);

  // ─── Silent audio — créé une seule fois au join ─────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser) {
      if (silentAudioRef.current) silentAudioRef.current.pause();
      return;
    }

    if (!silentAudioRef.current) {
      const silentCtx = new AudioContext();
      const silentBuffer = silentCtx.createBuffer(1, silentCtx.sampleRate, silentCtx.sampleRate);
      const silentDest = silentCtx.createMediaStreamDestination();
      const silentSource = silentCtx.createBufferSource();

      silentSource.buffer = silentBuffer;
      silentSource.loop = true;
      silentSource.connect(silentDest);
      silentSource.start();

      const audio = new Audio();
      audio.srcObject = silentDest.stream;
      audio.loop = true;
      silentAudioRef.current = audio;
    }

    silentAudioRef.current.play()
      .then(() => console.warn('[SILENT] ✅ audio started'))
      .catch(e => console.error('[SILENT] ❌ audio blocked', e));
  }, [connectedVoiceChannelId, currentUser]);


  // ─── Sync local screen share viewing state ─────────────────────────────────
  // LiveKit (TrackUnsubscribed / ParticipantDisconnected) est la source de vérité
  // pour les flux distants afin d'éviter qu'un flag Socket tardif n'écrase un nouveau stream.
  useEffect(() => {
    if (!currentUser?.id || isScreenSharing) return;
    setViewingScreenShares(prev => {
      if (!prev.has(currentUser.id)) return prev;
      const n = new Set(prev);
      n.delete(currentUser.id);
      return n;
    });
    if (useAppStore.getState().activeStreamFocus === currentUser.id) {
      setActiveStreamFocus(null);
    }
  }, [currentUser?.id, isScreenSharing, setViewingScreenShares, setActiveStreamFocus]);


  // ─── Écouter TrackMuted/TrackUnmuted LiveKit côté spectateurs ─────────────
  useEffect(() => {
    if (!roomRef.current) return;
    const handleTrackSubscribed = (track: RemoteTrack, publication: RemoteTrackPublication, participant: Participant) => {
      if (track.kind === Track.Kind.Video && track.source === Track.Source.ScreenShare) {
        const mediaTrack = track.mediaStreamTrack;
        const handleMute = () => console.log(`[WebRTC] Remote screen muted for ${participant.identity}`);
        const handleUnmute = () => console.log(`[WebRTC] Remote screen unmuted for ${participant.identity}`);
        mediaTrack.addEventListener('mute', handleMute);
        mediaTrack.addEventListener('unmute', handleUnmute);
        track.once('ended', () => {
          mediaTrack.removeEventListener('mute', handleMute);
          mediaTrack.removeEventListener('unmute', handleUnmute);
        });
      }
    };
    roomRef.current.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    return () => { roomRef.current?.off(RoomEvent.TrackSubscribed, handleTrackSubscribed); };
  }, [connectedVoiceChannelId]);


  // ─── Main LiveKit Connection Loop ─────────────────────────────────────────
  useEffect(() => {
    console.warn('[WebRTC] 🔴 MAIN EFFECT triggered — connectedVoiceChannelId:', connectedVoiceChannelId, '| isVoiceMuted:', isVoiceMuted, '| isDeafened:', isDeafened);
    if (!connectedVoiceChannelId || !currentUser) return;

    let isMounted = true;
    const room = new Room({
      adaptiveStream: true,
      // ✅ dynacast: true — ajuste dynamiquement la qualité selon le nombre de spectateurs
      // Compatible avec simulcast: false car dynacast agit sur la couche d'encodage, pas les flux
      dynacast: true,
      audioCaptureDefaults: {
        deviceId: voiceSettings.selectedMicrophoneId || undefined,
        echoCancellation: voiceSettings.echoCancellation,
        noiseSuppression: voiceSettings.noiseSuppression,
        autoGainControl: voiceSettings.autoGainControl,
      },
      videoCaptureDefaults: screenShareQuality ? {
        resolution: {
          width: screenShareQuality.width,
          height: screenShareQuality.height,
          frameRate: screenShareQuality.frameRate
        }
      } : undefined,
      // ✅ Piste 4 — Forcer H.264 comme codec vidéo préféré
      // H.264 est accéléré matériellement par Intel Quick Sync, NVIDIA NVENC, AMD VCE
      // → divise par 3-5 la charge CPU/RAM de l'encodage et du décodage vs VP8/VP9 logiciel
      // Si le navigateur ou la carte graphique ne supporte pas H.264, LiveKit bascule sur VP8
      publishDefaults: {
        videoCodec: 'h264',
        screenShareEncoding: {
          maxBitrate: 3_000_000,
          maxFramerate: 30,
          priority: 'high'
        },
        // ✅ AJOUTER — protection contre les pertes de paquets réseau
        audioPreset: {
          maxBitrate: 32_000,     // 32 kbps — suffisant pour voix claire
          priority: 'high',
        },
        red: true,               // Redundant Encoding — copie chaque paquet dans le suivant
        dtx: true,               // Discontinuous Transmission — silence = 0 bande passante
        // ON désactive stopMicTrackOnMute pour ne pas perdre le noise gate personnalisé lors du unmute
        stopMicTrackOnMute: false 
      }
    });

    const mapConnectionQuality = (q?: ConnectionQuality): VoiceNetworkQuality => {
      switch (q) {
        case ConnectionQuality.Excellent:
          return 'excellent';
        case ConnectionQuality.Good:
          return 'good';
        case ConnectionQuality.Poor:
          return 'poor';
        case ConnectionQuality.Lost:
          return 'lost';
        default:
          return 'unknown';
      }
    };

    let latestQuality: VoiceNetworkQuality = 'unknown';
    let statsIntervalId: number | null = null;
    let prevDownLost = 0;
    let prevDownRecv = 0;
    let prevUpLost = 0;
    let prevUpSent = 0;
    let hasPrevDownSample = false;
    let hasPrevUpSample = false;

    const extractStatsFromReport = (report: RTCStatsReport | null | undefined) => {
      let rttMs: number | null = null;
      let remoteRttMs: number | null = null;
      let downLost = 0;
      let downRecv = 0;
      let hasDownAudio = false;
      let upLost = 0;
      let upSent = 0;
      let hasUpAudio = false;
      let remoteFractionLossPct: number | null = null;

      if (!report) {
        return { rttMs, remoteRttMs, downLost, downRecv, hasDownAudio, upLost, upSent, hasUpAudio, remoteFractionLossPct };
      }

      report.forEach((stat: any) => {
        if (
          stat.type === 'candidate-pair' &&
          (stat.state === 'succeeded' || stat.nominated) &&
          typeof stat.currentRoundTripTime === 'number' &&
          Number.isFinite(stat.currentRoundTripTime)
        ) {
          const ms = Math.max(0, Math.round(stat.currentRoundTripTime * 1000));
          if (rttMs === null || stat.nominated) {
            rttMs = ms;
          }
        } else if (
          stat.type === 'remote-inbound-rtp' &&
          (stat.kind === 'audio' || stat.mediaType === 'audio')
        ) {
          if (typeof stat.roundTripTime === 'number' && Number.isFinite(stat.roundTripTime)) {
            remoteRttMs = Math.max(0, Math.round(stat.roundTripTime * 1000));
          }
          if (typeof stat.packetsLost === 'number' && Number.isFinite(stat.packetsLost)) {
            upLost += Math.max(0, stat.packetsLost);
            hasUpAudio = true;
          }
          if (typeof stat.fractionLost === 'number' && Number.isFinite(stat.fractionLost)) {
            remoteFractionLossPct = Math.max(0, Math.min(100, stat.fractionLost * 100));
          }
        } else if (
          stat.type === 'outbound-rtp' &&
          (stat.kind === 'audio' || stat.mediaType === 'audio') &&
          typeof stat.packetsSent === 'number'
        ) {
          upSent += Math.max(0, stat.packetsSent);
        } else if (
          stat.type === 'inbound-rtp' &&
          (stat.kind === 'audio' || stat.mediaType === 'audio')
        ) {
          hasDownAudio = true;
          if (typeof stat.packetsLost === 'number' && Number.isFinite(stat.packetsLost)) {
            downLost += Math.max(0, stat.packetsLost);
          }
          if (typeof stat.packetsReceived === 'number' && Number.isFinite(stat.packetsReceived)) {
            downRecv += Math.max(0, stat.packetsReceived);
          }
        }
      });

      return { rttMs, remoteRttMs, downLost, downRecv, hasDownAudio, upLost, upSent, hasUpAudio, remoteFractionLossPct };
    };

    const pollVoiceStats = async () => {
      if (!isMounted || room.state !== 'connected') return;
      try {
        const pcManager = (room.engine as any)?.pcManager;
        const pubTransport = pcManager?.publisher;
        const subTransport = pcManager?.subscriber;

        const getTransportStats = async (transport: any): Promise<RTCStatsReport | null> => {
          if (!transport) return null;
          if (typeof transport.getStats === 'function') return transport.getStats();
          if (transport.pc && typeof transport.pc.getStats === 'function') return transport.pc.getStats();
          return null;
        };

        const [pubReport, subReport] = await Promise.all([
          getTransportStats(pubTransport).catch(() => null),
          getTransportStats(subTransport).catch(() => null),
        ]);

        const pubStats = extractStatsFromReport(pubReport);
        const subStats = extractStatsFromReport(subReport);

        const pingMs =
          pubStats.rttMs ??
          subStats.rttMs ??
          pubStats.remoteRttMs ??
          subStats.remoteRttMs ??
          null;

        let downLossPct: number | null = null;
        if (subStats.hasDownAudio) {
          if (hasPrevDownSample) {
            const dLost = Math.max(0, subStats.downLost - prevDownLost);
            const dRecv = Math.max(0, subStats.downRecv - prevDownRecv);
            const total = dLost + dRecv;
            downLossPct = total > 0 ? Math.min(100, (dLost / total) * 100) : 0;
          }
          prevDownLost = subStats.downLost;
          prevDownRecv = subStats.downRecv;
          hasPrevDownSample = true;
        }

        let upLossPct: number | null = pubStats.remoteFractionLossPct;
        if (upLossPct === null && pubStats.hasUpAudio) {
          if (hasPrevUpSample) {
            const dLost = Math.max(0, pubStats.upLost - prevUpLost);
            const dSent = Math.max(0, pubStats.upSent - prevUpSent);
            const total = dLost + dSent;
            upLossPct = total > 0 ? Math.min(100, (dLost / total) * 100) : 0;
          }
          prevUpLost = pubStats.upLost;
          prevUpSent = pubStats.upSent;
          hasPrevUpSample = true;
        }

        const losses = [downLossPct, upLossPct].filter((v): v is number => v !== null);
        const rawLossPct = losses.length > 0 ? Math.max(...losses) : 0;
        const packetLossPct = Math.round(rawLossPct * 10) / 10;

        const quality =
          latestQuality !== 'unknown'
            ? latestQuality
            : mapConnectionQuality(room.localParticipant?.connectionQuality);

        useAppStore.getState().setVoiceNetworkStats({
          pingMs,
          packetLossPct,
          quality,
        });
      } catch {
        // Ignore transient WebRTC stats read errors
      }
    };

    const connectToLiveKit = async () => {     

      try {
        const currentInstance = getCurrentInstance();
        const livekitUrl = currentInstance?.livekitUrl || import.meta.env.VITE_LIVEKIT_URL;
        if (!livekitUrl) { console.warn("VITE_LIVEKIT_URL is not set."); return; }
        console.warn('[LK 0] 🔑 Demande token | channel:', connectedVoiceChannelId, '| user:', currentUser.id);
        const tokenEndpoint = currentInstance?.livekitTokenEndpoint || import.meta.env.VITE_LIVEKIT_TOKEN_ENDPOINT || '/api/livekit/token';
        let finalTokenEndpoint = tokenEndpoint;
        if (finalTokenEndpoint.startsWith('/')) {
          let baseUrl = currentInstance?.socketUrl || window.location.origin;
          if (baseUrl.includes('file://') || baseUrl.includes('drocsid://')) {
            baseUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';
          }
          baseUrl = baseUrl.replace(/\/+$/, '');
          finalTokenEndpoint = baseUrl + tokenEndpoint;
        }

        const { currentUserProfile } = useAuthStore.getState();
        const { isVoiceMuted, isDeafened } = useAppStore.getState();
        const requestTokenPayload = JSON.stringify({
          roomName: connectedVoiceChannelId,
          participantIdentity: currentUser.id,
          participantName: (currentUser as any).user_metadata?.username || 'Utilisateur',
          userProfile: {
            ...currentUserProfile,
            name: currentUserProfile?.username || (currentUser as any).user_metadata?.username || 'Utilisateur',
            avatarUrl: currentUserProfile?.avatar_url,
            isMuted: isVoiceMuted,
            isDeafened: isDeafened
          }
        });

        let accessToken = await getFreshAccessToken();
        if (!isMounted) return;
        if (!accessToken) {
          accessToken = await getFreshAccessToken(true);
          if (!isMounted) return;
        }
        if (!accessToken) {
          console.error("Failed to fetch LiveKit token: missing Supabase access token");
          useAppStore.getState().addNotification("Session expirée : veuillez vous reconnecter pour rejoindre le vocal.", "error");
          useAppStore.getState().setConnectedVoiceChannelId(null);
          return;
        }

        let res = await fetch(finalTokenEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${accessToken}`,
          },
          body: requestTokenPayload,
        });
        if (!isMounted) return;

        if (res.status === 401) {
          const refreshedToken = await getFreshAccessToken(true);
          if (!isMounted) return;
          if (refreshedToken) {
            res = await fetch(finalTokenEndpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${refreshedToken}`,
              },
              body: requestTokenPayload,
            });
            if (!isMounted) return;
          }
        }

        console.warn('[LK 0b] 📡 Token status:', res.status, res.ok ? '✅' : '❌');
        if (!res.ok) {
          const errText = await res.text();
          console.error("Failed to fetch LiveKit token:", errText);
          if (res.status === 401 || res.status === 403) {
            useAppStore.getState().addNotification(
              res.status === 401
                ? "Session expirée ou invalide : déconnectez-vous puis reconnectez-vous."
                : "Accès refusé à ce salon vocal.",
              "error"
            );
            useAppStore.getState().setConnectedVoiceChannelId(null);
          }
          return;
        }

        const data = await res.json();
        if (!isMounted) return;
        const token = data.participantToken || data.token;
        roomRef.current = room;

        // ── Réception des tracks distantes ──
        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: Participant) => {
          
		    // ─── Participant technique appaudio : jamais micro global, jamais participant UI ───
		  if (participant.identity?.endsWith('-appaudio')) {
			const ownerId = participant.identity.replace(/-appaudio$/, '');

			if (track.kind === Track.Kind.Audio) {
			  console.log('[StreamAudio:subscribe] app audio track received', {
				appAudioParticipant: participant.identity,
				ownerId,
				trackSid: publication.trackSid,
				source: track.source,
				muted: publication.isMuted,
				readyState: track.mediaStreamTrack.readyState,
				enabled: track.mediaStreamTrack.enabled,
			  });

			  setRemoteScreenShareAudioTracks(prev => ({
				...prev,
				[ownerId]: track as RemoteAudioTrack,
			  }));
			} else {
			  console.log('[StreamAudio:subscribe] non-audio track ignored for appaudio participant', {
				appAudioParticipant: participant.identity,
				ownerId,
				kind: track.kind,
				source: track.source,
			  });
			}

			return;
		  }
		  
          if (track.kind === Track.Kind.Video && track.source === Track.Source.ScreenShare) {
            // ✅ Toujours créer un nouveau MediaStream pour forcer le re-render du VideoPlayer
            // Conserver uniquement les audio tracks encore actives
            const existing = useAppStore.getState().remoteScreenShares[participant.identity];
            const audioTracks = existing
              ? existing.getAudioTracks().filter(t => t.readyState === 'live')
              : [];
            const stream = new MediaStream([track.mediaStreamTrack, ...audioTracks]);
            setRemoteScreenShares(prev => ({ ...prev, [participant.identity]: stream }));

          } else if (track.kind === Track.Kind.Audio && track.source === Track.Source.ScreenShareAudio) {
            const existing = useAppStore.getState().remoteScreenShares[participant.identity];
            if (existing) {
              // ✅ Nouveau MediaStream avec vidéo active + audio pour forcer le re-render
              const videoTracks = existing.getVideoTracks().filter(t => t.readyState === 'live');
              const stream = new MediaStream([...videoTracks, track.mediaStreamTrack]);
              setRemoteScreenShares(prev => ({ ...prev, [participant.identity]: stream }));
            } else {
              // Audio arrivé avant la vidéo — stocker temporairement
              const stream = new MediaStream([track.mediaStreamTrack]);
              setRemoteScreenShares(prev => ({ ...prev, [participant.identity]: stream }));
            }
            console.log(`[WebRTC] Screen share audio merged into video stream for ${participant.identity}`);

          } else if (track.kind === Track.Kind.Audio) {
            // Micro normal
            console.warn('[LK 3] 📥 Micro reçu | from:', participant.identity, '| readyState:', track.mediaStreamTrack.readyState, '| enabled:', track.mediaStreamTrack.enabled);
            setRemoteTracks(prev => { const map = new Map(prev); map.set(participant.identity, track as RemoteAudioTrack); return map; });
            console.warn('[LK 3b] remoteTracks size après set:', remoteTracks.size + 1);
          }
        });

        room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: Participant) => {
			  if (participant.identity?.endsWith('-appaudio')) {
				const ownerId = participant.identity.replace(/-appaudio$/, '');

				console.log('[StreamAudio:unsubscribe] app audio track removed', {
				  appAudioParticipant: participant.identity,
				  ownerId,
				  trackSid: publication.trackSid,
				  source: track.source,
				  kind: track.kind,
				});

				setRemoteScreenShareAudioTracks(prev => {
				  const current = prev[ownerId];
				  if (!current) return prev;
				  if (
					current.mediaStreamTrack?.id &&
					track.mediaStreamTrack?.id &&
					current.mediaStreamTrack.id !== track.mediaStreamTrack.id
				  ) {
					return prev;
				  }
				  const next = { ...prev };
				  delete next[ownerId];
				  return next;
				});

				return;
			  }
			
          if (track.kind === Track.Kind.Video && track.source === Track.Source.ScreenShare) {
            const existing = useAppStore.getState().remoteScreenShares[participant.identity];
            const currentVideo = existing?.getVideoTracks()[0];
            if (currentVideo && currentVideo.id !== track.mediaStreamTrack.id) {
              console.log('[WebRTC] Ignoring stale ScreenShare TrackUnsubscribed for', participant.identity, {
                unsubscribedId: track.mediaStreamTrack.id,
                currentId: currentVideo.id,
              });
              return;
            }

            setRemoteScreenShares(prev => {
              const current = prev[participant.identity];
              if (!current) return prev;
              const videoInPrev = current.getVideoTracks()[0];
              if (videoInPrev && videoInPrev.id !== track.mediaStreamTrack.id) return prev;
              const map = { ...prev };
              delete map[participant.identity];
              return map;
            });
            useAppStore.getState().setViewingScreenShares(prev => {
              if (!prev.has(participant.identity)) return prev;
              const next = new Set(prev);
              next.delete(participant.identity);
              return next;
            });
            if (useAppStore.getState().activeStreamFocus === participant.identity) {
              useAppStore.getState().setActiveStreamFocus(null);
            }

          } else if (track.kind === Track.Kind.Audio && track.source === Track.Source.ScreenShareAudio) {
            setRemoteScreenShares(prev => {
              const existing = prev[participant.identity];
              if (!existing) return prev;
              const hasMatchingAudio = existing.getAudioTracks().some(t => t.id === track.mediaStreamTrack.id);
              if (!hasMatchingAudio) return prev;
              const remainingVideo = existing.getVideoTracks();
              const remainingAudio = existing.getAudioTracks().filter(t => t.id !== track.mediaStreamTrack.id);
              if (remainingVideo.length === 0 && remainingAudio.length === 0) {
                const map = { ...prev };
                delete map[participant.identity];
                return map;
              }
              return {
                ...prev,
                [participant.identity]: new MediaStream([...remainingVideo, ...remainingAudio]),
              };
            });

          } else if (track.kind === Track.Kind.Audio) {
            console.warn('[LK 4] 📤 Micro retiré | from:', participant.identity);
            setRemoteTracks(prev => { const map = new Map(prev); map.delete(participant.identity); return map; });
          }
        });

        room.on(RoomEvent.ParticipantConnected, p => {
		  if (p.identity?.endsWith('-appaudio')) {
			console.log('[StreamAudio:room] appaudio publisher connected (hidden)', {
			  identity: p.identity,
			  ownerId: p.identity.replace(/-appaudio$/, ''),
			});
			return;
		  }

		  console.warn('[LK 6] Participant rejoint:', p.identity, '| total:', room.remoteParticipants.size);
		});

		room.on(RoomEvent.ParticipantDisconnected, p => {
		  if (p.identity?.endsWith('-appaudio')) {
			const ownerId = p.identity.replace(/-appaudio$/, '');
			console.log('[StreamAudio:room] appaudio publisher disconnected', {
			  identity: p.identity,
			  ownerId,
			});
			setRemoteScreenShareAudioTracks(prev => {
			  if (!prev[ownerId]) return prev;
			  const next = { ...prev };
			  delete next[ownerId];
			  return next;
			});
			return;
		  }

		  console.warn('[LK 7] Participant parti:', p.identity);
		  if (p.identity) {
		    useAppStore.getState().setUserSpeaking(p.identity, false);
		    setRemoteTracks(prev => {
		      if (!prev.has(p.identity)) return prev;
		      const map = new Map(prev);
		      map.delete(p.identity);
		      return map;
		    });
		    setRemoteScreenShares(prev => {
		      if (!prev[p.identity]) return prev;
		      const map = { ...prev };
		      delete map[p.identity];
		      return map;
		    });
		    setRemoteScreenShareAudioTracks(prev => {
		      if (!prev[p.identity]) return prev;
		      const next = { ...prev };
		      delete next[p.identity];
		      return next;
		    });
		    useAppStore.getState().setViewingScreenShares(prev => {
		      if (!prev.has(p.identity)) return prev;
		      const next = new Set(prev);
		      next.delete(p.identity);
		      return next;
		    });
		    if (useAppStore.getState().activeStreamFocus === p.identity) {
		      useAppStore.getState().setActiveStreamFocus(null);
		    }
		  }
		});

        room.on(RoomEvent.ConnectionStateChanged, (state) => {
          console.warn('[LK 8] 🔌 ConnectionState:', state);
        });

        room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
          if (participant.isLocal || participant.identity === currentUser.id) {
            latestQuality = mapConnectionQuality(quality);
            const cur = useAppStore.getState().voiceNetworkStats;
            useAppStore.getState().setVoiceNetworkStats({
              pingMs: cur.pingMs,
              packetLossPct: cur.packetLossPct,
              quality: latestQuality,
            });
          }
        });

        room.on(RoomEvent.MediaDevicesError, (e) => {
          console.error('[LK 9] ❌ MediaDevicesError:', e.message);
        });

        room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
          useAppStore
            .getState()
            .setRemoteSpeakers(
              speakers.map((speaker) => speaker.identity),
              currentUser?.id
            );
        });

        // 🔄 Re-publier le micro silencieusement lors d'une reconnexion LiveKit
        room.on(RoomEvent.Reconnected, async () => {
          console.log('[WebRTC] Reconnected, re-applying microphone track if needed...');
          try {
            if (rawMicStreamRef.current) {
              rawMicStreamRef.current.getTracks().forEach(t => t.stop());
            }

            const currentSettings = useAppStore.getState().voiceSettings;
            const currentIsMuted = useAppStore.getState().isVoiceMuted;
            const currentIsDeafened = useAppStore.getState().isDeafened;
            
            let newStream: MediaStream | null = null;
            try {
              newStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: currentSettings.echoCancellation ?? true,
                  noiseSuppression: currentSettings.noiseSuppression ?? true,
                  autoGainControl: currentSettings.autoGainControl ?? true,
                  ...(currentSettings.selectedMicrophoneId ? { deviceId: { exact: currentSettings.selectedMicrophoneId } } : {})
                }
              });
            } catch (e) {
              console.warn('[WebRTC] Reconnect mic acquisition with exact constraint failed, falling back to default:', e);
              newStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: currentSettings.echoCancellation ?? true,
                  noiseSuppression: currentSettings.noiseSuppression ?? true,
                  autoGainControl: currentSettings.autoGainControl ?? true,
                }
              });
            }

            rawMicStreamRef.current = newStream;

            const existingPub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
            if (existingPub && existingPub.track) {
              await room.localParticipant.unpublishTrack(existingPub.track as LocalAudioTrack);
            }

            if (noiseFilterPipelineRef.current) {
              noiseFilterPipelineRef.current.destroy();
              noiseFilterPipelineRef.current = null;
            }
            const pipeline = await createNoiseFilterPipeline(
              newStream,
              currentSettings.rnnoiseEnabled !== false,
              currentSettings.micGain ?? 100
            );
            noiseFilterPipelineRef.current = pipeline;
            voiceClipEngine.syncLocalStream(pipeline.outputStream);

            await setupLocalAnalyser(pipeline);
            const audioTrack = pipeline.outputTrack;
            console.warn('[LK DEBUG] audioTrack:', audioTrack, '| stream tracks:', newStream?.getTracks().length);
            if (audioTrack) {
              const localAudioTrack = new LocalAudioTrack(audioTrack);
              if (currentIsMuted || currentIsDeafened) {
                await localAudioTrack.mute();
              }

              await room.localParticipant.publishTrack(localAudioTrack, {
                source: Track.Source.Microphone,
                red: true,
                dtx: true,
              });

              console.log('[WebRTC] Microphone track successfully republished after reconnect.');
            }
          } catch (err) {
            console.error("[WebRTC] Reconnected mic publish error:", err);
          }
        });

        await room.connect(livekitUrl, token);
        if (!isMounted) {
          room.disconnect();
          return;
        }
        setConnectedRoom(room);
        console.log('[WebRTC] Connected to LiveKit Room:', connectedVoiceChannelId);        
        console.warn('[LK 1] ✅ Room connectée | state:', room.state, '| participants distants:', room.remoteParticipants.size);

        if (isMounted) {
          latestQuality = mapConnectionQuality(room.localParticipant?.connectionQuality);
          void pollVoiceStats();
          if (statsIntervalId !== null) window.clearInterval(statsIntervalId);
          statsIntervalId = window.setInterval(() => {
            void pollVoiceStats();
          }, 2500);
        }
        
        //await wait(300);      

        // ── DM Call Joined Sound ──
        const handleCallJoined = () => {
          const state = useAppStore.getState();
          // Uniquement pour les appels privés (pas de serverId)
          if (state.connectedVoiceServerId) return;
          
          if (!state.callJoinedSoundPlayed) {
            state.setCallJoinedSoundPlayed(true);
            console.log('[WebRTC] Private call established, playing sound');
          }
        };

        // Si on rejoint un appel où il y a déjà du monde
        if (room.remoteParticipants.size > 0) {
          handleCallJoined();
        }

        // Si quelqu'un nous rejoint
        room.on(RoomEvent.ParticipantConnected, () => {
          handleCallJoined();
        });

        const authProfile = useAuthStore.getState().currentUserProfile;
        let profile =
          (authProfile?.id === currentUser.id ? authProfile : null) ||
          useAppStore.getState().globalProfiles[currentUser.id] ||
          null;
        if (!profile) {
          await useAppStore.getState().ensureProfilesLoaded([currentUser.id]);
          profile = useAppStore.getState().globalProfiles[currentUser.id] || null;
        }
        if (!isMounted || room.state !== 'connected') {
          room.disconnect();
          return;
        }
        socket.emit('join-channel', connectedVoiceChannelId);
        
        const emitJoinVoiceChannel = () => {
          socket.emit('join-voice-channel', {
            channelId: connectedVoiceChannelId,
            user: {
              id: currentUser.id,
              name: profile?.username || profile?.display_name || 'Utilisateur',
              avatarUrl: profile?.avatar_url,
              isMuted: useAppStore.getState().isVoiceMuted,
              isDeafened: useAppStore.getState().isDeafened,
              isStreaming: useAppStore.getState().isScreenSharing,
              isStreamPaused: Boolean(useAppStore.getState().isScreenSharing && useAppStore.getState().isLocalStreamPaused),
              viewingStreams: Array.from(useAppStore.getState().viewingScreenShares),
              clipsOptOut: Boolean(useAppStore.getState().voiceSettings.clipsOptOut),
              joinedAt: new Date().toISOString()
            }
          });
        };

        emitJoinVoiceChannel();
        
        // 🔄 Si le serveur Node.js redémarre ou que le socket se reconnecte, on se réannonce
        socket.on('connect', emitJoinVoiceChannel);
        (room as any)._onSocketConnect = emitJoinVoiceChannel; // on stocke pour nettoyer

        try {
          // Toujours acquérir un flux micro brut frais lors de la connexion/changement de salon
          if (noiseFilterPipelineRef.current) {
            noiseFilterPipelineRef.current.destroy();
            noiseFilterPipelineRef.current = null;
          }
          if (rawMicStreamRef.current) {
            rawMicStreamRef.current.getTracks().forEach(t => t.stop());
            rawMicStreamRef.current = null;
          }

          let rawMicStream: MediaStream | null = null;
          {

            try {
              rawMicStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: voiceSettings.echoCancellation ?? true,
                  noiseSuppression: voiceSettings.noiseSuppression ?? true,
                  autoGainControl: voiceSettings.autoGainControl ?? true,
                  ...(voiceSettings.selectedMicrophoneId ? { deviceId: { exact: voiceSettings.selectedMicrophoneId } } : {})
                }
              });
            } catch (exactErr) {
              console.warn('[WebRTC] Initial mic capture with exact constraint failed, falling back to soft/default:', exactErr);
              try {
                rawMicStream = await navigator.mediaDevices.getUserMedia({
                  audio: {
                    echoCancellation: voiceSettings.echoCancellation ?? true,
                    noiseSuppression: voiceSettings.noiseSuppression ?? true,
                    autoGainControl: voiceSettings.autoGainControl ?? true,
                    ...(voiceSettings.selectedMicrophoneId ? { deviceId: voiceSettings.selectedMicrophoneId } : {})
                  }
                });
              } catch (softErr) {
                console.warn('[WebRTC] Falling back to default device:', softErr);
                rawMicStream = await navigator.mediaDevices.getUserMedia({
                  audio: {
                    echoCancellation: voiceSettings.echoCancellation ?? true,
                    noiseSuppression: voiceSettings.noiseSuppression ?? true,
                    autoGainControl: voiceSettings.autoGainControl ?? true,
                  }
                });
              }
            }

            rawMicStreamRef.current = rawMicStream;
            activeMicConfigRef.current = {
              deviceId: voiceSettings.selectedMicrophoneId,
              echoCancellation: voiceSettings.echoCancellation,
              noiseSuppression: voiceSettings.noiseSuppression,
              autoGainControl: voiceSettings.autoGainControl,
            };

            if (!isMounted || room.state !== 'connected') {
              rawMicStream?.getTracks().forEach(t => t.stop());
              return;
            }
            if (noiseFilterPipelineRef.current) {
              noiseFilterPipelineRef.current.destroy();
              noiseFilterPipelineRef.current = null;
            }
            const pipeline = await createNoiseFilterPipeline(
              rawMicStream,
              voiceSettings.rnnoiseEnabled !== false,
              useAppStore.getState().voiceSettings.micGain ?? 100
            );
            if (!isMounted || room.state !== 'connected') {
              pipeline.destroy();
              rawMicStream.getTracks().forEach(t => t.stop());
              if (rawMicStreamRef.current === rawMicStream) rawMicStreamRef.current = null;
              return;
            }
            noiseFilterPipelineRef.current = pipeline;
            voiceClipEngine.syncLocalStream(pipeline.outputStream);

            await setupLocalAnalyser(pipeline);
            if (!isMounted || room.state !== 'connected') {
              return;
            }
          }

          const existingPub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
          if (existingPub && existingPub.track) {
            await room.localParticipant.unpublishTrack(existingPub.track as LocalAudioTrack);
          }

          const audioTrack = noiseFilterPipelineRef.current
            ? noiseFilterPipelineRef.current.outputTrack
            : rawMicStreamRef.current?.getAudioTracks()[0];
          console.warn('[LK DEBUG] audioTrack apres NoiseGate:', audioTrack, '| mic tracks:', rawMicStreamRef.current?.getTracks().length);
          if (audioTrack && isMounted && room.state === 'connected') {
            const localAudioTrack = new LocalAudioTrack(audioTrack);
            const latestState = useAppStore.getState();
            const hasPttKey = !!latestState.keybinds?.pushToTalk;
            const pttMuted =
              latestState.voiceSettings.inputMode === 'push_to_talk' &&
              hasPttKey &&
              !latestState.isPTTActive;
            if (latestState.isVoiceMuted || latestState.isDeafened || pttMuted) {
              await localAudioTrack.mute();
            }
            await room.localParticipant.publishTrack(localAudioTrack, {
              source: Track.Source.Microphone,
              red: true,
              dtx: true,
            });
            const postState = useAppStore.getState();
            const postPttMuted =
              postState.voiceSettings.inputMode === 'push_to_talk' &&
              !!postState.keybinds?.pushToTalk &&
              !postState.isPTTActive;
            const shouldBeMutedPost = postState.isVoiceMuted || postState.isDeafened || postPttMuted;
            if (shouldBeMutedPost && !localAudioTrack.isMuted) {
              await localAudioTrack.mute();
            } else if (!shouldBeMutedPost && localAudioTrack.isMuted) {
              await localAudioTrack.unmute();
            }
            const _iceRaw = (room.engine?.pcManager?.publisher as any)?.pc?.getConfiguration();
            console.warn('[LK 1b] ICE config:', JSON.stringify({
              ..._iceRaw,
              iceServers: (_iceRaw?.iceServers ?? []).map(s => ({ ...s, credential: '***', username: '***' }))
            }));
          }
        } catch (e) { console.error("Could not capture microphone:", e); }

      } catch (err) { console.error("Error connecting to LiveKit:", err); }
    };

    connectToLiveKit();

    const handleBeforeUnload = () => {
	  try {
		socket.emit('voice-state-update', {
		  channelId: connectedVoiceChannelId,
		  userId: currentUser.id,
		  updates: {
			viewingStreams: [],
			isStreaming: false,
		  },
		});
	  } catch {}

	  try {
		socket.emit('leave-voice-channel', {
		  channelId: connectedVoiceChannelId,
		  userId: currentUser.id,
		});
	  } catch {}
	};
    window.addEventListener('beforeunload', handleBeforeUnload);
	window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      console.warn('[WebRTC] 🔴 MAIN EFFECT CLEANUP — isMounted will be false');
      isMounted = false;
      if (statsIntervalId !== null) {
        window.clearInterval(statsIntervalId);
        statsIntervalId = null;
      }
      window.removeEventListener('beforeunload', handleBeforeUnload);
	  window.removeEventListener('pagehide', handleBeforeUnload);

      publishedScreenTrackRef.current = null;
      publishedScreenAudioTrackRef.current = null;
      (useAppStore.getState() as any).publishedScreenTrack = null;
      setConnectedRoom(null);

      const currentState = useAppStore.getState();
      const isCompletelyDisconnecting = !currentState.connectedVoiceChannelId;
      const isLoggedOut = !useAuthStore.getState().user;

      // ✅ Nettoyer le noise gate et le micro seulement si on quitte complètement
      if (isCompletelyDisconnecting || isLoggedOut) {
        stopLocalSpeakingAnalysis();
        localAnalyserRef.current = null;
        useAppStore.getState().clearSpeakingUsers();
        useAppStore.getState().setIsMutedMicAlertVisible(false);

        if (noiseFilterPipelineRef.current) {
          noiseFilterPipelineRef.current.destroy();
          noiseFilterPipelineRef.current = null;
        }

        if (rawMicStreamRef.current) {
          rawMicStreamRef.current.getTracks().forEach(t => t.stop());
          rawMicStreamRef.current = null;
        }
        if (noiseGateCtxRef.current) {
          noiseGateCtxRef.current.close().catch(() => {});
          noiseGateCtxRef.current = null;
        }
        voiceClipEngine.syncLocalStream(null);
        voiceClipEngine.destroy();
      }

      if (roomRef.current) { 
        if ((roomRef.current as any)._onSocketConnect) {
          socket.off('connect', (roomRef.current as any)._onSocketConnect);
        }
		window.electron?.stopLoopbackTest?.().catch((e: any) => {
		  console.warn('[WebRTC] cleanup stopLoopbackTest failed', e);
		});
        roomRef.current.disconnect(); 
        roomRef.current = null; 
      }

      if (isCompletelyDisconnecting || isLoggedOut) {
		if (localScreenShareStream) {
			localScreenShareStream.getTracks().forEach(t => t.stop());
		}
		window.electron?.stopLoopbackTest?.().catch((e: any) => {
		  console.warn('[WebRTC] cleanup stopLoopbackTest failed', e);
		});
		setLocalScreenShareStream(null);
		setIsScreenSharing(false);
	  }

		setRemoteTracks(new Map());
		setRemoteScreenShares({});
		setRemoteScreenShareAudioTracks({});
		setViewingScreenShares(new Set());
		setActiveStreamFocus(null);
      socket.emit('leave-voice-channel', { channelId: connectedVoiceChannelId, userId: currentUser.id });
    };
  }, [connectedVoiceChannelId, currentUser]);


  // ─── Sync socket ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!connectedVoiceChannelId || !currentUser) return;
    socket.emit('voice-state-update', {
      channelId: connectedVoiceChannelId,
      userId: currentUser.id,
      updates: {
        viewingStreams: Array.from(viewingScreenShares),
        isStreaming: isScreenSharing,
        isStreamPaused: Boolean(isScreenSharing && isLocalStreamPaused),
      }
    });
  }, [viewingScreenShares, isScreenSharing, isLocalStreamPaused, connectedVoiceChannelId, currentUser]);

  // ─── Sync Electron Audio Clip & Session Engine ─────────────────────────────
  useEffect(() => {
    const isElectronEnv =
      typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('electron');
    if (!isElectronEnv) return;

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
      connectedVoiceChannelId &&
      resolvedServerId &&
      resolveClipsEnabled(resolvedServer, resolvedChannel)
    );

    const isPttMode = voiceSettings.inputMode === 'push_to_talk';
    const localPttBlocked = isPttMode && !isPTTActive;
    const { currentUserProfile } = useAuthStore.getState();
    const userName =
      currentUserProfile?.username ||
      currentUserProfile?.display_name ||
      currentUser?.user_metadata?.username ||
      currentUser?.email?.split('@')[0] ||
      'Utilisateur';

    voiceClipEngine.updateContext({
      channelId: connectedVoiceChannelId,
      serverId: resolvedServerId,
      clipsAllowed,
      bufferEnabled: voiceSettings.audioClipBufferEnabled !== false,
      localOptOut: Boolean(voiceSettings.clipsOptOut),
      localMuted: Boolean(isVoiceMuted),
      localDeafened: Boolean(isDeafened),
      localPttBlocked,
      userId: currentUser?.id || null,
      userName,
    });
    voiceClipEngine.syncLocalStream(
      noiseFilterPipelineRef.current?.outputStream || rawMicStreamRef.current || null
    );
    voiceClipEngine.syncRemoteTracks(remoteTracks, voiceParticipants);
  }, [
    connectedVoiceChannelId,
    connectedVoiceServerId,
    serverDataCache,
    serverChannels,
    voiceSettings.audioClipBufferEnabled,
    voiceSettings.clipsOptOut,
    voiceSettings.inputMode,
    isVoiceMuted,
    isDeafened,
    isPTTActive,
    currentUser,
    remoteTracks,
    voiceParticipants,
  ]);

	return (
	  <>
		{/* Micros distants normaux */}
		{Array.from(remoteTracks.entries()).map(([uid, track]) => (
		  <AudioPlayer key={`mic-${uid}`} userId={uid} track={track} />
		))}
	  </>
	);
}
