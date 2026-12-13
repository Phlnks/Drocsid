import React from 'react';
import { useTranslation } from 'react-i18next';

type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'mention'; value: string }
  | { kind: 'custom_emoji'; name: string; url: string }
  | { kind: 'spoiler' };

const CUSTOM_EMOJI_RE = /!\[custom_emoji:([^\]]*)\]\(([^)]+)\)/g;
const SPOILER_RE = /\|\|([\s\S]+?)\|\|/g;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
const MENTION_RE = /@(?:"([^"\n\r]+)"|([a-zA-Z0-9_.-]+))/g;

function normalizeTextFormatting(raw: string): string {
  return raw
    // Collapse fenced code blocks cleanly
    .replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, inner) => {
      const firstLine = String(inner || '').trim().split('\n')[0]?.trim() || '';
      return firstLine ? ` ${firstLine.slice(0, 60)} ` : ' [code] ';
    })
    .replace(/~~~[\w-]*\n?([\s\S]*?)~~~/g, ' [code] ')
    // Replace markdown images (non-custom-emoji) with alt or label
    .replace(/!\[(?!custom_emoji:)([^\]]*)\]\([^)]+\)/g, (_m, alt) =>
      alt?.trim() ? `[${alt.trim()}]` : '[image]'
    )
    // Unwrap markdown links [label](url) -> label
    .replace(MARKDOWN_LINK_RE, '$1')
    // Strip Discord multiline / single-line quote prefixes & heading prefixes
    .replace(/^>>>\s?/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    // Normalize bullet/numbered list markers subtly
    .replace(/^\s*[-*+]\s+/gm, '• ')
    // Unwrap bold/italic/underline/strike/inline-code markers
    .replace(/(\*\*\*|___)([\s\S]+?)\1/g, '$2')
    .replace(/(\*\*|__|~~)([\s\S]+?)\1/g, '$2')
    .replace(/`([^`\n]+)`/g, '$1')
    // Collapse line breaks & extra spaces into single readable line
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeSnippet(raw: string): InlineToken[] {
  if (!raw) return [];

  // First extract custom emojis, spoilers, and mentions before stripping markdown punctuation
  const specialRe =
    /(!\[custom_emoji:[^\]]*\]\([^)]+\)|\|\|[\s\S]+?\|\||@(?:"[^"\n\r]+"|[a-zA-Z0-9_.-]+))/g;

  const tokens: InlineToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = specialRe.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const cleanedChunk = normalizeTextFormatting(raw.slice(lastIndex, match.index));
      if (cleanedChunk) {
        tokens.push({ kind: 'text', value: cleanedChunk });
      }
    }

    const segment = match[0];

    CUSTOM_EMOJI_RE.lastIndex = 0;
    const emojiMatch = CUSTOM_EMOJI_RE.exec(segment);
    if (emojiMatch) {
      tokens.push({
        kind: 'custom_emoji',
        name: emojiMatch[1] || 'emoji',
        url: emojiMatch[2],
      });
      lastIndex = match.index + segment.length;
      continue;
    }

    SPOILER_RE.lastIndex = 0;
    const spoilerMatch = SPOILER_RE.exec(segment);
    if (spoilerMatch) {
      tokens.push({ kind: 'spoiler' });
      lastIndex = match.index + segment.length;
      continue;
    }

    MENTION_RE.lastIndex = 0;
    const mentionMatch = MENTION_RE.exec(segment);
    if (mentionMatch) {
      const name = mentionMatch[1] || mentionMatch[2] || '';
      tokens.push({ kind: 'mention', value: `@${name}` });
      lastIndex = match.index + segment.length;
      continue;
    }

    tokens.push({ kind: 'text', value: segment });
    lastIndex = match.index + segment.length;
  }

  if (lastIndex < raw.length) {
    const tail = normalizeTextFormatting(raw.slice(lastIndex));
    if (tail) {
      tokens.push({ kind: 'text', value: tail });
    }
  }

  // Ensure spaces aren't lost around tokens when normalizing individual chunks
  return tokens;
}

export function getCleanPlainSnippet(raw: string): string {
  if (!raw) return '';
  const withCleanSpecials = raw
    .replace(CUSTOM_EMOJI_RE, (_m, name) => `:${name || 'emoji'}:`)
    .replace(SPOILER_RE, '[spoiler]')
    .replace(/@"([^"\n\r]+)"/g, '@$1');
  return normalizeTextFormatting(withCleanSpecials);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedText(text: string, terms: string[], keyPrefix: string): React.ReactNode {
  if (!text || terms.length === 0) return text;
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  if (parts.length === 1) return text;

  return parts.map((part, idx) => {
    if (!part) return null;
    const isMatch = terms.some((term) => term.toLowerCase() === part.toLowerCase());
    if (isMatch) {
      return (
        <mark
          key={`${keyPrefix}-${idx}`}
          className="bg-indigo-500/35 text-indigo-100 rounded px-0.5 font-semibold"
        >
          {part}
        </mark>
      );
    }
    return <React.Fragment key={`${keyPrefix}-${idx}`}>{part}</React.Fragment>;
  });
}

interface MessageSnippetProps {
  content?: string | null;
  highlightQuery?: string;
}

export function MessageSnippet({ content, highlightQuery }: MessageSnippetProps) {
  const { t } = useTranslation();

  if (!content) return null;

  const tokens = tokenizeSnippet(content);
  if (tokens.length === 0) return null;

  const terms = (highlightQuery || '')
    .trim()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  return (
    <>
      {tokens.map((token, idx) => {
        const prevToken = idx > 0 ? tokens[idx - 1] : null;
        const nextToken = idx < tokens.length - 1 ? tokens[idx + 1] : null;
        const needsLeadingSpace =
          prevToken !== null &&
          token.kind !== 'text' &&
          prevToken.kind === 'text' &&
          !prevToken.value.endsWith(' ');
        const needsTrailingSpace =
          nextToken !== null &&
          token.kind !== 'text' &&
          nextToken.kind === 'text' &&
          !nextToken.value.startsWith(' ');

        if (token.kind === 'custom_emoji') {
          return (
            <React.Fragment key={idx}>
              {needsLeadingSpace ? ' ' : null}
              <img
                src={token.url}
                alt={`:${token.name}:`}
                title={`:${token.name}:`}
                className="inline-block w-4 h-4 align-text-bottom mx-0.5 object-contain"
                loading="lazy"
              />
              {needsTrailingSpace ? ' ' : null}
            </React.Fragment>
          );
        }

        if (token.kind === 'spoiler') {
          return (
            <React.Fragment key={idx}>
              {needsLeadingSpace ? ' ' : null}
              <span className="inline-flex items-center px-1.5 py-0.2 rounded bg-zinc-700/80 text-zinc-300 text-[10px] font-semibold uppercase tracking-wider mx-0.5 align-baseline">
                {t('messageInput.spoilerLabel', 'Spoiler')}
              </span>
              {needsTrailingSpace ? ' ' : null}
            </React.Fragment>
          );
        }

        if (token.kind === 'mention') {
          return (
            <React.Fragment key={idx}>
              {needsLeadingSpace ? ' ' : null}
              <span className="text-indigo-300 font-medium">
                {renderHighlightedText(token.value, terms, `m-${idx}`)}
              </span>
              {needsTrailingSpace ? ' ' : null}
            </React.Fragment>
          );
        }

        const spaceAfterNonText =
          idx > 0 && tokens[idx - 1].kind !== 'text' && !token.value.startsWith(' ')
            ? ' '
            : '';

        return (
          <React.Fragment key={idx}>
            {spaceAfterNonText}
            {renderHighlightedText(token.value, terms, `t-${idx}`)}
          </React.Fragment>
        );
      })}
    </>
  );
}
