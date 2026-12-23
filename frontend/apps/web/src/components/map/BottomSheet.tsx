import { cn } from '@parkio/ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { remInPx } from '@/lib/remInPx';

/** Snap positions, ordered from least to most content revealed. */
export type SheetState = 'collapsed' | 'half' | 'expanded';

const ORDER: SheetState[] = ['collapsed', 'half', 'expanded'];

/**
 * Always-visible peek (drag handle + summary), in px. Exported so map overlays
 * (e.g. the selected-spot preview) can anchor just above the peek instead of
 * hardcoding a magic offset that drifts when the peek height changes.
 * It holds text, so it is as many rem at every text size: 88 px at the normal one.
 */
export const COLLAPSED_PEEK = 5.5 * remInPx();
/** Viewport-based revealed height for the half state. */
const HALF_VIEWPORT_FRACTION = 0.48;
/** Room in px the half state leaves above it on a short screen: the map's controls, or a few markers. */
const MIN_ROOM_ABOVE_HALF = 144;
/** The least the half state shows, however short the screen: the peek and the first rows below it. */
const MIN_HALF = COLLAPSED_PEEK + 80;
/** Drag distance (px) past which a flick advances one snap point. */
const FLICK_THRESHOLD = 44;
/** Pointer travel (px) that counts as a drag rather than a tap. */
const TAP_SLOP = 6;
const SHEET_TRANSITION = 'transform 280ms cubic-bezier(0.32, 0.72, 0, 1)';

/**
 * Honor `prefers-reduced-motion`. The global stylesheet already forces tiny
 * transition durations, but the sheet drives `transform` transitions via inline
 * style, so we resolve the snap transition to `none` up front too — no animated
 * slide for users who opted out. SSR/jsdom safe.
 */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface BottomSheetProps {
  state: SheetState;
  onStateChange: (state: SheetState) => void;
  /** Accessible name for the sheet region and its drag handle. */
  ariaLabel: string;
  /** Localized handle instructions and state summary. */
  handleAriaLabel: string;
  /** Compact content shown in the always-visible peek (e.g. result count). */
  summary?: ReactNode;
  /**
   * A line below the handle, also inside the peek and outside the scrolling content, so it is
   * visible in every state (e.g. the map attribution). It is not part of the handle button.
   */
  peekFooter?: ReactNode;
  /**
   * Height in px at the top of the sheet's container that the sheet leaves free, so overlays the page
   * keeps above the sheet (e.g. /map's search bar and alerts) cannot cover its handle and peek when it
   * is expanded. 0 (the default) lets the sheet use the whole container.
   */
  topInset?: number;
  /** The content above the sheet does not need room: the page shows it beside the sheet instead. */
  contentBeside?: boolean;
  /** How much of the sheet shows, in px, and in which state: each time one changes, not during a drag. */
  onRevealedHeightChange?: (height: number, state: SheetState) => void;
  children: ReactNode;
  className?: string;
}

/**
 * Draggable, keyboard-accessible bottom sheet with three snap points.
 *
 * Performance: the drag updates `transform` imperatively via a ref (no React
 * state per pointer-move), so dragging never re-renders the result list or the
 * map underneath. State only changes once, on release, when we snap.
 *
 * Positioning is `absolute inset-x-0 bottom-0` so it anchors to the bottom of
 * its (relative) map container — which already sits above the mobile tab bar —
 * keeping it clear of the bottom navigation. Safe-area padding is applied to the
 * scroll region.
 */
