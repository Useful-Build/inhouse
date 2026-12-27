# Inhouse by Useful Build

Lights On is the Inhouse mark: a white house with two arched windows for eyes, in a sapphire (`#1f44a8`) rounded tile. The product name is Inhouse. Useful Build keeps its studio logo. This folder holds the source artwork and exports, outside the public bundle.

![Inhouse by Useful Build](web/social.png)

## Choose an asset

| Placement | File | Use |
| --- | --- | --- |
| Websites and artwork, 30 px and up | [mark.svg](mark.svg) | With the two light reflections. |
| The app, and 17 to 29 px anywhere | [mark-small.svg](mark-small.svg) | No reflections. |
| 16 px and below | [web/favicon.svg](web/favicon.svg) | Its own drawing on a 16 px grid. |
| Icons that get their corners from the system | [mark-square.svg](mark-square.svg) | The full mark on a square tile: the source of the Slack picture and the Apple touch icon. |
| Slack app profile | [slack/inhouse-slack-1024.png](slack/inhouse-slack-1024.png) | Upload the full square. |
| Product header | [Light surface](lockups/horizontal-on-light.svg) · [Dark surface](lockups/horizontal-on-dark.svg) | Mark and name. |
| Studio and partner pages | [Light surface](lockups/endorsed-on-light.svg) · [Dark surface](lockups/endorsed-on-dark.svg) | Include the Useful Build credit. |
| Browser and mobile | [Web exports](web/) | SVG favicon with 16, 32 and 48 px fallbacks, and Apple touch. |
| Social link preview | [PNG](web/social.png) · [SVG](web/social.svg) | Share image. |

## Artwork

- The mark is on a 100-unit artboard. The tile is a 100 x 100 rect with a 23 radius. The house and windows are drawn on a 64-unit grid placed with `translate(11 10) scale(1.21875)`.
- The tile keeps its own colors on every background and in dark mode. Never use `currentColor`, and never draw a dark house with light windows.
- The mark is flat everywhere. Don't put another container around the tile, and don't add a shadow, a gradient, a 3D look or an outline.

## Where the app uses it

- `InhouseMark` in `app/src/ui/index.tsx` shows `app/public/mark.svg`, a copy of `mark-small.svg`, or `app/public/favicon.svg` up to 16 px. A file keeps the shapes out of the app's first load. It signs the sidebar and rail, the top bar, the problem panel, Routines, Usage, file previews, Today's "Reading your tools" and the agent's cards. `AgentMark`, the three loading dots, is separate.
- The startup logo (`app/src/shell/Handoff.tsx`, motion in `handoff-motion.ts`) draws the same shapes in code (`mark-shapes.ts`), so it can move them: the tile comes in, the house rises into it, the window blinds open and the reflections appear, in 840 ms. It then moves to the sidebar's mark.
- `app/public/favicon.svg`, `favicon-16.png`, `favicon-32.png`, `favicon-48.png` and `apple-touch-icon.png` are copies from `web/`, linked in `app/index.html`.
- The Inhouse Slack app's picture is set by hand: upload `slack/inhouse-slack-1024.png` under Basic Information in the Slack app settings. `app/public/logos/slack.svg` is Slack's own logo, for the integration. Messages carry no `icon_url` or username override, as `app/hub/connectors/slack/delivery.test.ts` checks.

## After a change

Check light and dark at 16, 26, 30 and 38 px and the startup logo, copy `mark-small.svg` and the web exports to `app/public/`, and update the visual baselines.
