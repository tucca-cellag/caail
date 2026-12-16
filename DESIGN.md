# CAAIL Design System

This document defines the visual language for the CAAIL documentation site (the Astro Starlight app under `site/`). The root Markdown files remain the canonical, GitHub-readable source of truth; the site is a generated navigation layer. Tokens are authored in OKLch in `site/src/styles/tokens.css`, with the exceptions §2 names; Starlight chrome is mapped in `site/src/styles/starlight-overrides.css`.

## 1. Brand foundation

CAAIL is a project of the **Tufts University Center for Cellular Agriculture (TUCCA)**. The site is **Tufts-forward** — it evokes Tufts through color, typography, and voice — but it is **not** official Tufts identity.

Per Tufts brand policy, sub-units must not create their own logos or lockups, must not use the university seal, and must source official logo artwork only through University Communications. Therefore CAAIL:

- Uses **no fabricated Tufts logo, lockup, or seal**, and no Jumbo-the-elephant mark (Jumbo Athletics IP).
- Credits TUCCA in **text only** (footer: "A project of the Tufts University Center for Cellular Agriculture (TUCCA).").
- Treats "CAAIL" as a plain typographic wordmark (Inter 800, Tufts Dark Blue), not a logo.

## 2. Color system

Two layers with different rules: **chrome** (brand identity) and **data encoding** (chosen for perceptual distinctness and color-vision-deficiency safety, not brand).

### Chrome (light) — Tufts

| Token | Hex | Use |
|---|---|---|
| `--caail-bg` | `#FFFFFF` | page background |
| `--caail-surface` | `#F3F6FA` | cards, ribbons |
| `--caail-border` | `#E0E7EE` | hairlines |
| `--caail-control-edge` | `#78818C` | the edge of a text box or select, 3:1 or more against the page in both themes |
| `--caail-ink` | `#131E37` | body text |
| `--caail-muted` | `#5C646F` | secondary text |
| `--caail-primary` | `#002E6D` | Tufts Dark Blue (PMS 294): headings, solid buttons, wordmark |
| `--caail-primary-hover` | `#013A86` | hover/active |
| `--caail-link` | `#2467A1` | Tufts Digital Blue's hue, darker than its `#3172AE` (see below): links, focus, active underline |
| `--caail-accent` | `#5E4B3C` | Tufts Brown (PMS 7519): small text accents only (eyebrows), never large buttons |
| `--caail-danger` | `#B02B27` | validation-error text — the only "attend to this" colour; never a background |

**Use `--caail-danger`, never a literal red.** The palette inverts by lightness in dark mode, so a single fixed red cannot pass AA against both grounds: the `#b3261e` this token replaced measured 6.5:1 on white and 2.9:1 on the dark background, failing exactly where an error message has to be legible. The token is `oklch(50% 0.17 27)` light / `oklch(75% 0.15 27)` dark, each ≥6:1 against `--caail-bg` and `--caail-surface` in its own theme. Note that axe will not catch a regression here by default: it scans the light scheme, where almost any red passes.

Values are authored in OKLch, and the hexes above are what each renders in sRGB by Ottosson's OKLab conversion, which `site/src/lib/gradient-color-space.test.ts` recomputes. Tufts Dark Blue and Tufts Brown render their brand hex exactly, and the favicon, the web manifest and the `theme-color` meta use that navy too. Links keep Tufts Digital Blue's hue but sit darker than its hex, which measures 4.15:1 as text on the link-tinted DOI badges, under AA. Gradients are the exception to OKLch authoring: a gradient takes sRGB copies of these tokens, declared beside them in `tokens.css`, because Firefox rasterises a gradient that interpolates in OKLab per pixel on the CPU, and the same test fails when a copy drifts from its source. The Contribute action is a navy **outline** button (Tufts Brown is reserved for small accents, since a solid brown button reads muddy).

### Data encoding

- **Sequential (density):** single-hue navy ramp `--caail-density-0..4` (`#F3F6FA → #C0D3EC → #7494C3 → #294C91 → #002E6D`). Single-hue lightness is inherently CVD-safe and on-brand. Used for matrix cell shading and any intensity/heatmap.
- **Categorical (8 research areas):** Okabe–Ito (Color Universal Design), CVD-safe, for the first six; the last two are lightness-separated oklch (the CVD-safe set has only six usable hues, and 8 categories is past where hue alone separates reliably):

