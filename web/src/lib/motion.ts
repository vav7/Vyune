import { animate, animateSequence } from 'motion/mini';

export { animate, animateSequence };

export function prefersReducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Apple-like snappy GPU transition curve for menus, sheets, and popovers. */
export const SPRING_MENU = { duration: 0.24, ease: [0.16, 1, 0.3, 1] as const };
export const SPRING_SOFT = { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const };
