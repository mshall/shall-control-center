// Sample delivery record for the logo/theme task tree shown in the demo.
// Times are ISO timestamps from the recorded working session; all durations in
// the timeline UI are calculated from these start/finish values.
export const DEFAULT_TIMELINE_TASKS = [
  {
    id: 'shall-logo',
    title: 'Shall animated logo & base theme',
    status: 'done',
    note: 'Original SVG geometry reused; light/dark theme tokens, motion and demo delivered.',
    children: [
      {
        id: 'theme-tokens',
        title: 'Theme tokens, system preference & 200ms cross-fade',
        status: 'done',
        startedAt: '2026-12-21T04:38:00.000Z',
        finishedAt: '2026-12-21T04:41:00.000Z',
        note: 'theme.css verified on light, dark and explicit data-theme overrides.',
      },
      {
        id: 'geometry',
        title: 'Exact geometry audit & self-contained component',
        status: 'done',
        startedAt: '2026-12-21T04:41:00.000Z',
        finishedAt: '2026-12-21T04:44:00.000Z',
        note: 'All element IDs and original viewBoxes kept; colour comes from --logo-* tokens.',
      },
      {
        id: 'intro-idle',
        title: 'Intro, idle loop & blinks',
        status: 'done',
        startedAt: '2026-12-21T04:44:00.000Z',
        finishedAt: '2026-12-21T04:48:30.000Z',
        note: '~1.4s intro with overshoot, draws and glance; 6s breathing/gaze/blink loop.',
      },
      {
        id: 'pointer',
        title: 'Pointer tracking, eye limits & idle pause/resume',
        status: 'done',
        startedAt: '2026-12-21T04:48:30.000Z',
        finishedAt: '2026-12-21T04:51:30.000Z',
        note: 'Pupil centres measured within 2.80 (mascot) and 3.30 (a-pupil) units; idle resumes after 2s.',
      },
      {
        id: 'demo',
        title: 'Demo page, motion toggle & responsive layout',
        status: 'done',
        startedAt: '2026-12-21T04:51:30.000Z',
        finishedAt: '2026-12-21T04:54:00.000Z',
        note: 'Full and mark variants, light/dark/system controls and pause/replay control.',
      },
      {
        id: 'verify',
        title: 'Build, reduced-motion & headless Chrome verification',
        status: 'done',
        startedAt: '2026-12-21T04:54:00.000Z',
        finishedAt: '2026-12-21T04:57:15.000Z',
        note: 'Vite build passed; browser checks found zero console errors and expected animation timing.',
      },
    ],
  },
];
