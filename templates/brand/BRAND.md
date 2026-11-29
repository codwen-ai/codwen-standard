# <Project> — brand book

> Version **0.1.0** · owner <owner> · source of truth: `brand.json`, `brand/tokens/*.tokens.json`,
> `brand/logo/` (the masters), `brand/motion/`. Generated outputs live in `brand/dist/`
> (`node brand/scripts/build.mjs`; CI runs `--check`). Never hard-code a brand value in app code.
>
> **Keep every heading below.** They are what the Codwen Standard's `brand.identity` facet looks for,
> and what a designer, a printer and an agent each read. Delete a section only with a reason.

## Platform

- **Purpose:** <why this exists, one sentence>.
- **Positioning:** for <who>, <name> is <what it is> — unlike <the alternative>, <the difference>.
- **Meaning of the mark:** <one sentence: what the shape says>.
- **Personality — this, not that:**

  | This   | Not that                             |
  | ------ | ------------------------------------ |
  | <attr> | <the failure mode of that attribute> |
  | <attr> | <…>                                  |
  | <attr> | <…>                                  |

## Voice & tone

Principles: <3–5 rules>. Tone per context, with an example each: docs, errors, marketing, billing,
incidents. Every shipped locale gets its own example.

## Naming

- **<Name>** is the product: <casing rule, including at the start of a sentence>. Never: <the
  forbidden forms>.
- Lowercase `<name>` only in technical identifiers: hostname, package name, command.
- Products: <the canonical product names>.
- **Internal-only (never rename):** <package scope, env prefix, CLI binary, schema names>.
- **Operating company (legal texts):** <entity> — single source: <path to the legal-entity module>.

## Logo system

Files: the symbol per optical size and theme, the wordmark, horizontal + stacked lockups, mono,
inverse, `construction.svg`. **Construction:** keyline grid, one stroke unit, the parts and what each
means. **Optical cuts:** master / small / micro / pixel, with the numbers. Single source: <path>.

**Wordmark:** lettering, not typing. <mark height vs x-height, the gap, the tracking>.

### Clear space & minimum sizes

Clear space = <a part of the mark>, on every side. Minimum: symbol <n> px / <n> mm print; lockup
<n> px.

### Misuse

Do not: <8–12 don'ts>. Include, explicitly: **co-branding** without a written lockup rule, and
**AI-regenerating** the mark (image models redraw it wrong).

### Logo placement — which form, which size

Machine-readable: `brand.json` → `placements.rows`.

| Placement   | Form   | Minimum    | Clear space   |
| ----------- | ------ | ---------- | ------------- |
| <placement> | <form> | <px or mm> | <clear space> |

**Below the minimum you step down the form; you never scale a small cut up.**

## Iconography

- **Grid:** <n × n units>, live area <n>, padding <n>.
- **Stroke:** <n units> at <size> px, <caps>, <joins>. Filled glyphs only where a stroke would close up.
- **Corners:** outer radius <n>, inner radius <n> — one value, everywhere.
- **Alignment:** by the live area, not the bounding box.
- **Colour:** `currentColor` only; status colour is always paired with the shape.
- **Size steps:** <the steps>.
- **Base set vs custom:** <which base set, and the rule that a custom icon uses the same metrics>.

## Imagery

- **Screens over scenes:** <the rule>.
- **Illustration:** <style, and how it relates to the mark>.
- **Texture:** <none / the rule>.
- **Diagrams:** <the rule>.
- **Banned outright:** the neural-network brain, the glowing node graph, the robot face, the
  purple-blue gradient orb, the sparkle four-point star, the "AI" chip glyph.

## Colour

Authored in OKLCH, with an sRGB hex fallback. Table of token → OKLCH → hex → role. Semantic roles
for status. **Errors are never a colour alone**: the danger colour + an icon + text.

### UI chassis

The accent ramp, the neutrals and every semantic pair come from **one** generator; list each surface
it writes into, and the drift test that fails on a hand edit. Contrast proof: <the pairs file> and
<the test>.

## Typography

| Role | Family   | Licence   | Files  | Coverage verified |
| ---- | -------- | --------- | ------ | ----------------- |
| UI   | <family> | <licence> | <path> | <date>            |

Scale: <the steps>; headings <weight and tracking>; body <weight>.
Machine truth: `tokens/typography.tokens.json` → `dist/css/typography.css`.

## Motion

| State         | Meaning | Spec               |
| ------------- | ------- | ------------------ |
| intro         | <…>     | <duration, easing> |
| thinking      | <…>     | <…>                |
| success       | <…>     | <…>                |
| error         | <…>     | <…>                |
| hover / press | <…>     | <…>                |
| morph         | <…>     | <…>                |

Reduced motion: <what every state becomes>. The static mark equals the final frame of every state.
Machine truth: `tokens/motion.tokens.json` → `dist/css/motion.css`.

## App icons

The export set per platform (see the brand-system skill's `platform-icons.md` for the exact numbers):
Windows ICO + tiles + tray, web favicon set + PWA 192/512/maskable, Android adaptive
fg/bg/monochrome + splash, iOS 1024 (+ dark/tinted appearances), social OG + banners.

## UI states

The state set every primitive ships, in light / dark / high-contrast, with a reduced-motion row:
default · hover · focus-visible · active · selected · disabled · loading · empty · error · success.
Rules: focus-visible is never removed; disabled sets `aria-disabled`; loading sets `aria-busy`.

## Templates

| Template        | Source   | Output   |
| --------------- | -------- | -------- |
| OG / banners    | <source> | <output> |
| Social avatar   | <source> | <output> |
| Email signature | <source> | <output> |
| Slides          | <source> | <output> |
| README header   | <source> | <output> |
| Changelog card  | <source> | <output> |
| Status page     | <source> | <output> |

Every template reads tokens; none hard-codes a hex.

## Roll-out — every surface, and the reason for each skip

| Surface   | What it takes | Generated by |
| --------- | ------------- | ------------ |
| <surface> | <artifacts>   | <script>     |

Anything not covered by the sync map needs a line here saying why.

## Trademark & usage policy

**The mark belongs to <entity>.** <Registration status.>

- **You may**, without asking: <…>.
- **You may not**: recolour, redraw, rotate, animate or re-typeset the mark; use it as your own
  product's icon; imply endorsement; register it or a confusingly similar mark.
- **Naming a fork or a client**: "<name>-compatible" in plain text, never as a product name.
- **The mark's colours are fixed**; a UI accent preset is a product setting, not a colour change.

## Governance

- SemVer in `brand.json`: major = mark or primary colour change, minor = new asset/token, patch = fix.
- The reusable part (`logo/` masters, `tokens/*.tokens.json`, `contrast-pairs.json`, templates) is
  **committed**; everything heavy is generated into the gitignored `dist/`.
- CI gates: <the drift gate>, <the contrast gate>, <the glyph gate>, <the pixel QA>.

## Changelog

- **0.1.0** · <what this first version establishes>.
