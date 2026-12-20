import { create } from 'zustand';
import { type DesktopSourceInfo } from '../vite-env';
import { supabase } from '../supabase';

function safeParse<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) ?? fallback;
  } catch {
    return fallback;
  }
}

function participantsSig(arr: any[] | undefined): string {
  if (!arr || arr.length === 0) return '';
  return arr
    .map((p) => {
      const viewing = Array.isArray(p.viewingStreams)
        ? [...p.viewingStreams].map(String).sort().join(',')
        : '';
      return `${p.id}:${p.isMuted ? 1 : 0}:${p.isDeafened ? 1 : 0}:${p.isStreaming ? 1 : 0}:${p.isStreamPaused ? 1 : 0}:${p.clipsOptOut ? 1 : 0}:${viewing}`;
    })
    .sort()
    .join('|');
}

const isTechnicalParticipant = (
  participantOrId?: string | { id?: string; isAppAudioPublisher?: boolean }
) => {
  if (!participantOrId) return false;
  if (typeof participantOrId === 'string') {
    return participantOrId.endsWith('-appaudio');
  }
  return (
    (typeof participantOrId.id === 'string' && participantOrId.id.endsWith('-appaudio')) ||
    Boolean(participantOrId.isAppAudioPublisher)
  );
};

interface VoiceSettings {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  rnnoiseEnabled?: boolean;
  mutedMicAlertEnabled?: boolean;
  autoGainControl: boolean;
  micGain?: number;
  selectedMicrophoneId?: string;
  selectedSpeakerId?: string;
  inputMode?: 'voice_activity' | 'push_to_talk';
  audioClipBufferEnabled?: boolean;
  clipsOptOut?: boolean;
  videoClipBufferEnabled?: boolean;
  videoClipDurationSec?: 30 | 60 | 120;
  videoClipQuality?: '720p30' | 'native';
  videoClipIncludeVoice?: boolean;
}

export interface ActiveVoiceRecording {
  userId: string;
  userName: string;
  startedAt: string;
}

export interface PendingClip {
  id: string;
  kind: 'audio-clip' | 'session-recording' | 'video-clip';
  fileName: string;
  filePath: string;
  directory: string;
  blob: Blob | null;
  sizeBytes: number;
  durationSec: number;
  serverId: string;
  channelId: string;
  createdAt: number;
  pcmSnapshot?: Int16Array;
  pcmSampleRate?: number;
  videoTrimData?: {
    initSegment: Uint8Array;
    clusters: Array<{ bytes: Uint8Array; timestampMs: number; hasKeyframe: boolean }>;
    durationSec: number;
  };
}

export function resolveClipsEnabled(
  server?: { clips_enabled?: boolean | null } | null,
  channel?: { clips_enabled?: boolean | null } | null
): boolean {
  if (channel && typeof channel.clips_enabled === 'boolean') {
    return channel.clips_enabled;
  }
  if (server && typeof server.clips_enabled === 'boolean') {
    return server.clips_enabled;
  }
  return true;
}

interface ScreenShareQuality {
  width: number;
  height: number;
  frameRate: number;
}

interface NotificationSettings {
  desktop: boolean;
  sounds: boolean;
  everyone: boolean;
  notifyChatMessages: boolean;
  notifyDms: boolean;
  notifyMentions: boolean;
}

export type NotificationLevel = 'all' | 'mentions' | 'muted';

export function resolveServerNotifLevel(
  serverId: string | null | undefined,
  serverNotifPrefs: Record<string, NotificationLevel>,
  mutedServers: string[]
): NotificationLevel {
  if (!serverId) return 'all';
  const pref = serverNotifPrefs[serverId];
  if (pref === 'all' || pref === 'mentions' || pref === 'muted') return pref;
  if (mutedServers.includes(serverId)) return 'muted';
  return 'all';
}

export function resolveChannelNotifLevel(
  channelId: string | null | undefined,
  serverId: string | null | undefined,
  channelNotifPrefs: Record<string, NotificationLevel>,
  serverNotifPrefs: Record<string, NotificationLevel>,
  mutedServers: string[]
): NotificationLevel {
  if (channelId) {
    const chPref = channelNotifPrefs[channelId];
    if (chPref === 'all' || chPref === 'mentions' || chPref === 'muted') {
      return chPref;
    }
  }
  return resolveServerNotifLevel(serverId, serverNotifPrefs, mutedServers);
}

function loadInitialServerNotifPrefs(): Record<string, NotificationLevel> {
  const stored = safeParse<Record<string, NotificationLevel>>('drocsid-server-notif-prefs', {});
  const legacyMuted = safeParse<string[]>('drocsid-muted-servers', []);
  const next: Record<string, NotificationLevel> = { ...stored };
  for (const sid of legacyMuted) {
    if (!next[sid]) next[sid] = 'muted';
  }
  return next;
}

interface Keybinds {
  mute: string;
  deafen: string;
  pushToTalk: string;
  clipAudio?: string;
  clipVideo?: string;
}

