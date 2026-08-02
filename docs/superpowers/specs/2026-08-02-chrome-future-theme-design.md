# Chrome-Future ("Web 4.0") Theme — Design Spec

**Date:** 2026-08-02 · **Status:** Approved (intensity: "maximal chaos")

## Goal

Restyle the workout tracker with a retrofuturistic liquid-chrome aesthetic
(SpongeBob SB-129 "everything is chrome" energy) at maximal-chaos intensity:
constant tasteful motion, metallic surfaces, neon glow. Presentation layer
ONLY — no worker, API, data, or test changes; the 43-test suite stays green
untouched.

## Non-negotiable constraints

- Mobile-first at 390px; all touch targets stay ≥ 44px.
- CSS-only animation (no JS animation libraries — battery + simplicity).
- `prefers-reduced-motion: reduce` gets a calm, static fallback.
- Class names are a fixed contract — candidates are drop-in replacements for
  `src/client/styles.css`. Inventory: `shell page login card row btn
  btn-primary btn-danger btn-block muted error-banner list-plain volume-big
  stepper tabbar` plus element styles (`h1 h2 input select button a`), and
  `body::before/::after` are available for backdrop layers.
- Dark-only (light mode retired at this intensity). Text contrast on primary
  reading surfaces ≥ 4.5:1 despite the chrome.
- Fonts: candidates use styled system fonts; the winning theme MAY add one
  self-hosted woff2 display font under `public/` (offline-safe; no external
  font/CDN requests).

## The look (shared brief for all candidates)

Space-void base, drifting starfield + faint scanlines; liquid-chrome metallic
gradient cards with animated sheen sweeps; neon-teal/cyan glows with magenta
holographic highlights; volume numbers in animated holo-gradient; chrome-
beveled buttons that gleam on press; idle-bobbing cards; tab bar as a chrome
dock.

## Selection process (approved)

Three independent full-theme candidates, generated in parallel:
1. **SB-129** — faithful chrome-and-teal retrofuture.
2. **Synthwave holo-grid** — magenta/cyan, gridlines, sunset gradients.
3. **Liquid mercury Y3K** — silver blobs, iridescent oil-slick gradients.

Each is applied locally, all screens screenshotted at 390×844, side-by-sides
sent to Matt. Winner (or a directed mix) lands through the standard review
loop, then commits and pushes to GitHub.

## Testing

`npm run check` green (type/build), `npm test` 43/43 (untouched), visual
verification via phone-viewport screenshots of every screen, reduced-motion
spot check via emulation.
