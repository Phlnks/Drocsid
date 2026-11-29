import React, { useState, useRef, useEffect, lazy, Suspense } from "react";
import { supabase } from "../supabase";
import { useAuthStore } from "../store/authStore";
import { useAppStore } from "../store/appStore";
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
} from "lucide-react";
const EmojiPicker = lazy(() => import("emoji-picker-react"));
import PromptModal from "./ui/PromptModal";
import socket from "../lib/socket";
import PollModal from "./PollModal";
import { useTranslation } from "react-i18next";
import { formatStorageUploadError } from "../lib/uploadUtils";
import { useEscapeKey } from "../lib/useEscapeKey";

const MAX_PENDING_FILES = 10;
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

type AttachmentKind = "image" | "video" | "audio" | "file";

interface PendingAttachment {
  id: string;
  file: File;
  kind: AttachmentKind;
  previewUrl: string | null;
}

const detectAttachmentKind = (file: File): AttachmentKind => {
  const isAudioExt = /\.(m4a|mp3|wav|ogg|aac|flac|opus)$/i.test(file.name);
  const isVideoExt = /\.(mp4|webm|mov|mkv|avi|3gp|m4v)$/i.test(file.name);
  const isImageExt = /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)$/i.test(file.name);

  if (file.type.startsWith("image/") || isImageExt) return "image";
  if (file.type.startsWith("video/") || isVideoExt) return "video";
  if (file.type.startsWith("audio/") || isAudioExt) return "audio";
  return "file";
};

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const fileToBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (error) => reject(error);
  });
};

const processImageForSupabase = async (file: File): Promise<string> => {
  const MAX_FILE_SIZE = 700 * 1024;

  if (file.size <= MAX_FILE_SIZE) {
    return await fileToBase64(file);
  }

  if (file.type === "image/gif") {
    throw new Error("GIF_TOO_LARGE");
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const MAX_WIDTH = 1200;
        const MAX_HEIGHT = 1200;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_WIDTH) {
            height *= MAX_WIDTH / width;
            width = MAX_WIDTH;
          }
        } else {
          if (height > MAX_HEIGHT) {
            width *= MAX_HEIGHT / height;
            height = MAX_HEIGHT;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, 0, 0, width, height);

        const compressedBase64 = canvas.toDataURL("image/jpeg", 0.85);

        if (compressedBase64.length > 1000000) {
          reject(new Error("IMAGE_STILL_TOO_LARGE"));
        } else {
          resolve(compressedBase64);
        }
      };
      img.onerror = (error) => reject(error);
    };
    reader.onerror = (error) => reject(error);
  });
};

import GifPicker from "./GifPicker";

interface MessageInputProps {
  channelId: string;
  serverId: string;
  isDM?: boolean;
  replyingTo?: any;
  onCancelReply?: () => void;
  onEditLastMessage?: () => void;
  onMessageSent?: (message: any) => void;
}

