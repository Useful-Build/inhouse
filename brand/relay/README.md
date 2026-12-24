# Inhouse by Useful Build

Relay is the approved Inhouse symbol. The product name remains Inhouse. Useful Build retains its studio logo. This directory holds the source artwork and exports, outside the public bundle.

![Inhouse by Useful Build](web/social.png)

## Choose an asset

| Placement | File | Use |
| --- | --- | --- |
| App, sidebar, agent signature | [Inline mark](marks/inline.svg) | Inherit the foreground with currentColor inside the component. |
| Slack app profile | [1024 px PNG](slack/inhouse-bot-1024.png) · [SVG master](slack/inhouse-bot.svg) | White on sapphire in both themes. Upload the full square with no additional padding. |
| Product header | [Light surface](lockups/horizontal-on-light.svg) · [Dark surface](lockups/horizontal-on-dark.svg) | Horizontal symbol and name. |
| Studio and partner pages | [Light surface](lockups/endorsed-on-light.svg) · [Dark surface](lockups/endorsed-on-dark.svg) | Include the Useful Build credit. |
| Narrow layout | [Light surface](lockups/stacked-on-light.svg) · [Dark surface](lockups/stacked-on-dark.svg) | Centered stacked artwork. |
| Text only | [Light surface](lockups/wordmark-on-light.svg) · [Dark surface](lockups/wordmark-on-dark.svg) | Outlined Geist lettering. |
| Other profiles | [Light](avatars/light-512.png) · [Dark](avatars/dark-512.png) | Neutral square crops. |
| Browser and mobile | [Web exports](web/) | SVG favicon with 16, 32 and 48 px fallbacks, Apple touch 180, 192 and 512 px icons, separate maskable 512. |
| Social link preview | [1200 × 630 PNG](web/social.png) · [SVG](web/social.svg) | Branded share image. |

## Artwork

Use the [marks](marks/) directory for transparent single-color assets. The suffix describes the surface behind the artwork. Use black or white for one-ink reproduction. Preserve the 32-unit viewBox. Leave at least one dot diameter around stand-alone marks in marketing. Use the supplied padding for avatars. Avoid outlines, shadows and extra containers. Below 14 px use a larger slot. Keep the name as live text in the app.

[Token snapshot](tokens.json) records the relevant values from app/src/index.css at ff2ca02a4. That stylesheet remains authoritative. Use foreground for chrome, brand for agent signals and muted-foreground for the studio credit. Geist Semibold at −0.025em is the display wordmark. The sidebar retains its existing −0.01em tracking. Outlined SVGs require no installed fonts.

## Where the app uses it

- `InhouseMark` in app/src/ui/index.tsx draws the shapes from marks/inline.svg (app/src/ui/relay.ts) in the parent's color. It signs the sidebar, collapsed rail, top bar, activity, routines, previews and the agent's cards. `AgentMark`, the three loading dots, is separate.
- app/public/favicon.svg, favicon-16.png, favicon-32.png, favicon-48.png and apple-touch-icon.png are copies from web/, linked in app/index.html. The other web exports are wired only when their metadata is used.
- The startup logo (app/src/shell/Handoff.tsx) is [handoff/](handoff/README.md) as React, on the same paths (app/src/ui/relay.ts).
- The Inhouse Slack app's picture is set by hand: upload slack/inhouse-bot-1024.png under Basic Information in Slack app settings. app/public/logos/slack.svg is Slack's own logo, for the integration. Messages carry no icon_url or username override, as app/hub/connectors/slack/delivery.test.ts checks.
- After a change, check light and dark at 13, 14, 16 and 22 px, and update the visual baselines.
