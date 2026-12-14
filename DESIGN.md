---
name: SolCleanup
description: Close empty Solana token accounts in one approval and get the rent SOL back; every line shown before you sign.
colors:
  cornflower: "#6495ed"
  cornflower-ink: "#2f5ec4"
  cornflower-dim: "#4a78d6"
  chart-bar: "#4a78d6"
  paper: "#f7f5ef"
  card-stock: "#fdfcf9"
  pressed-paper: "#efece4"
  rule: "#e2ded3"
  rule-strong: "#cbc6ba"
  ink: "#14161b"
  ink-mid: "#474c57"
  ink-meta: "#61677a"
  ink-low: "#a4a8b0"
  amber-warn: "#9a5b00"
  ice-frozen: "#0b7fae"
  ledger-green: "#0d7a4e"
  brick-danger: "#b93a26"
  night-paper: "#050505"
  night-card: "#111111"
  night-pressed: "#1b1b1b"
  night-rule: "#262626"
  night-rule-strong: "#363c47"
  night-ink: "#f3f1ea"
  night-ink-mid: "#b8b8b8"
  night-ink-meta: "#8f8f8f"
  night-ink-low: "#4f5562"
  night-cornflower-ink: "#8fb1f4"
  night-cornflower-dim: "#7a9ff0"
  night-chart-bar: "#5b88e6"
  night-amber-warn: "#e3a64a"
  night-ice-frozen: "#6cc8ef"
  night-ledger-green: "#4fd39a"
  night-brick-danger: "#f07a64"
typography:
  display:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "72px"
    fontWeight: 500
    lineHeight: 1.04
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "48px"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  lede:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 400
    lineHeight: 1.5
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  small:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
  figure:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "\"tnum\" 1, \"zero\" 1"
rounded:
  inline: "4px"
  focus: "6px"
  control: "10px"
  row: "12px"
  card: "16px"
  panel: "24px"
  sheet: "28px"
  pill: "9999px"
spacing:
  hairline: "4px"
  tight: "8px"
  row: "12px"
  stack: "16px"
  gutter: "24px"
  block: "32px"
  section: "80px"
  container: "1280px"
components:
  button-primary:
    backgroundColor: "{colors.cornflower}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
    typography: "{typography.small}"
  button-primary-hover:
    backgroundColor: "#5687e6"
  button-secondary:
    backgroundColor: "{colors.card-stock}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.pressed-paper}"
  button-ghost:
    textColor: "{colors.ink-mid}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.row}"
    padding: "0 20px"
    height: "44px"
    typography: "{typography.small}"
  card:
    backgroundColor: "{colors.card-stock}"
    rounded: "{rounded.card}"
    padding: "20px"
  approval-sheet:
    backgroundColor: "{colors.card-stock}"
    rounded: "{rounded.sheet}"
    padding: "24px"
  sheet-marker:
    textColor: "{colors.cornflower-ink}"
    rounded: "{rounded.pill}"
    size: "22px"
  sheet-marker-active:
    backgroundColor: "{colors.cornflower}"
    textColor: "{colors.ink}"
  example-tag:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  ledger:
    textColor: "{colors.ink-mid}"
    typography: "{typography.figure}"
  theme-toggle:
    backgroundColor: "{colors.pressed-paper}"
    rounded: "{rounded.pill}"
    height: "36px"
    width: "64px"
---

# Design System: SolCleanup

## Overview

**Creative North Star: "The Precision Instrument"**

SolCleanup looks like a well-made receipt printed on good paper: warm paper ground, ink-black type, one cornflower blue that marks money coming back to you. The system is built for wary readers who have been burned by drainers dressed as "reclaim your SOL" tools, so every surface leans on itemisation over persuasion. Figures sit in tabular Geist Mono, money is itemised with dotted leaders and a ruled total, and anything that will appear in the wallet is shown first, in the order the wallet shows it.

Density is calm and editorial: a 1280px container, generous section breaks, a reading column held near 68ch. Depth is quiet. Surfaces separate by tone (paper, card stock, pressed paper) and hairline rules, with soft long shadows reserved for objects that stand for something physical: the approval sheet, the slide-to-claim thumb, frosted nav islands. Two themes share one identity: paper by day, "ink night" (neutral black paper, no blue tint, the same ink and cornflower inverted) by night, joined by a colour-band sweep when the theme changes.

