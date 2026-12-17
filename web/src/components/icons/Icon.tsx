import { Dynamic } from 'solid-js/web';
import type { LucideIcon } from 'lucide-solid';

export type IconSize = 14 | 16 | 18 | 20 | 24 | 28;

/** Optical sizing: Lucide at 1.8 stroke, snapped sizes, geometric precision. */
export function Icon(props: {
  of: LucideIcon;
  size?: IconSize;
  class?: string;
  fill?: string;
}) {
  return (
    <Dynamic
      component={props.of}
      size={props.size ?? 18}
      strokeWidth={2}
      shape-rendering="geometricPrecision"
      fill={props.fill ?? 'none'}
      class={`vy-icon ${props.class ?? ''}`}
      aria-hidden="true"
    />
  );
}
