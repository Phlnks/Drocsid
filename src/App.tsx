import { useEffect, useState, useCallback } from 'react';
import { supabase } from './supabase';
import { useAuthStore } from './store/authStore';
import { useAppStore } from './store/appStore';
import { useInstanceStore } from './store/instanceStore';
import {
  detectInviteFromUrl,
  getPendingInvite,
  setPendingInvite,
  clearPendingInvite,
  extractInviteCode,
} from './lib/inviteUtils';
import Auth from './components/Auth';
import Layout from './components/Layout';
import { InstanceSetupScreen } from './components/InstanceSetupScreen';
import { InstanceSettingsModal } from './components/InstanceSettingsModal';
import { motion } from 'motion/react';
import Toaster from './components/ui/Toaster';
import { GlobalTooltipProvider } from './components/ui/Tooltip';
import { initClickAnchorTracker } from './lib/clickAnchor';
import socket from './lib/socket';
import ThemeManager from './components/ThemeManager';
import {
  playMuteSound,
  playUnmuteSound,
  playDeafenSound,
  playUndeafenSound,
  playPTTActivateSound,
  playPTTDeactivateSound,
} from './lib/sounds';
import { Routes, Route } from 'react-router-dom';
import DownloadPage from './pages/DownloadPage';
import { getAudioUrl } from './lib/audioCache';
import { voiceClipEngine } from './lib/audio/voiceClipEngine';
import { videoClipEngine } from './lib/video/videoClipEngine';
import { useTranslation } from 'react-i18next';
import BrowserDownloadBanner from './components/BrowserDownloadBanner';
import ElectronVoiceOverlaySync from './components/ElectronVoiceOverlaySync';

