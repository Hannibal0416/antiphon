# Color pairs for Choir walk and Ink walk

## Goal

In the desktop app, only the style “Two choirs” can be shown in eight color pairs; “Choir walk” and “Ink walk” are always violet (issue 105). Their users can now choose one of the same eight pairs, or stay with violet.

## Out of scope

- Fonts, spacing, shapes, parts and drawings of the two walks. Only colors change.
- “Two choirs” and “Plain”, VS Code, and the phone page. They look as before.
- New pairs, or colors that the user mixes.
- A second color in the drawings. Each walk is still drawn with one pen.
- The small preview pictures of the looks under **Preferences**. They stay violet.

## Requirements

### R1: The walks have a choice of colors of their own

The settings have a new row **Walk colors**, right below **Colors**. It has nine samples: **Violet**, then the eight pairs with the names and the order they have in **Colors**. Each sample shows its ink on the left and its paper on the right, as they are in the light or in the dark at that moment. The choice counts for both walks, in all projects, and is still there after a restart. It doesn't change **Colors**, and the other way round.

**Scenario: A pair is chosen**
- Given the style “Choir walk” in Violet, and **Colors** is “Navy and coral”
- When the user presses “Forest and rose” under **Walk colors**
- Then the window and its open pages are in Forest and rose at once, without loading again
- And “Ink walk” is in Forest and rose too, and “Two choirs” still in Navy and coral

**Scenario: Another style is in use**
- Given the style “Two choirs” in “Black and paper”
- When the user presses “Plum and mint” under **Walk colors**
- Then nothing looks different until they choose one of the walks

**Scenario: A project on another laptop**
- Given a project that is on the user's other laptop, where **Walk colors** is “Wine and peach”, and here it is “Indigo and lime”
- When its chat is shown here in “Ink walk”
- Then it is in Indigo and lime

### R2: Nobody's look changes by itself

Violet is the usual choice, with exactly the colors of today.

**Scenario: After the update**
- Given a settings file with `"style": "walk"` and `"colors": "rose"`, and nothing about the new setting
- When the new version starts
- Then everything is violet as before: ink `#3e22ac` on `#f8f4f1` in the light, `#cbc2ff` on `#161039` in the dark

**Scenario: A value that isn't there**
- Given a settings file with `"walkColors": "gold"`
- When the app starts in “Ink walk”
- Then it is violet, and the sample of Violet is the chosen one

### R3: One pen, in the two colors of the pair

A pair has a night color and a day color. In the light, the pen writes in the night color, on paper with a pale tint of the day color. In the dark it is the other way round: the pen writes in the day color, on paper in the night color. All that is violet today follows: lines, hatching, buttons, links, text, and what lies behind a dialog. Only errors and the sign of the microphone keep their red.

**Scenario: Forest and rose**
- Given “Choir walk” in “Forest and rose”
- When the Mac is in the light
- Then the ink is `#044a2c`, a dark green, and the paper `#fff0f5`, a pale rose
- And when it changes to the dark, the ink is `#ffb3cb`, rose, and the paper `#042112`, a dark green

**Scenario: A question over the window**
- Given “Ink walk” in “Teal and sun”, in the light
- When a dialog is open, and the pointer is on its main button
- Then the button is a darker teal, its text can be read, and neither it nor the shade behind the dialog is violet

### R4: Everything can be read

In Violet and each pair, in the light and in the dark, each of these has a contrast of at least 4.5, and the script that makes the colors refuses one that hasn't:

- text, dim text, ink, error text and the gray text of an empty field, on each of the three grounds: paper, sheet (cards, fields, dialogs) and side bar
- dim text on a chosen row of each ground (13 % ink over it)
- text on ink, also while the pointer is on a button
- error text on its own ground
- the two kinds of writing on the road, on its paper

**Scenario: A day color that is too dark**
- Given someone changes the day color of “Cocoa and sky” in the script to `#3a3a3a`
- When they run it
- Then it writes no file, and says which text on which ground is hard to read, in which pair, with the contrast it has and needs

