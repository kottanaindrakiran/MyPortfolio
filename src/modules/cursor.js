/**
 * cursor.js
 *
 * Desktop-only cursor follower. Never initialised on touch, and nothing on the
 * page depends on it for function — it is decoration over the real pointer.
 */

const FOLLOW = 0.18;

export function initCursor(el) {
  if (!el) return null;

  let targetX = window.innerWidth / 2;
  let targetY = window.innerHeight / 2;
  let x = targetX;
  let y = targetY;
  let rafId = 0;
  let armed = false;

  /**
   * Nothing is shown, and `has-cursor` is not applied, until the pointer
   * actually moves. Otherwise a ring can sit parked at its initial coordinates
   * on a page the user has never moused over — which reads as a stuck loading
   * spinner rather than a cursor.
   */
  function onMove(event) {
    targetX = event.clientX;
    targetY = event.clientY;
    if (!armed) {
      armed = true;
      x = targetX;
      y = targetY;
      document.documentElement.classList.add('has-cursor');
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      el.style.opacity = '1';
      rafId = requestAnimationFrame(tick);
    }
  }

  function onLeave() {
    el.style.opacity = '0';
  }

  function onEnter() {
    if (armed) el.style.opacity = '1';
  }

  function tick() {
    rafId = requestAnimationFrame(tick);
    x += (targetX - x) * FOLLOW;
    y += (targetY - y) * FOLLOW;
    // translate3d keeps this on the compositor; no layout, no paint.
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  // Grow the ring over anything marked interactive.
  const setActive = (state) => () => {
    el.dataset.active = String(state);
  };

  const targets = document.querySelectorAll('[data-cursor], a, button');
  targets.forEach((t) => {
    t.addEventListener('mouseenter', setActive(true));
    t.addEventListener('mouseleave', setActive(false));
  });

  el.style.opacity = '0';
  window.addEventListener('mousemove', onMove, { passive: true });
  document.addEventListener('mouseleave', onLeave);
  document.addEventListener('mouseenter', onEnter);
  // No rAF here — tick() starts on the first real pointer movement.

  return {
    destroy() {
      cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('mouseenter', onEnter);
      document.documentElement.classList.remove('has-cursor');
    },
  };
}
