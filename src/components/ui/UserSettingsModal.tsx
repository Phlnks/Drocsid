import { useState, useEffect, useRef, lazy, Suspense } from "react";
import {
  X,
  Mic,
  LogOut,
  Camera,
  Play,
  Square,
  Bell,
  Keyboard,
  Globe,
  Info,
  User,
  Palette,
  Monitor,
  SmilePlus,
  Loader2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Bookmark,
  Trash2,
  Pencil,
  Check,
  Sparkles,
  FolderOpen,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import type { UpdaterStatusData } from "../../vite-env";
import { supabase } from "../../supabase";
import { useAppStore } from "../../store/appStore";
import { useAuthStore } from "../../store/authStore";
import PromptModal from "./PromptModal";
import { Tooltip } from "./Tooltip";
const EmojiPicker = lazy(() => import("emoji-picker-react"));
import { processImageForSupabase } from "../../lib/imageUtils";
import { useTranslation } from "react-i18next";
import { createNoiseFilterPipeline, NoiseFilterPipeline } from "../../lib/audio/noiseFilter";
import { createVoiceActivityMeter } from "../../lib/audio/voiceActivity";
import { APP_VERSION } from "../../version";
import { useEscapeKey } from "../../lib/useEscapeKey";
import { MAX_CUSTOM_STATUS_LENGTH } from "../StatusContent";

type SettingsTab =
  | "voice"
  | "account"
  | "appearance"
  | "notifications"
  | "keybinds"
  | "language"
  | "application"
  | "about";

interface UserSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
}

interface ToggleRowProps {
  title: React.ReactNode;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  badge?: string;
}

