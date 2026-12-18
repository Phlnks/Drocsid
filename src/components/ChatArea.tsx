import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import clsx from 'clsx';
import { supabase } from '../supabase';
import { useAuthStore } from '../store/authStore';
import { useAppStore } from '../store/appStore';
import { useInstanceStore } from '../store/instanceStore';
import { Hash, Volume2, Volume1, VolumeX, ArrowDown, Users, ArrowLeft, Check, CheckCheck, Pin, Bell, Plus, MessageSquare } from 'lucide-react';
import { format, isToday, isYesterday } from 'date-fns';
import { fr, enUS, es } from 'date-fns/locale';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import MessageInput from './MessageInput';
import VoiceParticipants from './VoiceParticipants';
import SearchBar from './ui/SearchBar';
import UserProfileModal from './ui/UserProfileModal';
import UserContextMenu from './ui/UserContextMenu';
import MessageContextMenu from './ui/MessageContextMenu';
import ChatMessageRow from './ChatMessageRow';
import ImageModal from './ui/ImageModal';
import FilePreviewModal from './ui/FilePreviewModal';
import PromptModal from './ui/PromptModal';
import ConfirmModal from './ui/ConfirmModal';
import PinnedMessagesPopover from './PinnedMessagesPopover';
import { playMessageSound } from '../lib/sounds';
import socket from '../lib/socket';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../lib/useEscapeKey';
import { cancelOptimisticUpload, retryOptimisticMessage } from '../lib/sendMessage';
import type { PreviewableFileInfo } from '../lib/downloadFile';
import { isImageAttachment } from '../lib/attachmentUtils';
import { Tooltip } from './ui/Tooltip';
import StreamChatHideButton from './ui/StreamChatHideButton';

const INITIAL_FIRST_ITEM_INDEX = 1000000;
const GAP_QUERY_LIMIT = 150;

