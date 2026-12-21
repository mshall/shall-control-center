import React, { useEffect, useRef } from 'react';

/*
 * ShallLogo — exact attached geometry, inline SVG + CSS only.
 *
 * Motion is entirely CSS keyframes inside prefers-reduced-motion: no-preference.
 * The only JavaScript in this file is the desktop pointer-tracking effect
 * required by the interaction spec.
 */
const LOGO_CSS = `
.shall-logo {
  display: inline-block;
  line-height: 0;
  vertical-align: middle;
}
.shall-logo svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}

/* Every colour is read from theme.css tokens. */
.shall-logo #pill-top { fill: var(--logo-pill-top); }
.shall-logo #pill-bottom { fill: var(--logo-pill-bottom); }
.shall-logo #eye-left,
.shall-logo #eye-right,
.shall-logo #a-eye { fill: var(--logo-eye); }
.shall-logo #pupil-left,
.shall-logo #pupil-right { fill: var(--logo-pupil); }
.shall-logo #a-pupil { fill: var(--logo-a-pupil); stroke: none; }
.shall-logo #hall { fill: none; stroke: var(--logo-hall); }

/* Required transform boxes and explicit transform origins for every animated element. */
.shall-logo #pill-top,
.shall-logo #pill-bottom,
.shall-logo #eyes,
.shall-logo #eye-left,
.shall-logo #eye-right,
.shall-logo #pupil-left,
.shall-logo #pupil-right,
.shall-logo #letter-h,
.shall-logo #a-stem,
.shall-logo #a-eye,
.shall-logo #letter-l1,
.shall-logo #letter-l2,
.shall-logo #a-pupil,
.shall-logo .shall-gaze,
.shall-logo .shall-gaze-mascot,
.shall-logo .shall-gaze-a,
.shall-logo .shall-pointer,
.shall-logo .shall-pointer-mascot,
.shall-logo .shall-pointer-a {
  transform-box: fill-box;
  transform-origin: center;
}

@media (prefers-reduced-motion: no-preference) {
  /* Theme switching cross-fades fills/strokes over 200ms; no animation
     library or JS colour interpolation is involved. */
  .shall-logo svg,
  .shall-logo svg * {
    transition: fill 200ms ease, stroke 200ms ease;
  }

  /* ---- A. Intro, once on mount ---- */
  .shall-logo--animated #pill-top {
    animation-name: shall-pill-top-in, shall-bob;
    animation-duration: 480ms, 6s;
    animation-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1), ease-in-out;
    animation-delay: 0s, 1.4s;
    animation-fill-mode: both, both;
    animation-iteration-count: 1, infinite;
  }
  .shall-logo--animated #pill-bottom {
    animation: shall-pill-bottom-in 480ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }

  .shall-logo--animated #eyes {
    animation: shall-eyes-pop 240ms cubic-bezier(0.2, 1.3, 0.3, 1) 0.38s both;
  }

  /* The mascot eyes and their pupils squash to almost flat together. */
  .shall-logo--animated #eye-left,
  .shall-logo--animated #eye-right,
  .shall-logo--animated #pupil-left,
  .shall-logo--animated #pupil-right {
    animation: shall-blink 6s ease-in-out 1.4s infinite both;
  }

  /* Mascot gaze is on one wrapper so both pupils move together. The separate
     pointer wrapper lets JS track the pointer without replacing CSS animation. */
  .shall-logo--animated .shall-gaze-mascot {
    animation-name: shall-glance-mascot, shall-idle-mascot;
    animation-duration: 160ms, 6s;
    animation-timing-function: ease-in-out, ease-in-out;
    animation-delay: 1.24s, 1.4s;
    animation-fill-mode: both, both;
    animation-iteration-count: 1, infinite;
  }

  /* "hall" draws left-to-right along the original strokes, 90ms apart. */
  .shall-logo--animated #letter-h,
  .shall-logo--animated #a-stem,
  .shall-logo--animated #letter-l1,
  .shall-logo--animated #letter-l2 {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    animation: shall-draw 320ms cubic-bezier(0.3, 0, 0.2, 1) both;
  }
  .shall-logo--animated #letter-h { animation-delay: 0.60s; }
  .shall-logo--animated #a-stem { animation-delay: 0.69s; }
  .shall-logo--animated #a-eye {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    fill-opacity: 0;
    animation: shall-draw-eye 320ms cubic-bezier(0.3, 0, 0.2, 1) 0.78s both;
  }
  .shall-logo--animated #letter-l1 { animation-delay: 0.87s; }
  .shall-logo--animated #letter-l2 { animation-delay: 0.96s; }

  /* A-pupil pops last, then both sides glance at each other once.
     Its idle gaze starts 150ms after the mascot; its blink starts 200ms after
     the mascot blink (both clocks are aligned to absolute time). */
  .shall-logo--animated #a-pupil {
    animation-name: shall-apupil-pop, shall-blink;
    animation-duration: 220ms, 6s;
    animation-timing-function: cubic-bezier(0.2, 1.35, 0.3, 1), ease-in-out;
    animation-delay: 1.08s, 1.6s;
    animation-fill-mode: both, both;
    animation-iteration-count: 1, infinite;
  }
  .shall-logo--animated .shall-gaze-a {
    animation-name: shall-glance-a, shall-idle-a;
    animation-duration: 160ms, 6s;
    animation-timing-function: ease-in-out, ease-in-out;
    animation-delay: 1.24s, 1.55s;
    animation-fill-mode: both, both;
    animation-iteration-count: 1, infinite;
  }

  /* Pointer tracking: pause every gaze/idle CSS animation at its current phase.
     The pointer wrapper receives the remaining offset computed by JS. */
  .shall-logo--animated svg.shall-logo--tracking .shall-gaze {
    animation-play-state: paused;
  }
}

@keyframes shall-pill-top-in {
  0% { transform: translate(82px, -2px); opacity: 0; }
  55% { transform: translate(-2.5px, 0px); opacity: 1; }
  78% { transform: translate(1.2px, 0px); opacity: 1; }
  100% { transform: translate(0px, 0px); opacity: 1; }
}
@keyframes shall-pill-bottom-in {
  0% { transform: translate(-80px, 2px); opacity: 0; }
  55% { transform: translate(2.5px, 0px); opacity: 1; }
  78% { transform: translate(-1.2px, 0px); opacity: 1; }
  100% { transform: translate(0px, 0px); opacity: 1; }
}
@keyframes shall-eyes-pop {
  0% { scale: 0 0; opacity: 0; }
  65% { scale: 1.12 1.12; opacity: 1; }
  100% { scale: 1 1; opacity: 1; }
}
@keyframes shall-apupil-pop {
  0% { scale: 0 0; opacity: 0; }
  65% { scale: 1.12 1.12; opacity: 1; }
  100% { scale: 1 1; opacity: 1; }
}
@keyframes shall-bob {
  0%, 100% { translate: 0px 0px; }
  50% { translate: 0px -1px; }
}
@keyframes shall-draw {
  0% { stroke-dashoffset: 1; }
  100% { stroke-dashoffset: 0; }
}
@keyframes shall-draw-eye {
  0% { stroke-dashoffset: 1; fill-opacity: 0; }
  84% { fill-opacity: 0; }
  100% { stroke-dashoffset: 0; fill-opacity: 1; }
}
@keyframes shall-glance-mascot {
  0%, 100% { transform: translateX(0px); }
  45% { transform: translateX(1.3px); }
}
@keyframes shall-glance-a {
  0%, 100% { transform: translateX(0px); }
  45% { transform: translateX(-1.6px); }
}
@keyframes shall-idle-mascot {
  0%, 100% { transform: translateX(0px); }
  8%, 28% { transform: translateX(-4.3px); }
  36%, 56% { transform: translateX(1.3px); }
  64% { transform: translateX(0px); }
}
@keyframes shall-idle-a {
  0%, 100% { transform: translateX(0px); }
  8%, 28% { transform: translateX(-1.6px); }
  36%, 56% { transform: translateX(5px); }
  64% { transform: translateX(0px); }
}
@keyframes shall-blink {
  0%, 68%, 100% { scale: 1 1; }
  69.2% { scale: 1 0.08; }
  70.5% { scale: 1 1; }
}
`;

