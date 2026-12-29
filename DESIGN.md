# Design

Everything here runs on one design system, the **RJ design system**: the portfolio, the résumé, Tailor and the private question form.
Its rules, parts, sources and phone kits are in the `rj-design-system` package, which is the only place they are written down.
This file says only how this site uses it.

## Where things are
- `assets/rj/`: the system's own files (`tokens.css`, `look.css`, `components.css`, `ui.js`, the Inter font, `VERSION`). **Never edit them here.**
  Change the package, then copy them in with `node <package>/scripts/sync.mjs assets/rj`. The same command with `--check` says if they differ
- `assets/css/site.css`, `assets/js/site.js`: what only this site has (the letter on the home page, the drawings' places, the résumé as a page)
- `assets/js/display.js`, `assets/css/display.css`: the Display button and panel, on the portfolio and Tailor
- `tailor/app.css`: what only Tailor has (the marked-up job description, the resume sheet, which copies the printed page)

- `design/`: the system's website, at `/design/`. **Generated, never edited here.** Zip the package, then
  `node <package>/scripts/build-site.mjs design --zip rj-design-system.zip --home / --home-name "Rishabh Jain, portfolio"`.
  Build it whenever `assets/rj/` changes, so the site and the system stay on one version: `node tools/check-site.mjs` fails if they differ

Before adding a rule to either, look for a part in the system. If two pages need it, it belongs in the package.
`node <package>/scripts/check-css.mjs $(git ls-files "*.html" "*.css" | grep -v "^design/\|^assets/rj")` finds colours, sizes and spacing that are not the system's, in pages too.
Steps, amounts and stages use `rj-flow`, `rj-bars` and `rj-stages`, never a drawing with words in it.

## A programme's colour
One colour per programme, on every page, and nothing else uses it. On a case study the class sits on `<body>` and recolours the page.

| Programme | Class |
|---|---|
| Statutory commission | `rj-hue-vermilion` |
| Tax council | `rj-hue-indigo` |
| National registry | `rj-hue-bronze` |
| Clean-energy certification | `rj-hue-green` |
| Wind energy | `rj-hue-blue` |
| Rishabh's own work | `rj-hue-rose` |

## The look people choose
The Display button in the top bar opens one panel: light or dark, six colours, four text sizes, compact or roomy, and four reading helps.
It starts at light, plum, medium and compact. The choice stays in the browser, holds on every page, Tailor and `/design/` included, and is set before the first paint
by one line in each page's head, the same everywhere (`tools/check-site.mjs` compares them).
So: gaps, text and colours come from the tokens, never as a number. A programme's colour stays whatever is chosen, because it means something.
Light or dark in Tailor is its own choice.

## Decisions for this site
- No photo and no endorsements, on purpose: a photo invites bias, and the work speaks first. No skill percentages, no client logos
- Client, ministry and programme names stay generic. Nothing that dates: say what was reached
- Drawings are decoration or true to a published figure. Never draw a number that is not on the site
- Every case study: problem, three decisions with their cost, result, my part and the lesson, then details that open one at a time

## Before publishing
1. `node tools/scan-confidential.mjs` prints `clean`
2. `node tools/build-resume.mjs` after changing `resume.json`, the navigation or the footer
3. `node tools/build-llms-full.mjs` after any content change
4. `node tools/build-share.mjs` after editing a case study (rebuilds link previews and one-page PDFs)
5. `node tools/check-site.mjs` prints `ok`; so do `tools/check-menu.mjs` and `tools/check-bar.mjs` after a header or colour change
6. `node <package>/scripts/check-ui.mjs <addresses> --widths 320,390,820,1280` on what changed: contrast, tap size, sideways scroll, both themes. Again with `--look teal,xlarge,roomy`, the look that needs most room; `LOOK=teal,xlarge,roomy` does the same for the menu and bar checks
7. After changing a file that Tailor keeps offline, raise the version in `tailor/sw.js`
