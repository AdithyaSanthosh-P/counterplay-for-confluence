/**
 * Motion preferences for script-driven motion (T-UI-MOTION). CSS handles its own reduced path through the motion tokens in
 * styles.css; scripts ask here before a smooth scroll, a stagger or a count-up.
 */
export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Smooth scrolling unless the viewer asked for less motion. */
export function scrollBehavior(): ScrollBehavior {
  return reducedMotion() ? 'auto' : 'smooth'
}
