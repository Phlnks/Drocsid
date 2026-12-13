export const MAX_MESSAGE_LENGTH = 2000;
export const CHAR_COUNTER_THRESHOLD = 1750;

export type MarkdownFormatKind = "bold" | "code" | "spoiler" | "bulletList";

export interface TextEditResult {
  nextContent: string;
  nextSelStart: number;
  nextSelEnd: number;
}

export function applyMarkdownFormat(
  content: string,
  start: number,
  end: number,
  kind: MarkdownFormatKind,
  maxLength = MAX_MESSAGE_LENGTH
): TextEditResult | null {
  if (kind === "bulletList") {
    const lineStart = start === 0 ? 0 : content.lastIndexOf("\n", start - 1) + 1;
    const effectiveEnd = end > start && content[end - 1] === "\n" ? end - 1 : end;
    const rawLineEnd = content.indexOf("\n", effectiveEnd);
    const lineEnd = rawLineEnd === -1 ? content.length : rawLineEnd;

    const block = content.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
    const targetLines = nonEmptyLines.length > 0 ? nonEmptyLines : lines;
    const allBulleted = targetLines.every((l) => /^\s*[-*+]\s+/.test(l) || /^\s*-\s$/.test(l));

    const updatedLines = lines.map((line) => {
      if (lines.length > 1 && line.trim().length === 0) return line;
      if (allBulleted) {
        return line.replace(/^(\s*)(?:[-*+]\s+|-\s?$)/, "$1");
      }
      if (/^\s*[-*+]\s+/.test(line)) return line;
      const indentMatch = line.match(/^(\s*)(.*)$/);
      const indent = indentMatch ? indentMatch[1] : "";
      const body = indentMatch ? indentMatch[2] : line;
      return `${indent}- ${body}`;
    });

    const replacement = updatedLines.join("\n");
    const nextContent = content.slice(0, lineStart) + replacement + content.slice(lineEnd);
    if (nextContent.length > maxLength) return null;

    if (start === end && lines.length === 1) {
      const delta = replacement.length - block.length;
      const pos = Math.max(lineStart, start + delta);
      return { nextContent, nextSelStart: pos, nextSelEnd: pos };
    }

    return {
      nextContent,
      nextSelStart: lineStart,
      nextSelEnd: lineStart + replacement.length,
    };
  }

  const selected = content.slice(start, end);
  let prefix = "**";
  let suffix = "**";
  let placeholder = "texte";

  if (kind === "code") {
    if (selected.includes("\n")) {
      prefix = "```\n";
      suffix = "\n```";
    } else {
      prefix = "`";
      suffix = "`";
    }
    placeholder = "code";
  } else if (kind === "spoiler") {
    prefix = "||";
    suffix = "||";
    placeholder = "spoiler";
  }

  let replacement = "";
  let nextSelStart = start;
  let nextSelEnd = end;

  if (selected.length === 0) {
    replacement = `${prefix}${placeholder}${suffix}`;
    nextSelStart = start + prefix.length;
    nextSelEnd = nextSelStart + placeholder.length;
  } else if (
    kind !== "code" &&
    selected.startsWith(prefix) &&
    selected.endsWith(suffix) &&
    selected.length > prefix.length + suffix.length
  ) {
    replacement = selected.slice(prefix.length, selected.length - suffix.length);
    nextSelStart = start;
    nextSelEnd = start + replacement.length;
  } else if (
    kind === "code" &&
    ((selected.startsWith("`") &&
      selected.endsWith("`") &&
      !selected.startsWith("```") &&
      selected.length > 2) ||
      (selected.startsWith("```\n") &&
        selected.endsWith("\n```") &&
        selected.length > 8))
  ) {
    const trimLen = selected.startsWith("```\n") ? 4 : 1;
    replacement = selected.slice(trimLen, selected.length - trimLen);
    nextSelStart = start;
    nextSelEnd = start + replacement.length;
  } else {
    replacement = `${prefix}${selected}${suffix}`;
    nextSelStart = start + prefix.length;
    nextSelEnd = nextSelStart + selected.length;
  }

  const nextContent = content.slice(0, start) + replacement + content.slice(end);
  if (nextContent.length > maxLength) return null;

  return { nextContent, nextSelStart, nextSelEnd };
}