The Docs page (shipped 2026-12-14, finish review "ship after fixes", all seven fixes applied) carries the system's most complete expression: the wallet's approval sheet blown up on card stock, numbered cornflower markers keyed to sections, and one cornflower hairline that carries SOL from fifteen example accounts into the sheet's balance line, branching 3.5% to the fee wallet.

**Key Characteristics:**
- Paper, ink and a single cornflower accent; status colours only for account states.
- Geist Sans for words, Geist Mono only for amounts, addresses and program ids.
- Money is always itemised: dotted leaders, ruled totals, tabular figures.
- Tonal layering and hairlines first; shadows only on objects with a physical referent.
- Motion explains a mechanism (rent flowing, rows printing, accounts closing); it never decorates.
- Every example figure is labelled as an example.

## Colors

A warm paper-and-ink neutral ramp carrying one scarce cornflower blue, with four functional status hues for account states.

### Primary
- **Cornflower** (#6495ed): fills only: the primary action, the slide-to-claim thumb and progress, active sheet markers, the SOL hairline and travelling dots on Docs, the scroll-progress bar. The same value in both themes. Type sitting on it is ink (`--on-accent` #14161b) in both themes.
- **Cornflower Ink** (#2f5ec4; night #8fb1f4): cornflower as small text: recovered totals, the balance figure on the sheet, marker numerals, "Your wallet" label, focus rings. 5.5:1 on paper, 8.4:1 on night paper.
- **Cornflower Dim** (#4a78d6; night #7a9ff0): large secondary text only (3.9:1); never body copy.
- **Chart Bar** (#4a78d6; night #5b88e6): data bars, validated at 3:1+ on card stock in each theme.

### Neutral
- **Paper** (#f7f5ef; night #050505): page ground.
- **Card Stock** (#fdfcf9; night #111111): raised surfaces: cards, tables, the approval sheet, secondary buttons.
- **Pressed Paper** (#efece4; night #1b1b1b): hover and pressed surfaces, inline code, toggle track, sheet logo tile.
- **Rule** (#e2ded3; night #252a33): borders, row dividers, dashed sheet rules.
- **Rule Strong** (#cbc6ba; night #363c47): hover borders, leader dots, the sheet's outline.
- **Ink** (#14161b; night #f3f1ea): headings, primary text, ink buttons, the Example tag.
- **Ink Mid** (#474c57; night #b3b8c3): body copy and secondary text.
- **Ink Meta** (#61677a; night #8b919e): metadata, captions, table heads. AA-safe (5.2:1 / 6.2:1).
- **Ink Low** (#a4a8b0; night #4f5562): decorative only: dots and rules, never text a reader must read.

### Status (functional only)
- **Ledger Green** (#0d7a4e; night #4fd39a): balances worth $2 or more.
- **Ice Frozen** (#0b7fae; night #6cc8ef): frozen accounts.
- **Amber Warn** (#9a5b00; night #e3a64a): the Burn status dot and warnings.
- **Brick Danger** (#b93a26; night #f07a64): destructive actions and errors.

### Named Rules
**The Earned Accent Rule.** Cornflower fills mark one thing per screen: the primary action, or money coming back. Everything else is the neutral ramp. On Docs the primary CTA goes ink, because cornflower there belongs to the SOL path and the active line.

**The Small Cornflower Rule.** Cornflower (#6495ed) is never used for small text; small blue text is Cornflower Ink (#2f5ec4 / #8fb1f4).

## Typography

**Display Font:** Geist Sans (with ui-sans-serif, system-ui)
**Body Font:** Geist Sans
**Label/Mono Font:** Geist Mono (with ui-monospace, SFMono-Regular), always tabular with slashed zero (`.tnum`)

**Character:** One neutral grotesk set tight at size, paired with its own mono for anything a reader might check against a chain explorer. The pairing reads as a calibrated instrument, not a brochure.

### Hierarchy
- **Display** (500, 72px, 1.04, -0.03em via `.display`): hero headlines. Docs H1 steps 48px on phones, 72px at md, 60px beside the opening at xl.
- **Headline** (500, 48px, 1.1): page titles below the hero tier.
- **Title** (500, 32px, 1.1, -0.02em via `.heading`): section headings; Docs section headings run 26px on phones, 32px from md.
- **Lede** (400, 20px, 1.5): the one-paragraph introduction under a page title, held to about 46ch.
- **Body** (400, 16px, 1.6; Docs reading column 28px line height): running text, held to 68ch.
- **Small** (400, 14px, 1.6): controls, tables, sheet rows, nav.
- **Label** (400, 12px, 16px): metadata, captions, table heads, status badges.
- **Figure** (Geist Mono, 14px or 12px, tabular): amounts, addresses, program ids, the ledger. Mono micro labels (11px) appear only inside markers and the Docs closing-account chips. The Example tag is Geist Sans 12px, no tracking.

### Named Rules
**The Fixed Ramp Rule.** The scale is 72 / 48 / 32 / 20 / 16 / 14 / 12. New surfaces pick from it; in-between sizes are not part of the system.

**The Mono Means Money Rule.** Geist Mono sets amounts, addresses and program ids only (a finish-review fix on Docs). Labels, instruction names in prose, and headings stay in Geist Sans.

**The Tracking Only At Size Rule.** Negative tracking appears only on display and heading sizes; body and labels sit at 0.

## Layout

A centred container (max 1280px, 24px gutters; the footer uses 1200px). Nav is a fixed 64px bar; page content starts 112–144px down. Sections separate by 80px (`pt-20`) and anchors offset 112px (`scroll-mt-28`) so headings clear the nav. Spacing follows Tailwind's 4px grid, used in a 4 / 8 / 12 / 16 / 24 / 32 / 80 rhythm.

Reading pages pair a reading column with an instrument column. On Docs: a fluid reading column (prose capped at 68ch) beside a 400px sticky approval sheet from `lg`, 64px apart; the sheet sits `top-28` and lights the row for the section in view. The opening header splits the reading column into text and a 300px stack of fifteen example accounts at `xl` only, with the SOL hairline drawn across both. Below `lg` the sheet moves into the phone's first screen under the lede (max 420px wide) with a static balance (no count-up), and each section ends with an "On the wallet screen" dashed callout repeating its sheet line. Tables collapse to definition lists below `sm`.

## Elevation & Depth

Hybrid, tonal first. Most separation is paper → card stock → pressed paper plus 1px rules. Shadows are long, soft and ink-tinted (`rgb(var(--shadow-ink) / a)`, which flips to black at night), and appear only on objects that stand for a physical thing or float above the page. Frosted translucency (`--frame`, `backdrop-blur-xl`) is reserved for nav islands and sticky bars.

### Shadow Vocabulary
- **Sheet lift** (`0 40px 80px -40px rgb(var(--shadow-ink)/0.38), 0 2px 6px -2px rgb(var(--shadow-ink)/0.08)`): the approval sheet: a sheet of paper lying on paper.
- **Island** (`inset 0 0 0 1px var(--frame-edge), 0 16px 32px -16px rgb(var(--shadow-ink)/0.18)`): nav islands once scrolled, at `xl`.
- **Panel** (`0 24px 56px -32px rgb(var(--shadow-ink)/0.5)`): floating panels and dialogs.
- **Thumb glow** (`0 6px 16px -4px rgb(47 94 196/0.6), inset 0 1px 0 rgb(255 255 255/0.3)`): the slide-to-claim thumb, the one cornflower-tinted shadow.
- **Button bevel** (`inset 0 1px 0 rgb(255 255 255/0.25)`): a 1px top highlight on primary buttons.

### Named Rules
**The Physical Referent Rule.** A surface earns a drop shadow only if it stands for an object (a wallet sheet, a draggable thumb, a floating island). Cards and tables stay flat with a rule border.

## Shapes

Soft, consistent rounding that grows with object size: 4px inline code and labels, 6px focus rings, 10px buttons, 12px rows and small controls, 16px cards and tables, 24px panels and sheets on phones, 28px for the approval sheet, and full pills for markers, tags, badges, toggles and the slide track. Borders are 1px; dashed rules mark the approval sheet's rows and the "On the wallet screen" callouts, dotted rules are the ledger's leaders. Status is a 6px dot, never an icon tile.

## Components

### Buttons
Quiet, tactile, lifting 1px on hover.
- **Shape:** gently rounded (10px), 1px border.
- **Primary:** cornflower fill, ink text, bevel highlight; hover #5687e6. One per screen.
- **Secondary:** card stock, rule border, ink text; hover pressed paper.
- **Ghost:** transparent, ink-mid text; hover card stock and ink.
- **Danger:** 6% brick tint, 40% brick border, brick text; hover full brick border.
- **Ink (Docs):** ink fill, paper text, 12px radius, 44px tall; hover 90% opacity. Used where cornflower is spoken for.
- **Sizes:** 32 / 40 / 48px tall; disabled at 40% opacity.
- **Hover / Focus:** `.lift` (translateY(-1px), border to rule-strong, 150ms instrument ease); focus is a 2px Cornflower Ink outline, 2px offset, keyboard only.

### Status badges
- **Style:** 12px label preceded by a 6px dot: Empty (ink dot), Burn (amber dot), Frozen (ice dot and text), Can't close (ink-low dot, ink-mid text).

### Cards / Containers
- **Corner Style:** 16px.
- **Background:** card stock on paper.
- **Shadow Strategy:** none; see the Physical Referent Rule.
- **Border:** 1px rule.
- **Internal Padding:** 16–20px.

### Navigation
Fixed 64px bar; at `xl` the logo and actions float as frosted pill islands once scrolled, and the bar itself frosts below `xl`. A 2px cornflower scroll-progress line runs along the top edge. Links are 14px ink-mid to ink. Theme toggle: a 64×36 pill track with sun and moon glyph markers and an ink knob.

### Ledger (signature)
Every place money is itemised: Geist Mono 14px rows with a dotted leader (1px dotted rule-strong, nudged up 4px) between label and value, a ruled total, and the total in Cornflower Ink. Rows "print" left to right on entrance (560ms clip wipe, staggered).

### Approval Sheet (signature, Docs)
The wallet's approval screen at blow-up scale: card stock, 28px radius, rule-strong outline, sheet-lift shadow, and an ink "Example" pill tag (Geist Sans 12px) on its top edge. A tinted balance row ("Balance change", Geist Mono 20–26px in Cornflower Ink) sits above dashed-rule instruction rows. Each row opens with a 22px numbered marker (cornflower outline at rest, cornflower fill when its section is being read) and links to that section; the lit row gets a 16% cornflower wash. Cancel / Confirm are drawn as inert mock buttons. Below `lg` the balance is static and the sheet sits in the first screen.

### SOL Hairline (signature, Docs opening, `xl` only)
Fifteen example-account chips (26px, mono 11px) close one by one: struck through and faded to 45%, and they stay closed. Each sends a 9px cornflower dot along a 1px path into the balance row; the trunk lands on the balance row itself, then a 700ms-drawn branch splits off labelled "Fee wallet · 3.5%", the percentage read from config. Replay restarts it. Reduced motion shows the finished state.

### Example Ledger (signature, How it works)
One example wallet that the three steps transform, sharing the Approval Sheet's card stock, radius, shadow and Example tag. Scan: seven accounts with a tick column (empties ticked, the $0.12 Burn row unticked until Review says "you picked it"), status in Sans 12px and rent in mono, and one 1px cornflower sweep line on entry. Review: kept rows collapse out, then a receipt with dotted leaders (all values to 6 decimals so the column aligns) and an ink-ruled total. Signed: the picked rows morph (shared layout) into chips inside one dashed-ruled transaction block and the total reads "Landed in your wallet". Step markers use the neutral `tone="ink"` Marker (rule-strong outline, meta number) until active; a 1px rail beside the steps fills cornflower with scroll. Below `lg` each step shows its own static ledger right under its title. Finish review: ship after fixes, all eight applied (2026-12-14).

### Theme Sweep
Switching theme uses the View Transitions API: the page leans in (600ms), then a blurred 70vh colour band sweeps top to bottom over 1950ms, uncovering the new theme (violet → magenta → coral going dark; indigo → blue → teal going light). Without the API, or with reduced motion, colours fade over 350ms.

## Do's and Don'ts

### Do:
- **Do** keep cornflower for the primary action and for money returning; use Cornflower Ink for any small blue text.
- **Do** itemise money with the Ledger (dotted leaders, ruled total, tabular mono).
- **Do** set amounts, addresses and program ids in Geist Mono with `.tnum`, and nothing else.
- **Do** label every example figure as an example, and draw any on-chain value (fee percent, compute limits, program ids) from config rather than typing it.
- **Do** separate surfaces by tone and 1px rules; give drop shadows only to objects with a physical referent.
- **Do** make motion explain a mechanism, finish in a readable resting state, and collapse to that state under reduced motion.
- **Do** check every text pairing in both paper and ink-night themes.

### Don't:
- **Don't** use cornflower (#6495ed) as small text or as decoration.
- **Don't** add sizes outside the 72 / 48 / 32 / 20 / 16 / 14 / 12 ramp on new surfaces.
- **Don't** set labels, headings or prose in Geist Mono.
- **Don't** build docs as the three-column template of icon tiles and icon cards; show the real artefact and annotate it.
- **Don't** add copy or UI telling users to bypass a wallet warning.
- **Don't** invent testimonials, user counts or partner logos.

## Lens Tabs (segmented control, Portfolio)

`components/ui/LensTabs.tsx`. At rest the selection is a solid pill (`--lens-pill`) on a quiet track (`--lens-track`). On change the pill lifts into a glass lens (`--lens-glass`, `--lens-rim`): it swells past the track (scaleX 1.14, scaleY 1.32), shows a magnified copy of the labels it passes over, travels on a spring with a small overshoot (stiffness 380, damping 26), then settles back into the pill in about 0.55 s. Arrow keys move the selection (radiogroup). Reduced motion: the pill moves, no lens. Use it for range switches; do not use it for navigation.

## Portfolio (Operate)

One hero total in mono at `text-72` (cornflower: it is SOL coming back), with the running total drawn underneath as a staircase (each riser is one claim, x is real time from first claim to today) that draws itself in 1.6 s and ends on a pulsing dot. Supporting counts sit on one ruled strip inside the hero, not as icon tiles. Bars rise on a spring and morph between Day, Month and Year; the hover column and tooltip glide between bars. No fabricated data: every figure is read from the chain for the connected wallet.

## Slide to Confirm (claim control)

`components/ui/SlideToConfirm.tsx`. At rest: a glossy knob (`--knob-face`) with cornflower-ink chevrons on a recessed bed with the shimmering label. Pressed, the knob lifts into the same glass lens as Lens Tabs (scale 1.32, `--lens-glass`, `--lens-rim`), magnifying the label it passes over; the chevrons fade so the magnified text stays clean. Released short of 90%: springs back, nothing fires. At the end (or Enter / Space): the lens settles into a cornflower knob with a check, the bed draws in around it, and "Preparing your claim…" appears to its left; onConfirm fires once. resetKey restores it. Reduced motion: no lens.

## Liquid Glass Cards (site-wide)

Every card is a pane of glass: any `rounded-2xl` / `rounded-3xl` surface on `bg-raised` (or `.glass`) gets a translucent fill (`--glass-fill`), a 22px background blur with saturation, a specular sheen from the top left (`--glass-sheen`), a bright top rim (`--glass-rim`), a faint edge (`--glass-edge`) and a soft inner glow at the bottom (`--glass-glow`), plus the long soft drop shadow. A fixed ambient light (`--ambient`) sits behind the page so the glass has something to bend: faint cornflower and warm light by day, faint neutral white light by night (never blue). Borders, padding and hover borders stay as each card sets them. Night is neutral black (#050505 paper, #111111 card stock), no blue tint.

## Phone Tab Bar (below md)

Phones get an app-style tab bar floating at the bottom (`components/site/MobileTabBar.tsx`) instead of a menu button. It is a liquid glass pane (`.glass`, 26px radius) with equal-width tabs, each an icon over a 12px label. The selected tab sits on a cornflower pill (light-to-deep cornflower gradient, `--on-accent` ink, soft cornflower glow). Changing tab moves the pill as a glass lens, the same motion as Lens Tabs: it lifts, clears to glass, magnifies the icons and labels it slides over, overshoots slightly and settles. Tabs: Home, Scan, Rewards, More when no wallet is connected; Home, App, Portfolio, Rewards, More with one. More opens a glass sheet above the bar with the remaining pages and community links. `--tabbar-space` reserves the bar's height: the body pads by it and fixed bottom bars (the claim bar, admin toast) sit above it. md and up keep the header nav unchanged.
