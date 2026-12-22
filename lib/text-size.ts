/*
 * Settings > Accessibility > Text size. The size is kept in this browser
 * (localStorage) as a percentage and put on <html> as its zoom before the
 * page paints, so everything in the app (text, spacing, pop-ups) is scaled
 * together. The app's sizes are mostly in px, so zooming the whole page
 * (like the browser's own zoom) works better than changing the font size.
 */

/** The stops on the slider, in percent. 100 is the normal size. */
export const TEXT_SIZE_STEPS = [100, 110, 120, 130, 140] as const;

export const DEFAULT_TEXT_SIZE = 100;
export const MIN_TEXT_SIZE = TEXT_SIZE_STEPS[0];
export const MAX_TEXT_SIZE = TEXT_SIZE_STEPS[TEXT_SIZE_STEPS.length - 1];
export const TEXT_SIZE_STEP = 10;

export const TEXT_SIZE_KEY = "text-size";

/** Sizes saved by the earlier Default / Large / Larger buttons */
const OLD_NAMES: Record<string, number> = { large: 110, larger: 130 };

/** A saved value as one of the stops, or the default */
export function parseTextSize(value: string | null | undefined): number {
  if (!value) return DEFAULT_TEXT_SIZE;
  const size = OLD_NAMES[value] ?? Number(value);
  return (TEXT_SIZE_STEPS as readonly number[]).includes(size)
    ? size
    : DEFAULT_TEXT_SIZE;
}

/**
 * Runs in <head> before anything is shown: puts the saved size on <html>.
 * Plain JavaScript in a string, because it runs before React loads.
 */
export const TEXT_SIZE_SCRIPT = `try{var v=localStorage.getItem(${JSON.stringify(
  TEXT_SIZE_KEY,
)});var o=${JSON.stringify(OLD_NAMES)};var n=o[v]||Number(v);if(${JSON.stringify(
  TEXT_SIZE_STEPS.filter((step) => step !== DEFAULT_TEXT_SIZE),
)}.indexOf(n)>-1)document.documentElement.style.zoom=String(n/100)}catch(e){}`;