### R5: All parts follow at once

A new choice reaches the strip above a chat, the faces beside the answers, Home as a drawing and in 3D, the hub, dialogs, menus, and terminals, also in windows of their own.

**Scenario: Home in 3D**
- Given Home is shown in 3D in “Ink walk”, and the user has gone along the road
- When another pair is chosen
- Then the same scene is drawn in the new colors, seen from the same place, also if it was resting

**Scenario: A terminal with output**
- Given “Choir walk” in Violet, and a terminal that printed `one`
- When “Cocoa and sky” is chosen
- Then the ground and the text of the terminal have the new colors, and `one` is still there

### R6: VS Code, the phone and the other styles stay as they are

**Scenario: The looks of Home in VS Code**
- Given the look “Ink walk” or “Choir walk” in VS Code
- When Home is opened in a light and in a dark theme
- Then the road is violet as today, and there is no setting for its colors

**Scenario: Two choirs and the phone**
- When the colors are made again
- Then `choirs-colors.css` and `paper.css` are the same, byte for byte, and the phone page still has Black and paper

## Design

**The setting and the attribute**
- `libs/shared/src/desk/style.ts`: `Style` gets `walkColors: string`, one of the new `WALK_COLORS = { violet: 'Violet', ...COLORS }`. `attributesOf` gives `pen: walkColors` for `walk` and `ink`, where it was `''`. So a page has `data-pen="rose"`, and every rule that looks for `[data-pen]` goes on working.
- Not `data-colors` for the walks: that would bring the colors and the `--vscode-…` names of “Two choirs”, and both sets of rules would count the same.
- Not one setting for all three styles: its usual value is `paper`, so every walk would turn black with the update, and Violet has no meaning in “Two choirs”.
- `apps/desktop/src/main/settings.ts`: `walkColors`, default `violet`, described as “For the styles “Choir walk” and “Ink walk”.”, and `style` passes it on. `main/laptops/calls.ts`: in `OF_USER`. `libs/ui/src/desk/state.ts`: in the first state. `main/page.ts` and `libs/ui/src/app.ts` need no change, as they write what `attributesOf` says.
- `libs/ui/src/desk/settings.ts`: `colorsRow` draws both rows. A sample of the new one has `data-pen` in place of `data-colors`. `apps/desktop/styles/choirs.css`, where `.sample` is, gets `.sample[data-pen]`: ink and paper, with a line of ink around them.

**The colors** are made by `scripts/colorPairs.mjs` in a third file, `apps/desktop/styles/walk-colors.css`, which `theme.css` links before `walk.css`. Each of the nine has one rule for the light and one for the dark, for `[data-pen="<id>"][data-pen]` and for `.road` inside it. That counts more than what `road.css` says for `.road`, in whichever order the files are loaded, and it also works on a sample. `road.css` stays as it is, as VS Code has only that.

Violet is in the script with the values of today written out. The pairs are worked out from `PAIRS`, where `L C h` is `night`:

| Name | In the light | In the dark |
| --- | --- | --- |
| `--paper`, `--sheet`, `--side` | `day` mixed with 80, 90 and 68 % white; for `paper`, whose day is pale already, 30, 65 and 0 % | `color(0.22 / 0.265 / 0.19, C * 0.9, h)` |
| `--ink`, and `--inkc` as `r, g, b` | `color(0.36, min(0.15, C * 1.8), h)`; for `paper` `color(L, C, h)` | `day` |
| `--inkHover` (a button under the pointer) | as the ink, with a lightness of 0.28; for `paper` `color(0.36, C, h)` | `day` with 35 % white |
| `--onInk` | `--sheet` | `--paper` |
| `--fg`, `--written` | `color(0.23, min(0.07, C), h)` | `color(0.94, 0.018, h)` |
| `--dim`, `--written2`, `--ph` (empty fields) | `readable(0.5, 0.04, h, side, 6.2, -0.01)` | `readable(0.76, 0.03, h, sheet, 5.5, 0.01)` |
| `--red`, `--redGround` | `#b3261e`, `#f7e2df` | `#ff9a8a`, `color(0.32, 0.08, 25)` |
| `--shade` (behind a dialog) | `color(L, C, h)`, 45 % of it | the same |

