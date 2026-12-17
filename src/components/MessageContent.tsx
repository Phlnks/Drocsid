import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import LinkPreview from "./ui/LinkPreview";
import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import UserContextMenu from "./ui/UserContextMenu";
import { Tooltip } from "./ui/Tooltip";
import { copyToClipboard } from "../lib/utils";
import { useAppStore } from "../store/appStore";

const CodeBlock = lazy(() => import("./ui/CodeBlock"));

type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
  };
};

const SPOILER_MARKER = Symbol("spoiler-marker");
type SpoilerToken = MdastNode | { type: typeof SPOILER_MARKER };

const SKIP_INLINE_TRANSFORM = new Set(["code", "inlineCode", "html"]);
const PHRASING_CONTAINERS = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "emphasis",
  "strong",
  "delete",
  "link",
]);

function mergeAdjacentTextNodes(nodes: MdastNode[]): MdastNode[] {
  const result: MdastNode[] = [];
  for (const node of nodes) {
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.type === "text" &&
      node.type === "text" &&
      typeof prev.value === "string" &&
      typeof node.value === "string"
    ) {
      prev.value += node.value;
    } else {
      result.push(node);
    }
  }
  return result;
}

function applySpoilersToChildren(children: MdastNode[]): MdastNode[] {
  const tokens: SpoilerToken[] = [];
  let markerCount = 0;

  for (const child of children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("||")) {
      const parts = child.value.split("||");
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].length > 0) {
          tokens.push({ type: "text", value: parts[i] });
        }
        if (i < parts.length - 1) {
          tokens.push({ type: SPOILER_MARKER });
          markerCount++;
        }
      }
    } else {
      tokens.push(child);
    }
  }

  if (markerCount < 2) {
    return children;
  }

  const output: MdastNode[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token.type === SPOILER_MARKER) {
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].type === SPOILER_MARKER) {
          closeIdx = j;
          break;
        }
      }

      if (closeIdx !== -1) {
        const innerNodes = tokens.slice(i + 1, closeIdx) as MdastNode[];
        if (innerNodes.length > 0) {
          output.push({
            type: "spoiler",
            data: {
              hName: "span",
              hProperties: { className: ["spoiler-tag"] },
            },
            children: innerNodes,
          });
        } else {
          output.push({ type: "text", value: "||||" });
        }
        i = closeIdx + 1;
        continue;
      }

      output.push({ type: "text", value: "||" });
      i++;
      continue;
    }

    output.push(token as MdastNode);
    i++;
  }

  return mergeAdjacentTextNodes(output);
}

function transformSpoilers(node: MdastNode): void {
  if (!Array.isArray(node.children) || SKIP_INLINE_TRANSFORM.has(node.type)) {
    return;
  }

  if (
    node.type === "link" &&
    node.children.length === 1 &&
    node.children[0].type === "text" &&
    node.children[0].value === node.url
  ) {
    return;
  }

  for (const child of node.children) {
    transformSpoilers(child);
  }

  if (PHRASING_CONTAINERS.has(node.type)) {
    node.children = applySpoilersToChildren(node.children);
  }
}

function remarkSpoilers() {
  return (tree: MdastNode) => {
    transformSpoilers(tree);
  };
}

