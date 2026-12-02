import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import LinkPreview from "./ui/LinkPreview";
import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from "react";
import UserContextMenu from "./ui/UserContextMenu";
import { useAppStore } from "../store/appStore";

const CodeBlock = lazy(() => import("./ui/CodeBlock"));

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeRaw];

const YOUTUBE_TEST_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([^& \n<]+)/i;
const IMAGE_TEST_REGEX = /^https?:\/\/.*\.(?:png|jpg|jpeg|gif|webp)$/i;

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
      /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([^& \n<]+)(?:[^ \n<]+)?/g;
    const imageRegex = /(https?:\/\/.*\.(?:png|jpg|jpeg|gif|webp))/gi;
    const urlRegex = /(https?:\/\/[^\s]+)/g;

    const youtubeIds: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = youtubeRegex.exec(content)) !== null) {
      if (!youtubeIds.includes(match[1])) {
        youtubeIds.push(match[1]);
      }
    }

    const imageUrls: string[] = [];
    while ((match = imageRegex.exec(content)) !== null) {
      const isMarkdownImage =
        match.index > 1 &&
        content.substring(match.index - 2, match.index) === "](";
      if (!isMarkdownImage && !imageUrls.includes(match[1])) {
        imageUrls.push(match[1]);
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
        !YOUTUBE_TEST_REGEX.test(url) &&
        !IMAGE_TEST_REGEX.test(url) &&
        !genericUrls.includes(url)
      ) {
        genericUrls.push(url);
      }
    }

    // Pre-process content for mentions - handle @username and @"user name"
    let processedContent = content.replace(
      /@(?:"([^"]+)"|([a-zA-Z0-9_.\-]+))/g,
      (_match, p1, p2) => {
        const username = p1 || p2;
        const encodedUsername = encodeURIComponent(username);
        return `[@${username}](https://mention.local/${encodedUsername})`;
      }
    );

    // Pre-process spoilers: replace ||...|| with <span class="spoiler-tag">...</span>
    processedContent = processedContent.replace(
      /\|\|([\s\S]*?)\|\|/g,
      '<span class="spoiler-tag">$1</span>'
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

      const decodedUsername = decodeURIComponent(username).toLowerCase();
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
        if (className === "spoiler-tag") {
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
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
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
