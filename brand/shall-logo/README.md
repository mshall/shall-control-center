# Shall logo & base theme

Self-contained animated logo component, theme tokens, and a small React demo.

## Files

- `ShallLogo.jsx` — `<ShallLogo />` with inline SVG, inline CSS keyframes, and the desktop pointer-tracking effect.
- `theme.css` — light/dark tokens, system-preference default, explicit `data-theme` override.
- `Timeline.jsx`, `timelineData.js` — task-tree + time-report panel integrated into the demo, with expand/collapse, status colours (text + icon, never colour alone), per-task start/finish/duration/share and a daily report.
- `Demo.jsx`, `main.jsx`, `index.html` — theme-toggle demo showing the full logo, mascot mark and Timeline panel.

## Run the demo

```bash
npm install
npm run dev
```

Or build and preview:

```bash
npm run build
npm run preview
```

## Usage

```jsx
import './theme.css';
import ShallLogo from './ShallLogo.jsx';

<ShallLogo size={240} animated variant="full" />
<ShallLogo size={72} animated={false} variant="mark" />
```

`size` is the rendered width in CSS pixels; height preserves the original viewBox aspect ratio. `variant="mark"` renders only `mascot-s` with the attached mark viewBox `-8 -6 88 76`. The full variant uses `-8 -6 238 76`.

Theme selection:

- No `data-theme` on `<html>` → follows `prefers-color-scheme`.
- `<html data-theme="light">` → light tokens even on a dark OS.
- `<html data-theme="dark">` → dark tokens even on a light OS.

The component reads every logo colour from `--logo-pill-top`, `--logo-pill-bottom`, `--logo-hall`, `--logo-pupil`, `--logo-a-pupil`, and `--logo-eye`. Theme switch fills/strokes cross-fade over 200ms. All animation and transition rules live in `@media (prefers-reduced-motion: no-preference)`; reduced motion shows the complete still logo and disables pointer tracking.

## Motion

- **Intro (~1.4s):** top pill slides from the right, bottom pill from the left with a small overshoot; mascot eyes pop in; `letter-h`, `a-stem`, `a-eye`, `letter-l1`, `letter-l2` draw via normalized `stroke-dashoffset` 90ms apart; `a-pupil` pops in; mascot pupils and `a-pupil` do a quick inward glance.
- **Idle (6s loop):** mascot pupils look left, hold, look right, hold, return; `a-pupil` follows 150ms later; one mascot blink (~150ms) per cycle; a-pupil blinks only (its scale) 200ms after the mascot blink; top pill breathes by 1 unit up/down.
- **Pointer (desktop fine pointer only):** all three pupils track pointer direction within their eye limits; all idle CSS animations pause at the current phase; pointer wrapper offsets are computed against the paused animation translation. Two seconds after the last pointer move, tracking stops and the idle loop resumes from the paused phase.

No JavaScript animation loop is used. JavaScript runs only for pointer tracking and uses CSS animation-play-state for pausing.

## Timeline panel

The demo includes a `<Timeline tasks={...} />` panel below the logo workbench. It mirrors the task-tree and time-report experience used by the workspace:

- **Task tree** tab: expandable/collapsible parent tasks, status badges with text + icon, per-task timeline bars, durations, and Expand all / Collapse all controls.
- **Time report** tab: per-leaf start/finish date/time, duration, share of recorded time, total row and daily report. The sample record covers the logo/theme delivery session.
- The component accepts the same nested task shape (`id`, `title`, `status`, `startedAt`, `finishedAt`, `note`, optional `children`) and calculates totals from timestamps rather than hard-coded duration values.

## Places requiring interpretation / deliberate deviations

1. **Grouping wrappers for pupils.** The attached SVGs have no wrapper around the pupils. I added `<g class="shall-gaze shall-pointer">` groups around the pupil circles so CSS idle/blink animations and JS pointer transforms can compose without overriding each other. Every original element keeps its ID, coordinates, dimensions, radii, path data, stroke width, line caps and viewBox; the visual geometry is unchanged.
2. **`pathLength="1"` on the four draw paths and `a-eye`.** This standard SVG attribute does not change geometry; it normalizes the stroke length so `stroke-dashoffset: 1 → 0` draws each original stroke reliably without guessing path lengths.
3. **Pupil travel is expressed against the original off-centre rest positions.** The original mascot pupils sit 1.5 units right of their eye centres; the a-pupil sits 1.7 units left of the a-eye centre. To satisfy both the eye-white containment limit and the stated centre limits, the animation ranges are:
   - mascot pupils: translateX `-4.3` to `+1.3` from original geometry → pupil centres stay within `2.8` units of the eye centre (`r=5` eye, `r=2.2` pupil).
   - a-pupil: translateX `-1.6` to `+5.0` from original geometry → centre stays within `3.3` units of a-eye centre `150`.
   Pointer tracking uses the same radial limits in both x and y; it does not simply cap translation from the original off-centre pupil positions.
4. **“a-eye blinks ... (scale the a-pupil only)”** is implemented literally: the a-eye circle is not scaled; only `#a-pupil` gets the delayed vertical blink scale.
5. **`a-eye` fill reveal.** Since `a-eye` is also one of the drawn strokes, its white fill is held at `fill-opacity: 0` during the draw and revealed at the end so the bowl does not appear before it is drawn.
6. **Metadata/title omitted.** The attached SVGs carry a C2PA metadata block and a `<title>`. Those are not visual geometry; the inline component omits the metadata and uses `role="img" aria-label="Shall"` as required.
7. **Duplicate IDs when multiple instances are rendered.** The spec requires unchanged element IDs, so two `<ShallLogo />` instances on the same page repeat IDs. All component CSS is scoped by `.shall-logo` classes and each instance's refs are independent, so motion/pointer behavior remains correct in normal browsers, but duplicate IDs are technically invalid HTML. The demo intentionally shows multiple instances. If unique page IDs are required later, the component would need an ID-prefix prop (not added here because the IDs are mandated unchanged).

## Verification evidence

`evidence/browser-report.json` records the headless Chrome checks (theme tokens/fills, animation timing, still/reduced-motion, pointer distances and idle pause/resume). `evidence/timeline-browser-report.json` records the Timeline checks (7 tree nodes, 6 leaf tasks, collapse/expand, time report rows, 19m 15s total, daily report, dark status colours, zero console errors). Screenshots: `evidence/logo-light.png`, `logo-dark.png`, `logo-reduced.png`, `timeline-tree-light.png`, `timeline-report-light.png`, `timeline-report-dark.png`.
