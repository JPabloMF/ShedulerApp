# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```sh
npm install
npm run dev      # Vite dev server
npm run build    # tsc --noEmit type-check, then vite build -> dist/
npm run preview  # serve the production build
```

There is no test suite and no linter configured. `npm run build` (which runs `tsc` first) is the only verification gate — run it after non-trivial changes.

## Architecture

Single-page React 18 + TypeScript + Vite app. Essentially all application code lives in `src/App.tsx` (~760 lines); `src/main.tsx` only mounts it and `src/index.css` holds the handful of global rules (dark `body` background, font stacks, `sheetUp`/`fadeIn` keyframes, scrollbar/date-picker tweaks).

Key structural facts worth knowing before editing:

- **One state object, one effect.** All data is a single `Store = { errands, history }` in `useState`, hydrated by `loadStore()` and written back wholesale to `localStorage` under the key `errands_v2` by one `useEffect`. There is no router, no context, no state library, and no backend. Bumping the schema means bumping that key and extending `normalize()`.
- **Dates are `YYYY-MM-DD` strings, never `Date` objects, in state.** Helpers (`iso`, `todayStr`, `addDays`, `addMonths`, `addUnit`, `daysUntil`) parse with the `str + 'T00:00:00'` suffix so arithmetic stays local-timezone and midnight-anchored. Keep that convention — passing a bare `new Date(str)` would silently shift by the UTC offset.
- **`colorSpanDays` (default 45) is the single tuning knob for urgency.** `hueFor()` maps days-until-due onto a hue from red (8°) at/past due to green (142°) at `span` days out, and `accentFor`/`cardBgFor`/`chipBgFor`/`chipTextFor` derive every card color from it. The Soon/Upcoming/Far-off filter buckets in `timeBucket()` are also fractions of `span` (`span/5`, `span/2`), so the chips stay aligned with the color scale automatically.
- **Recurrence is resolved at completion time, not stored as a series.** `markDone()` appends a `HistoryEntry` and then either advances a recurring errand's `date` by `repeatN`/`repeatUnit` (looping until the next date is not in the past) or removes a one-time errand from the active list. `restore()` only makes sense for one-time entries.
- **Styling is inline `CSSProperties`, not CSS classes.** Style builders (`sevStyle`, `tabBtn`, `sevBtn`, `unitBtn`, `chipStyleFor`, `labelStyle`) sit just above the JSX and encode the dark palette literally (`#0e1116` background, `#e7eaef` text, `#2a323d` borders). Match that pattern rather than introducing a CSS framework; the design intent is a 480px-max-width mobile-style column.

`App` accepts `colorSpanDays` and `showNotes` props, but `main.tsx` renders it with defaults — the props exist for embedding/tuning.

## Deployment

`.github/workflows/deploy.yml` builds and publishes to GitHub Pages on every push to `main`. `vite.config.ts` sets `base: '/ShedulerApp/'` to match the repo name (`github.com/JPabloMF/ShedulerApp` — note the single `c`); changing the repo name requires changing `base` or the deployed asset URLs break. `dist/` is gitignored — the workflow runs `npm ci && npm run build` and uploads the `dist/` it generates in the runner, so build output never needs to be committed. This requires the repo's Pages source to stay set to "GitHub Actions" rather than "deploy from a branch."

## Design handoff

`Event scheduling application-handoff/` holds the original Claude Design (claude.ai/design) HTML prototype this app was built from. It is gitignored, so it may be absent in fresh clones. When it is present, `.../project/Errand Scheduler.dc.html` is the authority for visual details — the prototype's HTML/CSS spells out exact dimensions and colors, and the goal is to match its visual output, not its internal structure.