const MENTION_BOUNDARY_RE = /[\s(\[{'"«*_~|]/;
const MENTION_AT_RE = /@(?:"([^"\n\r]+)"|([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*))/g;

function applyUserMentionsToChildren(children: MdastNode[]): MdastNode[] {
  const output: MdastNode[] = [];

  for (const child of children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("@")) {
      const text = child.value;
      let cursor = 0;
      MENTION_AT_RE.lastIndex = 0;
      let match: RegExpExecArray | null;

      while ((match = MENTION_AT_RE.exec(text)) !== null) {
        const idx = match.index;
        if (idx > 0 && !MENTION_BOUNDARY_RE.test(text[idx - 1])) {
          continue;
        }
        const username = match[1] || match[2];
        if (!username) continue;

        if (idx > cursor) {
          output.push({ type: "text", value: text.slice(cursor, idx) });
        }

        output.push({
          type: "link",
          url: `https://mention.local/${encodeURIComponent(username)}`,
          children: [{ type: "text", value: `@${username}` }],
        });

        cursor = idx + match[0].length;
      }

      if (cursor < text.length) {
        output.push({ type: "text", value: text.slice(cursor) });
      }
    } else {
      output.push(child);
    }
  }

  return output;
}

function transformUserMentions(node: MdastNode): void {
  if (
    !Array.isArray(node.children) ||
    SKIP_INLINE_TRANSFORM.has(node.type) ||
    node.type === "link" ||
    node.type === "image"
  ) {
    return;
  }

  for (const child of node.children) {
    transformUserMentions(child);
  }

  if (PHRASING_CONTAINERS.has(node.type)) {
    node.children = applyUserMentionsToChildren(node.children);
  }
}

function remarkUserMentions() {
  return (tree: MdastNode) => {
    transformUserMentions(tree);
  };
}

function applyChannelMentionsToChildren(
  children: MdastNode[],
  sortedChannels: { id: string; name: string; lowerName: string }[]
): MdastNode[] {
  if (sortedChannels.length === 0) return children;
  const output: MdastNode[] = [];

  for (const child of children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("#")) {
      const text = child.value;
      let cursor = 0;
      let i = 0;

      while (i < text.length) {
        if (text[i] === "#" && (i === 0 || MENTION_BOUNDARY_RE.test(text[i - 1]))) {
          const restLower = text.slice(i + 1).toLowerCase();
          const matched = sortedChannels.find((ch) => {
            if (!restLower.startsWith(ch.lowerName)) return false;
            const nextChar = text[i + 1 + ch.lowerName.length];
            return !nextChar || /[\s.,!?;:)\]}"'*_|]/.test(nextChar);
          });

          if (matched) {
            if (i > cursor) {
              output.push({ type: "text", value: text.slice(cursor, i) });
            }
            const rawSlice = text.slice(i, i + 1 + matched.lowerName.length);
            output.push({
              type: "link",
              url: `https://channel.local/${matched.id}`,
              children: [{ type: "text", value: rawSlice }],
            });
            i += 1 + matched.lowerName.length;
            cursor = i;
            continue;
          }
        }
        i++;
      }

      if (cursor < text.length) {
        output.push({ type: "text", value: text.slice(cursor) });
      }
    } else {
      output.push(child);
    }
  }

  return output;
}

function transformChannelMentions(
  node: MdastNode,
  sortedChannels: { id: string; name: string; lowerName: string }[]
): void {
  if (
    !Array.isArray(node.children) ||
    SKIP_INLINE_TRANSFORM.has(node.type) ||
    node.type === "link" ||
    node.type === "image"
  ) {
    return;
  }

  for (const child of node.children) {
    transformChannelMentions(child, sortedChannels);
  }

  if (PHRASING_CONTAINERS.has(node.type)) {
    node.children = applyChannelMentionsToChildren(node.children, sortedChannels);
  }
}

/**
 * Supports Discord-style multiline blockquotes (`>>> ...`) outside fenced code blocks.
 */
function preprocessDiscordQuotes(raw: string): string {
  if (!raw.includes(">>>")) return raw;
  const lines = raw.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceMarker = "";
  let inMultiQuote = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = "";
      }
    }

    if (!inFence && !inMultiQuote) {
      const multiMatch = line.match(/^>>>(?:\s(.*))?$/);
      if (multiMatch) {
        inMultiQuote = true;
        const firstBody = multiMatch[1] ?? "";
        if (firstBody.length > 0) {
          out.push(`> ${firstBody}`);
        }
        continue;
      }
    }

    if (inMultiQuote) {
      out.push(line.startsWith(">") ? line : line.length > 0 ? `> ${line}` : ">");
    } else {
      out.push(line);
    }
  }

  return out.join("\n");
}

