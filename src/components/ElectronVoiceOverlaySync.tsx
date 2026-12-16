import { useEffect, useRef } from 'react';
import { useAppStore } from '../store/appStore';
import { useAuthStore } from '../store/authStore';
import { supabase } from '../supabase';

export default function ElectronVoiceOverlaySync() {
  const lastSignatureRef = useRef<string>('');
  const resolvedChannelNamesRef = useRef<Record<string, string>>({});
  const fetchingChannelIdRef = useRef<string | null>(null);

  useEffect(() => {
    const updateOverlay = window.electron?.updateVoiceOverlay;
    if (typeof updateOverlay !== 'function') return;

    const resolveChannelName = (channelId: string | null): string => {
      if (!channelId) return '';
      const appState = useAppStore.getState();

      for (const entry of Object.values(appState.serverDataCache) as any[]) {
        const found = entry?.channels?.find((c: any) => c.id === channelId);
        if (found?.name) return found.name;
      }

      for (const chs of Object.values(appState.serverChannels) as any[][]) {
        const found = (chs || []).find((c: any) => c.id === channelId);
        if (found?.name) return found.name;
      }

      if (resolvedChannelNamesRef.current[channelId]) {
        return resolvedChannelNamesRef.current[channelId];
      }

      if (fetchingChannelIdRef.current !== channelId) {
        fetchingChannelIdRef.current = channelId;
        void (async () => {
          try {
            const { data: ch } = await supabase
              .from('channels')
              .select('name')
              .eq('id', channelId)
              .maybeSingle();

            if (ch?.name) {
              resolvedChannelNamesRef.current[channelId] = ch.name;
              pushOverlayState();
              return;
            }

            const { data: dm } = await supabase
              .from('dms')
              .select('id, name, participants')
              .eq('id', channelId)
              .maybeSingle();

            if (dm) {
              if (dm.name) {
                resolvedChannelNamesRef.current[channelId] = dm.name;
              } else {
                const me = useAuthStore.getState().user?.id;
                const otherIds = (dm.participants || []).filter((id: string) => id && id !== me);
                if (otherIds.length > 0) {
                  await useAppStore.getState().ensureProfilesLoaded(otherIds);
                  const profiles = useAppStore.getState().globalProfiles;
                  const names = otherIds
                    .map((id: string) => profiles[id]?.username || profiles[id]?.display_name)
                    .filter(Boolean);
                  resolvedChannelNamesRef.current[channelId] = names.join(', ') || 'Appel privé';
                } else {
                  resolvedChannelNamesRef.current[channelId] = 'Appel privé';
                }
              }
              pushOverlayState();
            }
          } catch {
            // ignore transient lookup failures
          } finally {
            if (fetchingChannelIdRef.current === channelId) {
              fetchingChannelIdRef.current = null;
            }
          }
        })();
      }

      return appState.connectedVoiceServerId ? 'Salon vocal' : 'Appel privé';
    };

    const pushOverlayState = () => {
      const appState = useAppStore.getState();
      const authState = useAuthStore.getState();
      const currentUser = authState.user;

      const enabled = appState.appSettings.voiceOverlayEnabled !== false;
      const onlyWhenUnfocused = appState.appSettings.voiceOverlayOnlyWhenUnfocused !== false;
      const position = appState.appSettings.voiceOverlayPosition || 'top-left';
      const opacity =
        typeof appState.appSettings.voiceOverlayOpacity === 'number'
          ? appState.appSettings.voiceOverlayOpacity
          : 0.72;

      const channelId = currentUser ? appState.connectedVoiceChannelId : null;
      const inVoice = Boolean(currentUser && channelId);

      if (!enabled || !inVoice || !channelId) {
        const emptyPayload = {
          enabled,
          onlyWhenUnfocused,
          position,
          opacity,
          inVoice: false,
          channelName: '',
          participants: [],
        };
        const sig = JSON.stringify(emptyPayload);
        if (sig !== lastSignatureRef.current) {
          lastSignatureRef.current = sig;
          updateOverlay(emptyPayload);
        }
        return;
      }

      const rawParticipants = appState.voiceParticipants[channelId] || [];
      const participants = rawParticipants.map((p) => {
        const isCurrentUser = p.id === currentUser!.id;
        const profile = appState.globalProfiles[p.id];
        const isMuted = isCurrentUser ? appState.isVoiceMuted : Boolean(p.isMuted);
        const isDeafened = isCurrentUser ? appState.isDeafened : Boolean(p.isDeafened);
        const isStreaming = isCurrentUser
          ? appState.isScreenSharing
          : Boolean(p.isStreaming || appState.remoteScreenShares[p.id]);
        const isSpeaking =
          Boolean(appState.speakingUsers[p.id]) && !isMuted && !isDeafened;

        return {
          id: p.id,
          name: profile?.username || profile?.display_name || p.name || 'Utilisateur',
          avatarUrl: profile?.avatar_url || p.avatarUrl || '',
          isMuted,
          isDeafened,
          isStreaming,
          isSpeaking,
        };
      });

      const payload = {
        enabled,
        onlyWhenUnfocused,
        position,
        opacity,
        inVoice: true,
        channelName: resolveChannelName(channelId),
        participants,
      };

      const sig = JSON.stringify(payload);
      if (sig !== lastSignatureRef.current) {
        lastSignatureRef.current = sig;
        updateOverlay(payload);
      }
    };

    pushOverlayState();

    const unsubApp = useAppStore.subscribe(() => {
      pushOverlayState();
    });
    const unsubAuth = useAuthStore.subscribe(() => {
      pushOverlayState();
    });

    return () => {
      unsubApp();
      unsubAuth();
      lastSignatureRef.current = '';
      updateOverlay({
        enabled: false,
        onlyWhenUnfocused: true,
        position: 'top-left',
        opacity: 0.72,
        inVoice: false,
        channelName: '',
        participants: [],
      });
    };
  }, []);

  return null;
}
