import type { HTMLAttributes } from 'react';
import { cn } from '../cn';

export interface IconProps extends HTMLAttributes<HTMLSpanElement> {
  /** Material Symbols Outlined icon name (e.g. `verified`). */
  name: string;
  /**
   * Marks the icon of an active or selected item. It changes nothing on screen: the web app's icon
   * font is a static outlined subset without filled glyphs (WX-18), so an active state must also
   * show in another way, as every caller's does (colour, a pill, a border).
   */
  filled?: boolean;
}

/**
 * Material Symbols Outlined icon. Decorative by default (`aria-hidden`) —
 * pass `aria-hidden={false}` plus an `aria-label` for meaningful icons.
 *
 * Ligatures are case-sensitive. Parents often use Tailwind `uppercase` for
 * eyebrow labels; without neutralizing text-transform the glyph name paints
 * as visible UI (e.g. SETTINGS, ADD_LOCATION_ALT). Always force `normal-case`
 * and a lowercase ligature name.
 */
// `filled` is read here only to keep it off the span; it has no rendering of its own (see IconProps).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function Icon({ name, filled, className, style, ...props }: IconProps) {
  const ligature = name.trim().toLowerCase();
  return (
    <span
      aria-hidden
      className={cn('material-symbols-outlined select-none normal-case', className)}
      style={{ textTransform: 'none', ...style }}
      {...props}
    >
      {ligature}
    </span>
  );
}
