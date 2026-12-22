"use client";

import { useState, useSyncExternalStore, type CSSProperties } from "react";
import {
  DEFAULT_TEXT_SIZE,
  MAX_TEXT_SIZE,
  MIN_TEXT_SIZE,
  TEXT_SIZE_KEY,
  TEXT_SIZE_STEP,
} from "@/lib/text-size";

// The size on <html> (set before the page paints), read in the browser only
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function appliedSize(): number {
  const zoom = Number(document.documentElement.style.zoom);
  return zoom > 0 ? Math.round(zoom * 100) : DEFAULT_TEXT_SIZE;
}

function applySize(size: number) {
  const root = document.documentElement;
  if (size === DEFAULT_TEXT_SIZE) root.style.removeProperty("zoom");
  else root.style.zoom = String(size / 100);
  try {
    if (size === DEFAULT_TEXT_SIZE) localStorage.removeItem(TEXT_SIZE_KEY);
    else localStorage.setItem(TEXT_SIZE_KEY, String(size));
  } catch {
    // Storage blocked: the size still applies until the page is reloaded
  }
  listeners.forEach((listener) => listener());
}

/**
 * A slider from 100% to 140%, in the style of Apple's Text Size setting:
 * a small A and a big A at the ends and a round knob to drag (or click
 * anywhere on the track to jump there).
 *
 * The sample line grows while the knob is dragged. The whole app only
 * changes size when the knob is let go: zooming the page mid-drag would
 * move the slider out from under the pointer.
 */
export function TextSizePicker() {
  // null on the server: the slider shows the default until the browser knows
  const applied = useSyncExternalStore<number | null>(
    subscribe,
    appliedSize,
    () => null,
  );
  // The value while dragging, before it is let go
  const [dragging, setDragging] = useState<number | null>(null);
  const size = dragging ?? applied ?? DEFAULT_TEXT_SIZE;
  // How far along the track the knob is, 0 to 1
  const fill = (size - MIN_TEXT_SIZE) / (MAX_TEXT_SIZE - MIN_TEXT_SIZE);

  function commit() {
    if (dragging === null) return;
    if (dragging !== applied) applySize(dragging);
    setDragging(null);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex max-w-[420px] items-baseline justify-between gap-4">
        <label htmlFor="text-size" className="text-ink text-[15px] font-medium">
          Text size
        </label>
        {/* Nothing at the normal size, the percentage otherwise */}
        {size !== DEFAULT_TEXT_SIZE && (
          <span aria-hidden="true" className="text-sub text-sm tabular-nums">
            {size}%
          </span>
        )}
      </div>

      <div className="bg-chip flex max-w-[420px] items-center gap-3 rounded-[14px] px-4 py-2.5">
        <span aria-hidden="true" className="text-ink w-3 flex-none text-center text-[11px] font-medium">
          A
        </span>
        <div className="flex-1">
          <input
            id="text-size"
            type="range"
            min={MIN_TEXT_SIZE}
            max={MAX_TEXT_SIZE}
            step={TEXT_SIZE_STEP}
            value={size}
            disabled={applied === null}
            aria-valuetext={size === DEFAULT_TEXT_SIZE ? "Default size" : `${size} percent`}
            onChange={(event) => setDragging(Number(event.target.value))}
            // Applied when the knob is let go, or after a key press
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            style={{ "--fill": fill } as CSSProperties}
            className="text-size-slider"
          />
        </div>
        <span aria-hidden="true" className="text-ink w-4 flex-none text-center text-[17px] font-medium leading-none">
          A
        </span>
      </div>

      {/* How text will look at this size */}
      <p
        aria-hidden="true"
        className="text-body m-0 leading-snug transition-[font-size] duration-150"
        style={{ fontSize: `${(15 * size) / (applied ?? DEFAULT_TEXT_SIZE)}px` }}
      >
        Drag the slider to make everything in the app bigger or smaller.
      </p>
    </div>
  );
}