export function BottomSheet({
  state,
  onStateChange,
  ariaLabel,
  handleAriaLabel,
  summary,
  peekFooter,
  topInset = 0,
  contentBeside = false,
  onRevealedHeightChange,
  children,
  className,
}: BottomSheetProps) {
  const sheetRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // The sheet's own box and the container it lies in; 0 until measured.
  const [{ height, room }, setSize] = useState({ height: 0, room: 0 });
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 720,
  );
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const startYRef = useRef(0);
  const baseTranslateRef = useRef(0);
  // Resolved once per render; reduced-motion users get an instant snap, not a slide.
  const sheetTransition = prefersReducedMotion() ? 'none' : SHEET_TRANSITION;

  useLayoutEffect(() => {
    const node = sheetRef.current;
    if (!node) return;
    const container = node.parentElement;
    const measure = () => {
      const next = { height: node.offsetHeight, room: container?.clientHeight ?? node.offsetHeight };
      setSize((size) => (size.height === next.height && size.room === next.room ? size : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (container) observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const readHeight = () => setViewportHeight(window.visualViewport?.height ?? window.innerHeight);
    readHeight();
    window.addEventListener('resize', readHeight);
    window.visualViewport?.addEventListener('resize', readHeight);
    return () => {
      window.removeEventListener('resize', readHeight);
      window.visualViewport?.removeEventListener('resize', readHeight);
    };
  }, []);

  useEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    const collapsed = state === 'collapsed';
    node.setAttribute('aria-hidden', collapsed ? 'true' : 'false');
    if (collapsed) {
      node.setAttribute('inert', '');
      if (node.contains(document.activeElement)) {
        // Without the scroll a focus brings: the sheet is still sliding, and the browser
        // would scroll the page under it to reach the handle.
        handleRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    node.removeAttribute('inert');
  }, [state]);

  // The box keeps its height whatever the state and the top inset are, and only moves: a box that
  // changed height would jump before it slides, which counts as a layout shift.
  const offsetFor = useCallback(
    (target: SheetState): number => {
      const box = height || (typeof window !== 'undefined' ? window.innerHeight * 0.85 : 640);
      const available = Math.max(COLLAPSED_PEEK, Math.min(box, (room || box) - topInset));
      let revealed = available;
      if (target === 'collapsed') revealed = COLLAPSED_PEEK;
      else if (target === 'half') {
        revealed = clamp(viewportHeight * HALF_VIEWPORT_FRACTION, COLLAPSED_PEEK + 220, 480);
        if (!contentBeside) {
          revealed = Math.min(revealed, Math.max(MIN_HALF, (room || box) - topInset - MIN_ROOM_ABOVE_HALF));
        }
        revealed = Math.min(revealed, available);
      }
      return Math.max(0, box - revealed);
    },
    [contentBeside, height, room, topInset, viewportHeight],
  );
  const offset = offsetFor(state);
  const revealedHeight = height > 0 ? height - offset : 0;
  useLayoutEffect(() => {
    if (revealedHeight > 0) onRevealedHeightChange?.(revealedHeight, state);
  }, [onRevealedHeightChange, revealedHeight, state]);

  const goTo = useCallback(
    (target: SheetState) => {
      if (target !== state) onStateChange(target);
    },
    [state, onStateChange],
  );

  const step = useCallback(
    (direction: 1 | -1) => {
      const index = ORDER.indexOf(state);
      goTo(ORDER[Math.min(ORDER.length - 1, Math.max(0, index + direction))]);
    },
    [state, goTo],
  );

  const onHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case 'ArrowUp':
        event.preventDefault();
        step(1);
        break;
      case 'ArrowDown':
        event.preventDefault();
        step(-1);
        break;
      case 'Home':
        event.preventDefault();
        goTo('expanded');
        break;
      case 'End':
        event.preventDefault();
        goTo('collapsed');
        break;
      default:
        break;
    }
  };

  const onHandleClick = () => {
    // Suppress the click that ends a drag; only treat genuine taps as a cycle.
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    const index = ORDER.indexOf(state);
    onStateChange(ORDER[(index + 1) % ORDER.length]);
  };

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    const node = sheetRef.current;
    if (!node) return;
    draggingRef.current = true;
    movedRef.current = false;
    startYRef.current = event.clientY;
    baseTranslateRef.current = offsetFor(state);
    node.style.transition = 'none';
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current) return;
    const node = sheetRef.current;
    if (!node) return;
    const dy = event.clientY - startYRef.current;
    if (Math.abs(dy) > TAP_SLOP) movedRef.current = true;
    const max = offsetFor('collapsed');
    const next = Math.min(max, Math.max(0, baseTranslateRef.current + dy));
    node.style.transform = `translateY(${next}px)`;
  };

  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    const node = sheetRef.current;
    if (!node) return;
    const dy = event.clientY - startYRef.current;
    const target = resolveSnap(state, dy);
    node.style.transition = sheetTransition;
    node.style.transform = `translateY(${offsetFor(target)}px)`;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    goTo(target);
  };

  return (
    <section
      ref={sheetRef}
      aria-label={ariaLabel}
      data-map-results
      data-state={state}
      className={cn(
        'pointer-events-auto absolute inset-x-0 bottom-0 z-[1050] flex flex-col overflow-hidden rounded-t-3xl glass-panel shadow-sheet-up',
        className,
      )}
      style={{
        height: 'min(88dvh, 100%)',
        transform: `translateY(${offset}px)`,
        transition: sheetTransition,
      }}
    >
      {/* As tall as the peek, however much its lines hold: the content starts below it, and does not
          move when the footer fills. */}
      <div className="flex shrink-0 flex-col" style={{ minHeight: COLLAPSED_PEEK }}>
        <button
          ref={handleRef}
          type="button"
          aria-label={handleAriaLabel}
          aria-expanded={state !== 'collapsed'}
          onClick={onHandleClick}
          onKeyDown={onHandleKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="flex shrink-0 cursor-grab touch-none flex-col items-stretch gap-xs px-md pb-xs pt-sm text-left active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          style={{ touchAction: 'none' }}
        >
          <span aria-hidden className="mx-auto h-1.5 w-12 shrink-0 rounded-full bg-outline-variant" />
          {summary ? <span className="block">{summary}</span> : null}
        </button>
        {peekFooter ? <div className="shrink-0 px-md pb-xs">{peekFooter}</div> : null}
      </div>

      <div
        ref={contentRef}
        className="flex min-h-0 flex-1 flex-col gap-sm overflow-y-auto px-md pt-xs hide-scrollbar"
        // The part of the box below the screen: the last row, or a focused one, scrolls to above it.
        style={{
          paddingBottom: `calc(${offset}px + env(safe-area-inset-bottom, 0px))`,
          scrollPaddingBottom: offset,
        }}
      >
        {children}
      </div>
    </section>
  );
}

/** Snap one step in the flick direction, or hold position for a small drag. */
function resolveSnap(current: SheetState, dy: number): SheetState {
  const index = ORDER.indexOf(current);
  if (dy <= -FLICK_THRESHOLD) return ORDER[Math.min(ORDER.length - 1, index + 1)];
  if (dy >= FLICK_THRESHOLD) return ORDER[Math.max(0, index - 1)];
  return current;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
