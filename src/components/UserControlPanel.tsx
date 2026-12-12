import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  Settings,
  Database,
  Shield,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Check,
  X,
  SmilePlus,
  Loader2,
  ChevronUp,
} from 'lucide-react';
import clsx from 'clsx';
import { useAuthStore } from '../store/authStore';
import { useAppStore } from '../store/appStore';
import { useInstanceStore } from '../store/instanceStore';
import { supabase } from '../supabase';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../lib/useEscapeKey';
import {
  playMuteSound,
  playUnmuteSound,
  playDeafenSound,
  playUndeafenSound,
} from '../lib/sounds';
import UserAvatar from './ui/UserAvatar';
import UserSettingsModal from './ui/UserSettingsModal';
import { InstanceSettingsModal } from './InstanceSettingsModal';
import StatusContent from './StatusContent';

const EmojiPicker = lazy(() => import('emoji-picker-react'));
const SuperAdminModal = lazy(() => import('./ui/SuperAdminModal'));

const STATUS_OPTIONS = [
  { value: 'online', dotClass: 'bg-emerald-500', labelKey: 'common.online', fallback: 'En ligne' },
  { value: 'idle', dotClass: 'bg-amber-500', labelKey: 'common.idle', fallback: 'Absent' },
  { value: 'dnd', dotClass: 'bg-red-500', labelKey: 'common.dnd', fallback: 'Ne pas déranger' },
  { value: 'offline', dotClass: 'bg-zinc-500', labelKey: 'common.offline', fallback: 'Invisible' },
] as const;

interface UserControlPanelProps {
  menuPlacement?: 'top' | 'bottom';
}