function ToggleRow({ title, description, checked, onChange, badge }: ToggleRowProps) {
  return (
    <label className="flex items-center justify-between gap-3 py-2.5 px-3.5 cursor-pointer group hover:bg-zinc-800/35 transition-colors">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm text-zinc-200 font-medium group-hover:text-zinc-100">
          <span>{title}</span>
          {badge && (
            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
              {badge}
            </span>
          )}
        </div>
        {description && <div className="text-xs text-zinc-400 mt-0.5 leading-snug">{description}</div>}
      </div>
      <div
        className={`w-9 h-5 shrink-0 rounded-full transition-colors relative ${
          checked ? "bg-emerald-500" : "bg-zinc-600"
        }`}
      >
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <div
          className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform ${
            checked ? "translate-x-4" : ""
          }`}
        />
      </div>
    </label>
  );
}

const PRESET_THEMES = [
  { id: "classic", key: "classic", fallback: "Classic", border: "border-indigo-500 bg-indigo-500/10", outerBg: "bg-zinc-900 border-zinc-700", innerBg: "bg-zinc-800", barBg: "bg-indigo-500" },
  { id: "neon", key: "neon", fallback: "Neon", border: "border-fuchsia-500 bg-fuchsia-500/10", outerBg: "bg-[#050510] border-[#1a1a3a]", innerBg: "bg-[#0a0a1a] border border-fuchsia-500/50", barBg: "bg-cyan-400" },
  { id: "ocean", key: "ocean", fallback: "Ocean", border: "border-sky-500 bg-sky-500/10", outerBg: "bg-[#0A192F] border-[#112240]", innerBg: "bg-[#112240]", barBg: "bg-sky-500" },
  { id: "forest", key: "forest", fallback: "Forest", border: "border-green-500 bg-green-500/10", outerBg: "bg-[#112015] border-[#1d3323]", innerBg: "bg-[#1d3323]", barBg: "bg-green-500" },
  { id: "sunset", key: "sunset", fallback: "Sunset", border: "border-orange-500 bg-orange-500/10", outerBg: "bg-[#2a1717] border-[#3f2222]", innerBg: "bg-[#3f2222]", barBg: "bg-orange-500" },
  { id: "dracula", key: "dracula", fallback: "Dracula", border: "border-purple-500 bg-purple-500/10", outerBg: "bg-[#282a36] border-[#44475a]", innerBg: "bg-[#44475a]", barBg: "bg-[#bd93f9]" },
  { id: "synthwave", key: "synthwave", fallback: "Synthwave", border: "border-pink-500 bg-pink-500/10", outerBg: "bg-[#261447] border-[#4a2d8a]", innerBg: "bg-[#2f1b54]", barBg: "bg-[#ff7edb]" },
  { id: "nord", key: "nord", fallback: "Nord", border: "border-[#88c0d0] bg-[#88c0d0]/10", outerBg: "bg-[#2e3440] border-[#434c5e]", innerBg: "bg-[#3b4252]", barBg: "bg-[#81a1c1]" },
  { id: "monokai", key: "monokai", fallback: "Monokai", border: "border-[#f92672] bg-[#f92672]/10", outerBg: "bg-[#272822] border-[#49483e]", innerBg: "bg-[#3e3d32]", barBg: "bg-[#a6e22e]" },
  { id: "cyberpunk", key: "cyberpunk", fallback: "Cyberpunk", border: "border-[#fcee0a] bg-[#fcee0a]/10", outerBg: "bg-[#0d0221] border-[#3b0985]", innerBg: "bg-[#1e0548]", barBg: "bg-[#00ff9f]" },
] as const;

export default function UserSettingsModal({
  isOpen,
  onClose,
  initialTab = "account",
}: UserSettingsModalProps) {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const {
    voiceSettings,
    setVoiceSettings,
    theme,
    setTheme,
    customTheme,
    setCustomTheme,
    savedCustomThemes,
    saveCustomThemeSlot,
    deleteCustomThemeSlot,
    applySavedCustomTheme,
    addNotification,
    keybinds,
    setKeybinds,
    notificationSettings,
    setNotificationSettings,
    appSettings,
    setAppSettings,
  } = useAppStore();
  const { user } = useAuthStore();

  const [profile, setProfile] = useState({
    username: "",
    avatar_url: "",
    status: "online",
    custom_status: "",
    bio: "",
  });
  const [savedProfile, setSavedProfile] = useState({
    username: "",
    avatar_url: "",
    status: "online",
    custom_status: "",
    bio: "",
  });
  const [isSaving, setIsSaving] = useState(false);
  const [unsavedShakeCount, setUnsavedShakeCount] = useState(0);
  const [isUnsavedHighlighted, setIsUnsavedHighlighted] = useState(false);
  const highlightTimerRef = useRef<number | null>(null);

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [isPromptOpen, setIsPromptOpen] = useState(false);
  const [renameSlotIdx, setRenameSlotIdx] = useState<number | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const emojiPickerRef = useRef<HTMLDivElement>(null);

  const [isTestingMic, setIsTestingMic] = useState(false);
  const [micVolume, setMicVolume] = useState(0);
  const micTestAudioRef = useRef<HTMLAudioElement | null>(null);
  const micTestPipelineRef = useRef<NoiseFilterPipeline | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const micTestSessionRef = useRef(0);
  const isMicTestWantedRef = useRef(false);
  const activeMicTestConfigRef = useRef<{
    selectedMicrophoneId?: string;
    echoCancellation: boolean;
    noiseSuppression: boolean;
    autoGainControl: boolean;
  } | null>(null);

  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [clipsDirInfo, setClipsDirInfo] = useState<{
    directory: string;
    defaultDirectory: string;
    isDefault: boolean;
  } | null>(null);
  const [isUpdatingClipsDir, setIsUpdatingClipsDir] = useState(false);

  const [electronVersion, setElectronVersion] = useState<string>(APP_VERSION);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatusData | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateFeedback, setUpdateFeedback] = useState<{ key?: string; text?: string; fallback: string } | null>(null);

  useEffect(() => {
    if (window.electron?.getAppVersion) {
      window.electron.getAppVersion().then((v) => {
        if (v) setElectronVersion(v);
      }).catch(() => {});
    }

    if (window.electron?.onUpdaterStatus) {
      const cleanup = window.electron.onUpdaterStatus((data) => {
        setUpdaterStatus(data);
        setIsCheckingUpdate(false);
        if (data.status === "not-available") {
          setUpdateFeedback({ key: "settings.updater.upToDate", fallback: "Votre application est parfaitement à jour !" });
        } else if (data.status === "error") {
          setUpdateFeedback({ text: data.error, fallback: "Erreur lors de la vérification" });
        }
      });
      return cleanup;
    }
  }, []);

  const handleCheckForUpdates = async () => {
    if (!window.electron?.checkForUpdates) return;
    setIsCheckingUpdate(true);
    setUpdateFeedback(null);
    try {
      const res = await window.electron.checkForUpdates();
      if (!res.ok && res.error) {
        setUpdateFeedback({ text: res.error, fallback: "Erreur lors de la vérification" });
        setIsCheckingUpdate(false);
      }
    } catch (e: any) {
      setUpdateFeedback({ text: e?.message, key: "settings.updater.connectionError", fallback: "Erreur de connexion" });
      setIsCheckingUpdate(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const loadDevices = async () => {
      try {
        let devices = await navigator.mediaDevices.enumerateDevices();
        const needsLabels = devices.some((d) => (d.kind === "audioinput" || d.kind === "audiooutput") && !d.label);
        if (needsLabels) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((t) => t.stop());
          if (cancelled) return;
          devices = await navigator.mediaDevices.enumerateDevices();
        }
        if (cancelled) return;
        setAudioInputs(devices.filter((d) => d.kind === "audioinput"));
        setAudioOutputs(devices.filter((d) => d.kind === "audiooutput"));
      } catch (err) {
        console.error("Error accessing devices:", err);
      }
    };
    if (isOpen && activeTab === "voice") {
      loadDevices();
      navigator.mediaDevices?.addEventListener?.("devicechange", loadDevices);
      return () => {
        cancelled = true;
        navigator.mediaDevices?.removeEventListener?.("devicechange", loadDevices);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab]);

  useEffect(() => {
    if (!isOpen || activeTab !== "voice") return;
    const electronApi = window.electron;
    if (!electronApi?.getClipsDirectory) return;
    let cancelled = false;
    electronApi.getClipsDirectory().then((res) => {
      if (cancelled || !res?.ok || !res.directory) return;
      setClipsDirInfo({
        directory: res.directory,
        defaultDirectory: res.defaultDirectory || res.directory,
        isDefault: Boolean(res.isDefault),
      });
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab]);

  const handleSelectClipsDirectory = async () => {
    const electronApi = window.electron;
    if (!electronApi?.selectClipsDirectory) return;
    setIsUpdatingClipsDir(true);
    try {
      const res = await electronApi.selectClipsDirectory();
      if (res?.canceled) return;
      if (res?.ok && res.directory) {
        setClipsDirInfo({
          directory: res.directory,
          defaultDirectory: res.defaultDirectory || clipsDirInfo?.defaultDirectory || res.directory,
          isDefault: false,
        });
        addNotification(t("settings.clips.directoryUpdated", "Dossier d'enregistrement des clips mis à jour."), "success");
      } else {
        addNotification(res?.error || t("settings.clips.directoryError", "Impossible de sélectionner ce dossier."), "error");
      }
    } finally {
      setIsUpdatingClipsDir(false);
    }
  };

  const handleResetClipsDirectory = async () => {
    const electronApi = window.electron;
    if (!electronApi?.resetClipsDirectory) return;
    setIsUpdatingClipsDir(true);
    try {
      const res = await electronApi.resetClipsDirectory();
      if (res?.ok && res.directory) {
        setClipsDirInfo({
          directory: res.directory,
          defaultDirectory: res.defaultDirectory || res.directory,
          isDefault: true,
        });
        addNotification(t("settings.clips.directoryResetDone", "Dossier des clips réinitialisé par défaut."), "success");
      }
    } finally {
      setIsUpdatingClipsDir(false);
    }
  };

  const handleOpenClipsDirectory = async () => {
    const electronApi = window.electron;
    if (!electronApi?.openClipsDirectory) return;
    await electronApi.openClipsDirectory(clipsDirInfo?.directory);
  };

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (isOpen && user) {
      setIsUnsavedHighlighted(false);
      setUnsavedShakeCount(0);
      const fetchProfile = async () => {
        const { data } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", user.id)
          .maybeSingle();
        if (data) {
          const loaded = {
            username: data.username || "",
            avatar_url: data.avatar_url || "",
            status: data.status || "online",
            custom_status: data.custom_status || "",
            bio: data.bio || "",
          };
          setProfile(loaded);
          setSavedProfile(loaded);
        }
      };
      fetchProfile();
    }
  }, [isOpen, user]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(event.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    if (showEmojiPicker) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showEmojiPicker]);

  const handleEmojiClick = (emojiData: any) => {
    const emojiText = emojiData.emoji || "";
    setProfile((prev) => {
      const next = (prev.custom_status || "") + emojiText;
      if (next.length > MAX_CUSTOM_STATUS_LENGTH) return prev;
      return { ...prev, custom_status: next };
    });
    setShowEmojiPicker(false);
  };

  useEffect(() => {
    if (!isOpen || activeTab !== "voice") stopMicTest();
    return () => stopMicTest();
  }, [isOpen, activeTab]);

  useEffect(() => {
    if (micTestPipelineRef.current) {
      micTestPipelineRef.current.setEnabled(voiceSettings.rnnoiseEnabled !== false);
    }
  }, [voiceSettings.rnnoiseEnabled]);

  useEffect(() => {
    if (micTestPipelineRef.current) {
      micTestPipelineRef.current.setGain(voiceSettings.micGain ?? 100);
    }
  }, [voiceSettings.micGain]);

  const applyMicTestSpeaker = async (speakerId?: string) => {
    const audioEl = micTestAudioRef.current;
    if (!audioEl) return;
    if (typeof (audioEl as any).setSinkId === "function") {
      try {
        await (audioEl as any).setSinkId(speakerId || "");
      } catch (err) {
        console.warn("[MicTest] Could not apply output device (setSinkId):", err);
      }
    }
  };

  useEffect(() => {
    if (isTestingMic && micTestAudioRef.current) {
      void applyMicTestSpeaker(voiceSettings.selectedSpeakerId);
    }
  }, [voiceSettings.selectedSpeakerId, isTestingMic]);

  useEffect(() => {
    if (!isTestingMic || !isMicTestWantedRef.current) return;
    const prev = activeMicTestConfigRef.current;
    if (
      prev &&
      prev.selectedMicrophoneId === voiceSettings.selectedMicrophoneId &&
      prev.echoCancellation === voiceSettings.echoCancellation &&
      prev.noiseSuppression === voiceSettings.noiseSuppression &&
      prev.autoGainControl === voiceSettings.autoGainControl
    ) {
      return;
    }
    void startMicTest();
  }, [
    isTestingMic,
    voiceSettings.selectedMicrophoneId,
    voiceSettings.echoCancellation,
    voiceSettings.noiseSuppression,
    voiceSettings.autoGainControl,
  ]);

  const cleanupMicTestMedia = () => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    analyserRef.current = null;
    if (micTestAudioRef.current) {
      micTestAudioRef.current.pause();
      micTestAudioRef.current.srcObject = null;
    }
    if (micTestPipelineRef.current) {
      micTestPipelineRef.current.destroy();
      micTestPipelineRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const startMicTest = async () => {
    const sessionId = ++micTestSessionRef.current;
    isMicTestWantedRef.current = true;
    cleanupMicTestMedia();

    const latestSettings = useAppStore.getState().voiceSettings;
    activeMicTestConfigRef.current = {
      selectedMicrophoneId: latestSettings.selectedMicrophoneId,
      echoCancellation: latestSettings.echoCancellation,
      noiseSuppression: latestSettings.noiseSuppression,
      autoGainControl: latestSettings.autoGainControl,
    };

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: latestSettings.echoCancellation,
            noiseSuppression: latestSettings.noiseSuppression,
            autoGainControl: latestSettings.autoGainControl,
            ...(latestSettings.selectedMicrophoneId
              ? { deviceId: { exact: latestSettings.selectedMicrophoneId } }
              : {}),
          },
        });
      } catch (exactErr) {
        if (!latestSettings.selectedMicrophoneId) throw exactErr;
        console.warn("[MicTest] Exact mic constraint failed, falling back to default:", exactErr);
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: latestSettings.echoCancellation,
            noiseSuppression: latestSettings.noiseSuppression,
            autoGainControl: latestSettings.autoGainControl,
          },
        });
      }

      if (!isMicTestWantedRef.current || sessionId !== micTestSessionRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;

      const pipeline = await createNoiseFilterPipeline(
        stream,
        latestSettings.rnnoiseEnabled !== false,
        latestSettings.micGain ?? 100
      );
      if (!isMicTestWantedRef.current || sessionId !== micTestSessionRef.current) {
        pipeline.destroy();
        stream.getTracks().forEach((track) => track.stop());
        if (streamRef.current === stream) streamRef.current = null;
        return;
      }
      micTestPipelineRef.current = pipeline;

      if (pipeline.audioContext.state === "suspended") {
        await pipeline.audioContext.resume().catch(() => {});
      }

      const audioEl = micTestAudioRef.current;
      if (audioEl) {
        audioEl.srcObject = pipeline.outputStream;
        await applyMicTestSpeaker(latestSettings.selectedSpeakerId);
        await audioEl.play().catch((playErr) => {
          console.warn("[MicTest] Playback blocked:", playErr);
        });
      }

      const analyser = pipeline.monitorAnalyser;
      analyserRef.current = analyser;

      const meter = createVoiceActivityMeter(analyser);
      const updateVolume = () => {
        if (!analyserRef.current || !isMicTestWantedRef.current) return;
        const volume = Math.min(100, Math.max(0, meter.sample()));
        setMicVolume(volume);
        animationFrameRef.current = requestAnimationFrame(updateVolume);
      };

      updateVolume();
      setIsTestingMic(true);
    } catch (err) {
      console.error("Error accessing microphone:", err);
      addNotification("Impossible d'accéder au microphone. Veuillez vérifier vos permissions.", "error");
      stopMicTest();
    }
  };

  const stopMicTest = () => {
    isMicTestWantedRef.current = false;
    micTestSessionRef.current += 1;
    cleanupMicTestMedia();
    activeMicTestConfigRef.current = null;
    setIsTestingMic(false);
    setMicVolume(0);
  };

  const toggleMicTest = () => {
    if (isTestingMic) stopMicTest();
    else startMicTest();
  };

  const handleRandomTheme = () => {
    const randomHex = "#" + Math.floor(Math.random() * 16777215).toString(16).padStart(6, "0");
    setCustomTheme({
      primaryColor: randomHex,
      intensity: Math.floor(Math.random() * 60) + 40,
      appearance: Math.random() > 0.3 ? "dark" : "light",
    });
    setTheme("custom");
  };

  const handleSaveThemeSlot = (slotIdx: number, customName?: string) => {
    if (theme !== "custom") {
      setTheme("custom");
    }
    const fallbackName = t("settings.appearanceSettings.savedSlotDefaultName", {
      num: slotIdx + 1,
      defaultValue: "Thème {{num}}",
    });
    saveCustomThemeSlot(slotIdx, customName || savedCustomThemes[slotIdx]?.name || fallbackName);
    addNotification(
      t("settings.appearanceSettings.themeSaved", {
        num: slotIdx + 1,
        defaultValue: "Thème personnalisé enregistré dans l'emplacement {{num}}",
      }),
      "success"
    );
  };

  const hasUnsavedProfileChanges =
    profile.username !== savedProfile.username ||
    profile.avatar_url !== savedProfile.avatar_url ||
    profile.status !== savedProfile.status ||
    profile.custom_status !== savedProfile.custom_status ||
    profile.bio !== savedProfile.bio;

  const triggerUnsavedWarning = () => {
    setUnsavedShakeCount((c) => c + 1);
    setIsUnsavedHighlighted(true);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setIsUnsavedHighlighted(false);
    }, 1500);
  };

  const attemptClose = () => {
    if (hasUnsavedProfileChanges) {
      triggerUnsavedWarning();
      return;
    }
    onClose();
  };

  const attemptTabChange = (nextTab: typeof activeTab) => {
    if (nextTab === activeTab) return;
    if (hasUnsavedProfileChanges) {
      triggerUnsavedWarning();
      return;
    }
    setActiveTab(nextTab);
  };

  const handleResetProfile = () => {
    setProfile({ ...savedProfile });
    setShowEmojiPicker(false);
    setIsUnsavedHighlighted(false);
  };

  useEscapeKey(
    isOpen && !isPromptOpen && renameSlotIdx === null,
    () => {
      if (showEmojiPicker) {
        setShowEmojiPicker(false);
        return;
      }
      attemptClose();
    },
    50
  );

  if (!isOpen) return null;

  const handleSignOut = () => {
    supabase.auth.signOut();
    onClose();
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    if (file.size > 50 * 1024 * 1024) {
      addNotification(t("errors.imageTooLarge", { max: 50 }), "error");
      return;
    }
    setIsSaving(true);
    try {
      const fileExt = file.name.split(".").pop();
      const fileName = `${user.id}-${Math.random()}.${fileExt}`;
      const filePath = `user-avatars/${user.id}/${fileName}`;
      const { error: uploadError } = await supabase.storage.from("avatars").upload(filePath, file);
      if (uploadError) {
        const base64 = await processImageForSupabase(file, 200);
        setProfile((prev) => ({ ...prev, avatar_url: base64 }));
      } else {
        const {
          data: { publicUrl },
        } = supabase.storage.from("avatars").getPublicUrl(filePath);
        setProfile((prev) => ({ ...prev, avatar_url: publicUrl }));
      }
    } catch (error: any) {
      console.error("Error uploading avatar:", error);
      addNotification(
        error.message === "GIF_TOO_LARGE" ? t("errors.gifTooLarge") : t("errors.imageUploadFailed"),
        "error"
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!user) return;
    setIsSaving(true);
    try {
      const trimmedCustomStatus = profile.custom_status.trim().slice(0, MAX_CUSTOM_STATUS_LENGTH);
      const { error } = await supabase.from("profiles").upsert({
        id: user.id,
        username: profile.username,
        avatar_url: profile.avatar_url,
        status: profile.status,
        custom_status: trimmedCustomStatus,
        bio: profile.bio,
      });
      if (error) throw error;

      const savedSnapshot = { ...profile, custom_status: trimmedCustomStatus };
      setProfile(savedSnapshot);
      setSavedProfile(savedSnapshot);
      setIsUnsavedHighlighted(false);
      useAuthStore.getState().setCurrentUserProfile((prev: any) =>
        prev ? { ...prev, ...savedSnapshot } : { id: user.id, ...savedSnapshot }
      );
      useAppStore.getState().setGlobalProfile({ id: user.id, ...savedSnapshot });
      addNotification(t("common.profileUpdated"), "success");
    } catch (error: any) {
      console.error("Error updating profile:", error);
      addNotification(`${t("errors.updateFailed")}: ${error.message}`, "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUpdatingPassword) return;
    const trimmedPassword = newPassword.trim();
    const trimmedConfirm = confirmPassword.trim();

    if (!trimmedPassword || !trimmedConfirm) {
      addNotification(t("common.requiredFields", "All fields are required."), "error");
      return;
    }
    if (trimmedPassword.length < 6) {
      addNotification(t("modals.userSettings.passwordTooShort"), "error");
      return;
    }
    if (trimmedPassword !== trimmedConfirm) {
      addNotification(t("modals.userSettings.passwordMismatch"), "error");
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: trimmedPassword });
      if (error) throw error;
      addNotification(t("modals.userSettings.passwordUpdated"), "success");
      setNewPassword("");
      setConfirmPassword("");
    } catch (error: any) {
      console.error("Error updating password:", error);
      addNotification(error.message || "Failed to update password", "error");
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const captureKeybind = (
    e: React.KeyboardEvent<HTMLInputElement>,
    field: "mute" | "deafen" | "pushToTalk" | "clipAudio" | "clipVideo",
    allowModifierOnly = false
  ) => {
    e.preventDefault();
    if (e.key === "Escape" || e.key === "Backspace") {
      if (e.key === "Escape") e.stopPropagation();
      setKeybinds({ [field]: "" });
      return;
    }
    const keys: string[] = [];
    if ((e.ctrlKey || e.metaKey) && (!allowModifierOnly || (e.key !== "Control" && e.key !== "Meta"))) {
      keys.push("CommandOrControl");
    }
    if (e.altKey && (!allowModifierOnly || e.key !== "Alt")) keys.push("Alt");
    if (e.shiftKey && (!allowModifierOnly || e.key !== "Shift")) keys.push("Shift");

    let key = e.key;
    if (!allowModifierOnly && ["Control", "Shift", "Alt", "Meta"].includes(key)) return;
    if (allowModifierOnly && (key === "Control" || key === "Meta")) key = "CommandOrControl";
    if (key === " ") key = "Space";
    if (key.length === 1) key = key.toUpperCase();

    keys.push(key);
    setKeybinds({ [field]: keys.join("+") });
  };

  const isLocalAccount =
    user?.app_metadata?.provider === "email" || (user?.email && user.email.endsWith("@drocsid.local"));

  const navItemClass = (id: SettingsTab) =>
    `flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs md:text-[13px] font-medium transition-colors whitespace-nowrap ${
      activeTab === id
        ? "bg-indigo-500/15 text-zinc-100 border border-indigo-500/30"
        : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200 border border-transparent"
    }`;

  return (
    <div
      id="user-settings-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-[2px] p-0 md:p-4"
      onClick={attemptClose}
    >
      <div
        id="user-settings-modal"
        className="bg-zinc-800 w-full max-w-3xl h-screen md:h-[min(640px,84vh)] rounded-none md:rounded-xl border border-zinc-700/70 shadow-2xl flex flex-col md:flex-row overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Sidebar */}
        <div className="w-full md:w-52 bg-zinc-900/75 flex md:flex-col p-2.5 md:p-3 border-b md:border-b-0 md:border-r border-zinc-700/50 shrink-0 overflow-x-auto md:overflow-y-auto no-scrollbar gap-1">
          <div className="hidden md:block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1 px-2.5 pt-1">
            {t("settings.title")}
          </div>

          <button onClick={() => attemptTabChange("account")} className={navItemClass("account")}>
            <User className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.account")}</span>
          </button>

          <button onClick={() => attemptTabChange("appearance")} className={navItemClass("appearance")}>
            <Palette className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.appearance")}</span>
          </button>

          <div className="hidden md:block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mt-3 mb-1 px-2.5">
            {t("settings.appSettings", "Paramètres de l'application")}
          </div>

          <button onClick={() => attemptTabChange("voice")} className={navItemClass("voice")}>
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.voice")}</span>
          </button>

          <button onClick={() => attemptTabChange("notifications")} className={navItemClass("notifications")}>
            <Bell className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.notifications")}</span>
          </button>

          <button onClick={() => attemptTabChange("application")} className={navItemClass("application")}>
            <Monitor className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.application")}</span>
          </button>

          <button onClick={() => attemptTabChange("language")} className={navItemClass("language")}>
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>{t("modals.userSettings.language")}</span>
          </button>

          <button
            onClick={() => attemptTabChange("keybinds")}
            className={`hidden md:flex ${navItemClass("keybinds")}`}
          >
            <Keyboard className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.keybinds")}</span>
          </button>

          <button onClick={() => attemptTabChange("about")} className={navItemClass("about")}>
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>{t("settings.about", "À propos")}</span>
          </button>

          <div className="md:mt-auto md:pt-2.5 md:border-t border-zinc-800/90 flex md:flex-col gap-1 shrink-0">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs md:text-[13px] font-medium text-red-400 hover:bg-red-500/10 transition-colors whitespace-nowrap w-full"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>{t("settings.logout")}</span>
            </button>
            <div className="hidden md:block px-2.5 py-1 text-[10px] text-zinc-500 font-mono uppercase tracking-wider">
              Drocsid v{APP_VERSION}
            </div>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col bg-zinc-800 relative min-h-0">
          <Tooltip content={t("common.close", "Fermer")} shortcut="Esc" side="left">
            <button
              onClick={attemptClose}
              className="absolute top-3.5 right-3.5 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/80 rounded-lg transition-colors flex items-center gap-1 z-10 bg-zinc-800/80"
              aria-label={t("common.close", "Fermer")}
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>

          <div
            className={`flex-1 overflow-y-auto p-4 md:p-6 md:pr-12 custom-scrollbar ${
              hasUnsavedProfileChanges ? "pb-24" : "pb-6"
            }`}
          >
            {/* ACCOUNT TAB */}
            {activeTab === "account" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("settings.account")}
                </h2>

                <div className="bg-zinc-900/55 p-4 rounded-xl border border-zinc-700/50 space-y-4">
                  <div className="flex flex-col sm:flex-row gap-4 items-start">
                    <div className="relative group shrink-0">
                      <div className="w-16 h-16 rounded-full bg-indigo-500 flex items-center justify-center overflow-hidden text-xl font-bold text-white relative ring-2 ring-zinc-800">
                        {profile.avatar_url ? (
                          <img src={profile.avatar_url} alt="" className="w-full h-full object-cover" />
                        ) : (
                          profile.username?.charAt(0).toUpperCase() || "U"
                        )}
                        <div className="absolute inset-0 bg-black/55 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer">
                          <Camera className="w-5 h-5 text-white" />
                          <input
                            type="file"
                            accept="image/*"
                            onChange={handleAvatarUpload}
                            className="absolute inset-0 opacity-0 cursor-pointer"
                          />
                        </div>
                      </div>
                      <div
                        className={`absolute bottom-0 right-0 w-4 h-4 rounded-full border-[3px] border-zinc-900 ${
                          profile.status === "online"
                            ? "bg-emerald-500"
                            : profile.status === "idle"
                            ? "bg-amber-500"
                            : profile.status === "dnd"
                            ? "bg-red-500"
                            : "bg-zinc-500"
                        }`}
                      />
                    </div>

                    <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                          {t("modals.userProfile.username")}
                        </label>
                        <input
                          type="text"
                          value={profile.username}
                          onChange={(e) => setProfile({ ...profile, username: e.target.value })}
                          className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                          {t("modals.userProfile.status")}
                        </label>
                        <select
                          value={profile.status}
                          onChange={(e) => setProfile({ ...profile, status: e.target.value })}
                          className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500"
                        >
                          <option value="online">{t("modals.userProfile.online")}</option>
                          <option value="idle">{t("modals.userProfile.idle")}</option>
                          <option value="dnd">{t("modals.userProfile.dnd")}</option>
                          <option value="offline">{t("modals.userProfile.offline")}</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                        {t("modals.userProfile.customStatus", "Statut personnalisé")}
                      </label>
                      <div className="relative flex items-center gap-1.5">
                        <div className="relative">
                          <Tooltip content={t("userPanel.addEmoji", "Ajouter un emoji")} side="top">
                            <button
                              type="button"
                              onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                              className="bg-zinc-800 border border-zinc-700 hover:border-zinc-600 rounded-lg p-1.5 text-zinc-400 hover:text-zinc-200 transition-colors"
                            >
                              <SmilePlus className="w-4 h-4" />
                            </button>
                          </Tooltip>
                          {showEmojiPicker && (
                            <div ref={emojiPickerRef} className="absolute left-0 bottom-full mb-2 z-50 shadow-xl">
                              <Suspense
                                fallback={
                                  <div className="w-[280px] h-[320px] bg-zinc-800 rounded-lg flex items-center justify-center border border-zinc-700">
                                    <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
                                  </div>
                                }
                              >
                                <EmojiPicker
                                  theme={"dark" as any}
                                  onEmojiClick={handleEmojiClick}
                                  lazyLoadEmojis={true}
                                  height={320}
                                  width={280}
                                  searchPlaceholder={t("chatArea.searchPlaceholder")}
                                  skinTonesDisabled={true}
                                  previewConfig={{ showPreview: false }}
                                />
                              </Suspense>
                            </div>
                          )}
                        </div>
                        <input
                          type="text"
                          value={profile.custom_status}
                          maxLength={MAX_CUSTOM_STATUS_LENGTH}
                          onChange={(e) =>
                            setProfile({
                              ...profile,
                              custom_status: e.target.value.slice(0, MAX_CUSTOM_STATUS_LENGTH),
                            })
                          }
                          placeholder={t("modals.userProfile.customStatusPlaceholder", "Ex: 💻 En train de coder")}
                          className="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                        {(() => {
                          const remaining = Math.max(0, MAX_CUSTOM_STATUS_LENGTH - (profile.custom_status?.length || 0));
                          return (
                            <Tooltip
                              content={t("userPanel.remainingChars", {
                                count: remaining,
                                defaultValue: "{{count}} caractères restants",
                              })}
                              side="top"
                            >
                              <span
                                className={`text-[11px] font-mono tabular-nums shrink-0 min-w-[2.2ch] text-right select-none ${
                                  remaining === 0
                                    ? "text-red-400 font-semibold"
                                    : remaining <= 5
                                    ? "text-amber-400 font-medium"
                                    : "text-zinc-400"
                                }`}
                              >
                                {remaining}
                              </span>
                            </Tooltip>
                          );
                        })()}
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                        {t("modals.userProfile.email")}
                      </label>
                      <input
                        type="text"
                        value={user?.email || ""}
                        disabled
                        className="w-full bg-zinc-800/50 border border-zinc-700/50 rounded-lg px-3 py-1.5 text-sm text-zinc-500 cursor-not-allowed"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                        {t("modals.userSettings.aboutMe")}
                      </label>
                      <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                        {profile.bio.length}/200
                      </span>
                    </div>
                    <textarea
                      value={profile.bio}
                      onChange={(e) => setProfile({ ...profile, bio: e.target.value })}
                      className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500 resize-none h-16"
                      maxLength={200}
                      placeholder={t("modals.userSettings.aboutMePlaceholder")}
                    />
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      onClick={handleSaveProfile}
                      disabled={isSaving}
                      className="bg-indigo-500 hover:bg-indigo-600 text-white px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      {isSaving ? t("modals.userSettings.saving") : t("modals.userSettings.saveChanges")}
                    </button>
                  </div>
                </div>

                {isLocalAccount && (
                  <form onSubmit={handleUpdatePassword} className="bg-zinc-900/55 p-4 rounded-xl border border-zinc-700/50 space-y-3">
                    <h3 className="text-xs font-bold text-zinc-300 uppercase tracking-wider">
                      {t("modals.userSettings.changePassword")}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                          {t("modals.userSettings.newPassword")}
                        </label>
                        <input
                          type="password"
                          required
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                          {t("modals.userSettings.confirmNewPassword")}
                        </label>
                        <input
                          type="password"
                          required
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={isUpdatingPassword}
                        className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
                      >
                        {isUpdatingPassword ? t("modals.userSettings.saving") : t("modals.userSettings.updatePassword")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* APPEARANCE TAB */}
            {activeTab === "appearance" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("modals.userSettings.appearance")}
                </h2>

                <div>
                  <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-2.5">
                    {t("settings.appearanceSettings.activeTheme")}
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                    {PRESET_THEMES.map((item) => (
                      <button
                        key={item.id}
                        onClick={() => setTheme(item.id as any)}
                        className={`flex flex-col items-center p-2 rounded-lg border transition-all ${
                          theme === item.id
                            ? `${item.border} ring-1 ring-inset ring-white/10`
                            : "border-zinc-700/70 bg-zinc-900/50 hover:border-zinc-500"
                        }`}
                      >
                        <div className={`w-full h-11 rounded-md mb-1.5 flex items-center justify-center border ${item.outerBg}`}>
                          <div className={`w-9 h-6 rounded flex items-center justify-center ${item.innerBg}`}>
                            <div className={`w-4 h-1.5 rounded-full ${item.barBg}`} />
                          </div>
                        </div>
                        <span className="text-xs font-medium text-zinc-200 truncate max-w-full">
                          {t(`settings.appearanceSettings.${item.key}`, item.fallback)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Display Density & Text Size */}
                <div className="pt-3 border-t border-zinc-700/50 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                      {t("settings.appearanceSettings.displayDensityTitle", "Affichage & Taille du texte")}
                    </h3>
                  </div>

                  <div className="bg-zinc-900/60 p-3.5 rounded-xl border border-zinc-700/60 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                          {t("settings.appearanceSettings.displayModeLabel", "Densité des messages")}
                        </label>
                        <div className="grid grid-cols-2 gap-1 bg-zinc-800 p-1 rounded-lg">
                          <button
                            type="button"
                            onClick={() => setAppSettings({ displayMode: "comfortable" })}
                            className={`py-1.5 px-2 rounded-md text-xs font-medium transition-all ${
                              (appSettings.displayMode || "comfortable") === "comfortable"
                                ? "bg-indigo-500 text-white shadow-sm"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {t("settings.appearanceSettings.modeComfortable", "Confortable")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setAppSettings({ displayMode: "compact" })}
                            className={`py-1.5 px-2 rounded-md text-xs font-medium transition-all ${
                              appSettings.displayMode === "compact"
                                ? "bg-indigo-500 text-white shadow-sm"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {t("settings.appearanceSettings.modeCompact", "Compact")}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                          {t("settings.appearanceSettings.fontSizeLabel", "Taille du texte")}
                        </label>
                        <div className="grid grid-cols-3 gap-1 bg-zinc-800 p-1 rounded-lg">
                          {([14, 15, 16] as const).map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => setAppSettings({ fontSize: sz })}
                              className={`py-1.5 px-2 rounded-md text-xs font-mono font-medium transition-all tabular-nums ${
                                (appSettings.fontSize || 15) === sz
                                  ? "bg-indigo-500 text-white shadow-sm"
                                  : "text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              {sz}px
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Live density & font size preview */}
                    <div className="rounded-lg bg-zinc-800/80 border border-zinc-700/60 px-3 py-2.5 space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
                        {t("settings.appearanceSettings.previewLabel", "Aperçu")}
                      </div>
                      {appSettings.displayMode === "compact" ? (
                        <div className="space-y-0.5">
                          <div className="flex items-baseline gap-2">
                            <span className="w-9 text-right text-[11px] font-mono text-zinc-500 shrink-0 tabular-nums">14:32</span>
                            <span className="text-sm font-medium text-indigo-400 shrink-0">Alex</span>
                          </div>
                          <div className="flex items-baseline gap-2">
                            <span className="w-9 shrink-0" />
                            <span
                              className={`text-zinc-200 leading-tight ${
                                (appSettings.fontSize || 15) === 14
                                  ? "text-[14px]"
                                  : (appSettings.fontSize || 15) === 16
                                  ? "text-[16px]"
                                  : "text-[15px]"
                              }`}
                            >
                              {t("settings.appearanceSettings.previewSample1", "Mode compact idéal en vue scindée.")}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-3">
                          <div className="w-8 h-8 rounded-full bg-indigo-500/80 flex items-center justify-center text-xs font-bold text-white shrink-0 mt-0.5">
                            A
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-baseline gap-2">
                              <span className="text-sm font-medium text-indigo-400">Alex</span>
                              <span className="text-[11px] text-zinc-500">14:32</span>
                            </div>
                            <p
                              className={`text-zinc-200 leading-snug ${
                                (appSettings.fontSize || 15) === 14
                                  ? "text-[14px]"
                                  : (appSettings.fontSize || 15) === 16
                                  ? "text-[16px]"
                                  : "text-[15px]"
                              }`}
                            >
                              {t("settings.appearanceSettings.previewSample2", "Affichage confortable avec avatars complets.")}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Custom Theme Studio + 3 Saved Slots */}
                <div className="pt-3 border-t border-zinc-700/50 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-indigo-500 to-fuchsia-500 flex items-center justify-center text-white shrink-0">
                        <Sparkles className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-white leading-tight truncate">
                          {t("settings.appearanceSettings.customThemeTitle", "Crée ton propre thème")}
                        </h3>
                        <p className="text-xs text-zinc-400 truncate">
                          {t("settings.appearanceSettings.customThemeDesc", "Personnalise les couleurs et sauvegarde jusqu'à 3 thèmes.")}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-zinc-900/60 p-3.5 rounded-xl border border-zinc-700/60 space-y-3.5">
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        onClick={() => setTheme("custom")}
                        className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all ${
                          theme === "custom"
                            ? "bg-indigo-500 text-white shadow-md shadow-indigo-500/20"
                            : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                        }`}
                      >
                        {t("settings.appearanceSettings.customThemeBtn", "Activer le thème perso")}
                      </button>
                      <button
                        onClick={handleRandomTheme}
                        className="py-2 px-3 rounded-lg bg-zinc-800 text-zinc-200 hover:bg-zinc-700 text-xs font-semibold transition-all border border-zinc-700 flex items-center justify-center gap-1.5"
                      >
                        <span>🎲</span>
                        <span>{t("settings.appearanceSettings.surpriseMe", "Surprends-moi !")}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 border-t border-zinc-800/80">
                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                          {t("settings.appearanceSettings.appearance", "Apparence")}
                        </label>
                        <div className="grid grid-cols-2 gap-1 bg-zinc-800 p-1 rounded-lg">
                          <button
                            onClick={() => {
                              setCustomTheme({ appearance: "dark" });
                              setTheme("custom");
                            }}
                            className={`py-1 rounded text-xs font-medium transition-all ${
                              customTheme.appearance === "dark" ? "bg-zinc-700 text-white" : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            🌙 {t("common.dark", "Sombre")}
                          </button>
                          <button
                            onClick={() => {
                              setCustomTheme({ appearance: "light" });
                              setTheme("custom");
                            }}
                            className={`py-1 rounded text-xs font-medium transition-all ${
                              customTheme.appearance === "light" ? "bg-zinc-700 text-white" : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            ☀️ {t("common.light", "Clair")}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                          {t("settings.appearanceSettings.colors", "Couleur")}
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={customTheme.primaryColor}
                            onChange={(e) => {
                              setCustomTheme({ primaryColor: e.target.value });
                              setTheme("custom");
                            }}
                            className="w-8 h-8 rounded-lg cursor-pointer bg-transparent border border-zinc-700 p-0 overflow-hidden shrink-0"
                          />
                          <div className="flex-1 bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-200 font-mono text-xs uppercase truncate">
                            {customTheme.primaryColor}
                          </div>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                            {t("settings.appearanceSettings.intensity", "Intensité")}
                          </label>
                          <span className="text-xs font-mono font-semibold text-zinc-300 tabular-nums">
                            {customTheme.intensity}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={customTheme.intensity}
                          onChange={(e) => {
                            setCustomTheme({ intensity: parseInt(e.target.value) });
                            setTheme("custom");
                          }}
                          className="w-full h-1.5 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-indigo-500 mt-2"
                        />
                      </div>
                    </div>

                    {/* 3 Saved Custom Themes (client-side only) */}
                    <div className="pt-2.5 border-t border-zinc-800/80">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                          {t("settings.appearanceSettings.savedThemesTitle", "Thèmes sauvegardés (max 3)")}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
                          {savedCustomThemes.filter(Boolean).length}/3
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {[0, 1, 2].map((slotIdx) => {
                          const slot = savedCustomThemes[slotIdx];
                          const isCurrentMatch =
                            theme === "custom" &&
                            !!slot &&
                            slot.primaryColor.toLowerCase() === customTheme.primaryColor.toLowerCase() &&
                            slot.intensity === customTheme.intensity &&
                            slot.appearance === customTheme.appearance;

                          if (!slot) {
                            return (
                              <button
                                key={slotIdx}
                                type="button"
                                onClick={() => handleSaveThemeSlot(slotIdx)}
                                className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-dashed border-zinc-700/90 bg-zinc-950/40 hover:bg-zinc-800/60 hover:border-indigo-500/60 text-zinc-400 hover:text-zinc-200 transition-all text-left"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-medium truncate">
                                    {t("settings.appearanceSettings.emptySlot", {
                                      num: slotIdx + 1,
                                      defaultValue: "Emplacement {{num}}",
                                    })}
                                  </div>
                                  <div className="text-[10px] text-zinc-500">
                                    {t("settings.appearanceSettings.clickToSave", "Enregistrer l'actuel")}
                                  </div>
                                </div>
                                <Bookmark className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
                              </button>
                            );
                          }

                          return (
                            <div
                              key={slotIdx}
                              onClick={() => applySavedCustomTheme(slotIdx)}
                              className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border cursor-pointer transition-all ${
                                isCurrentMatch
                                  ? "border-indigo-500 bg-indigo-500/15 ring-1 ring-indigo-500/30"
                                  : "border-zinc-700/80 bg-zinc-800/65 hover:border-zinc-500"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-5 h-5 rounded-md border border-white/20 shrink-0 flex items-center justify-center"
                                  style={{ backgroundColor: slot.primaryColor }}
                                >
                                  {isCurrentMatch && <Check className="w-3 h-3 text-white drop-shadow" />}
                                </span>
                                <div className="min-w-0">
                                  <div className="text-xs font-semibold text-zinc-100 truncate">
                                    {slot.name}
                                  </div>
                                  <div className="text-[10px] font-mono text-zinc-400 truncate tabular-nums">
                                    {slot.appearance === "dark" ? "🌙" : "☀️"} {slot.intensity}%
                                  </div>
                                </div>
                              </div>

                              <div
                                className="flex items-center gap-0.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Tooltip content={t("settings.appearanceSettings.renameTheme", "Renommer")} side="top">
                                  <button
                                    type="button"
                                    onClick={() => setRenameSlotIdx(slotIdx)}
                                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/70 transition-colors"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                </Tooltip>
                                <Tooltip content={t("settings.appearanceSettings.overwriteTheme", "Mettre à jour avec les réglages actuels")} side="top">
                                  <button
                                    type="button"
                                    onClick={() => handleSaveThemeSlot(slotIdx)}
                                    className="p-1 rounded text-zinc-400 hover:text-indigo-300 hover:bg-zinc-700/70 transition-colors"
                                  >
                                    <Bookmark className="w-3 h-3" />
                                  </button>
                                </Tooltip>
                                <Tooltip content={t("common.delete", "Supprimer")} side="top">
                                  <button
                                    type="button"
                                    onClick={() => deleteCustomThemeSlot(slotIdx)}
                                    className="p-1 rounded text-zinc-400 hover:text-red-400 hover:bg-red-500/15 transition-colors"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </Tooltip>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* VOICE TAB */}
            {activeTab === "voice" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("settings.voice")}
                </h2>

                <div className="bg-zinc-900/55 p-3.5 rounded-xl border border-zinc-700/50 space-y-3">
                  <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                    {t("settings.voiceVideo.hardwareDevices")}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                        {t("settings.voiceVideo.inputDevice")}
                      </label>
                      <select
                        className="w-full bg-zinc-800 text-zinc-100 border border-zinc-700 rounded-lg p-2 text-xs outline-none focus:border-indigo-500"
                        value={voiceSettings.selectedMicrophoneId || ""}
                        onChange={(e) => setVoiceSettings({ selectedMicrophoneId: e.target.value })}
                      >
                        <option value="">{t("settings.voiceVideo.default")}</option>
                        {audioInputs.map((device) => (
                          <option key={device.deviceId} value={device.deviceId}>
                            {device.label || `${t("settings.voiceVideo.inputDevice")} ${device.deviceId.substring(0, 5)}`}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                        {t("settings.voiceVideo.outputDevice")}
                      </label>
                      <select
                        className="w-full bg-zinc-800 text-zinc-100 border border-zinc-700 rounded-lg p-2 text-xs outline-none focus:border-indigo-500"
                        value={voiceSettings.selectedSpeakerId || ""}
                        onChange={(e) => setVoiceSettings({ selectedSpeakerId: e.target.value })}
                      >
                        <option value="">{t("settings.voiceVideo.default")}</option>
                        {audioOutputs.map((device) => (
                          <option key={device.deviceId} value={device.deviceId}>
                            {device.label || `${t("settings.voiceVideo.outputDevice")} ${device.deviceId.substring(0, 5)}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <p className="text-[11px] text-zinc-500">{t("settings.voiceVideo.audioOutputChangeNote")}</p>

                  {(() => {
                    const micGainValue = voiceSettings.micGain ?? 100;
                    const isBoosted = micGainValue > 100;
                    return (
                      <div className="pt-2.5 border-t border-zinc-800/80 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                            {t("settings.voiceVideo.micGain", "Volume d'entrée (Gain micro)")}
                          </label>
                          <div className="flex items-center gap-2">
                            {micGainValue !== 100 && (
                              <button
                                type="button"
                                onClick={() => setVoiceSettings({ micGain: 100 })}
                                className="text-[10px] font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
                              >
                                {t("settings.voiceVideo.resetMicGain", "Réinitialiser (100%)")}
                              </button>
                            )}
                            <span
                              className={`text-xs font-mono tabular-nums px-2 py-0.5 rounded ${
                                isBoosted
                                  ? "bg-indigo-500/20 text-indigo-300 border border-indigo-500/30"
                                  : "bg-zinc-800 text-zinc-300"
                              }`}
                            >
                              {micGainValue}%
                            </span>
                          </div>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="250"
                          step="5"
                          value={micGainValue}
                          onChange={(e) => setVoiceSettings({ micGain: parseInt(e.target.value, 10) })}
                          className="w-full h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                        />
                        <div className="flex justify-between text-[10px] text-zinc-500 font-bold uppercase tracking-wider">
                          <span>0%</span>
                          <span>100% ({t("settings.voiceVideo.micGainNormal", "Normal")})</span>
                          <span>250% ({t("settings.voiceVideo.micGainBoost", "Boost")})</span>
                        </div>
                        <p className="text-[11px] text-zinc-500">
                          {t(
                            "settings.voiceVideo.micGainDesc",
                            "Amplifie le volume de votre microphone avec limiteur anti-saturation intégré. Idéal si votre micro est trop faible."
                          )}
                        </p>
                      </div>
                    );
                  })()}
                </div>

                <div className="bg-zinc-900/55 p-3.5 rounded-xl border border-zinc-700/50 space-y-3">
                  <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                    {t("settings.voiceVideo.inputModeTitle", "Mode de saisie (Mode vocal)")}
                  </h3>
                  <div className="flex bg-zinc-800 rounded-lg p-1 gap-1">
                    <button
                      onClick={() => setVoiceSettings({ inputMode: "voice_activity" })}
                      className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        voiceSettings.inputMode === "voice_activity" || !voiceSettings.inputMode
                          ? "bg-zinc-700 text-white"
                          : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700/50"
                      }`}
                    >
                      {t("settings.voiceVideo.voiceActivity", "Détection de la voix")}
                    </button>
                    <button
                      onClick={() => setVoiceSettings({ inputMode: "push_to_talk" })}
                      className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        voiceSettings.inputMode === "push_to_talk"
                          ? "bg-zinc-700 text-white"
                          : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700/50"
                      }`}
                    >
                      {t("settings.voiceVideo.pushToTalk", "Appuyer pour parler")}
                    </button>
                  </div>
                  <p className="text-xs text-zinc-400">
                    {voiceSettings.inputMode === "push_to_talk"
                      ? t("settings.voiceVideo.pushToTalkDesc", "Le micro s'active uniquement lorsque la touche définie dans les raccourcis est maintenue enfoncée.")
                      : t("settings.voiceVideo.voiceActivityDesc", "Le micro s'ouvre automatiquement quand vous parlez (ou est toujours ouvert).")}
                  </p>

                  {voiceSettings.inputMode === "push_to_talk" && (
                    <div className="space-y-1.5">
                      <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                        {t("settings.voiceVideo.pushToTalkShortcut", "Raccourci clavier PTT")}
                      </label>
                      <input
                        type="text"
                        readOnly
                        placeholder={t("settings.voiceVideo.pushToTalkPlaceholder", "Cliquez ici et appuyez sur une touche...")}
                        value={keybinds.pushToTalk || ""}
                        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500 cursor-pointer"
                        onKeyDown={(e) => captureKeybind(e, "pushToTalk", true)}
                        onMouseDown={(e) => {
                          const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                          const btn = buttonMap[e.button];
                          if (btn) {
                            e.preventDefault();
                            setKeybinds({ pushToTalk: btn });
                          }
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                      />
                    </div>
                  )}
                </div>

                <div className="bg-zinc-900/55 p-3.5 rounded-xl border border-zinc-700/50 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                      {t("settings.voiceVideo.micTest")}
                    </h3>
                    <span className="text-[11px] text-zinc-500">{t("settings.voiceVideo.micTestNote")}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={toggleMicTest}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
                        isTestingMic
                          ? "bg-red-500/15 text-red-400 hover:bg-red-500/25 border border-red-500/40"
                          : "bg-indigo-500 text-white hover:bg-indigo-600"
                      }`}
                    >
                      {isTestingMic ? (
                        <>
                          <Square className="w-3.5 h-3.5 fill-current" />
                          {t("settings.voiceVideo.stopTest")}
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5 fill-current" />
                          {t("settings.voiceVideo.checkMic")}
                        </>
                      )}
                    </button>
                    <div className="flex-1 h-2.5 bg-zinc-800 rounded-full overflow-hidden border border-zinc-700">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-75 ease-out"
                        style={{ width: `${micVolume}%` }}
                      />
                    </div>
                  </div>
                  <audio ref={micTestAudioRef} autoPlay playsInline className="hidden" />
                </div>

                <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                  <div className="px-3.5 py-2.5 bg-zinc-900/60">
                    <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                      {t("settings.voiceVideo.voiceProcessing")}
                    </h3>
                  </div>
                  <ToggleRow
                    title={t("settings.voiceVideo.echoCancellation")}
                    description={t("settings.voiceVideo.echoCancellationDesc")}
                    checked={voiceSettings.echoCancellation}
                    onChange={(checked) => setVoiceSettings({ echoCancellation: checked })}
                  />
                  <ToggleRow
                    title={t("settings.voiceVideo.rnnoiseTitle", "Suppression du bruit de fond IA (RNNoise)")}
                    description={t("settings.voiceVideo.rnnoiseDesc", "Filtre clavier, clics, ventilateurs et bruits de bouche via réseau de neurones.")}
                    badge="48 kHz AI"
                    checked={voiceSettings.rnnoiseEnabled !== false}
                    onChange={(checked) => setVoiceSettings({ rnnoiseEnabled: checked })}
                  />
                  <ToggleRow
                    title={t("settings.voiceVideo.noiseSuppression")}
                    description={t("settings.voiceVideo.noiseSuppressionDesc")}
                    checked={voiceSettings.noiseSuppression}
                    onChange={(checked) => setVoiceSettings({ noiseSuppression: checked })}
                  />
                  <ToggleRow
                    title={t("settings.voiceVideo.autoGainControl")}
                    description={t("settings.voiceVideo.autoGainControlDesc")}
                    checked={voiceSettings.autoGainControl}
                    onChange={(checked) => setVoiceSettings({ autoGainControl: checked })}
                  />
                  <ToggleRow
                    title={t("settings.voiceVideo.mutedMicAlertTitle")}
                    description={t("settings.voiceVideo.mutedMicAlertDesc")}
                    checked={voiceSettings.mutedMicAlertEnabled !== false}
                    onChange={(checked) => setVoiceSettings({ mutedMicAlertEnabled: checked })}
                  />
                  <ToggleRow
                    title={t("settings.clips.optOutTitle", "Exclure ma voix des clips des autres")}
                    description={t(
                      "settings.clips.optOutDesc",
                      "Lorsqu'activé, votre piste audio est automatiquement retirée des clips et enregistrements réalisés par les autres membres."
                    )}
                    checked={Boolean(voiceSettings.clipsOptOut)}
                    onChange={(checked) => setVoiceSettings({ clipsOptOut: checked })}
                  />
                </div>

                {(window as any).electron && (
                  <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                    <div className="px-3.5 py-2.5 bg-zinc-900/60">
                      <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                        {t("settings.clips.sectionTitle", "Clips & Enregistrements")}
                      </h3>
                    </div>
                    <ToggleRow
                      title={t("settings.clips.audioBufferTitle", "Activer le buffer audio (2 min)")}
                      description={t(
                        "settings.clips.audioBufferDesc",
                        "Conserve les 2 dernières minutes audio en mémoire (~11,5 Mo de RAM) pour clipper instantanément les moments forts."
                      )}
                      checked={voiceSettings.audioClipBufferEnabled !== false}
                      onChange={(checked) => setVoiceSettings({ audioClipBufferEnabled: checked })}
                    />

                    <ToggleRow
                      title={t("settings.clips.videoBufferTitle", "Activer le buffer vidéo de stream")}
                      description={t(
                        "settings.clips.videoBufferDesc",
                        "Garde en mémoire les dernières secondes du stream regardé pour clipper les moments forts en vidéo. Désactivable pour préserver CPU/GPU."
                      )}
                      checked={Boolean(voiceSettings.videoClipBufferEnabled)}
                      onChange={(checked) => setVoiceSettings({ videoClipBufferEnabled: checked })}
                    />

                    {Boolean(voiceSettings.videoClipBufferEnabled) && (
                      <>
                        <div className="p-3.5 space-y-2">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-sm text-zinc-200 font-medium">
                                {t("settings.clips.videoDurationTitle", "Durée du buffer vidéo")}
                              </div>
                              <div className="text-[11px] text-zinc-400">
                                {t("settings.clips.videoDurationDesc", "30 s recommandé pour rester sous la limite de 20 Mo du chat.")}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 bg-zinc-800/80 border border-zinc-700/70 rounded-lg p-0.5 shrink-0">
                              {([30, 60, 120] as const).map((sec) => {
                                const active = (voiceSettings.videoClipDurationSec || 30) === sec;
                                return (
                                  <button
                                    key={sec}
                                    type="button"
                                    onClick={() => setVoiceSettings({ videoClipDurationSec: sec })}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                                      active
                                        ? "bg-indigo-500 text-white"
                                        : "text-zinc-300 hover:text-white hover:bg-zinc-700/70"
                                    }`}
                                  >
                                    {sec === 120 ? "2 min" : `${sec} s`}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          {(voiceSettings.videoClipDurationSec || 30) === 120 && (
                            <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                              {t("settings.clips.videoDurationWarning", "2 min consomment davantage de RAM et dépassent souvent les 20 Mo du chat (conservation locale ou découpe nécessaire).")}
                            </div>
                          )}
                        </div>

                        <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm text-zinc-200 font-medium">
                              {t("settings.clips.videoQualityTitle", "Qualité d'enregistrement vidéo")}
                            </div>
                            <div className="text-[11px] text-zinc-400">
                              {t("settings.clips.videoQualityDesc", "720p / 30 fps est optimisé pour un partage direct dans le chat (≤ 20 Mo).")}
                            </div>
                          </div>
                          <select
                            value={voiceSettings.videoClipQuality || "720p30"}
                            onChange={(e) => setVoiceSettings({ videoClipQuality: e.target.value as "720p30" | "native" })}
                            className="bg-zinc-800 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-500 shrink-0"
                          >
                            <option value="720p30">
                              {t("settings.clips.videoQuality720p", "720p / 30 fps (chat ≤ 20 Mo)")}
                            </option>
                            <option value="native">
                              {t("settings.clips.videoQualityNative", "Qualité native (local)")}
                            </option>
                          </select>
                        </div>

                        <ToggleRow
                          title={t("settings.clips.videoIncludeVoiceTitle", "Inclure les voix du salon vocal")}
                          description={t(
                            "settings.clips.videoIncludeVoiceDesc",
                            "Mixe le son du stream avec les réactions vocales du salon (en respectant les exclusions de voix)."
                          )}
                          checked={voiceSettings.videoClipIncludeVoice !== false}
                          onChange={(checked) => setVoiceSettings({ videoClipIncludeVoice: checked })}
                        />
                      </>
                    )}

                    <div className="p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-sm text-zinc-200 font-medium">
                            {t("settings.clips.directoryLabel", "Dossier d'enregistrement local")}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            {t("settings.clips.directoryDesc", "Emplacement où vos clips audio, vidéo et enregistrements de session (1 h max) sont sauvegardés.")}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-zinc-800/90 border border-zinc-700 text-xs font-mono text-zinc-200 truncate" title={clipsDirInfo?.directory || ""}>
                          {clipsDirInfo?.directory || t("settings.clips.directoryDefaultPlaceholder", "Documents/Drocsid Clips")}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isUpdatingClipsDir}
                            onClick={handleSelectClipsDirectory}
                            className="px-3 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-xs font-medium transition-colors"
                          >
                            {t("settings.clips.changeDirectory", "Changer")}
                          </button>
                          <Tooltip content={t("settings.clips.openDirectory", "Ouvrir le dossier")} side="top">
                            <button
                              type="button"
                              onClick={handleOpenClipsDirectory}
                              className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 transition-colors"
                            >
                              <FolderOpen className="w-4 h-4" />
                            </button>
                          </Tooltip>
                          {clipsDirInfo && !clipsDirInfo.isDefault && (
                            <Tooltip content={t("settings.clips.resetDirectory", "Réinitialiser par défaut")} side="top">
                              <button
                                type="button"
                                disabled={isUpdatingClipsDir}
                                onClick={handleResetClipsDirectory}
                                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 transition-colors disabled:opacity-50"
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-200">
                          {t("settings.clips.audioShortcutTitle", "Raccourci clip audio (2 min)")}
                        </div>
                        <div className="text-xs text-zinc-400">
                          {t("settings.clips.audioShortcutDesc", "Optionnel : sauvegarde instantanément les 2 dernières minutes même en jeu.")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="text"
                          readOnly
                          placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                          value={keybinds.clipAudio || ""}
                          className="sm:w-44 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer"
                          onKeyDown={(e) => captureKeybind(e, "clipAudio", true)}
                          onMouseDown={(e) => {
                            const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                            const btn = buttonMap[e.button];
                            if (btn) {
                              e.preventDefault();
                              setKeybinds({ clipAudio: btn });
                            }
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                        />
                        {keybinds.clipAudio && (
                          <button
                            type="button"
                            onClick={() => setKeybinds({ clipAudio: "" })}
                            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-400 hover:text-zinc-200 transition-colors"
                            title={t("common.clear", "Effacer")}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-200">
                          {t("settings.clips.videoShortcutTitle", "Raccourci clip vidéo")}
                        </div>
                        <div className="text-xs text-zinc-400">
                          {t("settings.clips.videoShortcutDesc", "Optionnel : sauvegarde instantanément le stream en mémoire même en jeu.")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="text"
                          readOnly
                          placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                          value={keybinds.clipVideo || ""}
                          className="sm:w-44 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer"
                          onKeyDown={(e) => captureKeybind(e, "clipVideo", true)}
                          onMouseDown={(e) => {
                            const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                            const btn = buttonMap[e.button];
                            if (btn) {
                              e.preventDefault();
                              setKeybinds({ clipVideo: btn });
                            }
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                        />
                        {keybinds.clipVideo && (
                          <button
                            type="button"
                            onClick={() => setKeybinds({ clipVideo: "" })}
                            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-400 hover:text-zinc-200 transition-colors"
                            title={t("common.clear", "Effacer")}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {(window as any).electron && (
                  <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                    <div className="px-3.5 py-2.5 bg-zinc-900/60">
                      <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                        {t("settings.voiceVideo.overlaySectionTitle", "Overlay vocal en jeu")}
                      </h3>
                    </div>
                    <ToggleRow
                      title={t("settings.voiceVideo.overlayEnableTitle", "Activer l'overlay vocal")}
                      description={t(
                        "settings.voiceVideo.overlayEnableDesc",
                        "Affiche un panneau translucide léger par-dessus vos jeux en plein écran pour voir les participants et qui parle."
                      )}
                      checked={appSettings.voiceOverlayEnabled !== false}
                      onChange={(checked) => setAppSettings({ voiceOverlayEnabled: checked })}
                    />

                    {appSettings.voiceOverlayEnabled !== false && (
                      <>
                        <ToggleRow
                          title={t(
                            "settings.voiceVideo.overlayAutoHideTitle",
                            "Masquer lorsque Drocsid est au premier plan"
                          )}
                          description={t(
                            "settings.voiceVideo.overlayAutoHideDesc",
                            "Apparaît automatiquement dès que vous passez sur un jeu ou une autre fenêtre."
                          )}
                          checked={appSettings.voiceOverlayOnlyWhenUnfocused !== false}
                          onChange={(checked) =>
                            setAppSettings({ voiceOverlayOnlyWhenUnfocused: checked })
                          }
                        />

                        <div className="p-3.5 space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[10px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                                {t("settings.voiceVideo.overlayPositionLabel", "Position à l'écran")}
                              </label>
                              <div className="grid grid-cols-2 gap-1 bg-zinc-800 p-1 rounded-lg">
                                {(
                                  [
                                    { id: "top-left", label: t("settings.voiceVideo.posTopLeft", "Haut gauche") },
                                    { id: "top-right", label: t("settings.voiceVideo.posTopRight", "Haut droite") },
                                    { id: "bottom-left", label: t("settings.voiceVideo.posBottomLeft", "Bas gauche") },
                                    { id: "bottom-right", label: t("settings.voiceVideo.posBottomRight", "Bas droite") },
                                  ] as const
                                ).map((pos) => (
                                  <button
                                    key={pos.id}
                                    type="button"
                                    onClick={() => setAppSettings({ voiceOverlayPosition: pos.id })}
                                    className={`py-1 px-2 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                                      (appSettings.voiceOverlayPosition || "top-left") === pos.id
                                        ? "bg-indigo-500 text-white shadow-sm"
                                        : "text-zinc-400 hover:text-zinc-200"
                                    }`}
                                  >
                                    {pos.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div>
                              <div className="flex items-center justify-between mb-1.5">
                                <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">
                                  {t("settings.voiceVideo.overlayOpacityLabel", "Opacité du fond")}
                                </label>
                                <span className="text-xs font-mono tabular-nums text-zinc-300 bg-zinc-800 px-2 py-0.5 rounded">
                                  {Math.round((appSettings.voiceOverlayOpacity ?? 0.72) * 100)}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min="35"
                                max="95"
                                step="1"
                                value={Math.round((appSettings.voiceOverlayOpacity ?? 0.72) * 100)}
                                onChange={(e) =>
                                  setAppSettings({
                                    voiceOverlayOpacity: parseInt(e.target.value, 10) / 100,
                                  })
                                }
                                className="w-full h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-indigo-500 mt-2.5"
                              />
                              <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                                <span>{t("settings.voiceVideo.overlayTranslucent", "Translucide")}</span>
                                <span>{t("settings.voiceVideo.overlayOpaque", "Opaque")}</span>
                              </div>
                            </div>
                          </div>

                          {/* Compact Overlay Preview */}
                          <div className="rounded-lg bg-gradient-to-br from-slate-700/70 via-zinc-700/60 to-indigo-900/50 border border-zinc-700/60 p-2.5 flex items-center justify-between gap-3">
                            <div
                              className="w-52 rounded-lg border border-white/10 p-1.5 space-y-1 shadow-lg backdrop-blur-md"
                              style={{
                                backgroundColor: `rgba(16, 18, 24, ${
                                  appSettings.voiceOverlayOpacity ?? 0.72
                                })`,
                              }}
                            >
                              <div className="flex items-center justify-between px-1 pb-1 border-b border-white/10 text-[10px] text-zinc-300">
                                <span className="font-semibold truncate">Général vocal</span>
                                <span className="font-mono tabular-nums text-zinc-400">2</span>
                              </div>
                              <div className="flex items-center gap-2 px-1 py-0.5 rounded bg-emerald-500/15">
                                <div className="w-4 h-4 rounded-full bg-indigo-500 ring-2 ring-emerald-500 text-[9px] font-bold text-white flex items-center justify-center shrink-0">
                                  A
                                </div>
                                <span className="text-[11px] font-semibold text-white truncate">Alex</span>
                              </div>
                              <div className="flex items-center justify-between gap-2 px-1 py-0.5 opacity-70">
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className="w-4 h-4 rounded-full bg-zinc-600 text-[9px] font-bold text-white flex items-center justify-center shrink-0">
                                    S
                                  </div>
                                  <span className="text-[11px] text-zinc-300 truncate">Sam</span>
                                </div>
                                <Mic className="w-3 h-3 text-red-400 shrink-0" />
                              </div>
                            </div>
                            <span className="text-[11px] text-zinc-300/90 leading-snug hidden sm:block">
                              {t(
                                "settings.voiceVideo.overlayPreviewHint",
                                "Aperçu de l'overlay affiché en coin pendant vos parties."
                              )}
                            </span>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="text-xs text-zinc-400 bg-indigo-500/10 border border-indigo-500/20 px-3.5 py-2.5 rounded-lg">
                  {t("settings.voiceVideo.voiceChangeNote")}
                </div>
              </div>
            )}

            {/* NOTIFICATIONS TAB */}
            {activeTab === "notifications" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("settings.notifications")}
                </h2>

                <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                  <div className="px-3.5 py-2.5 bg-zinc-900/60">
                    <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                      {t("settings.notificationsSettings.notificationType")}
                    </h3>
                  </div>
                  <ToggleRow
                    title={t("settings.notificationsSettings.chatMessage", "Message de chat simple")}
                    description={t("settings.notificationsSettings.chatMessageDesc", "Recevoir des notifications pour les messages dans les salons")}
                    checked={notificationSettings.notifyChatMessages}
                    onChange={(checked) => setNotificationSettings({ notifyChatMessages: checked })}
                  />
                  <ToggleRow
                    title={t("settings.notificationsSettings.dm", "MP")}
                    description={t("settings.notificationsSettings.dmDesc", "Recevoir des notifications pour les messages privés")}
                    checked={notificationSettings.notifyDms}
                    onChange={(checked) => setNotificationSettings({ notifyDms: checked })}
                  />
                  <ToggleRow
                    title={t("settings.notificationsSettings.mention", "Mention")}
                    description={t("settings.notificationsSettings.mentionDesc", "Recevoir des notifications lorsque vous êtes mentionné")}
                    checked={notificationSettings.notifyMentions}
                    onChange={(checked) => setNotificationSettings({ notifyMentions: checked })}
                  />
                </div>

                <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                  <div className="px-3.5 py-2.5 bg-zinc-900/60">
                    <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                      {t("settings.notificationsSettings.globalSettings")}
                    </h3>
                  </div>
                  <ToggleRow
                    title={t("settings.notificationsSettings.desktopNotifications")}
                    description={t("settings.notificationsSettings.desktopNotificationsDesc")}
                    checked={notificationSettings.desktop}
                    onChange={(checked) => setNotificationSettings({ desktop: checked })}
                  />
                  <ToggleRow
                    title={t("settings.notificationsSettings.messageSounds")}
                    description={t("settings.notificationsSettings.messageSoundsDesc")}
                    checked={notificationSettings.sounds}
                    onChange={(checked) => setNotificationSettings({ sounds: checked })}
                  />
                  <ToggleRow
                    title={t("settings.notificationsSettings.everyoneNotifications")}
                    description={t("settings.notificationsSettings.everyoneNotificationsDesc")}
                    checked={notificationSettings.everyone}
                    onChange={(checked) => setNotificationSettings({ everyone: checked })}
                  />
                </div>
              </div>
            )}

            {/* APPLICATION TAB */}
            {activeTab === "application" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("settings.application")}
                </h2>

                {!(window as any).electron ? (
                  <div className="bg-gradient-to-br from-indigo-900/35 via-purple-900/15 to-zinc-900/60 p-4 rounded-xl border border-indigo-500/30 flex flex-col sm:flex-row items-center justify-between gap-4">
                    <div className="flex items-center gap-3 text-center sm:text-left">
                      <div className="w-10 h-10 rounded-xl bg-indigo-500/20 flex items-center justify-center border border-indigo-500/30 shrink-0">
                        <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5 text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-white">{t("download.title")}</h3>
                        <p className="text-xs text-zinc-300 mt-0.5">{t("download.subtitle")}</p>
                      </div>
                    </div>
                    <button
                      onClick={() => window.open("/download", "_blank")}
                      className="shrink-0 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold py-2 px-4 rounded-lg transition-colors shadow-md"
                    >
                      {t("download.downloadButton")}
                    </button>
                  </div>
                ) : (
                  <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 overflow-hidden divide-y divide-zinc-800/80">
                    <div className="px-3.5 py-2.5 bg-zinc-900/60">
                      <h3 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                        {t("settings.applicationSettings.windowStartup")}
                      </h3>
                    </div>
                    <ToggleRow
                      title={t("settings.applicationSettings.launchAtStartup")}
                      description={t("settings.applicationSettings.launchAtStartupDesc")}
                      checked={appSettings.launchAtStartup}
                      onChange={(checked) => setAppSettings({ launchAtStartup: checked })}
                    />
                    <ToggleRow
                      title={t("settings.voiceVideo.overlayEnableTitle", "Activer l'overlay vocal en jeu")}
                      description={t(
                        "settings.voiceVideo.overlayEnableDesc",
                        "Affiche un panneau translucide léger par-dessus vos jeux en plein écran pour voir les participants et qui parle."
                      )}
                      checked={appSettings.voiceOverlayEnabled !== false}
                      onChange={(checked) => setAppSettings({ voiceOverlayEnabled: checked })}
                    />
                  </div>
                )}

                <div className="bg-zinc-900/55 p-4 rounded-xl border border-zinc-700/50 space-y-3">
                  <h4 className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                    {t("settings.applicationSettings.dateTimeFormat")}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">
                        {t("settings.applicationSettings.dateFormat")}
                      </label>
                      <select
                        className="w-full bg-zinc-800 text-zinc-200 border border-zinc-700 rounded-lg p-2 text-xs outline-none focus:border-indigo-500"
                        value={appSettings.dateFormat}
                        onChange={(e) => setAppSettings({ dateFormat: e.target.value as any })}
                      >
                        <option value="dd/MM/yyyy">{t("settings.applicationSettings.example", { value: "28/04/2026" })}</option>
                        <option value="MM/dd/yyyy">{t("settings.applicationSettings.example", { value: "04/28/2026" })}</option>
                        <option value="yyyy-MM-dd">{t("settings.applicationSettings.example", { value: "2026-04-28" })}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">
                        {t("settings.applicationSettings.timeFormat")}
                      </label>
                      <select
                        className="w-full bg-zinc-800 text-zinc-200 border border-zinc-700 rounded-lg p-2 text-xs outline-none focus:border-indigo-500"
                        value={appSettings.timeFormat}
                        onChange={(e) => setAppSettings({ timeFormat: e.target.value as any })}
                      >
                        <option value="HH:mm">{t("settings.applicationSettings.example", { value: "16:45" })}</option>
                        <option value="hh:mm a">{t("settings.applicationSettings.example", { value: "04:45 PM" })}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* LANGUAGE TAB */}
            {activeTab === "language" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("modals.userSettings.language")}
                </h2>
                <p className="text-xs text-zinc-400">{t("modals.userSettings.langDesc")}</p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {[
                    { code: "fr", label: "Français", sub: "French", flag: "https://flagcdn.com/w80/fr.png", alt: "FR" },
                    { code: "en", label: "English (US)", sub: "English", flag: "https://flagcdn.com/w80/us.png", alt: "US" },
                    { code: "es", label: "Español", sub: "Spanish", flag: "https://flagcdn.com/w80/es.png", alt: "ES" },
                  ].map((lang) => {
                    const active = i18n.language.startsWith(lang.code);
                    return (
                      <button
                        key={lang.code}
                        onClick={() => {
                          i18n.changeLanguage(lang.code);
                          window.location.reload();
                        }}
                        className={`flex items-center justify-between p-3 rounded-xl border transition-all ${
                          active
                            ? "bg-indigo-500/15 border-indigo-500 ring-1 ring-indigo-500/40"
                            : "bg-zinc-900/55 border-zinc-700/70 hover:border-zinc-500"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-full bg-zinc-700 overflow-hidden border border-zinc-600/50 shrink-0">
                            <img src={lang.flag} alt={lang.alt} className="w-full h-full object-cover" />
                          </div>
                          <div className="text-left min-w-0">
                            <div className="text-sm font-semibold text-white truncate">{lang.label}</div>
                            <div className="text-[11px] text-zinc-400">{lang.sub}</div>
                          </div>
                        </div>
                        {active && <div className="w-2.5 h-2.5 bg-indigo-500 rounded-full shrink-0" />}
                      </button>
                    );
                  })}
                </div>

                <div className="px-3.5 py-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-xs text-amber-200">
                  <strong>{t("settings.languageNoteLabel", "Note:")}</strong>{" "}
                  {t("settings.languageNoteText", "L'application redémarrera pour appliquer les changements de langue de manière optimale.")}
                </div>
              </div>
            )}

            {/* KEYBINDS TAB */}
            {activeTab === "keybinds" && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                    {t("settings.keybindsSettings.title")}
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">{t("settings.keybindsSettings.description")}</p>
                </div>

                <div className="bg-zinc-900/55 rounded-xl border border-zinc-700/50 divide-y divide-zinc-800/80">
                  <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-zinc-200">{t("settings.keybindsSettings.mute")}</div>
                      <div className="text-xs text-zinc-400">{t("settings.keybindsSettings.muteDesc")}</div>
                    </div>
                    <input
                      type="text"
                      readOnly
                      value={keybinds.mute}
                      placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                      className="sm:w-52 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer shrink-0"
                      onKeyDown={(e) => captureKeybind(e, "mute", false)}
                      onMouseDown={(e) => {
                        const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                        const btn = buttonMap[e.button];
                        if (btn) {
                          e.preventDefault();
                          setKeybinds({ mute: btn });
                        }
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                  </div>

                  <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-zinc-200">{t("settings.keybindsSettings.deafen")}</div>
                      <div className="text-xs text-zinc-400">{t("settings.keybindsSettings.deafenDesc")}</div>
                    </div>
                    <input
                      type="text"
                      readOnly
                      value={keybinds.deafen}
                      placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                      className="sm:w-52 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer shrink-0"
                      onKeyDown={(e) => captureKeybind(e, "deafen", false)}
                      onMouseDown={(e) => {
                        const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                        const btn = buttonMap[e.button];
                        if (btn) {
                          e.preventDefault();
                          setKeybinds({ deafen: btn });
                        }
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                  </div>

                  <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-zinc-200">
                        {t("settings.keybindsSettings.pushToTalkTitle", "Appuyer pour Parler (Push-to-Talk)")}
                      </div>
                      <div className="text-xs text-zinc-400">
                        {t("settings.keybindsSettings.pushToTalkDesc", "Maintenez cette touche pour ouvrir votre micro en mode PTT.")}
                      </div>
                    </div>
                    <input
                      type="text"
                      readOnly
                      placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                      value={keybinds.pushToTalk || ""}
                      className="sm:w-52 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer shrink-0"
                      onKeyDown={(e) => captureKeybind(e, "pushToTalk", true)}
                      onMouseDown={(e) => {
                        const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                        const btn = buttonMap[e.button];
                        if (btn) {
                          e.preventDefault();
                          setKeybinds({ pushToTalk: btn });
                        }
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                    />
                  </div>

                  {(window as any).electron && (
                    <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-200">
                          {t("settings.clips.audioShortcutTitle", "Raccourci clip audio (2 min)")}
                        </div>
                        <div className="text-xs text-zinc-400">
                          {t("settings.clips.audioShortcutDesc", "Optionnel : sauvegarde instantanément les 2 dernières minutes même en jeu.")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="text"
                          readOnly
                          placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                          value={keybinds.clipAudio || ""}
                          className="sm:w-44 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer"
                          onKeyDown={(e) => captureKeybind(e, "clipAudio", true)}
                          onMouseDown={(e) => {
                            const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                            const btn = buttonMap[e.button];
                            if (btn) {
                              e.preventDefault();
                              setKeybinds({ clipAudio: btn });
                            }
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                        />
                        {keybinds.clipAudio && (
                          <button
                            type="button"
                            onClick={() => setKeybinds({ clipAudio: "" })}
                            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-400 hover:text-zinc-200 transition-colors"
                            title={t("common.clear", "Effacer")}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {(window as any).electron && (
                    <div className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-200">
                          {t("settings.clips.videoShortcutTitle", "Raccourci clip vidéo")}
                        </div>
                        <div className="text-xs text-zinc-400">
                          {t("settings.clips.videoShortcutDesc", "Optionnel : sauvegarde instantanément le stream en mémoire même en jeu.")}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="text"
                          readOnly
                          placeholder={t("settings.keybindsSettings.clickToBind", "Appuyer sur une touche...")}
                          value={keybinds.clipVideo || ""}
                          className="sm:w-44 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-indigo-500 cursor-pointer"
                          onKeyDown={(e) => captureKeybind(e, "clipVideo", true)}
                          onMouseDown={(e) => {
                            const buttonMap: Record<number, string> = { 1: "Mouse Middle", 3: "Mouse Back", 4: "Mouse Forward" };
                            const btn = buttonMap[e.button];
                            if (btn) {
                              e.preventDefault();
                              setKeybinds({ clipVideo: btn });
                            }
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                        />
                        {keybinds.clipVideo && (
                          <button
                            type="button"
                            onClick={() => setKeybinds({ clipVideo: "" })}
                            className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-400 hover:text-zinc-200 transition-colors"
                            title={t("common.clear", "Effacer")}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ABOUT TAB */}
            {activeTab === "about" && (
              <div className="space-y-4">
                <h2 className="text-base md:text-lg font-bold text-zinc-100 tracking-tight">
                  {t("settings.about", "À propos")}
                </h2>

                <div className="bg-zinc-900/70 rounded-xl p-5 flex flex-col items-center border border-zinc-700/50 relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-violet-500 via-indigo-500 to-blue-500" />
                  <img
                    src="/logo-big.png"
                    alt="Drocsid Logo"
                    className="w-44 md:w-48 h-auto object-contain my-2 transition-transform duration-300 hover:scale-102"
                  />
                  <div className="mt-2 flex flex-col items-center gap-2">
                    <div className="px-3 py-1 bg-zinc-800 rounded-md border border-zinc-700 text-xs font-mono font-semibold text-zinc-300 tracking-wider uppercase">
                      {t("settings.version", "Version")} {electronVersion}
                    </div>

                    {window.electron && (
                      <div className="mt-1 flex flex-col items-center gap-2">
                        <button
                          type="button"
                          onClick={handleCheckForUpdates}
                          disabled={isCheckingUpdate || updaterStatus?.status === "downloading"}
                          className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? "animate-spin" : ""}`} />
                          {isCheckingUpdate
                            ? t("settings.updater.checking", "Vérification en cours...")
                            : t("settings.updater.checkForUpdates", "Rechercher des mises à jour")}
                        </button>

                        {updateFeedback && (
                          <p className="text-xs text-zinc-400 text-center">
                            {updateFeedback.key ? t(updateFeedback.key, updateFeedback.fallback) : updateFeedback.text || updateFeedback.fallback}
                          </p>
                        )}

                        {updaterStatus?.status === "downloading" && (
                          <div className="flex flex-col items-center gap-1">
                            <span className="text-[11px] text-zinc-400">
                              {t("settings.updater.downloading", "Téléchargement : {{percent}}%", { percent: updaterStatus.percent || 0 })}
                            </span>
                            <div className="w-48 bg-zinc-800 rounded-full h-1.5 overflow-hidden">
                              <div
                                className="bg-indigo-500 h-1.5 rounded-full transition-all duration-300"
                                style={{ width: `${updaterStatus.percent || 0}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {updaterStatus?.status === "downloaded" && (
                          <button
                            type="button"
                            onClick={() =>
                              window.electron?.restartAndInstall?.({
                                title: t("settings.updater.splashTitle", "Mise à jour de Drocsid..."),
                                subtitle: t("settings.updater.splashSubtitle", "Installation en cours, Drocsid redémarre..."),
                              })
                            }
                            className="flex items-center gap-2 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {t("settings.updater.restartAndInstall", "Redémarrer pour installer la v{{version}}", { version: updaterStatus.version || "" })}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-zinc-900/55 rounded-xl p-3 border border-zinc-800/80">
                    <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider block mb-0.5">
                      {t("settings.about_architecture", "Architecture")}
                    </span>
                    <span className="text-xs font-medium text-white">React &amp; Electron</span>
                  </div>
                  <div className="bg-zinc-900/55 rounded-xl p-3 border border-zinc-800/80">
                    <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider block mb-0.5">
                      {t("settings.about_database", "Base de données")}
                    </span>
                    <span className="text-xs font-medium text-white">Supabase Realtime</span>
                  </div>
                  <div className="bg-zinc-900/55 rounded-xl p-3 border border-zinc-800/80">
                    <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider block mb-0.5">
                      {t("settings.about_voice", "Voix & Vidéo")}
                    </span>
                    <span className="text-xs font-medium text-white">LiveKit WebRTC</span>
                  </div>
                  <div className="bg-zinc-900/55 rounded-xl p-3 border border-zinc-800/80">
                    <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider block mb-0.5">
                      {t("settings.about_security", "Sécurité")}
                    </span>
                    <span className="text-xs font-medium text-white">
                      {t("settings.about_security_desc", "Chiffrement de bout en bout")}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <AnimatePresence>
            {hasUnsavedProfileChanges && (
              <motion.div
                initial={{ opacity: 0, y: 20, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 20, scale: 0.98 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                className="absolute bottom-3 left-3 right-3 md:left-5 md:right-5 z-30 pointer-events-none flex justify-center"
              >
                <motion.div
                  key={`unsaved-shake-${unsavedShakeCount}`}
                  animate={unsavedShakeCount > 0 ? { x: [0, -8, 8, -6, 6, -3, 3, 0] } : undefined}
                  transition={{ duration: 0.36 }}
                  className={`pointer-events-auto w-full rounded-xl border px-3.5 py-2 shadow-2xl backdrop-blur-md flex flex-wrap items-center justify-between gap-2.5 transition-colors duration-200 ${
                    isUnsavedHighlighted ? "bg-red-950/95 border-red-500/80" : "bg-zinc-900/95 border-zinc-700/80"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className={`w-4 h-4 shrink-0 ${isUnsavedHighlighted ? "text-red-400" : "text-amber-400"}`} />
                    <span className="text-xs font-medium text-zinc-100 truncate">
                      {t("modals.userSettings.unsavedChanges", "Modifications non enregistrées")}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 ml-auto shrink-0">
                    <button
                      type="button"
                      onClick={handleResetProfile}
                      disabled={isSaving}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-300 hover:text-white hover:bg-zinc-800 transition-colors disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t("common.reset", "Réinitialiser")}
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveProfile}
                      disabled={isSaving}
                      className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors shadow-sm disabled:opacity-50"
                    >
                      {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {isSaving ? t("modals.userSettings.saving", "Enregistrement...") : t("common.save", "Enregistrer")}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <PromptModal
        isOpen={isPromptOpen}
        onClose={() => setIsPromptOpen(false)}
        onSubmit={(url) => setProfile({ ...profile, avatar_url: url })}
        title={t("modals.userProfile.changeAvatar")}
        inputLabel={t("modals.userProfile.imageUrl")}
        placeholder="https://..."
        submitText={t("common.save")}
      />

      <PromptModal
        isOpen={renameSlotIdx !== null}
        onClose={() => setRenameSlotIdx(null)}
        onSubmit={(name) => {
          if (renameSlotIdx !== null && savedCustomThemes[renameSlotIdx]) {
            const slot = savedCustomThemes[renameSlotIdx]!;
            // Preserve the slot's stored colors/intensity/appearance when renaming
            useAppStore.setState((state) => {
              const next = [...state.savedCustomThemes];
              next[renameSlotIdx] = { ...slot, name: name.trim().slice(0, 24) };
              localStorage.setItem("drocsid-saved-custom-themes", JSON.stringify(next));
              return { savedCustomThemes: next };
            });
          }
        }}
        title={t("settings.appearanceSettings.renameThemeTitle", "Renommer le thème")}
        inputLabel={t("settings.appearanceSettings.themeNameLabel", "Nom du thème")}
        defaultValue={renameSlotIdx !== null ? savedCustomThemes[renameSlotIdx]?.name || "" : ""}
        maxLength={24}
        submitText={t("common.save", "Enregistrer")}
      />
    </div>
  );
}