| Area | Token | Value |
|---|---|---|
| Media Optimization | `--caail-area-media` | `#0072B2` |
| Cellular Engineering | `--caail-area-cell` | `#009E73` |
| Bioprocess & Scale-Up | `--caail-area-bioprocess` | `#E69F00` |
| Scaffolding | `--caail-area-scaffolding` | `#56B4E9` |
| Sensory Prediction | `--caail-area-sensory` | `#D55E00` |
| Metabolic Modeling | `--caail-area-metabolic` | `oklch(42% 0.10 220)` |
| Food Safety Prediction | `--caail-area-foodsafety` | `oklch(52% 0.12 200)` |
| AI Tooling / Methodology | `--caail-area-tooling` | `#CC79A7` |

This table is a hand-copied duplicate of `tokens.css`. `site/src/lib/gradient-color-space.test.ts` checks its values against that file and nothing checks its labels: the row above read "Bioprocess Control" for months after that column was renamed. If you change an area colour or label, change both.

`scripts/og-image.mjs`'s `AREA` array is a third copy but **not** a duplicate of these values, and must not be synced to them: the social card is a fixed navy field where the two `oklch()` areas measure under 3:1 and disappear, so the card carries lightened substitutes derived against that background *and* against the separation of the other dots. Change the count there when a column lands; do not copy the hexes.

**Encoding rules:** color is never the only signal (every area keeps its text label; matrix cells also show the count). All text/background pairs target WCAG-AA (≥4.5:1 body, ≥3:1 large/UI). Categorical colors identify *area* only (legend, column headers, network clusters, metric bars, filter dots); cells use the density ramp.

## 3. Typography

All three faces are open, self-hostable via `@fontsource`. We use a clean modern
grotesque for display (a contemporary "modern AI resource" feel) over Inter body, keeping the
Tufts navy/white palette for brand identity:

- **Display / headings:** `Bricolage Grotesque Variable` (600/700). Fallback `Inter Variable, system-ui, sans-serif`. A characterful modern grotesque used for the hero, section titles, and content headings.
- **UI / body:** `Inter Variable` (400/500/600/700/800). Fallback `system-ui, sans-serif`.
- **Mono:** `JetBrains Mono Variable` — DOIs, accessions, code, dates. Fallback `ui-monospace, monospace`.

Type scale, as tokens in `tokens.css` (seven steps, not a range). Ranges invited drift: the homepage had grown **21 distinct sizes, 15 of them inside a 4.8px band**, which carries no hierarchy at all.

| Token | Value | Use |
| --- | --- | --- |
| `--caail-fs-h2` | `clamp(1.6rem, 2.6vw, 2.25rem)` | Top-level section titles |
| `--caail-fs-h3` | `1.375rem` | Sub-section titles (Start here, Recently added, Citing) |
| `--caail-fs-lg` | `1.125rem` | Card titles, lead-ins, buttons |
| `--caail-fs-base` | `1rem` | Body and section ledes |
| `--caail-fs-sm` | `.875rem` | Supporting text, notes, footers |
| `--caail-fs-xs` | `.75rem` | Labels, dates, chips, metadata |

Hero H1 is `clamp(3.2rem, 8.5vw, 6rem)` (weight 700, tight line-height). An earlier revision of this file gave two different hero clamps in §3 and §5; the §5 value is the one the code implements and the one recorded here. Headings use the display font via `.caail-display` and the Starlight heading override.

## 4. Spacing & layout

- Spacing scale as tokens: `--caail-space-1..8` = `.25 / .5 / .75 / 1 / 1.5 / 2 / 3 / 4rem`. This supersedes an earlier six-step list that the homepage had drifted **26 distinct values** away from; `.7rem` alone appeared nine times and outranked every documented step.
- **Vertical rhythm between top-level sections is `--caail-section-gap`** (`clamp(4rem, 8vw, 7.5rem)`). Sections previously sat 38px apart, giving 5.4% inter-section whitespace on the homepage, which is why it read as one dense block rather than a sequence of parts.
- Line length is capped at `--caail-measure` (65ch). Ad-hoc caps between 52ch and 72ch had accumulated, and one element had none and ran to ~159 characters.
- Breakpoints: sections grid collapses to one column at `50rem`; the Explorer matrix/side-panel split collapses at `60rem`; the matrix pane scrolls horizontally below `640px` min-width.
- Content width follows Starlight's default container for prose; pages with wide data tables widen the container to fit the table while keeping prose centered at a 45rem measure. The Papers Explorer breaks out to the full content width.
- Layout primitives: centered hero, a 3-column sections grid, and a `1fr 1.15fr` two-column for Start-here / Recently-added.

