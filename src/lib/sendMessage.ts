import type { TFunction } from 'i18next';
import { getFreshAccessToken, getSupabaseConfig, supabase } from '../supabase';
import socket from './socket';
import {
  useAppStore,
  type OptimisticMessageItem,
  type OptimisticRetryContext,
} from '../store/appStore';
import {
  formatStorageUploadError,
  uploadToSupabaseStorageWithProgress,
} from './uploadUtils';

interface ActiveUploadControl {
  controller: AbortController;
  cancelled: boolean;
  uploadedPaths: string[];
}

const activeUploadControls = new Map<string, ActiveUploadControl>();

export function cancelOptimisticUpload(
  channelId: string,
  tempId: string,
  t?: TFunction
): void {
  const entry = activeUploadControls.get(tempId);
  if (entry) {
    entry.cancelled = true;
    entry.controller.abort();
    if (entry.uploadedPaths.length > 0) {
      const pathsToClean = [...entry.uploadedPaths];
      entry.uploadedPaths.length = 0;
      void supabase.storage
        .from('chat-attachments')
        .remove(pathsToClean)
        .catch(() => {});
    }
    activeUploadControls.delete(tempId);
  }

  const store = useAppStore.getState();
  store.removeOptimisticMessage(channelId, tempId, true);
  store.addNotification(
    t
      ? t('chatArea.uploadCancelled', 'Envoi annulé')
      : 'Envoi annulé',
    'info'
  );
}

export type AttachmentKind = 'image' | 'video' | 'audio' | 'file';

export const detectAttachmentKind = (file: File): AttachmentKind => {
  const isAudioExt = /\.(m4a|mp3|wav|ogg|aac|flac|opus)$/i.test(file.name);
  const isVideoExt = /\.(mp4|webm|mov|mkv|avi|3gp|m4v)$/i.test(file.name);
  const isImageExt = /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)$/i.test(file.name);

  if (file.type.startsWith('image/') || isImageExt) return 'image';
  if (file.type.startsWith('video/') || isVideoExt) return 'video';
  if (file.type.startsWith('audio/') || isAudioExt) return 'audio';
  return 'file';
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

  if (file.type === 'image/gif') {
    throw new Error('GIF_TOO_LARGE');
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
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
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);

        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.85);

        if (compressedBase64.length > 1000000) {
          reject(new Error('IMAGE_STILL_TOO_LARGE'));
        } else {
          resolve(compressedBase64);
        }
      };
      img.onerror = (error) => reject(error);
    };
    reader.onerror = (error) => reject(error);
  });
};

function formatFriendlySendError(error: any, t: TFunction): string {
  if (!error) return t('errors.messageSendFailed');
  if (error.message === 'OFFLINE_SEND_FAILED') {
    return t(
      'errors.offlineSendFailed',
      "Vous êtes hors ligne. Vérifiez votre connexion puis réessayez."
    );
  }
  if (error.message === 'GIF_TOO_LARGE') {
    return t('errors.gifTooLarge');
  }
  if (error.message === 'IMAGE_STILL_TOO_LARGE') {
    return t('errors.imageTooComplex');
  }
  if (typeof error.message === 'string' && error.message.startsWith('UPLOAD_ERROR:')) {
    return error.message.replace('UPLOAD_ERROR:', '').trim();
  }
  if (
    typeof error.message === 'string' &&
    (/failed to fetch/i.test(error.message) ||
      /networkerror/i.test(error.message) ||
      /load failed/i.test(error.message))
  ) {
    return t(
      'errors.networkSendFailed',
      'Erreur réseau lors de l’envoi du message.'
    );
  }
  return t('errors.messageSendFailed');
}

function resolveAuthorName(
  user: any,
  currentUserProfile: any,
  users: any[]
): string {
  const currentProfile = users?.find((u) => u.id === user?.id);
  return (
    currentUserProfile?.username ||
    currentUserProfile?.display_name ||
    currentProfile?.username ||
    currentProfile?.display_name ||
    user?.user_metadata?.username ||
    user?.user_metadata?.display_name ||
    user?.email?.split('@')[0] ||
    'Utilisateur'
  );
}

