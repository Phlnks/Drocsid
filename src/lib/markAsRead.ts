import { supabase } from '../supabase';
import { useAuthStore } from '../store/authStore';
import socket from './socket';

function parseNotificationData(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? raw : {};
}

function dispatchReadEvent(detail: {
  serverId?: string;
  channelId?: string;
  dmId?: string;
  allDms?: boolean;
}) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('drocsid:notifications-read', { detail }));
  }
}

async function markNotificationsReadByIds(ids: string[]) {
  if (ids.length === 0) return;
  const { error } = await supabase
    .from('notifications')
    .update({ read: true })
    .in('id', ids);

  if (error) {
    console.error('Error marking notifications as read:', error);
  }
}

async function updateProfileLastRead(
  userId: string,
  entries: Record<string, number>
): Promise<void> {
  const keys = Object.keys(entries);
  if (keys.length === 0) return;

  const { data: profile } = await supabase
    .from('profiles')
    .select('last_read')
    .eq('id', userId)
    .maybeSingle();

  const currentLastRead =
    profile?.last_read && typeof profile.last_read === 'object'
      ? profile.last_read
      : {};

  const newLastRead = { ...currentLastRead, ...entries };

  const { error } = await supabase
    .from('profiles')
    .update({ last_read: newLastRead })
    .eq('id', userId);

  if (error) {
    console.error('Error updating profiles.last_read:', error);
    return;
  }

  useAuthStore.getState().setCurrentUserProfile((prev: any) => ({
    ...(prev || {}),
    last_read: newLastRead,
  }));
}

export async function markChannelAsRead(
  userId: string,
  channelId: string,
  serverId?: string
): Promise<boolean> {
  if (!userId || !channelId) return false;
  const now = Date.now();

  try {
    await updateProfileLastRead(userId, { [channelId]: now });

    const { data: unreadNotifs } = await supabase
      .from('notifications')
      .select('id, data')
      .eq('user_id', userId)
      .eq('read', false);

    const matchingIds = (unreadNotifs || [])
      .filter((n) => {
        const data = parseNotificationData(n.data);
        return (
          data.channel_id === channelId || data.channelId === channelId
        );
      })
      .map((n) => n.id);

    await markNotificationsReadByIds(matchingIds);
    dispatchReadEvent({ channelId, serverId });
    return true;
  } catch (error) {
    console.error('Error marking channel as read:', error);
    return false;
  }
}

export async function markServerAsRead(
  userId: string,
  serverId: string,
  onlyIfUnread = false
): Promise<boolean> {
  if (!userId || !serverId) return false;
  const now = Date.now();

  try {
    const [{ data: channels }, { data: unreadNotifs }, { data: profile }] =
      await Promise.all([
        supabase
          .from('channels')
          .select('id, type, last_message_at')
          .eq('server_id', serverId),
        supabase
          .from('notifications')
          .select('id, type, data')
          .eq('user_id', userId)
          .eq('read', false),
        supabase
          .from('profiles')
          .select('last_read')
          .eq('id', userId)
          .maybeSingle(),
      ]);

    const currentLastRead =
      profile?.last_read && typeof profile.last_read === 'object'
        ? profile.last_read
        : {};

    const textChannels = (channels || []).filter(
      (c: any) => !c.type || c.type === 'TEXT'
    );
    const channelIdSet = new Set((channels || []).map((c: any) => c.id));

    const matchingNotifIds = (unreadNotifs || [])
      .filter((n) => {
        const data = parseNotificationData(n.data);
        return (
          data.server_id === serverId ||
          data.serverId === serverId ||
          (data.channel_id && channelIdSet.has(data.channel_id)) ||
          (data.channelId && channelIdSet.has(data.channelId))
        );
      })
      .map((n) => n.id);

    const hasUnreadChannel = textChannels.some((ch: any) => {
      if (!ch.last_message_at) return false;
      const readAt = currentLastRead[ch.id] || 0;
      return new Date(ch.last_message_at).getTime() > readAt;
    });

    if (onlyIfUnread && !hasUnreadChannel && matchingNotifIds.length === 0) {
      return false;
    }

    const entries: Record<string, number> = {};
    for (const ch of textChannels) {
      entries[ch.id] = now;
    }

    if (Object.keys(entries).length > 0) {
      const newLastRead = { ...currentLastRead, ...entries };
      const { error } = await supabase
        .from('profiles')
        .update({ last_read: newLastRead })
        .eq('id', userId);

      if (!error) {
        useAuthStore.getState().setCurrentUserProfile((prev: any) => ({
          ...(prev || {}),
          last_read: newLastRead,
        }));
      }
    }

    await markNotificationsReadByIds(matchingNotifIds);
    dispatchReadEvent({ serverId });
    return true;
  } catch (error) {
    console.error('Error marking server as read:', error);
    return false;
  }
}

