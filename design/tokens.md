# Design tokens (Outbox Labs assignment Figma)

Source: the seven screenshots in this folder (Figma export was disabled by the file owner, and
Inspect values were not copied). **Every value here was measured from the screenshots**, which are
1434 px wide for a 1440 px frame (a scale of 0.996, so sizes are within about 1 px).

- **Measured** = read straight from pixels (colours are exact; edges are exact to ±1 px).
- **Estimated** = inferred (font sizes come from glyph cap heights, radii from the corner curve).
  These are the values to check against Figma's Inspect panel if the result looks slightly off.

Frames are 1440 × 900, desktop only.

## Colours (measured)

| Token             | Hex       | Used for                                                           |
| ----------------- | --------- | ------------------------------------------------------------------ |
| `primary`         | `#4AA34C` | Login button fill; outline and text of Compose, Send, Done, links  |
| `primary-tint`    | `#E8F6EC` | Selected nav row, Google button, recipient chip fill               |
| `ink`             | `#111827` | Titles, row text, subject, user name                               |
| `ink-body`        | `#202838` | Email detail body text, attachment file name                       |
| `ink-soft`        | `#4C5463` | Italic P.S. line in the email detail                               |
| `muted`           | `#6C7180` | Secondary text: sender address, date, "to me", counts, labels      |
| `faint`           | `#9BA0AD` | Subject preview text, search placeholder                           |
| `placeholder`     | `#A1A1A1` | Compose placeholders ("recipient@example.com", "00")               |
| `icon`            | `#888888` | Compose toolbar icons (header icons `#CCD0D7`, star `#D2D5DC`)     |
| `field`           | `#F5F7F5` | Search bar, user card, login inputs                                |
| `field-neutral`   | `#F5F5F5` | Compose "From" select                                              |
| `editor`          | `#FAFAFA` | Compose body editor background                                     |
| `border`          | `#E5E7EA` | Login card, compose field underlines, input outlines               |
| `border-popover`  | `#E5E5E5` | Send Later popover outline                                         |
| `divider`         | `#F3F4F6` | List row separators                                                |
| `section-label`   | `#B6B6B6` | "CORE" label                                                       |
| `chip-border`     | `#4AA34C` | Recipient chips (1 px outline, fill `primary-tint`)                |
| `avatar-green`    | `#5BC660` | Letter avatar in the email detail                                  |
| `page`            | `#FFFFFF` | Page background                                                    |

### Status pills (measured)

| Status                   | Fill      | Border    | Text      | Icon      |
| ------------------------ | --------- | --------- | --------- | --------- |
| Scheduled (clock icon)   | `#FCEDD7` | `#F9D8AD` | `#BA411D` | clock     |
| Sent                     | `#F3F4F6` | `#E5E7EA` | `#616975` | none      |

The Figma shows only these two. The pills below are **not in the Figma**; they reuse the palette:

| Status   | Fill      | Border    | Text      | Reason                                              |
| -------- | --------- | --------- | --------- | --------------------------------------------------- |
| Deferred | `#FCEDD7` | `#F9D8AD` | `#BA411D` | Same family as Scheduled (it is still waiting)      |
| Sending  | `#E8F6EC` | `#4AA34C` | `#2F7A33` | Green family, "in progress"                         |
| Failed   | `#FEE2E2` | `#FECACA` | `#B91C1C` | Spec calls for red                                  |

### Email detail quote callout (measured)

Fill `#FEFCEA`, 4 px left bar `#F5C944`, 740 px wide.

## Typography (estimated)

Family: **Inter** (the glyph shapes match Inter; the logo "ONB" is a separate pixel face).
Sizes come from cap heights (Inter cap height is 0.727 em).

