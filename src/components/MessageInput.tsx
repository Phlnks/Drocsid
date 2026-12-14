import React, { useState, useRef, useEffect, useMemo, lazy, Suspense } from "react";
import { supabase } from "../supabase";
import { useAuthStore } from "../store/authStore";
import { useAppStore, type PendingAttachment } from "../store/appStore";
import {
  PlusCircle,
  Loader2,
  Send,
  SmilePlus,
  X,
  Image as ImageIcon,
  AtSign,
  Mic,
  StopCircle,
  FileUp,
  BarChart3,
  FileIcon,
  Film,
  Music,
  Trash2,
  Plus,
  Hash,
  Volume2,
  Play,
  Pause,
  Bold,
  Code,
  Eye,
  EyeOff,
  CornerDownRight,
  Paperclip,
  Sparkles,
  Eraser,
  List,
} from "lucide-react";
const EmojiPicker = lazy(() => import("emoji-picker-react"));
import PromptModal from "./ui/PromptModal";
import UserAvatar from "./ui/UserAvatar";
import { Tooltip } from "./ui/Tooltip";
import { MAX_CUSTOM_STATUS_LENGTH } from "./StatusContent";
import socket from "../lib/socket";
import PollModal from "./PollModal";
import { useTranslation } from "react-i18next";
import { useEscapeKey } from "../lib/useEscapeKey";
import GifPicker from "./GifPicker";
import {
  detectAttachmentKind,
  sendMessageOptimistic,
} from "../lib/sendMessage";
import {
  loadStandardEmojis,
  filterStandardEmojis,
  type StandardEmojiItem,
} from "../lib/emojiAutocomplete";
import {
  applyMarkdownFormat,
  CHAR_COUNTER_THRESHOLD,
  handleSmartListEnter,
  MAX_MESSAGE_LENGTH,
  wrapSelectionWithUrl,
  type MarkdownFormatKind,
} from "../lib/textFormatting";

const MAX_PENDING_FILES = 10;
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;
const EMPTY_PENDING_FILES: PendingAttachment[] = [];

type AutocompleteTrigger =
  | { type: "slash"; query: string; replaceStart: number }
  | { type: "mention"; query: string; replaceStart: number }
  | { type: "channel"; query: string; replaceStart: number }
  | { type: "emoji"; query: string; replaceStart: number };

interface SlashCommandItem {
  id: "sondage" | "spoiler" | "shrug" | "statut" | "clear";
  command: string;
  usage?: string;
  description: string;
  icon: "poll" | "spoiler" | "shrug" | "status" | "clear";
}

