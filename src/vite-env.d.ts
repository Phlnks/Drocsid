/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DOWNLOAD_URL?: string;
  readonly VITE_BACKEND_URL?: string;
  readonly VITE_SUPERADMIN_EMAIL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_ENABLE_GOOGLE_AUTH?: string;
  readonly VITE_LIVEKIT_URL?: string;
  readonly VITE_LIVEKIT_TOKEN_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

export interface DesktopSourceInfo {
  id: string;
  name: string;
  thumbnail: string;
  type: 'screen' | 'window';
  hwnd: string | null;
  pid: number | null;
  processName: string | null;
  canShareAppAudio: boolean;
}

export interface AppAudioStatusResponse {
  ok: boolean;
  status: 'idle' | 'starting' | 'running' | 'stopping' | 'error';
  error?: string;
}

export interface LoopbackTestStatusResponse {
  ok: boolean;
  status: 'idle' | 'launching' | 'process_running' | 'stopping' | 'error';
  error?: string;
  outputPath?: string | null;
  stopFilePath?: string | null;
  pid?: number | null;
  processName: string | null;  
}

export interface UpdaterStatusData {
  status: 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  error?: string;
}

declare global {
  interface Window {
    electron?: {
      getDesktopSources: () => Promise<DesktopSourceInfo[]>;
      setBadge: (count: number) => void;
      showNotification: (title: string, body: string) => void;
      onToggleMute: (callback: () => void) => void;
      removeToggleMute: (callback: () => void) => void;
      onToggleDeafen: (callback: () => void) => void;
      removeToggleDeafen: (callback: () => void) => void;
      onDisconnectVoice: (callback: () => void) => void;
      removeDisconnectVoice: (callback: () => void) => void;
      onClipAudioGlobal?: (callback: () => void) => () => void;
      onClipVideoGlobal?: (callback: () => void) => () => void;
      updateShortcuts: (shortcuts: any) => void;
      updateTray: (state: any) => void;
      updateVoiceOverlay?: (payload: {
        enabled: boolean;
        onlyWhenUnfocused: boolean;
        position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
        opacity: number;
        inVoice: boolean;
        channelName: string;
        participants: Array<{
          id: string;
          name: string;
          avatarUrl?: string;
          isMuted: boolean;
          isDeafened: boolean;
          isStreaming: boolean;
          isSpeaking: boolean;
        }>;
      }) => void;
      setLaunchAtStartup: (enabled: boolean) => void;
      onGlobalInputEvent?: (callback: (payload: any) => void) => () => void;
      isUiohookAvailable?: () => Promise<boolean>;
      onUiohookStatus?: (callback: (available: boolean) => void) => () => void;

      startAppAudioCapture: (pid: number) => Promise<AppAudioStatusResponse>;
      stopAppAudioCapture: () => Promise<AppAudioStatusResponse>;
      getAppAudioCaptureStatus: () => Promise<AppAudioStatusResponse>;
      getWindowState?: (hwnd: string) => Promise<{
        ok: boolean;
        supported?: boolean;
        exists: boolean;
        minimized: boolean;
        error?: string;
      }>;

      configureLivekitAppAudio: (config: { url: string; token: string }) => Promise<{ ok: boolean; error?: string }>;

      launchLoopbackTest: (pid: number, outputPath?: string) => Promise<LoopbackTestStatusResponse>;
      stopLoopbackTest: () => Promise<LoopbackTestStatusResponse>;
      getLoopbackTestStatus: () => Promise<LoopbackTestStatusResponse>;

      // Clips & session recording local filesystem helpers
      getClipsDirectory?: () => Promise<{ ok: boolean; directory?: string; defaultDirectory?: string; isDefault?: boolean; fellBack?: boolean; error?: string }>;
      selectClipsDirectory?: () => Promise<{ ok: boolean; directory?: string; defaultDirectory?: string; isDefault?: boolean; canceled?: boolean; error?: string }>;
      resetClipsDirectory?: () => Promise<{ ok: boolean; directory?: string; defaultDirectory?: string; isDefault?: boolean; error?: string }>;
      openClipsDirectory?: (dirPath?: string) => Promise<{ ok: boolean; directory?: string; error?: string }>;
      saveClipFile?: (payload: { fileName: string; buffer: ArrayBuffer | Uint8Array }) => Promise<{ ok: boolean; filePath?: string; directory?: string; size?: number; fellBack?: boolean; error?: string }>;
      startClipStreamWrite?: (payload: { fileName: string }) => Promise<{ ok: boolean; streamId?: string; filePath?: string; directory?: string; fellBack?: boolean; error?: string }>;
      writeClipStreamChunk?: (payload: { streamId: string; chunk: ArrayBuffer | Uint8Array }) => Promise<{ ok: boolean; bytesWritten?: number; error?: string }>;
      finishClipStreamWrite?: (payload: { streamId: string; discard?: boolean }) => Promise<{ ok: boolean; filePath?: string; bytesWritten?: number; discarded?: boolean; error?: string }>;

      // File download and clipboard helpers
      downloadFile?: (payload: { url: string; fileName: string }) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>;
      copyImage?: (payload: { url: string }) => Promise<{ ok: boolean; error?: string }>;
      writeClipboardText?: (text: string) => Promise<{ ok: boolean; error?: string }>;
      readClipboardText?: () => Promise<{ ok: boolean; text?: string; error?: string }>;

      // Auto-updater
      checkForUpdates?: () => Promise<{ ok: boolean; version?: string; error?: string }>;
      restartAndInstall?: (options?: { title?: string; subtitle?: string }) => Promise<void>;
      getAppVersion?: () => Promise<string>;
      onUpdaterStatus?: (callback: (data: UpdaterStatusData) => void) => () => void;
    };
  }
}