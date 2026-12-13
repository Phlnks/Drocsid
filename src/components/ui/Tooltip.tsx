import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

interface TooltipProps {
  content?: React.ReactNode;
  shortcut?: string;
  side?: TooltipSide;
  delay?: number;
  disabled?: boolean;
  className?: string;
  children: React.ReactElement<any>;
}

interface ParsedTooltipText {
  label: string;
  shortcut?: string;
}

// Extracts trailing shortcut expressions such as "Recherche rapide (Ctrl+K)" or "Zoom (Ctrl+C)"
export function parseTooltipLabelAndShortcut(raw: string, explicitShortcut?: string): ParsedTooltipText {
  if (explicitShortcut) {
    return { label: raw, shortcut: explicitShortcut };
  }
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.*?)\s*\(([^()]{1,26})\)$/);
  if (match) {
    const candidate = match[2].trim();
    const looksLikeShortcut =
      /^(ctrl|cmd|alt|shift|maj|esc|enter|tab|up|down|\+|-|Ctrl|Cmd|Alt|Shift|Maj|Esc|Space)/i.test(candidate) ||
      /[+]/.test(candidate) ||
      candidate === '+' ||
      candidate === '-';
    if (looksLikeShortcut && match[1].trim().length > 0) {
      return {
        label: match[1].trim(),
        shortcut: candidate,
      };
    }
  }
  return { label: raw };
}

function computeTooltipCoords(
  triggerRect: DOMRect,
  tipWidth: number,
  tipHeight: number,
  preferredSide: TooltipSide
): { top: number; left: number; actualSide: TooltipSide } {
  const gap = 8;
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let side = preferredSide;
  if (side === 'top' && triggerRect.top - tipHeight - gap < pad && triggerRect.bottom + tipHeight + gap < vh - pad) {
    side = 'bottom';
  } else if (side === 'bottom' && triggerRect.bottom + tipHeight + gap > vh - pad && triggerRect.top - tipHeight - gap > pad) {
    side = 'top';
  } else if (side === 'left' && triggerRect.left - tipWidth - gap < pad && triggerRect.right + tipWidth + gap < vw - pad) {
    side = 'right';
  } else if (side === 'right' && triggerRect.right + tipWidth + gap > vw - pad && triggerRect.left - tipWidth - gap > pad) {
    side = 'left';
  }

  let top = 0;
  let left = 0;

  if (side === 'top') {
    top = triggerRect.top - tipHeight - gap;
    left = triggerRect.left + triggerRect.width / 2 - tipWidth / 2;
  } else if (side === 'bottom') {
    top = triggerRect.bottom + gap;
    left = triggerRect.left + triggerRect.width / 2 - tipWidth / 2;
  } else if (side === 'left') {
    top = triggerRect.top + triggerRect.height / 2 - tipHeight / 2;
    left = triggerRect.left - tipWidth - gap;
  } else {
    top = triggerRect.top + triggerRect.height / 2 - tipHeight / 2;
    left = triggerRect.right + gap;
  }

  left = Math.max(pad, Math.min(vw - tipWidth - pad, left));
  top = Math.max(pad, Math.min(vh - tipHeight - pad, top));

  return { top, left, actualSide: side };
}