export function handleSmartListEnter(
  content: string,
  start: number,
  end: number,
  maxLength = MAX_MESSAGE_LENGTH
): TextEditResult | null {
  if (start !== end) return null;

  const lineStart = start === 0 ? 0 : content.lastIndexOf("\n", start - 1) + 1;
  const lineEndRaw = content.indexOf("\n", start);
  const lineEnd = lineEndRaw === -1 ? content.length : lineEndRaw;
  const lineBeforeCaret = content.slice(lineStart, start);
  const lineAfterCaret = content.slice(start, lineEnd);

  // Task list: - [ ] item or - [x] item
  const taskMatch = lineBeforeCaret.match(/^(\s*)-\s\[[ xX]\]\s(.*)$/);
  if (taskMatch) {
    const [, indent, rest] = taskMatch;
    if (rest.trim().length === 0 && lineAfterCaret.trim().length === 0) {
      const nextContent = content.slice(0, lineStart) + content.slice(lineEnd);
      return { nextContent, nextSelStart: lineStart, nextSelEnd: lineStart };
    }
    const insertion = `\n${indent}- [ ] `;
    const nextContent = content.slice(0, start) + insertion + content.slice(end);
    if (nextContent.length > maxLength) return null;
    const pos = start + insertion.length;
    return { nextContent, nextSelStart: pos, nextSelEnd: pos };
  }

  // Ordered list: 1. item
  const orderedMatch = lineBeforeCaret.match(/^(\s*)(\d+)\.\s(.*)$/);
  if (orderedMatch) {
    const [, indent, numStr, rest] = orderedMatch;
    if (rest.trim().length === 0 && lineAfterCaret.trim().length === 0) {
      const nextContent = content.slice(0, lineStart) + content.slice(lineEnd);
      return { nextContent, nextSelStart: lineStart, nextSelEnd: lineStart };
    }
    const nextNum = Number(numStr) + 1;
    const insertion = `\n${indent}${nextNum}. `;
    const nextContent = content.slice(0, start) + insertion + content.slice(end);
    if (nextContent.length > maxLength) return null;
    const pos = start + insertion.length;
    return { nextContent, nextSelStart: pos, nextSelEnd: pos };
  }

  // Unordered bullet list: - item / * item / + item
  const bulletMatch = lineBeforeCaret.match(/^(\s*)([-*+])\s(.*)$/);
  if (bulletMatch) {
    const [, indent, marker, rest] = bulletMatch;
    if (rest.trim().length === 0 && lineAfterCaret.trim().length === 0) {
      const nextContent = content.slice(0, lineStart) + content.slice(lineEnd);
      return { nextContent, nextSelStart: lineStart, nextSelEnd: lineStart };
    }
    const insertion = `\n${indent}${marker} `;
    const nextContent = content.slice(0, start) + insertion + content.slice(end);
    if (nextContent.length > maxLength) return null;
    const pos = start + insertion.length;
    return { nextContent, nextSelStart: pos, nextSelEnd: pos };
  }

  return null;
}

export function wrapSelectionWithUrl(
  content: string,
  start: number,
  end: number,
  pastedText: string,
  maxLength = MAX_MESSAGE_LENGTH
): TextEditResult | null {
  if (end <= start) return null;

  const trimmedUrl = pastedText.trim();
  if (!trimmedUrl || /\s/.test(trimmedUrl)) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return null;
  }

  const selected = content.slice(start, end);
  const trimmedSelected = selected.trim();
  if (!trimmedSelected || selected.includes("\n")) return null;
  if (/^https?:\/\//i.test(trimmedSelected)) return null;
  if (/^\[.*\]\(.*\)$/.test(trimmedSelected)) return null;

  const safeLabel = selected.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
  const replacement = `[${safeLabel}](${trimmedUrl})`;
  const nextContent = content.slice(0, start) + replacement + content.slice(end);
  if (nextContent.length > maxLength) return null;

  const pos = start + replacement.length;
  return {
    nextContent,
    nextSelStart: pos,
    nextSelEnd: pos,
  };
}
