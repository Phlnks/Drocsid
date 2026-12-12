import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import React, { useMemo } from "react";

const STATUS_REMARK_PLUGINS = [remarkGfm];
export const MAX_CUSTOM_STATUS_LENGTH = 50;

interface StatusContentProps {
  content: string;
}

export default function StatusContent({ content }: StatusContentProps) {
  const components = useMemo(() => ({
    p: ({ children }: any) => <span className="inline">{children}</span>,
    img: ({ node, src, alt, ...props }: any) => {
      if (!src) return null;
      if (alt?.startsWith("custom_emoji:")) {
        return (
          <img
            src={src}
            title={alt.replace("custom_emoji:", "")}
            className="w-5 h-5 inline-block align-middle mx-0.5"
            alt={alt.replace("custom_emoji:", "")}
          />
        );
      }
      return (
        <img
          src={src}
          alt={alt}
          className="rounded-sm max-w-[20px] max-h-[20px] object-contain inline-block align-middle"
          referrerPolicy="no-referrer"
          loading="lazy"
        />
      );
    },
    a: ({ node, href, children, ...props }: any) => {
      return (
        <span className="text-indigo-400">
          {children}
        </span>
      );
    }
  }), []);

  if (!content) return null;

  return (
    <div className="inline">
      <ReactMarkdown
        remarkPlugins={STATUS_REMARK_PLUGINS}
        components={components as any}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