interface EmojiSuggestionItem {
  id: string;
  shortcode: string;
  label: string;
  url?: string;
  emoji?: string;
  isCustom: boolean;
}

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatTime = (seconds: number) => {
  if (!seconds || isNaN(seconds) || seconds === Infinity) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

interface MessageInputProps {
  channelId: string;
  serverId: string;
  isDM?: boolean;
  replyingTo?: any;
  onCancelReply?: () => void;
  onJumpToMessage?: (messageId: string) => void;
  onEditLastMessage?: () => void;
  onMessageSent?: (message: any) => void;
}

export default function MessageInput({
  channelId,
  serverId,
  isDM = false,
  replyingTo,
  onCancelReply,
  onJumpToMessage,
  onEditLastMessage,
  onMessageSent,
}: MessageInputProps) {
  const { t } = useTranslation();
  const { user, currentUserProfile, setCurrentUserProfile } = useAuthStore();
  const {
    addNotification,
    drafts,
    setDraft,
    setFileDrafts,
    clearFileDrafts,
    setVoiceDraft,
    setServerChannels,
    setGlobalProfile,
    voiceSettings,
  } = useAppStore();

  const pendingFiles = useAppStore(
    (state) => state.fileDrafts[channelId] ?? EMPTY_PENDING_FILES
  );
  const pendingVoice = useAppStore(
    (state) => state.voiceDrafts[channelId] ?? null
  );
  const cachedServerChannels = useAppStore((state) =>
    serverId && !isDM ? state.serverChannels[serverId] : undefined
  );

  const [content, setContent] = useState(drafts[channelId] || "");
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [users, setUsers] = useState<any[]>([]);
  const [fallbackChannels, setFallbackChannels] = useState<any[]>([]);
  const [standardEmojis, setStandardEmojis] = useState<StandardEmojiItem[]>([]);
  const [autocomplete, setAutocomplete] = useState<AutocompleteTrigger | null>(
    null
  );
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);
  const [selectionRange, setSelectionRange] = useState<{
    start: number;
    end: number;
  } | null>(null);

  const [showGifPicker, setShowGifPicker] = useState(false);
  const [promptConfig, setPromptConfig] = useState<{
    isOpen: boolean;
    title: string;
    label: string;
    placeholder?: string;
    defaultValue?: string;
    submitText?: string;
    maxLength?: number;
    allowEmpty?: boolean;
    onSubmit: (val: string) => void;
  }>({
    isOpen: false,
    title: "",
    label: "",
    onSubmit: () => {},
  });
  const [isDragging, setIsDragging] = useState(false);
  const [serverEmojis, setServerEmojis] = useState<
    { name: string; url: string }[]
  >([]);

  // Voice recording & pre-listening state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(
    null
  );
  const [isVoicePlaying, setIsVoicePlaying] = useState(false);
  const [voiceCurrentTime, setVoiceCurrentTime] = useState(0);
  const [voiceDuration, setVoiceDuration] = useState(0);

  const [showAddMenu, setShowAddMenu] = useState(false);
  const [isPollModalOpen, setIsPollModalOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recordingIntervalRef = useRef<any>(null);
  const recordingTimeRef = useRef(0);
  const recordingCancelledRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingSessionRef = useRef(0);
  const isMountedRef = useRef(true);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const voicePreviewAudioRef = useRef<HTMLAudioElement>(null);
  const activeOptionRef = useRef<HTMLDivElement>(null);

  const serverChannels = cachedServerChannels ?? fallbackChannels;

  // Lazy-load standard emoji index when component mounts so `:emoji` autocomplete is instant
  useEffect(() => {
    let active = true;
    loadStandardEmojis().then((items) => {
      if (active && items.length > 0) {
        setStandardEmojis(items);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const isReadableFile = async (file: File): Promise<boolean> => {
    if (file.type) return true;
    try {
      await file.slice(0, 1).arrayBuffer();
      return true;
    } catch {
      return false;
    }
  };

  const stageFiles = async (incoming: FileList | File[]) => {
    const fileArray = Array.from(incoming || []);
    if (fileArray.length === 0) return;

    const validFiles: File[] = [];
    let rejectedDirectory = false;

    for (const file of fileArray) {
      const readable = await isReadableFile(file);
      if (!readable) {
        rejectedDirectory = true;
        continue;
      }
      validFiles.push(file);
    }

    if (rejectedDirectory) {
      addNotification(
        t(
          "errors.directoryNotAllowed",
          "Les dossiers ne peuvent pas être envoyés. Veuillez sélectionner des fichiers."
        ),
        "error"
      );
    }

    if (validFiles.length === 0) return;

    setFileDrafts(channelId, (prev) => {
      const remainingSlots = MAX_PENDING_FILES - prev.length;
      if (remainingSlots <= 0) {
        addNotification(
          t("errors.tooManyFiles", {
            max: MAX_PENDING_FILES,
            defaultValue: `Vous ne pouvez joindre que ${MAX_PENDING_FILES} fichiers maximum par message.`,
          }),
          "error"
        );
        return prev;
      }

      let filesToProcess = validFiles;
      if (validFiles.length > remainingSlots) {
        addNotification(
          t("errors.tooManyFiles", {
            max: MAX_PENDING_FILES,
            defaultValue: `Vous ne pouvez joindre que ${MAX_PENDING_FILES} fichiers maximum par message.`,
          }),
          "error"
        );
        filesToProcess = validFiles.slice(0, remainingSlots);
      }

      const newlyStaged: PendingAttachment[] = [];
      for (const file of filesToProcess) {
        if (file.size > MAX_FILE_SIZE_BYTES) {
          addNotification(t("errors.fileTooLarge", { max: 20 }), "error");
          continue;
        }
        const kind = detectAttachmentKind(file);
        const previewUrl =
          kind === "image" || kind === "video"
            ? URL.createObjectURL(file)
            : null;
        newlyStaged.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          file,
          kind,
          previewUrl,
        });
      }

      return [...prev, ...newlyStaged];
    });

    setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
  };

  const removePendingFile = (id: string) => {
    setFileDrafts(channelId, (prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        try {
          URL.revokeObjectURL(target.previewUrl);
        } catch {}
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const toggleFileSpoiler = (id: string) => {
    setFileDrafts(channelId, (prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, spoiler: !item.spoiler } : item
      )
    );
  };

  const clearPendingFiles = () => {
    clearFileDrafts(channelId, true);
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        addMenuRef.current &&
        !addMenuRef.current.contains(event.target as Node)
      ) {
        setShowAddMenu(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Voice preview audio player sink & reset when switching channels or drafts
  useEffect(() => {
    setIsVoicePlaying(false);
    setVoiceCurrentTime(0);
    setVoiceDuration(pendingVoice?.duration || 0);
  }, [channelId, pendingVoice?.id, pendingVoice?.duration]);

  const cleanupRecordingHardware = () => {
    recordingSessionRef.current += 1;
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {}
    }
    if (recordingStreamRef.current) {
      recordingStreamRef.current.getTracks().forEach((t) => t.stop());
      recordingStreamRef.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      recordingCancelledRef.current = true;
      cleanupRecordingHardware();
    };
  }, []);

  // Cancel any active voice recording when switching channels
  useEffect(() => {
    if (isRecording || mediaRecorderRef.current || recordingStreamRef.current) {
      recordingCancelledRef.current = true;
      cleanupRecordingHardware();
      setIsRecording(false);
      setMediaRecorder(null);
    }
  }, [channelId]);

  useEffect(() => {
    const el = voicePreviewAudioRef.current;
    if (!el) return;
    const speakerId = voiceSettings?.selectedSpeakerId || "";
    if (typeof (el as any).setSinkId === "function") {
      (el as any).setSinkId(speakerId).catch(() => {});
    }
  }, [voiceSettings?.selectedSpeakerId, pendingVoice?.id]);

  const startRecording = async () => {
    if (isRecording || mediaRecorderRef.current) return;
    const sessionId = ++recordingSessionRef.current;
    recordingCancelledRef.current = false;
    try {
      const selectedMicId = voiceSettings?.selectedMicrophoneId;
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (!isMountedRef.current || recordingCancelledRef.current || sessionId !== recordingSessionRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      recordingStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      const targetChannelId = channelId;

      recordingTimeRef.current = 0;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (recordingStreamRef.current === stream) {
          recordingStreamRef.current = null;
        }
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }
        if (recordingCancelledRef.current || !isMountedRef.current) {
          recordingCancelledRef.current = false;
          return;
        }
        const blobType = recorder.mimeType || "audio/webm";
        const audioBlob = new Blob(chunks, { type: blobType });
        if (audioBlob.size === 0) return;

        const voiceFile = new File(
          [audioBlob],
          `voice-message-${Date.now()}.webm`,
          { type: blobType }
        );
        const url = URL.createObjectURL(audioBlob);
        setVoiceDraft(
          targetChannelId,
          {
            id: `voice-${Date.now()}`,
            file: voiceFile,
            url,
            duration: Math.max(1, recordingTimeRef.current),
          },
          true
        );
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setMediaRecorder(recorder);
      setIsRecording(true);
      setRecordingTime(0);
      recordingIntervalRef.current = setInterval(() => {
        recordingTimeRef.current += 1;
        setRecordingTime(recordingTimeRef.current);
      }, 1000);
    } catch (err) {
      console.error("Error accessing microphone:", err);
      addNotification(t("errors.micAccessDenied"), "error");
    }
  };

  const stopRecording = () => {
    const rec = mediaRecorderRef.current || mediaRecorder;
    if (rec && isRecording) {
      recordingCancelledRef.current = false;
      if (rec.state !== "inactive") {
        rec.stop();
      }
      setIsRecording(false);
      setMediaRecorder(null);
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
        recordingIntervalRef.current = null;
      }
    }
  };

  const cancelRecording = () => {
    recordingCancelledRef.current = true;
    setIsRecording(false);
    setMediaRecorder(null);
    cleanupRecordingHardware();
  };

  const toggleVoicePreviewPlay = () => {
    const audio = voicePreviewAudioRef.current;
    if (!audio) return;
    if (isVoicePlaying) {
      audio.pause();
    } else {
      audio.play().catch((err) => {
        console.error("Voice preview playback error:", err);
      });
    }
  };

  const handleSeekVoicePreview = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = voicePreviewAudioRef.current;
    const total = voiceDuration || pendingVoice?.duration || 0;
    if (!audio || !total) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * total;
    setVoiceCurrentTime(ratio * total);
  };

  const discardPendingVoice = () => {
    if (voicePreviewAudioRef.current) {
      voicePreviewAudioRef.current.pause();
    }
    setIsVoicePlaying(false);
    setVoiceDraft(channelId, null, true);
  };

  const sendPendingVoice = async () => {
    if (!pendingVoice) return;
    if (voicePreviewAudioRef.current) {
      voicePreviewAudioRef.current.pause();
    }
    setIsVoicePlaying(false);
    const voiceSnapshot = pendingVoice;
    // Transfer URL ownership to optimistic item without revoking here
    setVoiceDraft(channelId, null, false);
    await sendPayload("", voiceSnapshot.file, null, "voice", undefined, [
      voiceSnapshot.url,
    ]);
  };

  useEffect(() => {
    if (replyingTo && inputRef.current) {
      inputRef.current.focus();
    }
  }, [replyingTo]);

  useEffect(() => {
    const handleFocusInput = () => {
      if (!isRecording && !pendingVoice) {
        requestAnimationFrame(() => {
          inputRef.current?.focus();
        });
      }
    };
    window.addEventListener("drocsid:focus-message-input", handleFocusInput);
    return () => {
      window.removeEventListener("drocsid:focus-message-input", handleFocusInput);
    };
  }, [isRecording, pendingVoice]);

  useEffect(() => {
    setContent(useAppStore.getState().drafts[channelId] || "");
    setAutocomplete(null);
    setAutocompleteIndex(0);
    setSelectionRange(null);
  }, [channelId]);

  React.useLayoutEffect(() => {
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
      inputRef.current.style.height = `${Math.min(
        inputRef.current.scrollHeight,
        120
      )}px`;
    }
  }, [content, channelId]);

  // Fetch members + roles (for colored @mentions and avatars) & fallback channels
  useEffect(() => {
    if (!user) return;
    let active = true;

    const fetchMentionData = async () => {
      try {
        let memberIds: string[] = [];
        const roleInfoByUserId = new Map<
          string,
          { color: string; roleName: string }
        >();

        if (serverId && !isDM) {
          const [
            { data: members },
            { data: rolesData },
            { data: serverRow },
          ] = await Promise.all([
            supabase
              .from("server_members")
              .select("user_id, roles")
              .eq("server_id", serverId),
            supabase
              .from("roles")
              .select("id, name, color, order, permissions")
              .eq("server_id", serverId)
              .order("order", { ascending: true }),
            supabase
              .from("servers")
              .select("owner_id")
              .eq("id", serverId)
              .maybeSingle(),
          ]);

          memberIds = (members ?? [])
            .map((m: any) => m.user_id)
            .filter(Boolean);

          const sortedRoles = (rolesData ?? []).slice().sort((a: any, b: any) => {
            return (a.order || 0) - (b.order || 0);
          });

          for (const member of members ?? []) {
            if (!Array.isArray(member.roles) || member.roles.length === 0)
              continue;
            for (const role of sortedRoles) {
              if (member.roles.includes(role.id)) {
                if (role.color && role.color !== "#99aab5") {
                  roleInfoByUserId.set(member.user_id, {
                    color: role.color,
                    roleName: role.name,
                  });
                  break;
                }
              }
            }
          }

          // Fallback fetch channels if ChannelList hasn't cached them yet
          if (!useAppStore.getState().serverChannels[serverId]) {
            const { data: channelsData } = await supabase
              .from("channels")
              .select("*")
              .eq("server_id", serverId)
              .order("order", { ascending: true });

            if (active && channelsData) {
              const myMember = (members ?? []).find(
                (m: any) => m.user_id === user.id
              );
              const isOwner = serverRow?.owner_id === user.id;
              const visible = channelsData.filter((c: any) => {
                if (isOwner) return true;
                const isRestricted = sortedRoles.some((r: any) =>
                  r.permissions?.includes(`RESTRICT_CHANNEL_${c.id}`)
                );
                let isAdmin = false;
                let isDenied = false;
                let isAllowed = false;
                if (myMember && Array.isArray(myMember.roles)) {
                  if (myMember.roles.includes("owner")) return true;
                  const userRoles = sortedRoles.filter((r: any) =>
                    myMember.roles.includes(r.id)
                  );
                  for (const role of userRoles) {
                    if (role.permissions?.includes("ADMINISTRATOR"))
                      isAdmin = true;
                    if (role.permissions?.includes(`DENY_CHANNEL_${c.id}`))
                      isDenied = true;
                    if (role.permissions?.includes(`ALLOW_CHANNEL_${c.id}`))
                      isAllowed = true;
                  }
                }
                if (isAdmin || isAllowed) return true;
                if (isRestricted || isDenied) return false;
                return true;
              });
              setFallbackChannels(visible);
              setServerChannels(serverId, visible);
            }
          }
        } else {
          const { data: dms } = await supabase
            .from("dms")
            .select("participants")
            .contains("participants", [user.id]);
          const set = new Set<string>();
          (dms ?? []).forEach((dm: any) =>
            dm.participants?.forEach((p: string) => {
              if (p !== user.id) set.add(p);
            })
          );
          memberIds = Array.from(set);
        }

        if (memberIds.length === 0) {
          if (active) setUsers([]);
          return;
        }

        const { data } = await supabase
          .from("profiles")
          .select("id, username, display_name, avatar_url, status")
          .in("id", memberIds);

        if (active && data) {
          setUsers(
            data.map((u: any) => {
              const roleInfo = roleInfoByUserId.get(u.id);
              return {
                ...u,
                roleColor: roleInfo?.color || null,
                roleName: roleInfo?.roleName || null,
              };
            })
          );
        }
      } catch (err) {
        console.error("[MessageInput] fetchUsers error:", err);
      }
    };

    fetchMentionData();
    return () => {
      active = false;
    };
  }, [serverId, isDM, user, setServerChannels]);

  useEffect(() => {
    if (serverId && !isDM) {
      const fetchEmojis = async () => {
        const { data } = await supabase
          .from("servers")
          .select("custom_emojis")
          .eq("id", serverId)
          .maybeSingle();
        if (data && data.custom_emojis) {
          setServerEmojis(data.custom_emojis);
        } else {
          setServerEmojis([]);
        }
      };
      fetchEmojis();

      const chanName = `server_emojis_${serverId}`;
      supabase.getChannels().forEach((c) => {
        if (c.topic === `realtime:${chanName}`) supabase.removeChannel(c);
      });
      const channel = supabase
        .channel(chanName)
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "servers",
            filter: `id=eq.${serverId}`,
          },
          (payload) => {
            if (payload.new && payload.new.custom_emojis) {
              setServerEmojis(payload.new.custom_emojis);
            }
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    } else {
      setServerEmojis([]);
    }
  }, [serverId, isDM]);

  const mentionSuggestions = useMemo(() => {
    if (autocomplete?.type !== "mention") return [];
    const q = autocomplete.query.toLowerCase();
    const list = !isDM
      ? [{ username: "everyone", id: "everyone", isEveryone: true }, ...users]
      : users;

    return list
      .filter((u) => {
        const name = (u.username || "").toLowerCase();
        const display = (u.display_name || "").toLowerCase();
        return name.includes(q) || display.includes(q);
      })
      .sort((a, b) => {
        if (a.isEveryone) return -1;
        if (b.isEveryone) return 1;
        const aName = (a.username || a.display_name || "").toLowerCase();
        const bName = (b.username || b.display_name || "").toLowerCase();
        const aStarts = aName.startsWith(q) ? 0 : 1;
        const bStarts = bName.startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return aName.localeCompare(bName);
      })
      .slice(0, 20);
  }, [autocomplete, users, isDM]);

  const channelSuggestions = useMemo(() => {
    if (autocomplete?.type !== "channel" || isDM) return [];
    const q = autocomplete.query.toLowerCase();
    return (serverChannels || [])
      .filter(
        (c: any) =>
          c?.id &&
          c?.name &&
          c.type !== "CATEGORY" &&
          c.name.toLowerCase().includes(q)
      )
      .sort((a: any, b: any) => {
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return (a.order || 0) - (b.order || 0);
      })
      .slice(0, 15);
  }, [autocomplete, serverChannels, isDM]);

  const emojiSuggestions = useMemo<EmojiSuggestionItem[]>(() => {
    if (autocomplete?.type !== "emoji") return [];
    const q = autocomplete.query.toLowerCase();

    const customMatches: EmojiSuggestionItem[] = serverEmojis
      .filter((e) => e.name.toLowerCase().includes(q))
      .slice(0, 8)
      .map((e) => ({
        id: `custom-${e.name}`,
        shortcode: e.name,
        label: t("messageInput.serverEmoji", "Emoji du serveur"),
        url: e.url,
        isCustom: true,
      }));

    const stdMatches: EmojiSuggestionItem[] = filterStandardEmojis(
      standardEmojis,
      q,
      14
    ).map((e) => ({
      id: `std-${e.shortcode}-${e.emoji}`,
      shortcode: e.shortcode,
      label: e.label,
      emoji: e.emoji,
      isCustom: false,
    }));

    return [...customMatches, ...stdMatches].slice(0, 14);
  }, [autocomplete, serverEmojis, standardEmojis, t]);

  const slashCommands = useMemo<SlashCommandItem[]>(
    () => [
      {
        id: "sondage",
        command: "/sondage",
        description: t(
          "messageInput.slashCommands.sondage",
          "Créer un sondage interactif"
        ),
        icon: "poll",
      },
      {
        id: "spoiler",
        command: "/spoiler",
        usage: t("messageInput.slashCommands.spoilerUsage", "[texte]"),
        description: t(
          "messageInput.slashCommands.spoiler",
          "Masquer un texte derrière un spoiler ||...||"
        ),
        icon: "spoiler",
      },
      {
        id: "shrug",
        command: "/shrug",
        usage: t("messageInput.slashCommands.shrugUsage", "[message]"),
        description: t(
          "messageInput.slashCommands.shrug",
          "Insérer ¯\\_(ツ)_/¯ dans le message"
        ),
        icon: "shrug",
      },
      {
        id: "statut",
        command: "/statut",
        usage: t("messageInput.slashCommands.statutUsage", "[statut]"),
        description: t(
          "messageInput.slashCommands.statut",
          "Définir votre statut personnalisé (25 car. max)"
        ),
        icon: "status",
      },
      {
        id: "clear",
        command: "/clear",
        description: t(
          "messageInput.slashCommands.clear",
          "Effacer le brouillon, la réponse et les fichiers joints"
        ),
        icon: "clear",
      },
    ],
    [t]
  );

  const slashSuggestions = useMemo(() => {
    if (autocomplete?.type !== "slash") return [];
    const q = autocomplete.query.toLowerCase().trim();
    if (!q) return slashCommands;
    return slashCommands.filter(
      (cmd) =>
        cmd.id.includes(q) ||
        cmd.command.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q)
    );
  }, [autocomplete, slashCommands]);

  const activeSuggestionsCount =
    autocomplete?.type === "slash"
      ? slashSuggestions.length
      : autocomplete?.type === "mention"
      ? mentionSuggestions.length
      : autocomplete?.type === "channel"
      ? channelSuggestions.length
      : autocomplete?.type === "emoji"
      ? emojiSuggestions.length
      : 0;

  useEffect(() => {
    if (activeOptionRef.current) {
      activeOptionRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [autocompleteIndex, autocomplete?.type]);

  useEscapeKey(showAddMenu, () => setShowAddMenu(false), 40);
  useEscapeKey(showEmojiPicker, () => setShowEmojiPicker(false), 40);
  useEscapeKey(
    autocomplete !== null && activeSuggestionsCount > 0,
    () => setAutocomplete(null),
    35
  );

  const detectAutocomplete = (
    text: string,
    cursorPosition: number
  ): AutocompleteTrigger | null => {
    const textBeforeCursor = text.slice(0, cursorPosition);

    const slashMatch = textBeforeCursor.match(/^\/([^\s]*)$/);
    if (slashMatch) {
      return {
        type: "slash",
        query: slashMatch[1],
        replaceStart: 0,
      };
    }

    const mentionMatch = textBeforeCursor.match(/(?:^|\s)@([^"'\s]*)$/);
    if (mentionMatch) {
      return {
        type: "mention",
        query: mentionMatch[1],
        replaceStart: cursorPosition - mentionMatch[1].length - 1,
      };
    }

    if (!isDM && serverId) {
      const channelMatch = textBeforeCursor.match(/(?:^|\s)#([^\s]*)$/);
      if (channelMatch) {
        return {
          type: "channel",
          query: channelMatch[1],
          replaceStart: cursorPosition - channelMatch[1].length - 1,
        };
      }
    }

    const emojiMatch = textBeforeCursor.match(/(?:^|\s):([a-zA-Z0-9_+-]{2,32})$/);
    if (emojiMatch) {
      return {
        type: "emoji",
        query: emojiMatch[1],
        replaceStart: cursorPosition - emojiMatch[1].length - 1,
      };
    }

    return null;
  };

  const updateCustomStatusFromCommand = async (rawStatus: string) => {
    if (!user) return;
    const trimmed = rawStatus.trim().slice(0, MAX_CUSTOM_STATUS_LENGTH);
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ custom_status: trimmed || null })
        .eq("id", user.id);
      if (error) throw error;

      const updatedProfile = {
        ...(currentUserProfile || {}),
        id: user.id,
        custom_status: trimmed || null,
      };
      setCurrentUserProfile(updatedProfile);
      setGlobalProfile(updatedProfile);
      addNotification(
        trimmed
          ? t("messageInput.slashCommands.statusUpdated", {
              status: trimmed,
              defaultValue: 'Statut mis à jour : "{{status}}"',
            })
          : t("messageInput.slashCommands.statusCleared", "Statut personnalisé effacé"),
        "success"
      );
    } catch (err) {
      console.error("Failed to update custom status:", err);
      addNotification(
        t("errors.generic", "Une erreur est survenue"),
        "error"
      );
    }
  };

  const resetComposerDraft = (clearAttachments = false) => {
    setDraft(channelId, "");
    setContent("");
    setAutocomplete(null);
    setAutocompleteIndex(0);
    setSelectionRange(null);
    if (inputRef.current) inputRef.current.style.height = "auto";
    if (clearAttachments) {
      clearFileDrafts(channelId, true);
      if (onCancelReply) onCancelReply();
    }
  };

  const executeSlashCommand = async (
    cmdId: SlashCommandItem["id"],
    rawArg = "",
    fromSubmit = false
  ): Promise<boolean> => {
    const arg = rawArg.trim();

    if (cmdId === "sondage") {
      resetComposerDraft(false);
      setIsPollModalOpen(true);
      return true;
    }

    if (cmdId === "clear") {
      resetComposerDraft(true);
      return true;
    }

    if (cmdId === "shrug") {
      const shrugStr = "¯\\_(ツ)_/¯";
      if (fromSubmit) {
        const textToSend = arg ? `${arg} ${shrugStr}` : shrugStr;
        const stagedSnapshot = [...pendingFiles];
        const stagedFiles = stagedSnapshot.map((item) => item.file);
        const stagedPreviews = stagedSnapshot.map((item) => item.previewUrl);
        await sendPayload(
          textToSend,
          stagedFiles.length > 0 ? stagedFiles : null,
          null,
          undefined,
          undefined,
          stagedPreviews
        );
      } else {
        const nextContent = shrugStr;
        setContent(nextContent);
        setDraft(channelId, nextContent);
        setAutocomplete(null);
        setAutocompleteIndex(0);
        setTimeout(() => {
          if (inputRef.current) {
            inputRef.current.focus();
            inputRef.current.setSelectionRange(nextContent.length, nextContent.length);
          }
        }, 0);
      }
      return true;
    }

    if (cmdId === "spoiler") {
      if (arg && fromSubmit) {
        const spoilerText = `||${arg}||`;
        const stagedSnapshot = [...pendingFiles];
        const stagedFiles = stagedSnapshot.map((item) => item.file);
        const stagedPreviews = stagedSnapshot.map((item) => item.previewUrl);
        await sendPayload(
          spoilerText,
          stagedFiles.length > 0 ? stagedFiles : null,
          null,
          undefined,
          undefined,
          stagedPreviews
        );
      } else if (arg) {
        const spoilerText = `||${arg}||`;
        setContent(spoilerText);
        setDraft(channelId, spoilerText);
        setAutocomplete(null);
        setTimeout(() => {
          if (inputRef.current) {
            inputRef.current.focus();
            inputRef.current.setSelectionRange(spoilerText.length, spoilerText.length);
          }
        }, 0);
      } else {
        const placeholder = "spoiler";
        const nextContent = `||${placeholder}||`;
        setContent(nextContent);
        setDraft(channelId, nextContent);
        setAutocomplete(null);
        setAutocompleteIndex(0);
        setTimeout(() => {
          if (inputRef.current) {
            inputRef.current.focus();
            inputRef.current.setSelectionRange(2, 2 + placeholder.length);
          }
        }, 0);
      }
      return true;
    }

    if (cmdId === "statut") {
      resetComposerDraft(false);
      if (arg) {
        await updateCustomStatusFromCommand(arg);
      } else {
        setPromptConfig({
          isOpen: true,
          title: t("messageInput.slashCommands.statusModalTitle", "Statut personnalisé"),
          label: t(
            "messageInput.slashCommands.statusModalLabel",
            "Nouveau statut (laisser vide pour effacer)"
          ),
          placeholder: t(
            "modals.userProfile.customStatusPlaceholder",
            "Définir un statut..."
          ),
          defaultValue: currentUserProfile?.custom_status || "",
          submitText: t("common.save", "Enregistrer"),
          maxLength: MAX_CUSTOM_STATUS_LENGTH,
          allowEmpty: true,
          onSubmit: (val) => {
            void updateCustomStatusFromCommand(val);
          },
        });
      }
      return true;
    }

    return false;
  };

  const replaceAutocompleteRange = (insertedText: string) => {
    if (!inputRef.current || !autocomplete) return;
    const cursorPosition = inputRef.current.selectionStart || 0;
    const start = autocomplete.replaceStart;
    const textAfterCursor = content.slice(cursorPosition);
    const nextContent =
      content.slice(0, start) + insertedText + textAfterCursor;

    setContent(nextContent);
    setDraft(channelId, nextContent);
    setAutocomplete(null);
    setAutocompleteIndex(0);

    const nextCursor = start + insertedText.length;
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.selectionStart = nextCursor;
        inputRef.current.selectionEnd = nextCursor;
        inputRef.current.focus();
      }
    }, 0);
  };

  const insertMention = (username: string) => {
    const mentionText = /^[a-zA-Z0-9_.\-]+$/.test(username)
      ? `@${username} `
      : `@"${username}" `;
    replaceAutocompleteRange(mentionText);
  };

  const insertChannel = (channelName: string) => {
    replaceAutocompleteRange(`#${channelName} `);
  };

  const insertAutocompleteEmoji = (item: {
    shortcode: string;
    emoji?: string;
    url?: string;
    isCustom: boolean;
  }) => {
    const text = item.isCustom
      ? `![custom_emoji:${item.shortcode}](${item.url}) `
      : `${item.emoji} `;
    replaceAutocompleteRange(text);
  };

  const applySelectionSuggestion = (idx: number) => {
    if (!autocomplete) return;
    if (autocomplete.type === "slash" && slashSuggestions[idx]) {
      void executeSlashCommand(slashSuggestions[idx].id, "", false);
    } else if (autocomplete.type === "mention" && mentionSuggestions[idx]) {
      insertMention(mentionSuggestions[idx].username);
    } else if (autocomplete.type === "channel" && channelSuggestions[idx]) {
      insertChannel(channelSuggestions[idx].name);
    } else if (autocomplete.type === "emoji" && emojiSuggestions[idx]) {
      insertAutocompleteEmoji(emojiSuggestions[idx]);
    }
  };

  const syncSelectionState = () => {
    const el = inputRef.current;
    if (!el) {
      setSelectionRange(null);
      return;
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end > start) {
      setSelectionRange({ start, end });
    } else {
      setSelectionRange(null);
    }
  };

  const applyFormatting = (kind: MarkdownFormatKind) => {
    const el = inputRef.current;
    if (!el) return;

    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const result = applyMarkdownFormat(
      content,
      start,
      end,
      kind,
      MAX_MESSAGE_LENGTH
    );
    if (!result) return;

    setContent(result.nextContent);
    setDraft(channelId, result.nextContent);
    setAutocomplete(null);

    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(
          result.nextSelStart,
          result.nextSelEnd
        );
        setSelectionRange(
          result.nextSelEnd > result.nextSelStart
            ? { start: result.nextSelStart, end: result.nextSelEnd }
            : null
        );
      }
    });
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setContent(val);
    setDraft(channelId, val);

    const cursorPosition = e.target.selectionStart || 0;
    const trigger = detectAutocomplete(val, cursorPosition);
    setAutocomplete(trigger);
    setAutocompleteIndex(0);
    setSelectionRange(null);

    if (user) {
      socket.emit("typing", {
        channelId,
        userId: user.id,
        username: user.user_metadata?.username || "User",
        isTyping: !!val.trim(),
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (autocomplete && activeSuggestionsCount > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAutocompleteIndex((prev) => (prev + 1) % activeSuggestionsCount);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAutocompleteIndex(
          (prev) => (prev - 1 + activeSuggestionsCount) % activeSuggestionsCount
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applySelectionSuggestion(autocompleteIndex);
        return;
      }
    }

    // Formatting shortcuts: Ctrl/Cmd+B (Bold), Ctrl/Cmd+E (Code), Ctrl/Cmd+Shift+S (Spoiler)
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const lowerKey = e.key.toLowerCase();
      if (lowerKey === "b" && !e.shiftKey) {
        e.preventDefault();
        applyFormatting("bold");
        return;
      }
      if (lowerKey === "e" && !e.shiftKey) {
        e.preventDefault();
        applyFormatting("code");
        return;
      }
      if (lowerKey === "s" && e.shiftKey) {
        e.preventDefault();
        applyFormatting("spoiler");
        return;
      }
    }

    if (
      e.key === "ArrowUp" &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !content &&
      pendingFiles.length === 0 &&
      !pendingVoice &&
      !isRecording &&
      !showEmojiPicker &&
      !showGifPicker &&
      onEditLastMessage
    ) {
      e.preventDefault();
      onEditLastMessage();
      return;
    }

    if (e.key === "Enter" && e.shiftKey) {
      const el = inputRef.current;
      if (el) {
        const result = handleSmartListEnter(
          content,
          el.selectionStart ?? 0,
          el.selectionEnd ?? 0,
          MAX_MESSAGE_LENGTH
        );
        if (result) {
          e.preventDefault();
          setContent(result.nextContent);
          setDraft(channelId, result.nextContent);
          setAutocomplete(null);
          requestAnimationFrame(() => {
            if (inputRef.current) {
              inputRef.current.focus();
              inputRef.current.setSelectionRange(
                result.nextSelStart,
                result.nextSelEnd
              );
            }
          });
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const sendPayload = async (
    textToSend: string,
    fileOrFiles: File | File[] | null,
    gifUrl: string | null = null,
    forcedType?: string,
    pollData?: any,
    stagedPreviewUrls?: (string | null)[],
    stagedSpoilers?: boolean[]
  ) => {
    const filesToSend = Array.isArray(fileOrFiles)
      ? fileOrFiles
      : fileOrFiles
      ? [fileOrFiles]
      : [];

    if (
      (!textToSend.trim() &&
        filesToSend.length === 0 &&
        !gifUrl &&
        !pollData) ||
      !user
    )
      return;

    const oversized = filesToSend.find((f) => f.size > MAX_FILE_SIZE_BYTES);
    if (oversized) {
      addNotification(t("errors.fileTooLarge", { max: 20 }), "error");
      return;
    }

    const replySnapshot = replyingTo || null;

    // Immediately reset composer UI (transferring previewUrl ownership to the optimistic item)
    if (forcedType !== "voice") {
      setDraft(channelId, "");
      setContent("");
      setAutocomplete(null);
      setSelectionRange(null);
      if (inputRef.current) inputRef.current.style.height = "auto";
      if (replySnapshot && onCancelReply) onCancelReply();
    }
    if (!forcedType && filesToSend.length > 0) {
      // Clear fileDrafts WITHOUT revoking preview URLs, since sendMessageOptimistic now owns them
      clearFileDrafts(channelId, false);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }

    socket.emit("typing", {
      channelId,
      userId: user.id,
      username: user.user_metadata?.username || "User",
      isTyping: false,
    });

    setTimeout(() => {
      inputRef.current?.focus();
    }, 20);

    await sendMessageOptimistic({
      channelId,
      serverId,
      isDM,
      user,
      currentUserProfile,
      users,
      textToSend,
      files: filesToSend,
      previewUrls: stagedPreviewUrls,
      fileSpoilers: stagedSpoilers,
      gifUrl,
      forcedType,
      pollData,
      replyingTo: forcedType === "voice" ? null : replySnapshot,
      onConfirmed: onMessageSent,
      t,
    });
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      stageFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handleSubmit = async (e: any) => {
    e.preventDefault();
    if (autocomplete && activeSuggestionsCount > 0) {
      applySelectionSuggestion(autocompleteIndex);
      return;
    }

    const slashCmdMatch = content.trim().match(/^\/(sondage|poll|spoiler|shrug|statut|status|clear)(?:\s+([\s\S]*))?$/i);
    if (slashCmdMatch) {
      const rawCmd = slashCmdMatch[1].toLowerCase();
      const rawArgs = slashCmdMatch[2] || "";
      const mappedId: SlashCommandItem["id"] =
        rawCmd === "poll"
          ? "sondage"
          : rawCmd === "status"
          ? "statut"
          : (rawCmd as SlashCommandItem["id"]);
      const handled = await executeSlashCommand(mappedId, rawArgs, true);
      if (handled) return;
    }

    const stagedSnapshot = [...pendingFiles];
    const stagedFiles = stagedSnapshot.map((item) => item.file);
    const stagedPreviews = stagedSnapshot.map((item) => item.previewUrl);
    const stagedSpoilers = stagedSnapshot.map((item) => Boolean(item.spoiler));
    await sendPayload(
      content,
      stagedFiles.length > 0 ? stagedFiles : null,
      null,
      undefined,
      undefined,
      stagedPreviews,
      stagedSpoilers
    );
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const pastedFiles: File[] = [];
    let hasDirectory = false;

    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        const entry =
          typeof items[i].webkitGetAsEntry === "function"
            ? items[i].webkitGetAsEntry()
            : null;
        if (entry && (entry.isDirectory || !entry.isFile)) {
          hasDirectory = true;
          continue;
        }
        const file = items[i].getAsFile();
        if (file) {
          pastedFiles.push(file);
        }
      }
    }

    if (hasDirectory) {
      e.preventDefault();
      addNotification(
        t(
          "errors.directoryNotAllowed",
          "Les dossiers ne peuvent pas être envoyés. Veuillez sélectionner des fichiers."
        ),
        "error"
      );
    }

    if (pastedFiles.length > 0) {
      e.preventDefault();
      void stageFiles(pastedFiles);
      return;
    }

    const el = inputRef.current;
    if (el) {
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      if (end > start) {
        const pastedText = e.clipboardData?.getData("text/plain") || "";
        const result = wrapSelectionWithUrl(
          content,
          start,
          end,
          pastedText,
          MAX_MESSAGE_LENGTH
        );
        if (result) {
          e.preventDefault();
          setContent(result.nextContent);
          setDraft(channelId, result.nextContent);
          setAutocomplete(null);
          setSelectionRange(null);
          requestAnimationFrame(() => {
            if (inputRef.current) {
              inputRef.current.focus();
              inputRef.current.setSelectionRange(
                result.nextSelStart,
                result.nextSelEnd
              );
            }
          });
        }
      }
    }
  };

  const handleEmojiClick = (emojiData: any) => {
    let emojiText = emojiData.emoji;
    if (emojiData.isCustom) {
      emojiText = `![custom_emoji:${emojiData.names[0]}](${emojiData.imageUrl}) `;
    }

    const el = inputRef.current;
    const start = el ? el.selectionStart ?? content.length : content.length;
    const end = el ? el.selectionEnd ?? content.length : content.length;
    const newContent =
      content.slice(0, start) + emojiText + content.slice(end);
    setContent(newContent);
    setDraft(channelId, newContent);
    setShowEmojiPicker(false);
    setTimeout(() => {
      if (inputRef.current) {
        const pos = start + emojiText.length;
        inputRef.current.focus();
        inputRef.current.setSelectionRange(pos, pos);
      }
    }, 0);
  };

  const handleGifClick = () => {
    setShowGifPicker(!showGifPicker);
  };

  const handleGifSelect = async (url: string) => {
    setShowGifPicker(false);
    await sendPayload(content, null, url);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);

    const items = e.dataTransfer.items;
    if (items && items.length > 0) {
      const droppedFiles: File[] = [];
      let hasDirectory = false;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== "file") continue;

        const entry =
          typeof item.webkitGetAsEntry === "function"
            ? item.webkitGetAsEntry()
            : null;
        if (entry && (entry.isDirectory || !entry.isFile)) {
          hasDirectory = true;
          continue;
        }

        const file = item.getAsFile();
        if (file) {
          droppedFiles.push(file);
        }
      }

      if (hasDirectory) {
        addNotification(
          t(
            "errors.directoryNotAllowed",
            "Les dossiers ne peuvent pas être envoyés. Veuillez sélectionner des fichiers."
          ),
          "error"
        );
      }

      if (droppedFiles.length > 0) {
        void stageFiles(droppedFiles);
      }
      return;
    }

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      void stageFiles(files);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  };

  const totalVoiceDuration = voiceDuration || pendingVoice?.duration || 0;
  const voiceProgressPct =
    totalVoiceDuration > 0
      ? Math.min(100, (voiceCurrentTime / totalVoiceDuration) * 100)
      : 0;

  const showSelectionToolbar =
    !!selectionRange &&
    selectionRange.end > selectionRange.start &&
    !isRecording &&
    !pendingVoice &&
    (!autocomplete || activeSuggestionsCount === 0);

  const replyAuthorName =
    replyingTo?.author_name || t("chatArea.unknownUser", "Utilisateur");

  const replyPreviewText = useMemo(() => {
    if (!replyingTo) return "";
    if (typeof replyingTo.content === "string" && replyingTo.content.trim()) {
      return replyingTo.content.trim();
    }
    const atts = Array.isArray(replyingTo.attachments) ? replyingTo.attachments : [];
    if (atts.length > 0) {
      const first = atts[0];
      const attType = (first?.type || "").toLowerCase();
      if (attType === "poll") return `[${t("messageInput.pollAttachment", "Sondage")}]`;
      if (attType === "voice" || attType.startsWith("audio/")) {
        return `[${t("messageInput.voiceAttachment", "Message vocal")}]`;
      }
      if (attType === "image" || attType.startsWith("image/")) {
        return `[${t("messageInput.imageAttachment", "Image")}]`;
      }
      return first?.name
        ? `[${first.name}]`
        : `[${t("chatArea.attachedFile", "Fichier joint")}]`;
    }
    return "";
  }, [replyingTo, t]);

  return (
    <div
      className="px-4 pt-1 pb-4 pb-safe shrink-0 flex flex-col gap-2 relative"
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
    >
      {isDragging && (
        <div className="absolute inset-2 -top-4 rounded-xl border-2 border-dashed border-indigo-500 bg-indigo-500/10 z-50 flex items-center justify-center backdrop-blur-sm pointer-events-none transition-all">
          <div className="bg-indigo-500/90 text-white px-6 py-3 justify-center rounded-full font-medium shadow-lg flex items-center gap-2">
            <PlusCircle className="w-5 h-5" />
            {t("messageInput.dropFiles", "Déposer les fichiers pour les joindre")}
          </div>
        </div>
      )}

      {/* Autocomplete Popover: /slash / @mention / #salon / :emoji: */}
      {autocomplete && activeSuggestionsCount > 0 && (
        <div className="absolute bottom-full left-4 mb-2 w-80 max-w-[calc(100%-2rem)] bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl overflow-hidden z-50">
          <div className="px-3 py-2 text-[11px] font-semibold text-zinc-400 uppercase tracking-wider border-b border-zinc-700 flex items-center justify-between">
            <span>
              {autocomplete.type === "slash"
                ? t("messageInput.slashTitle", "Commandes slash")
                : autocomplete.type === "mention"
                ? t("messageInput.mentionsTitle", "Mentions")
                : autocomplete.type === "channel"
                ? t("messageInput.channelsTitle", "Salons")
                : t("messageInput.emojisTitle", "Émojis")}
            </span>
            <span className="text-[10px] font-normal text-zinc-500 normal-case">
              Tab / Entrée
            </span>
          </div>

          <div className="max-h-56 overflow-y-auto custom-scrollbar py-1">
            {autocomplete.type === "slash" &&
              slashSuggestions.map((cmd, idx) => {
                const isSelected = idx === autocompleteIndex;
                return (
                  <div
                    key={cmd.id}
                    ref={isSelected ? activeOptionRef : null}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      void executeSlashCommand(cmd.id, "", false);
                    }}
                    className={`px-3 py-2 flex items-start gap-2.5 cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-indigo-500/20 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-700/50"
                    }`}
                  >
                    <div className="w-7 h-7 rounded-md bg-zinc-900/90 border border-zinc-700/80 flex items-center justify-center shrink-0 text-indigo-400 mt-0.5">
                      {cmd.icon === "poll" ? (
                        <BarChart3 className="w-3.5 h-3.5" />
                      ) : cmd.icon === "spoiler" ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : cmd.icon === "shrug" ? (
                        <SmilePlus className="w-3.5 h-3.5" />
                      ) : cmd.icon === "status" ? (
                        <Sparkles className="w-3.5 h-3.5" />
                      ) : (
                        <Eraser className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-zinc-100 font-mono">
                          {cmd.command}
                        </span>
                        {cmd.usage && (
                          <span className="text-[11px] font-mono text-zinc-400">
                            {cmd.usage}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-400 truncate">
                        {cmd.description}
                      </div>
                    </div>
                  </div>
                );
              })}

            {autocomplete.type === "mention" &&
              mentionSuggestions.map((u: any, idx: number) => {
                const isSelected = idx === autocompleteIndex;
                const displayName = u.display_name || u.username;
                return (
                  <div
                    key={u.id}
                    ref={isSelected ? activeOptionRef : null}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertMention(u.username);
                    }}
                    className={`px-3 py-1.5 flex items-center gap-2.5 cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-indigo-500/20 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-700/50"
                    }`}
                  >
                    {u.isEveryone ? (
                      <div className="w-6 h-6 rounded-full bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center shrink-0 text-indigo-400">
                        <AtSign className="w-3.5 h-3.5" />
                      </div>
                    ) : (
                      <UserAvatar user={u} size="sm" showStatus={false} />
                    )}
                    <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div
                          className="text-sm font-medium truncate"
                          style={
                            u.roleColor ? { color: u.roleColor } : undefined
                          }
                        >
                          {u.isEveryone ? "@everyone" : displayName}
                        </div>
                        {!u.isEveryone &&
                          u.display_name &&
                          u.display_name !== u.username && (
                            <div className="text-[11px] text-zinc-400 truncate">
                              @{u.username}
                            </div>
                          )}
                      </div>
                      {u.isEveryone ? (
                        <span className="text-[11px] text-zinc-400 shrink-0">
                          Tout le monde
                        </span>
                      ) : u.roleName ? (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900/70 border border-zinc-700/80 shrink-0 truncate max-w-[90px]"
                          style={
                            u.roleColor ? { color: u.roleColor } : undefined
                          }
                        >
                          {u.roleName}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}

            {autocomplete.type === "channel" &&
              channelSuggestions.map((ch: any, idx: number) => {
                const isSelected = idx === autocompleteIndex;
                return (
                  <div
                    key={ch.id}
                    ref={isSelected ? activeOptionRef : null}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertChannel(ch.name);
                    }}
                    className={`px-3 py-1.5 flex items-center gap-2.5 cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-indigo-500/20 text-indigo-200"
                        : "text-zinc-300 hover:bg-zinc-700/50"
                    }`}
                  >
                    {ch.type === "VOICE" ? (
                      <Volume2 className="w-4 h-4 text-zinc-400 shrink-0" />
                    ) : (
                      <Hash className="w-4 h-4 text-zinc-400 shrink-0" />
                    )}
                    <span className="text-sm font-medium truncate flex-1">
                      {ch.name}
                    </span>
                    <span className="text-[10px] text-zinc-500 uppercase shrink-0">
                      {ch.type === "VOICE"
                        ? t("messageInput.channelTypeVoice", "Vocal")
                        : t("messageInput.channelTypeText", "Texte")}
                    </span>
                  </div>
                );
              })}

            {autocomplete.type === "emoji" &&
              emojiSuggestions.map((em, idx: number) => {
                const isSelected = idx === autocompleteIndex;
                return (
                  <div
                    key={em.id}
                    ref={isSelected ? activeOptionRef : null}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertAutocompleteEmoji(em);
                    }}
                    className={`px-3 py-1.5 flex items-center gap-2.5 cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-indigo-500/20 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-700/50"
                    }`}
                  >
                    {em.isCustom ? (
                      <img
                        src={em.url}
                        alt={em.shortcode}
                        className="w-5 h-5 object-contain shrink-0"
                      />
                    ) : (
                      <span className="text-lg leading-none w-5 text-center shrink-0">
                        {em.emoji}
                      </span>
                    )}
                    <span className="text-sm font-medium text-zinc-200 truncate">
                      :{em.shortcode}:
                    </span>
                    <span className="text-[11px] text-zinc-500 truncate ml-auto max-w-[110px]">
                      {em.label}
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Floating selection formatting toolbar */}
      {showSelectionToolbar && (
        <div className="absolute bottom-full left-4 mb-1.5 z-40 flex items-center gap-1 bg-zinc-800 border border-zinc-700 rounded-lg px-1.5 py-1 shadow-xl">
          <Tooltip content={t("messageInput.formatBoldLabel", "Gras")} shortcut="Ctrl+B" side="top">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormatting("bold")}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white transition-colors"
            >
              <Bold className="w-3.5 h-3.5" />
              <span>{t("messageInput.boldLabel", "Gras")}</span>
            </button>
          </Tooltip>
          <div className="w-px h-4 bg-zinc-700" />
          <Tooltip content={t("messageInput.formatCodeLabel", "Code")} shortcut="Ctrl+E" side="top">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormatting("code")}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white transition-colors"
            >
              <Code className="w-3.5 h-3.5" />
              <span>{t("messageInput.codeLabel", "Code")}</span>
            </button>
          </Tooltip>
          <div className="w-px h-4 bg-zinc-700" />
          <Tooltip content={t("messageInput.formatSpoilerLabel", "Spoiler ||...||")} shortcut="Ctrl+Maj+S" side="top">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormatting("spoiler")}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white transition-colors"
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>{t("messageInput.spoilerLabel", "Spoiler")}</span>
            </button>
          </Tooltip>
          <div className="w-px h-4 bg-zinc-700" />
          <Tooltip content={t("messageInput.bulletListLabel", "Liste à puces")} side="top">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyFormatting("bulletList")}
              className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white transition-colors"
            >
              <List className="w-3.5 h-3.5" />
              <span>{t("messageInput.listShortLabel", "Liste")}</span>
            </button>
          </Tooltip>
        </div>
      )}

      {replyingTo && (
        <div className="flex items-center justify-between gap-2 bg-zinc-900/75 border border-zinc-700/70 border-l-4 border-l-indigo-500 px-3 py-1.5 rounded-lg text-xs shadow-sm">
          <Tooltip content={t("messageInput.jumpToReplied", "Aller au message cité")} disabled={!onJumpToMessage || !replyingTo?.id} side="top">
            <button
              type="button"
              onClick={() => {
                if (replyingTo?.id && onJumpToMessage) {
                  onJumpToMessage(replyingTo.id);
                }
              }}
              disabled={!onJumpToMessage || !replyingTo?.id}
              className={`flex-1 min-w-0 flex items-center gap-2 text-left rounded px-1 py-0.5 transition-colors ${
                onJumpToMessage && replyingTo?.id
                  ? "hover:bg-zinc-800/80 cursor-pointer"
                  : "cursor-default"
              }`}
            >
              <CornerDownRight className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="font-semibold text-zinc-200 shrink-0">
                {t("messageInput.replyingToPrefix", {
                  username: replyAuthorName,
                  defaultValue: "En réponse à @{{username}}",
                })}
              </span>
              {replyPreviewText && (
                <span className="text-zinc-400 truncate flex items-center gap-1 min-w-0">
                  {!replyingTo.content?.trim() && (
                    <Paperclip className="w-3 h-3 shrink-0 text-zinc-500" />
                  )}
                  <span className="truncate">{replyPreviewText}</span>
                </span>
              )}
            </button>
          </Tooltip>
          <Tooltip content={t("messageInput.cancelReply", "Annuler la réponse")} side="top">
            <button
              type="button"
              onClick={onCancelReply}
              className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/60 transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        </div>
      )}

      {pendingFiles.length > 0 && (
        <div className="bg-zinc-800/90 border border-zinc-700/80 rounded-lg p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-zinc-300 font-medium flex-wrap">
              <span>
                {t("messageInput.attachedFilesCount", {
                  count: pendingFiles.length,
                  defaultValue:
                    pendingFiles.length > 1
                      ? `${pendingFiles.length} fichiers joints`
                      : "1 fichier joint",
                })}
              </span>
              <span className="text-zinc-500">
                ({pendingFiles.length}/{MAX_PENDING_FILES})
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {pendingFiles.length < MAX_PENDING_FILES && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-700/70 hover:bg-zinc-700 text-zinc-200 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t("messageInput.addMoreFiles", "Ajouter")}</span>
                </button>
              )}
              <button
                type="button"
                onClick={clearPendingFiles}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t("messageInput.clearAllFiles", "Tout retirer")}</span>
              </button>
            </div>
          </div>

          <div className="flex items-stretch gap-2.5 overflow-x-auto custom-scrollbar pt-2 px-2 pb-1">
            {pendingFiles.map((item) => (
              <div
                key={item.id}
                className={`relative shrink-0 w-36 bg-zinc-900/90 border rounded-lg p-2 flex flex-col gap-1.5 transition-colors ${
                  item.spoiler
                    ? "border-indigo-500/70 ring-1 ring-indigo-500/20"
                    : "border-zinc-700/80"
                }`}
              >
                <Tooltip
                  content={
                    item.spoiler
                      ? t("messageInput.unmarkSpoiler", "Retirer le spoiler")
                      : t("messageInput.markAsSpoiler", "Marquer comme spoiler")
                  }
                  side="top"
                >
                  <button
                    type="button"
                    onClick={() => toggleFileSpoiler(item.id)}
                    aria-label={
                      item.spoiler
                        ? t("messageInput.unmarkSpoiler", "Retirer le spoiler")
                        : t("messageInput.markAsSpoiler", "Marquer comme spoiler")
                    }
                    className={`absolute -top-1.5 -left-1.5 z-10 w-5 h-5 rounded-full border flex items-center justify-center shadow transition-colors ${
                      item.spoiler
                        ? "bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-400"
                        : "bg-zinc-800 hover:bg-indigo-500 text-zinc-300 hover:text-white border-zinc-600"
                    }`}
                  >
                    {item.spoiler ? (
                      <EyeOff className="w-3 h-3" />
                    ) : (
                      <Eye className="w-3 h-3" />
                    )}
                  </button>
                </Tooltip>

                <button
                  type="button"
                  onClick={() => removePendingFile(item.id)}
                  title={t("messageInput.removeFile", "Retirer ce fichier")}
                  aria-label={t("messageInput.removeFile", "Retirer ce fichier")}
                  className="absolute -top-1.5 -right-1.5 z-10 w-5 h-5 rounded-full bg-zinc-800 hover:bg-red-500 text-zinc-300 hover:text-white border border-zinc-600 flex items-center justify-center shadow transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>

                <div className="relative w-full h-24 rounded-md bg-zinc-800/90 overflow-hidden flex items-center justify-center">
                  {item.kind === "image" && item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.file.name}
                      className={`w-full h-full object-cover transition-all duration-200 ${
                        item.spoiler ? "blur-md scale-110 brightness-60" : ""
                      }`}
                    />
                  ) : item.kind === "video" && item.previewUrl ? (
                    <>
                      <video
                        src={item.previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className={`w-full h-full object-cover transition-all duration-200 ${
                          item.spoiler ? "blur-md scale-110 brightness-60" : ""
                        }`}
                      />
                      <div className="absolute bottom-1 right-1 bg-black/75 text-white rounded px-1 py-0.5 flex items-center gap-1 text-[10px]">
                        <Film className="w-3 h-3" />
                      </div>
                    </>
                  ) : item.kind === "audio" ? (
                    <div className="flex flex-col items-center justify-center text-indigo-400">
                      <Music className="w-8 h-8" />
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center text-zinc-400">
                      <FileIcon className="w-8 h-8" />
                    </div>
                  )}

                  {item.spoiler && (
                    <div
                      onClick={() => toggleFileSpoiler(item.id)}
                      className="absolute inset-0 bg-zinc-950/35 flex items-center justify-center cursor-pointer"
                    >
                      <span className="px-2 py-0.5 rounded-full bg-zinc-900/90 border border-zinc-600/80 text-[10px] font-bold tracking-widest text-zinc-100 uppercase shadow">
                        {t("messageInput.spoilerBadge", "SPOILER")}
                      </span>
                    </div>
                  )}
                </div>

                <div className="min-w-0">
                  <p
                    className="text-xs font-medium text-zinc-200 truncate"
                    title={item.file.name}
                  >
                    {item.file.name}
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    {formatFileSize(item.file.size)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className={`bg-zinc-700 flex items-center px-4 py-2 gap-3 transition-colors ${
          replyingTo ? "rounded-b-lg rounded-tr-lg" : "rounded-lg"
        } ${isDragging ? "ring-2 ring-indigo-500 bg-zinc-700/80" : ""}`}
      >
        <div className="relative" ref={addMenuRef}>
          <Tooltip content={t("messageInput.sendOptions", "Options d'envoi")} side="top">
            <button
              type="button"
              onClick={() => setShowAddMenu(!showAddMenu)}
              className="text-zinc-400 hover:text-zinc-200 transition-colors"
              disabled={isRecording || !!pendingVoice}
            >
              <PlusCircle className="w-6 h-6" />
            </button>
          </Tooltip>

          {showAddMenu && (
            <div className="absolute bottom-full left-0 mb-4 w-48 bg-zinc-800 border border-zinc-700 rounded-md shadow-lg overflow-hidden z-50">
              <button
                type="button"
                onClick={() => {
                  fileInputRef.current?.click();
                  setShowAddMenu(false);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 text-zinc-300 hover:bg-zinc-700 transition-colors text-sm"
              >
                <FileUp className="w-4 h-4 text-zinc-400" />
                {t("messageInput.uploadFile")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPollModalOpen(true);
                  setShowAddMenu(false);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 text-zinc-300 hover:bg-zinc-700 transition-colors text-sm"
              >
                <BarChart3 className="w-4 h-4 text-zinc-400" />
                {t("polls.createPoll")}
              </button>
            </div>
          )}
        </div>

        <input
          type="file"
          multiple
          ref={fileInputRef}
          onChange={handleFileSelect}
          className="hidden"
        />

        {isRecording ? (
          <div className="flex-1 flex items-center gap-3 bg-zinc-800/50 rounded-md px-3 py-1 text-zinc-200">
            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <span className="font-mono text-sm">
              {formatTime(recordingTime)}
            </span>
            <span className="text-zinc-400 text-xs italic">
              {t("messageInput.recordingInProgress", "Enregistrement en cours...")}
            </span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={cancelRecording}
              className="text-zinc-400 hover:text-zinc-200 transition-colors text-xs font-semibold"
            >
              {t("common.cancel", "Annuler")}
            </button>
          </div>
        ) : pendingVoice ? (
          <div className="flex-1 flex items-center gap-3 bg-zinc-800/80 border border-zinc-600/60 rounded-lg px-3 py-1.5 text-zinc-200 min-w-0">
            <audio
              ref={voicePreviewAudioRef}
              src={pendingVoice.url}
              preload="metadata"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (d && d !== Infinity && !isNaN(d)) {
                  setVoiceDuration(d);
                }
              }}
              onTimeUpdate={(e) => {
                const ct = e.currentTarget.currentTime;
                setVoiceCurrentTime(ct);
                const d = e.currentTarget.duration;
                if (d && d !== Infinity && !isNaN(d)) {
                  setVoiceDuration(d);
                }
              }}
              onPlay={() => setIsVoicePlaying(true)}
              onPause={() => setIsVoicePlaying(false)}
              onEnded={() => {
                setIsVoicePlaying(false);
                setVoiceCurrentTime(0);
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={toggleVoicePreviewPlay}
              className="w-7 h-7 rounded-full bg-indigo-500 hover:bg-indigo-600 text-white flex items-center justify-center shrink-0 transition-colors"
              title={
                isVoicePlaying
                  ? t("messageInput.pauseVoice", "Pause")
                  : t("messageInput.listenVoice", "Écouter")
              }
            >
              {isVoicePlaying ? (
                <Pause className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
              )}
            </button>

            <div className="flex-1 min-w-0 flex flex-col gap-1">
              <div
                onClick={handleSeekVoicePreview}
                className="relative h-1.5 bg-zinc-700 rounded-full overflow-hidden cursor-pointer"
                title={t("messageInput.seekVoice", "Cliquer pour avancer/reculer")}
              >
                <div
                  className="absolute top-0 left-0 h-full bg-indigo-400 transition-all duration-75"
                  style={{ width: `${voiceProgressPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
                <span className="text-indigo-300">
                  {formatTime(voiceCurrentTime)}
                </span>
                <span>{formatTime(totalVoiceDuration)}</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={discardPendingVoice}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-500/15 hover:bg-red-500/25 text-red-400 text-xs font-medium transition-colors"
                title={t("common.delete", "Supprimer")}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">
                  {t("common.delete", "Supprimer")}
                </span>
              </button>
              <button
                type="button"
                onClick={sendPendingVoice}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-medium transition-colors"
                title={t("messageInput.send", "Envoyer")}
              >
                <Send className="w-3.5 h-3.5" />
                <span>{t("messageInput.send", "Envoyer")}</span>
              </button>
            </div>
          </div>
        ) : (
          <textarea
            ref={inputRef}
            value={content}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onSelect={syncSelectionState}
            onMouseUp={syncSelectionState}
            onKeyUp={syncSelectionState}
            onPaste={handlePaste}
            placeholder={
              replyingTo
                ? t("messageInput.replyPlaceholder", {
                    username: replyAuthorName,
                    defaultValue: "Répondre à @{{username}}...",
                  })
                : pendingFiles.length > 0
                ? t(
                    "messageInput.addCaptionPlaceholder",
                    "Ajouter un message (optionnel)..."
                  )
                : t("messageInput.placeholder", "Message...")
            }
            className="flex-1 min-w-0 bg-transparent border-none focus:outline-none text-zinc-100 placeholder-zinc-400 resize-none custom-scrollbar py-1 leading-snug"
            rows={1}
            maxLength={MAX_MESSAGE_LENGTH}
            style={{ minHeight: "24px", maxHeight: "120px" }}
          />
        )}

        <div className="flex items-center gap-1 md:gap-2 relative shrink-0">
          {!isRecording &&
            !pendingVoice &&
            content.length >= CHAR_COUNTER_THRESHOLD &&
            (() => {
              const remaining = Math.max(0, MAX_MESSAGE_LENGTH - content.length);
              return (
                <Tooltip
                  content={t("messageInput.remainingChars", {
                    count: remaining,
                    defaultValue: "{{count}} caractères restants",
                  })}
                  side="top"
                >
                  <span
                    className={`text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-zinc-800/80 border select-none ${
                      remaining <= 30
                        ? "text-red-400 border-red-500/40 font-semibold"
                        : remaining <= 100
                        ? "text-amber-400 border-amber-500/35 font-medium"
                        : "text-zinc-400 border-zinc-600/50"
                    }`}
                  >
                    {content.length} / {MAX_MESSAGE_LENGTH}
                  </span>
                </Tooltip>
              );
            })()}

          {!isRecording &&
            !pendingVoice &&
            !content.trim() &&
            pendingFiles.length === 0 && (
              <Tooltip content={t("messageInput.recordVoice", "Enregistrer un message vocal")} side="top">
                <button
                  type="button"
                  onClick={startRecording}
                  className="text-zinc-400 hover:text-red-400 transition-colors flex items-center justify-center p-1"
                >
                  <Mic className="w-5 h-5" />
                </button>
              </Tooltip>
            )}

          {isRecording && (
            <Tooltip content={t("messageInput.stopRecording", "Arrêter pour pré-écouter")} side="top">
              <button
                type="button"
                onClick={stopRecording}
                className="text-red-500 hover:text-red-400 transition-colors flex items-center justify-center p-1 scale-110"
              >
                <StopCircle className="w-6 h-6" />
              </button>
            </Tooltip>
          )}

          {!isRecording && !pendingVoice && (
            <>
              <Tooltip content={t("messageInput.addGif", "Ajouter un GIF")} side="top">
                <button
                  type="button"
                  data-gif-trigger="true"
                  onClick={handleGifClick}
                  className="text-zinc-400 hover:text-zinc-200 transition-colors flex items-center justify-center p-1"
                  aria-label={t("messageInput.addGif", "Ajouter un GIF")}
                >
                  <ImageIcon className="w-5 h-5" />
                </button>
              </Tooltip>

              {showGifPicker && (
                <GifPicker
                  onSelect={handleGifSelect}
                  onClose={() => setShowGifPicker(false)}
                />
              )}

              <div className="relative flex items-center justify-center">
                <Tooltip content={t("messageInput.addEmoji", "Ajouter un emoji")} side="top">
                  <button
                    type="button"
                    onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                    className="text-zinc-400 hover:text-zinc-200 transition-colors flex items-center justify-center p-1"
                  >
                    <SmilePlus className="w-5 h-5" />
                  </button>
                </Tooltip>

                {showEmojiPicker && (
                  <div className="absolute right-0 bottom-full mb-4 z-50">
                    <Suspense
                      fallback={
                        <div className="w-[300px] h-[350px] bg-zinc-800 rounded-lg flex items-center justify-center">
                          <Loader2 className="w-6 h-6 text-indigo-500 animate-spin" />
                        </div>
                      }
                    >
                      <EmojiPicker
                        theme={"dark" as any}
                        onEmojiClick={handleEmojiClick}
                        lazyLoadEmojis={true}
                        height={350}
                        width={300}
                        customEmojis={serverEmojis.map((e) => ({
                          id: e.name,
                          names: [e.name],
                          imgUrl: e.url,
                        }))}
                      />
                    </Suspense>
                  </div>
                )}
              </div>
            </>
          )}

          {!isRecording &&
            !pendingVoice &&
            (content.trim() || pendingFiles.length > 0) && (
              <Tooltip content={t("messageInput.send")} shortcut="Entrée" side="top">
                <button
                  type="submit"
                  className="text-indigo-400 hover:text-indigo-300 transition-colors flex items-center justify-center p-1 ml-1"
                >
                  <Send className="w-5 h-5" />
                </button>
              </Tooltip>
            )}
        </div>
      </form>

      <PollModal
        isOpen={isPollModalOpen}
        onClose={() => setIsPollModalOpen(false)}
        onSubmit={(pollData) => sendPayload("", null, null, "poll", pollData)}
      />

      <PromptModal
        isOpen={promptConfig.isOpen}
        onClose={() => setPromptConfig((prev) => ({ ...prev, isOpen: false }))}
        onSubmit={promptConfig.onSubmit}
        title={promptConfig.title}
        inputLabel={promptConfig.label}
        placeholder={promptConfig.placeholder}
        defaultValue={promptConfig.defaultValue}
        submitText={promptConfig.submitText}
        maxLength={promptConfig.maxLength}
        allowEmpty={promptConfig.allowEmpty}
      />
    </div>
  );
}
