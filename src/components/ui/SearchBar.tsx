import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search,
  X,
  Filter,
  Loader2,
  FileType,
  User,
  Hash,
  Calendar,
  ChevronDown,
  Link2,
  Video,
  Mic,
} from 'lucide-react';
import { supabase } from '../../supabase';
import { format } from 'date-fns';
import { fr, enUS, es } from 'date-fns/locale';
import UserAvatar from './UserAvatar';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { useAuthStore } from '../../store/authStore';
import { computeVisibleServerChannels, useAppStore } from '../../store/appStore';
import { MessageSnippet } from '../../lib/messageSnippet';

interface SearchBarProps {
  channelId: string;
  serverId?: string;
  isDM?: boolean;
  onJumpToMessage: (id: string) => void;
  usersMap: Record<string, any>;
}

const SEARCH_PAGE_SIZE = 25;

interface ParsedSearchQuery {
  from: string;
  has: string;
  attr: string;
  after: string;
  before: string;
  during: string;
  search: string;
}

const parseSearchQuery = (text: string): ParsedSearchQuery => {
  const filters: ParsedSearchQuery = {
    from: '',
    has: '',
    attr: '',
    after: '',
    before: '',
    during: '',
    search: '',
  };

  // Tokenize respecting quoted values like from:"User Name"
  const tokens = text.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  const remaining: string[] = [];

  const stripQuotes = (v: string) => v.replace(/^"(.*)"$/, '$1').trim();

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower.startsWith('from:')) {
      filters.from = stripQuotes(token.slice(5)).replace(/^@+/, '');
    } else if (lower.startsWith('has:')) {
      filters.has = stripQuotes(token.slice(4)).toLowerCase();
    } else if (lower.startsWith('attr:')) {
      filters.attr = stripQuotes(token.slice(5)).toLowerCase();
    } else if (lower.startsWith('after:')) {
      filters.after = stripQuotes(token.slice(6));
    } else if (lower.startsWith('apres:') || lower.startsWith('après:')) {
      filters.after = stripQuotes(token.slice(6));
    } else if (lower.startsWith('before:')) {
      filters.before = stripQuotes(token.slice(7));
    } else if (lower.startsWith('avant:')) {
      filters.before = stripQuotes(token.slice(6));
    } else if (lower.startsWith('during:')) {
      filters.during = stripQuotes(token.slice(7));
    } else if (lower.startsWith('on:') || lower.startsWith('le:')) {
      filters.during = stripQuotes(token.slice(3));
    } else {
      remaining.push(token);
    }
  }

  filters.search = remaining.join(' ').trim();
  return filters;
};

const isValidIsoDate = (val: string) => /^\d{4}-\d{2}-\d{2}$/.test(val);

const ATTACHMENT_HAS_FILTERS = new Set([
  'file',
  'files',
  'fichier',
  'fichiers',
  'image',
  'images',
  'video',
  'videos',
  'audio',
  'vocal',
  'vocaux',
  'voice',
  'poll',
  'polls',
  'sondage',
  'sondages',
]);

const LINK_HAS_FILTERS = new Set(['link', 'links', 'lien', 'liens']);

const matchesHasFilter = (msg: any, filterHas: string): boolean => {
  if (!filterHas) return true;
  if (LINK_HAS_FILTERS.has(filterHas)) {
    return /https?:\/\//i.test(msg.content || '');
  }
  if (!Array.isArray(msg.attachments) || msg.attachments.length === 0) {
    return false;
  }
  if (filterHas === 'file' || filterHas === 'files' || filterHas === 'fichier' || filterHas === 'fichiers') {
    return msg.attachments.some((att: any) => String(att?.type || '').toLowerCase() !== 'poll');
  }
  if (filterHas === 'poll' || filterHas === 'polls' || filterHas === 'sondage' || filterHas === 'sondages') {
    return msg.attachments.some((att: any) => String(att?.type || '').toLowerCase() === 'poll');
  }

  return msg.attachments.some((att: any) => {
    const attType = String(att?.type || '').toLowerCase();
    const attMime = String(att?.mimeType || att?.mime_type || '').toLowerCase();
    const attTarget = `${att?.name || ''} ${att?.url || ''}`.toLowerCase();

    if (filterHas === 'image' || filterHas === 'images') {
      if (attType === 'image' || attType.startsWith('image/') || attMime.startsWith('image/')) {
        return true;
      }
      if (attType === 'file' || !attType) {
        return /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)(\?|$)/i.test(attTarget);
      }
      return false;
    }

    if (filterHas === 'video' || filterHas === 'videos') {
      if (attType === 'video' || attType.startsWith('video/') || attMime.startsWith('video/')) {
        return true;
      }
      if (attType === 'file' || !attType) {
        return /\.(mp4|mov|mkv|avi|m4v|3gp|webm)(\?|$)/i.test(attTarget);
      }
      return false;
    }

    if (filterHas === 'audio' || filterHas === 'vocal' || filterHas === 'vocaux' || filterHas === 'voice') {
      if (
        attType === 'audio' ||
        attType === 'voice' ||
        attType.startsWith('audio/') ||
        attMime.startsWith('audio/')
      ) {
        return true;
      }
      if (attType === 'file' || !attType) {
        return /\.(mp3|wav|ogg|m4a|aac|flac|opus)(\?|$)/i.test(attTarget);
      }
      return false;
    }

    return false;
  });
};

