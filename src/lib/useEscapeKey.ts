import { useEffect, useRef } from 'react';

interface EscapeEntry {
  id: number;
  priority: number;
  handlerRef: { current: () => void };
}

let nextId = 1;
const stack: EscapeEntry[] = [];
let isListenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape' && e.code !== 'Escape') return;
  if (e.defaultPrevented) return;
  if (document.fullscreenElement) return;
  if (stack.length === 0) return;

  let topEntry = stack[stack.length - 1];
  for (let i = stack.length - 2; i >= 0; i--) {
    if (stack[i].priority > topEntry.priority) {
      topEntry = stack[i];
    }
  }

  e.preventDefault();
  e.stopPropagation();
  topEntry.handlerRef.current();
}

function ensureListener() {
  if (!isListenerAttached && typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeyDown);
    isListenerAttached = true;
  }
}

function cleanupListenerIfEmpty() {
  if (isListenerAttached && stack.length === 0 && typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeyDown);
    isListenerAttached = false;
  }
}

export function hasActiveEscapeHandlers(): boolean {
  return stack.length > 0;
}

/**
 * Registers an Escape-key close handler onto a coordinated LIFO + priority stack.
 * Ensures only the topmost active modal, menu, popover, or view closes per Escape press.
 */
export function useEscapeKey(
  isActive: boolean,
  onEscape: () => void,
  priority = 50
) {
  const handlerRef = useRef(onEscape);
  handlerRef.current = onEscape;

  useEffect(() => {
    if (!isActive) return;

    const entry: EscapeEntry = {
      id: nextId++,
      priority,
      handlerRef,
    };

    stack.push(entry);
    ensureListener();

    return () => {
      const idx = stack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        stack.splice(idx, 1);
      }
      cleanupListenerIfEmpty();
    };
  }, [isActive, priority]);
}
