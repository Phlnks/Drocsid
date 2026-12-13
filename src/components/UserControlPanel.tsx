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
  ChevronDown,
  Pencil,
} from 'lucide-react';
import clsx from 'clsx';
import { useAuthStore } from '../store/authStore';
import { useAppStore } from '../store/appStore';
import { useInstanceStore } from '../store/instanceStore';
import { supabase } from '../supabase';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../lib/useEscapeKey';
import { processImageForSupabase } from '../lib/imageUtils';
import {
  playMuteSound,
  playUnmuteSound,
  playDeafenSound,
  playUndeafenSound,
} from '../lib/sounds';
import UserAvatar from './ui/UserAvatar';
import { Tooltip } from './ui/Tooltip';
import UserSettingsModal from './ui/UserSettingsModal';
import { InstanceSettingsModal } from './InstanceSettingsModal';
import StatusContent, { MAX_CUSTOM_STATUS_LENGTH } from './StatusContent';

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
    voiceSettings,
    setVoiceSettings,
    addNotification,
    setGlobalProfile,
  } = useAppStore();

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'account' | 'voice'>('account');
  const [isInstanceSettingsOpen, setIsInstanceSettingsOpen] = useState(false);
  const [isSuperAdminOpen, setIsSuperAdminOpen] = useState(false);
  const [isQuickMenuOpen, setIsQuickMenuOpen] = useState(false);
  const [audioMenu, setAudioMenu] = useState<'input' | 'output' | null>(null);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [customStatusDraft, setCustomStatusDraft] = useState(
    currentUserProfile?.custom_status || ''
  );
  const [isSavingStatus, setIsSavingStatus] = useState(false);
  const [showStatusEmojiPicker, setShowStatusEmojiPicker] = useState(false);
  const [isEditingUsername, setIsEditingUsername] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [isSavingUsername, setIsSavingUsername] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  const quickMenuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const audioMenuRef = useRef<HTMLDivElement>(null);
  const audioControlsRef = useRef<HTMLDivElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const usernameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCustomStatusDraft(currentUserProfile?.custom_status || '');
  }, [currentUserProfile?.custom_status, isQuickMenuOpen]);

  useEffect(() => {
    if (!isQuickMenuOpen) {
      setIsEditingUsername(false);
    }
  }, [isQuickMenuOpen]);

  useEffect(() => {
    if (isEditingUsername) {
      requestAnimationFrame(() => {
        usernameInputRef.current?.focus();
        usernameInputRef.current?.select();
      });
    }
  }, [isEditingUsername]);

  const loadAudioDevices = async (requestPermissionIfUnlabeled = false) => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    setIsLoadingDevices(true);
    try {
      let devices = await navigator.mediaDevices.enumerateDevices();
      const hasLabels = devices.some(
        (d) =>
          (d.kind === 'audioinput' || d.kind === 'audiooutput') &&
          d.label.trim().length > 0
      );
      if (
        !hasLabels &&
        requestPermissionIfUnlabeled &&
        navigator.mediaDevices.getUserMedia
      ) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((track) => track.stop());
          devices = await navigator.mediaDevices.enumerateDevices();
        } catch {
          // Ignore permission denial; fallback labels will be used
        }
      }
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput' && d.deviceId));
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput' && d.deviceId));
    } catch (err) {
      console.error('[UserControlPanel] Failed to enumerate audio devices:', err);
    } finally {
      setIsLoadingDevices(false);
    }
  };

  useEffect(() => {
    if (!audioMenu) return;
    loadAudioDevices(true);
    const handleDeviceChange = () => {
      loadAudioDevices(false);
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [audioMenu]);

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

  useEffect(() => {
    if (!audioMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        audioMenuRef.current &&
        !audioMenuRef.current.contains(target) &&
        audioControlsRef.current &&
        !audioControlsRef.current.contains(target)
      ) {
        setAudioMenu(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [audioMenu]);

  useEscapeKey(
    isQuickMenuOpen,
    () => {
      if (isEditingUsername) {
        setIsEditingUsername(false);
      } else if (showStatusEmojiPicker) {
        setShowStatusEmojiPicker(false);
      } else {
        setIsQuickMenuOpen(false);
      }
    },
    45
  );

  useEscapeKey(!!audioMenu, () => setAudioMenu(null), 46);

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
    const trimmed = nextValue.trim().slice(0, MAX_CUSTOM_STATUS_LENGTH);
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

  const handleSaveUsername = async () => {
    const trimmed = usernameDraft.trim();
    if (!trimmed) {
      addNotification(
        t('userPanel.usernameEmpty', 'Le pseudo ne peut pas être vide.'),
        'error'
      );
      return;
    }
    if (trimmed.length < 2) {
      addNotification(
        t('userPanel.usernameTooShort', 'Le pseudo doit contenir au moins 2 caractères.'),
        'error'
      );
      return;
    }
    if (trimmed === displayUsername) {
      setIsEditingUsername(false);
      return;
    }

    const prevProfile = currentUserProfile;
    setIsSavingUsername(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ username: trimmed })
        .eq('id', user.id);
      if (error) throw error;

      const updatedProfile = prevProfile
        ? { ...prevProfile, username: trimmed }
        : { id: user.id, username: trimmed };
      setCurrentUserProfile(updatedProfile);
      setGlobalProfile(updatedProfile);
      setIsEditingUsername(false);
      addNotification(t('common.profileUpdated', 'Profil mis à jour avec succès !'), 'success');
    } catch (err: any) {
      console.error('[UserControlPanel] Failed to update username:', err);
      const errMsg = String(err?.message || '').toLowerCase();
      if (err?.code === '23505' || errMsg.includes('duplicate') || errMsg.includes('unique')) {
        addNotification(t('auth.usernameTaken', "Ce nom d'utilisateur est déjà utilisé."), 'error');
      } else {
        addNotification(t('errors.updateFailed', 'Échec de la mise à jour'), 'error');
      }
    } finally {
      setIsSavingUsername(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;

    if (file.size > 50 * 1024 * 1024) {
      addNotification(t('errors.imageTooLarge', { max: 50 }), 'error');
      e.target.value = '';
      return;
    }

    setIsUploadingAvatar(true);
    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `${user.id}-${Math.random()}.${fileExt}`;
      const filePath = `user-avatars/${user.id}/${fileName}`;

      let nextAvatarUrl = '';
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, file);

      if (uploadError) {
        console.warn('[UserControlPanel] Storage upload failed, falling back to base64:', uploadError);
        nextAvatarUrl = await processImageForSupabase(file, 200);
      } else {
        const {
          data: { publicUrl },
        } = supabase.storage.from('avatars').getPublicUrl(filePath);
        nextAvatarUrl = publicUrl;
      }

      const { error: updateError } = await supabase
        .from('profiles')
        .update({ avatar_url: nextAvatarUrl })
        .eq('id', user.id);

      if (updateError) throw updateError;

      const updatedProfile = currentUserProfile
        ? { ...currentUserProfile, avatar_url: nextAvatarUrl }
        : { id: user.id, avatar_url: nextAvatarUrl };
      setCurrentUserProfile(updatedProfile);
      setGlobalProfile(updatedProfile);
      addNotification(t('common.profileUpdated', 'Profil mis à jour avec succès !'), 'success');
    } catch (err: any) {
      console.error('[UserControlPanel] Error uploading avatar:', err);
      if (err?.message === 'GIF_TOO_LARGE') {
        addNotification(t('errors.gifTooLarge'), 'error');
      } else if (err?.message === 'IMAGE_TOO_COMPLEX') {
        addNotification(t('errors.imageTooComplex'), 'error');
      } else {
        addNotification(t('errors.imageUploadFailed'), 'error');
      }
    } finally {
      setIsUploadingAvatar(false);
      e.target.value = '';
    }
  };

  const currentStatusMeta =
    STATUS_OPTIONS.find((opt) => opt.value === currentStatus) || STATUS_OPTIONS[0];

  const AudioChevron = menuPlacement === 'bottom' ? ChevronDown : ChevronUp;
  const activeDeviceList = audioMenu === 'input' ? audioInputs : audioOutputs;
  const selectedDeviceId =
    audioMenu === 'input'
      ? voiceSettings.selectedMicrophoneId || ''
      : voiceSettings.selectedSpeakerId || '';

  const handleToggleAudioMenu = (kind: 'input' | 'output') => {
    setIsQuickMenuOpen(false);
    setAudioMenu((prev) => (prev === kind ? null : kind));
  };

  const handleSelectDevice = (deviceId: string) => {
    if (audioMenu === 'input') {
      setVoiceSettings({ selectedMicrophoneId: deviceId });
    } else if (audioMenu === 'output') {
      setVoiceSettings({ selectedSpeakerId: deviceId });
    }
    setAudioMenu(null);
  };

  return (
    <>
      <div className="relative h-14 bg-zinc-950 flex items-center px-2 gap-1.5 shrink-0 border-t border-zinc-900/50">
        {audioMenu && (
          <div
            ref={audioMenuRef}
            className={clsx(
              'absolute right-2 w-64 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl z-50 overflow-hidden',
              menuPlacement === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'
            )}
          >
            <div className="px-3 py-2 border-b border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400 truncate">
                {audioMenu === 'input'
                  ? t('settings.voiceVideo.inputDevice', "Périphérique d'entrée")
                  : t('settings.voiceVideo.outputDevice', 'Périphérique de sortie')}
              </span>
              {isLoadingDevices && (
                <Loader2 className="w-3.5 h-3.5 text-zinc-400 animate-spin shrink-0" />
              )}
            </div>

            <div className="max-h-56 overflow-y-auto custom-scrollbar p-1.5 space-y-0.5">
              <button
                type="button"
                onClick={() => handleSelectDevice('')}
                className={clsx(
                  'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors',
                  !selectedDeviceId
                    ? 'bg-indigo-500/20 text-indigo-200 font-medium'
                    : 'text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
                )}
              >
                <span className="truncate">
                  {t('settings.voiceVideo.default', 'Par défaut')}
                </span>
                {!selectedDeviceId && (
                  <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                )}
              </button>

              {activeDeviceList.map((device, index) => {
                const isSelected = selectedDeviceId === device.deviceId;
                const fallbackLabel =
                  audioMenu === 'input'
                    ? `${t('settings.voiceVideo.inputDevice', 'Microphone')} ${index + 1}`
                    : `${t('settings.voiceVideo.outputDevice', 'Haut-parleur')} ${index + 1}`;
                const label = device.label?.trim() || fallbackLabel;
                return (
                  <button
                    key={device.deviceId}
                    type="button"
                    onClick={() => handleSelectDevice(device.deviceId)}
                    className={clsx(
                      'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors',
                      isSelected
                        ? 'bg-indigo-500/20 text-indigo-200 font-medium'
                        : 'text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
                    )}
                    title={label}
                  >
                    <span className="truncate">{label}</span>
                    {isSelected && (
                      <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    )}
                  </button>
                );
              })}

              {!isLoadingDevices && activeDeviceList.length === 0 && (
                <div className="px-2.5 py-2 text-[11px] text-zinc-500">
                  {t('voice.noDevicesFound', 'Aucun autre périphérique détecté')}
                </div>
              )}
            </div>

            <div className="p-1.5 border-t border-zinc-800 bg-zinc-950/30">
              <button
                type="button"
                onClick={() => {
                  setAudioMenu(null);
                  setSettingsInitialTab('voice');
                  setIsSettingsOpen(true);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
              >
                <Settings className="w-3.5 h-3.5 text-zinc-400" />
                <span>{t('settings.voiceVideo.title', 'Paramètres vocaux')}</span>
              </button>
            </div>
          </div>
        )}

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
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  disabled={isUploadingAvatar}
                  className="relative block rounded-full group/avatar focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-70"
                  title={t('userPanel.editAvatar', "Modifier l'avatar")}
                >
                  <UserAvatar
                    user={{
                      username: displayUsername,
                      avatarUrl,
                      status: currentStatus,
                    }}
                    size="lg"
                  />
                  <span
                    className={clsx(
                      'absolute inset-0 rounded-full bg-black/55 flex items-center justify-center transition-opacity',
                      isUploadingAvatar
                        ? 'opacity-100'
                        : 'opacity-0 group-hover/avatar:opacity-100'
                    )}
                  >
                    {isUploadingAvatar ? (
                      <Loader2 className="w-4 h-4 text-white animate-spin" />
                    ) : (
                      <Pencil className="w-4 h-4 text-white" />
                    )}
                  </span>
                  <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-zinc-800 border border-zinc-600 flex items-center justify-center text-zinc-200 group-hover/avatar:bg-indigo-500 group-hover/avatar:border-indigo-400 group-hover/avatar:text-white transition-colors shadow-sm">
                    <Pencil className="w-2.5 h-2.5" />
                  </span>
                </button>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarUpload}
                  className="hidden"
                />
              </div>

              <div className="min-w-0 flex-1">
                {isEditingUsername ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveUsername();
                    }}
                    className="flex items-center gap-1 min-w-0"
                  >
                    <input
                      ref={usernameInputRef}
                      type="text"
                      value={usernameDraft}
                      onChange={(e) => setUsernameDraft(e.target.value)}
                      maxLength={32}
                      disabled={isSavingUsername}
                      placeholder={t('userPanel.usernamePlaceholder', 'Nouveau pseudo...')}
                      className="flex-1 min-w-0 bg-zinc-950 border border-indigo-500/80 rounded-md px-2 py-0.5 text-xs font-semibold text-zinc-100 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={isSavingUsername}
                      className="p-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white shrink-0 disabled:opacity-50"
                      title={t('common.save', 'Enregistrer')}
                    >
                      {isSavingUsername ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingUsername(false);
                        setUsernameDraft(displayUsername);
                      }}
                      disabled={isSavingUsername}
                      className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 shrink-0"
                      title={t('common.cancel', 'Annuler')}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </form>
                ) : (
                  <div className="flex items-center gap-1 min-w-0">
                    <div className="text-sm font-bold text-zinc-100 truncate">
                      {displayUsername}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setUsernameDraft(displayUsername);
                        setIsEditingUsername(true);
                      }}
                      className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors shrink-0"
                      title={t('userPanel.editUsername', 'Modifier le pseudo')}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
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
                    {t('userPanel.clearStatus', 'Effacer')}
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
                  <Tooltip content={t('userPanel.addEmoji', 'Ajouter un emoji')} side="top">
                    <button
                      type="button"
                      onClick={() => setShowStatusEmojiPicker((prev) => !prev)}
                      className="text-zinc-400 hover:text-zinc-200 mr-1.5 shrink-0"
                    >
                      <SmilePlus className="w-4 h-4" />
                    </button>
                  </Tooltip>
                  <input
                    type="text"
                    value={customStatusDraft}
                    onChange={(e) =>
                      setCustomStatusDraft(e.target.value.slice(0, MAX_CUSTOM_STATUS_LENGTH))
                    }
                    maxLength={MAX_CUSTOM_STATUS_LENGTH}
                    placeholder={t(
                      'modals.userProfile.customStatusPlaceholder',
                      'Définir un statut...'
                    )}
                    className="flex-1 min-w-0 bg-transparent text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
                  />
                  {customStatusDraft && (
                    <Tooltip content={t('userPanel.clearStatus', 'Effacer')} side="top">
                      <button
                        type="button"
                        onClick={() => {
                          setCustomStatusDraft('');
                          if (currentCustomStatus) {
                            handleSaveCustomStatus('');
                          }
                        }}
                        className="text-zinc-500 hover:text-zinc-300 ml-1 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </Tooltip>
                  )}
                </div>
                {(() => {
                  const remaining = Math.max(
                    0,
                    MAX_CUSTOM_STATUS_LENGTH - customStatusDraft.length
                  );
                  return (
                    <Tooltip
                      content={t('userPanel.remainingChars', {
                        count: remaining,
                        defaultValue: '{{count}} caractères restants',
                      })}
                      side="top"
                    >
                      <span
                        className={clsx(
                          'text-[11px] font-mono tabular-nums shrink-0 min-w-[2ch] text-right select-none',
                          remaining === 0
                            ? 'text-red-400 font-semibold'
                            : remaining <= 5
                            ? 'text-amber-400 font-medium'
                            : 'text-zinc-500'
                        )}
                      >
                        {remaining}
                      </span>
                    </Tooltip>
                  );
                })()}
                <Tooltip content={t('common.save', 'Enregistrer')} side="top">
                  <button
                    type="submit"
                    disabled={isSavingStatus}
                    className="p-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white transition-colors shrink-0 disabled:opacity-50"
                  >
                    {isSavingStatus ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                  </button>
                </Tooltip>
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
                        const emoji = emojiData.emoji || '';
                        setCustomStatusDraft((prev) => {
                          const next = `${prev}${emoji}`;
                          return next.length <= MAX_CUSTOM_STATUS_LENGTH ? next : prev;
                        });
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

            {/* Footer actions */}
            <div className="p-1.5 space-y-0.5">
              {currentUserProfile?.is_super_admin && (
                <button
                  type="button"
                  onClick={() => {
                    setIsQuickMenuOpen(false);
                    setIsSuperAdminOpen(true);
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Shield className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('superAdmin.title', 'Super Admin')}</span>
                  </span>
                </button>
              )}

              {!!(window as any).electron && (
                <button
                  type="button"
                  onClick={() => {
                    setIsQuickMenuOpen(false);
                    setIsInstanceSettingsOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 transition-colors"
                  title={
                    isCurrentInstanceValid()
                      ? t('instances.connectedTo', { name: getCurrentInstance()?.name })
                      : t('instances.notConnected')
                  }
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Database
                      className={clsx(
                        'w-3.5 h-3.5 shrink-0',
                        isCurrentInstanceValid() ? 'text-emerald-400' : 'text-red-400'
                      )}
                    />
                    <span className="truncate">{t('instances.title', 'Gestion des instances')}</span>
                  </span>
                  {getCurrentInstance()?.name && (
                    <span
                      className={clsx(
                        'text-[10px] px-1.5 py-0.5 rounded font-medium truncate max-w-[90px] shrink-0',
                        isCurrentInstanceValid()
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-red-500/15 text-red-400'
                      )}
                    >
                      {getCurrentInstance()?.name}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setIsQuickMenuOpen(false);
                  setSettingsInitialTab('account');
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
        <Tooltip content={t('userPanel.quickStatusMenu', 'Changer de statut rapidement')} side="top">
          <div
            ref={triggerRef}
            onClick={() => {
              setAudioMenu(null);
              setIsQuickMenuOpen((prev) => !prev);
            }}
            className={clsx(
              'flex items-center gap-2 flex-1 min-w-0 rounded-lg px-1.5 py-1 cursor-pointer transition-colors group',
              isQuickMenuOpen ? 'bg-zinc-800/90' : 'hover:bg-zinc-900'
            )}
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
                  'h-3 text-zinc-500 shrink-0 transition-all',
                  isQuickMenuOpen
                    ? 'w-3 rotate-180 text-zinc-300 opacity-100'
                    : 'w-0 opacity-0 group-hover:w-3 group-hover:opacity-100'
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
        </Tooltip>

        {/* Always-available Voice & Settings buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          <div ref={audioControlsRef} className="flex items-center gap-0.5 shrink-0">
            <div className="inline-flex items-center rounded-md">
              <Tooltip
                content={
                  isAfk
                    ? t('voice.afkRestricted', 'Restreint dans le salon AFK')
                    : isVoiceMuted || isDeafened
                    ? t('voice.unmute', 'Réactiver le micro')
                    : t('voice.mute', 'Couper le micro')
                }
                side="top"
              >
                <button
                  type="button"
                  onClick={toggleMute}
                  disabled={isAfk}
                  className={clsx(
                    'p-1.5 rounded-l-md transition-colors',
                    isVoiceMuted || isDeafened
                      ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800',
                    isAfk && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  {isVoiceMuted || isDeafened ? (
                    <MicOff className="w-4 h-4" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
              </Tooltip>
              <Tooltip content={t('settings.voiceVideo.inputDevice', "Périphérique d'entrée")} side="top">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleAudioMenu('input');
                  }}
                  className={clsx(
                    'px-0.5 py-1.5 rounded-r-md transition-colors flex items-center justify-center',
                    audioMenu === 'input'
                      ? 'bg-zinc-800 text-zinc-100'
                      : isVoiceMuted || isDeafened
                      ? 'bg-red-500/10 text-red-400/80 hover:bg-red-500/20 hover:text-red-300'
                      : 'text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800'
                  )}
                  aria-label={t('settings.voiceVideo.inputDevice', "Périphérique d'entrée")}
                >
                  <AudioChevron
                    className={clsx(
                      'w-3 h-3 transition-transform',
                      audioMenu === 'input' && 'rotate-180'
                    )}
                  />
                </button>
              </Tooltip>
            </div>

            <div className="inline-flex items-center rounded-md">
              <Tooltip
                content={
                  isAfk
                    ? t('voice.afkRestricted', 'Restreint dans le salon AFK')
                    : isDeafened
                    ? t('voice.undeafen', 'Quitter la sourdine')
                    : t('voice.deafen', 'Activer la sourdine')
                }
                side="top"
              >
                <button
                  type="button"
                  onClick={toggleDeafen}
                  disabled={isAfk}
                  className={clsx(
                    'p-1.5 rounded-l-md transition-colors',
                    isDeafened
                      ? 'bg-red-500/15 text-red-400 hover:bg-red-500/25'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800',
                    isAfk && 'opacity-50 cursor-not-allowed'
                  )}
                >
                  {isDeafened ? (
                    <HeadphoneOff className="w-4 h-4" />
                  ) : (
                    <Headphones className="w-4 h-4" />
                  )}
                </button>
              </Tooltip>
              <Tooltip content={t('settings.voiceVideo.outputDevice', 'Périphérique de sortie')} side="top">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleAudioMenu('output');
                  }}
                  className={clsx(
                    'px-0.5 py-1.5 rounded-r-md transition-colors flex items-center justify-center',
                    audioMenu === 'output'
                      ? 'bg-zinc-800 text-zinc-100'
                      : isDeafened
                      ? 'bg-red-500/10 text-red-400/80 hover:bg-red-500/20 hover:text-red-300'
                      : 'text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800'
                  )}
                  aria-label={t('settings.voiceVideo.outputDevice', 'Périphérique de sortie')}
                >
                  <AudioChevron
                    className={clsx(
                      'w-3 h-3 transition-transform',
                      audioMenu === 'output' && 'rotate-180'
                    )}
                  />
                </button>
              </Tooltip>
            </div>
          </div>

          <Tooltip content={t('settings.title', 'Paramètres utilisateur')} side="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAudioMenu(null);
                setIsQuickMenuOpen(false);
                setSettingsInitialTab('account');
                setIsSettingsOpen(true);
              }}
              className="p-1.5 hover:bg-zinc-800 rounded-md text-zinc-400 hover:text-zinc-100 transition-colors"
            >
              <Settings className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
      </div>

      <UserSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        initialTab={settingsInitialTab}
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