export default function SearchBar({
  channelId,
  serverId,
  isDM = false,
  onJumpToMessage,
  usersMap,
}: SearchBarProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuthStore();
  const { setSelectedChannelId, setHighlightedMessageId } = useAppStore();

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'channel' | 'server'>('channel');
  const [dateAfter, setDateAfter] = useState('');
  const [dateBefore, setDateBefore] = useState('');
  const [showDateFilters, setShowDateFilters] = useState(false);

  const [results, setResults] = useState<any[]>([]);
  const [channelNamesMap, setChannelNamesMap] = useState<Record<string, string>>({});
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const [fromIndex, setFromIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const searchSeqRef = useRef(0);
  const rawOffsetRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const lastSearchSigRef = useRef('');

  const dateLocale = i18n.language === 'fr' ? fr : i18n.language === 'es' ? es : enUS;

  const normalizedUsers = useMemo(() => {
    const seen = new Set<string>();
    const list: any[] = [];
    for (const [keyId, u] of Object.entries(usersMap || {})) {
      if (!u) continue;
      const uid = u.id || keyId;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      list.push({ ...u, id: uid });
    }
    return list;
  }, [usersMap]);

  const focusActiveInput = () => {
    if (window.innerWidth < 768) {
      setTimeout(() => mobileInputRef.current?.focus(), 20);
    } else {
      desktopInputRef.current?.focus();
    }
  };

  useEscapeKey(
    isOpen,
    () => {
      setIsOpen(false);
      desktopInputRef.current?.blur();
      mobileInputRef.current?.blur();
    },
    30
  );

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setIsOpen(true);
        setTimeout(() => {
          if (window.innerWidth < 768) {
            mobileInputRef.current?.focus();
            mobileInputRef.current?.select();
          } else {
            desktopInputRef.current?.focus();
            desktopInputRef.current?.select();
          }
        }, 20);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  useEffect(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    searchSeqRef.current++;
    rawOffsetRef.current = 0;
    lastSearchSigRef.current = '';
    setScope('channel');
    setResults([]);
    setHasSearched(false);
    setHasMore(false);
    setDateAfter('');
    setDateBefore('');
    setShowDateFilters(false);
  }, [channelId, isDM]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Detect `from:` autocomplete at the end of query
  const fromMatch = useMemo(() => {
    const match = query.match(/(?:^|\s)from:(@?[^\s"]*)$/i);
    if (!match) return null;
    const prefixStart = query.length - match[1].length - 5;
    return {
      term: match[1].replace(/^@+/, '').toLowerCase(),
      replaceStart: prefixStart,
    };
  }, [query]);

  const fromSuggestions = useMemo(() => {
    if (!fromMatch) return [];
    const list = normalizedUsers.filter((u: any) => {
      const username = (u.username || '').toLowerCase();
      const display = (u.display_name || u.displayName || '').toLowerCase();
      return username.includes(fromMatch.term) || display.includes(fromMatch.term);
    });
    return list
      .sort((a: any, b: any) => {
        const aName = (a.username || a.display_name || '').toLowerCase();
        const bName = (b.username || b.display_name || '').toLowerCase();
        const aStarts = aName.startsWith(fromMatch.term) ? 0 : 1;
        const bStarts = bName.startsWith(fromMatch.term) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return aName.localeCompare(bName);
      })
      .slice(0, 8);
  }, [fromMatch, normalizedUsers]);

  useEffect(() => {
    setFromIndex(0);
  }, [fromMatch?.term]);

  const getViewableChannelsMap = useCallback(async (): Promise<Record<string, string> | null> => {
    if (!serverId || !user?.id || isDM) return null;
    const entry = await useAppStore
      .getState()
      .ensureServerData(serverId, { currentUserId: user.id });

    if (!entry) return null;

    const visibleChannels = computeVisibleServerChannels(
      entry.channels,
      entry.server,
      entry.roles,
      entry.members,
      user.id
    );

    const map: Record<string, string> = {};
    for (const c of visibleChannels) {
      if (c.type && c.type !== 'TEXT') continue;
      map[c.id] = c.name;
    }

    setChannelNamesMap(map);
    return map;
  }, [serverId, user?.id, isDM]);

  const hasActiveCriteria = useCallback(
    (qText: string, afterVal = dateAfter, beforeVal = dateBefore) => {
      const parsed = parseSearchQuery(qText);
      return !!(
        parsed.search ||
        parsed.from ||
        parsed.has ||
        parsed.attr ||
        parsed.after ||
        parsed.before ||
        parsed.during ||
        afterVal ||
        beforeVal
      );
    },
    [dateAfter, dateBefore]
  );

  const buildSearchSig = useCallback(
    (
      targetScope: 'channel' | 'server',
      afterVal: string,
      beforeVal: string,
      qText: string
    ) => `${channelId}|${isDM}|${targetScope}|${afterVal}|${beforeVal}|${qText}`,
    [channelId, isDM]
  );

  const runSearch = useCallback(
    async (
      targetScope: 'channel' | 'server' = scope,
      append = false,
      overrideAfter = dateAfter,
      overrideBefore = dateBefore,
      overrideQuery = query
    ) => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      if (!hasActiveCriteria(overrideQuery, overrideAfter, overrideBefore)) return;

      const reqId = ++searchSeqRef.current;
      const offsetToUse = append ? rawOffsetRef.current : 0;
      if (!append) {
        lastSearchSigRef.current = buildSearchSig(
          targetScope,
          overrideAfter,
          overrideBefore,
          overrideQuery
        );
      }

      if (append) {
        setIsLoadingMore(true);
      } else {
        setIsSearching(true);
        setHasSearched(true);
        setIsOpen(true);
        setHasMore(false);
      }

      const parsed = parseSearchQuery(overrideQuery);
      const filterHas = parsed.has || parsed.attr;
      const effectiveAfter = isValidIsoDate(parsed.during)
        ? parsed.during
        : isValidIsoDate(parsed.after)
        ? parsed.after
        : overrideAfter;
      const effectiveBefore = isValidIsoDate(parsed.during)
        ? parsed.during
        : isValidIsoDate(parsed.before)
        ? parsed.before
        : overrideBefore;

      let viewableMap: Record<string, string> | null = null;
      if (!isDM && targetScope === 'server' && serverId) {
        viewableMap = await getViewableChannelsMap();
      }
      if (reqId !== searchSeqRef.current) return;

      let allowedIds: string[] | null = null;
      if (!isDM && targetScope === 'server' && serverId) {
        allowedIds = viewableMap ? Object.keys(viewableMap) : [channelId];
        if (allowedIds.length === 0) {
          if (!append) setResults([]);
          setHasMore(false);
          setIsSearching(false);
          setIsLoadingMore(false);
          return;
        }
      }

      let resolvedAuthorId: string | null = null;
      if (parsed.from) {
        const needle = parsed.from.toLowerCase();
        const findInList = (list: any[]) =>
          list.find(
            (u: any) =>
              u.username?.toLowerCase() === needle ||
              u.display_name?.toLowerCase() === needle ||
              u.displayName?.toLowerCase() === needle
          ) ||
          list.find(
            (u: any) =>
              u.username?.toLowerCase().startsWith(needle) ||
              u.display_name?.toLowerCase().startsWith(needle) ||
              u.displayName?.toLowerCase().startsWith(needle)
          ) ||
          list.find(
            (u: any) =>
              u.username?.toLowerCase().includes(needle) ||
              u.display_name?.toLowerCase().includes(needle) ||
              u.displayName?.toLowerCase().includes(needle)
          );

        let targetUser = findInList(normalizedUsers);

        if (!targetUser) {
          const globalProfiles = Object.values(useAppStore.getState().globalProfiles || {});
          targetUser = findInList(globalProfiles);
        }

        if (!targetUser) {
          const { data: matchedProfiles } = await supabase
            .from('profiles')
            .select('id, username')
            .ilike('username', `%${needle}%`)
            .limit(1);
          if (matchedProfiles && matchedProfiles.length > 0) {
            targetUser = matchedProfiles[0];
          }
        }

        if (reqId !== searchSeqRef.current) return;
        resolvedAuthorId = targetUser?.id || '00000000-0000-0000-0000-000000000000';
      }

      const isLinkFilter = LINK_HAS_FILTERS.has(filterHas);
      const isAttachmentFilter = ATTACHMENT_HAS_FILTERS.has(filterHas);
      const scanBatchSize = filterHas ? 100 : SEARCH_PAGE_SIZE;
      const maxBatchesPerRun = filterHas ? 15 : 1;

      const buildBatchQuery = (
        rangeStart: number,
        rangeEnd: number,
        useAttachmentDbPrefilter: boolean
      ) => {
        let q = supabase
          .from(isDM ? 'dm_messages' : 'messages')
          .select('*')
          .order('created_at', { ascending: false })
          .range(rangeStart, rangeEnd);

        if (isDM) {
          q = q.eq('dm_id', channelId);
        } else if (targetScope === 'server' && serverId && allowedIds) {
          q = q.eq('server_id', serverId).in('channel_id', allowedIds);
        } else {
          q = q.eq('channel_id', channelId);
        }

        if (parsed.search) {
          q = q.ilike('content', `%${parsed.search}%`);
        }

        if (effectiveAfter && isValidIsoDate(effectiveAfter)) {
          const startDate = new Date(`${effectiveAfter}T00:00:00`);
          if (!isNaN(startDate.getTime())) {
            q = q.gte('created_at', startDate.toISOString());
          }
        }

        if (effectiveBefore && isValidIsoDate(effectiveBefore)) {
          const endDate = new Date(`${effectiveBefore}T23:59:59.999`);
          if (!isNaN(endDate.getTime())) {
            q = q.lte('created_at', endDate.toISOString());
          }
        }

        if (resolvedAuthorId) {
          q = q.eq('author_id', resolvedAuthorId);
        }

        if (isLinkFilter) {
          q = q.ilike('content', '%http%');
        } else if (isAttachmentFilter && useAttachmentDbPrefilter) {
          q = q.not('attachments', 'is', null).neq('attachments', '[]');
        }

        return q;
      };

      let currentOffset = offsetToUse;
      let batchesFetched = 0;
      let exhaustedDb = false;
      let useAttachmentDbPrefilter = isAttachmentFilter;
      const collected: any[] = [];
      const seenIds = new Set<string>(append ? results.map((m) => m.id) : []);

      while (batchesFetched < maxBatchesPerRun && collected.length < SEARCH_PAGE_SIZE) {
        batchesFetched += 1;
        let { data, error } = await buildBatchQuery(
          currentOffset,
          currentOffset + scanBatchSize - 1,
          useAttachmentDbPrefilter
        );

        if (reqId !== searchSeqRef.current) return;

        // Graceful fallback if PostgREST rejects jsonb neq('[]') on any deployment
        if (error && useAttachmentDbPrefilter) {
          useAttachmentDbPrefilter = false;
          const retryRes = await buildBatchQuery(
            currentOffset,
            currentOffset + scanBatchSize - 1,
            false
          );
          if (reqId !== searchSeqRef.current) return;
          data = retryRes.data;
          error = retryRes.error;
        }

        if (error) {
          console.error('Search error', error);
          setIsSearching(false);
          setIsLoadingMore(false);
          return;
        }

        const rawRows = data || [];
        currentOffset += rawRows.length;

        const filteredRows = filterHas
          ? rawRows.filter((msg) => matchesHasFilter(msg, filterHas))
          : rawRows;

        for (const msg of filteredRows) {
          if (!seenIds.has(msg.id)) {
            seenIds.add(msg.id);
            collected.push(msg);
          }
        }

        if (rawRows.length < scanBatchSize) {
          exhaustedDb = true;
          break;
        }
      }

      rawOffsetRef.current = currentOffset;
      setHasMore(!exhaustedDb);

      if (append) {
        setResults((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const unique = collected.filter((m) => !existingIds.has(m.id));
          return [...prev, ...unique];
        });
      } else {
        setResults(collected);
      }

      setIsSearching(false);
      setIsLoadingMore(false);
    },
    [
      scope,
      dateAfter,
      dateBefore,
      query,
      hasActiveCriteria,
      buildSearchSig,
      isDM,
      serverId,
      channelId,
      normalizedUsers,
      getViewableChannelsMap,
    ]
  );

  // Live debounced search as user types (paused while picking partial `from:` suggestions)
  useEffect(() => {
    if (!isOpen) return;
    if (!hasActiveCriteria(query, dateAfter, dateBefore)) {
      rawOffsetRef.current = 0;
      lastSearchSigRef.current = '';
      setResults([]);
      setHasSearched(false);
      setHasMore(false);
      return;
    }

    const hasExactFromMatch =
      !!fromMatch &&
      fromMatch.term.length > 0 &&
      fromSuggestions.some((u: any) => {
        const username = (u.username || '').toLowerCase();
        const display = (u.display_name || u.displayName || '').toLowerCase();
        return username === fromMatch.term || display === fromMatch.term;
      });

    if (fromMatch && fromSuggestions.length > 0 && !hasExactFromMatch) {
      return;
    }

    const currentSig = buildSearchSig(scope, dateAfter, dateBefore, query);
    if (currentSig === lastSearchSigRef.current) {
      return;
    }

    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSearch(scope, false, dateAfter, dateBefore, query);
    }, 320);

    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [
    query,
    isOpen,
    dateAfter,
    dateBefore,
    scope,
    fromMatch,
    fromSuggestions,
    hasActiveCriteria,
    buildSearchSig,
    runSearch,
  ]);

  const applyFromSuggestion = (selectedUser: any) => {
    if (!fromMatch || !selectedUser) return;
    const rawName = selectedUser.username || selectedUser.display_name || selectedUser.displayName || '';
    const formatted = /\s/.test(rawName) ? `from:"${rawName}" ` : `from:${rawName} `;
    const nextQuery = query.slice(0, fromMatch.replaceStart) + formatted;
    setQuery(nextQuery);
    focusActiveInput();
    void runSearch(scope, false, dateAfter, dateBefore, nextQuery);
  };

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (fromMatch && fromSuggestions.length > 0) {
      applyFromSuggestion(fromSuggestions[fromIndex]);
      return;
    }
    await runSearch(scope, false, dateAfter, dateBefore, query);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (fromMatch && fromSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFromIndex((prev) => (prev + 1) % fromSuggestions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFromIndex(
          (prev) => (prev - 1 + fromSuggestions.length) % fromSuggestions.length
        );
      } else if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyFromSuggestion(fromSuggestions[fromIndex]);
      }
    }
  };

  const handleScopeChange = (nextScope: 'channel' | 'server') => {
    if (nextScope === scope) return;
    setScope(nextScope);
    if (hasActiveCriteria(query)) {
      void runSearch(nextScope, false, dateAfter, dateBefore, query);
    }
  };

  const applyQuickDateRange = (daysBack: number) => {
    const today = new Date();
    const start = new Date();
    start.setDate(today.getDate() - daysBack);
    const nextAfter = format(start, 'yyyy-MM-dd');
    const nextBefore = format(today, 'yyyy-MM-dd');
    setDateAfter(nextAfter);
    setDateBefore(nextBefore);
    void runSearch(scope, false, nextAfter, nextBefore, query);
  };

  const clearDates = () => {
    setDateAfter('');
    setDateBefore('');
    if (hasActiveCriteria(query, '', '')) {
      void runSearch(scope, false, '', '', query);
    } else {
      setResults([]);
      setHasSearched(false);
      setHasMore(false);
    }
  };

  const insertFilter = (filterText: string, autoSearch = false) => {
    const trimmed = query.trim();
    const nextQuery = trimmed ? `${trimmed} ${filterText}` : filterText;
    setQuery(nextQuery);
    focusActiveInput();
    if (autoSearch) {
      void runSearch(scope, false, dateAfter, dateBefore, nextQuery);
    }
  };

  const clearAllSearch = () => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    searchSeqRef.current++;
    rawOffsetRef.current = 0;
    lastSearchSigRef.current = '';
    setQuery('');
    setDateAfter('');
    setDateBefore('');
    setResults([]);
    setHasSearched(false);
    setHasMore(false);
    setIsSearching(false);
    focusActiveInput();
  };

  const handleResultClick = (msg: any) => {
    setIsOpen(false);
    if (!isDM && msg.channel_id && msg.channel_id !== channelId) {
      setHighlightedMessageId(msg.id);
      setSelectedChannelId(msg.channel_id);
    } else {
      onJumpToMessage(msg.id);
    }
  };

  const hasFiltersActive = !!(query.trim() || dateAfter || dateBefore);
  const parsedSearchText = useMemo(() => parseSearchQuery(query).search, [query]);

  return (
    <div className="relative" ref={containerRef}>
      {/* Mobile / small screen compact icon trigger */}
      <button
        type="button"
        onClick={() => {
          const next = !isOpen;
          setIsOpen(next);
          if (next) {
            setTimeout(() => mobileInputRef.current?.focus(), 30);
          }
        }}
        className={`md:hidden relative p-2 rounded-md transition-colors ${
          isOpen || hasFiltersActive
            ? 'bg-indigo-500/20 text-indigo-300'
            : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50'
        }`}
        title={t('chatArea.searchWithShortcut', 'Rechercher (Ctrl+F)...')}
      >
        <Search className="w-5 h-5" />
        {hasFiltersActive && (
          <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-indigo-400" />
        )}
      </button>

      {/* Desktop inline input */}
      <form onSubmit={handleSearch} className="hidden md:flex relative items-center">
        <div
          className={`flex items-center bg-zinc-900 border transition-all duration-200 overflow-hidden ${
            isOpen
              ? 'border-indigo-500 ring-2 ring-indigo-500/20 w-64 rounded-md'
              : 'border-zinc-700 w-48 rounded-md hover:border-zinc-500'
          }`}
        >
          <input
            ref={desktopInputRef}
            type="text"
            placeholder={t('chatArea.searchWithShortcut', 'Rechercher (Ctrl+F)...')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!isOpen) setIsOpen(true);
            }}
            onKeyDown={handleInputKeyDown}
            onFocus={() => setIsOpen(true)}
            className="w-full bg-transparent border-none text-sm text-zinc-200 px-3 py-1.5 focus:outline-none placeholder:text-zinc-500"
          />
          <div className="pr-2 flex items-center gap-1">
            {(query || dateAfter || dateBefore) && (
              <button
                type="button"
                onClick={clearAllSearch}
                className="p-0.5 text-zinc-500 hover:text-zinc-300"
                title={t('common.clear', 'Effacer')}
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="submit"
              className="p-0.5 text-zinc-500 hover:text-indigo-400 transition-colors"
              title={t('common.search', 'Rechercher')}
            >
              <Search className="w-4 h-4" />
            </button>
          </div>
        </div>
      </form>

      {/* Search Flyout / Results Panel */}
      {isOpen && (
        <div className="fixed inset-x-3 top-14 max-h-[75vh] md:absolute md:inset-x-auto md:top-full md:right-0 md:mt-2 md:w-96 md:max-h-[min(480px,calc(100vh-96px))] bg-zinc-800 border border-zinc-700 shadow-2xl rounded-lg overflow-hidden z-50 flex flex-col">
          {/* Mobile input bar inside flyout */}
          <form
            onSubmit={handleSearch}
            className="md:hidden shrink-0 bg-zinc-900 border-b border-zinc-700 p-2 flex items-center gap-2"
          >
            <div className="flex-1 flex items-center bg-zinc-800 border border-zinc-700 rounded-md px-2.5 py-1.5 focus-within:border-indigo-500">
              <Search className="w-4 h-4 text-zinc-400 mr-2 shrink-0" />
              <input
                ref={mobileInputRef}
                type="text"
                placeholder={t('chatArea.searchPlaceholder', 'Rechercher des messages...')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              {hasFiltersActive && (
                <button
                  type="button"
                  onClick={clearAllSearch}
                  className="text-zinc-400 hover:text-zinc-200 ml-1"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium shrink-0"
            >
              OK
            </button>
          </form>

          {/* Scope + Date filter toggle header */}
          <div className="shrink-0 bg-zinc-900/95 border-b border-zinc-700 px-2 py-1.5 flex items-center gap-1">
            {!isDM && serverId && (
              <>
                <button
                  type="button"
                  onClick={() => handleScopeChange('channel')}
                  className={`flex-1 py-1 px-2 rounded text-xs font-medium transition-colors ${
                    scope === 'channel'
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  {t('chatArea.searchCurrentChannel', 'Salon actuel')}
                </button>
                <button
                  type="button"
                  onClick={() => handleScopeChange('server')}
                  className={`flex-1 py-1 px-2 rounded text-xs font-medium transition-colors ${
                    scope === 'server'
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  {t('chatArea.searchEntireServer', 'Tout le serveur')}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowDateFilters((prev) => !prev)}
              className={`inline-flex items-center gap-1 py-1 px-2 rounded text-xs font-medium transition-colors ${
                showDateFilters || dateAfter || dateBefore
                  ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
              } ${isDM || !serverId ? 'ml-auto' : ''}`}
              title={t('chatArea.filterByDate', 'Filtrer par date')}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Date</span>
              {(dateAfter || dateBefore) && (
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
              )}
            </button>
          </div>

          {/* Scrollable content area */}
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col">
            {/* Collapsible Date Filter Panel */}
            {showDateFilters && (
              <div className="p-2.5 bg-zinc-900/70 border-b border-zinc-700 flex flex-col gap-2 text-xs shrink-0">
                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                  <span className="text-zinc-400 font-medium">Période rapide :</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => applyQuickDateRange(0)}
                      className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700"
                    >
                      Aujourd&apos;hui
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickDateRange(7)}
                      className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700"
                    >
                      7 jours
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickDateRange(30)}
                      className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700"
                    >
                      30 jours
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                    <span>Après le</span>
                    <input
                      type="date"
                      value={dateAfter}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDateAfter(val);
                        if (hasActiveCriteria(query, val, dateBefore)) {
                          void runSearch(scope, false, val, dateBefore, query);
                        }
                      }}
                      className="bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
                    <span>Avant le</span>
                    <input
                      type="date"
                      value={dateBefore}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDateBefore(val);
                        if (hasActiveCriteria(query, dateAfter, val)) {
                          void runSearch(scope, false, dateAfter, val, query);
                        }
                      }}
                      className="bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                    />
                  </label>
                </div>

                {(dateAfter || dateBefore) && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={clearDates}
                      className="text-[11px] text-red-400 hover:text-red-300"
                    >
                      Réinitialiser les dates
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* `from:` username autocomplete */}
            {fromMatch && (
              <div className="border-b border-zinc-700 bg-zinc-900/50 p-1.5 flex flex-col gap-0.5 shrink-0">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center justify-between">
                  <span>Utilisateurs correspondants</span>
                  <span className="font-normal text-zinc-500 normal-case">Tab / Entrée</span>
                </div>
                {fromSuggestions.length > 0 ? (
                  fromSuggestions.map((u: any, idx: number) => {
                    const isSelected = idx === fromIndex;
                    const displayName = u.display_name || u.displayName || u.username;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyFromSuggestion(u);
                        }}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-indigo-500/20 text-indigo-200'
                            : 'text-zinc-300 hover:bg-zinc-700/50'
                        }`}
                      >
                        <UserAvatar
                          user={{
                            username: u.username || displayName,
                            avatar_url: u.avatar_url || u.avatarUrl,
                          }}
                          size="xs"
                          showStatus={false}
                        />
                        <span className="font-medium truncate">{displayName}</span>
                        {u.username && displayName !== u.username && (
                          <span className="text-zinc-500 truncate">@{u.username}</span>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <div className="px-2 py-2 text-xs text-zinc-500">
                    Aucun utilisateur correspondant
                  </div>
                )}
              </div>
            )}

            {/* Quick filter helper hints when empty */}
            {!hasFiltersActive && !hasSearched && !fromMatch && (
              <div className="p-3 text-xs flex flex-col gap-1.5">
                <div className="text-zinc-400 font-semibold uppercase tracking-wider mb-1">
                  {t('chatArea.searchFiltersTitle', 'Filtres de recherche')}
                </div>
                <button
                  type="button"
                  onClick={() => insertFilter('from:', false)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <User className="w-4 h-4 text-indigo-400" />
                  <span>
                    <span className="font-semibold">from:</span>{' '}
                    {t('chatArea.searchFilterUser', 'utilisateur')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => insertFilter('has:file ', true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <FileType className="w-4 h-4 text-emerald-400" />
                  <span>
                    <span className="font-semibold">has:file</span>{' '}
                    {t('chatArea.searchFilterFiles', 'messages avec fichiers')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => insertFilter('has:image ', true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <Filter className="w-4 h-4 text-sky-400" />
                  <span>
                    <span className="font-semibold">has:image</span>{' '}
                    {t('chatArea.searchFilterImages', 'messages avec images')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => insertFilter('has:video ', true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <Video className="w-4 h-4 text-purple-400" />
                  <span>
                    <span className="font-semibold">has:video</span>{' '}
                    {t('chatArea.searchFilterVideos', 'messages avec vidéos')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => insertFilter('has:audio ', true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <Mic className="w-4 h-4 text-pink-400" />
                  <span>
                    <span className="font-semibold">has:audio</span>{' '}
                    {t('chatArea.searchFilterAudio', 'messages vocaux / audio')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => insertFilter('has:link ', true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <Link2 className="w-4 h-4 text-cyan-400" />
                  <span>
                    <span className="font-semibold">has:link</span>{' '}
                    {t('chatArea.searchFilterLinks', 'messages avec liens')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowDateFilters(true)}
                  className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left"
                >
                  <Calendar className="w-4 h-4 text-amber-400" />
                  <span>
                    <span className="font-semibold">after: / before:</span>{' '}
                    {t('chatArea.searchFilterDate', 'filtrer par date (AAAA-MM-JJ)')}
                  </span>
                </button>
              </div>
            )}

            {isSearching && (
              <div className="flex-1 flex items-center justify-center py-8 text-zinc-400">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500 shrink-0" />
                <span className="ml-3 text-sm">
                  {t('chatArea.searching', 'Recherche en cours...')}
                </span>
              </div>
            )}

            {!isSearching && hasSearched && results.length === 0 && !hasMore && (
              <div className="flex-1 flex flex-col items-center justify-center py-8 text-zinc-500">
                <Search className="w-10 h-10 mb-3 opacity-20" />
                <span className="text-sm">
                  {t('chatArea.noSearchResults', 'Aucun résultat trouvé')}
                </span>
              </div>
            )}

            {!isSearching && hasSearched && results.length === 0 && hasMore && (
              <div className="flex-1 flex flex-col items-center justify-center py-6 px-4 text-center text-zinc-400 gap-3">
                <Search className="w-8 h-8 opacity-30" />
                <span className="text-xs text-zinc-400">
                  {t(
                    'chatArea.noRecentMatchesContinue',
                    'Aucun résultat dans les messages récents analysés.'
                  )}
                </span>
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={() => runSearch(scope, true, dateAfter, dateBefore, query)}
                  className="py-1.5 px-3 rounded-md bg-zinc-900 hover:bg-zinc-700 text-xs font-medium text-indigo-300 flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {isLoadingMore ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('chatArea.searching', 'Recherche en cours...')}</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>
                        {t('chatArea.continueOlderSearch', 'Chercher dans les messages plus anciens')}
                      </span>
                    </>
                  )}
                </button>
              </div>
            )}

            {!isSearching && results.length > 0 && (
              <div className="flex flex-col">
                <div className="bg-zinc-800/95 border-b border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-400 flex justify-between items-center">
                  <span>
                    {t('chatArea.searchResultsCount', {
                      count: results.length,
                      defaultValue: `${results.length} résultat${results.length > 1 ? 's' : ''}`,
                    })}
                  </span>
                </div>
                <div className="px-2 py-2 space-y-1">
                  {results.map((msg) => {
                    const author =
                      usersMap[msg.author_id] ||
                      useAppStore.getState().globalProfiles?.[msg.author_id];
                    const timestamp = new Date(msg.created_at);
                    const chName =
                      !isDM && msg.channel_id ? channelNamesMap[msg.channel_id] : null;

                    return (
                      <div
                        key={msg.id}
                        onClick={() => handleResultClick(msg)}
                        className="group flex flex-col gap-1 p-3 rounded-md hover:bg-zinc-700/50 cursor-pointer transition-colors border border-transparent hover:border-zinc-600/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <UserAvatar
                              user={author || { username: 'User' }}
                              size="sm"
                              showStatus={false}
                            />
                            <span className="text-sm font-medium text-zinc-200 truncate">
                              {author?.username || 'User'}
                            </span>
                            {scope === 'server' && chName && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-indigo-300 bg-indigo-500/15 px-1.5 py-0.5 rounded shrink-0">
                                <Hash className="w-2.5 h-2.5" />
                                {chName}
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] text-zinc-500 shrink-0">
                            {format(timestamp, 'dd MMM yyyy', { locale: dateLocale })}
                          </span>
                        </div>

                        <div className="text-sm text-zinc-300 line-clamp-3 ml-7 break-words">
                          <MessageSnippet content={msg.content} highlightQuery={parsedSearchText} />
                        </div>

                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="ml-7 mt-1 text-xs text-indigo-400 flex items-center gap-1 bg-indigo-500/10 self-start px-2 py-1 rounded w-fit">
                            <FileType className="w-3 h-3" />
                            <span>
                              {msg.attachments.length}{' '}
                              {t('chatArea.attachedFile', 'Fichier joint')}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {hasMore && (
                  <div className="p-2 pt-0 border-t border-zinc-700/50 mt-1">
                    <button
                      type="button"
                      disabled={isLoadingMore}
                      onClick={() => runSearch(scope, true, dateAfter, dateBefore, query)}
                      className="w-full py-2 px-3 rounded-md bg-zinc-900/70 hover:bg-zinc-700 text-xs font-medium text-indigo-300 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Chargement...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>{t('chatArea.loadMoreResults', 'Charger plus')}</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