function MainAppContent() {
  const { t } = useTranslation();
  const { user, isAuthReady, isImpersonating, currentUserProfile, stopImpersonation } = useAuthStore();
  const { isCurrentInstanceValid } = useInstanceStore();
  const isInstanceValid = isCurrentInstanceValid();

  if (!isAuthReady) {
    return (
      <div className="min-h-screen bg-zinc-900 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!isInstanceValid) {
    return <InstanceSetupScreen />;
  }

  const isInIframe = window.self !== window.top;

  if (isInIframe) {
    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="max-w-md w-full space-y-8">
          <div className="space-y-4">
            <h1 className="text-4xl font-bold text-white tracking-tight">
              {t('app.readyToChat')}
            </h1>
            <p className="text-zinc-400 text-lg">
              {t('app.openInNewTab')}
            </p>
          </div>

          <button
            onClick={() => window.open(window.location.href, '_blank')}
            className="w-full py-4 px-6 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] shadow-xl shadow-indigo-500/20 flex items-center justify-center gap-3"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
              />
            </svg>
            {t('app.launchApp')}
          </button>

          <p className="text-zinc-500 text-sm">
            {t('app.secureLogin')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-screen overflow-hidden">
      <ThemeManager />
      {isImpersonating && (
        <div className="bg-amber-500 text-amber-950 px-4 py-2 text-sm font-semibold flex items-center justify-center gap-4 z-50 relative shadow-md shrink-0">
          <span>You are currently impersonating {currentUserProfile?.username || 'a user'}.</span>
          <button
            onClick={() => stopImpersonation()}
            className="px-3 py-1 bg-amber-950 text-amber-500 hover:text-amber-400 rounded hover:bg-amber-900 transition-colors"
          >
            Stop Impersonating
          </button>
        </div>
      )}
      <BrowserDownloadBanner />
      <div className="flex-1 min-h-0 w-full h-full relative overflow-hidden">
        {user ? <Layout /> : <Auth />}
      </div>
    </div>
  );
}

export default function App() {
  const { t } = useTranslation();
  const { user, isAuthReady, setUser, setAuthReady, setCurrentUserProfile } = useAuthStore();
  const {
    theme,
    setTheme,
    setOnlineUserIds,
    addNotification,
    connectedVoiceChannelId,
    isVoiceMuted,
    isDeafened,
  } = useAppStore();
  const { isCurrentInstanceValid } = useInstanceStore();

  const isInstanceValid = isCurrentInstanceValid();

  const [showEmergency, setShowEmergency] = useState(false);
  const [isInstanceSettingsOpen, setIsInstanceSettingsOpen] = useState(false);

  useEffect(() => {
    if (!isAuthReady) {
      const timer = setTimeout(() => {
        setShowEmergency(true);
      }, 5000);
      return () => clearTimeout(timer);
    } else {
      setShowEmergency(false);
    }
  }, [isAuthReady]);

  useEffect(() => {
    const handleSoundPlayed = (data: {
      soundId: string;
      channelId: string;
      userId: string;
      soundUrl: string;
    }) => {
      const state = useAppStore.getState();
      const connectedVoiceChannelId = state.connectedVoiceChannelId;
      const isDeafened = state.isDeafened;
      const isSoundboardMuted = state.isSoundboardMuted;
      const soundboardVolume = state.soundboardVolume;
      const currentUser = useAuthStore.getState().user;

      console.log('Soundboard: Global listener received event', data);

      if (!connectedVoiceChannelId) {
        console.log('Soundboard: User not in a voice channel, ignoring.');
        return;
      }

      const isSameChannel = data.channelId === connectedVoiceChannelId;
      const isNotMe = data.userId !== currentUser?.id;

      console.log('Soundboard: Global receiver checks', {
        isSameChannel,
        isDeafened,
        isNotMe,
        isSoundboardMuted,
        connectedVoiceChannelId,
        dataChannelId: data.channelId,
        myUserId: currentUser?.id,
      });

      if (isSameChannel && !isDeafened && isNotMe && !isSoundboardMuted) {
        console.log('Soundboard: Playing broadcast sound:', data.soundUrl);
        getAudioUrl(data.soundUrl)
          .then((urlToPlay) => {
            const audio = new Audio(urlToPlay);
            audio.volume = soundboardVolume;
            audio.play()
              .then(() => console.log('Soundboard: Playback success'))
              .catch((err) => console.error('Soundboard: Playback failed', err));
          })
          .catch((err) => console.error('Soundboard: Cache failed', err));
      }
    };

    const handleServerKick = async (data: { serverId: string }) => {
      const state = useAppStore.getState();
      const {
        selectedServerId,
        setSelectedServerId,
        connectedVoiceChannelId,
        setConnectedVoiceChannelId,
        addNotification,
      } = state;

      if (selectedServerId === data.serverId) {
        addNotification(
          t('notifications.kickedFromServer', 'Vous avez été exclu du serveur'),
          'error'
        );
        setSelectedServerId(null);
      }

      if (connectedVoiceChannelId) {
        const { data: channel } = await supabase
          .from('channels')
          .select('server_id')
          .eq('id', connectedVoiceChannelId)
          .maybeSingle();

        if (channel && channel.server_id === data.serverId) {
          setConnectedVoiceChannelId(null);
        }
      }
    };

    console.log("Soundboard: Registering global socket event 'v1.1'");
    socket.on('soundboard-sound-played', handleSoundPlayed);
    socket.on('server-kick', handleServerKick);

    return () => {
      socket.off('soundboard-sound-played', handleSoundPlayed);
      socket.off('server-kick', handleServerKick);
    };
  }, [t]);

  useEffect(() => {
    if ((theme as any) === 'default') {
      setTheme('classic');
      localStorage.setItem('drocsid-theme', 'classic');
    }
  }, [theme, setTheme]);

  const joinServerWithInvite = useCallback(async (rawCode: string, currentUser: any) => {
    const inviteCode = extractInviteCode(rawCode);
    if (!inviteCode || !currentUser) return;

    try {
      console.log('Attempting to join server with invite code:', inviteCode);

      const { data: invite, error } = await supabase
        .from('invites')
        .select('*')
        .eq('code', inviteCode)
        .maybeSingle();

      if (error || !invite) {
        addNotification(t('app.invalidInvite', 'L\'invitation est invalide ou a expiré.'), 'error');
        return;
      }

      if (invite.max_uses > 0 && invite.uses >= invite.max_uses) {
        addNotification(t('app.invalidInvite', 'L\'invitation a atteint sa limite d\'utilisations.'), 'error');
        return;
      }

      const serverId = invite.server_id;

      const { data: serverData } = await supabase
        .from('servers')
        .select('name, default_role_id')
        .eq('id', serverId)
        .maybeSingle();

      const { data: ban } = await supabase
        .from('server_bans')
        .select('*')
        .eq('server_id', serverId)
        .eq('user_id', currentUser.id)
        .maybeSingle();

      if (ban) {
        addNotification(t('app.bannedFromServer', 'Vous avez été banni de ce serveur et ne pouvez plus le rejoindre.'), 'error');
        return;
      }

      const { data: existingMember } = await supabase
        .from('server_members')
        .select('*')
        .eq('server_id', serverId)
        .eq('user_id', currentUser.id)
        .maybeSingle();

      if (!existingMember) {
        const roles = ['member'];
        if (serverData?.default_role_id) {
          roles.push(serverData.default_role_id);
        }

        const { error: insertError } = await supabase.from('server_members').insert({
          server_id: serverId,
          user_id: currentUser.id,
          roles,
        });

        if (insertError) throw insertError;

        // Increment invite uses
        await supabase
          .from('invites')
          .update({ uses: (invite.uses || 0) + 1 })
          .eq('code', invite.code);

        // Server audit log
        await supabase.from('server_logs').insert({
          server_id: serverId,
          action: 'member_join',
          details: `Membre ${currentUser.user_metadata?.username || 'Utilisateur'} a rejoint via invitation`,
          user_id: currentUser.id,
          username: currentUser.user_metadata?.username || 'Utilisateur',
        });

        addNotification(
          serverData?.name
            ? `Bienvenue sur ${serverData.name} !`
            : t('app.serverList.joinSuccess', 'Vous avez rejoint le serveur !'),
          'success'
        );
      } else {
        addNotification(
          serverData?.name
            ? `Vous êtes déjà membre de ${serverData.name} !`
            : 'Vous êtes déjà membre de ce serveur !',
          'info'
        );
      }

      useAppStore.getState().setSelectedServerId(serverId);
    } catch (e) {
      console.error('Error joining server via link:', e);
      addNotification(t('app.errorJoinLink', 'Erreur lors de la tentative de rejoindre le serveur via le lien.'), 'error');
    }
  }, [addNotification, t]);

  useEffect(() => {
    const handleUrlInvite = () => {
      const code = detectInviteFromUrl();
      if (code) {
        console.log('Detected invite code in URL:', code);
        setPendingInvite(code);
        window.history.replaceState(null, '', '/');

        const currentUser = useAuthStore.getState().user;
        if (currentUser) {
          clearPendingInvite();
          joinServerWithInvite(code, currentUser);
        }
      }
    };

    handleUrlInvite();
    window.addEventListener('popstate', handleUrlInvite);
    window.addEventListener('hashchange', handleUrlInvite);

    return () => {
      window.removeEventListener('popstate', handleUrlInvite);
      window.removeEventListener('hashchange', handleUrlInvite);
    };
  }, [joinServerWithInvite]);

  useEffect(() => {
    const handleToggleMute = () => {
      const s = useAppStore.getState();
      if (!s.connectedVoiceChannelId || s.isDeafened) return;

      const newMuted = !s.isVoiceMuted;
      if (newMuted) playMuteSound();
      else playUnmuteSound();

      s.setIsVoiceMuted(newMuted);
    };

    const handleToggleDeafen = () => {
      const s = useAppStore.getState();
      if (!s.connectedVoiceChannelId) return;

      const newDeaf = !s.isDeafened;
      if (newDeaf) playDeafenSound();
      else playUndeafenSound();

      s.setIsDeafened(newDeaf);
      if (newDeaf && !s.isVoiceMuted) {
        s.setIsVoiceMuted(true);
      }
    };

    const handlePTTDown = () => {
      const s = useAppStore.getState();
      if (!s.connectedVoiceChannelId || s.isPTTActive) return;

      playPTTActivateSound();
      s.setIsPTTActive(true);
    };

    const handlePTTUp = () => {
      const s = useAppStore.getState();
      if (!s.isPTTActive) return;

      playPTTDeactivateSound();
      s.setIsPTTActive(false);
    };

    const handleDisconnectVoice = () => {
      const s = useAppStore.getState();
      if (s.connectedVoiceChannelId) {
        s.setConnectedVoiceChannelId(null);
      }
    };

    const handleClipAudio = () => {
      void voiceClipEngine.captureAudioClip();
    };

    const handleClipVideo = () => {
      void videoClipEngine.captureVideoClip();
    };

    const checkShortcut = (
      e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
      shortcut: string
    ): boolean => {
      if (!shortcut) return false;

      const parts = shortcut.split('+');
      const requiresCtrl = parts.includes('CommandOrControl');
      const requiresAlt = parts.includes('Alt');
      const requiresShift = parts.includes('Shift');
      const key = parts[parts.length - 1];

      const eCtrl = 'ctrlKey' in e ? !!e.ctrlKey : false;
      const eMeta = 'metaKey' in e ? !!e.metaKey : false;
      const eAlt = 'altKey' in e ? !!e.altKey : false;
      const eShift = 'shiftKey' in e ? !!e.shiftKey : false;

      if (requiresCtrl && !eCtrl && !eMeta && key !== 'CommandOrControl') return false;
      if (requiresAlt && !eAlt && key !== 'Alt') return false;
      if (requiresShift && !eShift && key !== 'Shift') return false;

      let pressedKey = e.key;
      if (pressedKey === ' ') pressedKey = 'Space';
      if (pressedKey === 'Control' || pressedKey === 'Meta') pressedKey = 'CommandOrControl';
      if (pressedKey.length === 1) pressedKey = pressedKey.toUpperCase();

      return pressedKey === key;
    };

    const isInputFocused = (): boolean => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      return ['INPUT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable;
    };

    let cleanupGlobalInput: (() => void) | undefined;
    let cleanupUiohookStatus: (() => void) | undefined;
    let cleanupClipAudioGlobal: (() => void) | undefined;
    let cleanupClipVideoGlobal: (() => void) | undefined;
    let isUiohookActive = false;

    const electronApi = (window as any).electron;

    if (electronApi?.onGlobalInputEvent) {
      electronApi.isUiohookAvailable?.().then((available: boolean) => {
        isUiohookActive = !!available;
      }).catch(() => {});

      cleanupUiohookStatus = electronApi.onUiohookStatus?.((available: boolean) => {
        isUiohookActive = !!available;
      });

      cleanupGlobalInput = electronApi.onGlobalInputEvent((payload: any) => {
        const { keybinds } = useAppStore.getState();

        if (payload.type === 'keydown') {
          if (checkShortcut(payload, keybinds.mute)) {
            handleToggleMute();
          } else if (checkShortcut(payload, keybinds.deafen)) {
            handleToggleDeafen();
          } else if (checkShortcut(payload, keybinds.pushToTalk)) {
            handlePTTDown();
          } else if (keybinds.clipAudio && checkShortcut(payload, keybinds.clipAudio)) {
            handleClipAudio();
          } else if (keybinds.clipVideo && checkShortcut(payload, keybinds.clipVideo)) {
            handleClipVideo();
          }
        } else if (payload.type === 'keyup') {
          const { keybinds, isPTTActive } = useAppStore.getState();
          if (checkShortcut(payload, keybinds.pushToTalk) || (isPTTActive && (
            (keybinds.pushToTalk?.includes('CommandOrControl') && (payload.key === 'Control' || payload.key === 'Meta' || payload.key === 'CommandOrControl')) ||
            (keybinds.pushToTalk?.includes('Alt') && payload.key === 'Alt') ||
            (keybinds.pushToTalk?.includes('Shift') && payload.key === 'Shift')
          ))) {
            handlePTTUp();
          }
        } else if (payload.type === 'mousedown') {
          const { keybinds: kb, isPTTActive, connectedVoiceChannelId } = useAppStore.getState();
          const fakeEvt = { key: payload.button ?? '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

          if (checkShortcut(fakeEvt, kb.mute)) {
            handleToggleMute();
          } else if (checkShortcut(fakeEvt, kb.deafen)) {
            handleToggleDeafen();
          } else if (checkShortcut(fakeEvt, kb.pushToTalk)) {
            if (!isPTTActive && connectedVoiceChannelId) {
              playPTTActivateSound();
              useAppStore.getState().setIsPTTActive(true);
            }
          } else if (kb.clipAudio && checkShortcut(fakeEvt, kb.clipAudio)) {
            handleClipAudio();
          } else if (kb.clipVideo && checkShortcut(fakeEvt, kb.clipVideo)) {
            handleClipVideo();
          }
        } else if (payload.type === 'mouseup') {
          const { keybinds: kb, isPTTActive } = useAppStore.getState();
          const fakeEvt = { key: payload.button ?? '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

          if (checkShortcut(fakeEvt, kb.pushToTalk) && isPTTActive) {
            playPTTDeactivateSound();
            useAppStore.getState().setIsPTTActive(false);
          }
        }
      });

      electronApi.onToggleMute?.(handleToggleMute);
      electronApi.onToggleDeafen?.(handleToggleDeafen);
      electronApi.onDisconnectVoice?.(handleDisconnectVoice);
      cleanupClipAudioGlobal = electronApi.onClipAudioGlobal?.(handleClipAudio);
      cleanupClipVideoGlobal = electronApi.onClipVideoGlobal?.(handleClipVideo);
      electronApi.updateShortcuts?.(useAppStore.getState().keybinds);
    } else if (electronApi) {
      electronApi.onToggleMute?.(handleToggleMute);
      electronApi.onToggleDeafen?.(handleToggleDeafen);
      electronApi.onDisconnectVoice?.(handleDisconnectVoice);
      cleanupClipAudioGlobal = electronApi.onClipAudioGlobal?.(handleClipAudio);
      cleanupClipVideoGlobal = electronApi.onClipVideoGlobal?.(handleClipVideo);
      electronApi.updateShortcuts?.(useAppStore.getState().keybinds);
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isUiohookActive) return;

      const { keybinds } = useAppStore.getState();
      const inInput = isInputFocused();
      const isPrintable = !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1;

      if (checkShortcut(e, keybinds.mute)) {
        if (inInput && isPrintable) return;
        e.preventDefault();
        handleToggleMute();
      } else if (checkShortcut(e, keybinds.deafen)) {
        if (inInput && isPrintable) return;
        e.preventDefault();
        handleToggleDeafen();
      } else if (checkShortcut(e, keybinds.pushToTalk)) {
        if (inInput && isPrintable) return;
        handlePTTDown();
      } else if (keybinds.clipAudio && checkShortcut(e, keybinds.clipAudio)) {
        if (inInput && isPrintable) return;
        e.preventDefault();
        handleClipAudio();
      } else if (keybinds.clipVideo && checkShortcut(e, keybinds.clipVideo)) {
        if (inInput && isPrintable) return;
        e.preventDefault();
        handleClipVideo();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isUiohookActive) return;
      const { keybinds, isPTTActive } = useAppStore.getState();
      if (checkShortcut(e, keybinds.pushToTalk) || (isPTTActive && (
        (keybinds.pushToTalk?.includes('CommandOrControl') && (e.key === 'Control' || e.key === 'Meta')) ||
        (keybinds.pushToTalk?.includes('Alt') && e.key === 'Alt') ||
        (keybinds.pushToTalk?.includes('Shift') && e.key === 'Shift')
      ))) {
        handlePTTUp();
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (isUiohookActive) return;

      const buttonMap: Record<number, string> = {
        1: 'Mouse Middle',
        3: 'Mouse Back',
        4: 'Mouse Forward',
      };
      const buttonName = buttonMap[e.button];
      if (!buttonName) return;

      const { keybinds } = useAppStore.getState();
      if (checkShortcut({ key: buttonName }, keybinds.mute)) {
        e.preventDefault();
        handleToggleMute();
      } else if (checkShortcut({ key: buttonName }, keybinds.deafen)) {
        e.preventDefault();
        handleToggleDeafen();
      } else if (checkShortcut({ key: buttonName }, keybinds.pushToTalk)) {
        handlePTTDown();
      } else if (keybinds.clipAudio && checkShortcut({ key: buttonName }, keybinds.clipAudio)) {
        e.preventDefault();
        handleClipAudio();
      } else if (keybinds.clipVideo && checkShortcut({ key: buttonName }, keybinds.clipVideo)) {
        e.preventDefault();
        handleClipVideo();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (isUiohookActive) return;

      const buttonMap: Record<number, string> = {
        1: 'Mouse Middle',
        3: 'Mouse Back',
        4: 'Mouse Forward',
      };
      const buttonName = buttonMap[e.button];
      if (!buttonName) return;

      const { keybinds } = useAppStore.getState();
      if (checkShortcut({ key: buttonName }, keybinds.pushToTalk)) {
        handlePTTUp();
      }
    };

    const handleWindowBlur = () => {
      if (!isUiohookActive && useAppStore.getState().isPTTActive) {
        handlePTTUp();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      cleanupGlobalInput?.();
      cleanupUiohookStatus?.();
      cleanupClipAudioGlobal?.();
      cleanupClipVideoGlobal?.();

      if (electronApi) {
        electronApi.removeToggleMute?.(handleToggleMute);
        electronApi.removeToggleDeafen?.(handleToggleDeafen);
        electronApi.removeDisconnectVoice?.(handleDisconnectVoice);
      }

      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, []);

  const isLocalSpeaking = useAppStore((state) =>
    user?.id ? !!state.speakingUsers[user.id] : false
  );

  useEffect(() => {
    if (!(window as any).electron?.updateTray) return;

    (window as any).electron.updateTray({
      inVoice: !!connectedVoiceChannelId,
      isMuted: isVoiceMuted,
      isDeafened,
      isSpeaking:
        !!connectedVoiceChannelId &&
        !isVoiceMuted &&
        !isDeafened &&
        isLocalSpeaking,
    });
  }, [connectedVoiceChannelId, isVoiceMuted, isDeafened, isLocalSpeaking]);

  const userId = user?.id;

  useEffect(() => {
    if (!userId) {
      useAppStore.getState().setGlobalAnnouncement(null);
      if (socket.connected) {
        socket.disconnect();
      }
      return;
    }

    const handleConnect = () => {
      socket.emit('identify', userId);
    };

    socket.on('connect', handleConnect);

    if (socket.connected) {
      handleConnect();
    } else {
      socket.connect();
    }

    import('./lib/usePushNotifications').then(({ subscribeToPush }) => {
      subscribeToPush(userId);
    });

    const handleOnlineUsers = (userIds: string[]) => {
      setOnlineUserIds(userIds);
    };

    const handleVoiceParticipantsUpdate = (data: { channelId: string; participants: any[] }) => {
      if (data?.channelId && Array.isArray(data?.participants)) {
        useAppStore.getState().setVoiceParticipants(data.channelId, data.participants);
      }
    };

    const handleVoiceRecordingUpdate = (data: { channelId: string; recording: any }) => {
      if (data?.channelId) {
        useAppStore.getState().setActiveVoiceRecording(data.channelId, data.recording || null);
      }
    };

    const handleGlobalAnnouncement = (announcement: any) => {
      useAppStore.getState().setGlobalAnnouncement(announcement || null);
    };

    socket.on('online-users', handleOnlineUsers);
    socket.on('voice-participants-update', handleVoiceParticipantsUpdate);
    socket.on('voice-recording-updated', handleVoiceRecordingUpdate);
    socket.on('global-announcement', handleGlobalAnnouncement);

    const pendingInvite = getPendingInvite();
    if (pendingInvite) {
      clearPendingInvite();
      const latestUser = useAuthStore.getState().user;
      if (latestUser) joinServerWithInvite(pendingInvite, latestUser);
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('online-users', handleOnlineUsers);
      socket.off('voice-participants-update', handleVoiceParticipantsUpdate);
      socket.off('voice-recording-updated', handleVoiceRecordingUpdate);
      socket.off('global-announcement', handleGlobalAnnouncement);
    };
  }, [userId, setOnlineUserIds, addNotification, t, joinServerWithInvite]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const relevantProfileIds = new Set<string>([user.id]);

    const fetchProfile = async () => {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle();
      if (cancelled) return;

      if (data) {
        setCurrentUserProfile(data);
        useAppStore.getState().setGlobalProfile(data);

        const updates: any = {};
        if (user.email && data.email !== user.email) {
          updates.email = user.email;
        }
        const superadminEmail = import.meta.env.VITE_SUPERADMIN_EMAIL || 'admin@example.com';
        if (user.email === superadminEmail && (!data.is_super_admin || !data.can_create_servers)) {
          updates.is_super_admin = true;
          updates.can_create_servers = true;
          updates.max_servers = 100;
        }

        if (Object.keys(updates).length > 0) {
          supabase.from('profiles').update(updates).eq('id', user.id).then();
        }
      } else if (!error || error.code === 'PGRST116') {
        const superadminEmail = import.meta.env.VITE_SUPERADMIN_EMAIL || 'admin@example.com';
        const isSuperadmin = user.email === superadminEmail;
        const { data: upsertedData } = await supabase
          .from('profiles')
          .upsert({
            id: user.id,
            username:
              user.user_metadata?.username ||
              user.user_metadata?.full_name ||
              user.user_metadata?.name ||
              user.email?.split('@')[0],
            avatar_url: user.user_metadata?.avatar_url || user.user_metadata?.picture || '',
            email: user.email,
            status: 'online',
            is_super_admin: isSuperadmin,
            can_create_servers: isSuperadmin,
            max_servers: isSuperadmin ? 100 : 1,
          })
          .select()
          .maybeSingle();

        if (!cancelled && upsertedData) {
          setCurrentUserProfile(upsertedData);
          useAppStore.getState().setGlobalProfile(upsertedData);
        }
      }
    };

    const fetchRelevantProfiles = async () => {
      const [{ data: memberships }, { data: dms }] = await Promise.all([
        supabase.from('server_members').select('server_id').eq('user_id', user.id),
        supabase.from('dms').select('participants').contains('participants', [user.id]),
      ]);
      if (cancelled) return;

      const serverIds = (memberships || []).map((m) => m.server_id);
      if (serverIds.length > 0) {
        useAppStore.getState().setJoinedServerIds(serverIds);
      }

      const userIdsSet = new Set<string>([user.id]);
      (dms || []).forEach((dm: any) => {
        (dm.participants || []).forEach((pid: string) => userIdsSet.add(pid));
      });

      if (serverIds.length > 0) {
        const { data: serverMembers } = await supabase
          .from('server_members')
          .select('user_id')
          .in('server_id', serverIds);
        if (cancelled) return;
        (serverMembers || []).forEach((m) => userIdsSet.add(m.user_id));
      }

      userIdsSet.forEach((id) => relevantProfileIds.add(id));
      const userIds = Array.from(userIdsSet);
      if (userIds.length === 0) return;

      const { data: profiles } = await supabase
        .from('profiles')
        .select('*')
        .in('id', userIds);

      if (!cancelled && profiles) {
        useAppStore.getState().setGlobalProfiles(profiles);
      }
    };

    Promise.all([
      fetchProfile(),
      fetchRelevantProfiles(),
      useAppStore.getState().refreshUnreadNotifications(user.id, true),
    ]);

    const handleNotificationsRead = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      useAppStore.getState().markLocalNotificationsRead(detail);
      void useAppStore.getState().refreshUnreadNotifications(user.id, true);
    };
    window.addEventListener('drocsid:notifications-read', handleNotificationsRead);

    const channelName = `global_profiles_listener_${user.id}`;
    supabase.getChannels().forEach((c) => {
      if (c.topic === `realtime:${channelName}`) {
        supabase.removeChannel(c);
      }
    });

    const hasDisplayProfileChanged = (prev: any, next: any) => {
      if (!prev) return true;
      return (
        prev.username !== next.username ||
        prev.display_name !== next.display_name ||
        prev.avatar_url !== next.avatar_url ||
        prev.status !== next.status ||
        prev.custom_status !== next.custom_status ||
        prev.bio !== next.bio ||
        prev.force_voice_move !== next.force_voice_move ||
        prev.is_super_admin !== next.is_super_admin ||
        prev.can_create_servers !== next.can_create_servers ||
        prev.max_servers !== next.max_servers
      );
    };

    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profiles',
        },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const oldId = (payload.old as any)?.id;
            if (oldId) {
              useAppStore.getState().removeGlobalProfile(oldId);
            }
            return;
          }

          const incoming = payload.new as any;
          if (!incoming || !incoming.id) return;

          const state = useAppStore.getState();
          const existing = state.globalProfiles[incoming.id];
          const isRelevant =
            incoming.id === user.id ||
            relevantProfileIds.has(incoming.id) ||
            Boolean(existing);

          if (!isRelevant) return;

          if (incoming.id === user.id) {
            setCurrentUserProfile((prev: any) => ({ ...prev, ...incoming }));
          }

          if (hasDisplayProfileChanged(existing, incoming)) {
            state.setGlobalProfile(incoming);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          void useAppStore.getState().refreshUnreadNotifications(user.id, true);
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      window.removeEventListener('drocsid:notifications-read', handleNotificationsRead);
      supabase.removeChannel(channel);
    };
  }, [userId, setCurrentUserProfile]);

  useEffect(() => {
    initClickAnchorTracker();
    // Check current session immediately on mount
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setUser(session.user);
      }
      setAuthReady(true);
    }).catch((err) => {
      console.error('Failed to get initial auth session:', err);
      setAuthReady(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      console.log('Auth Event:', event);

      if (session?.user) {
        setUser(session.user);
      } else {
        setUser(null);
        setCurrentUserProfile(null);
        if (socket.connected) {
          socket.disconnect();
        }
      }

      setAuthReady(true);
    });

    return () => subscription.unsubscribe();
  }, [setUser, setCurrentUserProfile, setAuthReady]);

  const isInIframe = window.self !== window.top;

  if (!isAuthReady || isInstanceSettingsOpen) {
    return (
      <div className="min-h-screen bg-[#1e1f22] flex flex-col items-center justify-center p-4">
        <div className="flex flex-col items-center max-w-md w-full bg-[#313338] p-6 rounded-xl border border-[#1e1f22] text-center space-y-6 shadow-xl">
          <div className="w-8 h-8 border-4 border-[#5865F2] border-t-transparent rounded-full animate-spin" />
          
          {showEmergency && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="space-y-4 w-full"
            >
              <p className="text-[#b5bac1] text-sm leading-relaxed">
                {t('setup.connectionTimeout')}
              </p>
              <button
                onClick={() => setIsInstanceSettingsOpen(true)}
                className="w-full py-2.5 px-4 bg-[#5865F2] hover:bg-[#4752c4] text-white font-medium rounded-lg transition-all"
              >
                {t('setup.reconfigureInstance')}
              </button>
            </motion.div>
          )}
        </div>
        
        {isInstanceSettingsOpen && (
          <InstanceSettingsModal
            isOpen={isInstanceSettingsOpen}
            onClose={() => setIsInstanceSettingsOpen(false)}
          />
        )}
      </div>
    );
  }

  if (!isInstanceValid) {
    return (
      <>
        <InstanceSetupScreen />
        <Toaster />
      </>
    );
  }

  if (isInIframe) {
    return (
      <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 text-center">
        <div className="max-w-md w-full space-y-8">
          <div className="space-y-4">
            <h1 className="text-4xl font-bold text-white tracking-tight">
              {t('app.readyToChat')}
            </h1>
            <p className="text-zinc-400 text-lg">
              {t('app.openInNewTab')}
            </p>
          </div>

          <button
            onClick={() => window.open(window.location.href, '_blank')}
            className="w-full py-4 px-6 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] shadow-xl shadow-indigo-500/20 flex items-center justify-center gap-3"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
              />
            </svg>
            {t('app.launchApp')}
          </button>

          <p className="text-zinc-500 text-sm">
            {t('app.secureLogin')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Toaster />
      <GlobalTooltipProvider />
      <ElectronVoiceOverlaySync />
      <Routes>
        <Route path="/download" element={<DownloadPage />} />
        <Route path="*" element={<MainAppContent />} />
      </Routes>
    </>
  );
}