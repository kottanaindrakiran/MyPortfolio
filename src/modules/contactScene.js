/**
 * contactScene.js
 *
 * The only three.js on the page: a slow monochrome particle field behind the
 * contact section.
 *
 * Budget rules baked in here:
 *   - under 300 particles, one draw call (a single THREE.Points)
 *   - the render loop only runs while the section is intersecting
 *   - the caller is responsible for not invoking this on mobile / reduced motion
 */

import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  BufferGeometry,
  BufferAttribute,
  PointsMaterial,
  Points,
  CanvasTexture,
} from 'three';

const PARTICLE_COUNT = 280; // hard ceiling is 300
const FIELD_RADIUS = 30;

/**
 * PointsMaterial draws hard squares by default, which read as debris rather
 * than dust. A 32px radial-gradient painted on a canvas gives soft round points
 * for essentially nothing — no network request, no external asset.
 */
function makeDotTexture() {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return new CanvasTexture(c);
}

export function initContactScene(container) {
  if (!container) return null;

  const renderer = new WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' });
  // 1.5 is plenty for 1px points; 2x would double the fill cost for nothing.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(55, 1, 0.1, 300);
  // Far enough back that no particle is ever close enough to bloom into a blob.
  camera.position.z = 78;

  /* Particles distributed on a shell, so the field reads as a volume rather
     than a flat cloud. Rejection-free: sample a direction, then a radius. */
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = FIELD_RADIUS * (0.55 + Math.random() * 0.45);

    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.75;
    positions[i * 3 + 2] = r * Math.cos(phi);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));

  const dot = makeDotTexture();
  const material = new PointsMaterial({
    color: 0xf5f5f5,
    map: dot,
    alphaMap: dot,
    size: 1.5,
    sizeAttenuation: true,
    transparent: true,
    // Deliberately faint: this is texture behind type, not a feature.
    opacity: 0.28,
    depthWrite: false,
  });

  const points = new Points(geometry, material);
  scene.add(points);

  container.appendChild(renderer.domElement);
  container.dataset.three = 'true';

  /* --------------------------------------------------------------- sizing */

  let resizeTimer = 0;

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function onResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 150);
  }

  resize();
  window.addEventListener('resize', onResize, { passive: true });

  /* ----------------------------------------------------------------- loop */

  let rafId = 0;
  let running = false;
  let last = 0;

  function frame(now) {
    if (!running) return;
    rafId = requestAnimationFrame(frame);

    const dt = last ? Math.min(now - last, 100) : 16;
    last = now;

    // ~1.6 degrees/sec on Y, half that on X. Deliberately barely perceptible.
    points.rotation.y += 0.000028 * dt;
    points.rotation.x += 0.000012 * dt;

    renderer.render(scene, camera);
  }

  function play() {
    if (running) return;
    running = true;
    last = 0;
    rafId = requestAnimationFrame(frame);
  }

  function pause() {
    running = false;
    cancelAnimationFrame(rafId);
  }

  // Off-screen means zero GPU work. This is the whole reason the field is cheap.
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => (entry.isIntersecting ? play() : pause()));
    },
    { threshold: 0.01 }
  );
  observer.observe(container);

  // Tab switched away: browsers throttle rAF anyway, but stop cleanly.
  const onVisibility = () => {
    if (document.hidden) pause();
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    destroy() {
      pause();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.clearTimeout(resizeTimer);
      geometry.dispose();
      material.dispose();
      dot.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      delete container.dataset.three;
    },
  };
}