async function executeSendAttempt({
  tempId,
  retryContext,
  user,
  currentUserProfile,
  users,
  onConfirmed,
  t,
}: {
  tempId: string;
  retryContext: OptimisticRetryContext;
  user: any;
  currentUserProfile: any;
  users: any[];
  onConfirmed?: (message: any) => void;
  t: TFunction;
}): Promise<boolean> {
  const store = useAppStore.getState();
  const {
    channelId,
    serverId,
    isDM,
    textToSend,
    files,
    gifUrl,
    forcedType,
    pollData,
    replyingTo,
  } = retryContext;

  const activeControl: ActiveUploadControl = {
    controller: new AbortController(),
    cancelled: false,
    uploadedPaths: [],
  };
  activeUploadControls.set(tempId, activeControl);

  const isAborted = () =>
    activeControl.cancelled || activeControl.controller.signal.aborted;

  const totalUploadBytes = files.reduce((sum, f) => sum + (f?.size || 0), 0);
  let lastProgressUiUpdateAt = 0;
  let lastReportedPct = -1;

  const pushUploadProgress = (
    loadedBytes: number,
    fileName: string,
    fileIndex: number,
    force = false
  ) => {
    if (isAborted()) return;
    const total = Math.max(1, totalUploadBytes);
    const clampedLoaded = Math.min(total, Math.max(0, loadedBytes));
    const pct = Math.min(100, Math.max(0, Math.round((clampedLoaded / total) * 100)));
    const now = Date.now();
    if (
      !force &&
      pct !== 100 &&
      pct === lastReportedPct &&
      now - lastProgressUiUpdateAt < 80
    ) {
      return;
    }
    if (!force && pct !== 100 && now - lastProgressUiUpdateAt < 80 && Math.abs(pct - lastReportedPct) < 2) {
      return;
    }
    lastProgressUiUpdateAt = now;
    lastReportedPct = pct;

    useAppStore.getState().updateOptimisticMessage(channelId, tempId, (item) => ({
      ...item,
      message: {
        ...item.message,
        _uploadProgress: pct,
        _uploadLoadedBytes: clampedLoaded,
        _uploadTotalBytes: totalUploadBytes,
        _uploadCurrentFile: fileName,
        _uploadFileIndex: fileIndex + 1,
        _uploadFileCount: files.length,
      },
    }));
  };

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('OFFLINE_SEND_FAILED');
    }

    const attachmentsArray: any[] = [];
    const uploadedCache = { ...retryContext.uploadedAttachmentsByIndex };

    if (files.length > 0) {
      const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseConfig();
      const accessToken = await getFreshAccessToken();

      let completedBytesOffset = 0;
      for (let i = 0; i < files.length; i++) {
        if (isAborted()) {
          const abortErr = new Error('UPLOAD_CANCELLED');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        const currentFile = files[i];

        if (uploadedCache[i]) {
          completedBytesOffset += currentFile?.size || 0;
          attachmentsArray.push(uploadedCache[i]);
          pushUploadProgress(completedBytesOffset, currentFile?.name || 'file', i, true);
          continue;
        }

        pushUploadProgress(completedBytesOffset, currentFile?.name || 'file', i, true);

        const hasExt = currentFile.name.includes('.');
        const fileExt = hasExt ? currentFile.name.split('.').pop() : 'bin';
        const fileName = `${Math.random().toString(36).slice(2)}.${fileExt}`;
        const filePath = `${channelId}/${fileName}`;

        let uploadedUrl = '';
        let uploadError: any = null;

        try {
          await uploadToSupabaseStorageWithProgress({
            supabaseUrl,
            supabaseAnonKey,
            accessToken,
            bucket: 'chat-attachments',
            path: filePath,
            file: currentFile,
            contentType: currentFile.type || undefined,
            signal: activeControl.controller.signal,
            onProgress: (loaded) => {
              pushUploadProgress(
                completedBytesOffset + loaded,
                currentFile.name || 'file',
                i
              );
            },
          });
          activeControl.uploadedPaths.push(filePath);
        } catch (err: any) {
          if (err?.name === 'AbortError' || err?.message === 'UPLOAD_CANCELLED' || isAborted()) {
            throw err;
          }
          uploadError = err;
        }

        if (isAborted()) {
          const abortErr = new Error('UPLOAD_CANCELLED');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        if (uploadError) {
          if (currentFile.type.startsWith('image/')) {
            console.warn(
              'Storage upload failed, falling back to base64 compression',
              uploadError
            );
            uploadedUrl = await processImageForSupabase(currentFile);
          } else {
            console.error(
              'Storage upload failed for non-image file',
              uploadError
            );
            const friendlyMsg = formatStorageUploadError(uploadError, t, {
              file: currentFile,
              bucket: 'chat-attachments',
              maxMb: 20,
            });
            throw new Error(`UPLOAD_ERROR:${friendlyMsg}`);
          }
        } else {
          const {
            data: { publicUrl },
          } = supabase.storage.from('chat-attachments').getPublicUrl(filePath);
          uploadedUrl = publicUrl;
        }

        completedBytesOffset += currentFile?.size || 0;
        pushUploadProgress(completedBytesOffset, currentFile?.name || 'file', i, true);

        const attachmentType = forcedType || detectAttachmentKind(currentFile);
        const isSpoiler = Boolean(retryContext.fileSpoilers?.[i]);
        const uploadedObj = {
          url: uploadedUrl,
          type: attachmentType,
          name: currentFile.name || 'file',
          size: currentFile.size || 0,
          ...(isSpoiler ? { spoiler: true } : {}),
        };
        uploadedCache[i] = uploadedObj;
        attachmentsArray.push(uploadedObj);

        // Cache partial upload progress in store so a retry skips finished files
        store.updateOptimisticMessage(channelId, tempId, (item) => ({
          ...item,
          retryContext: {
            ...item.retryContext,
            uploadedAttachmentsByIndex: {
              ...item.retryContext.uploadedAttachmentsByIndex,
              [i]: uploadedObj,
            },
          },
        }));
      }
    } else if (gifUrl) {
      attachmentsArray.push({
        url: gifUrl,
        type: forcedType || 'image',
        name: 'gif',
        size: 0,
      });
    }

    if (isAborted()) {
      const abortErr = new Error('UPLOAD_CANCELLED');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (pollData) {
      attachmentsArray.push({
        type: 'poll',
        data: pollData,
      });
    }

    const messageData: any = {
      author_id: user.id,
      content: textToSend.trim() || '',
      attachments: attachmentsArray,
    };

    if (isDM) {
      messageData.dm_id = channelId;
    } else {
      messageData.channel_id = channelId;
      messageData.server_id = serverId;
    }

    if (replyingTo?.id) {
      messageData.reply_to = replyingTo.id;
    }

    const tableName = isDM ? 'dm_messages' : 'messages';
    const { data: newMessage, error: insertError } = await supabase
      .from(tableName)
      .insert(messageData)
      .select()
      .maybeSingle();

    if (insertError || !newMessage) {
      throw insertError || new Error('Failed to send message');
    }

    activeUploadControls.delete(tempId);

    const authorName = resolveAuthorName(user, currentUserProfile, users);
    const enrichedMessage = { ...newMessage, author_name: authorName };

    // Confirm real message first, then remove optimistic placeholder seamlessly
    onConfirmed?.(enrichedMessage);
    useAppStore.getState().removeOptimisticMessage(channelId, tempId, true);

    // Update last_message_at for unread tracking
    const timestamp = new Date().toISOString();
    if (isDM) {
      await supabase
        .from('dms')
        .update({ last_message_at: timestamp })
        .eq('id', channelId);
    } else {
      await supabase
        .from('channels')
        .update({ last_message_at: timestamp })
        .eq('id', channelId);
    }

    const eventName = isDM ? 'new-dm-message' : 'new-message';
    socket.emit(eventName, enrichedMessage);

    // --- MENTION & NOTIFICATION LOGIC ---
    try {
      const mentionedUserIds = new Set<string>();

      if (!isDM && textToSend.includes('@')) {
        const mentionRegex = /@(?:"([^"]+)"|([a-zA-Z0-9_.\-]+))/g;
        let match;

        while ((match = mentionRegex.exec(textToSend)) !== null) {
          const rawUsername = match[1] || match[2];
          if (!rawUsername) continue;

          const username = rawUsername;

          if (username.toLowerCase() === 'everyone') {
            users.forEach((u) => {
              if (u.id !== user.id) mentionedUserIds.add(u.id);
            });
            continue;
          }

          let mentionedUser = users?.find(
            (u) =>
              (u.username || '').toLowerCase() === username.toLowerCase() ||
              (u.display_name || '').toLowerCase() === username.toLowerCase()
          );

          if (!mentionedUser) {
            const globalMatches = Object.values(
              useAppStore.getState().globalProfiles || {}
            ).find(
              (u: any) =>
                (u.username || '').toLowerCase() === username.toLowerCase() ||
                (u.display_name || '').toLowerCase() === username.toLowerCase()
            );
            if (globalMatches) mentionedUser = globalMatches;
          }

          if (!mentionedUser) {
            const filterVal = username.includes(' ') ? `"${username}"` : username;
            const { data } = await supabase
              .from('profiles')
              .select('id, username, display_name')
              .or(`username.ilike.${filterVal},display_name.ilike.${filterVal}`)
              .maybeSingle();
            if (data) mentionedUser = data;
          }

          if (mentionedUser && mentionedUser.id !== user.id) {
            mentionedUserIds.add(mentionedUser.id);
          }
        }

        if (mentionedUserIds.size > 0) {
          let serverName = 'Serveur';
          let channelName = 'salon';

          try {
            const cachedServerEntry = serverId
              ? useAppStore.getState().serverDataCache[serverId]
              : undefined;
            if (cachedServerEntry?.server?.name) {
              serverName = cachedServerEntry.server.name;
            } else if (serverId) {
              const { data: sInfo } = await supabase
                .from('servers')
                .select('name')
                .eq('id', serverId)
                .maybeSingle();
              if (sInfo?.name) serverName = sInfo.name;
            }
            const cachedChannel = cachedServerEntry?.channels?.find(
              (c: any) => c.id === channelId
            );
            if (cachedChannel?.name) {
              channelName = cachedChannel.name;
            } else if (channelId) {
              const { data: cInfo } = await supabase
                .from('channels')
                .select('name')
                .eq('id', channelId)
                .maybeSingle();
              if (cInfo?.name) channelName = cInfo.name;
            }
          } catch (err) {
            console.error('Failed to fetch context names for notification', err);
          }

          for (const targetId of Array.from(mentionedUserIds)) {
            const { error: notifErr } = await supabase
              .from('notifications')
              .insert({
                user_id: targetId,
                type: 'mention',
                data: {
                  author_id: user.id,
                  author_name: authorName,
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
              console.error('❌ [Db Notifications] Mention insert failed:', notifErr);
            }
          }
        }
      }

      if (
        replyingTo &&
        replyingTo.author_id !== user.id &&
        !mentionedUserIds.has(replyingTo.author_id)
      ) {
        let serverName = 'Serveur';
        let channelName = 'salon';

        if (!isDM) {
          try {
            const cachedServerEntry = serverId
              ? useAppStore.getState().serverDataCache[serverId]
              : undefined;
            if (cachedServerEntry?.server?.name) {
              serverName = cachedServerEntry.server.name;
            } else if (serverId) {
              const { data: sInfo } = await supabase
                .from('servers')
                .select('name')
                .eq('id', serverId)
                .maybeSingle();
              if (sInfo?.name) serverName = sInfo.name;
            }
            const cachedChannel = cachedServerEntry?.channels?.find(
              (c: any) => c.id === channelId
            );
            if (cachedChannel?.name) {
              channelName = cachedChannel.name;
            } else if (channelId) {
              const { data: cInfo } = await supabase
                .from('channels')
                .select('name')
                .eq('id', channelId)
                .maybeSingle();
              if (cInfo?.name) channelName = cInfo.name;
            }
          } catch (err) {
            console.error('Failed to fetch context names for notification', err);
          }
        }

        const { error: notifErr } = await supabase.from('notifications').insert({
          user_id: replyingTo.author_id,
          type: 'reply',
          data: {
            author_id: user.id,
            author_name: authorName,
            content:
              textToSend.slice(0, 200) ||
              (files.length > 0 ? '📎 Fichier' : 'Message'),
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
          console.error('❌ [Db Notifications] Reply insert failed:', notifErr);
        }
      }

      if (isDM) {
        const { data: dmData } = await supabase
          .from('dms')
          .select('participants')
          .eq('id', channelId)
          .maybeSingle();
        if (dmData && dmData.participants) {
          const recipients = dmData.participants.filter(
            (p: string) => p !== user.id
          );
          if (recipients.length > 0) {
            for (const targetId of recipients) {
              if (replyingTo && replyingTo.author_id === targetId) continue;

              const { error: notifErr } = await supabase
                .from('notifications')
                .insert({
                  user_id: targetId,
                  type: 'dm',
                  data: {
                    author_id: user.id,
                    author_name: authorName,
                    content:
                      textToSend.slice(0, 200) ||
                      (files.length > 0 ? '📎 Fichier' : 'Message'),
                    channel_id: channelId,
                    message_id: newMessage.id,
                    is_dm: true,
                  },
                  read: false,
                  notified: false,
                });
              if (notifErr) {
                console.error(
                  '❌ [Db Notifications] DM recipient insert failed:',
                  notifErr
                );
              }
            }
          }
        }
      }
    } catch (notifErr) {
      console.error('Error creating notifications:', notifErr);
    }

    return true;
  } catch (error: any) {
    const wasCancelled =
      isAborted() ||
      error?.name === 'AbortError' ||
      error?.message === 'UPLOAD_CANCELLED';
    activeUploadControls.delete(tempId);

    if (wasCancelled) {
      useAppStore.getState().removeOptimisticMessage(channelId, tempId, true);
      return false;
    }

    console.error('Error sending message:', error);
    const friendlyError = formatFriendlySendError(error, t);
    useAppStore.getState().updateOptimisticMessage(channelId, tempId, (item) => ({
      ...item,
      status: 'failed',
      errorMessage: friendlyError,
      message: {
        ...item.message,
        _optimisticStatus: 'failed',
        _optimisticError: friendlyError,
      },
    }));
    return false;
  }
}

export async function sendMessageOptimistic({
  channelId,
  serverId,
  isDM,
  user,
  currentUserProfile,
  users,
  textToSend,
  files,
  previewUrls = [],
  fileSpoilers = [],
  gifUrl = null,
  forcedType,
  pollData,
  replyingTo,
  onConfirmed,
  t,
}: {
  channelId: string;
  serverId: string;
  isDM: boolean;
  user: any;
  currentUserProfile: any;
  users: any[];
  textToSend: string;
  files: File[];
  previewUrls?: (string | null)[];
  fileSpoilers?: boolean[];
  gifUrl?: string | null;
  forcedType?: string;
  pollData?: any;
  replyingTo?: any | null;
  onConfirmed?: (message: any) => void;
  t: TFunction;
}): Promise<boolean> {
  const tempId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const authorName = resolveAuthorName(user, currentUserProfile, users);

  const optimisticAttachments: any[] = [];
  const ownedPreviewUrls: string[] = [];

  files.forEach((f, idx) => {
    const kind = forcedType || detectAttachmentKind(f);
    const localPreview = previewUrls[idx] || null;
    const isSpoiler = Boolean(fileSpoilers[idx]);
    if (localPreview) ownedPreviewUrls.push(localPreview);
    optimisticAttachments.push({
      url: localPreview || '',
      type: kind,
      name: f.name || 'file',
      size: f.size || 0,
      ...(isSpoiler ? { spoiler: true } : {}),
      _isLocalPreview: true,
    });
  });

  if (gifUrl) {
    optimisticAttachments.push({
      url: gifUrl,
      type: forcedType || 'image',
      name: 'gif',
      size: 0,
    });
  }

  if (pollData) {
    optimisticAttachments.push({
      type: 'poll',
      data: pollData,
    });
  }

  const retryContext: OptimisticRetryContext = {
    channelId,
    serverId,
    isDM,
    textToSend,
    files,
    uploadedAttachmentsByIndex: {},
    gifUrl,
    forcedType,
    pollData,
    replyingTo: replyingTo || null,
    previewUrls: ownedPreviewUrls,
    fileSpoilers,
  };

  const totalBytes = files.reduce((sum, f) => sum + (f?.size || 0), 0);

  const item: OptimisticMessageItem = {
    tempId,
    channelId,
    isDM,
    status: 'sending',
    message: {
      id: tempId,
      ...(isDM
        ? { dm_id: channelId }
        : { channel_id: channelId, server_id: serverId }),
      author_id: user.id,
      author_name: authorName,
      author_avatar: currentUserProfile?.avatar_url || user?.user_metadata?.avatar_url || '',
      content: textToSend.trim(),
      attachments: optimisticAttachments,
      reply_to: replyingTo?.id || null,
      created_at: new Date().toISOString(),
      _optimisticStatus: 'sending',
      ...(files.length > 0
        ? {
            _uploadProgress: 0,
            _uploadLoadedBytes: 0,
            _uploadTotalBytes: totalBytes,
            _uploadCurrentFile: files[0]?.name || 'file',
            _uploadFileIndex: 1,
            _uploadFileCount: files.length,
          }
        : {}),
    },
    retryContext,
  };

  useAppStore.getState().addOptimisticMessage(item);

  return executeSendAttempt({
    tempId,
    retryContext,
    user,
    currentUserProfile,
    users,
    onConfirmed,
    t,
  });
}

export async function retryOptimisticMessage({
  channelId,
  tempId,
  user,
  currentUserProfile,
  users = [],
  onConfirmed,
  t,
}: {
  channelId: string;
  tempId: string;
  user: any;
  currentUserProfile: any;
  users?: any[];
  onConfirmed?: (message: any) => void;
  t: TFunction;
}): Promise<boolean> {
  const existing = (useAppStore.getState().optimisticMessages[channelId] || []).find(
    (item) => item.tempId === tempId
  );
  if (!existing || existing.status === 'sending') return false;

  useAppStore.getState().updateOptimisticMessage(channelId, tempId, (item) => ({
    ...item,
    status: 'sending',
    errorMessage: undefined,
    message: {
      ...item.message,
      _optimisticStatus: 'sending',
      _optimisticError: undefined,
    },
  }));

  return executeSendAttempt({
    tempId,
    retryContext: existing.retryContext,
    user,
    currentUserProfile,
    users,
    onConfirmed,
    t,
  });
}