- All of these were tried: they pass R4 in all eight pairs. The lowest contrast of the ink on a ground is 7.0, for “Navy and coral” in the dark.
- The full day color as paper, as on the day side of “Two choirs”, would be tiring behind a whole chat. The ink is a little lighter and stronger than the night color, or it would look black in thin lines.
- In “Navy and coral” in the dark, the red of errors is close to the ink. It is so in “Two choirs” too, and every error also says in words what it is.

`apps/desktop/styles/walk.css` no longer has the colors of the pen and the paper, only what is made from these names: `--vscode-button-hoverBackground: var(--inkHover)`, `--vscode-input-placeholderForeground: var(--ph)`, `--vscode-sideBar-background: var(--side)`, the reds from `--red` and `--redGround`, `dialog::backdrop` from `--shade`. Its block for the dark keeps only `--vscode-widget-shadow`, and the pale white over a hovered answer stays.

**Home:** `libs/ui/src/hub/looks/scene/look.ts` also watches `data-pen`, and counts it in `what`, by which it knows that the 3D scene has to be drawn again. The drawing, the strip and the faces get their colors from the styles, and 3D reads them from the page each time. Terminals already follow every attribute of the page.

**Tests**
- `test/unit/choirs.test.ts`: the third file is as the script makes it; each of `WALK_COLORS` has both rules; the attributes; the samples of both rows, and that a press sends `{ type: 'setting', name: 'walkColors', value: 'rose' }`.
- `test/unit/road.test.ts`: R4 for all nine from the made file; the values of R2 and R3; Violet there is the same as in `road.css`; `walk.css` has no `#` color but the shadow for the dark; Home in 3D is drawn again when `data-pen` changes, by the same scene.
- `test/unit/colorPairs.test.ts` (new): a copy of the script in a temporary folder, with the dark day color of R4, ends with an error and writes nothing.
- `test/unit/desktopMain.test.ts`: the usual value, an unknown one, and `data-pen="rose"` in a page from its first moment on, with `style: 'walk'`. `desktopLaptops.test.ts` already fails if the setting is in no list.
- `test/desktop/app.test.ts`: in the real app, choose a pair in “Choir walk”. The strip, Home's `--c-pen`, a dialog, a terminal and “Two choirs” afterwards are as in R1, R3 and R5, in the light and in the dark.
- `test/helpers/desk.ts`: `walkColors: 'violet'` in `STYLE`.

## Decided by the user

- The walks have a choice of colors of their own, so that nobody's look changes and Violet stays.
- In the light, the paper is a pale tint of the day color, not the full color.

## Pull requests

- [x] **1. Choir walk and Ink walk in eight color pairs** (R1 to R6)
  - Changes: `scripts/colorPairs.mjs`, `apps/desktop/styles/walk-colors.css` (new, made by it), `walk.css`, `theme.css` and `choirs.css` next to it, `libs/shared/src/desk/style.ts`, `apps/desktop/src/main/settings.ts`, `apps/desktop/src/main/laptops/calls.ts`, `libs/ui/src/desk/settings.ts`, `libs/ui/src/desk/state.ts`, `libs/ui/src/hub/looks/scene/look.ts`, and the tests above
  - Docs: `docs/development.md` (“The desktop app”: the pairs of the walks, and where they are made), the sentence in `CLAUDE.md` that names the files of the script, and an entry in `CHANGELOG.md` under “Not released yet”. `docs/guide.md` doesn't describe the styles of the app, so it stays.
  - Needs: nothing. It is one, as the setting, the colors and the row are of no use without each other.