export async function markDmAsRead(
  userId: string,
  dmId: string
): Promise<boolean> {
  if (!userId || !dmId) return false;
  const now = Date.now();

  try {
    await updateProfileLastRead(userId, { [dmId]: now });

    socket.emit('dm-read', {
      dmId,
      userId,
      timestamp: now,
    });

    const { data: unreadNotifs } = await supabase
      .from('notifications')
      .select('id, data')
      .eq('user_id', userId)
      .eq('read', false);

    const matchingIds = (unreadNotifs || [])
      .filter((n) => {
        const data = parseNotificationData(n.data);
        return (
          data.channel_id === dmId ||
          data.channelId === dmId ||
          data.dm_id === dmId ||
          data.dmId === dmId
        );
      })
      .map((n) => n.id);

    await markNotificationsReadByIds(matchingIds);
    dispatchReadEvent({ dmId });
    return true;
  } catch (error) {
    console.error('Error marking DM as read:', error);
    return false;
  }
}

export async function markAllDmsAsRead(
  userId: string,
  onlyIfUnread = false
): Promise<boolean> {
  if (!userId) return false;
  const now = Date.now();

  try {
    const [{ data: dms }, { data: unreadNotifs }, { data: profile }] =
      await Promise.all([
        supabase
          .from('dms')
          .select('id, last_message_at')
          .contains('participants', [userId]),
        supabase
          .from('notifications')
          .select('id, type, data')
          .eq('user_id', userId)
          .eq('read', false),
        supabase
          .from('profiles')
          .select('last_read')
          .eq('id', userId)
          .maybeSingle(),
      ]);

    const currentLastRead =
      profile?.last_read && typeof profile.last_read === 'object'
        ? profile.last_read
        : {};

    const dmList = dms || [];
    const dmIdSet = new Set(dmList.map((d: any) => d.id));

    const matchingNotifIds = (unreadNotifs || [])
      .filter((n) => {
        const data = parseNotificationData(n.data);
        return (
          n.type === 'dm' ||
          data.is_dm === true ||
          (data.channel_id && dmIdSet.has(data.channel_id)) ||
          (data.channelId && dmIdSet.has(data.channelId)) ||
          (data.dm_id && dmIdSet.has(data.dm_id))
        );
      })
      .map((n) => n.id);

    let hasUnreadDm = dmList.some((dm: any) => {
      if (!dm.last_message_at) return false;
      const readAt = currentLastRead[dm.id] || 0;
      return new Date(dm.last_message_at).getTime() > readAt;
    });

    if (onlyIfUnread && !hasUnreadDm && matchingNotifIds.length === 0 && dmList.length > 0) {
      const dmIds = dmList.map((d: any) => d.id);
      const { data: recentDmMsgs } = await supabase
        .from('dm_messages')
        .select('dm_id, created_at')
        .in('dm_id', dmIds)
        .neq('author_id', userId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (recentDmMsgs) {
        hasUnreadDm = recentDmMsgs.some((m: any) => {
          const readAt = currentLastRead[m.dm_id] || 0;
          return new Date(m.created_at).getTime() > readAt;
        });
      }
    }

    if (onlyIfUnread && !hasUnreadDm && matchingNotifIds.length === 0) {
      return false;
    }

    const entries: Record<string, number> = {};
    for (const dm of dmList) {
      entries[dm.id] = now;
    }

    if (Object.keys(entries).length > 0) {
      const newLastRead = { ...currentLastRead, ...entries };
      const { error } = await supabase
        .from('profiles')
        .update({ last_read: newLastRead })
        .eq('id', userId);

      if (!error) {
        useAuthStore.getState().setCurrentUserProfile((prev: any) => ({
          ...(prev || {}),
          last_read: newLastRead,
        }));
      }

      for (const dm of dmList) {
        socket.emit('dm-read', {
          dmId: dm.id,
          userId,
          timestamp: now,
        });
      }
    }

    await markNotificationsReadByIds(matchingNotifIds);
    dispatchReadEvent({ allDms: true });
    return true;
  } catch (error) {
    console.error('Error marking all DMs as read:', error);
    return false;
  }
}
