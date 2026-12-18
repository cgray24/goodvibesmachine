# STYLE.md: keeping the screens consistent

The look is a **cel-shaded TV game show**: thick ink outlines, hard drop shadows, chunky gold buttons, purple sunburst stage, candy-colored gumball characters. Every screen (landing, machine, wheel, moderator station, sheets) should feel like the same show.

## Colors

| Token | Hex | Use |
| --- | --- | --- |
| `--ink` | `#1d0b36` | All outlines, text on light surfaces, drop shadows |
| `--purple` | `#2A1060` | Stage background |
| ray | `#3A1A80` | Alternate sunburst rays |
| `--violet` | `#4A2496` | Secondary buttons (`.pill`), links |
| `--gold` / `--gold-d` | `#FFC531` / `#E08A00` | Primary button (two-tone, split at 56%), headline fill, marquee frame |
| gold light | `#FFE69A` | Bulbs, highlights |
| `--pink` | `#FF3B6E` | Ribbons, close buttons, toasts, danger/closed states |
| deep pink | `#B5163A` / `#C42A55` | Ribbon tails, error text |
| `--cream` | `#FFF6E5` | Sheets, drawers, cards |
| `--muted` | `#6b5a8a` | Secondary text on cream |
| sand | `#F6DDB4` | Drawer footer |
| success | `#1E8A3A` (text), `#4BD04B` (dot) | Available, open, connected |

Track stripes in the ride: `#FF4F7B #7A4DFF #2D6BFF #FFB21E #14B3A3 #F0723A`.

## Type

Three fonts ship in `public/fonts/` (and embedded in team.html and wheel.html). All cover full ASCII.

- **GVDisplay** (900): headlines and primary buttons. Uppercase for buttons. Gold fill + ink stroke via `.show`, or white fill + ink stroke for `.cta`.
- **GVCond** (900, condensed): names and labels that need to be loud but narrow: buddy names, team names, card titles. Uppercase, letter-spacing ~.04em.
- **GVUI** (100 to 900): everything else. Small labels are 800 weight, 12 to 14px, uppercase, letter-spacing .12 to .2em, color `--muted`.

Outlined text uses `-webkit-text-stroke` + `paint-order: stroke fill` so the stroke sits behind the fill.

## Building blocks (reuse these classes)

- **`.ribbon`**: pink label with ink border and 4px shadow, uppercase GVUI 800, wide tracking. Every sheet starts with one ("TELL ME SOMETHING GOOD", "NEW CONTESTANT", "WELCOME BACK"...).
- **`.show`**: GVDisplay headline, gold with ink stroke and a short ink text-shadow.
- **`.cta`**: the big gold pill button. 5px ink border, `0 8px 0 ink` shadow plus an inner white highlight; on press it moves down 6px and the shadow shrinks. One per sheet.
- **`.pill`**: smaller violet pill, white uppercase text, 4px border, 5px shadow. Pink for exit/danger, green for "open".
- **`.close`**: round pink button with a white X, top-right of sheets.
- **`.sheet`** inside **`.overlay`**: cream card, 6px ink border, 30px radius, `0 14px 0 ink` shadow, pops in. Overlay dims the stage with `rgba(16,4,38,.62)`.
- **Inputs**: white, 4px ink border, 16 to 18px radius, faint inset top shadow; focus = 4px gold ring. Address inputs use `.slugbox` with the host shown as a muted prefix.
- **`.hint` / `.msg`**: small helper text under fields; green when good, deep pink when bad.
- **Toasts**: pink pill at the bottom, ink border.

Every raised thing has a **hard, offset ink shadow** (no blur) and gets pushed down on `:active`. Corners are generous (14 to 36px).

## The buddies

Six gumball characters. Names, flavors and personalities are fixed; use them consistently in copy.

| Buddy | Flavor | Epithet | Carries | Ball | Panel |
| --- | --- | --- | --- | --- | --- |
| Speckles | Birthday Cake | the giggler | silly wins, pure joy | `#FFFDF9` | `#FF4F7B` |
| Bubbles | Classic Bubblegum | the cheerleader | everyday kindness | `#FF6B9D` | `#7A4DFF` |
| Zest | Sour Lemon | the hype-maker | tough days beaten, proud wins | `#FFE600` | `#2D6BFF` |
| Breeze | Peppermint Swirl | the calm friend | peaceful moments, gratitude | `#2EC4B6` | `#FFB21E` |
| Pip | Hot Cinnamon | the sparkplug | big news, milestones | `#E63946` | `#14B3A3` |
| Mallow | Toasted Marshmallow | the cozy pal | comfort, family, pets | `#FAF0CA` | `#F0723A` |

Full art definitions are in `BUDDIES` in team.html and wheel.html. Draw them with the shared canvas helpers there; on pages without canvas (landing) simple CSS balls with ink outline, shine dot, two eyes and a smile are fine.

## Stage and layout

- Background: purple with a slowly rotating 24-ray sunburst, a stepped dark vignette, and twinkling 4-point gold sparkles.
- Big moments sit in a **marquee**: gold frame, ink outline, chasing bulbs.
- Team identity: the team name goes on the ribbon (wheel) or in a white pill badge with the round logo, top center (machine). Sound sits bottom-left and the gear (moderator station) bottom-right over the pile. The wheel has a gold + ADD button top right. Hide all of this chrome during full-screen animations (`body.riding`).
- Tabs inside a sheet (moderator station): folder-style tabs in GVCond on a 4px ink baseline; the selected tab is white, others sand. Filter buttons inside a tab are `.tabs .pill` (selected = ink with gold text).
- Settings rows: label column (small muted caps) and a control column, separated by dashed lines. On/off choices use the `.switch` segmented toggle (green OPEN / pink CLOSED).
- Mobile first-class: check 390px wide. Sheets go edge to edge (16px padding), two-column fields stack.
- Respect `prefers-reduced-motion`: stop the sunburst, bobbing and sparkles.

## Holiday edition (Good Vibe Memories)

Same show, dressed for the holidays: the purple sunburst stays, plus falling snow (canvas), a string of colored lights across the top (`#FF3B4E #3FCB7A #FFC531 #3D8BFF #FF6BD0 #FF8A1F`, ink outlines), a wooden table with a red/green tartan cloth, a snow cap and holly, and little snow caps on the title's capitals. Each bulb's glow is centered on the glass and fades to transparent. Photos are white polaroids with ink outlines; notes are lined paper (`#FFF8E7 #FFF1A8 #DDF5E5 #FFE1E8 #E2EEFF`) with a strip of tape. A photo's optional note is a small sticky of the same paper tucked against the polaroid's right side, overlapping it a little. Captions and notes use **GVHand** (Caveat). ADD A PHOTO is a red `.cta`, ADD A NOTE a green one. Copy says "memory" for an entry and "the table" for where they live.

## Copy voice

Warm, short, game-show cheerful, never snarky. Buttons shout in caps ("DISPENSE!", "SPIN!", "TAKE ME THERE!"). Errors say what happened and what to do, in a full sentence, with no codes. Say "good thought" or "vibe" for an entry, "the pile" for where they live, "moderator station" for admin.