function TooltipBubble({
  label,
  shortcut,
  anchorRect,
  side = 'top',
}: {
  label: React.ReactNode;
  shortcut?: string;
  anchorRect: DOMRect;
  side?: TooltipSide;
}) {
  const tipRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: -9999,
    left: -9999,
    ready: false,
  });

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const { top, left } = computeTooltipCoords(anchorRect, rect.width, rect.height, side);
    setCoords({ top, left, ready: true });
  }, [anchorRect, side, label, shortcut]);

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{ top: coords.top, left: coords.left }}
      className={`fixed z-[9999] pointer-events-none select-none transition-opacity duration-100 ${
        coords.ready ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950/95 text-zinc-100 border border-zinc-700/80 shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-md text-xs font-medium leading-tight max-w-[260px]">
        <span className="truncate whitespace-normal break-words">{label}</span>
        {shortcut && (
          <kbd className="shrink-0 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-zinc-300 bg-zinc-800/90 border border-zinc-700 rounded shadow-inner">
            {shortcut}
          </kbd>
        )}
      </div>
    </div>,
    document.body
  );
}

export function Tooltip({
  content,
  shortcut,
  side = 'top',
  delay = 150,
  disabled = false,
  children,
}: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    if (!visible) return;
    const hide = () => {
      clearTimer();
      setVisible(false);
    };
    window.addEventListener('scroll', hide, { capture: true, passive: true });
    window.addEventListener('pointerdown', hide, { capture: true, passive: true });
    window.addEventListener('blur', hide);
    return () => {
      window.removeEventListener('scroll', hide, { capture: true });
      window.removeEventListener('pointerdown', hide, { capture: true });
      window.removeEventListener('blur', hide);
    };
  }, [visible]);

  useEffect(() => () => clearTimer(), []);

  if (disabled || !content) {
    return children;
  }

  const parsed =
    typeof content === 'string'
      ? parseTooltipLabelAndShortcut(content, shortcut)
      : { label: content, shortcut };

  const showFromElement = (el: HTMLElement | null) => {
    if (!el) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      if (!document.body.contains(el)) return;
      setAnchorRect(el.getBoundingClientRect());
      setVisible(true);
    }, delay);
  };

  const hideNow = () => {
    clearTimer();
    setVisible(false);
  };

  const childProps = children.props || {};
  const cloned = React.cloneElement(children, {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseEnter?.(e);
      showFromElement(e.currentTarget);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseLeave?.(e);
      hideNow();
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      childProps.onFocus?.(e);
      // Only show on keyboard focus-visible to avoid flashing on mouse click
      if (e.currentTarget.matches(':focus-visible')) {
        showFromElement(e.currentTarget);
      }
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(e);
      hideNow();
    },
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      childProps.onPointerDown?.(e);
      hideNow();
    },
  });

  return (
    <>
      {cloned}
      {visible && anchorRect && (
        <TooltipBubble
          label={parsed.label}
          shortcut={parsed.shortcut}
          anchorRect={anchorRect}
          side={side}
        />
      )}
    </>
  );
}

// Intercepts any remaining native `title="..."` attributes across the app,
// suppressing slow OS tooltips and displaying the unified fast ~150ms Tooltip instead.
export function GlobalTooltipProvider() {
  const [active, setActive] = useState<{
    text: string;
    rect: DOMRect;
    el: HTMLElement;
    side: TooltipSide;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const currentElRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const dismiss = () => {
      clearTimer();
      currentElRef.current = null;
      setActive(null);
    };

    const extractTooltipTarget = (startEl: EventTarget | null): { el: HTMLElement; text: string } | null => {
      if (!(startEl instanceof Element)) return null;
      let node: Element | null = startEl;
      while (node && node !== document.body) {
        if (node instanceof HTMLElement) {
          if (node.tagName === 'IFRAME') return null;
          const nativeTitle = node.getAttribute('title');
          if (nativeTitle && nativeTitle.trim()) {
            node.setAttribute('data-drocsid-title', nativeTitle);
            node.removeAttribute('title');
            return { el: node, text: nativeTitle };
          }
          const cached = node.getAttribute('data-drocsid-title');
          if (cached && cached.trim()) {
            return { el: node, text: cached };
          }
        }
        node = node.parentElement;
      }
      return null;
    };

    const handleMouseOver = (e: MouseEvent) => {
      const found = extractTooltipTarget(e.target);
      if (!found) {
        if (currentElRef.current) dismiss();
        return;
      }
      if (currentElRef.current === found.el) return;

      clearTimer();
      currentElRef.current = found.el;
      const sideAttr = found.el.getAttribute('data-tooltip-side') as TooltipSide | null;
      const side: TooltipSide = sideAttr || 'top';

      timerRef.current = window.setTimeout(() => {
        if (currentElRef.current !== found.el || !document.body.contains(found.el)) return;
        const latestText =
          found.el.getAttribute('title') || found.el.getAttribute('data-drocsid-title') || found.text;
        if (found.el.hasAttribute('title')) {
          found.el.setAttribute('data-drocsid-title', latestText);
          found.el.removeAttribute('title');
        }
        if (!latestText.trim()) return;
        setActive({
          text: latestText,
          rect: found.el.getBoundingClientRect(),
          el: found.el,
          side,
        });
      }, 150);
    };

    const handleMouseOut = (e: MouseEvent) => {
      const current = currentElRef.current;
      if (!current) return;
      const related = e.relatedTarget as Node | null;
      if (related && current.contains(related)) return;
      dismiss();
    };

    document.addEventListener('mouseover', handleMouseOver, { passive: true });
    document.addEventListener('mouseout', handleMouseOut, { passive: true });
    window.addEventListener('pointerdown', dismiss, { capture: true, passive: true });
    window.addEventListener('scroll', dismiss, { capture: true, passive: true });
    window.addEventListener('blur', dismiss);

    return () => {
      clearTimer();
      document.removeEventListener('mouseover', handleMouseOver);
      document.removeEventListener('mouseout', handleMouseOut);
      window.removeEventListener('pointerdown', dismiss, { capture: true });
      window.removeEventListener('scroll', dismiss, { capture: true });
      window.removeEventListener('blur', dismiss);
    };
  }, []);

  if (!active) return null;
  const parsed = parseTooltipLabelAndShortcut(active.text);

  return (
    <TooltipBubble
      label={parsed.label}
      shortcut={parsed.shortcut}
      anchorRect={active.rect}
      side={active.side}
    />
  );
}