export default function UserControlPanel({ menuPlacement = 'top' }: UserControlPanelProps) {
  const { t } = useTranslation();
  const { user, currentUserProfile, setCurrentUserProfile } = useAuthStore();
  const { isCurrentInstanceValid, getCurrentInstance } = useInstanceStore();
  const {
    isVoiceMuted,
    setIsVoiceMuted,
    isDeafened,
    setIsDeafened,
    connectedVoiceChannelId,
    connectedVoiceServerId,
    serverChannels,
    addNotification,
  } = useAppStore();

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isInstanceSettingsOpen, setIsInstanceSettingsOpen] = useState(false);
  const [isSuperAdminOpen, setIsSuperAdminOpen] = useState(false);
  const [isQuickMenuOpen, setIsQuickMenuOpen] = useState(false);
  const [customStatusDraft, setCustomStatusDraft] = useState(
    currentUserProfile?.custom_status || ''
  );
  const [isSavingStatus, setIsSavingStatus] = useState(false);
  const [showStatusEmojiPicker, setShowStatusEmojiPicker] = useState(false);

  const quickMenuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomStatusDraft(currentUserProfile?.custom_status || '');
  }, [currentUserProfile?.custom_status, isQuickMenuOpen]);

  useEffect(() => {
    if (!isQuickMenuOpen) {
      setShowStatusEmojiPicker(false);
      return;
    }
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        quickMenuRef.current &&
        !quickMenuRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setIsQuickMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isQuickMenuOpen]);

  useEscapeKey(
    isQuickMenuOpen,
    () => {
      if (showStatusEmojiPicker) {
        setShowStatusEmojiPicker(false);
      } else {
        setIsQuickMenuOpen(false);
      }
    },
    45
  );

  if (!user) return null;

  const displayUsername =
    currentUserProfile?.username ||
    user?.user_metadata?.username ||
    user?.user_metadata?.full_name ||
    user?.email ||
    t('common.user');
  const avatarUrl =
    currentUserProfile?.avatar_url ||
    user?.user_metadata?.avatar_url ||
    user?.user_metadata?.picture ||
    '';
  const currentStatus = currentUserProfile?.status || 'online';
  const currentCustomStatus = currentUserProfile?.custom_status || '';

  const connectedChannel =
    connectedVoiceChannelId && connectedVoiceServerId
      ? serverChannels[connectedVoiceServerId]?.find(
          (c: any) => c.id === connectedVoiceChannelId
        )
      : null;
  const isAfk = !!connectedChannel?.name?.endsWith(' [AFK]');

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAfk) return;
    if (isDeafened) {
      playUnmuteSound();
      setIsDeafened(false);
      setIsVoiceMuted(false);
      return;
    }
    if (isVoiceMuted) {
      playUnmuteSound();
      setIsVoiceMuted(false);
    } else {
      playMuteSound();
      setIsVoiceMuted(true);
    }
  };

  const toggleDeafen = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAfk) return;
    if (isDeafened) {
      playUndeafenSound();
      setIsDeafened(false);
    } else {
      playDeafenSound();
      setIsDeafened(true);
      if (!isVoiceMuted) {
        setIsVoiceMuted(true);
      }
    }
  };

  const handleSelectStatus = async (nextStatus: string) => {
    const prevStatus = currentStatus;
    setCurrentUserProfile((prev: any) =>
      prev ? { ...prev, status: nextStatus } : { id: user.id, status: nextStatus }
    );
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ status: nextStatus })
        .eq('id', user.id);
      if (error) throw error;
    } catch (err) {
      console.error('[UserControlPanel] Failed to update status:', err);
      setCurrentUserProfile((prev: any) =>
        prev ? { ...prev, status: prevStatus } : prev
      );
      addNotification(t('errors.updateFailed', 'Échec de la mise à jour'), 'error');
    }
  };

  const handleSaveCustomStatus = async (nextValue: string) => {
    const trimmed = nextValue.trim();
    const prevCustom = currentCustomStatus;
    setIsSavingStatus(true);
    setCurrentUserProfile((prev: any) =>
      prev
        ? { ...prev, custom_status: trimmed }
        : { id: user.id, custom_status: trimmed }
    );
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ custom_status: trimmed })
        .eq('id', user.id);
      if (error) throw error;
      setCustomStatusDraft(trimmed);
      setShowStatusEmojiPicker(false);
    } catch (err) {
      console.error('[UserControlPanel] Failed to update custom status:', err);
      setCurrentUserProfile((prev: any) =>
        prev ? { ...prev, custom_status: prevCustom } : prev
      );
      addNotification(t('errors.updateFailed', 'Échec de la mise à jour'), 'error');
    } finally {
      setIsSavingStatus(false);
    }
  };

  const currentStatusMeta =
    STATUS_OPTIONS.find((opt) => opt.value === currentStatus) || STATUS_OPTIONS[0];

  return (
    <>
      <div className="relative h-14 bg-zinc-950 flex items-center px-2 gap-1.5 shrink-0 border-t border-zinc-900/50">
        {isQuickMenuOpen && (
          <div
            ref={quickMenuRef}
            className={clsx(
              'absolute left-2 w-72 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl z-50 overflow-visible',
              menuPlacement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
            )}
          >
            {/* Header user card */}
            <div className="p-3 border-b border-zinc-800 flex items-center gap-3 bg-zinc-950/60 rounded-t-xl">
              <UserAvatar
                user={{
                  username: displayUsername,
                  avatarUrl,
                  status: currentStatus,
                }}
                size="lg"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-zinc-100 truncate">
                  {displayUsername}
                </div>
                <div className="text-xs text-zinc-400 flex items-center gap-1.5 mt-0.5">
                  <span
                    className={clsx(
                      'w-2 h-2 rounded-full shrink-0',
                      currentStatusMeta.dotClass
                    )}
                  />
                  <span className="truncate">
                    {t(currentStatusMeta.labelKey, currentStatusMeta.fallback)}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick status selector */}
            <div className="p-2 border-b border-zinc-800">
              <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                {t('modals.userProfile.status', 'Statut')}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {STATUS_OPTIONS.map((opt) => {
                  const isActive = currentStatus === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => handleSelectStatus(opt.value)}
                      className={clsx(
                        'flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors text-left',
                        isActive
                          ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                          : 'text-zinc-300 hover:bg-zinc-800 border border-transparent'
                      )}
                    >
                      <span
                        className={clsx('w-2.5 h-2.5 rounded-full shrink-0', opt.dotClass)}
                      />
                      <span className="truncate">
                        {t(opt.labelKey, opt.fallback)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick custom status editor */}
            <div className="p-2.5 border-b border-zinc-800 relative">
              <div className="px-0.5 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500 flex items-center justify-between">
                <span>
                  {t('modals.userProfile.customStatus', 'Statut personnalisé')}
                </span>
                {currentCustomStatus && (
                  <button
                    type="button"
                    onClick={() => handleSaveCustomStatus('')}
                    disabled={isSavingStatus}
                    className="text-[10px] text-zinc-400 hover:text-red-400 transition-colors normal-case font-medium"
                  >
                    Effacer
                  </button>
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSaveCustomStatus(customStatusDraft);
                }}
                className="flex items-center gap-1.5"
              >
                <div className="relative flex-1 flex items-center bg-zinc-950 border border-zinc-700/80 rounded-lg px-2 py-1 focus-within:border-indigo-500">
                  <button
                    type="button"
                    onClick={() => setShowStatusEmojiPicker((prev) => !prev)}
                    className="text-zinc-400 hover:text-zinc-200 mr-1.5 shrink-0"
                    title="Ajouter un emoji"
                  >
                    <SmilePlus className="w-4 h-4" />
                  </button>
                  <input
                    type="text"
                    value={customStatusDraft}
                    onChange={(e) => setCustomStatusDraft(e.target.value)}
                    maxLength={80}
                    placeholder={t(
                      'modals.userProfile.customStatusPlaceholder',
                      'Définir un statut...'
                    )}
                    className="flex-1 min-w-0 bg-transparent text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
                  />
                  {customStatusDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomStatusDraft('');
                        if (currentCustomStatus) {
                          handleSaveCustomStatus('');
                        }
                      }}
                      className="text-zinc-500 hover:text-zinc-300 ml-1 shrink-0"
                      title="Effacer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={isSavingStatus}
                  className="p-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white transition-colors shrink-0 disabled:opacity-50"
                  title={t('common.save', 'Enregistrer')}
                >
                  {isSavingStatus ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                </button>
              </form>

              {showStatusEmojiPicker && (
                <div className="absolute left-0 bottom-full mb-2 z-50">
                  <Suspense
                    fallback={
                      <div className="w-[280px] h-[320px] bg-zinc-800 rounded-lg flex items-center justify-center">
                        <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
                      </div>
                    }
                  >
                    <EmojiPicker
                      theme={'dark' as any}
                      onEmojiClick={(emojiData: any) => {
                        setCustomStatusDraft((prev) => `${prev}${emojiData.emoji || ''}`);
                        setShowStatusEmojiPicker(false);
                      }}
                      lazyLoadEmojis={true}
                      height={320}
                      width={280}
                    />
                  </Suspense>
                </div>
              )}
            </div>

            {/* Footer action */}
            <div className="p-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsQuickMenuOpen(false);
                  setIsSettingsOpen(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Settings className="w-3.5 h-3.5 text-zinc-400" />
                  {t('settings.title', 'Paramètres utilisateur')}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Clickable profile info block -> Quick Status/Profile Menu */}
        <div
          ref={triggerRef}
          onClick={() => setIsQuickMenuOpen((prev) => !prev)}
          className={clsx(
            'flex items-center gap-2 flex-1 min-w-0 rounded-lg px-1.5 py-1 cursor-pointer transition-colors group',
            isQuickMenuOpen ? 'bg-zinc-800/90' : 'hover:bg-zinc-900'
          )}
          title={t('userPanel.quickStatusMenu', 'Changer de statut rapidement')}
        >
          <UserAvatar
            user={{
              username: displayUsername,
              avatarUrl,
              status: currentStatus,
            }}
            size="md"
          />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-zinc-100 truncate flex items-center gap-1">
              <span className="truncate">{displayUsername}</span>
              <ChevronUp
                className={clsx(
                  'w-3 h-3 text-zinc-500 shrink-0 transition-transform',
                  isQuickMenuOpen ? 'rotate-180 text-zinc-300' : 'opacity-0 group-hover:opacity-100'
                )}
              />
            </div>
            <div className="text-[11px] text-zinc-400 truncate">
              {currentCustomStatus ? (
                <StatusContent content={currentCustomStatus} />
              ) : (
                <span className="capitalize">
                  {t(currentStatusMeta.labelKey, currentStatusMeta.fallback)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Always-available Voice / Admin / Settings buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          {currentUserProfile?.is_super_admin && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsSuperAdminOpen(true);
              }}
              className="p-1.5 hover:bg-rose-500/10 rounded-md text-rose-500/70 hover:text-rose-500 transition-colors"
              title="Super Admin"
            >
              <Shield className="w-4 h-4" />
            </button>
          )}
          {!!(window as any).electron && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsInstanceSettingsOpen(true);
              }}
              className={clsx(
                'p-1.5 rounded-md transition-colors',
                isCurrentInstanceValid()
                  ? 'text-emerald-500 hover:bg-emerald-500/10'
                  : 'text-red-500 hover:bg-red-500/10'
              )}
              title={
                isCurrentInstanceValid()
                  ? t('instances.connectedTo', { name: getCurrentInstance()?.name })
                  : t('instances.notConnected')
              }
            >
              <Database className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={toggleMute}
            disabled={isAfk}
            className={clsx(
              'p-1.5 rounded-md transition-colors',
              isVoiceMuted || isDeafened
                ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800',
              isAfk && 'opacity-50 cursor-not-allowed'
            )}
            title={
              isAfk
                ? t('voice.afkRestricted', 'Restreint dans le salon AFK')
                : isVoiceMuted || isDeafened
                ? t('voice.unmute', 'Réactiver le micro')
                : t('voice.mute', 'Couper le micro')
            }
          >
            {isVoiceMuted || isDeafened ? (
              <MicOff className="w-4 h-4" />
            ) : (
              <Mic className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={toggleDeafen}
            disabled={isAfk}
            className={clsx(
              'p-1.5 rounded-md transition-colors',
              isDeafened
                ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800',
              isAfk && 'opacity-50 cursor-not-allowed'
            )}
            title={
              isAfk
                ? t('voice.afkRestricted', 'Restreint dans le salon AFK')
                : isDeafened
                ? t('voice.undeafen', 'Quitter la sourdine')
                : t('voice.deafen', 'Activer la sourdine')
            }
          >
            {isDeafened ? (
              <HeadphoneOff className="w-4 h-4" />
            ) : (
              <Headphones className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsSettingsOpen(true);
            }}
            className="p-1.5 hover:bg-zinc-800 rounded-md text-zinc-400 hover:text-zinc-100 transition-colors"
            title={t('settings.title', 'Paramètres utilisateur')}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      <UserSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
      <InstanceSettingsModal
        isOpen={isInstanceSettingsOpen}
        onClose={() => setIsInstanceSettingsOpen(false)}
      />
      {currentUserProfile?.is_super_admin && isSuperAdminOpen && (
        <Suspense fallback={null}>
          <SuperAdminModal
            isOpen={isSuperAdminOpen}
            onClose={() => setIsSuperAdminOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