export default function ChatArea() {
  const { t, i18n } = useTranslation();
  const { user, setCurrentUserProfile: setLocalProfile, currentUserProfile } = useAuthStore();
  const { 
    selectedChannelId, 
    selectedServerId, 
    setSelectedChannelId,
    serverChannels,
    serverDataCache,
    ensureServerData,
    globalProfiles,
    ensureProfilesLoaded,
    upsertChannelInCache,
    isRightSidebarOpen, 
    setIsRightSidebarOpen, 
    setIsMobileNavOpen, 
    connectedVoiceChannelId, 
    highlightedMessageId: globalHighlightedMessageId, 
    setHighlightedMessageId: setGlobalHighlightedMessageId, 
    appSettings,
    voiceVolume,
    setVoiceVolume,
    isVoiceVolumeMuted,
    setIsVoiceVolumeMuted,
    addNotification,
    optimisticMessages,
    removeOptimisticMessage
  } = useAppStore();
  const [showVolumeSlider, setShowVolumeSlider] = useState(false);
  const [{ items: messages, firstItemIndex }, setMessageWindow] = useState<{
    items: any[];
    firstItemIndex: number;
  }>({ items: [], firstItemIndex: INITIAL_FIRST_ITEM_INDEX });
  const setMessages = useCallback((updater: any[] | ((prev: any[]) => any[])) => {
    setMessageWindow((state) => {
      const nextItems = typeof updater === 'function' ? updater(state.items) : updater;
      return nextItems === state.items ? state : { ...state, items: nextItems };
    });
  }, []);
  const [reportedMessages, setReportedMessages] = useState<Record<string, string>>({});
  const [fetchedChannel, setFetchedChannel] = useState<any>(null);
  const cachedServerEntry = selectedServerId ? serverDataCache[selectedServerId] : undefined;
  const server = cachedServerEntry?.server ?? null;
  const serverRoles = useMemo(() => cachedServerEntry?.roles ?? [], [cachedServerEntry?.roles]);
  const serverMembers = useMemo(() => cachedServerEntry?.members ?? [], [cachedServerEntry?.members]);
  const currentUserMember = useMemo(
    () => (user?.id ? serverMembers.find((m: any) => m.user_id === user.id) ?? null : null),
    [serverMembers, user?.id]
  );
  const channel = useMemo(() => {
    if (!selectedChannelId) return null;
    const fromCache = cachedServerEntry?.channels?.find((c: any) => c.id === selectedChannelId);
    return fromCache ?? fetchedChannel;
  }, [cachedServerEntry?.channels, selectedChannelId, fetchedChannel]);
  const usersMap = globalProfiles;
  const [isInitialLoading, setIsInitialLoading] = useState(true);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [mobileActionMessageId, setMobileActionMessageId] = useState<string | null>(null);
  const touchTimerRef = useRef<any>(null);
  const [editContent, setEditContent] = useState('');
  const editInputRef = useRef<HTMLTextAreaElement>(null);

  const editingMessageIdRef = useRef(editingMessageId);
  editingMessageIdRef.current = editingMessageId;

  useEffect(() => {
    if (!editingMessageId) return;
    let rafId = 0;
    let attempts = 0;

    const focusEditBox = () => {
      const el = editInputRef.current;
      if (el) {
        el.focus();
        const length = el.value.length;
        el.setSelectionRange(length, length);
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
        requestAnimationFrame(() => {
          document.getElementById(`message-${editingMessageId}`)?.scrollIntoView({
            block: 'nearest',
            behavior: 'smooth',
          });
        });
        return;
      }
      if (attempts < 12) {
        attempts += 1;
        rafId = requestAnimationFrame(focusEditBox);
      }
    };

    focusEditBox();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [editingMessageId]);

  const handleEditContentChange = useCallback((nextValue: string) => {
    setEditContent(nextValue);
  }, []);
  const [showEmojiPicker, setShowEmojiPicker] = useState<string | null>(null);
  const [showFullEmojiPicker, setShowFullEmojiPicker] = useState<string | null>(null);
  const [emojiPickerDirection, setEmojiPickerDirection] = useState<'up' | 'down'>('up');
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const showEmojiPickerRef = useRef(showEmojiPicker);
  showEmojiPickerRef.current = showEmojiPicker;
  const showFullEmojiPickerRef = useRef(showFullEmojiPicker);
  showFullEmojiPickerRef.current = showFullEmojiPicker;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if ((showEmojiPicker || showFullEmojiPicker) && emojiPickerRef.current && !emojiPickerRef.current.contains(event.target as Node)) {
        setShowEmojiPicker(null);
        setShowFullEmojiPicker(null);
      }
    };

    if (showEmojiPicker || showFullEmojiPicker) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showEmojiPicker, showFullEmojiPicker]);

  const handleEmojiPickerToggle = useCallback((e: React.MouseEvent, msgId: string) => {
    e.preventDefault();
    e.stopPropagation();
    
    if (showEmojiPickerRef.current === msgId || showFullEmojiPickerRef.current === msgId) {
      setShowEmojiPicker(null);
      setShowFullEmojiPicker(null);
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const windowHeight = window.innerHeight;
      const spaceAbove = rect.top;
      const spaceBelow = windowHeight - rect.bottom;
      const pickerHeight = 360;

      if (spaceAbove < pickerHeight + 10 && spaceBelow > pickerHeight) {
        setEmojiPickerDirection('down');
      } else {
        setEmojiPickerDirection('up');
      }
      setShowEmojiPicker(msgId);
    }
  }, []);
  const [selectedUser, setSelectedUser] = useState<any>(null);
  const [replyingTo, setReplyingTo] = useState<any>(null);
  const [contextMenu, setContextMenu] = useState<{ userId: string, username: string, x: number, y: number } | null>(null);
  const [messageContextMenu, setMessageContextMenu] = useState<{ message: any, x: number, y: number } | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [typingUsers, setTypingUsers] = useState<any[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const showScrollButtonRef = useRef(false);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    showScrollButtonRef.current = showScrollButton;
    if (!showScrollButton) {
      setUnreadCount(0);
    }
  }, [showScrollButton]);

  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<PreviewableFileInfo | null>(null);
  const [reportTargetMsg, setReportTargetMsg] = useState<any | null>(null);
  const [deleteConfirmMsg, setDeleteConfirmMsg] = useState<any | null>(null);
  const [lastReadTimestamp, setLastReadTimestamp] = useState<number | null>(null);
  const [unreadBannerDismissed, setUnreadBannerDismissed] = useState(false);
  const [manualUnreadMessageId, setManualUnreadMessageId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [isFetchingMore, setIsFetchingMore] = useState(false);
  const [isDetachedHistory, setIsDetachedHistory] = useState(false);
  const [repliedMessagesMap, setRepliedMessagesMap] = useState<Record<string, any | null>>({});

  const channelOptimisticItems = selectedChannelId
    ? (optimisticMessages[selectedChannelId] || [])
    : [];

  const displayMessages = useMemo(() => {
    if (channelOptimisticItems.length === 0) return messages;
    const existingIds = new Set(messages.map((m) => m.id));
    const pending = channelOptimisticItems
      .map((item) => item.message)
      .filter((m) => !existingIds.has(m.id));
    return pending.length > 0 ? [...messages, ...pending] : messages;
  }, [messages, channelOptimisticItems]);

  const messagesById = useMemo(() => {
    const map = new Map<string, any>();
    displayMessages.forEach((m) => map.set(m.id, m));
    return map;
  }, [displayMessages]);

  const firstUnreadIndex = useMemo(() => {
    if (unreadBannerDismissed) return -1;
    if (manualUnreadMessageId) {
      const idx = displayMessages.findIndex((m) => m.id === manualUnreadMessageId);
      if (idx !== -1) return idx;
    }
    if (!lastReadTimestamp) return -1;
    return displayMessages.findIndex(
      (m) =>
        !m._optimisticStatus &&
        new Date(m.created_at).getTime() > lastReadTimestamp &&
        m.author_id !== user?.id
    );
  }, [displayMessages, lastReadTimestamp, manualUnreadMessageId, unreadBannerDismissed, user?.id]);

  const firstUnreadMessage = firstUnreadIndex !== -1 ? displayMessages[firstUnreadIndex] : null;
  const firstUnreadId = firstUnreadMessage?.id ?? null;

  const unreadMessagesCount = useMemo(() => {
    if (firstUnreadIndex === -1) return 0;
    if (manualUnreadMessageId) {
      return Math.max(1, displayMessages.length - firstUnreadIndex);
    }
    if (!lastReadTimestamp) return 0;
    return displayMessages.filter(
      (m) =>
        !m._optimisticStatus &&
        new Date(m.created_at).getTime() > lastReadTimestamp &&
        m.author_id !== user?.id
    ).length;
  }, [displayMessages, firstUnreadIndex, lastReadTimestamp, manualUnreadMessageId, user?.id]);

  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const messagesRef = useRef<any[]>([]);
  messagesRef.current = messages;
  const displayMessagesRef = useRef<any[]>([]);
  displayMessagesRef.current = messages.length === displayMessages.length ? messages : displayMessages;
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeJumpRef = useRef<number>(0);
  const fetchedReplyIdsRef = useRef<Set<string>>(new Set());
  const explicitMarkUnreadRef = useRef(false);
  const hasInitialUnreadsRef = useRef(false);
  const hasSeenNonBottomRef = useRef(false);
  const unreadBannerDismissedRef = useRef(false);
  const isDetachedHistoryRef = useRef(false);
  isDetachedHistoryRef.current = isDetachedHistory;
  const updateLastReadRef = useRef<(() => Promise<void>) | null>(null);
  const reloadLatestRef = useRef<(() => Promise<void>) | null>(null);
  const selectedChannelIdRef = useRef(selectedChannelId);
  selectedChannelIdRef.current = selectedChannelId;
  const pendingGlobalHighlightRef = useRef<string | null>(globalHighlightedMessageId);
  pendingGlobalHighlightRef.current = globalHighlightedMessageId;
  const prevOptimisticCountRef = useRef(0);

  useEffect(() => {
    if (channelOptimisticItems.length > prevOptimisticCountRef.current && displayMessagesRef.current.length > 0) {
      setTimeout(() => {
        virtuosoRef.current?.scrollToIndex({
          index: Math.max(0, displayMessagesRef.current.length - 1),
          align: 'end',
          behavior: 'smooth',
        });
      }, 40);
    }
    prevOptimisticCountRef.current = channelOptimisticItems.length;
  }, [channelOptimisticItems.length, selectedChannelId]);

  const loadMore = async () => {
    if (!hasMore || isFetchingMore || messagesRef.current.length === 0 || !selectedChannelId) return;
    const channelAtRequest = selectedChannelId;
    setIsFetchingMore(true);
    const oldestTimestamp = messagesRef.current[0].created_at;

    try {
      const { data: moreMessages, error } = await supabase
        .from('messages')
        .select('*')
        .eq('channel_id', channelAtRequest)
        .lt('created_at', oldestTimestamp)
        .order('created_at', { ascending: false })
        .limit(50);

      if (selectedChannelIdRef.current !== channelAtRequest) return;

      if (error) {
        console.error('Error loading older messages:', error);
        return;
      }

      if (moreMessages && moreMessages.length > 0) {
        const sorted = [...moreMessages].reverse();
        sorted.forEach((m) => seenMessageIdsRef.current.add(m.id));
        const authorIds = Array.from(new Set(sorted.map((m: any) => m.author_id).filter(Boolean)));
        if (authorIds.length > 0) {
          void ensureProfilesLoaded(authorIds);
        }

        setMessageWindow((state) => {
          const existingIds = new Set(state.items.map((m) => m.id));
          const toPrepend = sorted.filter((m) => !existingIds.has(m.id));
          if (toPrepend.length === 0) return state;
          return {
            items: [...toPrepend, ...state.items],
            firstItemIndex: Math.max(0, state.firstItemIndex - toPrepend.length),
          };
        });
        if (moreMessages.length < 50) setHasMore(false);
      } else {
        setHasMore(false);
      }
    } catch (err) {
      console.error('Error loading older messages:', err);
    } finally {
      if (selectedChannelIdRef.current === channelAtRequest) {
        setIsFetchingMore(false);
      }
    }
  };

  const scrollToBottom = () => {
    if (isDetachedHistoryRef.current) {
      void reloadLatestRef.current?.();
      return;
    }
    if (displayMessagesRef.current.length === 0) return;
    virtuosoRef.current?.scrollToIndex({ index: Math.max(0, displayMessagesRef.current.length - 1), align: 'end', behavior: 'smooth' });
  };

  const triggerHighlight = useCallback((messageId: string) => {
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    setHighlightedMessageId(messageId);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMessageId((curr) => (curr === messageId ? null : curr));
    }, 2500);
  }, []);

  const scrollToFirstUnread = () => {
    if (firstUnreadIndex === -1 || !virtuosoRef.current) return;
    virtuosoRef.current.scrollToIndex({ index: firstUnreadIndex, align: 'start', behavior: 'smooth' });
    if (firstUnreadMessage) {
      triggerHighlight(firstUnreadMessage.id);
    }
  };

  const performScrollToLoadedMessage = useCallback(
    (messageId: string, jumpId: number) => {
      const idx = displayMessagesRef.current.findIndex((m) => m.id === messageId);
      if (idx === -1 || !virtuosoRef.current) return false;

      virtuosoRef.current.scrollToIndex({
        index: idx,
        align: 'center',
        behavior: 'auto',
      });

      setTimeout(() => {
        if (activeJumpRef.current !== jumpId) return;
        const refinedIdx = displayMessagesRef.current.findIndex((m) => m.id === messageId);
        if (refinedIdx !== -1) {
          virtuosoRef.current?.scrollToIndex({
            index: refinedIdx,
            align: 'center',
            behavior: 'smooth',
          });
        }
      }, 90);

      triggerHighlight(messageId);
      return true;
    },
    [triggerHighlight]
  );

  const scrollToMessage = useCallback(
    async (messageId: string) => {
      if (!messageId || !selectedChannelId) return;
      const channelAtRequest = selectedChannelId;
      const jumpId = ++activeJumpRef.current;

      if (performScrollToLoadedMessage(messageId, jumpId)) {
        return;
      }

      try {
        const { data: targetMsg, error: targetErr } = await supabase
          .from('messages')
          .select('*')
          .eq('id', messageId)
          .eq('channel_id', channelAtRequest)
          .maybeSingle();

        if (activeJumpRef.current !== jumpId || selectedChannelIdRef.current !== channelAtRequest) return;

        if (targetErr) {
          console.error('Error fetching jump target message:', targetErr);
          return;
        }

        if (!targetMsg) {
          addNotification(
            t('chatArea.messageNotFound', "Message d'origine introuvable."),
            'info'
          );
          return;
        }

        const oldestLoadedTimestamp = messagesRef.current[0]?.created_at;
        const newestLoadedTimestamp = messagesRef.current[messagesRef.current.length - 1]?.created_at;
        const targetMs = new Date(targetMsg.created_at).getTime();
        const isBeforeCurrentWindow =
          Boolean(oldestLoadedTimestamp) && targetMs <= new Date(oldestLoadedTimestamp).getTime();

        const beforeQuery = supabase
          .from('messages')
          .select('*')
          .eq('channel_id', channelAtRequest)
          .lt('created_at', targetMsg.created_at)
          .order('created_at', { ascending: false })
          .limit(15);

        let gapQuery = supabase
          .from('messages')
          .select('*')
          .eq('channel_id', channelAtRequest)
          .gte('created_at', targetMsg.created_at)
          .order('created_at', { ascending: true })
          .limit(GAP_QUERY_LIMIT);

        if (isBeforeCurrentWindow && oldestLoadedTimestamp) {
          gapQuery = gapQuery.lte('created_at', oldestLoadedTimestamp);
        }

        const [
          { data: beforeMessages, error: beforeError },
          { data: gapMessages, error: gapError },
        ] = await Promise.all([beforeQuery, gapQuery]);

        if (activeJumpRef.current !== jumpId || selectedChannelIdRef.current !== channelAtRequest) return;

        if (beforeError || gapError) {
          console.error('Error loading context around message:', beforeError || gapError);
          return;
        }

        const fetchedMap = new Map<string, any>();
        for (const m of (beforeMessages || []).slice().reverse()) fetchedMap.set(m.id, m);
        fetchedMap.set(targetMsg.id, targetMsg);
        for (const m of gapMessages || []) fetchedMap.set(m.id, m);

        const combinedFetched = Array.from(fetchedMap.values()).sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        );

        combinedFetched.forEach((m) => seenMessageIdsRef.current.add(m.id));
        const authorIds = Array.from(new Set(combinedFetched.map((m: any) => m.author_id).filter(Boolean)));
        if (authorIds.length > 0) {
          void ensureProfilesLoaded(authorIds);
        }

        const gapWasCapped = (gapMessages || []).length >= GAP_QUERY_LIMIT;
        const jumpedForwardPastDetached =
          isDetachedHistoryRef.current &&
          Boolean(newestLoadedTimestamp) &&
          targetMs > new Date(newestLoadedTimestamp).getTime();

        if (gapWasCapped) {
          isDetachedHistoryRef.current = true;
          setIsDetachedHistory(true);
          setShowScrollButton(true);
          setHasMore((beforeMessages || []).length >= 15);
          setMessageWindow({
            items: combinedFetched,
            firstItemIndex: INITIAL_FIRST_ITEM_INDEX,
          });
        } else if (jumpedForwardPastDetached) {
          isDetachedHistoryRef.current = false;
          setIsDetachedHistory(false);
          setHasMore((beforeMessages || []).length >= 15);
          setMessageWindow({
            items: combinedFetched,
            firstItemIndex: INITIAL_FIRST_ITEM_INDEX,
          });
        } else {
          if ((beforeMessages || []).length < 15) {
            setHasMore(false);
          }
          setMessageWindow((state) => {
            const newMap = new Map(state.items.map((m) => [m.id, m]));
            combinedFetched.forEach((m) => newMap.set(m.id, m));
            const merged = Array.from(newMap.values()).sort(
              (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
            );
            const oldFirstId = state.items[0]?.id;
            const oldFirstIdx = oldFirstId ? merged.findIndex((m) => m.id === oldFirstId) : 0;
            const prependedCount = oldFirstIdx > 0 ? oldFirstIdx : 0;
            return {
              items: merged,
              firstItemIndex: Math.max(0, state.firstItemIndex - prependedCount),
            };
          });
        }

        let attempts = 0;
        const tryScroll = () => {
          if (activeJumpRef.current !== jumpId) return;
          if (performScrollToLoadedMessage(messageId, jumpId)) return;
          attempts++;
          if (attempts < 25) {
            setTimeout(tryScroll, 40);
          }
        };
        setTimeout(tryScroll, 40);
      } catch (err) {
        console.error('Error jumping to message:', err);
      }
    },
    [selectedChannelId, performScrollToLoadedMessage, addNotification, t, ensureProfilesLoaded]
  );

  useEffect(() => {
    if (!globalHighlightedMessageId || isInitialLoading) return;
    const targetId = globalHighlightedMessageId;
    setGlobalHighlightedMessageId(null);
    scrollToMessage(targetId);
  }, [globalHighlightedMessageId, isInitialLoading, scrollToMessage, setGlobalHighlightedMessageId]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedChannelId || messages.length === 0) return;

    const loadedIds = new Set(messages.map((m) => m.id));
    const missingReplyIds = Array.from(
      new Set(
        messages
          .map((m) => m.reply_to)
          .filter(
            (id): id is string =>
              !!id && !loadedIds.has(id) && !fetchedReplyIdsRef.current.has(id)
          )
      )
    );

    if (missingReplyIds.length === 0) return;
    missingReplyIds.forEach((id) => fetchedReplyIdsRef.current.add(id));

    let cancelled = false;
    supabase
      .from('messages')
      .select('*')
      .eq('channel_id', selectedChannelId)
      .in('id', missingReplyIds)
      .then(({ data }) => {
        if (cancelled) return;
        const foundById = new Map((data || []).map((m: any) => [m.id, m]));
        setRepliedMessagesMap((prev) => {
          const next = { ...prev };
          for (const id of missingReplyIds) {
            next[id] = foundById.get(id) ?? null;
          }
          return next;
        });

        const currentProfiles = useAppStore.getState().globalProfiles;
        const missingAuthorIds = Array.from(
          new Set(
            (data || [])
              .map((m: any) => m.author_id)
              .filter((aid: string) => aid && !currentProfiles[aid])
          )
        );
        if (missingAuthorIds.length > 0) {
          void ensureProfilesLoaded(missingAuthorIds);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [messages, selectedChannelId, ensureProfilesLoaded]);

  const handleEditStart = useCallback((msg: any) => {
    if (!msg || msg._localStatus || msg.is_system) return;
    const isNonTextAttachmentOnly =
      msg.type === 'poll' ||
      msg.type === 'audio' ||
      (Array.isArray(msg.attachments) &&
        msg.attachments.some((a: any) => a?.type === 'poll' || a?.type === 'voice'));
    if (isNonTextAttachmentOnly && (!msg.content || !msg.content.trim())) return;

    setEditingMessageId(msg.id);
    setEditContent(msg.content || '');
  }, []);

  const handleEditCancel = useCallback(() => {
    setEditingMessageId(null);
    window.dispatchEvent(new CustomEvent('drocsid:focus-message-input'));
  }, []);

  const handleEditLastMessage = useCallback(() => {
    const activeUserId = user?.id;
    if (!activeUserId) return;

    if (editingMessageIdRef.current) {
      editInputRef.current?.focus();
      return;
    }

    const list = displayMessagesRef.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      const hasNonEditableType =
        m.type === 'poll' ||
        m.type === 'audio' ||
        (Array.isArray(m.attachments) &&
          m.attachments.some((a: any) => a?.type === 'poll' || a?.type === 'voice'));
      if (
        m.author_id === activeUserId &&
        !m._localStatus &&
        !m.is_system &&
        !hasNonEditableType &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0
      ) {
        handleEditStart(m);
        virtuosoRef.current?.scrollToIndex({
          index: i,
          align: i >= list.length - 5 ? 'end' : 'center',
          behavior: 'smooth',
        });
        return;
      }
    }
  }, [user?.id, handleEditStart]);

  useEscapeKey(showVolumeSlider, () => setShowVolumeSlider(false), 40);
  useEscapeKey(!!(showEmojiPicker || showFullEmojiPicker), () => {
    setShowEmojiPicker(null);
    setShowFullEmojiPicker(null);
  }, 40);
  useEscapeKey(!!mobileActionMessageId, () => setMobileActionMessageId(null), 20);
  useEscapeKey(!!editingMessageId, handleEditCancel, 10);
  useEscapeKey(!!replyingTo, () => setReplyingTo(null), 5);

  const userId = user?.id;
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const localMessageHandlerRef = useRef<((msg: any) => void) | null>(null);

  const handleLocalMessageSent = useCallback((message: any) => {
    localMessageHandlerRef.current?.(message);
  }, []);

  useEffect(() => {
    if (!selectedServerId || !userId || selectedChannelId) return;
    void ensureServerData(selectedServerId, { currentUserId: userId });
  }, [selectedServerId, selectedChannelId, userId, ensureServerData]);

  useEffect(() => {
    if (!selectedChannelId || !selectedServerId || !userId) return;

    let isCancelled = false;
    seenMessageIdsRef.current = new Set();
    fetchedReplyIdsRef.current = new Set();
    activeJumpRef.current++;

    // Reset state immediately to prevent flickering when changing channels
    setHasMore(true);
    setIsFetchingMore(false);
    setIsDetachedHistory(false);
    isDetachedHistoryRef.current = false;
    setIsInitialLoading(true);
    setFetchedChannel(null);
    setMessageWindow({ items: [], firstItemIndex: INITIAL_FIRST_ITEM_INDEX });
    setRepliedMessagesMap({});
    setHighlightedMessageId(null);
    setEditingMessageId(null);
    setEditContent('');
    setReplyingTo(null);
    setShowPins(false);
    setTypingUsers([]);
    setLastReadTimestamp(null);
    setUnreadBannerDismissed(false);
    unreadBannerDismissedRef.current = false;
    setManualUnreadMessageId(null);
    explicitMarkUnreadRef.current = false;
    hasInitialUnreadsRef.current = false;
    hasSeenNonBottomRef.current = false;

    const updateLastRead = async () => {
      if (!userId || !selectedChannelId) return;
      const now = Date.now();
      explicitMarkUnreadRef.current = false;
      hasInitialUnreadsRef.current = false;
      unreadBannerDismissedRef.current = true;
      setUnreadBannerDismissed(true);
      setManualUnreadMessageId(null);
      setLastReadTimestamp(now);
      try {
        const { data: profile } = await supabase.from('profiles').select('last_read').eq('id', userId).single();
        const currentLastRead = profile?.last_read || {};
        const newLastRead = { ...currentLastRead, [selectedChannelId]: now };

        await supabase.from('profiles').update({
          last_read: newLastRead
        }).eq('id', userId);

        // Update local store immediately for UI responsiveness
        setLocalProfile((prev: any) => ({ ...prev, last_read: newLastRead }));

        // Mark mentions for this channel as read
        await supabase
           .from('notifications')
           .update({ read: true })
           .eq('user_id', userId)
           .eq('read', false)
           .contains('data', { channel_id: selectedChannelId });

        window.dispatchEvent(new CustomEvent('drocsid:notifications-read', { detail: { channelId: selectedChannelId, serverId: selectedServerId } }));
      } catch (e) {
        console.error("Error updating last read", e);
      }
    };
    updateLastReadRef.current = updateLastRead;

    const reloadLatestMessages = async () => {
      try {
        const { data: latestMessages, error } = await supabase
          .from('messages')
          .select('*')
          .eq('channel_id', selectedChannelId)
          .order('created_at', { ascending: false })
          .limit(50);

        if (isCancelled || error || !latestMessages) return;

        const sorted = [...latestMessages].reverse();
        sorted.forEach((m) => seenMessageIdsRef.current.add(m.id));
        const authorIds = Array.from(new Set(sorted.map((m: any) => m.author_id).filter(Boolean)));
        if (authorIds.length > 0) {
          void ensureProfilesLoaded(authorIds);
        }

        isDetachedHistoryRef.current = false;
        setIsDetachedHistory(false);
        setHasMore(latestMessages.length >= 50);
        setUnreadCount(0);
        setMessageWindow({
          items: sorted,
          firstItemIndex: INITIAL_FIRST_ITEM_INDEX,
        });
        setTimeout(() => {
          if (isCancelled) return;
          virtuosoRef.current?.scrollToIndex({
            index: Math.max(0, sorted.length - 1),
            align: 'end',
            behavior: 'auto',
          });
        }, 60);
        if (!explicitMarkUnreadRef.current && (!hasInitialUnreadsRef.current || unreadBannerDismissedRef.current)) {
          void updateLastRead();
        }
      } catch (err) {
        console.error('[ChatArea] reloadLatestMessages failed:', err);
      }
    };
    reloadLatestRef.current = reloadLatestMessages;

    const fetchInitialData = async () => {
      const cachedServer = useAppStore.getState().serverDataCache[selectedServerId];
      const hasCachedChannel = Boolean(cachedServer?.channels?.some((c: any) => c.id === selectedChannelId));

      const [
        serverEntry,
        channelFallbackRes,
        { data: myProfileData },
        { data: messagesData },
      ] = await Promise.all([
        ensureServerData(selectedServerId, { currentUserId: userId }),
        hasCachedChannel
          ? Promise.resolve({ data: null })
          : supabase.from('channels').select('*').eq('id', selectedChannelId).maybeSingle(),
        supabase.from('profiles').select('last_read').eq('id', userId).maybeSingle(),
        supabase
          .from('messages')
          .select('*')
          .eq('channel_id', selectedChannelId)
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

      if (isCancelled) return;

      const resolvedChannel =
        serverEntry?.channels?.find((c: any) => c.id === selectedChannelId) ??
        channelFallbackRes?.data ??
        null;
      if (resolvedChannel) {
        setFetchedChannel(resolvedChannel);
      }

      const initialLastReadTs: number | null =
        myProfileData?.last_read?.[selectedChannelId] ??
        useAuthStore.getState().currentUserProfile?.last_read?.[selectedChannelId] ??
        null;
      setLastReadTimestamp(initialLastReadTs);

      const authorIds = Array.from(
        new Set((messagesData || []).map((m: any) => m.author_id).filter(Boolean))
      );
      if (authorIds.length > 0) {
        void ensureProfilesLoaded(authorIds);
      }

      if (messagesData) {
        const sortedMessages = [...messagesData].reverse();
        sortedMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
        setMessageWindow((state) => {
          if (state.items.length === 0) {
            return { items: sortedMessages, firstItemIndex: INITIAL_FIRST_ITEM_INDEX };
          }
          const merged = new Map(sortedMessages.map((m) => [m.id, m]));
          state.items.forEach((m) => merged.set(m.id, m));
          return {
            items: Array.from(merged.values()).sort(
              (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
            ),
            firstItemIndex: INITIAL_FIRST_ITEM_INDEX,
          };
        });
        if (messagesData.length < 50) setHasMore(false);

        const initialFirstUnreadIdx = initialLastReadTs
          ? sortedMessages.findIndex(
              (m: any) =>
                new Date(m.created_at).getTime() > initialLastReadTs! &&
                m.author_id !== userId
            )
          : -1;
        hasInitialUnreadsRef.current = initialFirstUnreadIdx !== -1;

        if (sortedMessages.length > 0) {
          setTimeout(() => {
            if (isCancelled) return;
            if (!pendingGlobalHighlightRef.current) {
              virtuosoRef.current?.scrollToIndex({
                index: initialFirstUnreadIdx !== -1 ? initialFirstUnreadIdx : sortedMessages.length - 1,
                align: initialFirstUnreadIdx !== -1 ? 'start' : 'end',
                behavior: 'auto'
              });
            }
            setIsInitialLoading(false);
          }, 180);
        } else {
          setIsInitialLoading(false);
        }

        if (initialFirstUnreadIdx === -1 && !explicitMarkUnreadRef.current) {
          updateLastRead();
        }
      } else {
        setIsInitialLoading(false);
        if (!explicitMarkUnreadRef.current) {
          updateLastRead();
        }
      }

      setIsFetchingMore(false);
    };

    const syncMissedMessages = async () => {
      if (isDetachedHistoryRef.current) return;
      try {
        const { data: latestMessages } = await supabase
          .from('messages')
          .select('*')
          .eq('channel_id', selectedChannelId)
          .order('created_at', { ascending: false })
          .limit(30);

        if (isCancelled || isDetachedHistoryRef.current || !latestMessages || latestMessages.length === 0) return;

        latestMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
        const authorIds = Array.from(new Set(latestMessages.map((m: any) => m.author_id).filter(Boolean)));
        if (authorIds.length > 0) {
          void ensureProfilesLoaded(authorIds);
        }

        setMessages((prev) => {
          const map = new Map(prev.map((m) => [m.id, m]));
          let added = false;
          for (const m of latestMessages) {
            if (!map.has(m.id)) added = true;
            map.set(m.id, { ...(map.get(m.id) || {}), ...m });
          }
          if (!added) return prev;
          return Array.from(map.values()).sort(
            (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
          );
        });
      } catch (err) {
        console.warn('[ChatArea] syncMissedMessages failed:', err);
      }
    };

    fetchInitialData();

    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        if (
          !isDetachedHistoryRef.current &&
          !explicitMarkUnreadRef.current &&
          (!hasInitialUnreadsRef.current || unreadBannerDismissedRef.current) &&
          !showScrollButtonRef.current
        ) {
          updateLastRead();
        }
      }
    };

    const handleExternalNotificationsRead = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      if (
        detail.channelId === selectedChannelId ||
        (detail.serverId === selectedServerId && !detail.channelId)
      ) {
        explicitMarkUnreadRef.current = false;
        hasInitialUnreadsRef.current = false;
        unreadBannerDismissedRef.current = true;
        setUnreadBannerDismissed(true);
        setManualUnreadMessageId(null);
        setLastReadTimestamp(Date.now());
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    window.addEventListener('drocsid:notifications-read', handleExternalNotificationsRead);

    const handleNewMessage = (message: any) => {
      if (!message?.id || message.channel_id !== selectedChannelId || isCancelled) return;

      const isFirstTimeSeen = !seenMessageIdsRef.current.has(message.id);
      seenMessageIdsRef.current.add(message.id);

      if (message.author_id) {
        void ensureProfilesLoaded([message.author_id]);
      }

      if (isDetachedHistoryRef.current) {
        if (message.author_id === userId) {
          void reloadLatestMessages();
        } else if (isFirstTimeSeen) {
          setShowScrollButton(true);
          setUnreadCount(c => c + 1);
          playMessageSound();
        }
        return;
      }

      setMessages(prev => {
        if (prev.some(m => m.id === message.id)) {
          return prev;
        }
        return [...prev, message];
      });

      if (!isFirstTimeSeen) return;

      if (showScrollButtonRef.current && message.author_id !== userId) {
        setUnreadCount(c => c + 1);
      }

      if (message.author_id === userId) {
        updateLastRead();
        setTimeout(() => {
          virtuosoRef.current?.scrollToIndex({
            index: Math.max(0, displayMessagesRef.current.length - 1),
            align: 'end',
            behavior: 'smooth'
          });
        }, 100);
      } else {
        if (
          !showScrollButtonRef.current &&
          !explicitMarkUnreadRef.current &&
          (!hasInitialUnreadsRef.current || unreadBannerDismissedRef.current)
        ) {
          updateLastRead();
        }
        playMessageSound();
      }
    };

    localMessageHandlerRef.current = handleNewMessage;

    const handleUpdateMessage = (message: any) => {
      if (message?.id && message.channel_id === selectedChannelId) {
        setMessages(prev => prev.map(m => m.id === message.id ? { ...m, ...message } : m));
      }
    };

    const handleDeleteMessage = (messageId: string) => {
      if (!messageId) return;
      setMessages(prev => prev.filter(m => m.id !== messageId));
    };

    const typingTimeouts: { [key: string]: NodeJS.Timeout } = {};

    const handleTyping = (data: any) => {
      if (data.channelId === selectedChannelId && data.userId !== userId) {
        setTypingUsers(prev => {
          const filtered = prev.filter(u => u.id !== data.userId);

          if (typingTimeouts[data.userId]) {
            clearTimeout(typingTimeouts[data.userId]);
          }

          if (data.isTyping) {
            typingTimeouts[data.userId] = setTimeout(() => {
              setTypingUsers(current => current.filter(u => u.id !== data.userId));
            }, 3000);
            return [...filtered, { id: data.userId, username: data.username }];
          }
          return filtered;
        });
      }
    };

    const handleSocketConnect = () => {
      socket.emit('join-channel', selectedChannelId);
      syncMissedMessages();
    };

    const channelName = `server_chat_${selectedServerId}_${selectedChannelId}_${userId}`;
    supabase.getChannels().forEach(c => {
      if (c.topic === `realtime:${channelName}`) supabase.removeChannel(c);
    });
    const serverSub = supabase.channel(channelName)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `channel_id=eq.${selectedChannelId}` }, (payload: any) => {
        if (payload.new) handleNewMessage(payload.new);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `channel_id=eq.${selectedChannelId}` }, (payload: any) => {
        if (payload.new) handleUpdateMessage(payload.new);
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages', filter: `channel_id=eq.${selectedChannelId}` }, (payload: any) => {
        if (payload.old?.id) handleDeleteMessage(payload.old.id);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'channels', filter: `id=eq.${selectedChannelId}` }, (payload: any) => {
        if (payload.new && Object.keys(payload.new).length > 0) {
          setFetchedChannel(payload.new);
          upsertChannelInCache(selectedServerId, payload.new, userId);
        }
      })
      .subscribe();

    socket.on('message', handleNewMessage);
    socket.on('message-updated', handleUpdateMessage);
    socket.on('message-deleted', handleDeleteMessage);
    socket.on('typing', handleTyping);
    socket.on('connect', handleSocketConnect);
    socket.emit('join-channel', selectedChannelId);

    return () => {
      isCancelled = true;
      localMessageHandlerRef.current = null;
      updateLastReadRef.current = null;
      reloadLatestRef.current = null;
      Object.values(typingTimeouts).forEach(clearTimeout);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
      window.removeEventListener('drocsid:notifications-read', handleExternalNotificationsRead);
      socket.off('message', handleNewMessage);
      socket.off('message-updated', handleUpdateMessage);
      socket.off('message-deleted', handleDeleteMessage);
      socket.off('typing', handleTyping);
      socket.off('connect', handleSocketConnect);
      socket.emit('leave-channel', selectedChannelId);
      supabase.removeChannel(serverSub);
    };
  }, [selectedChannelId, selectedServerId, userId, ensureServerData, ensureProfilesLoaded, upsertChannelInCache, setLocalProfile, setMessages]);

  const selectedServerIdRef = useRef(selectedServerId);
  selectedServerIdRef.current = selectedServerId;
  const editContentRef = useRef(editContent);
  editContentRef.current = editContent;
  const userRef = useRef(user);
  userRef.current = user;
  const currentUserProfileRef = useRef(currentUserProfile);
  currentUserProfileRef.current = currentUserProfile;
  const usersMapRef = useRef(usersMap);
  usersMapRef.current = usersMap;
  const reportedMessagesRef = useRef(reportedMessages);
  reportedMessagesRef.current = reportedMessages;
  const mobileActionMessageIdRef = useRef(mobileActionMessageId);
  mobileActionMessageIdRef.current = mobileActionMessageId;

  useEffect(() => {
    setDeleteConfirmMsg(null);
  }, [selectedChannelId]);

  const executeDelete = useCallback(async (msgId: string) => {
    try {
      const { error } = await supabase.from('messages').delete().eq('id', msgId);
      if (!error) {
        setMessages(prev => prev.filter(m => m.id !== msgId));
        socket.emit('delete-message', { id: msgId, channelId: selectedChannelIdRef.current });
      }
    } catch (error) {
      console.error("Error deleting message:", error);
    }
  }, []);

  const handleDelete = useCallback((msgId: string, skipConfirm = false) => {
    if (skipConfirm) {
      void executeDelete(msgId);
      return;
    }
    const targetMsg = messagesRef.current.find((m) => m.id === msgId) || { id: msgId };
    setDeleteConfirmMsg(targetMsg);
  }, [executeDelete]);

  const handleEditSave = useCallback(async (msgId: string) => {
    const trimmedContent = editContentRef.current.trim();
    if (!trimmedContent) return;
    const originalMsg = messagesRef.current.find((m) => m.id === msgId);
    if (originalMsg && trimmedContent === (originalMsg.content || '').trim()) {
      setEditingMessageId(null);
      window.dispatchEvent(new CustomEvent('drocsid:focus-message-input'));
      return;
    }
    try {
      const { data, error } = await supabase.from('messages').update({
        content: trimmedContent,
        is_edited: true
      }).eq('id', msgId).select().single();

      if (error) {
        console.error("Error updating message:", error);
        return;
      }

      if (data) {
        setMessages(prev => prev.map(m => m.id === data.id ? { ...m, ...data } : m));
        socket.emit('update-message', data);
      }
      setEditingMessageId(null);
      window.dispatchEvent(new CustomEvent('drocsid:focus-message-input'));
    } catch (error) {
      console.error("Error updating message:", error);
    }
  }, []);

  const handlePin = useCallback(async (msgId: string, isPinned: boolean) => {
    try {
      const { data } = await supabase.from('messages').update({
        is_pinned: !isPinned
      }).eq('id', msgId).select().maybeSingle();

      if (data) {
        setMessages(prev => prev.map(m => m.id === data.id ? { ...m, ...data } : m));
        socket.emit('update-message', data);
      }
    } catch (error) {
      console.error("Error pinning message:", error);
    }
  }, []);

  const handleReaction = useCallback(async (msgId: string, emoji: string, currentReactions: any) => {
    const activeUser = userRef.current;
    if (!activeUser) return;
    const uid = activeUser.id;
    
    const reactions = { ...(currentReactions || {}) };
    const users = [...(reactions[emoji] || [])];
    
    try {
      let isAdding = false;
      if (users.includes(uid)) {
        reactions[emoji] = users.filter(id => id !== uid);
      } else {
        reactions[emoji] = [...users, uid];
        isAdding = true;
      }

      // Optimistic update
      setMessages(prev => prev.map(m => m.id === msgId ? { ...m, reactions } : m));

      await supabase.from('messages').update({
        reactions: reactions
      }).eq('id', msgId);

      socket.emit('message-reaction', {
        messageId: msgId,
        channelId: selectedChannelIdRef.current,
        reactions,
        isDM: false
      });

      if (isAdding) {
        const targetMsg = messagesRef.current.find(m => m.id === msgId);
        if (targetMsg && targetMsg.author_id !== uid) {
          const authorProfile = usersMapRef.current[uid];
          const authorName = authorProfile?.display_name || authorProfile?.username || activeUser?.user_metadata?.username || activeUser?.email?.split('@')[0] || 'Utilisateur';
          
          const { error: notifErr } = await supabase.from('notifications').insert({
             user_id: targetMsg.author_id,
             type: 'reaction',
             data: {
               author_id: uid,
               author_name: authorName,
               content: emoji,
               server_id: selectedServerIdRef.current,
               channel_id: selectedChannelIdRef.current,
               message_id: msgId,
               is_dm: false
             },
             read: false,
             notified: false
          });
          if (notifErr) {
            console.error("❌ [Db Notifications] Reaction insert failed:", notifErr);
          } else {
            console.log("✅ [Db Notifications] Reaction inserted for:", targetMsg.author_id);
          }
        }
      }
    } catch (error) {
      console.error("Error updating reaction:", error);
    }
    setShowEmojiPicker(null);
  }, []);

  const handleMarkMessageUnread = async (msg: any) => {
    if (!userId || !selectedChannelId || !msg?.created_at || msg._optimisticStatus) return;
    const targetTs = Math.max(1, new Date(msg.created_at).getTime() - 1);
    explicitMarkUnreadRef.current = true;
    hasInitialUnreadsRef.current = true;
    hasSeenNonBottomRef.current = false;
    unreadBannerDismissedRef.current = false;
    setUnreadBannerDismissed(false);
    setManualUnreadMessageId(msg.id);
    setLastReadTimestamp(targetTs);
    try {
      const { data: profile } = await supabase.from('profiles').select('last_read').eq('id', userId).maybeSingle();
      const currentLastRead = profile?.last_read || {};
      const newLastRead = { ...currentLastRead, [selectedChannelId]: targetTs };
      await supabase.from('profiles').update({ last_read: newLastRead }).eq('id', userId);
      setLocalProfile((prev: any) => ({ ...prev, last_read: newLastRead }));
    } catch (e) {
      console.error('Error marking message as unread:', e);
    }
  };

  const allAttachedImages = useMemo(
    () =>
      displayMessages.flatMap((m) =>
        (m.attachments || [])
          .filter((a: any) => isImageAttachment(a))
          .map((a: any) => ({
            url: a.url,
            name: a.name,
            messageId: m.id,
            spoiler: Boolean(a.spoiler),
          }))
      ),
    [displayMessages]
  );

  const modalImages = useMemo(() => {
    if (!previewImage) return [];
    const idx = allAttachedImages.findIndex((img) => img.url === previewImage);
    if (idx !== -1) return allAttachedImages;
    return [{ url: previewImage, messageId: 'preview' }, ...allAttachedImages];
  }, [previewImage, allAttachedImages]);

  // Fetch user's reports to show feedback
  useEffect(() => {
    const fetchReports = async () => {
      if (!user) return;
      try {
        const { data, error } = await supabase
          .from('server_logs')
          .select('details')
          .eq('action', 'USER_REPORT')
          .eq('user_id', user.id);
        
        if (data) {
          const map: Record<string, string> = {};
          data.forEach(log => {
            try {
              const details = JSON.parse(log.details || '{}');
              if (details.messageId) {
                map[details.messageId] = details.status || 'pending';
              }
            } catch(e){}
          });
          setReportedMessages(map);
        }
      } catch (e) {
        console.error("Error fetching reports:", e);
      }
    };
    fetchReports();
  }, [user]);

  const isServerOwner = server?.owner_id === user?.id;

  let hasManageMessages = isServerOwner;
  let hasPinPermission = isServerOwner;

  const memberColorByUserId = useMemo(() => {
    const roleColorMap = new Map<string, string>();
    for (const role of serverRoles) {
      if (role.color && role.color !== '#99aab5') {
        roleColorMap.set(role.id, role.color);
      }
    }
    const map = new Map<string, string>();
    for (const member of serverMembers) {
      if (!Array.isArray(member.roles) || member.roles.length === 0) continue;
      for (const role of serverRoles) {
        if (member.roles.includes(role.id)) {
          const c = roleColorMap.get(role.id);
          if (c) {
            map.set(member.user_id, c);
            break;
          }
        }
      }
    }
    return map;
  }, [serverMembers, serverRoles]);

  const memberColorByUserIdRef = useRef(memberColorByUserId);
  memberColorByUserIdRef.current = memberColorByUserId;

  const handleContextMenu = useCallback((e: React.MouseEvent, userId: string, username: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMessageContextMenu(null);
    setContextMenu({
      userId,
      username,
      x: e.clientX,
      y: e.clientY
    });
  }, []);

  const handleMessageContextMenu = useCallback((e: React.MouseEvent, msg: any) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setMessageContextMenu({
      message: msg,
      x: e.clientX,
      y: e.clientY
    });
  }, []);

  const handleOpenFullEmojiPicker = useCallback((e: React.MouseEvent, msgId: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const windowHeight = window.innerHeight;
    const spaceAbove = rect.top;
    const spaceBelow = windowHeight - rect.bottom;
    if (spaceAbove < 360 && spaceBelow > 360) {
      setEmojiPickerDirection('down');
    } else {
      setEmojiPickerDirection('up');
    }
    setShowEmojiPicker(null);
    setShowFullEmojiPicker(msgId);
  }, []);

  const handleCloseEmojiPickers = useCallback(() => {
    setShowEmojiPicker(null);
    setShowFullEmojiPicker(null);
  }, []);

  const handleRetryOptimistic = useCallback((tempId: string) => {
    if (!selectedChannelIdRef.current) return;
    void retryOptimisticMessage({
      channelId: selectedChannelIdRef.current,
      tempId,
      user: userRef.current,
      currentUserProfile: currentUserProfileRef.current,
      users: Object.values(usersMapRef.current),
      onConfirmed: handleLocalMessageSent,
      t,
    });
  }, [handleLocalMessageSent, t]);

  const handleRemoveOptimistic = useCallback((tempId: string) => {
    if (!selectedChannelIdRef.current) return;
    removeOptimisticMessage(selectedChannelIdRef.current, tempId);
  }, [removeOptimisticMessage]);

  const handleCancelOptimistic = useCallback((tempId: string) => {
    if (!selectedChannelIdRef.current) return;
    cancelOptimisticUpload(selectedChannelIdRef.current, tempId, t);
  }, [t]);

  const handleTouchStartMessage = useCallback((msgId: string) => {
    touchTimerRef.current = setTimeout(() => {
      setMobileActionMessageId(msgId);
    }, 500);
  }, []);

  const handleTouchEndOrMoveMessage = useCallback(() => {
    if (touchTimerRef.current) clearTimeout(touchTimerRef.current);
  }, []);

  const handleClickMessage = useCallback((msgId: string) => {
    if (mobileActionMessageIdRef.current && mobileActionMessageIdRef.current !== msgId) {
      setMobileActionMessageId(null);
    }
  }, []);

  const unknownUserLabel = t('chatArea.unknownUser');
  const handleStartReply = useCallback((msg: any) => {
    if (!msg) return;
    const u = usersMapRef.current[msg.author_id];
    setReplyingTo({
      ...msg,
      author_name: u?.username || msg.author_name || unknownUserLabel,
      author_avatar: u?.avatar_url || msg.author_avatar,
    });
  }, [unknownUserLabel]);
  const getReactionTooltip = useCallback((userIds: string[]) => {
    return userIds.map((uid) => usersMapRef.current[uid]?.username || unknownUserLabel).join(', ');
  }, [unknownUserLabel]);

  if (currentUserMember && Array.isArray(currentUserMember.roles)) {
    if (currentUserMember.roles.includes('owner')) {
      hasManageMessages = true;
      hasPinPermission = true;
    } else {
      const userRoles = serverRoles.filter(r => currentUserMember.roles.includes(r.id));
      for (const role of userRoles) {
        if (role.permissions?.includes('ADMINISTRATOR')) {
          hasManageMessages = true;
          hasPinPermission = true;
          break;
        }
        if (role.permissions?.includes('MANAGE_MESSAGES')) {
          hasManageMessages = true;
        }
        if (role.permissions?.includes('PIN_MESSAGES')) {
          hasPinPermission = true;
        }
      }
    }
  }

  let canSendMessages = true;
  if (!isServerOwner) {
    let isAdmin = false;
    let isWriteDenied = false;
    let isWriteAllowed = false;
    const isWriteRestricted = serverRoles.some((r) => r.permissions?.includes(`RESTRICT_WRITE_CHANNEL_${selectedChannelId}`));

    if (currentUserMember && Array.isArray(currentUserMember.roles)) {
      if (currentUserMember.roles.includes("owner")) {
        isAdmin = true;
      } else {
        const userRoles = serverRoles.filter((r) => currentUserMember.roles.includes(r.id));
        for (const role of userRoles) {
          if (role.permissions?.includes("ADMINISTRATOR")) isAdmin = true;
          if (role.permissions?.includes(`DENY_WRITE_CHANNEL_${selectedChannelId}`)) isWriteDenied = true;
          if (role.permissions?.includes(`ALLOW_WRITE_CHANNEL_${selectedChannelId}`)) isWriteAllowed = true;
        }
      }
    }
    
    if (isAdmin) {
      canSendMessages = true;
    } else if (isWriteAllowed) {
      canSendMessages = true;
    } else if (isWriteRestricted) {
      canSendMessages = false;
    } else if (isWriteDenied) {
      canSendMessages = false;
    }
  }

  const getUserData = (userId: string, fallbackName: string, fallbackAvatar: string) => {
    const u = usersMap[userId];
    return {
      username: u?.username || fallbackName || 'User',
      avatarUrl: u?.avatar_url || fallbackAvatar || '',
      status: u?.status || 'offline',
      bio: u?.bio || '',
      color: memberColorByUserId.get(userId) || '#f4f4f5'
    };
  };

  const dateLocale = i18n.language === 'fr' ? fr : i18n.language === 'es' ? es : enUS;

  const getDayLabel = (date: Date) => {
    if (isToday(date)) return t('chatArea.today');
    if (isYesterday(date)) return t('chatArea.yesterday');
    return format(date, appSettings.dateFormat, { locale: dateLocale });
  };

  const submitReport = useCallback(async (msg: any, reason: string) => {
    if (!msg || !reason.trim()) return;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      
      const u = usersMapRef.current[msg.author_id];
      const authorName = u?.username || msg.profiles?.username || 'User';

      let baseUrl = useInstanceStore.getState().getCurrentInstance()?.socketUrl || window.location.origin;
      if (baseUrl.includes('file://') || baseUrl.includes('drocsid://')) baseUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3000';
      baseUrl = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          messageId: msg.id, 
          serverId: selectedServerIdRef.current, 
          reason: reason.trim(),
          content: msg.content,
          authorName
        })
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "Erreur inconnue");
      }
      
      setReportedMessages(prev => ({ ...prev, [msg.id]: 'pending' }));
      addNotification(t('reports.reportSuccess'), "success");
    } catch (e: any) {
      addNotification(t('reports.reportError') + e.message, "error");
    }
  }, [addNotification, t]);

  const handleReport = useCallback((msg: any) => {
    if (reportedMessagesRef.current[msg.id]) return;
    setReportTargetMsg(msg);
  }, []);


  const MessageSkeleton = () => (
    <div className="px-4 py-3 flex gap-4 animate-pulse">
      <div className="w-10 h-10 rounded-full bg-zinc-700/50 flex-shrink-0" />
      <div className="flex-1 space-y-2 pt-1">
        <div className="flex items-center gap-2">
          <div className="h-4 w-24 bg-zinc-700/50 rounded" />
          <div className="h-3 w-16 bg-zinc-700/30 rounded" />
        </div>
        <div className="h-4 w-3/4 bg-zinc-700/40 rounded" />
      </div>
    </div>
  );

  if (!selectedChannelId) {
    const availableChannels = (selectedServerId && serverChannels[selectedServerId]) || [];
    const firstTextOrAnyChannel =
      availableChannels.find((c: any) => c.type === 'TEXT') || availableChannels[0];
    const canCreateChannel = Boolean(
      isServerOwner ||
        (currentUserMember &&
          Array.isArray(currentUserMember.roles) &&
          (currentUserMember.roles.includes('owner') ||
            serverRoles.some(
              (r) =>
                currentUserMember.roles.includes(r.id) &&
                (r.permissions?.includes('ADMINISTRATOR') ||
                  r.permissions?.includes('MANAGE_CHANNELS'))
            )))
    );

    return (
      <div className="flex-1 bg-zinc-800 flex flex-col min-w-0 min-h-0 relative">
        <div className="h-12 border-b border-zinc-700/80 flex items-center justify-between px-4 shrink-0 md:hidden">
          <button
            onClick={() => setIsMobileNavOpen(true)}
            className="p-1.5 -ml-2 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50 rounded-md transition-colors flex items-center gap-2 min-w-0"
          >
            <ArrowLeft className="w-5 h-5 shrink-0" />
            <span className="text-sm font-medium text-zinc-200 truncate">
              {server?.name || t('channelList.channels', 'Salons')}
            </span>
          </button>
          <StreamChatHideButton />
        </div>
        <div className="hidden md:block absolute top-2.5 right-4 z-10">
          <StreamChatHideButton />
        </div>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full text-center flex flex-col items-center">
            <div className="relative mb-5">
              {server?.icon_url ? (
                <img
                  src={server.icon_url}
                  alt={server.name}
                  className="w-20 h-20 rounded-2xl object-cover shadow-xl border border-zinc-700/80"
                />
              ) : (
                <div className="w-20 h-20 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shadow-lg">
                  <MessageSquare className="w-9 h-9 text-indigo-400" />
                </div>
              )}
              <div className="absolute -bottom-2 -right-2 w-8 h-8 rounded-full bg-zinc-900 border border-zinc-700 flex items-center justify-center shadow-md">
                <Hash className="w-4 h-4 text-indigo-400" />
              </div>
            </div>

            {server?.name && (
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400 bg-indigo-500/10 border border-indigo-500/20 px-2.5 py-0.5 rounded-full mb-2">
                {server.name}
              </span>
            )}

            <h2 className="text-xl font-bold text-zinc-100 mb-2">
              {firstTextOrAnyChannel
                ? t('chatArea.noChannelSelectedTitle', 'Prêt à discuter ?')
                : t('chatArea.noChannelsYetTitle', 'Aucun salon disponible')}
            </h2>
            <p className="text-sm text-zinc-400 mb-6 leading-relaxed">
              {firstTextOrAnyChannel
                ? t(
                    'chatArea.noChannelSelectedDesc',
                    'Sélectionnez un salon dans la barre latérale ou rejoignez la conversation en un clic.'
                  )
                : canCreateChannel
                ? t(
                    'chatArea.noChannelsCreateDesc',
                    'Ce serveur ne contient pas encore de salon visible. Créez-en un pour lancer les discussions.'
                  )
                : t(
                    'chatArea.noChannelsYetDesc',
                    "Aucun salon n'est encore accessible sur ce serveur pour le moment."
                  )}
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3">
              {firstTextOrAnyChannel && (
                <button
                  type="button"
                  onClick={() => setSelectedChannelId(firstTextOrAnyChannel.id)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-sm font-medium transition-colors shadow-md"
                >
                  <Hash className="w-4 h-4" />
                  <span>
                    {t('chatArea.openChannel', {
                      channel: firstTextOrAnyChannel.name,
                      defaultValue: 'Ouvrir #{{channel}}',
                    })}
                  </span>
                </button>
              )}
              {canCreateChannel && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('drocsid:open-create-channel'))}
                  className={clsx(
                    'inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors',
                    firstTextOrAnyChannel
                      ? 'bg-zinc-700/70 hover:bg-zinc-700 text-zinc-100'
                      : 'bg-indigo-500 hover:bg-indigo-600 text-white shadow-md'
                  )}
                >
                  <Plus className="w-4 h-4" />
                  <span>{t('channelList.newChannel', 'Créer un salon')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-zinc-800 flex flex-col min-w-0 min-h-0 overflow-x-clip">
      <AnimatePresence mode="wait">
        <motion.div
          key={selectedChannelId}
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -20 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="flex-1 flex flex-col min-h-0"
        >
          <div className="h-12 border-b border-zinc-700 flex items-center justify-between gap-2 px-4 shadow-sm shrink-0">
            <div className="flex items-center min-w-0 flex-1">
              <button 
                onClick={() => setIsMobileNavOpen(true)}
                className="md:hidden p-1.5 mr-2 -ml-2 shrink-0 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50 rounded-md transition-colors"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              {channel?.type === 'VOICE' ? (
                <div className="relative flex items-center shrink-0">
                  <Tooltip content={t('voice.volumeControl', 'Volume du vocal')} side="bottom">
                    <motion.button 
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={() => setShowVolumeSlider(!showVolumeSlider)}
                      className={clsx(
                        "p-1 mr-2 rounded transition-colors group",
                        isVoiceVolumeMuted ? "text-red-400 hover:text-red-300" : "text-zinc-400 hover:text-zinc-100"
                      )}
                    >
                      {isVoiceVolumeMuted || voiceVolume === 0 ? <VolumeX className="w-5 h-5 transition-transform group-hover:scale-110" /> : 
                       voiceVolume < 0.5 ? <Volume1 className="w-5 h-5 transition-transform group-hover:scale-110" /> : 
                       <Volume2 className="w-5 h-5 transition-transform group-hover:scale-110" />}
                    </motion.button>
                  </Tooltip>

                  <AnimatePresence>
                    {showVolumeSlider && (
                      <motion.div 
                        initial={{ opacity: 0, y: 10, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 10, scale: 0.95 }}
                        className="absolute top-full left-0 mt-2 p-3 bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl flex items-center gap-3 z-[110]"
                      >
                         <button 
                           onClick={() => setIsVoiceVolumeMuted(!isVoiceVolumeMuted)}
                           className={clsx("p-1 rounded transition-colors", isVoiceVolumeMuted ? "text-red-400 bg-red-400/10" : "text-zinc-500 hover:text-zinc-100 hover:bg-zinc-700")}
                         >
                           {isVoiceVolumeMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                         </button>
                         <input 
                           type="range" 
                           min="0" 
                           max="1" 
                           step="0.01" 
                           value={voiceVolume}
                           onChange={(e) => setVoiceVolume(parseFloat(e.target.value))}
                           className="w-24 h-1.5 bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                         />
                         <span className="text-[10px] font-mono text-zinc-400 w-8">
                           {Math.round(voiceVolume * 100)}%
                         </span>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              ) : (
                <Hash className="w-5 h-5 text-zinc-400 mr-2 shrink-0" />
              )}
              <span className="font-semibold text-zinc-100 truncate">{channel?.name || 'Loading...'}</span>
            </div>
            <div className="flex items-center gap-2 md:gap-3 shrink-0">
              <SearchBar 
                channelId={selectedChannelId!} 
                serverId={selectedServerId!} 
                onJumpToMessage={(id) => {
                  scrollToMessage(id);
                }} 
                usersMap={usersMap} 
              />
              
              <div className="relative">
                <Tooltip content={t('chatArea.pinnedMessages')} side="bottom">
                  <button 
                    onClick={() => setShowPins(!showPins)}
                    className={`p-1.5 rounded-md transition-colors ${showPins ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50'}`}
                  >
                    <Pin className="w-5 h-5" />
                  </button>
                </Tooltip>
                
                <AnimatePresence>
                  {showPins && (
                    <PinnedMessagesPopover 
                      channelId={selectedChannelId!} 
                      onClose={() => setShowPins(false)}
                      onJumpToMessage={(id) => {
                        scrollToMessage(id);
                        setShowPins(false);
                      }}
                      usersMap={usersMap}
                    />
                  )}
                </AnimatePresence>
              </div>

              <Tooltip content={t('chatArea.toggleMemberList')} side="bottom">
                <button 
                  onClick={() => setIsRightSidebarOpen(!isRightSidebarOpen)}
                  className={`hidden md:block p-1.5 rounded-md transition-colors ${isRightSidebarOpen ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50'}`}
                >
                  <Users className="w-5 h-5" />
                </button>
              </Tooltip>

              <StreamChatHideButton />
            </div>
          </div>

          {channel?.type === 'VOICE' ? (
            <div className="flex-1 flex flex-col">
              <VoiceParticipants />
              <div className="flex-1 flex items-center justify-center text-zinc-500">
                {t('chatArea.voiceChannelNoText')}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col min-h-0 relative">
              {firstUnreadMessage && !unreadBannerDismissed && (
                <div className="bg-indigo-600/95 backdrop-blur-sm text-white px-4 py-1.5 text-xs font-medium flex items-center justify-between gap-3 shrink-0 z-20 shadow-md border-b border-indigo-400/30">
                  <button
                    type="button"
                    onClick={scrollToFirstUnread}
                    className="flex items-center gap-2 hover:underline text-left truncate"
                  >
                    <Bell className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {unreadMessagesCount > 1
                        ? t('chatArea.unreadMessagesBannerPlural', {
                            count: unreadMessagesCount,
                            defaultValue: `${unreadMessagesCount} nouveaux messages`,
                          })
                        : t('chatArea.unreadMessagesBanner', {
                            count: unreadMessagesCount,
                            defaultValue: `${unreadMessagesCount} nouveau message`,
                          })}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => updateLastReadRef.current?.()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white/20 hover:bg-white/30 border border-white/20 text-white font-semibold transition-colors shrink-0 whitespace-nowrap shadow-sm"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>{t('chatArea.markChannelAsRead', 'Marquer comme lu')}</span>
                  </button>
                </div>
              )}

              {displayMessages.length === 0 ? (
                isInitialLoading ? (
                  <div className="flex-1 flex flex-col py-4 overflow-hidden">
                    {[...Array(6)].map((_, i) => (
                      <MessageSkeleton key={i} />
                    ))}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col justify-end p-4 text-left">
                    <div className="mb-4">
                      <div className="w-16 h-16 bg-zinc-700 rounded-full flex items-center justify-center mb-4">
                        <Hash className="w-10 h-10 text-white" />
                      </div>
                      <h1 className="text-3xl font-bold text-white mb-2">{t('chatArea.welcome')} #{channel?.name}</h1>
                      <p className="text-zinc-400">
                        {t('chatArea.startOfChannel', { channel: channel?.name })}
                      </p>
                    </div>
                  </div>
                )
              ) : (
                <Virtuoso
                ref={virtuosoRef}
                className={`flex-1 ${connectedVoiceChannelId ? 'pt-16 md:pt-4' : ''}`}
                style={{ overscrollBehaviorY: 'contain' }}
                firstItemIndex={firstItemIndex}
                initialTopMostItemIndex={displayMessages.length > 0 ? displayMessages.length - 1 : 0}
                data={displayMessages}
                computeItemKey={(_index, item) => item.id}
                increaseViewportBy={1500}
                startReached={loadMore}
                alignToBottom
                followOutput={(isAtBottom: boolean) => (isAtBottom && !isDetachedHistoryRef.current) ? 'smooth' : false}
                atBottomStateChange={(atBottom) => {
                  setShowScrollButton(!atBottom || isDetachedHistoryRef.current);
                  if (!atBottom) {
                    hasSeenNonBottomRef.current = true;
                  } else if (!isDetachedHistoryRef.current) {
                    setUnreadCount(0);
                    if (!explicitMarkUnreadRef.current && hasSeenNonBottomRef.current && firstUnreadIndex !== -1) {
                      updateLastReadRef.current?.();
                    }
                  }
                }}
                itemContent={(virtuosoIdx, msg) => {
                  const idx = virtuosoIdx - firstItemIndex;
                  const prevMsg = idx > 0 ? displayMessages[idx - 1] : null;
                  const showHeader = idx === 0 || prevMsg?.author_id !== msg.author_id || 
                    (new Date(msg.created_at).getTime() - new Date(prevMsg.created_at).getTime() > 5 * 60 * 1000) ||
                    !!msg.reply_to;
                    
                  const showDaySeparator = !prevMsg || format(new Date(prevMsg.created_at), 'yyyy-MM-dd') !== format(new Date(msg.created_at), 'yyyy-MM-dd');
                  const showNewSeparator = firstUnreadId !== null && msg.id === firstUnreadId;

                  const isMessageAuthor = msg.author_id === user?.id;
                  const canDelete = isMessageAuthor || hasManageMessages;
                  
                  const userData = getUserData(msg.author_id, msg.author_name, msg.author_avatar);
                  const repliedMsg = msg.reply_to
                    ? (messagesById.get(msg.reply_to) ?? repliedMessagesMap[msg.reply_to] ?? null)
                    : null;
                  const replyUserData = repliedMsg
                    ? getUserData(repliedMsg.author_id, repliedMsg.author_name, repliedMsg.author_avatar)
                    : null;
                  const isReplyDeleted = Boolean(msg.reply_to && repliedMessagesMap[msg.reply_to] === null);
                  const activePickerMode =
                    showFullEmojiPicker === msg.id ? 'full' : showEmojiPicker === msg.id ? 'quick' : null;
                  const isEditingThis = editingMessageId === msg.id;

                  return (
                    <ChatMessageRow
                      msg={msg}
                      isFirst={idx === 0}
                      showHeader={showHeader}
                      showDaySeparator={showDaySeparator}
                      dayLabel={showDaySeparator ? getDayLabel(new Date(msg.created_at)) : null}
                      showNewSeparator={showNewSeparator}
                      userData={userData}
                      repliedMsg={repliedMsg}
                      replyUserData={replyUserData}
                      isReplyDeleted={isReplyDeleted}
                      currentUserId={user?.id}
                      isMessageAuthor={isMessageAuthor}
                      canDelete={canDelete}
                      hasPinPermission={hasPinPermission}
                      isHighlighted={highlightedMessageId === msg.id}
                      isEditing={isEditingThis}
                      editContent={isEditingThis ? editContent : ''}
                      editInputRef={editInputRef}
                      isMobileActionActive={mobileActionMessageId === msg.id}
                      activePickerMode={activePickerMode}
                      emojiPickerDirection={activePickerMode ? emojiPickerDirection : 'up'}
                      emojiPickerRef={emojiPickerRef}
                      reportStatus={reportedMessages[msg.id]}
                      selectedServerId={selectedServerId}
                      usersMap={usersMap}
                      dateFormat={appSettings.dateFormat}
                      timeFormat={appSettings.timeFormat}
                      displayMode={appSettings.displayMode}
                      fontSize={appSettings.fontSize}
                      onMessageContextMenu={handleMessageContextMenu}
                      onAuthorContextMenu={handleContextMenu}
                      onSelectUser={setSelectedUser}
                      onScrollToMessage={scrollToMessage}
                      onEmojiPickerToggle={handleEmojiPickerToggle}
                      onOpenFullEmojiPicker={handleOpenFullEmojiPicker}
                      onCloseEmojiPickers={handleCloseEmojiPickers}
                      onReaction={handleReaction}
                      onReply={handleStartReply}
                      onPin={handlePin}
                      onEditStart={handleEditStart}
                      onEditChange={handleEditContentChange}
                      onEditSave={handleEditSave}
                      onEditCancel={handleEditCancel}
                      onReport={handleReport}
                      onDelete={handleDelete}
                      onPreviewImage={setPreviewImage}
                      onPreviewFile={setPreviewFile}
                      onRetryOptimistic={handleRetryOptimistic}
                      onRemoveOptimistic={handleRemoveOptimistic}
                      onCancelOptimistic={handleCancelOptimistic}
                      onTouchStartMessage={handleTouchStartMessage}
                      onTouchEndOrMoveMessage={handleTouchEndOrMoveMessage}
                      onClickMessage={handleClickMessage}
                      getReactionTooltip={getReactionTooltip}
                    />
                  );
                }}
              />
  )}

      <div className="relative z-10 bg-zinc-800">
        <AnimatePresence>
          {(showScrollButton || isDetachedHistory) && (
            <Tooltip content={t('chatArea.goToRecent')} side="left">
              <motion.button 
                initial={{ opacity: 0, y: 10, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.9 }}
                onClick={scrollToBottom}
                className={`absolute -top-12 right-4 bg-zinc-700 hover:bg-zinc-600 text-zinc-200 p-2 rounded-full shadow-lg transition-all z-20 flex items-center gap-2 ${unreadCount > 0 ? 'px-4 bg-indigo-500 hover:bg-indigo-600 text-white' : ''}`}
              >
                {unreadCount > 0 && <span className="text-xs font-bold">{unreadCount} {unreadCount > 1 ? t('chatArea.newNouveaux') : t('chatArea.newNouveau')}</span>}
                <ArrowDown className="w-5 h-5 transition-transform group-hover:translate-y-0.5" />
              </motion.button>
            </Tooltip>
          )}
        </AnimatePresence>
        <div className="h-6 px-4 flex items-center gap-2 text-xs text-zinc-300 bg-zinc-800 shrink-0 overflow-hidden">
          {typingUsers.length > 0 && (
            <>
              <span className="flex gap-1 shrink-0" aria-hidden="true">
                <span className="w-1.5 h-1.5 bg-indigo-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></span>
                <span className="w-1.5 h-1.5 bg-indigo-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></span>
                <span className="w-1.5 h-1.5 bg-indigo-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></span>
              </span>
              <span className="font-medium truncate">
                <span className="text-white">{typingUsers.map(u => usersMap[u.id]?.username || u.username).join(', ')}</span>
                <span className="text-zinc-400 font-normal ml-1">
                  {typingUsers.length === 1 ? t('chatArea.isTyping') : t('chatArea.areTyping')}
                </span>
              </span>
            </>
          )}
        </div>
        {canSendMessages ? (
          <MessageInput 
            channelId={selectedChannelId} 
            serverId={selectedServerId!} 
            replyingTo={replyingTo}
            onCancelReply={() => setReplyingTo(null)}
            onJumpToMessage={scrollToMessage}
            onEditLastMessage={handleEditLastMessage}
            onMessageSent={handleLocalMessageSent}
          />
        ) : (
          <div className="h-14 mb-4 mx-4 flex items-center justify-center bg-zinc-800 rounded text-zinc-500 font-medium">
            {t('chatArea.readOnly', "Vous n'avez pas la permission d'écrire dans ce salon.")}
          </div>
        )}
      </div>
    </div>
  )}
      </motion.div>
      </AnimatePresence>
      
      <UserProfileModal 
        isOpen={!!selectedUser} 
        onClose={() => setSelectedUser(null)} 
        user={selectedUser} 
      />

      {contextMenu && (
        <UserContextMenu
          userId={contextMenu.userId}
          username={contextMenu.username}
          serverId={selectedServerId}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          onClose={() => setContextMenu(null)}
          onViewProfile={() => {
            const u = usersMap[contextMenu.userId];
            if (u) {
              const userData = getUserData(u.id, u.username, u.avatar_url);
              setSelectedUser({ id: u.id, ...userData });
            }
          }}
        />
      )}

      {messageContextMenu && (
        <MessageContextMenu
          message={messageContextMenu.message}
          position={{ x: messageContextMenu.x, y: messageContextMenu.y }}
          canEdit={messageContextMenu.message.author_id === user?.id && !messageContextMenu.message.is_system}
          canDelete={
            messageContextMenu.message.author_id === user?.id ||
            hasManageMessages
          }
          canPin={hasPinPermission}
          canReply={canSendMessages}
          canReact={canSendMessages}
          canReport={messageContextMenu.message.author_id !== user?.id}
          onClose={() => setMessageContextMenu(null)}
          onReply={() => handleStartReply(messageContextMenu.message)}
          onEdit={() => handleEditStart(messageContextMenu.message)}
          onDelete={(skipConfirm) => handleDelete(messageContextMenu.message.id, skipConfirm)}
          onTogglePin={() => handlePin(messageContextMenu.message.id, messageContextMenu.message.is_pinned)}
          onReaction={(emoji) => handleReaction(messageContextMenu.message.id, emoji, messageContextMenu.message.reactions)}
          onOpenFullEmojiPicker={() => {
            setEmojiPickerDirection('up');
            setShowFullEmojiPicker(messageContextMenu.message.id);
          }}
          onReport={() => handleReport(messageContextMenu.message)}
          onMarkUnread={() => handleMarkMessageUnread(messageContextMenu.message)}
        />
      )}

      {previewImage && (
        <ImageModal 
          images={modalImages}
          initialIndex={Math.max(0, modalImages.findIndex(img => img.url === previewImage))}
          onClose={() => setPreviewImage(null)} 
        />
      )}

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
      />

      <PromptModal
        isOpen={Boolean(reportTargetMsg)}
        onClose={() => setReportTargetMsg(null)}
        onSubmit={(reason) => {
          if (reportTargetMsg) {
            void submitReport(reportTargetMsg, reason);
          }
        }}
        title={t('reports.title', 'Signaler ce message')}
        description={t('reports.reasonPrompt', 'Indiquez la raison du signalement :')}
        inputLabel={t('reports.reasonLabel', 'Raison')}
        placeholder={t('reports.reasonPlaceholder', 'Ex : spam, comportement inapproprié...')}
        submitText={t('reports.submit', 'Signaler')}
      />

      <ConfirmModal
        isOpen={Boolean(deleteConfirmMsg)}
        onClose={() => setDeleteConfirmMsg(null)}
        onConfirm={() => {
          if (deleteConfirmMsg?.id) {
            void executeDelete(deleteConfirmMsg.id);
          }
        }}
        title={t('chatArea.deleteConfirmTitle', 'Supprimer le message')}
        description={t('chatArea.deleteConfirmDesc', 'Voulez-vous vraiment supprimer ce message ? Cette action est irréversible.')}
        confirmText={t('common.delete', 'Supprimer')}
        danger
      >
        {deleteConfirmMsg && (
          <div className="space-y-3">
            {(deleteConfirmMsg.content || (Array.isArray(deleteConfirmMsg.attachments) && deleteConfirmMsg.attachments.length > 0)) && (
              <div className="rounded-lg bg-zinc-900/90 border border-zinc-700/80 px-3 py-2.5 text-sm min-w-0">
                <div className="text-xs font-semibold text-zinc-200 mb-1 truncate">
                  {usersMap[deleteConfirmMsg.author_id]?.username || deleteConfirmMsg.author_name || t('common.user', 'Utilisateur')}
                </div>
                {deleteConfirmMsg.content ? (
                  <p className="text-zinc-300 text-xs leading-4 max-h-12 overflow-y-auto custom-scrollbar pr-1.5 break-words whitespace-pre-wrap">
                    {deleteConfirmMsg.content}
                  </p>
                ) : (
                  <p className="text-zinc-400 text-xs italic">
                    {t('chatArea.attachmentPreviewCount', {
                      count: deleteConfirmMsg.attachments.length,
                      defaultValue: '{{count}} pièce(s) jointe(s)',
                    })}
                  </p>
                )}
              </div>
            )}
            <p className="text-[11px] text-zinc-400">
              {t('chatArea.deleteShiftTip', 'Astuce : maintenez Maj (Shift) + Clic sur Supprimer pour supprimer instantanément sans confirmation.')}
            </p>
          </div>
        )}
      </ConfirmModal>
    </div>
  );
}
