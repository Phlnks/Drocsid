import React, { useState, useEffect, useRef } from 'react';
import { Search, X, Filter, Loader2, FileType, User, Hash } from 'lucide-react';
import { supabase } from '../../supabase';
import { format } from 'date-fns';
import { fr, enUS, es } from 'date-fns/locale';
import UserAvatar from './UserAvatar';
import { useTranslation } from 'react-i18next';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { useAuthStore } from '../../store/authStore';
import { useAppStore } from '../../store/appStore';

interface SearchBarProps {
  channelId: string;
  serverId?: string;
  isDM?: boolean;
  onJumpToMessage: (id: string) => void;
  usersMap: Record<string, any>;
}

export default function SearchBar({ channelId, serverId, isDM = false, onJumpToMessage, usersMap }: SearchBarProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuthStore();
  const { setSelectedChannelId, setHighlightedMessageId } = useAppStore();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'channel' | 'server'>('channel');
  const [results, setResults] = useState<any[]>([]);
  const [channelNamesMap, setChannelNamesMap] = useState<Record<string, string>>({});
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const dateLocale = i18n.language === 'fr' ? fr : i18n.language === 'es' ? es : enUS;

  useEscapeKey(
    isOpen,
    () => {
      setIsOpen(false);
      inputRef.current?.blur();
    },
    30
  );

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setIsOpen(true);
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  useEffect(() => {
    setScope('channel');
    setResults([]);
    setHasSearched(false);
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

  const getViewableChannelsMap = async (): Promise<Record<string, string> | null> => {
    if (!serverId || !user?.id || isDM) return null;
    const [
      { data: srv },
      { data: chs },
      { data: roles },
      { data: member },
    ] = await Promise.all([
      supabase.from('servers').select('owner_id').eq('id', serverId).maybeSingle(),
      supabase.from('channels').select('id, name, type').eq('server_id', serverId),
      supabase.from('roles').select('id, permissions').eq('server_id', serverId),
      supabase.from('server_members').select('roles').eq('server_id', serverId).eq('user_id', user.id).maybeSingle(),
    ]);

    const isOwner = srv?.owner_id === user.id;
    const map: Record<string, string> = {};

    for (const c of chs || []) {
      if (c.type && c.type !== 'TEXT') continue;
      if (isOwner) {
        map[c.id] = c.name;
        continue;
      }
      const isRestricted = (roles || []).some((r: any) => r.permissions?.includes(`RESTRICT_CHANNEL_${c.id}`));
      let isAdmin = false;
      let isDenied = false;
      let isAllowed = false;

      if (member && Array.isArray(member.roles)) {
        if (member.roles.includes('owner')) {
          map[c.id] = c.name;
          continue;
        }
        const userRoles = (roles || []).filter((r: any) => member.roles.includes(r.id));
        for (const role of userRoles) {
          if (role.permissions?.includes('ADMINISTRATOR')) isAdmin = true;
          if (role.permissions?.includes(`DENY_CHANNEL_${c.id}`)) isDenied = true;
          if (role.permissions?.includes(`ALLOW_CHANNEL_${c.id}`)) isAllowed = true;
        }
      }

      if (isAdmin || isAllowed || (!isRestricted && !isDenied)) {
        map[c.id] = c.name;
      }
    }

    setChannelNamesMap(map);
    return map;
  };

  const runSearch = async (targetScope: 'channel' | 'server' = scope) => {
    if (!query.trim() && Object.keys(parseQuery(query)).length === 0) return;

    setIsSearching(true);
    setHasSearched(true);
    setIsOpen(true);

    const { from, has, attr, search } = parseQuery(query);
    const filterHas = has || attr;

    let viewableMap: Record<string, string> | null = null;
    if (!isDM && targetScope === 'server' && serverId) {
      viewableMap = await getViewableChannelsMap();
    }

    let q = supabase
      .from(isDM ? 'dm_messages' : 'messages')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (isDM) {
      q = q.eq('dm_id', channelId);
    } else if (targetScope === 'server' && serverId) {
      const allowedIds = viewableMap ? Object.keys(viewableMap) : [channelId];
      if (allowedIds.length === 0) {
        setResults([]);
        setIsSearching(false);
        return;
      }
      q = q.eq('server_id', serverId).in('channel_id', allowedIds);
    } else {
      q = q.eq('channel_id', channelId);
    }

    if (search) {
      q = q.ilike('content', `%${search}%`);
    }

    if (from) {
      const targetUser = Object.values(usersMap).find(
        (u: any) => u.username?.toLowerCase() === from.toLowerCase() || u.display_name?.toLowerCase() === from.toLowerCase()
      );
      if (targetUser) {
        q = q.eq('author_id', targetUser.id);
      } else {
        q = q.eq('author_id', '00000000-0000-0000-0000-000000000000');
      }
    }

    const { data, error } = await q;

    if (error) {
      console.error("Search error", error);
      setIsSearching(false);
      return;
    }

    let finalResults = data || [];

    if (filterHas) {
      finalResults = finalResults.filter(msg => {
        if (!msg.attachments || msg.attachments.length === 0) return false;

        if (filterHas === 'file' || filterHas === 'fichier') return true;

        return msg.attachments.some((att: any) => {
          if (filterHas === 'image' && att.type === 'image') return true;
          if (filterHas === 'video' && att.type === 'video') return true;
          if ((filterHas === 'audio' || filterHas === 'vocal') && att.type === 'audio') return true;
          if (filterHas === 'link' || filterHas === 'lien') return !!msg.content?.match(/https?:\/\//);
          return false;
        });
      });
    }

    setResults(finalResults);
    setIsSearching(false);
  };

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await runSearch(scope);
  };

  const handleScopeChange = (nextScope: 'channel' | 'server') => {
    if (nextScope === scope) return;
    setScope(nextScope);
    if (query.trim()) {
      void runSearch(nextScope);
    }
  };

  const parseQuery = (text: string) => {
    const filters = { from: '', has: '', attr: '', search: '' };
    const parts = text.split(' ');
    const remaining = [];

    for (const part of parts) {
      if (part.startsWith('from:')) filters.from = part.substring(5);
      else if (part.startsWith('has:')) filters.has = part.substring(4);
      else if (part.startsWith('attr:')) filters.attr = part.substring(5);
      else remaining.push(part);
    }
    filters.search = remaining.join(' ').trim();
    return filters;
  };

  const insertFilter = (filterText: string) => {
    setQuery(prev => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${filterText}` : filterText;
    });
    inputRef.current?.focus();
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

  return (
    <div className="relative" ref={containerRef}>
      <form
        onSubmit={handleSearch}
        className="relative flex items-center"
      >
        <div className={`flex items-center bg-zinc-900 border transition-all duration-200 overflow-hidden ${isOpen ? 'border-indigo-500 ring-2 ring-indigo-500/20 w-64 rounded-md' : 'border-zinc-700 w-48 rounded-md hover:border-zinc-500'}`}>
          <input
            ref={inputRef}
            type="text"
            placeholder={t("chatArea.searchWithShortcut", "Rechercher (Ctrl+F)...")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setIsOpen(true)}
            className="w-full bg-transparent border-none text-sm text-zinc-200 px-3 py-1.5 focus:outline-none placeholder:text-zinc-500"
          />
          <div className="pr-3 flex items-center">
            {query ? (
              <button
                type="button"
                onClick={() => { setQuery(''); setResults([]); setHasSearched(false); }}
                className="text-zinc-500 hover:text-zinc-300"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <Search className="w-4 h-4 text-zinc-500" />
            )}
          </div>
        </div>
      </form>

      {/* Search Flyout / Results Panel */}
      {isOpen && (
        <div className="absolute top-full right-0 mt-2 w-80 max-h-[420px] bg-zinc-800 border border-zinc-700 shadow-2xl rounded-lg overflow-y-auto custom-scrollbar z-50 flex flex-col">
          {!isDM && serverId && (
            <div className="sticky top-0 z-20 bg-zinc-900/95 border-b border-zinc-700 px-2 py-1.5 flex items-center gap-1">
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
            </div>
          )}

          {!query && !hasSearched && (
            <div className="p-3 text-xs flex flex-col gap-2">
              <div className="text-zinc-400 font-semibold uppercase tracking-wider mb-1">
                {t('chatArea.searchFiltersTitle', 'Filtres de recherche')}
              </div>
              <button type="button" onClick={() => insertFilter('from:')} className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left">
                <User className="w-4 h-4 text-indigo-400" />
                <span><span className="font-semibold">from:</span> {t('chatArea.searchFilterUser', 'utilisateur')}</span>
              </button>
              <button type="button" onClick={() => insertFilter('has:file')} className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left">
                <FileType className="w-4 h-4 text-emerald-400" />
                <span><span className="font-semibold">has:file</span> {t('chatArea.searchFilterFiles', 'messages avec fichiers')}</span>
              </button>
              <button type="button" onClick={() => insertFilter('has:image')} className="flex items-center gap-2 text-zinc-300 hover:bg-zinc-700 p-2 rounded-md transition-colors text-left">
                <Filter className="w-4 h-4 text-sky-400" />
                <span><span className="font-semibold">has:image</span> {t('chatArea.searchFilterImages', 'messages avec images')}</span>
              </button>
            </div>
          )}

          {isSearching && (
            <div className="flex-1 flex items-center justify-center py-8 text-zinc-400">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-500 shrink-0" />
              <span className="ml-3 text-sm">{t('chatArea.searching', 'Recherche en cours...')}</span>
            </div>
          )}

          {!isSearching && hasSearched && results.length === 0 && (
            <div className="flex-1 flex flex-col items-center justify-center py-8 text-zinc-500">
              <Search className="w-10 h-10 mb-3 opacity-20" />
              <span className="text-sm">{t('chatArea.noSearchResults', 'Aucun résultat trouvé')}</span>
            </div>
          )}

          {!isSearching && results.length > 0 && (
            <div className="flex flex-col">
              <div className="sticky top-[37px] bg-zinc-800/95 backdrop-blur-sm border-b border-zinc-700 p-2 text-xs font-semibold text-zinc-400 z-10 flex justify-between items-center">
                <span>
                  {t('chatArea.searchResultsCount', {
                    count: results.length,
                    defaultValue: `${results.length} résultat${results.length > 1 ? 's' : ''}`,
                  })}
                </span>
              </div>
              <div className="px-2 py-2">
                {results.map((msg) => {
                  const author = usersMap[msg.author_id];
                  const timestamp = new Date(msg.created_at);
                  const chName = !isDM && msg.channel_id ? channelNamesMap[msg.channel_id] : null;

                  return (
                    <div
                      key={msg.id}
                      onClick={() => handleResultClick(msg)}
                      className="group flex flex-col gap-1 p-3 rounded-md hover:bg-zinc-700/50 cursor-pointer transition-colors border border-transparent hover:border-zinc-600/50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <UserAvatar user={author || { username: 'User' }} size="sm" showStatus={false} />
                          <span className="text-sm font-medium text-zinc-200 truncate">{author?.username || 'User'}</span>
                          {scope === 'server' && chName && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-indigo-300 bg-indigo-500/15 px-1.5 py-0.5 rounded shrink-0">
                              <Hash className="w-2.5 h-2.5" />
                              {chName}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-zinc-500 shrink-0">
                          {format(timestamp, 'dd MMM', { locale: dateLocale })}
                        </span>
                      </div>

                      <div className="text-sm text-zinc-300 line-clamp-3 ml-7">
                        {msg.content}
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
            </div>
          )}
        </div>
      )}
    </div>
  );
}

