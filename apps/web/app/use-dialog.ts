'use client';

/**
 * Dialog behaviour the three overlays (lyrics, fullscreen player, command
 * palette) all claimed with `aria-modal` but never implemented: Escape closes,
 * Tab stays inside the dialog, and focus returns to whatever was focused when
 * it opened.
 *
 * The close handler is kept in a ref so a caller may pass an inline arrow
 * function without the effect tearing down (and yanking focus back) on every
 * render.
 */
import { useEffect, useRef, type RefObject } from 'react';

const dialogStack: HTMLElement[] = [];

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  // `offsetParent` is null for display:none elements — they must not swallow a Tab.
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function useDialog(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    if (node) dialogStack.push(node);

    // Move focus in: the dialog itself when it holds nothing focusable yet.
    if (node && !node.contains(document.activeElement)) {
      const items = focusable(node);
      (items[0] ?? node).focus?.();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (node && dialogStack[dialogStack.length - 1] !== node) return;
      if (event.key === 'Escape') {
        // Capture phase: the page's global Escape handler must not also run.
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const items = focusable(node);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (active === first || !node.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !node.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (node) { const at = dialogStack.lastIndexOf(node); if (at >= 0) dialogStack.splice(at, 1); }
      // The opener may have been unmounted (e.g. the track changed) — only
      // restore focus to an element that is still in the document.
      if (previous && previous.isConnected) previous.focus?.();
    };
  }, [ref, open]);
}