| Use                                   | Size  | Weight | Notes                                  |
| ------------------------------------- | ----- | ------ | -------------------------------------- |
| Login title "Login"                   | 38 px | 600    | cap height 28 px                       |
| Compose and detail page title         | 24 px | 400    | cap height 18 px                       |
| Compose inputs, detail body           | 16 px | 400    | "oliver.brown@domain.io", message text |
| Detail sender name                    | 16 px | 600    |                                        |
| Login button label, Google button     | 16 px | 400    |                                        |
| List row text, nav label, compose label | 14 px | 400/500 | selected nav is 500–600               |
| Subject in list row                   | 14 px | 500    | preview text is 14 px regular `faint`  |
| User name in sidebar                  | 14 px | 400    |                                        |
| Pill text, detail date, small meta    | 12 px | 400    |                                        |
| User email in sidebar, file size      | 11 px | 400    |                                        |
| "CORE" section label                  | 11 px | 400    | uppercase, `section-label`             |

## Shape (radius estimated, sizes measured)

| Element                  | Size                    | Radius   |
| ------------------------ | ----------------------- | -------- |
| Login card               | 496 × 494, 1 px border  | 12 px    |
| Login Google button      | 380 × 48                | 12 px    |
| Login input              | 380 × 56                | 10 px    |
| Login primary button     | 380 × 48                | 12 px    |
| Sidebar                  | about 258 px wide, 6 px inner padding | n/a |
| User card                | 235 × 55                | 16 px    |
| Compose button (sidebar) | 235 × 34, 1 px border   | pill     |
| Nav row (selected)       | 235 × 36                | 11 px    |
| Search bar               | 672 × 38                | pill     |
| List row                 | 56 px tall, 1 px divider | n/a     |
| Status pill              | about 22 px tall        | pill     |
| Compose "From" select    | 222 × 39                | 8 px     |
| Compose small input      | 70 × 39, 1 px border    | 8 px     |
| Compose editor           | 1040 × 475, fill `editor` | 12 px  |
| Editor toolbar           | 40 px tall, white       | pill     |
| Compose Send button      | 100 × 34, 1 px border   | pill     |
| Send Later popover       | 321 × 369, soft shadow  | 12 px    |
| Detail attachment card   | 210 wide                | 8 px     |

## Layout (measured)

- **Dashboard**: sidebar at the left (content from x = 6 to 241), then the list starting at
  x = 274. Search row at the top (search bar 672 px wide, then a filter icon and a refresh icon).
  Rows are 56 px high with a 1 px `divider`; row content starts at x = 298, the status pill at
  x = 506 and the subject follows the pill.
- **Compose and email detail**: no sidebar. The content column is 1040 px wide and centred
  (x = 192 to 1231). Compose labels sit at the left edge of the column and the fields start at
  x = 246. Header: back arrow and 24 px title on the left, actions on the right (Send button
  100 × 34 at the right edge, clock icon to its left).
- **Login**: card centred on the page (centre x = 716, y = 447). 58 px padding inside the card;
  Google button at y = 328, divider text at y = 403, inputs at y = 443 and 511, primary button
  at y = 595.
- **Logo**: a pixel-style "ONB" wordmark, 76 × 32, at the top-left of the sidebar (x = 16, y = 18).
  It cannot be exported (Figma export is disabled), so the app uses a text stand-in until the
  real SVG is placed at `apps/web/src/assets/logo.svg`.

## Copy taken from the Figma

Login: "Login", "Login with Google", "or sign up through email". Sidebar: "Compose", "CORE",
"Scheduled", "Sent". List: "To: <recipient>", search placeholder "Search". Compose: "Compose New
Email", "From", "To", "Subject", "Delay between 2 emails", "Hourly Limit", "Type Your Reply…",
"Upload List", "Send", "Send Later". Send Later popover: "Send Later", "Pick date & time",
"Tomorrow", "Tomorrow, 10:00 AM", "Tomorrow, 11:00 AM", "Tomorrow, 3:00 PM", "Cancel", "Done".
Detail: "to me", date as "Nov 3, 10:23 AM". Time in the list: "Tue 9:15:12 AM".