/**
 * Strips fenced code blocks, inline code, and ||spoilers|| before scanning for auto-embeds/previews
 * so hidden URLs or code examples don't leak into visible embed cards below the message.
 */
function stripHiddenPreviewSources(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\|\|[\s\S]*?\|\|/g, " ");
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{6,20}$/;
const YOUTUBE_TEST_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{6,20})(?=[?&#/\s<>"']|$)/i;
const IMAGE_TEST_REGEX = /^https?:\/\/.*\.(?:png|jpg|jpeg|gif|webp)$/i;
const CUSTOM_EMOJI_TOKEN_RE = /!\[custom_emoji:[^\]]*\]\([^)]+\)/g;
const UNICODE_EMOJI_CLUSTER_RE =
  /(?:\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsedUrl = new URL(rawUrl);
    return (
      (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") &&
      parsedUrl.hostname !== "mention.local" &&
      parsedUrl.hostname !== "channel.local"
    );
  } catch {
    return false;
  }
}

const InlineCodeCopyButton = ({ code }: { code: string }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <Tooltip
      content={copied ? t("chatArea.codeCopied", "Copié !") : t("chatArea.copyCode", "Copier le code")}
      side="top"
    >
      <button
        type="button"
        onClick={handleCopy}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-sans font-medium transition-colors cursor-pointer ${
          copied
            ? "text-emerald-400 bg-emerald-500/15"
            : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/70"
        }`}
      >
        {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        <span>{copied ? t("chatArea.codeCopied", "Copié !") : t("chatArea.copyCodeShort", "Copier")}</span>
      </button>
    </Tooltip>
  );
};

const Spoiler = ({ children }: { children: React.ReactNode }) => {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (revealed) {
      const timer = setTimeout(() => {
        setRevealed(false);
      }, 20000);
      return () => clearTimeout(timer);
    }
  }, [revealed]);

  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center rounded px-2 py-0.5 mx-0.5 cursor-pointer transition-all duration-200 min-h-[1.4em] min-w-[50px] border-none outline-none align-baseline ${
        revealed
          ? "bg-zinc-700/50"
          : "bg-zinc-800 ring-1 ring-zinc-700 hover:bg-zinc-100 hover:ring-zinc-200 active:scale-95 group/spoiler"
      }`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!revealed) {
          setRevealed(true);
        }
      }}
      title={!revealed ? t("chatArea.revealSpoiler", "Cliquez pour révéler le spoiler") : ""}
    >
      {revealed ? (
        <span className="text-zinc-100">{children}</span>
      ) : (
        <span className="text-[10px] font-bold tracking-widest text-zinc-400 uppercase select-none flex items-center group-hover/spoiler:text-zinc-900 transition-colors whitespace-nowrap">
          Spoiler
        </span>
      )}
    </button>
  );
};

interface MessageContentProps {
  content: string;
  usersMap?: Record<string, any>;
  serverId?: string | null;
  isDM?: boolean;
  isEdited?: boolean;
  editedLabel?: string;
  fontSize?: 14 | 15 | 16;
  compact?: boolean;
  onPreviewImage?: (url: string) => void;
}

