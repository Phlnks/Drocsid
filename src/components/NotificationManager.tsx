import { useEffect } from 'react';
import { supabase } from '../supabase';
import { useAuthStore } from '../store/authStore';
import { useAppStore, resolveChannelNotifLevel } from '../store/appStore';
import { playMessageSound } from '../lib/sounds';

export default function NotificationManager() {
  const { user } = useAuthStore();
  const userId = user?.id;
  const desktopEnabled = useAppStore((s) => s.notificationSettings.desktop);
  const notifyChatMessages = useAppStore((s) => s.notificationSettings.notifyChatMessages);

  // Request Notification permission (web) without tearing down Realtime channels
  useEffect(() => {
    if (
      userId &&
      desktopEnabled &&
      'Notification' in window &&
      Notification.permission === 'default' &&
      !(window as any).electron
    ) {
      Notification.requestPermission();
    }
  }, [userId, desktopEnabled]);

  // 1) Notifications table subscription (stable per userId — never restarts on DM/channel switch)
  useEffect(() => {
    if (!userId) return;

    const showDesktopNotification = (title: string, body?: string) => {
      const { notificationSettings } = useAppStore.getState();
      if (!notificationSettings.desktop) return;
      if ((window as any).electron) {
        (window as any).electron.showNotification(title, body, '/favicon.png');
      } else if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body, icon: '/favicon.png', badge: '/favicon.png' });
      }
    };

    const notifChannelName = `global_notifs_${userId}`;
    supabase.getChannels().forEach((c) => {
      if (c.topic === `realtime:${notifChannelName}`) supabase.removeChannel(c);
    });

    const notifSub = supabase
      .channel(notifChannelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        async (payload) => {
          const n = payload.new as any;
          if (!n) return;

          const {
            selectedDmId,
            notificationSettings,
            mutedServers,
            mutedDms,
            serverNotifPrefs,
            channelNotifPrefs,
          } = useAppStore.getState();

          let nData = n.data;
          if (typeof nData === 'string') {
            try {
              nData = JSON.parse(nData);
            } catch {}
          }

          const serverId = nData?.server_id || n.server_id;
          const channelId = nData?.channel_id || n.channel_id;
          const isDmType = n.type === 'dm' || (n.type === 'reply' && nData?.is_dm);

          // Apply 3-level server/channel notification preferences
          if (!isDmType && (serverId || channelId)) {
            const effectiveLevel = resolveChannelNotifLevel(
              channelId,
              serverId,
              channelNotifPrefs,
              serverNotifPrefs,
              mutedServers
            );
            if (effectiveLevel === 'muted') return;
            if (
              effectiveLevel === 'mentions' &&
              n.type !== 'mention' &&
              n.type !== 'reply'
            ) {
              return;
            }
          }

          // Apply notification preferences
          if (n.type === 'mention' && !notificationSettings.notifyMentions) return;
          if (isDmType && !notificationSettings.notifyDms) return;

          // For DMs, check if it's muted or currently being viewed
          if (isDmType && channelId) {
            if (mutedDms.includes(channelId)) return;
            const windowIsFocused = document.hasFocus();
            if (selectedDmId === channelId && windowIsFocused) return;
          }

          if (!n.notified) {
            if (notificationSettings.sounds && n.type !== 'reaction') {
              playMessageSound();
            }

            const authorName = nData?.author_name || n.author_name || 'Utilisateur';
            const content = nData?.content || n.content || '';

            let title = 'Notification';
            let finalContent = content;
            if (n.type === 'mention') title = `Mention de ${authorName}`;
            else if (n.type === 'reply') title = `${authorName} a répondu à votre message`;
            else if (n.type === 'dm') title = `Nouveau message de ${authorName}`;
            else if (n.type === 'reaction')
              title = `${authorName} a réagi à votre message : ${content}`;
            else if (n.type === 'friend_request') title = `Demande d'ami de ${authorName}`;
            else if (n.type === 'friend_accept') {
              title = `${authorName} a accepté votre demande d'ami`;
              finalContent = '';
            }

            showDesktopNotification(title, finalContent);

            supabase.from('notifications').update({ notified: true }).eq('id', n.id).then();
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(notifSub);
    };
  }, [userId]);

  // 2) Global Messages subscription (only active when notifyChatMessages is enabled)
  useEffect(() => {
    const messagesChannelName = userId ? `global_messages_${userId}` : null;
    if (messagesChannelName) {
      supabase.getChannels().forEach((c) => {
        if (c.topic === `realtime:${messagesChannelName}`) supabase.removeChannel(c);
      });
    }

    if (!userId || !notifyChatMessages || !messagesChannelName) return;

    const showDesktopNotification = (title: string, body?: string) => {
      const { notificationSettings } = useAppStore.getState();
      if (!notificationSettings.desktop) return;
      if ((window as any).electron) {
        (window as any).electron.showNotification(title, body, '/favicon.png');
      } else if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body, icon: '/favicon.png', badge: '/favicon.png' });
      }
    };

    const messagesSub = supabase
      .channel(messagesChannelName)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages' },
        async (payload) => {
          const state = useAppStore.getState();
          if (!state.notificationSettings.notifyChatMessages) return;

          const message = payload.new as any;
          if (!message || message.author_id === userId) return;

          // Ignore messages from servers the user is not a member of (when joinedServerIds is known)
          if (
            message.server_id &&
            state.joinedServerIds.length > 0 &&
            !state.joinedServerIds.includes(message.server_id)
          ) {
            return;
          }

          // Ignore servers/channels not set to 'all' notifications and currently focused channel
          const effectiveLevel = resolveChannelNotifLevel(
            message.channel_id,
            message.server_id,
            state.channelNotifPrefs,
            state.serverNotifPrefs,
            state.mutedServers
          );
          if (effectiveLevel !== 'all') return;
          if (state.selectedChannelId === message.channel_id && document.hasFocus()) return;

          // Resolve author name from in-memory globalProfiles first to avoid redundant DB queries
          let cachedProfile = message.author_id
            ? state.globalProfiles[message.author_id]
            : null;
          if (!cachedProfile && message.author_id) {
            const { data: profile } = await supabase
              .from('profiles')
              .select('id, username, display_name, avatar_url')
              .eq('id', message.author_id)
              .maybeSingle();
            if (profile) {
              cachedProfile = profile;
              useAppStore.getState().setGlobalProfile(profile);
            }
          }

          const authorName =
            cachedProfile?.display_name || cachedProfile?.username || 'Utilisateur';

          if (useAppStore.getState().notificationSettings.sounds) {
            playMessageSound();
          }

          showDesktopNotification(`Nouveau message de ${authorName}`, message.content);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(messagesSub);
    };
  }, [userId, notifyChatMessages]);

  return null;
}