export default function MessageInput({
  channelId,
  serverId,
  isDM = false,
  replyingTo,
  onCancelReply,
  onEditLastMessage,
  onMessageSent,
}: MessageInputProps) {
  const { t } = useTranslation();
  const { user, currentUserProfile } = useAuthStore();
  const { addNotification, drafts, setDraft } = useAppStore();
  const [content, setContent] = useState(drafts[channelId] || "");
  const [isUploading, setIsUploading] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [users, setUsers] = useState<any[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [showGifPicker, setShowGifPicker] = useState(false);
  const [promptConfig, setPromptConfig] = useState<{
    isOpen: boolean;
    title: string;
    label: string;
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
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(
    null
  );
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [isPollModalOpen, setIsPollModalOpen] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingAttachment[]>([]);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recordingIntervalRef = useRef<any>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const pendingFilesRef = useRef<PendingAttachment[]>([]);

  useEffect(() => {
    pendingFilesRef.current = pendingFiles;
  }, [pendingFiles]);

  const revokePreviewUrls = (items: PendingAttachment[]) => {
    items.forEach((item) => {
      if (item.previewUrl) {
        URL.revokeObjectURL(item.previewUrl);
      }
    });
  };

  useEffect(() => {
    return () => {
      revokePreviewUrls(pendingFilesRef.current);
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

    setPendingFiles((prev) => {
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
    setPendingFiles((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearPendingFiles = () => {
    setPendingFiles((prev) => {
      revokePreviewUrls(prev);
      return [];
    });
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

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      const chunks: Blob[] = [];

      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = async () => {
        const audioBlob = new Blob(chunks, { type: "audio/webm" });
        const voiceFile = new File(
          [audioBlob],
          `voice-message-${Date.now()}.webm`,
          { type: "audio/webm" }
        );
        await sendPayload("", voiceFile, null, "voice");
        stream.getTracks().forEach((track) => track.stop());
      };

      recorder.start();
      setMediaRecorder(recorder);
      setIsRecording(true);
      setRecordingTime(0);
      recordingIntervalRef.current = setInterval(() => {
        setRecordingTime((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      console.error("Error accessing microphone:", err);
      addNotification(t("errors.micAccessDenied"), "error");
    }
  };

  const stopRecording = () => {
    if (mediaRecorder && isRecording) {
      mediaRecorder.stop();
      setIsRecording(false);
      clearInterval(recordingIntervalRef.current);
    }
  };

  useEffect(() => {
    if (replyingTo && inputRef.current) {
      inputRef.current.focus();
    }
  }, [replyingTo]);

  useEffect(() => {
    setContent(drafts[channelId] || "");
    clearPendingFiles();
  }, [channelId]);

  React.useLayoutEffect(() => {
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
      inputRef.current.style.height = `${Math.min(
        inputRef.current.scrollHeight,
        120
      )}px`;
    }
  }, [content]);

  // ✅ FIX: chargement filtré — avant: select('*') chargeait TOUTE la table profiles
  useEffect(() => {
    if (!user) return;
    const fetchUsers = async () => {
      try {
        let memberIds: string[] = [];

        if (serverId && !isDM) {
          const { data: members } = await supabase
            .from("server_members")
            .select("user_id")
            .eq("server_id", serverId);
          memberIds = (members ?? [])
            .map((m: any) => m.user_id)
            .filter(Boolean);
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

        if (memberIds.length === 0) return;

        const { data } = await supabase
          .from("profiles")
          .select("id, username, display_name, avatar_url")
          .in("id", memberIds);

        if (data) setUsers(data);
      } catch (err) {
        console.error("[MessageInput] fetchUsers error:", err);
      }
    };
    fetchUsers();
  }, [serverId, isDM, user]);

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
    }
  }, [serverId, isDM]);

  const filteredUsers =
    mentionQuery !== null
      ? [{ username: "everyone", id: "everyone" }, ...users].filter((u) =>
          (u.username || u.displayName || "")
            .toLowerCase()
            .includes(mentionQuery.toLowerCase())
        )
      : [];

  useEscapeKey(showAddMenu, () => setShowAddMenu(false), 40);
  useEscapeKey(showEmojiPicker, () => setShowEmojiPicker(false), 40);
  useEscapeKey(
    mentionQuery !== null && filteredUsers.length > 0,
    () => setMentionQuery(null),
    35
  );

  const insertMention = (username: string) => {
    if (!inputRef.current) return;
    const cursorPosition = inputRef.current.selectionStart || 0;
    const textBeforeCursor = content.slice(0, cursorPosition);
    const textAfterCursor = content.slice(cursorPosition);

    const match = textBeforeCursor.match(/(?:^|\s)@([^"'\s]*)$/);
    if (match) {
      const start = cursorPosition - match[1].length - 1;
      const mentionText = /^[a-zA-Z0-9_-]+$/.test(username)
        ? `@${username}`
        : `@"${username}"`;
      const newContent =
        content.slice(0, start) + `${mentionText} ` + textAfterCursor;
      setContent(newContent);
      setMentionQuery(null);

      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.selectionStart = start + mentionText.length + 1;
          inputRef.current.selectionEnd = start + mentionText.length + 1;
          inputRef.current.focus();
        }
      }, 0);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setContent(val);
    setDraft(channelId, val);

    const cursorPosition = e.target.selectionStart || 0;
    const textBeforeCursor = val.slice(0, cursorPosition);
    const match = textBeforeCursor.match(/(?:^|\s)@([^"'\s]*)$/);

    if (match) {
      setMentionQuery(match[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }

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
    if (mentionQuery !== null && filteredUsers.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((prev) => (prev + 1) % filteredUsers.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex(
          (prev) => (prev - 1 + filteredUsers.length) % filteredUsers.length
        );
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insertMention(filteredUsers[mentionIndex].username);
      }
      return;
    }

    if (e.key === "ArrowUp" && !content && onEditLastMessage) {
      e.preventDefault();
      onEditLastMessage();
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
    pollData?: any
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
      !user ||
      isUploading
    )
      return;

    const oversized = filesToSend.find((f) => f.size > MAX_FILE_SIZE_BYTES);
    if (oversized) {
      addNotification(t("errors.fileTooLarge", { max: 20 }), "error");
      return;
    }

    // Optimistically clear text-only input UI
    const previousContent = textToSend;
    const isMediaOrPoll = filesToSend.length > 0 || !!gifUrl || !!pollData;
    if (!isMediaOrPoll) {
      setDraft(channelId, "");
      setContent("");
      setMentionQuery(null);
      if (inputRef.current) inputRef.current.style.height = "auto";
      if (replyingTo && onCancelReply) onCancelReply();
    }

    setIsUploading(true);
    setUploadProgress(
      filesToSend.length > 0 ? { current: 0, total: filesToSend.length } : null
    );

    try {
      const attachmentsArray: any[] = [];

      if (filesToSend.length > 0) {
        for (let i = 0; i < filesToSend.length; i++) {
          const currentFile = filesToSend[i];
          setUploadProgress({ current: i + 1, total: filesToSend.length });

          const hasExt = currentFile.name.includes(".");
          const fileExt = hasExt ? currentFile.name.split(".").pop() : "bin";
          const fileName = `${Math.random().toString(36).slice(2)}.${fileExt}`;
          const filePath = `${channelId}/${fileName}`;

          let uploadedUrl = "";

          const { error: uploadError } = await supabase.storage
            .from("chat-attachments")
            .upload(filePath, currentFile, {
              contentType: currentFile.type || undefined,
            });

          if (uploadError) {
            if (currentFile.type.startsWith("image/")) {
              console.warn(
                "Storage upload failed, falling back to base64 compression",
                uploadError
              );
              uploadedUrl = await processImageForSupabase(currentFile);
            } else {
              console.error(
                "Storage upload failed for non-image file",
                uploadError
              );
              const friendlyMsg = formatStorageUploadError(uploadError, t, {
                file: currentFile,
                bucket: "chat-attachments",
                maxMb: 20,
              });
              throw new Error(`UPLOAD_ERROR:${friendlyMsg}`);
            }
          } else {
            const {
              data: { publicUrl },
            } = supabase.storage.from("chat-attachments").getPublicUrl(filePath);
            uploadedUrl = publicUrl;
          }

          const attachmentType = forcedType || detectAttachmentKind(currentFile);
          attachmentsArray.push({
            url: uploadedUrl,
            type: attachmentType,
            name: currentFile.name || "file",
            size: currentFile.size || 0,
          });
        }
      } else if (gifUrl) {
        attachmentsArray.push({
          url: gifUrl,
          type: forcedType || "image",
          name: "gif",
          size: 0,
        });
      }

      if (pollData) {
        attachmentsArray.push({
          type: "poll",
          data: pollData,
        });
      }

      const messageData: any = {
        author_id: user.id,
        content: textToSend.trim() || "",
        attachments: attachmentsArray,
      };

      if (isDM) {
        messageData.dm_id = channelId;
      } else {
        messageData.channel_id = channelId;
        messageData.server_id = serverId;
      }

      if (replyingTo) {
        messageData.reply_to = replyingTo.id;
      }

      // 1. Send the message
      const tableName = isDM ? "dm_messages" : "messages";
      const { data: newMessage, error: insertError } = await supabase
        .from(tableName)
        .insert(messageData)
        .select()
        .maybeSingle();

      if (insertError || !newMessage) {
        setContent(previousContent);
        setDraft(channelId, previousContent);
        throw insertError || new Error("Failed to send message");
      }

      const currentProfile = users?.find((u) => u.id === user.id);
      const authorName =
        currentUserProfile?.username ||
        currentUserProfile?.display_name ||
        currentProfile?.username ||
        currentProfile?.display_name ||
        user?.user_metadata?.username ||
        user?.user_metadata?.display_name ||
        user?.email?.split("@")[0] ||
        "Utilisateur";

      const enrichedMessage = { ...newMessage, author_name: authorName };

      // 1b. Update active chat UI immediately (do not wait solely on socket roundtrip)
      onMessageSent?.(enrichedMessage);

      // 2. Update last_message_at for unread tracking
      const timestamp = new Date().toISOString();
      if (isDM) {
        await supabase
          .from("dms")
          .update({ last_message_at: timestamp })
          .eq("id", channelId);
      } else {
        await supabase
          .from("channels")
          .update({ last_message_at: timestamp })
          .eq("id", channelId);
      }

      // Explicitly tell socket
      const eventName = isDM ? "new-dm-message" : "new-message";
      socket.emit(eventName, enrichedMessage);

      // --- MENTION & NOTIFICATION LOGIC ---
      try {
        const mentionedUserIds = new Set<string>();

        if (!isDM && textToSend.includes("@")) {
          // Accurate regex for mentions: handles @username and @"user name"
          const mentionRegex = /@(?:"([^"]+)"|([a-zA-Z0-9_.\-]+))/g;
          let match;

          while ((match = mentionRegex.exec(textToSend)) !== null) {
            const rawUsername = match[1] || match[2];
            if (!rawUsername) continue;
            
            const username = rawUsername;
            
            if (username.toLowerCase() === "everyone") {
              users.forEach((u) => {
                if (u.id !== user.id) mentionedUserIds.add(u.id);
              });
              continue;
            }

            // Match with existing users state (case-insensitive)
            let mentionedUser = users?.find(
              (u) =>
                (u.username || "").toLowerCase() === username.toLowerCase() ||
                (u.display_name || "").toLowerCase() === username.toLowerCase()
            );

            if (!mentionedUser) {
              // Fetch user if not in local member list (e.g. if member list is large or paging)
              // We use ilike for case-insensitivity which is better for mentions
              // We wrap in double quotes if there are spaces for PostgREST compatibility
              const filterVal = username.includes(' ') ? `"${username}"` : username;
              const { data } = await supabase
                .from("profiles")
                .select("id, username, display_name")
                .or(`username.ilike.${filterVal},display_name.ilike.${filterVal}`)
                .maybeSingle();
              if (data) mentionedUser = data;
            }

            if (mentionedUser && mentionedUser.id !== user.id) {
              mentionedUserIds.add(mentionedUser.id);
            }
          }

          if (mentionedUserIds.size > 0) {
            const currentProfile = users?.find((u) => u.id === user.id);
            const currentUsername =
              currentUserProfile?.username ||
              currentUserProfile?.display_name ||
              currentProfile?.username ||
              currentProfile?.display_name ||
              user?.user_metadata?.username ||
              user?.user_metadata?.display_name ||
              user?.email?.split("@")[0] ||
              "Utilisateur";

            // Get names from current context for better notifications
            let serverName = "Serveur";
            let channelName = "salon";

            try {
              if (serverId) {
                const { data: sInfo } = await supabase.from('servers').select('name').eq('id', serverId).maybeSingle();
                if (sInfo?.name) serverName = sInfo.name;
              }
              if (channelId) {
                const { data: cInfo } = await supabase.from('channels').select('name').eq('id', channelId).maybeSingle();
                if (cInfo?.name) channelName = cInfo.name;
              }
            } catch (err) {
              console.error("Failed to fetch context names for notification", err);
            }

            for (const targetId of Array.from(mentionedUserIds)) {
              const { error: notifErr } = await supabase.from("notifications").insert({
                user_id: targetId,
                type: "mention",
                data: {
                  author_id: user.id,
                  author_name: currentUsername,
                  content: textToSend.slice(0, 200),
                  server_id: serverId,
                  server_name: serverName,
                  channel_id: channelId,
                  channel_name: channelName,
                  message_id: newMessage.id,
                  is_dm: false,
                },
                read: false,
                notified: false,
              });
              if (notifErr) {
                console.error("❌ [Db Notifications] Mention insert failed:", notifErr);
              } else {
                console.log("✅ [Db Notifications] Mention inserted for:", targetId);
              }
            }
          }
        }

        // Reply notification
        if (
          replyingTo &&
          replyingTo.author_id !== user.id &&
          !mentionedUserIds.has(replyingTo.author_id)
        ) {
          const currentProfile = users?.find((u) => u.id === user.id);
          const currentUsername =
            currentUserProfile?.username ||
            currentUserProfile?.display_name ||
            currentProfile?.username ||
            currentProfile?.display_name ||
            user?.user_metadata?.username ||
            user?.user_metadata?.display_name ||
            user?.email?.split("@")[0] ||
            "Utilisateur";

          // Get names from current context for better notifications
          let serverName = "Serveur";
          let channelName = "salon";

          if (!isDM) {
            try {
              if (serverId) {
                const { data: sInfo } = await supabase.from('servers').select('name').eq('id', serverId).maybeSingle();
                if (sInfo?.name) serverName = sInfo.name;
              }
              if (channelId) {
                const { data: cInfo } = await supabase.from('channels').select('name').eq('id', channelId).maybeSingle();
                if (cInfo?.name) channelName = cInfo.name;
              }
            } catch (err) {
              console.error("Failed to fetch context names for notification", err);
            }
          }

          const { error: notifErr } = await supabase.from("notifications").insert({
            user_id: replyingTo.author_id,
            type: "reply",
            data: {
              author_id: user.id,
              author_name: currentUsername,
              content:
                textToSend.slice(0, 200) ||
                (filesToSend.length > 0 ? "📎 Fichier" : "Message"),
              server_id: isDM ? undefined : serverId,
              server_name: serverName,
              channel_id: channelId,
              channel_name: channelName,
              message_id: newMessage.id,
              is_dm: isDM,
            },
            read: false,
            notified: false,
          });
          if (notifErr) {
            console.error("❌ [Db Notifications] Reply insert failed:", notifErr);
          } else {
            console.log("✅ [Db Notifications] Reply inserted for:", replyingTo.author_id);
          }
        }

        // Automatically create notification for DM recipient
        if (isDM) {
          const { data: dmData } = await supabase
            .from("dms")
            .select("participants")
            .eq("id", channelId)
            .maybeSingle();
          if (dmData && dmData.participants) {
            const recipients = dmData.participants.filter(
              (p: string) => p !== user.id
            );
            if (recipients.length > 0) {
              const currentProfile = users?.find((u) => u.id === user.id);
              const currentUsername =
                currentUserProfile?.username ||
                currentUserProfile?.display_name ||
                currentProfile?.username ||
                currentProfile?.display_name ||
                user?.user_metadata?.username ||
                user?.user_metadata?.display_name ||
                user?.email?.split("@")[0] ||
                "Utilisateur";
              for (const targetId of recipients) {
                // Skip if we already sent a reply notification to this exact person
                if (replyingTo && replyingTo.author_id === targetId) continue;

                const { error: notifErr } = await supabase.from("notifications").insert({
                  user_id: targetId,
                  type: "dm",
                  data: {
                    author_id: user.id,
                    author_name: currentUsername,
                    content:
                      textToSend.slice(0, 200) ||
                      (filesToSend.length > 0 ? "📎 Fichier" : "Message"),
                    channel_id: channelId, // for DM, we use dm_id as channel_id in notifications
                    message_id: newMessage.id,
                    is_dm: true,
                  },
                  read: false,
                  notified: false,
                });
                if (notifErr) {
                  console.error("❌ [Db Notifications] DM recipient insert failed:", notifErr);
                } else {
                  console.log("✅ [Db Notifications] DM recipient inserted for:", targetId);
                }
              }
            }
          }
        }
      } catch (notifErr) {
        console.error("Error creating notifications:", notifErr);
        // We don't throw here to not block the message sending success
      }
      // ------------------------------------

      // Clear draft & staged files after successful send if not optimistically cleared
      if (isMediaOrPoll) {
        setDraft(channelId, "");
        setContent("");
        setMentionQuery(null);
        if (onCancelReply) onCancelReply();
        if (filesToSend.length > 0 && !forcedType) {
          clearPendingFiles();
        }
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }

      if (user) {
        socket.emit("typing", {
          channelId,
          userId: user.id,
          username: user.user_metadata?.username || "User",
          isTyping: false,
        });
      }

      // Keep focus on input after sending
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
        }
      }, 50);
    } catch (error: any) {
      console.error("Error sending message:", error);
      if (error.message === "GIF_TOO_LARGE") {
        addNotification(t("errors.gifTooLarge"), "error");
      } else if (error.message === "IMAGE_STILL_TOO_LARGE") {
        addNotification(t("errors.imageTooComplex"), "error");
      } else if (typeof error.message === "string" && error.message.startsWith("UPLOAD_ERROR:")) {
        addNotification(error.message.replace("UPLOAD_ERROR:", "").trim(), "error");
      } else {
        addNotification(t("errors.messageSendFailed"), "error");
      }
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
        }
      }, 50);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      stageFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handleSubmit = async (e: any) => {
    e.preventDefault();
    if (mentionQuery !== null && filteredUsers.length > 0) {
      // If pressing enter while mention dropdown is open, insert mention instead of sending
      insertMention(filteredUsers[mentionIndex].username);
      return;
    }
    const stagedFiles = pendingFiles.map((item) => item.file);
    await sendPayload(content, stagedFiles.length > 0 ? stagedFiles : null);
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
    }
  };

  const handleEmojiClick = (emojiData: any) => {
    let emojiText = emojiData.emoji;
    if (emojiData.isCustom) {
      emojiText = `![custom_emoji:${emojiData.names[0]}](${emojiData.imageUrl}) `;
    }

    const newContent = content + emojiText;
    setContent(newContent);
    setDraft(channelId, newContent);
    setShowEmojiPicker(false);
    inputRef.current?.focus();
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
    // Only set dragging to false if we leave the main container
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  };

  return (
    <div
      className="p-4 pb-safe shrink-0 flex flex-col gap-2 relative"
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
      {mentionQuery !== null && filteredUsers.length > 0 && (
        <div className="absolute bottom-full left-4 mb-2 w-64 bg-zinc-800 border border-zinc-700 rounded-md shadow-lg overflow-hidden z-50">
          <div className="p-2 text-xs font-semibold text-zinc-400 uppercase tracking-wider border-b border-zinc-700">
            Mentions
          </div>
          <div className="max-h-48 overflow-y-auto custom-scrollbar">
            {filteredUsers.map((user, idx) => (
              <div
                key={user.id}
                onClick={() => insertMention(user.username)}
                className={`px-3 py-2 flex items-center gap-2 cursor-pointer transition-colors ${
                  idx === mentionIndex
                    ? "bg-indigo-500/20 text-indigo-300"
                    : "text-zinc-300 hover:bg-zinc-700/50"
                }`}
              >
                <AtSign className="w-4 h-4 opacity-50" />
                <span className="font-medium">{user.username}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {replyingTo && (
        <div className="flex items-center justify-between bg-zinc-800/80 px-4 py-2 rounded-t-lg border-l-4 border-indigo-500 text-sm">
          <div className="flex items-center gap-2 text-zinc-300 truncate">
            <span className="font-semibold">
              En réponse à @{replyingTo.author_name}
            </span>
            <span className="text-zinc-500 truncate max-w-md">
              {replyingTo.content}
            </span>
          </div>
          <button
            onClick={onCancelReply}
            className="text-zinc-400 hover:text-zinc-200"
          >
            <X className="w-4 h-4" />
          </button>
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
              {uploadProgress && (
                <span className="inline-flex items-center gap-1.5 text-indigo-400 font-medium ml-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {t("messageInput.uploadingProgress", {
                    current: uploadProgress.current,
                    total: uploadProgress.total,
                    defaultValue: `Envoi ${uploadProgress.current}/${uploadProgress.total}...`,
                  })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {pendingFiles.length < MAX_PENDING_FILES && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-700/70 hover:bg-zinc-700 text-zinc-200 transition-colors disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t("messageInput.addMoreFiles", "Ajouter")}</span>
                </button>
              )}
              <button
                type="button"
                onClick={clearPendingFiles}
                disabled={isUploading}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t("messageInput.clearAllFiles", "Tout retirer")}</span>
              </button>
            </div>
          </div>

          <div className="flex items-stretch gap-2.5 overflow-x-auto custom-scrollbar pt-2 pr-2 pb-1">
            {pendingFiles.map((item) => (
              <div
                key={item.id}
                className="relative shrink-0 w-36 bg-zinc-900/90 border border-zinc-700/80 rounded-lg p-2 flex flex-col gap-1.5"
              >
                <button
                  type="button"
                  onClick={() => removePendingFile(item.id)}
                  disabled={isUploading}
                  title={t("messageInput.removeFile", "Retirer ce fichier")}
                  aria-label={t("messageInput.removeFile", "Retirer ce fichier")}
                  className="absolute -top-1.5 -right-1.5 z-10 w-5 h-5 rounded-full bg-zinc-800 hover:bg-red-500 text-zinc-300 hover:text-white border border-zinc-600 flex items-center justify-center shadow transition-colors disabled:opacity-50"
                >
                  <X className="w-3 h-3" />
                </button>

                <div className="relative w-full h-24 rounded-md bg-zinc-800/90 overflow-hidden flex items-center justify-center">
                  {item.kind === "image" && item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.file.name}
                      className="w-full h-full object-cover"
                    />
                  ) : item.kind === "video" && item.previewUrl ? (
                    <>
                      <video
                        src={item.previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover"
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
          <button
            type="button"
            onClick={() => setShowAddMenu(!showAddMenu)}
            className="text-zinc-400 hover:text-zinc-200 transition-colors"
            disabled={isUploading || isRecording}
            title="Options d'envoi"
          >
            <PlusCircle className="w-6 h-6" />
          </button>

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
              Enregistrement en cours...
            </span>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => {
                setIsRecording(false);
                if (mediaRecorder) mediaRecorder.stop();
                setMediaRecorder(null);
                clearInterval(recordingIntervalRef.current);
              }}
              className="text-zinc-500 hover:text-zinc-300 transition-colors text-xs font-semibold"
            >
              Annuler
            </button>
          </div>
        ) : (
          <textarea
            ref={inputRef}
            value={content}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              replyingTo
                ? `Répondre à @${replyingTo.author_name}...`
                : pendingFiles.length > 0
                ? t(
                    "messageInput.addCaptionPlaceholder",
                    "Ajouter un message (optionnel)..."
                  )
                : "Message..."
            }
            className="flex-1 min-w-0 bg-transparent border-none focus:outline-none text-zinc-100 placeholder-zinc-400 resize-none custom-scrollbar py-1 leading-snug"
            disabled={isUploading}
            rows={1}
            maxLength={2000}
            style={{ minHeight: "24px", maxHeight: "120px" }}
          />
        )}

        <div className="flex items-center gap-1 md:gap-2 relative shrink-0">
          {!isRecording && !content.trim() && pendingFiles.length === 0 && (
            <button
              type="button"
              onClick={startRecording}
              className="text-zinc-400 hover:text-red-400 transition-colors flex items-center justify-center p-1"
              title="Envoyer un message vocal"
              disabled={isUploading}
            >
              <Mic className="w-5 h-5" />
            </button>
          )}

          {isRecording && (
            <button
              type="button"
              onClick={stopRecording}
              className="text-red-500 hover:text-red-400 transition-colors flex items-center justify-center p-1 scale-110"
              title="Arrêter et envoyer"
            >
              <StopCircle className="w-6 h-6" />
            </button>
          )}

          {!isRecording && (
            <>
              <button
                type="button"
                onClick={handleGifClick}
                className="text-zinc-400 hover:text-zinc-200 transition-colors flex items-center justify-center p-1"
                title="Ajouter un GIF"
                disabled={isUploading}
              >
                <ImageIcon className="w-5 h-5" />
              </button>

              {showGifPicker && (
                <GifPicker
                  onSelect={handleGifSelect}
                  onClose={() => setShowGifPicker(false)}
                />
              )}

              <div className="relative flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                  className="text-zinc-400 hover:text-zinc-200 transition-colors flex items-center justify-center p-1"
                  title="Ajouter un emoji"
                  disabled={isUploading}
                >
                  <SmilePlus className="w-5 h-5" />
                </button>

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

          {(content.trim() || pendingFiles.length > 0) && !isUploading && (
            <button
              type="submit"
              className="text-indigo-400 hover:text-indigo-300 transition-colors flex items-center justify-center p-1 ml-1"
              title={t("messageInput.send")}
            >
              <Send className="w-5 h-5" />
            </button>
          )}

          {isUploading && (
            <Loader2 className="w-5 h-5 text-indigo-500 animate-spin ml-1" />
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
      />
    </div>
  );
}