## 5. Components

- **Header (Starlight):** "CAAIL" wordmark followed by a horizontal **top nav** (Explorer · Datasets · Research Areas · Contributing) via a `SiteTitle` override; **search is a compact, right-aligned control** beside the **GitHub** icon and theme toggle (the header grid is overridden to `1fr auto auto` so the title column grows and search/utilities sit right). Nav links are ghost (weight 500, muted); the active section is navy weight-600 via `aria-current`. The wordmark is **reactive** — a navy→link gradient sweeps across it on hover/focus. Top nav hides below `50rem` (hamburger + drawer take over); left sidebar and right TOC remain.
- **Hero (off-center):** a 2-column layout over a **full-bleed diagonal CAAIL-blue accent band** (`.hero-stripe` is a 100vw self-clipping breakout wrapper with the rotated band as its `::before`, so it spans the whole viewport edge-to-edge without horizontal scroll, trimgalore-style). The band's **vertical centre is pinned to the title** via a `--stripe-cy` custom property set by a small `ResizeObserver` script, so it consistently crosses behind the headline at every width (not the hero's shifting centre). That script is inline, straight after the hero, so it places the band while the page is still parsing, and the band stays hidden until it is placed. It used to be shown from the start, so a slow phone could paint it at a fallback near the bottom of the screen before the script ran, and it then jumped up to the title: a layout shift that was the homepage's whole CLS. Left: Tufts-Brown eyebrow, a giant two-line **gradient-text headline** ("Cell Ag" / "× AI", `clamp(3.2rem, 8.5vw, 6rem)`, weight 700, navy→link `background-clip:text`, the `×` tinted Tufts brown), Inter lede, two pill CTAs (primary "Open the Papers Explorer" + ghost "Browse on GitHub"), and a stat row (papers/tools/databases/species/research areas from `counts.json`); right: a **reactive `HeroGraphic`** (`bioreactor` variant — stirred-tank vessel with rising sparged bubbles, **meat-red suspended cells**, and an impeller whose two blades foreshorten edge-on↔face-on via `scaleX` 90° out of phase at a calm ~6s cycle, so it spins without ever blanking and every face-on is the same size; ambient CSS animation + subtle pointer parallax, disabled under reduced-motion). The graphic appears **only in the ≥60rem 2-col layout**; below that the hero is a clean text-only column (no stacked oversized graphic). (A `cells` particle-field variant also exists.) The counter under the lede retypes its statistics behind a blinking caret. One control in its own row beneath it, "Pause animations" / "Play animations", stops all of the hero's motion (WCAG 2.2.2): the counter's typing and caret, and the graphic's loops and pointer parallax, through one state on `.hero` (`data-paused`). It is served pending with its row reserved, so nothing shifts when the script enables it; removed when the hero does not go live; hidden at first paint under reduced motion, while a reader who turns reduced motion on later keeps it, with everything paused. The script marks the hero live (`data-live` on `.hero`) only once it has started the loop and wired the control, and the caret and the graphic's loops run only under that mark: with no script, or a control the script could not wire, the caret stays hidden and the graphic's loops do not start. Until they start, the graphic holds the frame they start on (no bubble yet risen, one impeller blade edge-on), so nothing jumps when they do. Where they never start it keeps that frame and shows no bubbles: with no script, and on a page view where the hero never goes live, such as one loaded under reduced motion that is turned off later, or one whose control the script could not wire. Under reduced motion it shows its reduced-motion frame instead (bubbles at 0.7 opacity, both blades face-on). Search lives in the header.
- **Sections grid:** six cards (Papers/Software/Databases/Datasets/Research Areas/Talks), each a Phosphor duotone icon + a large display-font count + title + one-line description + a CTA; hover raises the border to `--caail-link`.
- **Start here:** three numbered cards.
- **Recently added:** rows with a JetBrains-Mono date, a Tufts-Brown kind label and the title.
- **Papers Explorer:** matrix (method rows × area columns) with Okabe–Ito column-header bars and a legend; cells shaded by the density ramp and labeled with the count; search + area filter; a side panel listing the selected cell's references — each entry shows bold author/year, title + italicized journal, then a mono DOI badge, Code badge (green-tinted), and Data badge (amber-tinted).
- **Catalog browser** (Software / Databases): one Preact island (`kind` prop) over the build-time `catalog.json`. A search field (name + summary + group) and a group `<select>` filter a grid of entry cards grouped under their H2-section headings (Tufts-Brown eyebrow style). Each card is a bordered link (hover → `--caail-link` border + soft shadow) with the entry name (navy display) + an `↗` external glyph and the one-line summary. It **breaks out of the prose width** (`:has(.cb)`) and is **usable without JS**: the initial render lists every entry, so the SSR output is the full catalog and JS only adds filtering. Each group section carries its area slug as a heading id, and a `TableOfContents` override injects those areas into the right-rail **"On This Page"** (Starlight's native TOC only sees Markdown headings, not island-rendered ones) so the application areas stay reachable from any scroll position.
- **Talks:** a server-rendered page (from the build-time `talks.json`, sourced from `Talks.md`) that groups items under their section headings; each watch-video renders as a `lite-youtube-embed` facade (poster only until played — fast, no eager iframes, with a plain-link no-JS fallback), while YouTube **playlists** and other links render as link cards (playlist/link badge + caption). (lite-youtube opportunistically probes a smaller `sddefault.webp` poster and keeps the always-present `hqdefault.jpg` if it 404s — a benign upstream console 404, by design.)
- **Citation network:** a Cytoscape.js island (`NetworkGraph`, lazy-loaded via `client:idle` on its own `/papers/network/` route so it never weighs on the landing/critical path) over the build-time `graph.json` — a shared-author co-authorship graph (nodes = papers sized by degree and colored by their primary area via the Okabe–Ito tokens; reviews are dashed/translucent; edges = shared authors). A `cose` force layout (disabled under reduced-motion), an area filter, a "hide unconnected" toggle (default on), and a node→detail panel (slug, authors, journal, DOI + Code/Data badges). Token colors are rasterized to sRGB before being handed to Cytoscape (its parser can't read OKLch). No meaningful no-JS form — the SSR fallback links to the Papers Explorer.
- **By the Numbers:** a server-rendered metrics dashboard (`MetricsDashboard`, no island — pure CSS bars, zero JS, fully no-JS-usable) over the build-time `metrics.json`. Headline stat row, matrix-coverage bars per area (Okabe–Ito) and per method (navy density ramp), a "where help is wanted" dataset bar chart, one bar per land animal and one per other group, read from each dataset's `species`, each bar linking to its class page (filtered to the species, unfiltered for a group) and a value no dataset names drawn as a Tufts-Brown hatched "help wanted" bar linking to its class page unfiltered, with the paragraph above the bars linking to Contributing, and a momentum row (days-since-update + 30-day commit counts from a build-time git snapshot). Leans into gaps rather than smoothing them — sparse bars are the recruitment signal.
- **Buttons:** primary (navy solid **pill**, `border-radius: 999px`), ghost/outline pill, plain ghost. **Badges:** DOI (mono, link-tinted), Code (green-tinted), Data (amber-tinted).
- **Data tables:** rendered Markdown tables are branded in the site layer (canonical Markdown untouched) — navy sticky header, zebra rows, row hover, rounded bordered container, mono `<code>` cells. On table pages the content widens to fit the table while prose stays centered at a 45rem measure. A **Table ⇄ Cards** toggle (persisted) lets desktop readers switch to a card grid; **mobile always renders cards** (cards are derived client-side from the table by cloning cell nodes).
- **Collapsible nav:** fixed edge-tab toggles collapse the left sidebar and (≥72rem) the right TOC to reclaim width; state persists and is applied pre-paint (no flash). Below 72rem the TOC is Starlight's native collapsible "On this page", styled as a tidy bordered bar.
- **Footer:** the TUCCA lockup (which carries Tufts' clear space as its own margin, outside the link, `src/lib/tucca-lockup.ts`), the site links and MIT, then the statements every Tufts page carries: the accessibility statement and contact, the outside-link sentence, the copyright line and the Tufts Privacy and Non-Discrimination links, worded in `src/lib/tufts-statements.ts`. All above the default Starlight footer.
- **States:** hover (border/shadow lift), focus (visible outline using `--caail-link`), active (primary-hover), disabled matrix cells (density-0, non-interactive).

## 6. Dark mode

Dark mode uses **OKLch lightness inversion**, toggled by Starlight via `:root[data-theme='dark']`. Surfaces go navy-black (`--caail-bg`), `--caail-ink` becomes near-white, and `--caail-primary` / `--caail-link` shift lighter for contrast on dark. The density ramp inverts (light cells become dark, deep cells become bright navy). Because tokens like `--caail-ink` flip with the theme, the Starlight `--sl-color-white` mapping yields correct high-contrast text in both themes. Categorical area colors keep their hue across themes (the Okabe–Ito mid-tones stay legible on the dark surface), and where a tinted element needs more contrast on dark (e.g. the Explorer's Code/Data badges) its foreground is lightened via a `[data-theme='dark']` override. The split of `--sl-color-accent-low` into per-theme values matches Starlight's own per-theme accent handling.

## 7. Motion

Restrained: 150–200ms transitions on hover/active states; optional subtle hero entrance. All non-essential motion is disabled under `prefers-reduced-motion: reduce`. No heavy animation libraries.

## 8. Iconography & imagery

Icons use **Phosphor** (MIT) via `astro-icon`, with a disciplined weight system:

| Context | Weight |
|---|---|
| Sections-grid collection icons | **duotone** (navy) |
| Inline & utility icons (search, filter, external-link, close, nav) | **regular** |
| Active / selected / emphasis states | **bold** |
| GitHub mark | `ph:github-logo` (Starlight `social`) |

No emoji anywhere; large display-font numerals carry much of the visual weight in the hero stats and sections grid. Imagery is built around the **stirred-tank bioreactor motif** (shared with the homepage hero) — all original CAAIL artwork, no Tufts logo/seal and no third-party (e.g. Starlight) assets:

- **Favicon package** — a simplified bioreactor glyph (vessel, lid, stir shaft + impeller, three scattered cells), all the same mark: `favicon.svg` is drawn in `currentColor` with a `prefers-color-scheme` flip (Tufts navy on light, white on dark) for modern browsers; the raster fallbacks for everything else (`favicon.ico` 16/32, `apple-touch-icon.png` 180, manifest `icon-192.png`/`icon-512.png` maskable) are a **white glyph on a navy field** — fixed-color since rasters can't flip, so they stay visible on light *and* dark tab bars. `site/public/site.webmanifest` (theme/background `#002E6D`, `start_url`/`scope` `/`) plus a `theme-color` meta complete the set. The rasters are generated from `favicon.svg` (the glyph source of truth — recolored, not re-drawn) by `site/scripts/favicons.mjs` (run once via `node scripts/favicons.mjs`; outputs committed). Cells are scattered (no bilateral symmetry) to avoid a face-like read.
- **Open Graph card** (`site/public/og.png`, 1200×630): the bioreactor (white vessel, meat-red suspended cells, light-blue liquid/bubbles) beside the CAAIL wordmark + tagline and a row of the Okabe–Ito area dots, on a Tufts-navy field. Generated from an on-brand SVG by `site/scripts/og-image.mjs` (run once via `node scripts/og-image.mjs`; the PNG is committed, so the build never depends on it) and wired site-wide as `og:image`/`twitter:image` in `astro.config.mjs`.

## 9. Voice & tone

Adapted from Tufts' brand voice: **open and clear, personal and authentic, inclusive and welcoming.** Use clear, conversational language; be thoughtful and concise; demonstrate expertise without an institutional or authoritarian tone. Microcopy favors plain verbs ("Explore the papers", "Browse datasets", "Pick a page") and frames CAAIL as a shared, openly-licensed map of the field.