export interface Notification {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

export interface VoiceParticipant {
  id: string;
  name: string;
  avatarUrl?: string;
  isMuted: boolean;
  isDeafened?: boolean;
  isStreaming: boolean;
  clipsOptOut?: boolean;
  joinedAt: string;
}

export interface PendingAttachment {
  id: string;
  file: File;
  kind: 'image' | 'video' | 'audio' | 'file';
  previewUrl: string | null;
  spoiler?: boolean;
}

export interface PendingVoiceDraft {
  id: string;
  file: File;
  url: string;
  duration: number;
}

export type VoiceNetworkQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown';

export interface VoiceNetworkStats {
  pingMs: number | null;
  packetLossPct: number | null;
  quality: VoiceNetworkQuality;
}

const DEFAULT_VOICE_NETWORK_STATS: VoiceNetworkStats = {
  pingMs: null,
  packetLossPct: null,
  quality: 'unknown',
};

export interface OptimisticRetryContext {
  channelId: string;
  serverId: string;
  isDM: boolean;
  textToSend: string;
  files: File[];
  uploadedAttachmentsByIndex: Record<number, any>;
  gifUrl: string | null;
  forcedType?: string;
  pollData?: any;
  replyingTo?: any | null;
  previewUrls?: string[];
  fileSpoilers?: boolean[];
}

export interface OptimisticMessageItem {
  tempId: string;
  channelId: string;
  isDM: boolean;
  status: 'sending' | 'failed';
  errorMessage?: string;
  message: {
    id: string;
    channel_id?: string;
    dm_id?: string;
    server_id?: string;
    author_id: string;
    author_name?: string;
    author_avatar?: string;
    content: string;
    attachments: any[];
    reply_to?: string | null;
    created_at: string;
    _optimisticStatus: 'sending' | 'failed';
    _optimisticError?: string;
    _uploadProgress?: number;
    _uploadLoadedBytes?: number;
    _uploadTotalBytes?: number;
    _uploadCurrentFile?: string;
    _uploadFileIndex?: number;
    _uploadFileCount?: number;
  };
  retryContext: OptimisticRetryContext;
}

export interface SavedCustomThemeSlot {
  name: string;
  primaryColor: string;
  intensity: number;
  appearance: 'dark' | 'light';
  updatedAt: number;
}

export interface GlobalAnnouncement {
  id: string;
  message: string;
  severity: 'info' | 'warning' | 'urgent';
  expiresAt: string | null;
  createdAt: string;
}

export interface ServerDataEntry {
  server: any | null;
  channels: any[];
  categories: any[];
  roles: any[];
  members: any[];
  fetchedAt: number;
}

const SERVER_CACHE_TTL_MS = 15000;
const inFlightServerFetches = new Map<string, Promise<ServerDataEntry | null>>();
let inFlightProfileBatch: Promise<void> | null = null;
const pendingProfileIds = new Set<string>();
let inFlightNotificationsFetch: Promise<any[]> | null = null;
let lastNotificationsFetchAt = 0;

export function computeVisibleServerChannels(
  channels: any[],
  server: any,
  roles: any[],
  members: any[],
  userId?: string | null
): any[] {
  const sorted = [...(channels || [])].sort((a, b) => {
    if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
    return a.id.localeCompare(b.id);
  });
  if (!userId) return sorted;
  const isOwner = server?.owner_id === userId;
  if (isOwner) return sorted;

  const member = (members || []).find((m: any) => m.user_id === userId);
  return sorted.filter((c) => {
    const isRestricted = (roles || []).some((r: any) =>
      r.permissions?.includes(`RESTRICT_CHANNEL_${c.id}`)
    );
    let isAdmin = false;
    let isDenied = false;
    let isAllowed = false;

    if (member && Array.isArray(member.roles)) {
      if (member.roles.includes('owner')) return true;
      const userRoles = (roles || []).filter((r: any) => member.roles.includes(r.id));
      for (const role of userRoles) {
        if (role.permissions?.includes('ADMINISTRATOR')) isAdmin = true;
        if (role.permissions?.includes(`DENY_CHANNEL_${c.id}`)) isDenied = true;
        if (role.permissions?.includes(`ALLOW_CHANNEL_${c.id}`)) isAllowed = true;
      }
    }
    if (isAdmin || isAllowed) return true;
    if (isRestricted || isDenied) return false;
    return true;
  });
}

interface AppState {
  isSoundsLoading: boolean;
  setSoundsLoading: (loading: boolean) => void;
  callJoinedSoundPlayed: boolean;
  setCallJoinedSoundPlayed: (played: boolean) => void;
  serverSounds: any[];
  canUseSoundboard: boolean;
  setServerSounds: (sounds: any[]) => void;
  setCanUseSoundboard: (can: boolean) => void;
  selectedServerId: string | null;
  selectedChannelId: string | null;
  selectedDmId: string | null;
  connectedVoiceChannelId: string | null;
  connectedVoiceServerId: string | null;
  isVoiceMuted: boolean;
  isDeafened: boolean;
  isMutedMicAlertVisible: boolean;
  voiceNetworkStats: VoiceNetworkStats;
  setVoiceNetworkStats: (stats: VoiceNetworkStats) => void;
  voiceSettings: VoiceSettings;
  isPTTActive: boolean;
  setIsPTTActive: (active: boolean) => void;
  notificationSettings: NotificationSettings;
  mutedServers: string[];
  mutedDms: string[];
  serverNotifPrefs: Record<string, NotificationLevel>;
  channelNotifPrefs: Record<string, NotificationLevel>;
  keybinds: Keybinds;
  isScreenSharing: boolean;
  isLocalStreamPaused: boolean;
  screenShareQuality: ScreenShareQuality | null;
  localScreenShareStream: MediaStream | null;
  
  activeShareSource: DesktopSourceInfo | null;
  loopbackStatus: 'idle' | 'launching' | 'process_running' | 'stopping' | 'error';
  loopbackOutputPath: string | null;
  loopbackError: string | null;
  screenShareHasAudio: boolean;
  
  remoteScreenShares: Record<string, MediaStream>;
  remoteScreenShareAudioTracks: Record<string, any>;
  viewingScreenShares: Set<string>;
  activeStreamFocus: string | null;
  isStreamChatOpen: boolean;
  streamSplitLayout: 'horizontal' | 'vertical';
  streamChatSplitPct: number;
  isRightSidebarOpen: boolean;
  isMobileNavOpen: boolean;
  mobileTab: 'messages' | 'servers' | 'channels' | 'notifications' | 'profile';
  theme: 'classic' | 'neon' | 'ocean' | 'forest' | 'sunset' | 'dracula' | 'synthwave' | 'nord' | 'monokai' | 'cyberpunk' | 'custom';
  customTheme: {
    primaryColor: string;
    intensity: number;
    appearance: 'dark' | 'light';
  };
  savedCustomThemes: (SavedCustomThemeSlot | null)[];
  onlineUserIds: string[];
  voiceParticipants: Record<string, VoiceParticipant[]>;
  livekitParticipantIdentities: Set<string>; // ✅ Truth from LiveKit
  speakingUsers: Record<string, boolean>;
  globalProfiles: Record<string, any>;
  joinedServerIds: string[];
  highlightedMessageId: string | null;
  notifications: Notification[];
  drafts: Record<string, string>;
  fileDrafts: Record<string, PendingAttachment[]>;
  voiceDrafts: Record<string, PendingVoiceDraft | null>;
  serverChannels: Record<string, any[]>;
  serverDataCache: Record<string, ServerDataEntry>;
  soundboardVolume: number;
  isSoundboardMuted: boolean;
  voiceVolume: number;
  isVoiceVolumeMuted: boolean;
  streamVolume: number;
  isStreamVolumeMuted: boolean;
  peerVolumes: Record<string, number>;
  setPeerVolume: (peerId: string, volume: number) => void;
  setStreamVolume: (volume: number) => void;
  setIsStreamVolumeMuted: (muted: boolean) => void;
  serverSettingsModal: {
    isOpen: boolean;
    serverId: string | null;
    initialTab: 'overview' | 'roles' | 'members' | 'invites' | 'channels' | 'emojis' | 'logs' | 'soundboard' | null;
  };
  appSettings: {
    launchAtStartup: boolean;
    dateFormat: 'dd/MM/yyyy' | 'MM/dd/yyyy' | 'yyyy-MM-dd';
    timeFormat: 'HH:mm' | 'hh:mm a';
    displayMode: 'comfortable' | 'compact';
    fontSize: 14 | 15 | 16;
    voiceOverlayEnabled: boolean;
    voiceOverlayOnlyWhenUnfocused: boolean;
    voiceOverlayPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    voiceOverlayOpacity: number;
  };
  serverOrder: string[];
  
