import React, { useEffect, useState } from 'react';
import ShallLogo from './ShallLogo.jsx';
import Timeline from './Timeline.jsx';
import { DEFAULT_TIMELINE_TASKS } from './timelineData.js';

const styles = `
.shall-demo {
  min-height: 100vh;
  padding: 34px clamp(18px, 5vw, 64px) 60px;
  background: var(--bg);
  color: var(--text);
}
.shall-demo * { box-sizing: border-box; }
.shall-demo__nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  max-width: 1120px;
  margin: 0 auto 42px;
}
.shall-demo__wordmark {
  display: flex;
  align-items: center;
  gap: 9px;
  font-weight: 800;
  font-size: 20px;
  letter-spacing: -0.04em;
}
.shall-demo__wordmark span:last-child {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 550;
  letter-spacing: 0.02em;
  margin-left: 4px;
}
.shall-demo__controls {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.shall-demo button {
  font: inherit;
  cursor: pointer;
}
.shall-demo__toggle {
  display: inline-flex;
  padding: 3px;
  gap: 3px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.shall-demo__toggle button {
  border: 0;
  border-radius: 9px;
  padding: 7px 12px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 650;
}
.shall-demo__toggle button[aria-pressed="true"] {
  background: var(--primary);
  color: var(--on-primary);
}
.shall-demo__still {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: transparent;
  color: var(--text-muted);
  padding: 8px 11px;
  font-size: 12px;
  font-weight: 600;
}
.shall-demo__still[aria-pressed="true"] {
  color: var(--text);
  border-color: var(--primary);
}
.shall-demo__hero {
  max-width: 1120px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(250px, 0.95fr);
  gap: 42px;
  align-items: center;
}
.shall-demo__eyebrow {
  color: var(--primary);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  margin: 0 0 12px;
}
.shall-demo h1 {
  font-size: clamp(37px, 6vw, 68px);
  line-height: 0.99;
  letter-spacing: -0.065em;
  margin: 0 0 17px;
  font-weight: 790;
}
.shall-demo h1 em {
  color: var(--primary);
  font-style: normal;
}
.shall-demo__lede {
  font-size: 16px;
  line-height: 1.55;
  color: var(--text-muted);
  max-width: 46ch;
  margin: 0 0 24px;
}
.shall-demo__logo-stage {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 30px;
  min-height: 290px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  padding: 32px 22px;
  position: relative;
  overflow: hidden;
}
.shall-demo__logo-stage::before {
  content: "";
  position: absolute;
  width: 260px;
  height: 260px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  filter: blur(4px);
  transform: translate(100px, -105px);
}
.shall-demo__logo-stage > * { position: relative; }
.shall-demo__stage-caption {
  color: var(--text-muted);
  font-size: 11px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  font-weight: 700;
}
.shall-demo__cards {
  max-width: 1120px;
  margin: 26px auto 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.shall-demo__card {
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--surface);
  padding: 17px 18px;
  min-height: 146px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
}
.shall-demo__card-label {
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.11em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.shall-demo__card-value {
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
}
.shall-demo__swatches {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.shall-demo__swatch {
  width: 29px;
  height: 29px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--text) 16%, transparent);
}
.shall-demo__meta {
  max-width: 1120px;
  margin: 22px auto 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.55;
}
.shall-demo__meta code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.92em;
  color: var(--text);
}
@media (max-width: 760px) {
  .shall-demo__hero { grid-template-columns: 1fr; gap: 24px; }
  .shall-demo__cards { grid-template-columns: 1fr; }
  .shall-demo__nav { align-items: flex-start; flex-direction: column; margin-bottom: 28px; }
  .shall-demo__controls { justify-content: flex-start; }
  .shall-demo__logo-stage { min-height: 220px; }
}
`;

export default function Demo() {
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const [animated, setAnimated] = useState(true);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#1A0D07' : '#FFF8F3');
  }, [theme]);

  return (
    <div className="shall-demo">
      <style>{styles}</style>
      <nav className="shall-demo__nav" aria-label="Demo controls">
        <div className="shall-demo__wordmark">
          <span>Shall</span>
          <span>Logo &amp; Base Theme</span>
        </div>
        <div className="shall-demo__controls">
          <button
            className="shall-demo__still"
            type="button"
            aria-pressed={!animated}
            onClick={() => setAnimated((value) => !value)}
          >
            {animated ? 'Pause motion' : 'Replay intro'}
          </button>
          <div className="shall-demo__toggle" role="group" aria-label="Theme">
            <button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
              Light
            </button>
            <button type="button" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
              Dark
            </button>
          </div>
          <button
            className="shall-demo__still"
            type="button"
            onClick={() => setTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')}
          >
            System
          </button>
        </div>
      </nav>

      <main>
        <section className="shall-demo__hero" aria-labelledby="shall-title">
          <div>
            <p className="shall-demo__eyebrow">Software &amp; mobile games</p>
            <h1 id="shall-title">
              Small studio.
              <br />
              <em>Serious play.</em>
            </h1>
            <p className="shall-demo__lede">
              A warm, playful identity for the people who make software and mobile games under the name Shall.
              Two offset pills become an S, the letters say hello, and the bowl of the “a” keeps an eye on things.
            </p>
            <div className="shall-demo__swatches" aria-label="Brand swatches">
              {['--primary', '--accent', '--surface', '--text', '--text-muted', '--border'].map((token) => (
                <span
                  key={token}
                  className="shall-demo__swatch"
                  style={{ background: `var(${token})` }}
                  title={token}
                />
              ))}
            </div>
          </div>
          <div className="shall-demo__logo-stage">
            <ShallLogo size={250} animated={animated} variant="full" />
            <div className="shall-demo__stage-caption">Animated logo · {theme} theme</div>
          </div>
        </section>

        <section className="shall-demo__cards" aria-label="Logo variants and tokens">
          <article className="shall-demo__card">
            <span className="shall-demo__card-label">Mascot mark</span>
            <ShallLogo size={72} animated={animated} variant="mark" />
            <span className="shall-demo__card-value">Two pills. One letter S.</span>
          </article>
          <article className="shall-demo__card">
            <span className="shall-demo__card-label">Full logo</span>
            <ShallLogo size={190} animated={animated} variant="full" />
            <span className="shall-demo__card-value">The hall wordmark, drawn left to right.</span>
          </article>
          <article className="shall-demo__card">
            <span className="shall-demo__card-label">Theme tokens</span>
            <div className="shall-demo__swatches" aria-label="Theme token swatches">
              {['--logo-pill-top', '--logo-pill-bottom', '--logo-hall', '--logo-pupil', '--logo-a-pupil', '--logo-eye'].map((token) => (
                <span
                  key={token}
                  className="shall-demo__swatch"
                  style={{ background: `var(${token})` }}
                  title={token}
                />
              ))}
            </div>
            <span className="shall-demo__card-value">All logo colour comes from --logo-* variables.</span>
          </article>
        </section>

        <p className="shall-demo__meta">
          <code>&lt;ShallLogo size={240} animated variant="full" | "mark" /&gt;</code>
          {' · '}Default theme follows the OS; Light / Dark override <code>data-theme</code>.
          {' '}With <code>prefers-reduced-motion: reduce</code> the logo is complete and still.
          {' '}Move the mouse over the page to make all three pupils watch it; idle resumes 2s after the pointer stops.
        </p>

        <Timeline tasks={DEFAULT_TIMELINE_TASKS} />
      </main>
    </div>
  );
}