function MessageContentInner({
  content,
  usersMap = {},
  serverId = null,
  isDM = false,
  isEdited = false,
  editedLabel = "",
  fontSize = 15,
  compact = false,
  onPreviewImage,
}: MessageContentProps) {
  const { t } = useTranslation();
  const [contextMenu, setContextMenu] = useState<{
    userId: string;
    username: string;
    x: number;
    y: number;
  } | null>(null);

  const serverChannels = useAppStore((state) =>
    serverId ? state.serverChannels[serverId] : undefined
  );

  const sortedChannelsForMentions = useMemo(() => {
    if (!serverId || !Array.isArray(serverChannels) || serverChannels.length === 0) {
      return [];
    }
    return serverChannels
      .filter((c: any) => c?.id && c?.name && c.type !== "CATEGORY")
      .map((c: any) => ({
        id: String(c.id),
        name: String(c.name),
        lowerName: String(c.name).toLowerCase(),
      }))
      .sort((a, b) => b.lowerName.length - a.lowerName.length);
  }, [serverId, serverChannels]);

  const parsed = useMemo(() => {
    if (!content) {
      return {
        emojiOnly: false,
        youtubeIds: [] as string[],
        imageUrls: [] as string[],
        genericUrls: [] as string[],
        processedContent: "",
      };
    }

    // Detect emoji-only messages (including custom server emojis + Unicode emojis)
    let emojiCount = 0;
    const withoutCustom = content.replace(CUSTOM_EMOJI_TOKEN_RE, () => {
      emojiCount++;
      return "";
    });
    const withoutUnicode = withoutCustom.replace(UNICODE_EMOJI_CLUSTER_RE, () => {
      emojiCount++;
      return "";
    });
    const emojiRemainder = withoutUnicode.replace(/[\s\uFE0F\u200D]/g, "");
    const emojiOnly = emojiCount >= 1 && emojiCount <= 15 && emojiRemainder.length === 0;

    // Scan previews from a version stripped of code blocks, inline code, and spoilers
    const scanSource = stripHiddenPreviewSources(content);

    const youtubeRegex =
      /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{6,20})(?:[^\s<]*)?/g;
    const imageRegex = /(https?:\/\/[^\s<>"']*\.(?:png|jpg|jpeg|gif|webp))/gi;
    const urlRegex = /(https?:\/\/[^\s<>"']+)/g;

    const youtubeIds: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = youtubeRegex.exec(scanSource)) !== null) {
      const candidateId = match[1];
      if (YOUTUBE_ID_REGEX.test(candidateId) && !youtubeIds.includes(candidateId)) {
        youtubeIds.push(candidateId);
      }
    }

    const imageUrls: string[] = [];
    while ((match = imageRegex.exec(scanSource)) !== null) {
      const isMarkdownImage =
        match.index > 1 &&
        scanSource.substring(match.index - 2, match.index) === "](";
      const url = match[1];
      if (!isMarkdownImage && isSafeHttpUrl(url) && !imageUrls.includes(url)) {
        imageUrls.push(url);
      }
    }

    const genericUrls: string[] = [];
    while ((match = urlRegex.exec(scanSource)) !== null) {
      const isMarkdownImage =
        match.index > 1 &&
        scanSource.substring(match.index - 2, match.index) === "](";
      const url = match[1];
      if (
        !isMarkdownImage &&
        isSafeHttpUrl(url) &&
        !YOUTUBE_TEST_REGEX.test(url) &&
        !IMAGE_TEST_REGEX.test(url) &&
        !genericUrls.includes(url)
      ) {
        genericUrls.push(url);
      }
    }

    const processedContent = preprocessDiscordQuotes(content);

    return {
      emojiOnly,
      youtubeIds,
      imageUrls,
      genericUrls,
      processedContent,
    };
  }, [content]);

  const remarkPlugins = useMemo(() => {
    const plugins: any[] = [remarkGfm, remarkBreaks, remarkUserMentions];
    if (sortedChannelsForMentions.length > 0) {
      plugins.push(() => (tree: MdastNode) => {
        transformChannelMentions(tree, sortedChannelsForMentions);
      });
    }
    plugins.push(remarkSpoilers);

    if (isEdited && editedLabel) {
      plugins.push(() => (tree: MdastNode) => {
        if (!Array.isArray(tree.children) || tree.children.length === 0) return;
        const lastNode = tree.children[tree.children.length - 1];
        if (
          !parsed.emojiOnly &&
          (lastNode.type === "paragraph" || lastNode.type === "heading") &&
          Array.isArray(lastNode.children)
        ) {
          lastNode.children.push({
            type: "editedBadge",
            data: {
              hName: "span",
              hProperties: { className: ["edited-badge"] },
            },
            children: [{ type: "text", value: editedLabel }],
          });
        } else {
          tree.children.push({
            type: "editedBadgeBlock",
            data: {
              hName: "span",
              hProperties: { className: ["edited-badge-block"] },
            },
            children: [{ type: "text", value: editedLabel }],
          });
        }
      });
    }

    return plugins;
  }, [sortedChannelsForMentions, isEdited, editedLabel, parsed.emojiOnly]);

  const usersMapRef = useRef(usersMap);
  usersMapRef.current = usersMap;

  const components = useMemo(() => {
    const handleMentionContextMenu = (e: React.MouseEvent, username: string) => {
      e.preventDefault();
      e.stopPropagation();

      let decodedUsername: string;
      try {
        decodedUsername = decodeURIComponent(username).toLowerCase();
      } catch {
        return;
      }

      const matchUser = (u: any) =>
        u?.username?.toLowerCase() === decodedUsername ||
        u?.display_name?.toLowerCase() === decodedUsername;

      const userProfile =
        Object.values(usersMapRef.current).find(matchUser) ||
        Object.values(useAppStore.getState().globalProfiles || {}).find(matchUser);

      if (userProfile) {
        setContextMenu({
          userId: userProfile.id,
          username: userProfile.username,
          x: e.clientX,
          y: e.clientY,
        });
      }
    };

    const extractTextFromReactNode = (node: React.ReactNode): string => {
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(extractTextFromReactNode).join("");
      if (React.isValidElement(node)) {
        return extractTextFromReactNode((node.props as any)?.children);
      }
      return "";
    };

    return {
      ol: ({ node, children, className, ...props }: any) => (
        <ol className={`list-decimal pl-5 my-0.5 space-y-0.5 ${className || ""}`} {...props}>
          {children}
        </ol>
      ),
      ul: ({ node, children, className, ...props }: any) => (
        <ul className={`list-disc pl-5 my-0.5 space-y-0.5 ${className || ""}`} {...props}>
          {children}
        </ul>
      ),
      li: ({ node, children, className, ...props }: any) => (
        <li className={`${compact ? "leading-tight" : "leading-snug"} ${className || ""}`} {...props}>
          {children}
        </li>
      ),
      p: ({ node, children, ...props }: any) => (
        <p className={compact ? "leading-tight" : "leading-snug"} {...props}>
          {children}
        </p>
      ),
      blockquote: ({ node, children, ...props }: any) => (
        <blockquote {...props}>{children}</blockquote>
      ),
      hr: ({ node, ...props }: any) => (
        <hr className="my-2 border-0 border-t border-zinc-700/70" {...props} />
      ),
      del: ({ node, children, ...props }: any) => (
        <del className="line-through text-zinc-400/80" {...props}>
          {children}
        </del>
      ),
      table: ({ node, children, ...props }: any) => (
        <div className="my-1.5 overflow-x-auto rounded-md border border-zinc-700/70 bg-zinc-900/40 max-w-full">
          <table className="w-full text-left border-collapse text-sm" {...props}>
            {children}
          </table>
        </div>
      ),
      thead: ({ node, children, ...props }: any) => (
        <thead className="bg-zinc-800/85 text-zinc-100" {...props}>
          {children}
        </thead>
      ),
      tbody: ({ node, children, ...props }: any) => (
        <tbody className="divide-y divide-zinc-800/80" {...props}>
          {children}
        </tbody>
      ),
      tr: ({ node, children, ...props }: any) => (
        <tr className="even:bg-zinc-900/35" {...props}>
          {children}
        </tr>
      ),
      th: ({ node, children, ...props }: any) => (
        <th
          className="px-3 py-1.5 font-semibold border-b border-r last:border-r-0 border-zinc-700/70 whitespace-nowrap"
          {...props}
        >
          {children}
        </th>
      ),
      td: ({ node, children, ...props }: any) => (
        <td
          className="px-3 py-1.5 border-r last:border-r-0 border-zinc-800/80 text-zinc-300"
          {...props}
        >
          {children}
        </td>
      ),
      input: ({ node, type, checked, ...props }: any) => {
        if (type === "checkbox") {
          return (
            <input
              type="checkbox"
              checked={Boolean(checked)}
              readOnly
              tabIndex={-1}
              className="mr-1.5 align-middle accent-indigo-500 rounded cursor-default pointer-events-none"
            />
          );
        }
        return <input type={type} {...props} />;
      },
      span: ({ node, className, children, ...props }: any) => {
        const classes = Array.isArray(className)
          ? className
          : typeof className === "string"
          ? className.split(/\s+/)
          : [];

        if (classes.includes("spoiler-tag")) {
          return <Spoiler>{children}</Spoiler>;
        }
        if (classes.includes("edited-badge")) {
          return (
            <span className="text-[10px] text-zinc-500 ml-1.5 select-none inline-block align-baseline font-normal">
              {children}
            </span>
          );
        }
        if (classes.includes("edited-badge-block")) {
          return (
            <span className="block text-[10px] text-zinc-500 mt-0.5 select-none leading-none font-normal">
              {children}
            </span>
          );
        }
        return (
          <span className={className} {...props}>
            {children}
          </span>
        );
      },
      pre: ({ node, children, ...props }: any) => {
        const codeChild = React.Children.toArray(children).find((child) =>
          React.isValidElement(child)
        ) as React.ReactElement<any> | undefined;

        if (!codeChild) {
          return <pre {...props}>{children}</pre>;
        }

        const childClassName = String(codeChild.props?.className || "");
        const langMatch = /language-([^\s]+)/.exec(childClassName);
        const language = langMatch ? langMatch[1] : "";
        const codeString = extractTextFromReactNode(codeChild.props?.children).replace(/\n$/, "");

        return (
          <div className="rounded-md overflow-hidden my-1.5 border border-zinc-700/60 bg-[#1e1e1e]">
            <div className="bg-zinc-800/90 px-3 py-1 text-[11px] text-zinc-400 font-mono flex items-center justify-between border-b border-zinc-700/60">
              <span className="uppercase tracking-wider text-[10px] font-semibold text-zinc-400">
                {language || "text"}
              </span>
              <InlineCodeCopyButton code={codeString} />
            </div>
            {language && language.toLowerCase() !== "text" && language.toLowerCase() !== "plaintext" ? (
              <Suspense
                fallback={
                  <pre className="m-0 p-3.5 bg-[#1e1e1e] text-zinc-200 font-mono text-[13px] leading-relaxed overflow-x-auto">
                    <code>{codeString}</code>
                  </pre>
                }
              >
                <CodeBlock language={language} code={codeString} />
              </Suspense>
            ) : (
              <pre className="m-0 p-3.5 bg-[#1e1e1e] text-zinc-200 font-mono text-[13px] leading-relaxed overflow-x-auto">
                <code>{codeString}</code>
              </pre>
            )}
          </div>
        );
      },
      code({ node, className, children, ...props }: any) {
        return (
          <code
            {...props}
            className={`${className || ""} bg-zinc-800/90 text-indigo-300 px-1.5 py-0.5 rounded font-mono text-[0.875em] border border-zinc-700/40`}
          >
            {children}
          </code>
        );
      },
      a: ({ node, href, children, ...props }: any) => {
        if (href?.startsWith("https://mention.local/")) {
          const username = href.replace("https://mention.local/", "");
          return (
            <span
              className="bg-indigo-500/30 text-indigo-300 px-1.5 py-0.5 rounded-md font-medium cursor-default hover:bg-indigo-500/40 transition-colors inline-flex items-center"
              onContextMenu={(e) => handleMentionContextMenu(e, username)}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              {children}
            </span>
          );
        }
        if (href?.startsWith("https://channel.local/")) {
          const targetChannelId = href.replace("https://channel.local/", "");
          return (
            <span
              className="bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 rounded-md font-medium cursor-pointer hover:bg-indigo-500/35 hover:text-indigo-200 transition-colors inline-flex items-center"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const store = useAppStore.getState();
                const channels = serverId ? store.serverChannels[serverId] : [];
                const targetChannel = channels?.find((c: any) => c.id === targetChannelId);
                if (targetChannel?.type === "VOICE") {
                  store.setConnectedVoiceChannelId(targetChannel.id, serverId || null);
                }
                store.setSelectedChannelId(targetChannelId);
              }}
              title={t("chatArea.goToChannel", "Aller vers ce salon")}
            >
              {children}
            </span>
          );
        }
        if (!href) {
          return <span className="text-zinc-300">{children}</span>;
        }
        return (
          <a
            href={href}
            {...props}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-400 hover:underline break-all"
          >
            {children}
          </a>
        );
      },
      img: ({ node, src, alt }: any) => {
        if (!src) return null;
        if (alt?.startsWith("custom_emoji:")) {
          const name = alt.replace("custom_emoji:", "");
          return (
            <img
              src={src}
              title={`:${name}:`}
              className={
                parsed.emojiOnly
                  ? "w-11 h-11 inline-block align-middle mx-0.5 object-contain"
                  : "w-6 h-6 inline-block align-middle mx-0.5 object-contain"
              }
              alt={name}
            />
          );
        }
        return (
          <img
            src={src}
            alt={alt}
            onClick={
              onPreviewImage
                ? (e) => {
                    e.stopPropagation();
                    onPreviewImage(src);
                  }
                : undefined
            }
            className={`rounded-md max-w-full max-h-80 object-contain my-1 ${
              onPreviewImage ? "cursor-pointer hover:opacity-90 transition-opacity" : ""
            }`}
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        );
      },
    };
  }, [parsed.emojiOnly, serverId, t, compact, onPreviewImage]);

  if (!content) return null;

  const { emojiOnly, youtubeIds, imageUrls, genericUrls, processedContent } = parsed;
  const textSizeClass =
    fontSize === 14 ? "text-[14px]" : fontSize === 16 ? "text-[16px]" : "text-[15px]";

  return (
    <div className="flex flex-col gap-1.5 relative">
      <div
        className={`text-zinc-100 markdown-body break-words ${
          emojiOnly
            ? "text-[42px] leading-tight"
            : `${textSizeClass} ${compact ? "leading-tight" : "leading-snug"}`
        }`}
      >
        <ReactMarkdown
          remarkPlugins={remarkPlugins as any}
          components={components as any}
        >
          {processedContent}
        </ReactMarkdown>
      </div>

      {contextMenu && (
        <UserContextMenu
          userId={contextMenu.userId}
          username={contextMenu.username}
          serverId={serverId}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          onClose={() => setContextMenu(null)}
        />
      )}

      {youtubeIds.map((id) => (
        <div
          key={id}
          className="mt-1 max-w-[400px] rounded-md overflow-hidden border border-zinc-700/50 aspect-video bg-zinc-900/50"
        >
          <iframe
            width="100%"
            height="100%"
            src={`https://www.youtube.com/embed/${id}`}
            title="YouTube video player"
            frameBorder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            loading="lazy"
          ></iframe>
        </div>
      ))}

      {imageUrls.map((url) => (
        <div
          key={url}
          onClick={
            onPreviewImage
              ? (e) => {
                  e.stopPropagation();
                  onPreviewImage(url);
                }
              : undefined
          }
          className={`mt-1 max-w-md bg-zinc-900/50 rounded-md min-h-[100px] flex items-center justify-center ${
            onPreviewImage ? "cursor-pointer" : ""
          }`}
        >
          <img
            src={url}
            alt="Embedded"
            className="rounded-md max-h-80 object-contain hover:opacity-90 transition-opacity"
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        </div>
      ))}

      {genericUrls.map((url) => (
        <LinkPreview key={url} url={url} isPrivate={Boolean(isDM || !serverId)} />
      ))}
    </div>
  );
}

const MessageContent = React.memo(
  MessageContentInner,
  (prev, next) =>
    prev.content === next.content &&
    prev.serverId === next.serverId &&
    prev.isDM === next.isDM &&
    prev.isEdited === next.isEdited &&
    prev.editedLabel === next.editedLabel &&
    prev.fontSize === next.fontSize &&
    prev.compact === next.compact
);

export default MessageContent;