  setServerOrder: (order: string[], userId?: string) => void;
  setSelectedServerId: (id: string | null) => void;
  setSelectedChannelId: (id: string | null) => void;
  setSelectedDmId: (id: string | null) => void;
  setConnectedVoiceChannelId: (id: string | null, serverId?: string | null) => void;
  setIsVoiceMuted: (muted: boolean) => void;
  setIsDeafened: (deafened: boolean) => void;
  setIsMutedMicAlertVisible: (visible: boolean) => void;
  setVoiceSettings: (settings: Partial<VoiceSettings>) => void;
  setNotificationSettings: (settings: Partial<NotificationSettings>) => void;
  setAppSettings: (settings: Partial<AppState['appSettings']>) => void;
  setSoundboardVolume: (volume: number) => void;
  setIsSoundboardMuted: (muted: boolean) => void;
  setVoiceVolume: (volume: number) => void;
  setIsVoiceVolumeMuted: (muted: boolean) => void;
  setServerSettingsModal: (config: Partial<AppState['serverSettingsModal']>) => void;
  toggleMuteServer: (serverId: string) => void;
  setServerNotifPref: (serverId: string, level: NotificationLevel) => void;
  setChannelNotifPref: (channelId: string, level: NotificationLevel) => void;
  toggleMuteDm: (dmId: string) => void;
  setKeybinds: (keybinds: Partial<Keybinds>) => void;
  setIsScreenSharing: (isSharing: boolean) => void;
  setIsLocalStreamPaused: (paused: boolean) => void;
  setScreenShareQuality: (quality: ScreenShareQuality | null) => void;
  setLocalScreenShareStream: (stream: MediaStream | null) => void;
  setRemoteScreenShares: (shares: Record<string, MediaStream> | ((prev: Record<string, MediaStream>) => Record<string, MediaStream>)) => void;
  setRemoteScreenShareAudioTracks: (tracks: Record<string, any> | ((prev: Record<string, any>) => Record<string, any>)) => void;
  setViewingScreenShares: (shares: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
  setActiveStreamFocus: (uid: string | null) => void;
  setIsStreamChatOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setStreamSplitLayout: (layout: 'horizontal' | 'vertical') => void;
  setStreamChatSplitPct: (pct: number) => void;
  setActiveShareSource: (source: DesktopSourceInfo | null) => void;
  setLoopbackStatus: (status: 'idle' | 'launching' | 'process_running' | 'stopping' | 'error') => void;
  setLoopbackOutputPath: (path: string | null) => void;
  setLoopbackError: (error: string | null) => void;
  setScreenShareHasAudio: (hasAudio: boolean) => void;
  setIsRightSidebarOpen: (isOpen: boolean | ((prev: boolean) => boolean)) => void;
  setIsMobileNavOpen: (isOpen: boolean | ((prev: boolean) => boolean)) => void;
  setTheme: (theme: 'classic' | 'neon' | 'ocean' | 'forest' | 'sunset' | 'dracula' | 'synthwave' | 'nord' | 'monokai' | 'cyberpunk' | 'custom') => void;
  setCustomTheme: (theme: Partial<AppState['customTheme']>) => void;
  saveCustomThemeSlot: (slotIndex: number, name?: string) => void;
  deleteCustomThemeSlot: (slotIndex: number) => void;
  applySavedCustomTheme: (slotIndex: number) => void;
  setOnlineUserIds: (ids: string[]) => void;
  setVoiceParticipants: (channelId: string, participants: VoiceParticipant[]) => void;
  activeVoiceRecordings: Record<string, ActiveVoiceRecording | null>;
  setActiveVoiceRecording: (channelId: string, recording: ActiveVoiceRecording | null) => void;
  pendingClip: PendingClip | null;
  setPendingClip: (clip: PendingClip | null) => void;
  isSessionRecordingLocal: boolean;
  setIsSessionRecordingLocal: (recording: boolean) => void;
  audioClipBufferReady: boolean;
  setAudioClipBufferReady: (ready: boolean) => void;
  videoClipBufferActive: boolean;
  setVideoClipBufferActive: (active: boolean) => void;
  activeClipStreamId: string | null;
  setActiveClipStreamId: (uid: string | null) => void;
  setGlobalProfile: (profile: any) => void;
  setGlobalProfiles: (profiles: any[]) => void;
  removeGlobalProfile: (userId: string) => void;
  ensureProfilesLoaded: (userIds: string[]) => Promise<void>;
  ensureServerData: (
    serverId: string,
    options?: { force?: boolean; currentUserId?: string | null }
  ) => Promise<ServerDataEntry | null>;
  patchServerInCache: (serverId: string, patch: any) => void;
  setServerChannelsInCache: (serverId: string, channels: any[], currentUserId?: string | null) => void;
  upsertChannelInCache: (serverId: string, channel: any, currentUserId?: string | null) => void;
  removeChannelInCache: (serverId: string, channelId: string, currentUserId?: string | null) => void;
  setServerCategoriesInCache: (serverId: string, categories: any[]) => void;
  setServerRolesInCache: (serverId: string, roles: any[], currentUserId?: string | null) => void;
  setServerMembersInCache: (serverId: string, members: any[], currentUserId?: string | null) => void;
  setJoinedServerIds: (ids: string[]) => void;
  syncVoiceParticipantsWithLiveKit: (channelId: string, identities: string[]) => void;
  setUserSpeaking: (userId: string, isSpeaking: boolean) => void;
  setRemoteSpeakers: (speakerIds: string[], localUserId?: string) => void;
  clearSpeakingUsers: () => void;
  setHighlightedMessageId: (id: string | null) => void;
  setDraft: (id: string, content: string) => void;
  setFileDrafts: (
    channelId: string,
    updater: PendingAttachment[] | ((prev: PendingAttachment[]) => PendingAttachment[])
  ) => void;
  clearFileDrafts: (channelId: string, revokePreviews?: boolean) => void;
  setVoiceDraft: (
    channelId: string,
    draft: PendingVoiceDraft | null,
    revokeExisting?: boolean
  ) => void;
  setServerChannels: (serverId: string, channels: any[]) => void;
  addNotification: (message: string, type?: 'success' | 'error' | 'info') => void;
  removeNotification: (id: string) => void;
  setMobileTab: (tab: 'messages' | 'servers' | 'channels' | 'notifications' | 'profile') => void;
  optimisticMessages: Record<string, OptimisticMessageItem[]>;
  addOptimisticMessage: (item: OptimisticMessageItem) => void;
  updateOptimisticMessage: (channelId: string, tempId: string, updater: (item: OptimisticMessageItem) => OptimisticMessageItem) => void;
  removeOptimisticMessage: (channelId: string, tempId: string, revokePreviews?: boolean) => void;
  unreadNotifications: any[];
  unreadNotificationsUserId: string | null;
  refreshUnreadNotifications: (userId: string, force?: boolean) => Promise<any[]>;
  markLocalNotificationsRead: (filter: {
    serverId?: string;
    channelId?: string;
    dmId?: string;
    allDms?: boolean;
  }) => void;
  globalAnnouncement: GlobalAnnouncement | null;
  dismissedAnnouncementId: string | null;
  setGlobalAnnouncement: (announcement: GlobalAnnouncement | null) => void;
  dismissGlobalAnnouncement: (id: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  isSoundsLoading: false,
  setSoundsLoading: (loading) => set({ isSoundsLoading: loading }),
  callJoinedSoundPlayed: false,
  setCallJoinedSoundPlayed: (played) => set({ callJoinedSoundPlayed: played }),
  serverSounds: [],
  canUseSoundboard: false,
  selectedServerId: null,
  selectedChannelId: null,
  selectedDmId: null,
  connectedVoiceChannelId: null,
  connectedVoiceServerId: null,
  isVoiceMuted: false,
  isDeafened: false,
  isMutedMicAlertVisible: false,
  voiceNetworkStats: DEFAULT_VOICE_NETWORK_STATS,
  isPTTActive: false,
  setIsPTTActive: (active) => set({ isPTTActive: active }),
  voiceSettings: safeParse('drocsid-voice-settings', { echoCancellation: true, noiseSuppression: true, rnnoiseEnabled: true, mutedMicAlertEnabled: true, autoGainControl: true, micGain: 100, inputMode: 'voice_activity', audioClipBufferEnabled: true, clipsOptOut: false, videoClipBufferEnabled: false, videoClipDurationSec: 30, videoClipQuality: '720p30', videoClipIncludeVoice: true }),
  notificationSettings: safeParse('drocsid-notification-settings', { desktop: true, sounds: true, everyone: true, notifyChatMessages: true, notifyDms: true, notifyMentions: true }),
  mutedServers: safeParse('drocsid-muted-servers', []),
  mutedDms: safeParse('drocsid-muted-dms', []),
  serverNotifPrefs: loadInitialServerNotifPrefs(),
  channelNotifPrefs: safeParse('drocsid-channel-notif-prefs', {}),
  isScreenSharing: false,
  isLocalStreamPaused: false,
  screenShareQuality: null,
  localScreenShareStream: null,

  activeShareSource: null,
  loopbackStatus: 'idle',
  loopbackOutputPath: null,
  loopbackError: null,
  screenShareHasAudio: false,

  remoteScreenShares: {},
  remoteScreenShareAudioTracks: {},
  viewingScreenShares: new Set(),
  activeStreamFocus: null,
  isStreamChatOpen: safeParse('drocsid-stream-chat-open', true),
  streamSplitLayout: safeParse<'horizontal' | 'vertical'>('drocsid-stream-split-layout', 'horizontal'),
  streamChatSplitPct: safeParse('drocsid-stream-split-pct', 36),
  isRightSidebarOpen: false,
  isMobileNavOpen: true,
  mobileTab: 'messages',
  theme: (localStorage.getItem('drocsid-theme') as 'classic' | 'neon' | 'ocean' | 'forest' | 'sunset' | 'dracula' | 'synthwave' | 'nord' | 'monokai' | 'cyberpunk' | 'custom') || 'classic',
  customTheme: safeParse('drocsid-custom-theme', { primaryColor: '#5865F2', intensity: 75, appearance: 'dark' }),
  savedCustomThemes: (() => {
    const raw = safeParse<(SavedCustomThemeSlot | null)[]>('drocsid-saved-custom-themes', [null, null, null]);
    const normalized: (SavedCustomThemeSlot | null)[] = [null, null, null];
    if (Array.isArray(raw)) {
      for (let i = 0; i < 3; i++) {
        const slot = raw[i];
        if (slot && typeof slot.primaryColor === 'string') {
          normalized[i] = {
            name: typeof slot.name === 'string' && slot.name.trim() ? slot.name.trim() : `Theme ${i + 1}`,
            primaryColor: slot.primaryColor,
            intensity: typeof slot.intensity === 'number' ? slot.intensity : 75,
            appearance: slot.appearance === 'light' ? 'light' : 'dark',
            updatedAt: typeof slot.updatedAt === 'number' ? slot.updatedAt : Date.now(),
          };
        }
      }
    }
    return normalized;
  })(),
  onlineUserIds: [],
  voiceParticipants: {},
  activeVoiceRecordings: {},
  pendingClip: null,
  isSessionRecordingLocal: false,
  audioClipBufferReady: false,
  videoClipBufferActive: false,
  activeClipStreamId: null,
  livekitParticipantIdentities: new Set(),
  speakingUsers: {},
  globalProfiles: {},
  joinedServerIds: [],
  highlightedMessageId: null,
  notifications: [],
  drafts: safeParse('drocsid-drafts', {}),
  fileDrafts: {},
  voiceDrafts: {},
  serverChannels: {},
  serverDataCache: {},
  soundboardVolume: safeParse('drocsid-soundboard-volume', 0.1),
  isSoundboardMuted: safeParse('drocsid-soundboard-muted', false),
  voiceVolume: safeParse('drocsid-voice-volume', 1.0),
  isVoiceVolumeMuted: safeParse('drocsid-voice-volume-muted', false),
  streamVolume: safeParse('drocsid-stream-volume', 1.0),
  isStreamVolumeMuted: safeParse('drocsid-stream-volume-muted', false),
  peerVolumes: safeParse('drocsid-peer-volumes', {}),
  serverSettingsModal: {
    isOpen: false,
    serverId: null,
    initialTab: null
  },
  keybinds: safeParse('drocsid-keybinds', { mute: 'CommandOrControl+Shift+M', deafen: 'CommandOrControl+Shift+D', pushToTalk: '', clipAudio: '', clipVideo: '' }),
  appSettings: {
    launchAtStartup: false,
    dateFormat: 'dd/MM/yyyy',
    timeFormat: 'HH:mm',
    displayMode: 'comfortable',
    fontSize: 15,
    voiceOverlayEnabled: true,
    voiceOverlayOnlyWhenUnfocused: true,
    voiceOverlayPosition: 'top-left',
    voiceOverlayOpacity: 0.72,
    ...safeParse('drocsid-app-settings', {}),
  },
  serverOrder: safeParse('drocsid-server-order', []),
  optimisticMessages: {},
  unreadNotifications: [],
  unreadNotificationsUserId: null,
  globalAnnouncement: null,
  dismissedAnnouncementId: (() => {
    try {
      return localStorage.getItem('drocsid-dismissed-announcement-id');
    } catch {
      return null;
    }
  })(),
  
  setServerOrder: (order, userId) => set(() => {
    localStorage.setItem('drocsid-server-order', JSON.stringify(order));
    if (userId) {
      localStorage.setItem(`drocsid-server-order-${userId}`, JSON.stringify(order));
      supabase.auth.updateUser({ data: { server_order: order } }).catch((err) => {
        console.warn('Could not sync server_order to Supabase metadata:', err);
      });
    }
    return { serverOrder: order };
  }),
  setServerSounds: (sounds) => set({ serverSounds: sounds }),
  setCanUseSoundboard: (can) => set({ canUseSoundboard: can }),
  setSelectedServerId: (id) => set((state) => {
    if (state.selectedServerId === id && id !== null) return state;
    return {
      selectedServerId: id,
      selectedChannelId: null,
      selectedDmId: null,
      activeStreamFocus: null,
      isMobileNavOpen: true,
      ...(id === null ? { isRightSidebarOpen: false } : {}),
    };
  }),
  setSelectedChannelId: (id) => set((state) => ({
    selectedChannelId: id,
    selectedDmId: null,
    activeStreamFocus: state.isStreamChatOpen ? state.activeStreamFocus : null,
    isMobileNavOpen: false,
  })),
  setSelectedDmId: (id) => set((state) => ({
    selectedDmId: id,
    selectedServerId: null,
    selectedChannelId: null,
    activeStreamFocus: state.isStreamChatOpen ? state.activeStreamFocus : null,
    isMobileNavOpen: false,
    ...(id === null || state.selectedServerId !== null ? { isRightSidebarOpen: false } : {}),
  })),
  setConnectedVoiceChannelId: (id, serverId = null) => {
    const state = useAppStore.getState();
    // Reset call joined sound flag and speaking indicators when joining or leaving
    if (id !== state.connectedVoiceChannelId) {
      set({ callJoinedSoundPlayed: false, speakingUsers: {}, voiceNetworkStats: DEFAULT_VOICE_NETWORK_STATS });
    }
    if (!id) {
      set({
        livekitParticipantIdentities: new Set(),
        isMutedMicAlertVisible: false,
        speakingUsers: {},
        voiceNetworkStats: DEFAULT_VOICE_NETWORK_STATS,
      });
    }
    set({ connectedVoiceChannelId: id, connectedVoiceServerId: serverId });
  },
  setVoiceNetworkStats: (stats) => set((state) => {
    const cur = state.voiceNetworkStats;
    if (
      cur.pingMs === stats.pingMs &&
      cur.packetLossPct === stats.packetLossPct &&
      cur.quality === stats.quality
    ) {
      return state;
    }
    return { voiceNetworkStats: stats };
  }),
  setIsVoiceMuted: (muted) => set((state) => ({
    isVoiceMuted: muted,
    isMutedMicAlertVisible: muted ? state.isMutedMicAlertVisible : false,
  })),
  setIsDeafened: (deafened) => set((state) => ({
    isDeafened: deafened,
    isMutedMicAlertVisible: deafened ? false : state.isMutedMicAlertVisible,
  })),
  setIsMutedMicAlertVisible: (visible) => set({ isMutedMicAlertVisible: visible }),
  setVoiceSettings: (settings) => set((state) => {
    const newSettings = { ...state.voiceSettings, ...settings };
    localStorage.setItem('drocsid-voice-settings', JSON.stringify(newSettings));
    return { voiceSettings: newSettings };
  }),
  setNotificationSettings: (settings) => set((state) => {
    const newSettings = { ...state.notificationSettings, ...settings };
    localStorage.setItem('drocsid-notification-settings', JSON.stringify(newSettings));
    return { notificationSettings: newSettings };
  }),
  setAppSettings: (settings) => set((state) => {
    const newSettings = { ...state.appSettings, ...settings };
    localStorage.setItem('drocsid-app-settings', JSON.stringify(newSettings));
    
    // Notify Electron about startup preference if it changed
    if ((window as any).electron && typeof (window as any).electron.setLaunchAtStartup === 'function' && settings.hasOwnProperty('launchAtStartup')) {
        (window as any).electron.setLaunchAtStartup(newSettings.launchAtStartup);
    }
    
    return { appSettings: newSettings };
  }),
  setServerSettingsModal: (config) => set((state) => ({
    serverSettingsModal: { ...state.serverSettingsModal, ...config }
  })),
  toggleMuteServer: (serverId) => set((state) => {
    const currentLevel = resolveServerNotifLevel(serverId, state.serverNotifPrefs, state.mutedServers);
    const nextLevel: NotificationLevel = currentLevel === 'muted' ? 'all' : 'muted';
    const nextPrefs = { ...state.serverNotifPrefs, [serverId]: nextLevel };
    const newMuted = nextLevel === 'muted'
      ? Array.from(new Set([...state.mutedServers, serverId]))
      : state.mutedServers.filter(id => id !== serverId);
    localStorage.setItem('drocsid-muted-servers', JSON.stringify(newMuted));
    localStorage.setItem('drocsid-server-notif-prefs', JSON.stringify(nextPrefs));
    return { mutedServers: newMuted, serverNotifPrefs: nextPrefs };
  }),
  setServerNotifPref: (serverId, level) => set((state) => {
    const nextPrefs = { ...state.serverNotifPrefs };
    if (level === 'all') {
      delete nextPrefs[serverId];
    } else {
      nextPrefs[serverId] = level;
    }
    const newMuted = level === 'muted'
      ? Array.from(new Set([...state.mutedServers, serverId]))
      : state.mutedServers.filter(id => id !== serverId);
    localStorage.setItem('drocsid-muted-servers', JSON.stringify(newMuted));
    localStorage.setItem('drocsid-server-notif-prefs', JSON.stringify(nextPrefs));
    return { serverNotifPrefs: nextPrefs, mutedServers: newMuted };
  }),
  setChannelNotifPref: (channelId, level) => set((state) => {
    const nextPrefs = { ...state.channelNotifPrefs, [channelId]: level };
    localStorage.setItem('drocsid-channel-notif-prefs', JSON.stringify(nextPrefs));
    return { channelNotifPrefs: nextPrefs };
  }),
  toggleMuteDm: (dmId) => set((state) => {
    const isMuted = state.mutedDms.includes(dmId);
    const newMuted = isMuted 
      ? state.mutedDms.filter(id => id !== dmId)
      : [...state.mutedDms, dmId];
    localStorage.setItem('drocsid-muted-dms', JSON.stringify(newMuted));
    return { mutedDms: newMuted };
  }),
  setKeybinds: (keybinds) => set((state) => {
    const newKeybinds = { ...state.keybinds, ...keybinds };
    localStorage.setItem('drocsid-keybinds', JSON.stringify(newKeybinds));
    
    // Notify Electron immediately
    if ((window as any).electron && typeof (window as any).electron.updateShortcuts === 'function') {
        (window as any).electron.updateShortcuts(newKeybinds);
    }
    
    return { keybinds: newKeybinds };
  }),
  setIsScreenSharing: (isSharing) => set((state) => ({
    isScreenSharing: isSharing,
    isLocalStreamPaused: isSharing ? state.isLocalStreamPaused : false,
  })),
  setIsLocalStreamPaused: (paused) => set({ isLocalStreamPaused: paused }),
  setScreenShareQuality: (quality) => set({ screenShareQuality: quality }),
  setLocalScreenShareStream: (stream) => set((state) => {
    if (stream === null && state.localScreenShareStream) {
      state.localScreenShareStream.getTracks().forEach(track => {
        track.stop();
      });
    }
    return { localScreenShareStream: stream };
  }),
  setRemoteScreenShares: (shares) => set((state) => {
    const newShares = typeof shares === 'function' ? shares(state.remoteScreenShares) : shares;
    // Do NOT call track.stop() on remote WebRTC tracks — LiveKit owns their lifecycle.
    return { remoteScreenShares: newShares };
  }),
  setRemoteScreenShareAudioTracks: (tracks) => set((state) => ({
    remoteScreenShareAudioTracks:
      typeof tracks === 'function' ? tracks(state.remoteScreenShareAudioTracks) : tracks
  })),
  setViewingScreenShares: (shares) => set((state) => ({
    viewingScreenShares: typeof shares === 'function' ? shares(state.viewingScreenShares) : shares
  })),
  setActiveStreamFocus: (uid) => set({ activeStreamFocus: uid }),
  setIsStreamChatOpen: (open) => set((state) => {
    const next = typeof open === 'function' ? open(state.isStreamChatOpen) : open;
    localStorage.setItem('drocsid-stream-chat-open', JSON.stringify(next));
    return { isStreamChatOpen: next };
  }),
  setStreamSplitLayout: (layout) => set(() => {
    localStorage.setItem('drocsid-stream-split-layout', JSON.stringify(layout));
    return { streamSplitLayout: layout };
  }),
  setStreamChatSplitPct: (pct) => set(() => {
    const clamped = Math.max(22, Math.min(65, Math.round(pct)));
    localStorage.setItem('drocsid-stream-split-pct', JSON.stringify(clamped));
    return { streamChatSplitPct: clamped };
  }),
  setIsRightSidebarOpen: (isOpen) => set((state) => ({
    isRightSidebarOpen: typeof isOpen === 'function' ? isOpen(state.isRightSidebarOpen) : isOpen
  })),
  setActiveShareSource: (source) => set({ activeShareSource: source }),
  setLoopbackStatus: (status) => set({ loopbackStatus: status }),
  setLoopbackOutputPath: (path) => set({ loopbackOutputPath: path }),
  setLoopbackError: (error) => set({ loopbackError: error }),
  setScreenShareHasAudio: (hasAudio) => set({ screenShareHasAudio: hasAudio }),
  setIsMobileNavOpen: (isOpen) => set((state) => ({
    isMobileNavOpen: typeof isOpen === 'function' ? isOpen(state.isMobileNavOpen) : isOpen
  })),
  setMobileTab: (tab) => set({ mobileTab: tab }),
  setSoundboardVolume: (volume) => set(() => {
    localStorage.setItem('drocsid-soundboard-volume', JSON.stringify(volume));
    return { soundboardVolume: volume };
  }),
  setIsSoundboardMuted: (muted) => set(() => {
    localStorage.setItem('drocsid-soundboard-muted', JSON.stringify(muted));
    return { isSoundboardMuted: muted };
  }),
  setVoiceVolume: (volume) => set(() => {
    localStorage.setItem('drocsid-voice-volume', JSON.stringify(volume));
    return { voiceVolume: volume };
  }),
  setIsVoiceVolumeMuted: (muted) => set(() => {
    localStorage.setItem('drocsid-voice-volume-muted', JSON.stringify(muted));
    return { isVoiceVolumeMuted: muted };
  }),
  setPeerVolume: (peerId, volume) => set((state) => {
    const newPeerVolumes = { ...state.peerVolumes, [peerId]: volume };
    localStorage.setItem('drocsid-peer-volumes', JSON.stringify(newPeerVolumes));
    return { peerVolumes: newPeerVolumes };
  }),
	setStreamVolume: (volume) => set(() => {
	  localStorage.setItem('drocsid-stream-volume', JSON.stringify(volume));
	  return { streamVolume: volume };
	}),
	setIsStreamVolumeMuted: (muted) => set(() => {
	  localStorage.setItem('drocsid-stream-volume-muted', JSON.stringify(muted));
	  return { isStreamVolumeMuted: muted };
	}),
  setTheme: (theme) => {
    localStorage.setItem('drocsid-theme', theme);
    set({ theme });
  },
  setCustomTheme: (customTheme) => set((state) => {
    const newCustomTheme = { ...state.customTheme, ...customTheme };
    localStorage.setItem('drocsid-custom-theme', JSON.stringify(newCustomTheme));
    return { customTheme: newCustomTheme };
  }),
  saveCustomThemeSlot: (slotIndex, name) => set((state) => {
    if (slotIndex < 0 || slotIndex > 2) return state;
    const nextSlots = [...state.savedCustomThemes];
    const existing = nextSlots[slotIndex];
    const trimmedName = name?.trim() || existing?.name || `Thème ${slotIndex + 1}`;
    nextSlots[slotIndex] = {
      name: trimmedName,
      primaryColor: state.customTheme.primaryColor,
      intensity: state.customTheme.intensity,
      appearance: state.customTheme.appearance,
      updatedAt: Date.now(),
    };
    localStorage.setItem('drocsid-saved-custom-themes', JSON.stringify(nextSlots));
    return { savedCustomThemes: nextSlots };
  }),
  deleteCustomThemeSlot: (slotIndex) => set((state) => {
    if (slotIndex < 0 || slotIndex > 2) return state;
    const nextSlots = [...state.savedCustomThemes];
    nextSlots[slotIndex] = null;
    localStorage.setItem('drocsid-saved-custom-themes', JSON.stringify(nextSlots));
    return { savedCustomThemes: nextSlots };
  }),
  applySavedCustomTheme: (slotIndex) => set((state) => {
    const slot = state.savedCustomThemes[slotIndex];
    if (!slot) return state;
    const nextCustom = {
      primaryColor: slot.primaryColor,
      intensity: slot.intensity,
      appearance: slot.appearance,
    };
    localStorage.setItem('drocsid-custom-theme', JSON.stringify(nextCustom));
    localStorage.setItem('drocsid-theme', 'custom');
    return {
      customTheme: nextCustom,
      theme: 'custom',
    };
  }),
  setOnlineUserIds: (ids: string[]) => set({ onlineUserIds: ids }),
  setVoiceParticipants: (channelId: string, participants: any[]) => set((state) => {
  const sanitizedMap = new Map<string, any>();
  for (const p of participants || []) {
    if (!p || !p.id || isTechnicalParticipant(p)) continue;
    const prev = sanitizedMap.get(p.id);
    if (!prev) {
      sanitizedMap.set(p.id, p);
    } else {
      sanitizedMap.set(p.id, {
        ...prev,
        ...p,
        isStreaming: Boolean(prev.isStreaming || p.isStreaming),
        isMuted: Boolean(p.isMuted ?? prev.isMuted),
        isDeafened: Boolean(p.isDeafened ?? prev.isDeafened),
        clipsOptOut: Boolean(p.clipsOptOut ?? prev.clipsOptOut),
      });
    }
  }
  const current = state.voiceParticipants[channelId];
  const finalParticipants = Array.from(sanitizedMap.values());

  if (participantsSig(current) === participantsSig(finalParticipants)) return state;

  // Charger les profils manquants en arrière-plan
  const currentProfiles = state.globalProfiles;
  const missingProfileIds = finalParticipants
    .map(p => p.id)
    .filter(id => !currentProfiles[id] && !isTechnicalParticipant(id));

  if (missingProfileIds.length > 0) {
    import('../supabase').then(({ supabase }) => {
      supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url')
        .in('id', missingProfileIds)
        .then(({ data }) => {
          if (data && data.length > 0) {
            useAppStore.getState().setGlobalProfiles(data);
          }
        });
    });
  }

  return {
    voiceParticipants: {
      ...state.voiceParticipants,
      [channelId]: finalParticipants
    }
  };
}),
  setActiveVoiceRecording: (channelId, recording) => set((state) => {
    const prev = state.activeVoiceRecordings[channelId] || null;
    if (
      prev?.userId === recording?.userId &&
      prev?.startedAt === recording?.startedAt &&
      prev?.userName === recording?.userName
    ) {
      return state;
    }
    const next = { ...state.activeVoiceRecordings };
    if (recording) next[channelId] = recording;
    else delete next[channelId];
    return { activeVoiceRecordings: next };
  }),
  setPendingClip: (clip) => set({ pendingClip: clip }),
  setIsSessionRecordingLocal: (recording) => set({ isSessionRecordingLocal: recording }),
  setAudioClipBufferReady: (ready) => set((state) => (
    state.audioClipBufferReady === ready ? state : { audioClipBufferReady: ready }
  )),
  setVideoClipBufferActive: (active) => set((state) => (
    state.videoClipBufferActive === active ? state : { videoClipBufferActive: active }
  )),
  setActiveClipStreamId: (uid) => set((state) => (
    state.activeClipStreamId === uid ? state : { activeClipStreamId: uid }
  )),
  setGlobalProfile: (profile: any) => set((state) => ({
    globalProfiles: { ...state.globalProfiles, [profile.id]: profile }
  })),
  setGlobalProfiles: (profiles: any[]) => set((state) => {
    if (!profiles || profiles.length === 0) return state;
    const newProfiles = { ...state.globalProfiles };
    profiles.forEach(p => {
      if (p?.id) newProfiles[p.id] = { ...(newProfiles[p.id] || {}), ...p };
    });
    return { globalProfiles: newProfiles };
  }),
  removeGlobalProfile: (userId: string) => set((state) => {
    if (!state.globalProfiles[userId]) return state;
    const next = { ...state.globalProfiles };
    delete next[userId];
    return { globalProfiles: next };
  }),
  ensureProfilesLoaded: async (userIds: string[]) => {
    const state = useAppStore.getState();
    let queued = false;
    for (const id of userIds || []) {
      if (id && !state.globalProfiles[id] && !pendingProfileIds.has(id)) {
        pendingProfileIds.add(id);
        queued = true;
      }
    }
    if (!queued) {
      if (inFlightProfileBatch) await inFlightProfileBatch;
      return;
    }

    if (inFlightProfileBatch) {
      await inFlightProfileBatch;
      return;
    }

    const batchPromise = (async () => {
      try {
        while (pendingProfileIds.size > 0) {
          const idsToFetch = Array.from(pendingProfileIds);
          pendingProfileIds.clear();
          const { data } = await supabase
            .from('profiles')
            .select('*')
            .in('id', idsToFetch);
          if (data && data.length > 0) {
            useAppStore.getState().setGlobalProfiles(data);
          }
        }
      } catch (err) {
        console.warn('[appStore] ensureProfilesLoaded failed:', err);
      } finally {
        if (inFlightProfileBatch === batchPromise) {
          inFlightProfileBatch = null;
        }
      }
    })();

    inFlightProfileBatch = batchPromise;
    await batchPromise;
  },
  ensureServerData: async (serverId, options) => {
    if (!serverId || serverId === 'DM') return null;
    const force = Boolean(options?.force);
    const currentUserId = options?.currentUserId;
    const state = useAppStore.getState();
    const existing = state.serverDataCache[serverId];

    if (!force && existing && Date.now() - existing.fetchedAt < SERVER_CACHE_TTL_MS) {
      if (currentUserId) {
        const visible = computeVisibleServerChannels(
          existing.channels,
          existing.server,
          existing.roles,
          existing.members,
          currentUserId
        );
        if (!state.serverChannels[serverId]) {
          state.setServerChannels(serverId, visible);
        }
      }
      return existing;
    }

    const inFlight = inFlightServerFetches.get(serverId);
    if (inFlight && !force) {
      return inFlight;
    }

    const fetchPromise = (async (): Promise<ServerDataEntry | null> => {
      try {
        const [
          { data: serverData },
          { data: channelsData },
          { data: categoriesData },
          { data: rolesData },
          { data: membersData },
        ] = await Promise.all([
          supabase.from('servers').select('*').eq('id', serverId).maybeSingle(),
          supabase.from('channels').select('*').eq('server_id', serverId),
          supabase.from('categories').select('*').eq('server_id', serverId),
          supabase.from('roles').select('*').eq('server_id', serverId).order('order', { ascending: true }),
          supabase.from('server_members').select('*').eq('server_id', serverId),
        ]);

        const sortedChannels = [...(channelsData || [])].sort((a, b) => {
          if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
          return a.id.localeCompare(b.id);
        });
        const sortedCategories = [...(categoriesData || [])].sort(
          (a, b) => (a.order || 0) - (b.order || 0)
        );
        const sortedRoles = [...(rolesData || [])].sort(
          (a, b) => (a.order || 0) - (b.order || 0)
        );
        const members = membersData || [];

        const entry: ServerDataEntry = {
          server: serverData ?? null,
          channels: sortedChannels,
          categories: sortedCategories,
          roles: sortedRoles,
          members,
          fetchedAt: Date.now(),
        };

        set((prev) => {
          const nextServerChannels = { ...prev.serverChannels };
          if (currentUserId) {
            nextServerChannels[serverId] = computeVisibleServerChannels(
              entry.channels,
              entry.server,
              entry.roles,
              entry.members,
              currentUserId
            );
          }
          return {
            serverDataCache: {
              ...prev.serverDataCache,
              [serverId]: entry,
            },
            serverChannels: nextServerChannels,
          };
        });

        const memberIds = members.map((m: any) => m.user_id).filter(Boolean);
        if (memberIds.length > 0) {
          void useAppStore.getState().ensureProfilesLoaded(memberIds);
        }

        return entry;
      } catch (err) {
        console.error('[appStore] ensureServerData failed:', err);
        return null;
      } finally {
        if (inFlightServerFetches.get(serverId) === fetchPromise) {
          inFlightServerFetches.delete(serverId);
        }
      }
    })();

    inFlightServerFetches.set(serverId, fetchPromise);
    return fetchPromise;
  },
  patchServerInCache: (serverId, patch) => set((state) => {
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const nextServer = { ...(existing.server || {}), ...patch };
    const nextEntry: ServerDataEntry = {
      ...existing,
      server: nextServer,
      fetchedAt: Date.now(),
    };
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
    };
  }),
  setServerChannelsInCache: (serverId, channels, currentUserId) => set((state) => {
    const sortedChannels = [...(channels || [])].sort((a, b) => {
      if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
      return a.id.localeCompare(b.id);
    });
    const existing = state.serverDataCache[serverId];
    const nextEntry: ServerDataEntry = existing
      ? { ...existing, channels: sortedChannels, fetchedAt: Date.now() }
      : { server: null, channels: sortedChannels, categories: [], roles: [], members: [], fetchedAt: Date.now() };
    const nextServerChannels = { ...state.serverChannels };
    if (currentUserId) {
      nextServerChannels[serverId] = computeVisibleServerChannels(
        sortedChannels,
        nextEntry.server,
        nextEntry.roles,
        nextEntry.members,
        currentUserId
      );
    }
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
      serverChannels: nextServerChannels,
    };
  }),
  upsertChannelInCache: (serverId, channel, currentUserId) => set((state) => {
    if (!channel?.id) return state;
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const exists = existing.channels.some((c) => c.id === channel.id);
    const nextChannels = (exists
      ? existing.channels.map((c) => (c.id === channel.id ? { ...c, ...channel } : c))
      : [...existing.channels, channel]
    ).sort((a, b) => {
      if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
      return a.id.localeCompare(b.id);
    });
    const nextEntry: ServerDataEntry = {
      ...existing,
      channels: nextChannels,
      fetchedAt: Date.now(),
    };
    const nextServerChannels = { ...state.serverChannels };
    if (currentUserId) {
      nextServerChannels[serverId] = computeVisibleServerChannels(
        nextChannels,
        nextEntry.server,
        nextEntry.roles,
        nextEntry.members,
        currentUserId
      );
    }
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
      serverChannels: nextServerChannels,
    };
  }),
  removeChannelInCache: (serverId, channelId, currentUserId) => set((state) => {
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const nextChannels = existing.channels.filter((c) => c.id !== channelId);
    const nextEntry: ServerDataEntry = {
      ...existing,
      channels: nextChannels,
      fetchedAt: Date.now(),
    };
    const nextServerChannels = { ...state.serverChannels };
    if (currentUserId) {
      nextServerChannels[serverId] = computeVisibleServerChannels(
        nextChannels,
        nextEntry.server,
        nextEntry.roles,
        nextEntry.members,
        currentUserId
      );
    }
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
      serverChannels: nextServerChannels,
    };
  }),
  setServerCategoriesInCache: (serverId, categories) => set((state) => {
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const sorted = [...(categories || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    return {
      serverDataCache: {
        ...state.serverDataCache,
        [serverId]: { ...existing, categories: sorted, fetchedAt: Date.now() },
      },
    };
  }),
  setServerRolesInCache: (serverId, roles, currentUserId) => set((state) => {
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const sorted = [...(roles || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    const nextEntry: ServerDataEntry = { ...existing, roles: sorted, fetchedAt: Date.now() };
    const nextServerChannels = { ...state.serverChannels };
    if (currentUserId) {
      nextServerChannels[serverId] = computeVisibleServerChannels(
        nextEntry.channels,
        nextEntry.server,
        sorted,
        nextEntry.members,
        currentUserId
      );
    }
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
      serverChannels: nextServerChannels,
    };
  }),
  setServerMembersInCache: (serverId, members, currentUserId) => set((state) => {
    const existing = state.serverDataCache[serverId];
    if (!existing) return state;
    const nextEntry: ServerDataEntry = { ...existing, members: members || [], fetchedAt: Date.now() };
    const nextServerChannels = { ...state.serverChannels };
    if (currentUserId) {
      nextServerChannels[serverId] = computeVisibleServerChannels(
        nextEntry.channels,
        nextEntry.server,
        nextEntry.roles,
        nextEntry.members,
        currentUserId
      );
    }
    return {
      serverDataCache: { ...state.serverDataCache, [serverId]: nextEntry },
      serverChannels: nextServerChannels,
    };
  }),
  setJoinedServerIds: (ids: string[]) => set((state) => {
    if (
      state.joinedServerIds.length === ids.length &&
      ids.every((id, idx) => state.joinedServerIds[idx] === id)
    ) {
      return state;
    }
    return { joinedServerIds: ids };
  }),
  syncVoiceParticipantsWithLiveKit: (channelId, identities) => set((state) => {
    const cleanIdentities = Array.from(
      new Set(identities.filter(id => !!id && !isTechnicalParticipant(id)))
    );
    const current = state.voiceParticipants[channelId] || [];
    const activeIds = new Set(cleanIdentities);
    
    // 1. Filter out participants who are technical, duplicated, or definitely not in LiveKit anymore
    const existingIds = new Set<string>();
    const filtered: VoiceParticipant[] = [];
    for (const p of current) {
      if (!p?.id || isTechnicalParticipant(p) || !activeIds.has(p.id) || existingIds.has(p.id)) {
        continue;
      }
      existingIds.add(p.id);
      filtered.push(p);
    }
    
    // 2. Identify missing participants
    const missingIds = cleanIdentities.filter(id => !existingIds.has(id));
    
    // Update the "Truth" set
    const nextIdentities = new Set(cleanIdentities);

    if (missingIds.length === 0 && filtered.length === current.length && 
        cleanIdentities.length === state.livekitParticipantIdentities.size &&
        cleanIdentities.every(id => state.livekitParticipantIdentities.has(id))) {
      return state;
    }
    
    const next = [...filtered];
    missingIds.forEach(id => {
      const profile = state.globalProfiles[id];
      next.push({
        id,
        name: profile?.username || profile?.display_name || 'Utilisateur',
        avatarUrl: profile?.avatar_url,
        isMuted: false, // Default till update
        isDeafened: false,
        isStreaming: false,
        joinedAt: new Date().toISOString()
      });
    });
    
    return {
      livekitParticipantIdentities: nextIdentities,
      voiceParticipants: {
        ...state.voiceParticipants,
        [channelId]: next
      }
    };
  }),
  setUserSpeaking: (userId, isSpeaking) => set((state) => {
    if (!userId) return state;
    const currentlySpeaking = !!state.speakingUsers[userId];
    if (currentlySpeaking === isSpeaking) return state;
    const next = { ...state.speakingUsers };
    if (isSpeaking) {
      next[userId] = true;
    } else {
      delete next[userId];
    }
    return { speakingUsers: next };
  }),
  setRemoteSpeakers: (speakerIds, localUserId) => set((state) => {
    const next: Record<string, boolean> = {};
    if (localUserId && state.speakingUsers[localUserId]) {
      next[localUserId] = true;
    }
    for (const id of speakerIds) {
      if (!id || id === localUserId || isTechnicalParticipant(id)) continue;
      next[id] = true;
    }
    const prevKeys = Object.keys(state.speakingUsers);
    const nextKeys = Object.keys(next);
    if (
      prevKeys.length === nextKeys.length &&
      nextKeys.every((k) => state.speakingUsers[k] === next[k])
    ) {
      return state;
    }
    return { speakingUsers: next };
  }),
  clearSpeakingUsers: () => set((state) => {
    if (Object.keys(state.speakingUsers).length === 0) return state;
    return { speakingUsers: {} };
  }),
  setHighlightedMessageId: (id) => set({ highlightedMessageId: id }),
  setDraft: (id, content) => set((state) => {
    const newDrafts = { ...state.drafts, [id]: content };
    if (!content) delete newDrafts[id];
    localStorage.setItem('drocsid-drafts', JSON.stringify(newDrafts));
    return { drafts: newDrafts };
  }),
  setFileDrafts: (channelId, updater) => set((state) => {
    const prev = state.fileDrafts[channelId] || [];
    const next = typeof updater === 'function' ? updater(prev) : updater;
    const nextMap = { ...state.fileDrafts };
    if (next.length === 0) {
      delete nextMap[channelId];
    } else {
      nextMap[channelId] = next;
    }
    return { fileDrafts: nextMap };
  }),
  clearFileDrafts: (channelId, revokePreviews = true) => set((state) => {
    const prev = state.fileDrafts[channelId];
    if (!prev || prev.length === 0) return state;
    if (revokePreviews) {
      prev.forEach((item) => {
        if (item.previewUrl) {
          try { URL.revokeObjectURL(item.previewUrl); } catch {}
        }
      });
    }
    const nextMap = { ...state.fileDrafts };
    delete nextMap[channelId];
    return { fileDrafts: nextMap };
  }),
  setVoiceDraft: (channelId, draft, revokeExisting = true) => set((state) => {
    const prev = state.voiceDrafts[channelId];
    if (revokeExisting && prev?.url && prev.url !== draft?.url) {
      try { URL.revokeObjectURL(prev.url); } catch {}
    }
    const nextMap = { ...state.voiceDrafts };
    if (!draft) {
      delete nextMap[channelId];
    } else {
      nextMap[channelId] = draft;
    }
    return { voiceDrafts: nextMap };
  }),
  setServerChannels: (serverId, channels) => set((state) => ({
    serverChannels: {
      ...state.serverChannels,
      [serverId]: channels,
    },
  })),
  addNotification: (message, type = 'success') => set((state) => {
    const id = Math.random().toString(36).substring(2, 9);
    return { notifications: [...state.notifications, { id, message, type }] };
  }),
  removeNotification: (id) => set((state) => ({
    notifications: state.notifications.filter(n => n.id !== id)
  })),
  addOptimisticMessage: (item) => set((state) => {
    const existing = state.optimisticMessages[item.channelId] || [];
    return {
      optimisticMessages: {
        ...state.optimisticMessages,
        [item.channelId]: [...existing, item],
      },
    };
  }),
  updateOptimisticMessage: (channelId, tempId, updater) => set((state) => {
    const existing = state.optimisticMessages[channelId];
    if (!existing) return state;
    let changed = false;
    const next = existing.map((item) => {
      if (item.tempId !== tempId) return item;
      changed = true;
      return updater(item);
    });
    if (!changed) return state;
    return {
      optimisticMessages: {
        ...state.optimisticMessages,
        [channelId]: next,
      },
    };
  }),
  removeOptimisticMessage: (channelId, tempId, revokePreviews = true) => set((state) => {
    const existing = state.optimisticMessages[channelId];
    if (!existing) return state;
    const target = existing.find((item) => item.tempId === tempId);
    if (!target) return state;
    if (revokePreviews && target.retryContext.previewUrls) {
      target.retryContext.previewUrls.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      });
    }
    const filtered = existing.filter((item) => item.tempId !== tempId);
    const nextMap = { ...state.optimisticMessages };
    if (filtered.length === 0) {
      delete nextMap[channelId];
    } else {
      nextMap[channelId] = filtered;
    }
    return { optimisticMessages: nextMap };
  }),
  refreshUnreadNotifications: async (userId: string, force = false) => {
    if (!userId) return [];
    const state = useAppStore.getState();
    if (
      !force &&
      state.unreadNotificationsUserId === userId &&
      Date.now() - lastNotificationsFetchAt < 2500
    ) {
      return state.unreadNotifications;
    }
    if (inFlightNotificationsFetch && !force) {
      return inFlightNotificationsFetch;
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('notifications')
          .select('id, type, data, created_at')
          .eq('user_id', userId)
          .eq('read', false);

        if (error) {
          console.warn('[appStore] refreshUnreadNotifications failed:', error.message);
          return useAppStore.getState().unreadNotifications;
        }

        const parsed = (data || []).map((n: any) => {
          let parsedData = n.data;
          if (typeof parsedData === 'string') {
            try {
              parsedData = JSON.parse(parsedData);
            } catch {
              parsedData = {};
            }
          }
          return {
            ...n,
            data: parsedData && typeof parsedData === 'object' ? parsedData : {},
          };
        });

        lastNotificationsFetchAt = Date.now();
        set({ unreadNotifications: parsed, unreadNotificationsUserId: userId });
        return parsed;
      } finally {
        if (inFlightNotificationsFetch === fetchPromise) {
          inFlightNotificationsFetch = null;
        }
      }
    })();

    inFlightNotificationsFetch = fetchPromise;
    return fetchPromise;
  },
  markLocalNotificationsRead: (filter) => set((state) => {
    if (!state.unreadNotifications.length) return state;
    const filtered = state.unreadNotifications.filter((n: any) => {
      const data = n.data || {};
      const isDm = n.type === 'dm' || data?.is_dm === true;
      if (filter.allDms && isDm) return false;
      if (filter.dmId && (data.channel_id === filter.dmId || data.dm_id === filter.dmId)) return false;
      if (filter.channelId && (data.channel_id === filter.channelId || data.channelId === filter.channelId)) return false;
      if (filter.serverId && data.server_id === filter.serverId) return false;
      return true;
    });
    if (filtered.length === state.unreadNotifications.length) return state;
    return { unreadNotifications: filtered };
  }),
  setGlobalAnnouncement: (announcement) => set({ globalAnnouncement: announcement }),
  dismissGlobalAnnouncement: (id) => set(() => {
    try {
      localStorage.setItem('drocsid-dismissed-announcement-id', id);
    } catch {}
    return { dismissedAnnouncementId: id };
  }),
}));

