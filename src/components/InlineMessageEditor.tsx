import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AtSign, Bold, Check, Code, EyeOff, Hash, List, Volume2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../store/appStore";
import { useEscapeKey } from "../lib/useEscapeKey";
import { Tooltip } from "./ui/Tooltip";
import UserAvatar from "./ui/UserAvatar";
import {
  filterStandardEmojis,
  loadStandardEmojis,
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

type EditAutocompleteTrigger =
  | { type: "mention"; query: string; replaceStart: number }
  | { type: "channel"; query: string; replaceStart: number }
  | { type: "emoji"; query: string; replaceStart: number };

interface EmojiSuggestionItem {
  id: string;
  shortcode: string;
  label: string;
  url?: string;
  emoji?: string;
  isCustom: boolean;
}

interface InlineMessageEditorProps {
  messageId: string;
  value: string;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  usersMap?: Record<string, any>;
  serverId?: string | null;
  isDM?: boolean;
  onChange: (nextValue: string) => void;
  onSave: (msgId: string) => void;
  onCancel: () => void;
}

export default function InlineMessageEditor({
  messageId,
  value,
  inputRef,
  usersMap = {},
  serverId = null,
  isDM = false,
  onChange,
  onSave,
  onCancel,
}: InlineMessageEditorProps) {
  const { t } = useTranslation();
  const [autocomplete, setAutocomplete] = useState<EditAutocompleteTrigger | null>(null);
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);
  const [selectionRange, setSelectionRange] = useState<{ start: number; end: number } | null>(null);
  const [standardEmojis, setStandardEmojis] = useState<StandardEmojiItem[]>([]);
  const [serverEmojis, setServerEmojis] = useState<{ name: string; url: string }[]>([]);
  const activeOptionRef = useRef<HTMLDivElement>(null);

  const serverChannels = useAppStore((state) =>
    serverId && !isDM ? state.serverChannels[serverId] : undefined
  );

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 300)}px`;
  }, [value, inputRef]);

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

  const cachedServerEmojis = useAppStore((state) =>
    serverId && !isDM ? state.serverDataCache[serverId]?.server?.custom_emojis : undefined
  );

  useEffect(() => {
    if (!serverId || isDM) {
      setServerEmojis([]);
      return;
    }
    if (Array.isArray(cachedServerEmojis)) {
      setServerEmojis(cachedServerEmojis);
      return;
    }
    let active = true;
    useAppStore
      .getState()
      .ensureServerData(serverId)
      .then((entry) => {
        if (active) {
          setServerEmojis(
            Array.isArray(entry?.server?.custom_emojis)
              ? entry.server.custom_emojis
              : []
          );
        }
      });
    return () => {
      active = false;
    };
  }, [serverId, isDM, cachedServerEmojis]);

  const usersList = useMemo(() => Object.values(usersMap || {}).filter(Boolean), [usersMap]);

  const mentionSuggestions = useMemo(() => {
    if (autocomplete?.type !== "mention") return [];
    const q = autocomplete.query.toLowerCase();
    const list = !isDM
      ? [{ username: "everyone", id: "everyone", isEveryone: true }, ...usersList]
      : usersList;

    return list
      .filter((u: any) => {
        const name = (u.username || "").toLowerCase();
        const display = (u.display_name || "").toLowerCase();
        return name.includes(q) || display.includes(q);
      })
      .sort((a: any, b: any) => {
        if (a.isEveryone) return -1;
        if (b.isEveryone) return 1;
        const aName = (a.username || a.display_name || "").toLowerCase();
        const bName = (b.username || b.display_name || "").toLowerCase();
        const aStarts = aName.startsWith(q) ? 0 : 1;
        const bStarts = bName.startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return aName.localeCompare(bName);
      })
      .slice(0, 15);
  }, [autocomplete, usersList, isDM]);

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
      .slice(0, 12);
  }, [autocomplete, serverChannels, isDM]);

  const emojiSuggestions = useMemo<EmojiSuggestionItem[]>(() => {
    if (autocomplete?.type !== "emoji") return [];
    const q = autocomplete.query.toLowerCase();

    const customMatches: EmojiSuggestionItem[] = serverEmojis
      .filter((e) => e.name.toLowerCase().includes(q))
      .slice(0, 6)
      .map((e) => ({
        id: `custom-${e.name}`,
        shortcode: e.name,
        label: t("messageInput.serverEmoji", "Emoji du serveur"),
        url: e.url,
        isCustom: true,
      }));

    const stdMatches: EmojiSuggestionItem[] = filterStandardEmojis(standardEmojis, q, 12).map(
      (e) => ({
        id: `std-${e.shortcode}-${e.emoji}`,
        shortcode: e.shortcode,
        label: e.label,
        emoji: e.emoji,
        isCustom: false,
      })
    );

    return [...customMatches, ...stdMatches].slice(0, 12);
  }, [autocomplete, serverEmojis, standardEmojis, t]);

  const activeSuggestionsCount =
    autocomplete?.type === "mention"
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

  useEscapeKey(
    autocomplete !== null && activeSuggestionsCount > 0,
    () => setAutocomplete(null),
    35
  );

  const detectAutocomplete = (
    text: string,
    cursorPosition: number
  ): EditAutocompleteTrigger | null => {
    const textBeforeCursor = text.slice(0, cursorPosition);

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

  const replaceAutocompleteRange = (insertedText: string) => {
    const el = inputRef.current;
    if (!el || !autocomplete) return;
    const cursorPosition = el.selectionStart || 0;
    const start = autocomplete.replaceStart;
    const nextContent = value.slice(0, start) + insertedText + value.slice(cursorPosition);
    if (nextContent.length > MAX_MESSAGE_LENGTH) return;

    onChange(nextContent);
    setAutocomplete(null);
    setAutocompleteIndex(0);

    const nextCursor = start + insertedText.length;
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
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

  const insertAutocompleteEmoji = (item: EmojiSuggestionItem) => {
    const text = item.isCustom
      ? `![custom_emoji:${item.shortcode}](${item.url}) `
      : `${item.emoji} `;
    replaceAutocompleteRange(text);
  };

  const applySelectionSuggestion = (idx: number) => {
    if (!autocomplete) return;
    if (autocomplete.type === "mention" && mentionSuggestions[idx]) {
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
    const result = applyMarkdownFormat(value, start, end, kind, MAX_MESSAGE_LENGTH);
    if (!result) return;

    onChange(result.nextContent);
    setAutocomplete(null);

    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(result.nextSelStart, result.nextSelEnd);
        setSelectionRange(
          result.nextSelEnd > result.nextSelStart
            ? { start: result.nextSelStart, end: result.nextSelEnd }
            : null
        );
      }
    });
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    onChange(nextVal);
    const cursorPos = e.target.selectionStart || 0;
    setAutocomplete(detectAutocomplete(nextVal, cursorPos));
    setAutocompleteIndex(0);
    setSelectionRange(null);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const el = inputRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end <= start) return;

    const pastedText = e.clipboardData?.getData("text/plain") || "";
    const result = wrapSelectionWithUrl(value, start, end, pastedText, MAX_MESSAGE_LENGTH);
    if (!result) return;

    e.preventDefault();
    onChange(result.nextContent);
    setAutocomplete(null);
    setSelectionRange(null);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(result.nextSelStart, result.nextSelEnd);
      }
    });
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
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAutocomplete(null);
        return;
      }
    }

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

    if (e.key === "Enter" && e.shiftKey) {
      const el = inputRef.current;
      if (el) {
        const result = handleSmartListEnter(
          value,
          el.selectionStart ?? 0,
          el.selectionEnd ?? 0,
          MAX_MESSAGE_LENGTH
        );
        if (result) {
          e.preventDefault();
          onChange(result.nextContent);
          setAutocomplete(null);
          requestAnimationFrame(() => {
            if (inputRef.current) {
              inputRef.current.focus();
              inputRef.current.setSelectionRange(result.nextSelStart, result.nextSelEnd);
            }
          });
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSave(messageId);
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const showSelectionToolbar =
    !!selectionRange &&
    selectionRange.end > selectionRange.start &&
    (!autocomplete || activeSuggestionsCount === 0);

  const remaining = Math.max(0, MAX_MESSAGE_LENGTH - value.length);
  const canSave = value.trim().length > 0;

  return (
    <div
      className="mt-1 relative"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Autocomplete Popover */}
      {autocomplete && activeSuggestionsCount > 0 && (
        <div className="absolute bottom-full left-0 mb-2 w-72 max-w-full bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl overflow-hidden z-50">
          <div className="px-3 py-1.5 text-[11px] font-semibold text-zinc-400 uppercase tracking-wider border-b border-zinc-700 flex items-center justify-between">
            <span>
              {autocomplete.type === "mention"
                ? t("messageInput.mentionsTitle", "Mentions")
                : autocomplete.type === "channel"
                ? t("messageInput.channelsTitle", "Salons")
                : t("messageInput.emojisTitle", "Émojis")}
            </span>
            <span className="text-[10px] font-normal text-zinc-500 normal-case">
              Tab / Entrée
            </span>
          </div>

          <div className="max-h-48 overflow-y-auto custom-scrollbar py-1">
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
                    className={`px-3 py-1.5 flex items-center gap-2 cursor-pointer transition-colors ${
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
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">
                        {u.isEveryone ? "@everyone" : displayName}
                      </div>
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
                    className={`px-3 py-1.5 flex items-center gap-2 cursor-pointer transition-colors ${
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
                    <span className="text-sm font-medium truncate flex-1">{ch.name}</span>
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
                    className={`px-3 py-1.5 flex items-center gap-2 cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-indigo-500/20 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-700/50"
                    }`}
                  >
                    {em.isCustom ? (
                      <img src={em.url} alt={em.shortcode} className="w-5 h-5 object-contain shrink-0" />
                    ) : (
                      <span className="text-lg leading-none w-5 text-center shrink-0">{em.emoji}</span>
                    )}
                    <span className="text-sm font-medium text-zinc-200 truncate">
                      :{em.shortcode}:
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Floating selection formatting toolbar */}
      {showSelectionToolbar && (
        <div className="absolute bottom-full left-0 mb-1.5 z-40 flex items-center gap-1 bg-zinc-800 border border-zinc-700 rounded-lg px-1.5 py-1 shadow-xl">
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

      <textarea
        ref={inputRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onSelect={syncSelectionState}
        onMouseUp={syncSelectionState}
        onKeyUp={syncSelectionState}
        onPaste={handlePaste}
        className="w-full bg-zinc-900 text-zinc-100 text-[15px] rounded-md px-3 py-2 border border-zinc-700/80 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none max-h-[300px] overflow-y-auto custom-scrollbar leading-snug"
        maxLength={MAX_MESSAGE_LENGTH}
        rows={1}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5">
        <span className="text-[11px] text-zinc-400">
          {t("chatArea.editInstructions")}
        </span>

        <div className="flex items-center gap-2 ml-auto">
          {value.length >= CHAR_COUNTER_THRESHOLD && (
            <Tooltip
              content={t("messageInput.remainingChars", {
                count: remaining,
                defaultValue: "{{count}} caractères restants",
              })}
              side="top"
            >
              <span
                className={`text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-zinc-900 border select-none ${
                  remaining <= 30
                    ? "text-red-400 border-red-500/40 font-semibold"
                    : remaining <= 100
                    ? "text-amber-400 border-amber-500/35 font-medium"
                    : "text-zinc-400 border-zinc-700"
                }`}
              >
                {value.length} / {MAX_MESSAGE_LENGTH}
              </span>
            </Tooltip>
          )}

          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-zinc-300 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>{t("chatArea.cancel", "Annuler")}</span>
          </button>

          <button
            type="button"
            onClick={() => onSave(messageId)}
            disabled={!canSave}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium text-white bg-indigo-500 hover:bg-indigo-600 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{t("chatArea.save", "Enregistrer")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
