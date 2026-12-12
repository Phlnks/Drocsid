import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import LinkPreview from "./ui/LinkPreview";
import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from "react";
import UserContextMenu from "./ui/UserContextMenu";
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

const SKIP_SPOILER_DESCEND = new Set(["code", "inlineCode", "html"]);
const PHRASING_SPOILER_CONTAINERS = new Set([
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
  if (!Array.isArray(node.children) || SKIP_SPOILER_DESCEND.has(node.type)) {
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

  if (PHRASING_SPOILER_CONTAINERS.has(node.type)) {
    node.children = applySpoilersToChildren(node.children);
  }
}

function remarkSpoilers() {
  return (tree: MdastNode) => {
    transformSpoilers(tree);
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
        if (text[i] === "#" && (i === 0 || /[\s(]/.test(text[i - 1]))) {
          const restLower = text.slice(i + 1).toLowerCase();
          const matched = sortedChannels.find((ch) => {
            if (!restLower.startsWith(ch.lowerName)) return false;
            const nextChar = text[i + 1 + ch.lowerName.length];
            return !nextChar || /[\s.,!?;:)\]}"']/.test(nextChar);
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
  if (!Array.isArray(node.children) || SKIP_SPOILER_DESCEND.has(node.type) || node.type === "link") {
    return;
  }

  for (const child of node.children) {
    transformChannelMentions(child, sortedChannels);
  }

  if (PHRASING_SPOILER_CONTAINERS.has(node.type)) {
    node.children = applyChannelMentionsToChildren(node.children, sortedChannels);
  }
}

const BASE_REMARK_PLUGINS = [remarkGfm, remarkSpoilers];

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{6,20}$/;
const YOUTUBE_TEST_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{6,20})(?=[?&#/\s<>"']|$)/i;
const IMAGE_TEST_REGEX = /^https?:\/\/.*\.(?:png|jpg|jpeg|gif|webp)$/i;

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsedUrl = new URL(rawUrl);
    return (
      (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") &&
      parsedUrl.hostname !== "mention.local"
    );
  } catch {
    return false;
  }
}

const Spoiler = ({ children }: { children: React.ReactNode }) => {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (revealed) {
      const timer = setTimeout(() => {
        setRevealed(false);
      }, 20000); // Dévoiler pendant 20 secondes
      return () => clearTimeout(timer);
    }
  }, [revealed]);

  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center rounded px-2 py-0.5 mx-0.5 cursor-pointer transition-all duration-200 min-h-[1.5em] min-w-[50px] border-none outline-none ${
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
      title={!revealed ? "Cliquez pour révéler le spoiler" : ""}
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
}

function MessageContentInner({
  content,
  usersMap = {},
  serverId = null,
}: MessageContentProps) {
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

  const remarkPlugins = useMemo(() => {
    if (sortedChannelsForMentions.length === 0) return BASE_REMARK_PLUGINS;
    return [
      remarkGfm,
      remarkSpoilers,
      () => (tree: MdastNode) => {
        transformChannelMentions(tree, sortedChannelsForMentions);
      },
    ];
  }, [sortedChannelsForMentions]);

  const usersMapRef = useRef(usersMap);
  usersMapRef.current = usersMap;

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

    const noSpaces = content.replace(/\s/g, "");
    const emojiOnly =
      noSpaces.length > 0 &&
      noSpaces.replace(
        /[\p{Emoji_Presentation}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Emoji_Component}\uFE0F\u200D]/gu,
        ""
      ).length === 0;

    const youtubeRegex =
      /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{6,20})(?:[^\s<]*)?/g;
    const imageRegex = /(https?:\/\/[^\s<>"']*\.(?:png|jpg|jpeg|gif|webp))/gi;
    const urlRegex = /(https?:\/\/[^\s<>"']+)/g;

    const youtubeIds: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = youtubeRegex.exec(content)) !== null) {
      const candidateId = match[1];
      if (YOUTUBE_ID_REGEX.test(candidateId) && !youtubeIds.includes(candidateId)) {
        youtubeIds.push(candidateId);
      }
    }

    const imageUrls: string[] = [];
    while ((match = imageRegex.exec(content)) !== null) {
      const isMarkdownImage =
        match.index > 1 &&
        content.substring(match.index - 2, match.index) === "](";
      const url = match[1];
      if (!isMarkdownImage && isSafeHttpUrl(url) && !imageUrls.includes(url)) {
        imageUrls.push(url);
      }
    }

    const genericUrls: string[] = [];
    while ((match = urlRegex.exec(content)) !== null) {
      const isMarkdownImage =
        match.index > 1 &&
        content.substring(match.index - 2, match.index) === "](";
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

    // Pre-process content for mentions - handle @username and @"user name"
    const processedContent = content.replace(
      /@(?:"([^"\n\r]+)"|([a-zA-Z0-9_.\-]+))/g,
      (_match, p1, p2) => {
        const username = p1 || p2;
        const safeLabel = username.replace(/[[\]\\]/g, "\\$&");
        const encodedUsername = encodeURIComponent(username);
        return `[@${safeLabel}](https://mention.local/${encodedUsername})`;
      }
    );

    return {
      emojiOnly,
      youtubeIds,
      imageUrls,
      genericUrls,
      processedContent,
    };
  }, [content]);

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

    return {
      ol: ({ node, children, ...props }: any) => (
        <ol className="list-decimal pl-5 my-1 space-y-1" {...props}>
          {children}
        </ol>
      ),
      ul: ({ node, children, ...props }: any) => (
        <ul className="list-disc pl-5 my-1 space-y-1" {...props}>
          {children}
        </ul>
      ),
      li: ({ node, children, ...props }: any) => (
        <li className="" {...props}>
          {children}
        </li>
      ),
      p: ({ node, children, ...props }: any) => (
        <p className="my-1 whitespace-pre-wrap" {...props}>
          {children}
        </p>
      ),
      span: ({ node, className, children, ...props }: any) => {
        const isSpoiler =
          className === "spoiler-tag" ||
          (Array.isArray(className) && className.includes("spoiler-tag")) ||
          (typeof className === "string" && className.split(/\s+/).includes("spoiler-tag"));
        if (isSpoiler) {
          return <Spoiler>{children}</Spoiler>;
        }
        return (
          <span className={className} {...props}>
            {children}
          </span>
        );
      },
      code({ node, inline, className, children, ...props }: any) {
        const match = /language-(\w+)/.exec(className || "");
        if (!inline && match) {
          const codeString = String(children).replace(/\n$/, "");
          return (
            <div className="rounded-md overflow-hidden my-2 border border-zinc-700/50">
              <div className="bg-zinc-800/80 px-4 py-1 text-xs text-zinc-400 font-mono flex items-center justify-between border-b border-zinc-700/50">
                <span>{match[1]}</span>
              </div>
              <Suspense
                fallback={
                  <pre className="m-0 p-4 bg-[#1e1e1e] text-zinc-200 font-mono text-sm overflow-x-auto">
                    <code>{codeString}</code>
                  </pre>
                }
              >
                <CodeBlock language={match[1]} code={codeString} />
              </Suspense>
            </div>
          );
        }
        return (
          <code
            {...props}
            className={`${className || ""} bg-zinc-800 text-indigo-300 px-1.5 py-0.5 rounded-md font-mono text-sm`}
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
              title="Aller vers ce salon"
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
            className="text-indigo-400 hover:underline"
          >
            {children}
          </a>
        );
      },
      img: ({ node, src, alt }: any) => {
        if (!src) return null;
        if (alt?.startsWith("custom_emoji:")) {
          return (
            <img
              src={src}
              title={alt.replace("custom_emoji:", "")}
              className="w-6 h-6 inline-block align-middle mx-0.5"
              alt={alt.replace("custom_emoji:", "")}
            />
          );
        }
        return (
          <img
            src={src}
            alt={alt}
            className="rounded-md max-w-full max-h-80 object-contain"
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        );
      },
    };
  }, []);

  if (!content) return null;

  const { emojiOnly, youtubeIds, imageUrls, genericUrls, processedContent } = parsed;

  return (
    <div className="flex flex-col gap-2 relative">
      <div
        className={`text-zinc-100 markdown-body break-words ${
          emojiOnly
            ? "text-[45px] leading-tight"
            : "text-[15px] leading-snug"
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
          className="mt-2 max-w-[400px] rounded-md overflow-hidden border border-zinc-700/50 aspect-video bg-zinc-900/50"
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
          className="mt-2 max-w-md bg-zinc-900/50 rounded-md min-h-[100px] flex items-center justify-center"
        >
          <img
            src={url}
            alt="Embedded"
            className="rounded-md max-h-80 object-contain"
            referrerPolicy="no-referrer"
            loading="lazy"
          />
        </div>
      ))}

      {genericUrls.map((url) => (
        <LinkPreview key={url} url={url} />
      ))}
    </div>
  );
}

const MessageContent = React.memo(
  MessageContentInner,
  (prev, next) => prev.content === next.content && prev.serverId === next.serverId
);

export default MessageContent;
