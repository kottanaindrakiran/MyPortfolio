/**
 * backgroundScene.js
 *
 * The page's single WebGL layer: one renderer, one canvas, one context.
 *
 * It replaces the old contact-only scene. Rather than mounting a canvas inside
 * the contact section, a fixed full-viewport canvas sits behind all content and
 * carries two things:
 *
 *   - `dust`   three depth layers of drifting particles that parallax against
 *              scroll, faded in once ABOUT is in view and never visible over
 *              the hero
 *   - `shell`  the original contact particle field, which fades up as the end
 *              of the page approaches so contact keeps its moment
 *
 * Both live in the same scene so there is exactly one WebGL context. A second
 * context on a page like this is a real crash risk on mobile Safari, which caps
 * live contexts aggressively and discards the oldest.
 *
 * The caller is responsible for not invoking this on mobile or under
 * prefers-reduced-motion — see the note in main.js about why mobile is excluded.
 */

import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  BufferGeometry,
  BufferAttribute,
  PointsMaterial,
  Points,
  Group,
  CanvasTexture,
} from 'three';

/**
 * Three depth bands.
 *
 * Tuned to read as fine dust rather than out-of-focus circles: the points are
 * roughly a third of their previous size with the count raised to compensate,
 * so the field has the same presence but a much finer grain.
 *
 * `drift` is the parallax differential. The spread between bands is now 1.0 /
 * 0.42 / 0.12 rather than 1.0 / 0.55 / 0.25, and the depth ranges are pushed
 * much further apart — a near band close to the camera against a far band that
 * barely moves is what actually reads as dimension when you scroll.
 */
const LAYERS = [
  { count: 420, spread: 80, depth: [-25, 18], size: 0.30, drift: 1.0, opacity: 0.42 },
  { count: 460, spread: 150, depth: [-150, -60], size: 0.24, drift: 0.42, opacity: 0.30 },
  { count: 380, spread: 260, depth: [-330, -190], size: 0.20, drift: 0.12, opacity: 0.20 },
];

const SHELL_COUNT = 520;
const SHELL_RADIUS = 30;

/**
 * The brief allows up to 1.5. This layer is faint dust at =<0.3 opacity, where
 * the extra sample density buys nothing visible but costs 2.25x the fill — and
 * fill rate is what this layer spends its budget on. 1.0 it is.
 */
const MAX_DPR = 1;

/** How hard the scroll-linked camera push eases toward its target. */
const SCROLL_EASE = 0.06;

/**
 * Sprite for a single mote.
 *
 * The previous falloff reached zero only at the very edge, which at these point
 * sizes made every particle a soft blurred disc. This one holds a solid core to
 * 22% and is fully transparent by 62%, so the mote has an actual edge and reads
 * as a speck of dust. The outer third of the texture is empty on purpose — it
 * is the antialiasing margin, not part of the shape.
 */
function makeDotTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.96)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.42)');
  grad.addColorStop(0.62, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return new CanvasTexture(c);
}

