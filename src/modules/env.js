/**
 * env.js
 * One place for every capability/preference check, so the rest of the code
 * never re-queries matchMedia and never disagrees with itself about whether
 * this is "mobile".
 */

const mq = (q) => window.matchMedia(q);

/** User asked the OS to cut animation. Everything motion-related respects this. */
export const prefersReducedMotion = mq('(prefers-reduced-motion: reduce)').matches;

/** Matches the 768px CSS breakpoint exactly (767.98 avoids fractional-width gaps). */
export const isSmallViewport = mq('(max-width: 767.98px)').matches;

/** Data Saver, where supported. Not in Safari/Firefox, hence the optional chain. */
export const saveData = navigator.connection?.saveData === true;

/** True mouse. Touch and stylus both fail this, which is what we want. */
export const hasFinePointer = mq('(hover: hover) and (pointer: fine)').matches;

/**
 * The frame-budget switch. Small screens and Data Saver users get a quarter of
 * the frames; the sequence interpolates across the gaps so it still reads smooth.
 */
export const useLightFrameBudget = isSmallViewport || saveData;

/**
 * three.js is desktop-only: a WebGL context plus a render loop is a real cost on
 * a mid-range phone, and the CSS gradient fallback loses very little.
 */
export const allowWebGL = !isSmallViewport && !saveData && !prefersReducedMotion;
