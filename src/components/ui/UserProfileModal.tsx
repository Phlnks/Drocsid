import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, MessageSquare, UserPlus, Check, Clock, UserMinus, Maximize2, Shield, Crown, Calendar } from 'lucide-react';
import { supabase } from '../../supabase';
import { useAuthStore } from '../../store/authStore';
import { useAppStore } from '../../store/appStore';
import UserAvatar from './UserAvatar';
import StatusContent from '../StatusContent';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { getRecentClickAnchor, type AnchorRectSnapshot } from '../../lib/clickAnchor';
import { Tooltip } from './Tooltip';

interface UserProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: any;
}

interface ServerRoleBadge {
  id: string;
  name: string;
  color: string;
  order?: number;
}

const STATUS_DOT: Record<string, string> = {
  online: 'bg-emerald-500',
  idle: 'bg-amber-500',
  dnd: 'bg-red-500',
  offline: 'bg-zinc-500',
};

export default function UserProfileModal({ isOpen, onClose, user }: UserProfileModalProps) {
  const { t } = useTranslation();
  const { user: currentUser, currentUserProfile } = useAuthStore();
  const {
    setSelectedServerId,
    setSelectedDmId,
    selectedServerId,
    onlineUserIds,
    globalProfiles,
  } = useAppStore();

  const [isCreatingDM, setIsCreatingDM] = useState(false);
  const [relationship, setRelationship] = useState<any>(null);
  const [viewMode, setViewMode] = useState<'popover' | 'modal'>('popover');
  const [anchorRect, setAnchorRect] = useState<AnchorRectSnapshot | null>(null);
  const [fetchedProfile, setFetchedProfile] = useState<any>(null);
  const [serverRoles, setServerRoles] = useState<ServerRoleBadge[]>([]);
  const [isServerOwner, setIsServerOwner] = useState(false);

  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });

  // Reset to popover mode & capture click anchor whenever a user card opens
  useEffect(() => {
    if (!isOpen || !user?.id) return;
    setViewMode('popover');
    setAnchorRect(getRecentClickAnchor(1500));
    setPopoverCoords({ top: 0, left: 0, ready: false });
  }, [isOpen, user?.id]);

  // Fetch up-to-date profile details & server roles/badges
  useEffect(() => {
    if (!isOpen || !user?.id) {
      setFetchedProfile(null);
      setServerRoles([]);
      setIsServerOwner(false);
      return;
    }

    let cancelled = false;

    const loadDetails = async () => {
      try {
        const { data: profileData } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', user.id)
          .maybeSingle();

        if (!cancelled && profileData) {
          setFetchedProfile(profileData);
        }

        if (selectedServerId) {
          const [{ data: memberData }, { data: rolesData }, { data: serverData }] = await Promise.all([
            supabase
              .from('server_members')
              .select('roles')
              .eq('server_id', selectedServerId)
              .eq('user_id', user.id)
              .maybeSingle(),
            supabase
              .from('roles')
              .select('id, name, color, order')
              .eq('server_id', selectedServerId)
              .order('order', { ascending: true }),
            supabase
              .from('servers')
              .select('owner_id')
              .eq('id', selectedServerId)
              .maybeSingle(),
          ]);

          if (!cancelled) {
            setIsServerOwner(serverData?.owner_id === user.id);
            const memberRoleIds: string[] = Array.isArray(memberData?.roles) ? memberData.roles : [];
            if (rolesData && memberRoleIds.length > 0) {
              const matched = rolesData.filter((r: any) => memberRoleIds.includes(r.id));
              setServerRoles(matched);
            } else {
              setServerRoles([]);
            }
          }
        } else if (!cancelled) {
          setServerRoles([]);
          setIsServerOwner(false);
        }
      } catch (err) {
        console.error('Error loading profile card details:', err);
      }
    };

    loadDetails();

    return () => {
      cancelled = true;
    };
  }, [isOpen, user?.id, selectedServerId]);

  // Fetch friendship status
  useEffect(() => {
    if (!isOpen || !user?.id || !currentUser || user.id === currentUser.id) {
      setRelationship(null);
      return;
    }

    const fetchRelationship = async () => {
      const { data: rels } = await supabase
        .from('relationships')
        .select('*')
        .contains('participants', [currentUser.id]);

      const rel = rels?.find((r) => r.participants.includes(user.id));
      setRelationship(rel || null);
    };

    fetchRelationship();

    const chanName = `profile_rel_${user.id}`;
    supabase.getChannels().forEach((c) => {
      if (c.topic === `realtime:${chanName}`) supabase.removeChannel(c);
    });
    const channel = supabase
      .channel(chanName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'relationships' }, (payload) => {
        const rel = (payload.new as any) || (payload.old as any);
        if (rel && rel.participants && rel.participants.includes(currentUser.id)) {
          fetchRelationship();
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isOpen, user?.id, currentUser]);

  // Smart positioning for anchored popover mode
  useLayoutEffect(() => {
    if (!isOpen || !user || viewMode !== 'popover') return;
    const el = popoverRef.current;
    if (!el) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const gap = 10;

    if (!anchorRect || vw < 640) {
      setPopoverCoords({
        top: Math.max(pad, Math.round((vh - rect.height) / 2)),
        left: Math.max(pad, Math.round((vw - rect.width) / 2)),
        ready: true,
      });
      return;
    }

    let left = anchorRect.right + gap;
    let top = anchorRect.top - 12;

    // Prefer right side of trigger; if overflowing, place on left side; otherwise center horizontally
    if (left + rect.width > vw - pad) {
      const leftSide = anchorRect.left - rect.width - gap;
      if (leftSide >= pad) {
        left = leftSide;
      } else {
        left = Math.max(pad, Math.min(vw - rect.width - pad, anchorRect.left));
        // If overlapping horizontally, shift vertically below/above trigger
        if (anchorRect.bottom + gap + rect.height <= vh - pad) {
          top = anchorRect.bottom + gap;
        } else if (anchorRect.top - gap - rect.height >= pad) {
          top = anchorRect.top - gap - rect.height;
        }
      }
    }

    left = Math.max(pad, Math.min(vw - rect.width - pad, left));
    top = Math.max(pad, Math.min(vh - rect.height - pad, top));

    setPopoverCoords({ top, left, ready: true });
  }, [isOpen, user, viewMode, anchorRect, fetchedProfile, serverRoles]);

  useEscapeKey(isOpen && !!user, onClose, 60);

  if (!isOpen || !user) return null;

  const cachedProfile = globalProfiles[user.id] || {};
  const selfProfile = currentUser?.id === user.id ? currentUserProfile || {} : {};
  const mergedUser = {
    ...cachedProfile,
    ...user,
    ...fetchedProfile,
    ...selfProfile,
  };

  const displayName = mergedUser.username || mergedUser.displayName || mergedUser.display_name || 'User';
  const isOnline =
    currentUser?.id === user.id
      ? (mergedUser.status || 'online') !== 'offline'
      : onlineUserIds.includes(user.id);
  const effectiveStatus = isOnline ? (mergedUser.status || 'online') : 'offline';
  const primaryRoleColor =
    mergedUser.color ||
    serverRoles.find((r) => r.color && r.color !== '#99aab5' && r.color !== '#ffffff')?.color ||
    '#f4f4f5';

  const statusLabel = (() => {
    switch (effectiveStatus) {
      case 'online':
        return t('status.online', 'En ligne');
      case 'idle':
        return t('status.idle', 'Absent');
      case 'dnd':
        return t('status.dnd', 'Ne pas déranger');
      default:
        return t('status.offline', 'Hors ligne');
    }
  })();

  const handleSendMessage = async () => {
    if (!currentUser || isCreatingDM) return;
    setIsCreatingDM(true);
    try {
      const { data: dmsData } = await supabase
        .from('dms')
        .select('*')
        .contains('participants', [currentUser.id]);

      let existingDmId = null;
      if (dmsData) {
        for (const dm of dmsData) {
          if (dm.participants && dm.participants.includes(user.id) && dm.participants.length === 2) {
            existingDmId = dm.id;
            break;
          }
        }
      }

      if (existingDmId) {
        setSelectedServerId(null);
        setSelectedDmId(existingDmId);
      } else {
        const { data: newDm, error } = await supabase
          .from('dms')
          .insert({
            participants: [currentUser.id, user.id],
          })
          .select()
          .single();

        if (error) throw error;
        setSelectedServerId(null);
        setSelectedDmId(newDm.id);
      }
      onClose();
    } catch (error) {
      console.error('Error creating DM:', error);
    } finally {
      setIsCreatingDM(false);
    }
  };

  const handleAddFriend = async () => {
    if (!currentUser) return;
    try {
      await supabase.from('relationships').insert({
        participants: [currentUser.id, user.id],
        status: 'pending',
        requester_id: currentUser.id,
      });
    } catch (error) {
      console.error('Error adding friend:', error);
    }
  };

  const handleAcceptFriend = async () => {
    if (!relationship) return;
    try {
      await supabase
        .from('relationships')
        .update({
          status: 'accepted',
          updated_at: new Date().toISOString(),
        })
        .eq('id', relationship.id);
    } catch (error) {
      console.error('Error accepting friend:', error);
    }
  };

  const handleRemoveFriend = async () => {
    if (!relationship) return;
    try {
      await supabase.from('relationships').delete().eq('id', relationship.id);
    } catch (error) {
      console.error('Error removing friend:', error);
    }
  };

  const renderFriendButton = () => {
    if (!relationship) {
      return (
        <button
          onClick={handleAddFriend}
          className="w-full flex items-center justify-center gap-2.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-sm font-medium transition-colors"
        >
          <UserPlus className="w-4 h-4" />
          {t('modals.userProfile.addFriend')}
        </button>
      );
    }

    if (relationship.status === 'pending') {
      if (relationship.requester_id === currentUser?.id) {
        return (
          <button
            disabled
            className="w-full flex items-center justify-center gap-2.5 px-4 py-2 bg-zinc-800 text-zinc-400 rounded-lg text-sm font-medium cursor-not-allowed border border-zinc-700/60"
          >
            <Clock className="w-4 h-4" />
            {t('modals.userProfile.requestSent')}
          </button>
        );
      }
      return (
        <div className="flex gap-2">
          <button
            onClick={handleAcceptFriend}
            className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white py-2 rounded-lg transition-colors text-sm font-medium"
          >
            <Check className="w-4 h-4" />
            {t('modals.userProfile.accept')}
          </button>
          <button
            onClick={handleRemoveFriend}
            className="flex-1 flex items-center justify-center gap-1.5 bg-zinc-700 hover:bg-zinc-600 text-white py-2 rounded-lg transition-colors text-sm font-medium"
          >
            <X className="w-4 h-4" />
            {t('modals.userProfile.ignore')}
          </button>
        </div>
      );
    }

    if (relationship.status === 'accepted') {
      return (
        <button
          onClick={handleRemoveFriend}
          className="w-full flex items-center justify-center gap-2.5 px-4 py-2 bg-red-500/15 hover:bg-red-500/25 text-red-400 rounded-lg text-sm font-medium transition-colors border border-red-500/25"
        >
          <UserMinus className="w-4 h-4" />
          {t('modals.userProfile.removeFriend')}
        </button>
      );
    }

    return null;
  };

  const renderRoleAndBadgeChips = (compact = false) => {
    const hasSpecialBadges = isServerOwner || mergedUser.is_super_admin;
    if (!hasSpecialBadges && serverRoles.length === 0) return null;

    const visibleRoles = compact ? serverRoles.slice(0, 5) : serverRoles;
    const extraCount = compact && serverRoles.length > 5 ? serverRoles.length - 5 : 0;

    return (
      <div className="mt-2.5">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5">
          {t('modals.userProfile.rolesAndBadges', 'Rôles & badges')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {isServerOwner && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Crown className="w-3 h-3" />
              {t('modals.userProfile.ownerBadge', 'Propriétaire')}
            </span>
          )}
          {mergedUser.is_super_admin && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              <Shield className="w-3 h-3" />
              Admin
            </span>
          )}
          {visibleRoles.map((role) => (
            <span
              key={role.id}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-800/90 text-zinc-200 border border-zinc-700/70"
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: role.color || '#99aab5' }}
              />
              <span className="truncate max-w-[140px]">{role.name}</span>
            </span>
          ))}
          {extraCount > 0 && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-zinc-700/60 tabular-nums">
              +{extraCount}
            </span>
          )}
        </div>
      </div>
    );
  };

  if (viewMode === 'popover') {
    return createPortal(
      <>
        <div
          className="fixed inset-0 z-[69]"
          onMouseDown={onClose}
          aria-hidden="true"
        />
        <div
          ref={popoverRef}
          style={{ top: popoverCoords.top, left: popoverCoords.left }}
          className={`fixed z-[70] w-[304px] max-w-[calc(100vw-24px)] bg-zinc-900 rounded-xl shadow-[0_18px_48px_rgba(0,0,0,0.65)] border border-zinc-700/80 overflow-hidden transition-opacity duration-100 ${
            popoverCoords.ready ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {/* Compact header banner */}
          <div className="h-14 bg-gradient-to-r from-indigo-600/90 via-indigo-500/80 to-violet-600/85 relative">
            <Tooltip content={t('common.close', 'Fermer')} shortcut="Esc" side="left">
              <button
                onClick={onClose}
                className="absolute top-2 right-2 p-1 bg-black/30 hover:bg-black/50 rounded-md text-white/90 hover:text-white transition-colors"
                aria-label={t('common.close', 'Fermer')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          </div>

          <div className="px-3.5 pb-3.5 relative">
            <div className="flex items-end justify-between -mt-8 mb-2">
              <div className="p-1 bg-zinc-900 rounded-full ring-1 ring-zinc-800">
                <UserAvatar
                  user={{ ...mergedUser, status: effectiveStatus }}
                  size="lg"
                  showStatus={true}
                />
              </div>
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-zinc-800/90 border border-zinc-700/70 text-[11px] font-medium text-zinc-300">
                <span className={`w-2 h-2 rounded-full ${STATUS_DOT[effectiveStatus] || STATUS_DOT.offline}`} />
                {statusLabel}
              </div>
            </div>

            <div>
              <h3
                className="text-base font-bold leading-snug truncate"
                style={{ color: primaryRoleColor }}
              >
                {displayName}
              </h3>

              {mergedUser.custom_status && (
                <div className="mt-1 text-xs text-zinc-300 truncate">
                  <StatusContent content={mergedUser.custom_status} />
                </div>
              )}

              {renderRoleAndBadgeChips(true)}

              {mergedUser.bio && (
                <p className="mt-2.5 text-xs text-zinc-400 line-clamp-2 leading-relaxed bg-zinc-950/60 px-2.5 py-1.5 rounded-lg border border-zinc-800/80">
                  {mergedUser.bio}
                </p>
              )}
            </div>

            <div className="mt-3 pt-3 border-t border-zinc-800/90 flex flex-col gap-1.5">
              {currentUser?.id !== user.id && (
                <button
                  onClick={handleSendMessage}
                  disabled={isCreatingDM}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white rounded-lg text-xs font-semibold transition-colors"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {isCreatingDM ? t('modals.userProfile.calling') : t('modals.userProfile.sendMessage')}
                </button>
              )}

              <button
                onClick={() => setViewMode('modal')}
                className="w-full flex items-center justify-center gap-2 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700/90 text-zinc-200 rounded-lg text-xs font-medium border border-zinc-700/60 transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5 text-zinc-400" />
                {t('modals.userProfile.viewFullProfile', 'Voir le profil complet')}
              </button>
            </div>
          </div>
        </div>
      </>,
      document.body
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-[2px] flex items-center justify-center z-[75] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-zinc-900 rounded-xl shadow-2xl w-full max-w-md overflow-hidden border border-zinc-700/80">
        <div className="h-24 bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 relative">
          <Tooltip content={t('common.close', 'Fermer')} shortcut="Esc" side="left">
            <button
              onClick={onClose}
              className="absolute top-3 right-3 p-1.5 bg-black/25 hover:bg-black/45 rounded-lg text-white transition-colors"
              aria-label={t('common.close', 'Fermer')}
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        <div className="px-5 pb-5 relative">
          <div className="flex items-end justify-between -mt-12 mb-3">
            <div className="p-1.5 bg-zinc-900 rounded-full ring-1 ring-zinc-800">
              <UserAvatar
                user={{ ...mergedUser, status: effectiveStatus }}
                size="xl"
                showStatus={true}
              />
            </div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-800/90 border border-zinc-700/70 text-xs font-medium text-zinc-200">
              <span className={`w-2.5 h-2.5 rounded-full ${STATUS_DOT[effectiveStatus] || STATUS_DOT.offline}`} />
              {statusLabel}
            </div>
          </div>

          <div className="pb-4">
            <h2 className="text-xl font-bold leading-tight" style={{ color: primaryRoleColor }}>
              {displayName}
            </h2>
            {mergedUser.custom_status && (
              <div className="mt-1.5 text-sm text-zinc-300">
                <StatusContent content={mergedUser.custom_status} />
              </div>
            )}

            {renderRoleAndBadgeChips(false)}

            {mergedUser.bio && (
              <div className="mt-4">
                <div className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">
                  {t('modals.userSettings.aboutMe')}
                </div>
                <div className="text-sm text-zinc-300 bg-zinc-950/60 p-3 rounded-lg border border-zinc-800 whitespace-pre-wrap break-words">
                  {mergedUser.bio}
                </div>
              </div>
            )}

            {mergedUser.created_at && (
              <div className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500 tabular-nums">
                <Calendar className="w-3.5 h-3.5" />
                <span>
                  {t('modals.userProfile.memberSince', 'Membre depuis le')}{' '}
                  {new Date(mergedUser.created_at).toLocaleDateString()}
                </span>
              </div>
            )}
          </div>

          {currentUser?.id !== user.id && (
            <div className="space-y-2 border-t border-zinc-800 pt-4">
              <button
                onClick={handleSendMessage}
                disabled={isCreatingDM}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2 bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white rounded-lg text-sm font-semibold transition-colors"
              >
                <MessageSquare className="w-4 h-4" />
                {isCreatingDM ? t('modals.userProfile.calling') : t('modals.userProfile.sendMessage')}
              </button>

              {renderFriendButton()}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
