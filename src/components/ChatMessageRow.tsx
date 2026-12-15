import React, { lazy, Suspense } from 'react';
import clsx from 'clsx';
import { format, isToday, isYesterday } from 'date-fns';
import {
  FileIcon,
  Download,
  Pencil,
  Trash2,
  SmilePlus,
  Reply,
  Loader2,
  Pin,
  Bell,
  Plus,
  Flag,
  RotateCcw,
  Eye,
  EyeOff,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import UserAvatar from './ui/UserAvatar';
import { Tooltip } from './ui/Tooltip';
import VoicePlayer from './VoicePlayer';
import PollDisplay from './PollDisplay';
import MessageContent from './MessageContent';
import InlineMessageEditor from './InlineMessageEditor';
import { getCleanPlainSnippet } from '../lib/messageSnippet';
import {
  detectPreviewableKind,
  downloadFile,
  type PreviewableFileInfo,
} from '../lib/downloadFile';

const EmojiPicker = lazy(() => import('emoji-picker-react'));

export interface ResolvedRowUser {
  username: string;
  avatarUrl: string;
  status: string;
  bio: string;
  color: string;
}

export interface ChatMessageRowProps {
  msg: any;
  isFirst: boolean;
  showHeader: boolean;
  showDaySeparator: boolean;
  dayLabel: string | null;
  showNewSeparator: boolean;
  userData: ResolvedRowUser;
  repliedMsg: any | null;
  replyUserData: ResolvedRowUser | null;
  isReplyDeleted: boolean;
  currentUserId?: string;
  isMessageAuthor: boolean;
  canDelete: boolean;
  hasPinPermission: boolean;
  isHighlighted: boolean;
  isEditing: boolean;
  editContent: string;
  editInputRef: React.RefObject<HTMLTextAreaElement | null>;
  isMobileActionActive: boolean;
  activePickerMode: 'quick' | 'full' | null;
  emojiPickerDirection: 'up' | 'down';
  emojiPickerRef: React.RefObject<HTMLDivElement | null>;
  reportStatus?: string;
  selectedServerId: string | null;
  usersMap: Record<string, any>;
  dateFormat: string;
  timeFormat: string;
  displayMode?: 'comfortable' | 'compact';
  fontSize?: 14 | 15 | 16;
  onMessageContextMenu: (e: React.MouseEvent, msg: any) => void;
  onAuthorContextMenu: (e: React.MouseEvent, userId: string, username: string) => void;
  onSelectUser: (user: { id: string } & ResolvedRowUser) => void;
  onScrollToMessage: (messageId: string) => void;
  onEmojiPickerToggle: (e: React.MouseEvent, msgId: string) => void;
  onOpenFullEmojiPicker: (e: React.MouseEvent, msgId: string) => void;
  onCloseEmojiPickers: () => void;
  onReaction: (msgId: string, emoji: string, currentReactions: any) => void;
  onReply: (msg: any) => void;
  onPin: (msgId: string, isPinned: boolean) => void;
  onEditStart: (msg: any) => void;
  onEditChange: (value: string) => void;
  onEditSave: (msgId: string) => void;
  onEditCancel: () => void;
  onReport: (msg: any) => void;
  onDelete: (msgId: string, skipConfirm?: boolean) => void;
  onPreviewImage: (url: string) => void;
  onPreviewFile?: (file: PreviewableFileInfo) => void;
  onRetryOptimistic: (tempId: string) => void;
  onRemoveOptimistic: (tempId: string) => void;
  onCancelOptimistic?: (tempId: string) => void;
  onTouchStartMessage: (msgId: string) => void;
  onTouchEndOrMoveMessage: () => void;
  onClickMessage: (msgId: string) => void;
  getReactionTooltip: (userIds: string[]) => string;
}

function formatUploadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Ko';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

function areChatRowPropsEqual(prev: ChatMessageRowProps, next: ChatMessageRowProps) {
  if (
    prev.msg !== next.msg ||
    prev.repliedMsg !== next.repliedMsg ||
    prev.isReplyDeleted !== next.isReplyDeleted ||
    prev.isFirst !== next.isFirst ||
    prev.showHeader !== next.showHeader ||
    prev.showDaySeparator !== next.showDaySeparator ||
    prev.dayLabel !== next.dayLabel ||
    prev.showNewSeparator !== next.showNewSeparator ||
    prev.currentUserId !== next.currentUserId ||
    prev.isMessageAuthor !== next.isMessageAuthor ||
    prev.canDelete !== next.canDelete ||
    prev.hasPinPermission !== next.hasPinPermission ||
    prev.isHighlighted !== next.isHighlighted ||
    prev.isEditing !== next.isEditing ||
    prev.editContent !== next.editContent ||
    prev.isMobileActionActive !== next.isMobileActionActive ||
    prev.activePickerMode !== next.activePickerMode ||
    prev.emojiPickerDirection !== next.emojiPickerDirection ||
    prev.reportStatus !== next.reportStatus ||
    prev.selectedServerId !== next.selectedServerId ||
    prev.dateFormat !== next.dateFormat ||
    prev.timeFormat !== next.timeFormat ||
    prev.displayMode !== next.displayMode ||
    prev.fontSize !== next.fontSize ||
    prev.getReactionTooltip !== next.getReactionTooltip
  ) {
    return false;
  }

  if (
    prev.userData.username !== next.userData.username ||
    prev.userData.avatarUrl !== next.userData.avatarUrl ||
    prev.userData.status !== next.userData.status ||
    prev.userData.color !== next.userData.color ||
    prev.userData.bio !== next.userData.bio
  ) {
    return false;
  }

  if (!!prev.replyUserData !== !!next.replyUserData) return false;
  if (
    prev.replyUserData &&
    next.replyUserData &&
    (prev.replyUserData.username !== next.replyUserData.username ||
      prev.replyUserData.avatarUrl !== next.replyUserData.avatarUrl ||
      prev.replyUserData.color !== next.replyUserData.color)
  ) {
    return false;
  }

  return true;
}

const ChatMessageRow = React.memo(function ChatMessageRow({
  msg,
  isFirst,
  showHeader,
  showDaySeparator,
  dayLabel,
  showNewSeparator,
  userData,
  repliedMsg,
  replyUserData,
  isReplyDeleted,
  currentUserId,
  isMessageAuthor,
  canDelete,
  hasPinPermission,
  isHighlighted,
  isEditing,
  editContent,
  editInputRef,
  isMobileActionActive,
  activePickerMode,
  emojiPickerDirection,
  emojiPickerRef,
  reportStatus,
  selectedServerId,
  usersMap,
  dateFormat,
  timeFormat,
  displayMode = 'comfortable',
  fontSize = 15,
  onMessageContextMenu,
  onAuthorContextMenu,
  onSelectUser,
  onScrollToMessage,
  onEmojiPickerToggle,
  onOpenFullEmojiPicker,
  onCloseEmojiPickers,
  onReaction,
  onReply,
  onPin,
  onEditStart,
  onEditChange,
  onEditSave,
  onEditCancel,
  onReport,
  onDelete,
  onPreviewImage,
  onPreviewFile,
  onRetryOptimistic,
  onRemoveOptimistic,
  onCancelOptimistic,
  onTouchStartMessage,
  onTouchEndOrMoveMessage,
  onClickMessage,
  getReactionTooltip,
}: ChatMessageRowProps) {
  const { t } = useTranslation();
  const isCompact = displayMode === 'compact';
  const optimisticStatus = msg._optimisticStatus as 'sending' | 'failed' | undefined;
  const optimisticError = msg._optimisticError as string | undefined;
  const uploadProgress =
    typeof msg._uploadProgress === 'number' ? msg._uploadProgress : null;
  const uploadLoadedBytes =
    typeof msg._uploadLoadedBytes === 'number' ? msg._uploadLoadedBytes : 0;
  const uploadTotalBytes =
    typeof msg._uploadTotalBytes === 'number' ? msg._uploadTotalBytes : 0;
  const uploadCurrentFile = msg._uploadCurrentFile as string | undefined;
  const uploadFileIndex =
    typeof msg._uploadFileIndex === 'number' ? msg._uploadFileIndex : 1;
  const uploadFileCount =
    typeof msg._uploadFileCount === 'number' ? msg._uploadFileCount : 1;
  const hasUploadProgress =
    optimisticStatus === 'sending' && uploadProgress !== null;
  const [revealedSpoilers, setRevealedSpoilers] = React.useState<{
    msgId: string;
    indices: Record<number, boolean>;
  }>({ msgId: msg.id, indices: {} });

  const toggleRevealSpoiler = (idx: number, reveal: boolean) => {
    setRevealedSpoilers((prev) => ({
      msgId: msg.id,
      indices: {
        ...(prev.msgId === msg.id ? prev.indices : {}),
        [idx]: reveal,
      },
    }));
  };

  return (
    <div className="flex flex-col">
      {showDaySeparator && dayLabel && (
        <div className="flex items-center gap-4 my-6 px-4">
          <div className="h-[1px] flex-1 bg-zinc-700/50"></div>
          <span className="text-xs font-bold text-zinc-500 uppercase tracking-wider bg-zinc-800 px-2">
            {dayLabel}
          </span>
          <div className="h-[1px] flex-1 bg-zinc-700/50"></div>
        </div>
      )}

      {showNewSeparator && (
        <div className="flex items-center gap-2 my-4 px-4">
          <div className="h-[1px] flex-1 bg-red-500/50"></div>
          <span className="text-[10px] font-bold text-red-500 uppercase tracking-widest bg-zinc-800 px-2 flex items-center gap-1">
            <Bell className="w-3 h-3" /> {t('chatArea.newMessages')}
          </span>
          <div className="h-[1px] flex-2 bg-red-500/50"></div>
        </div>
      )}

      <div className={clsx('px-4', isCompact ? 'pb-0' : 'pb-0.5')}>
        <div
          id={`message-${msg.id}`}
          onContextMenu={(e) => {
            if (!optimisticStatus) onMessageContextMenu(e, msg);
          }}
          className={clsx(
            'relative group flex flex-col px-2 pr-2 md:pr-24 -mx-2 rounded transition-colors duration-300',
            isCompact ? 'py-0' : 'py-0.5',
            showHeader && !showDaySeparator && !isFirst && (isCompact ? 'mt-1' : 'mt-3'),
            optimisticStatus === 'sending' && (hasUploadProgress ? 'opacity-95' : 'opacity-70'),
            optimisticStatus === 'failed' && 'bg-red-500/10 border border-red-500/30',
            isHighlighted
              ? 'bg-indigo-500/25 ring-2 ring-indigo-400/70 shadow-[0_0_20px_rgba(99,102,241,0.18)]'
              : isMobileActionActive
              ? 'bg-zinc-700/50 md:bg-transparent md:hover:bg-zinc-700/30'
              : !optimisticStatus && 'md:hover:bg-zinc-700/30'
          )}
          onTouchStart={() => {
            if (!optimisticStatus) onTouchStartMessage(msg.id);
          }}
          onTouchEnd={onTouchEndOrMoveMessage}
          onTouchMove={onTouchEndOrMoveMessage}
          onClick={() => onClickMessage(msg.id)}
        >
          {repliedMsg && replyUserData ? (
            <div
              onClick={(e) => {
                e.stopPropagation();
                onScrollToMessage(repliedMsg.id);
              }}
              className={clsx(
                "flex items-center gap-2 text-xs text-zinc-400 mb-0.5 relative cursor-pointer hover:text-zinc-200 group/reply before:content-[''] before:absolute before:-left-8 before:top-1/2 before:w-6 before:h-4 before:border-l-2 before:border-t-2 before:border-zinc-600 before:rounded-tl-md",
                isCompact ? 'ml-[52px]' : 'ml-12 mb-1'
              )}
            >
              <UserAvatar user={replyUserData} size="xs" showStatus={false} />
              <span className="font-medium group-hover/reply:underline" style={{ color: replyUserData.color }}>
                @{replyUserData.username}
              </span>
              <span className="truncate max-w-md opacity-80">
                {getCleanPlainSnippet(repliedMsg.content || '') || (repliedMsg.attachments?.length ? `[${t('chatArea.attachedFile', 'Fichier joint')}]` : '')}
              </span>
            </div>
          ) : (
            isReplyDeleted && (
              <div
                className={clsx(
                  "flex items-center gap-2 text-xs text-zinc-500 italic mb-1 relative before:content-[''] before:absolute before:-left-8 before:top-1/2 before:w-6 before:h-4 before:border-l-2 before:border-t-2 before:border-zinc-700 before:rounded-tl-md",
                  isCompact ? 'ml-[52px]' : 'ml-12'
                )}
              >
                <span>{t('chatArea.originalMessageDeleted', "Message d'origine supprimé")}</span>
              </div>
            )
          )}

          <div className={clsx('flex', isCompact ? 'gap-2' : 'gap-4')}>
            {showHeader ? (
              isCompact ? (
                <div className="w-11 flex-shrink-0 text-[11px] font-mono text-zinc-500 text-right pt-0.5 select-none tabular-nums">
                  {format(new Date(msg.created_at), timeFormat)}
                </div>
              ) : (
                <div
                  className="mt-0.5 cursor-pointer"
                  onClick={() => onSelectUser({ id: msg.author_id, ...userData })}
                  onContextMenu={(e) => onAuthorContextMenu(e, msg.author_id, userData.username)}
                >
                  <UserAvatar user={userData} size="lg" showStatus={false} />
                </div>
              )
            ) : (
              <div
                className={clsx(
                  'flex-shrink-0 text-zinc-500 flex items-center gap-1 select-none',
                  isCompact
                    ? 'w-11 text-[11px] font-mono justify-end pt-0.5 tabular-nums'
                    : 'w-10 text-xs justify-center pt-1 text-center',
                  isMobileActionActive ? 'opacity-100 md:opacity-0 md:group-hover:opacity-100' : 'opacity-0 md:group-hover:opacity-100'
                )}
              >
                {format(new Date(msg.created_at), timeFormat)}
              </div>
            )}

            <div className="flex-1 min-w-0">
              {showHeader && (
                <div className={clsx('flex items-baseline gap-2', isCompact ? 'mb-0' : 'mb-1')}>
                  <span
                    className={clsx('font-medium cursor-pointer hover:underline', isCompact && 'text-sm')}
                    style={{ color: userData.color }}
                    onClick={() => onSelectUser({ id: msg.author_id, ...userData })}
                    onContextMenu={(e) => onAuthorContextMenu(e, msg.author_id, userData.username)}
                  >
                    {userData.username}
                  </span>
                  {!isCompact && (
                    <span className="text-xs text-zinc-400 flex items-center gap-1">
                      {isToday(new Date(msg.created_at))
                        ? `${t('chatArea.today')} ${format(new Date(msg.created_at), timeFormat)}`
                        : isYesterday(new Date(msg.created_at))
                        ? `${t('chatArea.yesterday')} ${format(new Date(msg.created_at), timeFormat)}`
                        : format(new Date(msg.created_at), `${dateFormat} ${timeFormat}`)}
                      {optimisticStatus === 'sending' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300 ml-1">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>{t('chatArea.sending', 'Envoi...')}</span>
                        </span>
                      )}
                    </span>
                  )}
                  {isCompact && optimisticStatus === 'sending' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>{t('chatArea.sending', 'Envoi...')}</span>
                    </span>
                  )}
                </div>
              )}

              {isEditing ? (
                <InlineMessageEditor
                  messageId={msg.id}
                  value={editContent}
                  inputRef={editInputRef}
                  usersMap={usersMap}
                  serverId={selectedServerId}
                  isDM={false}
                  onChange={onEditChange}
                  onSave={onEditSave}
                  onCancel={onEditCancel}
                />
              ) : (
                <>
                  {msg.content && (
                    <div className="text-zinc-300 break-words">
                      <MessageContent
                        content={msg.content}
                        usersMap={usersMap}
                        serverId={selectedServerId}
                        isEdited={!!msg.is_edited}
                        editedLabel={t('chatArea.edited')}
                        fontSize={fontSize}
                        compact={isCompact}
                        onPreviewImage={onPreviewImage}
                      />
                    </div>
                  )}

                  {msg.attachments && Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-2 items-start">
                      {msg.attachments.map((attachment: any, i: number) => {
                        let renderType = attachment.type || '';

                        if (renderType.startsWith('image/') || renderType === 'image') {
                          renderType = 'image';
                        } else if (
                          renderType.startsWith('audio/') ||
                          renderType.startsWith('voice/') ||
                          renderType === 'audio' ||
                          renderType === 'voice'
                        ) {
                          renderType = 'audio';
                        } else if (renderType.startsWith('video/') || renderType === 'video') {
                          renderType = 'video';
                        }

                        if (!['image', 'audio', 'video', 'voice', 'poll'].includes(renderType)) {
                          const url = attachment.url || '';
                          const name = attachment.name || '';
                          const isAudio =
                            /\.(m4a|mp3|wav|ogg|aac|flac|opus|amr|3gp|caf|m4r)(\?.*)?$/i.test(url) ||
                            /\.(m4a|mp3|wav|ogg|aac|flac|opus|amr|3gp|caf|m4r)$/i.test(name);
                          const isImage =
                            /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)(\?.*)?$/i.test(url) ||
                            /\.(png|jpg|jpeg|gif|webp|bmp|heic|tiff|svg)$/i.test(name);
                          const isVideo =
                            /\.(mp4|webm|mov|mkv|avi|3gp|m4v)(\?.*)?$/i.test(url) ||
                            /\.(mp4|webm|mov|mkv|avi|3gp|m4v)$/i.test(name);

                          if (isAudio) renderType = 'audio';
                          else if (isImage) renderType = 'image';
                          else if (isVideo) renderType = 'video';
                          else renderType = 'file';
                        }

                        const isMultiple = msg.attachments.length > 1;
                        const isSpoiler = Boolean(attachment.spoiler);
                        const isSpoilerRevealed =
                          revealedSpoilers.msgId === msg.id &&
                          Boolean(revealedSpoilers.indices[i]);
                        const shouldMaskSpoiler = isSpoiler && !isSpoilerRevealed;
                        const wrapperClass =
                          renderType === 'poll'
                            ? 'w-full max-w-md'
                            : renderType === 'file' || renderType === 'audio' || renderType === 'voice'
                            ? 'w-full max-w-sm'
                            : '';

                        return (
                          <div key={i} className={wrapperClass}>
                            {renderType === 'image' && attachment.url ? (
                              <div
                                className={
                                  attachment._isLocalPreview
                                    ? 'relative group/att cursor-pointer inline-block rounded-md overflow-hidden'
                                    : `relative group/att cursor-pointer inline-block overflow-hidden ${isMultiple ? 'min-h-[140px] min-w-[140px]' : 'min-h-[200px] min-w-[200px]'} bg-zinc-900/50 rounded-md animate-pulse`
                                }
                                onClick={(e) => {
                                  if (shouldMaskSpoiler) {
                                    e.stopPropagation();
                                    toggleRevealSpoiler(i, true);
                                    return;
                                  }
                                  onPreviewImage(attachment.url);
                                }}
                              >
                                <img
                                  src={attachment.url}
                                  alt={attachment.name || 'Attachment'}
                                  className={`${isMultiple ? 'max-w-xs max-h-64' : 'max-w-sm max-h-80'} rounded-md object-contain transition-all duration-200 ${
                                    shouldMaskSpoiler
                                      ? 'blur-2xl scale-105 brightness-50 pointer-events-none select-none'
                                      : 'hover:opacity-90'
                                  }`}
                                  loading="lazy"
                                  onLoad={(e) => {
                                    const target = e.target as HTMLImageElement;
                                    target.parentElement?.classList.remove(
                                      'animate-pulse',
                                      'min-h-[140px]',
                                      'min-w-[140px]',
                                      'min-h-[200px]',
                                      'min-w-[200px]',
                                      'bg-zinc-900/50'
                                    );
                                  }}
                                />
                                {shouldMaskSpoiler && (
                                  <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/35">
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/90 border border-zinc-600/80 text-xs font-bold tracking-widest text-zinc-100 uppercase shadow-lg">
                                      <EyeOff className="w-3.5 h-3.5 text-zinc-300" />
                                      {t('messageInput.spoilerBadge', 'SPOILER')}
                                    </span>
                                  </div>
                                )}
                                {isSpoiler && isSpoilerRevealed && (
                                  <Tooltip content={t('chatArea.hideSpoiler', 'Masquer le spoiler')} side="top">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleRevealSpoiler(i, false);
                                      }}
                                      className="absolute top-2 right-2 p-1.5 rounded-full bg-zinc-900/85 hover:bg-zinc-900 text-zinc-200 border border-zinc-700 opacity-0 group-hover/att:opacity-100 transition-opacity shadow"
                                    >
                                      <EyeOff className="w-3.5 h-3.5" />
                                    </button>
                                  </Tooltip>
                                )}
                              </div>
                            ) : shouldMaskSpoiler && renderType !== 'poll' ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleRevealSpoiler(i, true);
                                }}
                                className="flex items-center justify-center gap-2 bg-zinc-900/85 hover:bg-zinc-900 border border-zinc-700/80 rounded-md px-4 py-3 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer"
                              >
                                <EyeOff className="w-4 h-4 text-zinc-400" />
                                <span className="uppercase tracking-wider">
                                  {t('messageInput.spoilerBadge', 'SPOILER')}
                                </span>
                                <span className="text-zinc-400 font-normal">
                                  — {t('chatArea.clickToRevealAttachment', 'Cliquer pour afficher')}
                                </span>
                              </button>
                            ) : renderType === 'video' && attachment.url ? (
                              <video
                                src={attachment.url}
                                controls
                                className={`${isMultiple ? 'max-w-xs max-h-64' : 'max-w-sm max-h-80'} rounded-md bg-zinc-900/50 outline-none hover:ring-2 hover:ring-indigo-500/50 transition-all`}
                              />
                            ) : (renderType === 'audio' || renderType === 'voice') && attachment.url ? (
                              <VoicePlayer url={attachment.url} filename={attachment.name} />
                            ) : renderType === 'poll' ? (
                              <PollDisplay
                                messageId={msg.id}
                                pollData={attachment.data}
                                isDM={false}
                                isAuthor={isMessageAuthor}
                              />
                            ) : attachment.url ? (() => {
                              const fileName = attachment.name || t('chatArea.attachedFile');
                              const previewKind = detectPreviewableKind(
                                attachment.name,
                                attachment.mimeType,
                                attachment.url
                              );
                              const canPreview = Boolean(previewKind && onPreviewFile);
                              const handleOpenPreview = () => {
                                if (!previewKind || !onPreviewFile) return;
                                onPreviewFile({
                                  url: attachment.url,
                                  name: fileName,
                                  size: attachment.size,
                                  mimeType: attachment.mimeType,
                                  kind: previewKind,
                                });
                              };
                              const handleDownloadClick = (e: React.MouseEvent) => {
                                e.stopPropagation();
                                void downloadFile(attachment.url, attachment.name || 'download');
                              };

                              return (
                                <div
                                  onClick={canPreview ? handleOpenPreview : handleDownloadClick}
                                  className="flex items-center gap-3 bg-zinc-900/50 p-3 rounded-md max-w-sm hover:bg-zinc-900 transition-colors border border-zinc-700 cursor-pointer group/file"
                                  title={
                                    canPreview
                                      ? t('filePreview.previewFile', 'Aperçu du fichier')
                                      : t('filePreview.downloadFile', 'Télécharger le fichier')
                                  }
                                >
                                  <div className="bg-indigo-500/20 p-2 rounded shrink-0">
                                    <FileIcon className="w-6 h-6 text-indigo-400" />
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium text-zinc-200 truncate group-hover/file:text-white">
                                      {fileName}
                                    </div>
                                    <div className="text-xs text-zinc-500 flex items-center gap-2">
                                      <span>
                                        {attachment.size
                                          ? (attachment.size / 1024 / 1024).toFixed(2) + ' MB'
                                          : t('chatArea.unknown')}
                                      </span>
                                      {canPreview && (
                                        <span className="text-[10px] font-medium text-indigo-400">
                                          • {t('filePreview.previewBadge', 'Aperçu')}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {canPreview && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleOpenPreview();
                                        }}
                                        className="p-1.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-indigo-400 transition-colors"
                                        title={t('filePreview.preview', 'Prévisualiser')}
                                      >
                                        <Eye className="w-4 h-4" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={handleDownloadClick}
                                      className="p-1.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 transition-colors"
                                      title={t('imageModal.download', 'Télécharger')}
                                    >
                                      <Download className="w-4 h-4" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })() : (
                              <div className="flex items-center gap-3 bg-zinc-900/50 p-3 rounded-md max-w-sm border border-zinc-700/80">
                                <div className="bg-indigo-500/20 p-2 rounded shrink-0">
                                  <FileIcon className="w-6 h-6 text-indigo-400" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="text-sm font-medium text-zinc-200 truncate">
                                    {attachment.name || t('chatArea.attachedFile')}
                                  </div>
                                  <div className="text-xs text-zinc-500">
                                    {attachment.size ? (attachment.size / 1024 / 1024).toFixed(2) + ' MB' : t('chatArea.unknown')}
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {msg.reactions && Object.keys(msg.reactions).length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {Object.entries(msg.reactions).map(([emoji, users]: [string, any]) => {
                        if (!Array.isArray(users) || users.length === 0) return null;
                        const hasReacted = !!currentUserId && users.includes(currentUserId);
                        const reactionUsernames = getReactionTooltip(users);
                        return (
                          <button
                            key={emoji}
                            onClick={() => onReaction(msg.id, emoji, msg.reactions)}
                            title={reactionUsernames}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-base font-medium transition-colors ${
                              hasReacted
                                ? 'bg-indigo-500/30 text-indigo-300 border border-indigo-500/50'
                                : 'bg-zinc-700/50 text-zinc-300 border border-transparent hover:bg-zinc-700'
                            }`}
                          >
                            <span>{emoji}</span>
                            <span>{users.length}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {hasUploadProgress ? (
                    <div className="mt-2 max-w-sm rounded-md bg-zinc-900/90 border border-zinc-700/80 px-3 py-2 shadow-sm">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 min-w-0 text-zinc-200">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 shrink-0" />
                          <span className="truncate font-medium">
                            {uploadFileCount > 1 ? `(${uploadFileIndex}/${uploadFileCount}) ` : ''}
                            {uploadCurrentFile || t('chatArea.uploadingFile', 'Envoi du fichier...')}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-semibold text-indigo-300 tabular-nums">
                            {uploadProgress}%
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onCancelOptimistic) {
                                onCancelOptimistic(msg.id);
                              } else {
                                onRemoveOptimistic(msg.id);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-red-500/20 text-zinc-300 hover:text-red-300 border border-zinc-700 hover:border-red-500/40 text-[11px] font-medium transition-colors"
                          >
                            <X className="w-3 h-3" />
                            {t('chatArea.cancelUpload', 'Annuler')}
                          </button>
                        </div>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-indigo-500 transition-[width] duration-150 ease-out"
                          style={{ width: `${Math.max(2, Math.min(100, uploadProgress))}%` }}
                        />
                      </div>
                      {uploadTotalBytes > 0 && (
                        <div className="mt-1 flex items-center justify-between text-[10px] text-zinc-400 tabular-nums">
                          <span>
                            {formatUploadBytes(uploadLoadedBytes)} / {formatUploadBytes(uploadTotalBytes)}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    !showHeader &&
                    optimisticStatus === 'sending' && (
                      <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-indigo-300">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>{t('chatArea.sending', 'Envoi...')}</span>
                      </div>
                    )
                  )}

                  {optimisticStatus === 'failed' && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-red-400">
                      <span>{optimisticError || t('chatArea.sendFailed', "Échec de l'envoi")}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRetryOptimistic(msg.id);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 text-red-200 font-semibold transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {t('chatArea.retrySend', 'Réessayer')}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveOptimistic(msg.id);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-700/60 hover:bg-zinc-700 text-zinc-300 transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                        {t('chatArea.deleteFailed', 'Supprimer')}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {!isEditing && !optimisticStatus && (
            <div
              className={clsx(
                'absolute right-4 -top-3 transition-opacity bg-zinc-800 border border-zinc-700 rounded-md shadow-sm flex items-center overflow-visible z-10',
                activePickerMode !== null
                  ? 'opacity-100 ring-2 ring-indigo-500/30'
                  : isMobileActionActive
                  ? 'opacity-100 ring-1 ring-zinc-600 shadow-md md:opacity-0 md:group-hover:opacity-100'
                  : 'opacity-0 md:group-hover:opacity-100'
              )}
            >
              <div className="relative" ref={activePickerMode !== null ? emojiPickerRef : null}>
                <Tooltip content={t('chatArea.addReaction')} side="top">
                  <button
                    onClick={(e) => onEmojiPickerToggle(e, msg.id)}
                    className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 transition-colors rounded-l-md"
                  >
                    <SmilePlus className="w-4 h-4" />
                  </button>
                </Tooltip>

                {activePickerMode === 'quick' && (
                  <div
                    className={`absolute right-0 z-50 shadow-xl ring-1 ring-zinc-700 rounded-lg overflow-hidden flex items-center bg-zinc-800 p-1 ${
                      emojiPickerDirection === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'
                    }`}
                  >
                    {QUICK_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        onClick={() => {
                          onReaction(msg.id, emoji, msg.reactions);
                          onCloseEmojiPickers();
                        }}
                        className="p-2 hover:bg-zinc-700 rounded text-xl transition-transform hover:scale-110"
                      >
                        {emoji}
                      </button>
                    ))}
                    <div className="w-px h-6 bg-zinc-700 mx-1"></div>
                    <Tooltip content={t('chatArea.moreEmojis')} side="top">
                      <button
                        onClick={(e) => onOpenFullEmojiPicker(e, msg.id)}
                        className="p-2 hover:bg-zinc-700 rounded text-zinc-400 hover:text-zinc-200 transition-colors"
                      >
                        <Plus className="w-5 h-5" />
                      </button>
                    </Tooltip>
                  </div>
                )}

                {activePickerMode === 'full' && (
                  <div
                    className={`absolute right-0 z-50 shadow-xl ring-1 ring-zinc-700 rounded-lg overflow-hidden ${
                      emojiPickerDirection === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'
                    }`}
                  >
                    <Suspense
                      fallback={
                        <div className="w-[250px] h-[300px] bg-zinc-800 rounded-lg flex items-center justify-center">
                          <Loader2 className="w-6 h-6 text-indigo-500 animate-spin" />
                        </div>
                      }
                    >
                      <EmojiPicker
                        theme={'dark' as any}
                        onEmojiClick={(emojiData: any) => {
                          onReaction(msg.id, emojiData.emoji, msg.reactions);
                          onCloseEmojiPickers();
                        }}
                        lazyLoadEmojis={true}
                        height={350}
                        width={280}
                        searchPlaceholder={t('chatArea.searchPlaceholder')}
                        skinTonesDisabled={true}
                        previewConfig={{ showPreview: false }}
                        style={{ '--epr-emoji-size': '22px' } as any}
                      />
                    </Suspense>
                  </div>
                )}
              </div>

              <Tooltip content={t('chatArea.replyingTo')} side="top">
                <button
                  onClick={() => onReply(msg)}
                  className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 transition-colors"
                >
                  <Reply className="w-4 h-4" />
                </button>
              </Tooltip>

              {hasPinPermission && (
                <Tooltip content={msg.is_pinned ? t('chatArea.cancel') : t('chatArea.pinMessage')} side="top">
                  <button
                    onClick={() => onPin(msg.id, msg.is_pinned)}
                    className={`p-1.5 hover:bg-zinc-700 transition-colors ${
                      msg.is_pinned ? 'text-indigo-400' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Pin className="w-4 h-4" />
                  </button>
                </Tooltip>
              )}

              {isMessageAuthor && (
                <Tooltip content={t('chatArea.editMessage')} side="top">
                  <button
                    onClick={() => onEditStart(msg)}
                    className="p-1.5 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-700 transition-colors"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                </Tooltip>
              )}

              {!isMessageAuthor && (
                <Tooltip
                  content={
                    reportStatus === 'resolved'
                      ? t('reports.status.resolved')
                      : reportStatus === 'dismissed'
                      ? t('reports.status.dismissed')
                      : reportStatus === 'pending'
                      ? t('reports.status.pending')
                      : t('reports.report')
                  }
                  side="top"
                >
                  <button
                    onClick={() => onReport(msg)}
                    className={clsx(
                      'p-1.5 transition-colors',
                      reportStatus ? 'text-emerald-400 cursor-default' : 'text-zinc-400 hover:text-amber-400 hover:bg-zinc-700'
                    )}
                  >
                    <Flag className="w-4 h-4" />
                  </button>
                </Tooltip>
              )}

              {canDelete && (
                <Tooltip
                  content={t('chatArea.deleteMessageWithShift', 'Supprimer (Maj + Clic pour supprimer sans confirmation)')}
                  side="top"
                >
                  <button
                    onClick={(e) => onDelete(msg.id, e.shiftKey)}
                    className="p-1.5 text-red-400 hover:text-red-300 hover:bg-zinc-700 transition-colors rounded-r-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}, areChatRowPropsEqual);

export default ChatMessageRow;