export function initBackgroundScene() {
  const host = document.getElementById('bg-canvas');
  if (!host) return null;

  const renderer = new WebGLRenderer({
    alpha: true,
    antialias: false,
    powerPreference: 'low-power',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(58, 1, 0.1, 600);
  camera.position.z = 60;

  const dot = makeDotTexture();
  const disposables = [];

  /* ------------------------------------------------------------- dust */

  const dust = new Group();
  const bands = [];

  /**
   * Each band is emitted as two Points objects at different sizes.
   *
   * PointsMaterial has one `size` for the whole object — per-particle size needs
   * a custom shader, which is not worth a ShaderMaterial here. Splitting the
   * band in two gets the same "not every mote is identical" read for the cost of
   * one extra draw call per band (six total, which is nothing).
   *
   * Brightness DOES vary per particle, via a colour attribute — that is free,
   * and it is what stops the field looking like a regular stipple.
   */
  const SUB = [
    { sizeMul: 1, share: 0.62 },
    { sizeMul: 1.85, share: 0.38 },
  ];

  for (const spec of LAYERS) {
    for (const sub of SUB) {
      const count = Math.round(spec.count * sub.share);
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);

      for (let i = 0; i < count; i += 1) {
        positions[i * 3] = (Math.random() - 0.5) * spec.spread * 2;
        positions[i * 3 + 1] = (Math.random() - 0.5) * spec.spread;
        positions[i * 3 + 2] = spec.depth[0] + Math.random() * (spec.depth[1] - spec.depth[0]);

        // 0.45..1.0 of the base brightness, biased dim so the bright motes read
        // as highlights rather than the whole field being uniformly lit.
        const b = 0.45 + Math.pow(Math.random(), 1.7) * 0.55;
        colors[i * 3] = b;
        colors[i * 3 + 1] = b;
        colors[i * 3 + 2] = b;
      }

      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('color', new BufferAttribute(colors, 3));

      const material = new PointsMaterial({
        color: 0xf5f5f5,
        map: dot,
        alphaMap: dot,
        vertexColors: true,
        size: spec.size * sub.sizeMul,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });

      const points = new Points(geometry, material);
      dust.add(points);
      bands.push({ points, material, spec });
      disposables.push(geometry, material);
    }
  }
  scene.add(dust);

  /* ------------------------------------------------------------ shell */

  /* The contact field. Same treatment as the dust: many more, much smaller,
     with per-particle brightness. At size 1.5 these were the blobs. */
  const shellPositions = new Float32Array(SHELL_COUNT * 3);
  const shellColors = new Float32Array(SHELL_COUNT * 3);
  for (let i = 0; i < SHELL_COUNT; i += 1) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = SHELL_RADIUS * (0.5 + Math.random() * 0.5);
    shellPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    shellPositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.75;
    shellPositions[i * 3 + 2] = r * Math.cos(phi);

    const b = 0.4 + Math.pow(Math.random(), 1.8) * 0.6;
    shellColors[i * 3] = b;
    shellColors[i * 3 + 1] = b;
    shellColors[i * 3 + 2] = b;
  }
  const shellGeo = new BufferGeometry();
  shellGeo.setAttribute('position', new BufferAttribute(shellPositions, 3));
  shellGeo.setAttribute('color', new BufferAttribute(shellColors, 3));
  const shellMat = new PointsMaterial({
    color: 0xf5f5f5,
    map: dot,
    alphaMap: dot,
    vertexColors: true,
    size: 0.42,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const shell = new Points(shellGeo, shellMat);
  shell.position.z = -10;
  scene.add(shell);
  disposables.push(shellGeo, shellMat);

  host.appendChild(renderer.domElement);
  host.dataset.three = 'true';

  /* ---------------------------------------------------------- sizing */

  let resizeTimer = 0;
  let heroEnd = 0;

  function measure() {
    const hero = document.getElementById('hero');
    heroEnd = hero ? hero.offsetTop + hero.offsetHeight : window.innerHeight;
  }

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
    renderer.setSize(w, h, false);
    measure();
  }

  function onResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 150);
  }

  resize();
  window.addEventListener('resize', onResize, { passive: true });

  /* ------------------------------------------------------------ loop */

  let rafId = 0;
  let running = false;
  let last = 0;
  let easedScroll = 0;
  let visible = 0; // 0..1, drives the whole layer's opacity
  let wasHidden = false;

  function frame(now) {
    if (!running) return;
    rafId = requestAnimationFrame(frame);

    const dt = last ? Math.min(now - last, 100) : 16;
    last = now;

    const y = window.scrollY;
    const vh = window.innerHeight;

    /* Fade in over one viewport once the hero has handed off. `heroEnd` is the
       bottom of the hero, so nothing is ever drawn behind the frame sequence. */
    const target = Math.max(0, Math.min(1, (y - (heroEnd - vh * 0.35)) / (vh * 0.6)));
    visible += (target - visible) * 0.08;

    /* Nothing to draw while the hero owns the screen. Without this the layer
       still cleared and drew a full viewport every frame at opacity 0 for the
       whole 1.75-viewport hero — pure fill-rate waste behind an opaque canvas.
       One cleared frame on the way down so nothing is left on screen. */
    if (visible < 0.004) {
      if (!wasHidden) {
        renderer.clear();
        wasHidden = true;
      }
      return;
    }
    wasHidden = false;

    /* Scroll-linked depth. The camera eases toward a scroll-derived position so
       the layers separate as you move, rather than sitting in an idle loop. */
    const progress = y / Math.max(1, document.documentElement.scrollHeight - vh);
    easedScroll += (progress - easedScroll) * SCROLL_EASE;

    camera.position.z = 60 - easedScroll * 30;
    camera.position.y = easedScroll * 16;

    /* The travel multiplier is the parallax. 150 * drift means the near band
       moves ~150 units across the page while the far band moves ~18 — that
       ratio is what the eye reads as depth. */
    bands.forEach(({ points, material, spec }, i) => {
      points.rotation.z += 0.000004 * dt * spec.drift;
      points.position.y = -easedScroll * 150 * spec.drift;
      points.position.x = Math.sin(easedScroll * 3.1 + i) * 10 * spec.drift;
      material.opacity = spec.opacity * visible;
    });

    // Shell arrives with the end of the page.
    const shellIn = Math.max(0, Math.min(1, (easedScroll - 0.62) / 0.22));
    shellMat.opacity = 0.42 * shellIn * visible;
    shell.rotation.y += 0.000025 * dt;
    shell.rotation.x += 0.00001 * dt;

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

  /* The canvas is fixed and full-viewport, so it is always "intersecting".
     Observe #main instead — that is what actually leaves the viewport, and it
     is the honest signal for whether there is anything to draw behind. */
  const observer = new IntersectionObserver(
    (entries) => entries.forEach((e) => (e.isIntersecting ? play() : pause())),
    { threshold: 0 }
  );
  const main = document.getElementById('main');
  if (main) observer.observe(main);
  else play();

  const onVisibility = () => (document.hidden ? pause() : play());
  document.addEventListener('visibilitychange', onVisibility);

  return {
    destroy() {
      pause();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.clearTimeout(resizeTimer);
      disposables.forEach((d) => d.dispose());
      dot.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      delete host.dataset.three;
    },
  };
}
