import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Hash,
  Volume2,
  MessageSquare,
  Compass,
  User,
  Loader2,
  CornerDownLeft,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { supabase } from '../supabase';
import { useAuthStore } from '../store/authStore';
import { useAppStore } from '../store/appStore';
import { useEscapeKey } from '../lib/useEscapeKey';
import { playConnectSound } from '../lib/sounds';
import UserAvatar from './ui/UserAvatar';

interface QuickSwitcherModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type SwitcherItemKind = 'channel' | 'voice' | 'server' | 'dm' | 'user';

interface SwitcherItem {
  key: string;
  kind: SwitcherItemKind;
  id: string;
  label: string;
  subtitle?: string;
  serverId?: string;
  avatarUrl?: string;
  status?: string;
  isUnread?: boolean;
  isActive?: boolean;
  sortScore?: number;
  raw?: any;
}

export default function QuickSwitcherModal({
  isOpen,
  onClose,
}: QuickSwitcherModalProps) {
  const { t } = useTranslation();
  const { user, currentUserProfile } = useAuthStore();
  const {
    selectedServerId,
    selectedChannelId,
    selectedDmId,
    connectedVoiceChannelId,
    onlineUserIds,
    setSelectedServerId,
    setSelectedChannelId,
    setSelectedDmId,
    setConnectedVoiceChannelId,
    setIsMobileNavOpen,
    addNotification,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<SwitcherItem[]>([]);
  const [dmsList, setDmsList] = useState<any[]>([]);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEscapeKey(isOpen, onClose, 65);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }

    setTimeout(() => {
      inputRef.current?.focus();
    }, 10);

    if (!user?.id) return;

    let cancelled = false;

    const loadQuickSwitcherData = async () => {
      setLoading(true);
      try {
        const [
          { data: memberRows },
          { data: dmRows },
          { data: allProfiles },
        ] = await Promise.all([
          supabase
            .from('server_members')
            .select('server_id, roles')
            .eq('user_id', user.id),
          supabase
            .from('dms')
            .select('*')
            .contains('participants', [user.id]),
          supabase
            .from('profiles')
            .select('id, username, display_name, avatar_url, status')
            .neq('id', user.id)
            .limit(200),
        ]);

        if (cancelled) return;

        const serverIds = (memberRows || []).map((m: any) => m.server_id);
        const memberByServer = new Map(
          (memberRows || []).map((m: any) => [m.server_id, m])
        );

        const store = useAppStore.getState();
        const servers: any[] = [];
        const channels: any[] = [];
        const roles: any[] = [];
        const missingServerIds: string[] = [];

        for (const sid of serverIds) {
          const cached = store.serverDataCache[sid];
          if (cached?.server) {
            servers.push(cached.server);
            channels.push(...(cached.channels || []));
            roles.push(...(cached.roles || []));
          } else {
            missingServerIds.push(sid);
          }
        }

        if (missingServerIds.length > 0) {
          const [
            { data: serversData },
            { data: channelsData },
            { data: rolesData },
          ] = await Promise.all([
            supabase.from('servers').select('*').in('id', missingServerIds),
            supabase.from('channels').select('*').in('server_id', missingServerIds),
            supabase.from('roles').select('*').in('server_id', missingServerIds),
          ]);
          if (cancelled) return;
          if (serversData) servers.push(...serversData);
          if (channelsData) channels.push(...channelsData);
          if (rolesData) roles.push(...rolesData);
        }

        const serverMap = new Map(servers.map((s) => [s.id, s]));
        const rolesByServer = new Map<string, any[]>();
        roles.forEach((r: any) => {
          const arr = rolesByServer.get(r.server_id) || [];
          arr.push(r);
          rolesByServer.set(r.server_id, arr);
        });

        const lastReadMap = currentUserProfile?.last_read || {};
        const nextItems: SwitcherItem[] = [];

        // 1. Direct Messages
        const dmParticipantIds = Array.from(
          new Set(
            (dmRows || []).flatMap((dm: any) =>
              (dm.participants || []).filter((id: string) => id !== user.id)
            )
          )
        );
        const profilesMap = new Map(
          Object.values(store.globalProfiles || {}).map((p: any) => [p.id, p])
        );
        (allProfiles || []).forEach((p: any) => {
          if (p?.id) profilesMap.set(p.id, { ...(profilesMap.get(p.id) || {}), ...p });
        });
        if (allProfiles && allProfiles.length > 0) {
          store.setGlobalProfiles(allProfiles);
        }
        const missingDmProfiles = dmParticipantIds.filter(
          (id) => !profilesMap.has(id)
        );
        if (missingDmProfiles.length > 0) {
          await store.ensureProfilesLoaded(missingDmProfiles);
          if (cancelled) return;
          const refreshed = useAppStore.getState().globalProfiles;
          missingDmProfiles.forEach((id) => {
            if (refreshed[id]) profilesMap.set(id, refreshed[id]);
          });
        }

        setDmsList(dmRows || []);
        const dmUserIdsWithExisting1on1 = new Set<string>();

        (dmRows || []).forEach((dm: any) => {
          const otherIds = (dm.participants || []).filter(
            (id: string) => id !== user.id
          );
          const isSelfDm =
            otherIds.length === 0 &&
            (dm.participants || []).includes(user.id);
          const isGroup = otherIds.length > 1;
          const otherUsers = otherIds
            .map((id: string) => profilesMap.get(id))
            .filter(Boolean);

          if (!isGroup && otherIds.length === 1) {
            dmUserIdsWithExisting1on1.add(otherIds[0]);
          }

          const label = isSelfDm
            ? t('friends.savedMessages', 'Mes notes')
            : isGroup
            ? otherUsers
                .map((u: any) => u.display_name || u.username)
                .join(', ') || t('common.group', 'Groupe')
            : otherUsers[0]?.display_name ||
              otherUsers[0]?.username ||
              t('common.user', 'Utilisateur');

          const primaryOther = otherUsers[0];
          const readAt = lastReadMap[dm.id] || 0;
          const isUnread =
            !!dm.last_message_at &&
            new Date(dm.last_message_at).getTime() > readAt &&
            selectedDmId !== dm.id;

          nextItems.push({
            key: `dm-${dm.id}`,
            kind: 'dm',
            id: dm.id,
            label,
            subtitle: isGroup
              ? t('friends.directMessages', 'MESSAGES PRIVÉS')
              : `@${primaryOther?.username || label}`,
            avatarUrl: isSelfDm ? 'SAVED_MESSAGES_ICON' : primaryOther?.avatar_url,
            status: primaryOther
              ? onlineUserIds.includes(primaryOther.id)
                ? primaryOther.status || 'online'
                : 'offline'
              : 'offline',
            isUnread,
            isActive: selectedDmId === dm.id,
            sortScore: isUnread ? 30 : 15,
            raw: dm,
          });
        });

        // 2. Channels (filtered by exact view permissions)
        const sortedChannels = [...channels].sort((a, b) => {
          if ((a.order || 0) !== (b.order || 0)) {
            return (a.order || 0) - (b.order || 0);
          }
          return a.id.localeCompare(b.id);
        });

        sortedChannels.forEach((ch: any) => {
          const srv = serverMap.get(ch.server_id);
          if (!srv) return;
          const isOwner = srv.owner_id === user.id;
          const sRoles = rolesByServer.get(ch.server_id) || [];
          const member = memberByServer.get(ch.server_id);

          let canView = isOwner;
          if (!canView) {
            const isRestricted = sRoles.some((r: any) =>
              r.permissions?.includes(`RESTRICT_CHANNEL_${ch.id}`)
            );
            let isAdmin = false;
            let isDenied = false;
            let isAllowed = false;

            if (member && Array.isArray(member.roles)) {
              if (member.roles.includes('owner')) {
                canView = true;
              } else {
                const uRoles = sRoles.filter((r: any) =>
                  member.roles.includes(r.id)
                );
                for (const role of uRoles) {
                  if (role.permissions?.includes('ADMINISTRATOR')) isAdmin = true;
                  if (role.permissions?.includes(`DENY_CHANNEL_${ch.id}`))
                    isDenied = true;
                  if (role.permissions?.includes(`ALLOW_CHANNEL_${ch.id}`))
                    isAllowed = true;
                }
              }
            }
            if (!canView) {
              if (isAdmin || isAllowed) canView = true;
              else if (isRestricted || isDenied) canView = false;
              else canView = true;
            }
          }

          if (!canView) return;

          const readAt = lastReadMap[ch.id] || 0;
          const isUnread =
            ch.type === 'TEXT' &&
            !!ch.last_message_at &&
            new Date(ch.last_message_at).getTime() > readAt &&
            selectedChannelId !== ch.id;

          nextItems.push({
            key: `channel-${ch.id}`,
            kind: ch.type === 'VOICE' ? 'voice' : 'channel',
            id: ch.id,
            serverId: ch.server_id,
            label: ch.name,
            subtitle: srv.name,
            isUnread,
            isActive: selectedChannelId === ch.id,
            sortScore: isUnread
              ? 35
              : ch.server_id === selectedServerId
              ? 20
              : 10,
            raw: ch,
          });
        });

        // 3. Servers
        servers.forEach((srv: any) => {
          nextItems.push({
            key: `server-${srv.id}`,
            kind: 'server',
            id: srv.id,
            label: srv.name,
            subtitle: t('quickSwitcher.serverType', 'Serveur'),
            avatarUrl: srv.icon_url,
            isActive: selectedServerId === srv.id && !selectedDmId,
            sortScore: 8,
            raw: srv,
          });
        });

        // 4. Other users (to start a new DM directly)
        (allProfiles || []).forEach((u: any) => {
          if (dmUserIdsWithExisting1on1.has(u.id)) return;
          const label = u.display_name || u.username || t('common.user');
          nextItems.push({
            key: `user-${u.id}`,
            kind: 'user',
            id: u.id,
            label,
            subtitle: `@${u.username || label}`,
            avatarUrl: u.avatar_url,
            status: onlineUserIds.includes(u.id) ? u.status || 'online' : 'offline',
            sortScore: 5,
            raw: u,
          });
        });

        setItems(nextItems);
      } catch (err) {
        console.error('[QuickSwitcher] Failed loading items:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadQuickSwitcherData();

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    user?.id,
    currentUserProfile?.last_read,
    onlineUserIds,
    selectedChannelId,
    selectedDmId,
    selectedServerId,
    t,
  ]);

  const filteredItems = useMemo(() => {
    const raw = query.trim();
    let mode: 'all' | 'channel' | 'dm' | 'server' = 'all';
    let term = raw.toLowerCase();

    if (raw.startsWith('#')) {
      mode = 'channel';
      term = raw.slice(1).trim().toLowerCase();
    } else if (raw.startsWith('@')) {
      mode = 'dm';
      term = raw.slice(1).trim().toLowerCase();
    } else if (raw.startsWith('*')) {
      mode = 'server';
      term = raw.slice(1).trim().toLowerCase();
    }

    const candidates = items.filter((item) => {
      if (mode === 'channel' && item.kind !== 'channel' && item.kind !== 'voice') {
        return false;
      }
      if (mode === 'dm' && item.kind !== 'dm' && item.kind !== 'user') {
        return false;
      }
      if (mode === 'server' && item.kind !== 'server') {
        return false;
      }
      if (!term) {
        // When search is empty, prioritize channels, DMs, and servers (skip cold user list clutter)
        return item.kind !== 'user' || mode === 'dm';
      }
      const haystack = `${item.label} ${item.subtitle || ''}`.toLowerCase();
      return haystack.includes(term);
    });

    return candidates
      .map((item) => {
        const lowerLabel = item.label.toLowerCase();
        let matchWeight = item.sortScore || 0;
        if (term) {
          if (lowerLabel === term) matchWeight += 100;
          else if (lowerLabel.startsWith(term)) matchWeight += 60;
          else if (lowerLabel.includes(term)) matchWeight += 30;
          else matchWeight += 10;
        }
        return { item, matchWeight };
      })
      .sort((a, b) => b.matchWeight - a.matchWeight)
      .slice(0, 40)
      .map((entry) => entry.item);
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, isOpen]);

  useEffect(() => {
    if (!listRef.current) return;
    const activeEl = listRef.current.querySelector(
      `[data-qs-index="${selectedIndex}"]`
    ) as HTMLElement | null;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const handleSelectItem = async (item: SwitcherItem) => {
    if (!item) return;

    if (item.kind === 'server') {
      setSelectedServerId(item.id);
      onClose();
      return;
    }

    if (item.kind === 'channel' && item.serverId) {
      setSelectedServerId(item.serverId);
      setSelectedChannelId(item.id);
      setIsMobileNavOpen(false);
      onClose();
      return;
    }

    if (item.kind === 'voice' && item.serverId) {
      if (connectedVoiceChannelId !== item.id) {
        playConnectSound();
      }
      setSelectedServerId(item.serverId);
      setSelectedChannelId(item.id);
      setConnectedVoiceChannelId(item.id, item.serverId);
      setIsMobileNavOpen(false);
      onClose();
      return;
    }

    if (item.kind === 'dm') {
      setSelectedDmId(item.id);
      setIsMobileNavOpen(false);
      onClose();
      return;
    }

    if (item.kind === 'user' && user?.id) {
      const existingDm = dmsList.find(
        (dm: any) =>
          dm.participants &&
          dm.participants.length === 2 &&
          dm.participants.includes(item.id) &&
          dm.participants.includes(user.id) &&
          dm.participants[0] !== dm.participants[1]
      );
      if (existingDm) {
        setSelectedDmId(existingDm.id);
        setIsMobileNavOpen(false);
        onClose();
        return;
      }

      try {
        const { data: newDm, error } = await supabase
          .from('dms')
          .insert({ participants: [user.id, item.id] })
          .select()
          .maybeSingle();
        if (error || !newDm) throw error || new Error('Failed to create DM');
        setSelectedDmId(newDm.id);
        setIsMobileNavOpen(false);
        onClose();
      } catch (err) {
        console.error('[QuickSwitcher] Failed creating DM:', err);
        addNotification(t('common.errorOccurred'), 'error');
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filteredItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(
        (prev) => (prev - 1 + filteredItems.length) % filteredItems.length
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredItems[selectedIndex];
      if (target) {
        void handleSelectItem(target);
      }
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] bg-black/60 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-zinc-900 border border-zinc-700/80 rounded-xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100">
        {/* Search Header */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-zinc-800 bg-zinc-950/60">
          <Search className="w-5 h-5 text-indigo-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t(
              'quickSwitcher.placeholder',
              'Où veux-tu aller ? (#salon, @utilisateur, *serveur)'
            )}
            className="flex-1 bg-transparent text-zinc-100 text-base placeholder:text-zinc-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-zinc-500 hover:text-zinc-200 p-1 rounded"
              title={t('common.close', 'Fermer')}
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold text-zinc-400 bg-zinc-800 border border-zinc-700 rounded">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div
          ref={listRef}
          className="max-h-[380px] overflow-y-auto custom-scrollbar p-2 space-y-0.5"
        >
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-10 text-zinc-400 gap-2 text-sm">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>{t('common.loading', 'Chargement...')}</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-10 text-center text-zinc-500 text-sm">
              {t('quickSwitcher.noResults', 'Aucun salon, serveur ou conversation trouvé.')}
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-qs-index={idx}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => void handleSelectItem(item)}
                  className={clsx(
                    'w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left transition-colors',
                    isSelected
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-200 hover:bg-zinc-800/80'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {item.kind === 'channel' ? (
                      <div
                        className={clsx(
                          'w-7 h-7 rounded-md flex items-center justify-center shrink-0',
                          isSelected
                            ? 'bg-white/15 text-white'
                            : 'bg-zinc-800 text-zinc-400'
                        )}
                      >
                        <Hash className="w-4 h-4" />
                      </div>
                    ) : item.kind === 'voice' ? (
                      <div
                        className={clsx(
                          'w-7 h-7 rounded-md flex items-center justify-center shrink-0',
                          isSelected
                            ? 'bg-white/15 text-white'
                            : 'bg-zinc-800 text-zinc-400'
                        )}
                      >
                        <Volume2 className="w-4 h-4" />
                      </div>
                    ) : item.kind === 'server' ? (
                      item.avatarUrl ? (
                        <img
                          src={item.avatarUrl}
                          alt={item.label}
                          className="w-7 h-7 rounded-lg object-cover shrink-0"
                        />
                      ) : (
                        <div
                          className={clsx(
                            'w-7 h-7 rounded-lg flex items-center justify-center shrink-0 font-bold text-xs',
                            isSelected
                              ? 'bg-white/20 text-white'
                              : 'bg-zinc-800 text-zinc-300'
                          )}
                        >
                          {item.label?.slice(0, 2).toUpperCase() || (
                            <Compass className="w-4 h-4" />
                          )}
                        </div>
                      )
                    ) : item.kind === 'dm' ? (
                      <UserAvatar
                        user={{
                          username: item.label,
                          avatar_url: item.avatarUrl,
                          status: item.status || 'offline',
                        }}
                        size="sm"
                      />
                    ) : (
                      <UserAvatar
                        user={{
                          username: item.label,
                          avatar_url: item.avatarUrl,
                          status: item.status || 'offline',
                        }}
                        size="sm"
                      />
                    )}

                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        className={clsx(
                          'font-medium truncate text-sm',
                          item.isUnread && !isSelected && 'font-bold text-white'
                        )}
                      >
                        {item.label}
                      </span>
                      {item.isUnread && (
                        <span
                          className={clsx(
                            'w-2 h-2 rounded-full shrink-0',
                            isSelected ? 'bg-white' : 'bg-red-500'
                          )}
                        />
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {item.subtitle && (
                      <span
                        className={clsx(
                          'text-xs truncate max-w-[160px]',
                          isSelected ? 'text-indigo-100' : 'text-zinc-500'
                        )}
                      >
                        {item.subtitle}
                      </span>
                    )}
                    <span
                      className={clsx(
                        'text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold',
                        isSelected
                          ? 'bg-white/15 text-white'
                          : 'bg-zinc-800 text-zinc-400'
                      )}
                    >
                      {item.kind === 'channel'
                        ? t('quickSwitcher.kindChannel', 'Salon')
                        : item.kind === 'voice'
                        ? t('quickSwitcher.kindVoice', 'Vocal')
                        : item.kind === 'server'
                        ? t('quickSwitcher.kindServer', 'Serveur')
                        : item.kind === 'dm'
                        ? t('quickSwitcher.kindDm', 'MP')
                        : t('quickSwitcher.kindUser', 'Utilisateur')}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer hints */}
        <div className="px-4 py-2 border-t border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <div className="flex items-center gap-3 flex-wrap">
            <span>
              <strong className="text-zinc-200">#</strong>{' '}
              {t('quickSwitcher.hintChannels', 'Salons')}
            </span>
            <span>
              <strong className="text-zinc-200">@</strong>{' '}
              {t('quickSwitcher.hintDms', 'Messages privés')}
            </span>
            <span>
              <strong className="text-zinc-200">*</strong>{' '}
              {t('quickSwitcher.hintServers', 'Serveurs')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <CornerDownLeft className="w-3.5 h-3.5" />
            <span>{t('quickSwitcher.enterToJump', 'Entrée pour ouvrir')}</span>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