function unitVector(dx, dy) {
  const length = Math.hypot(dx, dy);
  if (length < 0.0001) return { x: 0, y: 0 };
  return { x: dx / length, y: dy / length };
}

function readTranslation(element) {
  if (!element) return { x: 0, y: 0 };
  const value = getComputedStyle(element).transform;
  if (!value || value === 'none') return { x: 0, y: 0 };
  try {
    const matrix = new DOMMatrixReadOnly(value);
    return { x: matrix.m41, y: matrix.m42 };
  } catch {
    return { x: 0, y: 0 };
  }
}

export default function ShallLogo({ size = 240, animated = true, variant = 'full' }) {
  const isMark = variant === 'mark';
  const svgRef = useRef(null);
  const numericSize = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 240;
  const viewBox = isMark ? '-8 -6 88 76' : '-8 -6 238 76';
  const viewBoxWidth = isMark ? 88 : 238;
  const height = (numericSize * 76) / viewBoxWidth;

  useEffect(() => {
    if (!animated || typeof window === 'undefined') return undefined;
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!finePointer.matches || reducedMotion.matches) return undefined;

    const svg = svgRef.current;
    if (!svg) return undefined;
    const gazeMascot = svg.querySelector('.shall-gaze-mascot');
    const gazeA = svg.querySelector('.shall-gaze-a');
    const pointerMascot = svg.querySelector('.shall-pointer-mascot');
    const pointerA = svg.querySelector('.shall-pointer-a');
    if (!gazeMascot || !pointerMascot) return undefined;

    let resumeTimer = null;
    const clearTracking = () => {
      svg.classList.remove('shall-logo--tracking');
      pointerMascot.style.transform = '';
      if (pointerA) pointerA.style.transform = '';
      resumeTimer = null;
    };

    const trackPointer = (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      svg.classList.add('shall-logo--tracking');
      const x = -8 + ((event.clientX - rect.left) / rect.width) * viewBoxWidth;
      const y = -6 + ((event.clientY - rect.top) / rect.height) * 76;

      // Mascot eyes: centres at (47,17) and (60,17); the original pupils are
      // both offset +1.5 in x. A radius-2.2 pupil inside a radius-5 eye may
      // move its centre at most 2.8 units from the eye centre.
      const directionMascot = unitVector(x - 53.5, y - 17);
      const pausedMascot = readTranslation(gazeMascot);
      const mascotX = -1.5 + 2.8 * directionMascot.x - pausedMascot.x;
      const mascotY = 2.8 * directionMascot.y - pausedMascot.y;
      pointerMascot.style.transform = `translate(${mascotX.toFixed(3)}px, ${mascotY.toFixed(3)}px)`;

      // The a-eye centre is (150,38); its original pupil is offset -1.7 in x.
      // The requested limit is 3.3 units from that centre in any direction.
      if (!isMark && gazeA && pointerA) {
        const directionA = unitVector(x - 150, y - 38);
        const pausedA = readTranslation(gazeA);
        const aX = 1.7 + 3.3 * directionA.x - pausedA.x;
        const aY = 3.3 * directionA.y - pausedA.y;
        pointerA.style.transform = `translate(${aX.toFixed(3)}px, ${aY.toFixed(3)}px)`;
      }

      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = window.setTimeout(clearTracking, 2000);
    };

    window.addEventListener('pointermove', trackPointer, { passive: true });
    return () => {
      window.removeEventListener('pointermove', trackPointer);
      if (resumeTimer) clearTimeout(resumeTimer);
      svg.classList.remove('shall-logo--tracking');
      pointerMascot.style.transform = '';
      if (pointerA) pointerA.style.transform = '';
    };
  }, [animated, isMark]);

  return (
    <span
      className={`shall-logo${animated ? ' shall-logo--animated' : ''}`}
      style={{ width: `${numericSize}px` }}
    >
      <style>{LOGO_CSS}</style>
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={viewBox}
        width={numericSize}
        height={height}
        role="img"
        aria-label="Shall"
        focusable="false"
      >
        <g id="mascot-s">
          <rect id="pill-top" x="20" y="6" width="48" height="22" rx="11" />
          <rect id="pill-bottom" x="4" y="36" width="48" height="22" rx="11" />
          <g id="eyes">
            <circle id="eye-left" cx="47" cy="17" r="5" />
            <circle id="eye-right" cx="60" cy="17" r="5" />
            <g className="shall-gaze shall-gaze-mascot">
              <g className="shall-pointer shall-pointer-mascot">
                <circle id="pupil-left" cx="48.5" cy="17" r="2.2" />
                <circle id="pupil-right" cx="61.5" cy="17" r="2.2" />
              </g>
            </g>
          </g>
        </g>
        {!isMark && (
          <g id="hall" strokeWidth="14" strokeLinecap="round">
            <path id="letter-h" pathLength="1" d="M87 13V51M87 38a13 13 0 0 1 26 0V51" />
            <g id="letter-a">
              <path id="a-stem" pathLength="1" d="M163 25V51" />
              <circle id="a-eye" pathLength="1" cx="150" cy="38" r="13" />
              <g className="shall-gaze shall-gaze-a">
                <g className="shall-pointer shall-pointer-a">
                  <circle id="a-pupil" cx="148.3" cy="38" r="2.7" />
                </g>
              </g>
            </g>
            <path id="letter-l1" pathLength="1" d="M187 13V51" />
            <path id="letter-l2" pathLength="1" d="M211 13V51" />
          </g>
        )}
      </svg>
    </span>
  );
}
