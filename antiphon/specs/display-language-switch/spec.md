# Switch the display language under Preferences

## Goal

A user who wants Antiphon in another language finds the switch at the top of the page **Preferences**, and the menu of the chat says that it is there. Today it is only the setting `antiphon.displayLanguage`, in the long list of all settings (issue #106).

## Out of scope

- Chats that are open changing their language at once.
- Translating more: the settings pages (also this new section), the desktop app's window, notifications and other messages.
- An easier switch for the spoken language (`antiphon.language`, "Language I speak").
- New languages, or another meaning of the setting.

## Requirements

### R1: Preferences begins with the display language

**Scenario: In VS Code**
- Given `antiphon.displayLanguage` is `auto`
- When the user opens Preferences in VS Code
- Then the first section is "Display language", before "Look", with one list labeled "Show Antiphon in"
- And it offers, in this order: "The same as VS Code", "English", "繁體中文", "简体中文", "日本語", "Deutsch", and the first is chosen

**Scenario: In the desktop app**
- When the user opens Preferences there
- Then the section is the same, but the first choice is "The same as the Mac"

**Scenario: A language is added later**
- Given a language is in the setting but not in the list of the page, or has another name or place there
- When `npm test` runs
- Then a test fails

### R2: A choice is saved at once

**Scenario: The user chooses German**
- When the user chooses "Deutsch"
- Then `antiphon.displayLanguage` is `de`, `antiphon.language` is as before, and the list shows "Deutsch"

**Scenario: Back to automatic**
- Given the setting is `de`
- When the user chooses "The same as VS Code"
- Then the setting is `auto`

**Scenario: Changed elsewhere**
- Given Preferences is open
- When the setting is changed to `ja` in the full settings
- Then the list shows "日本語"

**Scenario: An unknown language**
- Given the user wrote `fr` into the settings file, which Antiphon treats like `auto`
- When they open Preferences
- Then the list shows the first choice, and the setting stays `fr` until they choose

**Scenario: It can't be saved**
- Given the settings file can't be written
- When the user chooses "Deutsch"
- Then the page says "Could not change the setting" with the reason, and keeps saying it until the page reads the settings again, and the list shows the language from before

### R3: The page says what the choice changes, and when

**Scenario: In VS Code**
- Then below the list is: "It counts for the chat and the menu behind the logo; these pages are in English. Chats that you open after a change use it. Reload the window to change the open ones and the menu."

**Scenario: In the desktop app**
- Then below the list is: "It counts for the chat; these pages are in English. Chats that you open after a change use it. Quit and reopen Antiphon to change the open ones."

### R4: The menus name the language

**Scenario: The gear in the chat**
- When the user opens the menu behind the gear
- Then the row Preferences says "Display language, look, voice, microphone and permissions", or "Display language, look, permissions and projects" in an app without a microphone
- And a click opens Preferences, as before

**Scenario: A row of its own behind the gear**
- When the user opens the menu behind the gear
- Then right after Preferences there is a row "Display language", described as "Show Antiphon in another language"
- And a click opens Preferences, where the display language is the first section

**Scenario: The menu behind the logo in VS Code**
- Then the tooltip of Preferences is "Display language, look, voice, microphone and permissions"

**Scenario: The chat is in another language**
- Given the chat is in German
- Then the row says "Anzeigesprache, Aussehen, Stimme, Mikrofon und Berechtigungen"

## Design

- `libs/shared/src/i18n/names.ts` (new): `LANGUAGE_NAMES: Record<Language, string>`, each language in its own words, in the order of the setting. It imports only the type from `languages.ts`. Not in `languages.ts` itself: that brings all translations, which the page would then load too.
- `libs/shared/src/preferences/api.ts`: `Preferences.displayLanguage: string`. `libs/core/src/preferences/handlers.ts`: `'auto'` for it in `USUAL`. Reading, saving and telling open pages then work as for the others.
- `libs/ui/src/hub/preferencesPage.ts`: a function `displayLanguage(p)` makes the section, with `section`, `field` and `select` (key `displayLanguage`) as `voice()` does. A value that isn't in `LANGUAGE_NAMES` shows as `auto`. `has('trustPage')` tells VS Code from the desktop app, as elsewhere on this page. A section of its own, because "Look" is about Home and workflows; first, so that it is seen without scrolling by someone who can't read the page well.
- In the same file, `set()` reads the settings again only if saving worked; if not, it calls `draw(now)`. Today it always reads them again, which clears the message at once and leaves the list on the choice that wasn't saved. This puts it right for all preferences of the page.
- `libs/ui/src/menus.ts` and `apps/vscode/src/panel/sideMenu.ts`: the new descriptions. In each file of `libs/shared/src/i18n/words/`, they replace the two old texts:

  | | with voice | without |
  |---|---|---|
  | `zh-TW` | 顯示語言、外觀、語音、麥克風和權限 | 顯示語言、外觀、權限和專案 |
  | `zh-CN` | 显示语言、外观、语音、麦克风和权限 | 显示语言、外观、权限和项目 |
  | `ja` | 表示言語、外観、音声、マイク、権限 | 表示言語、外観、権限、プロジェクト |
  | `de` | Anzeigesprache, Aussehen, Stimme, Mikrofon und Berechtigungen | Anzeigesprache, Aussehen, Berechtigungen und Projekte |

- The row of its own in `menus.ts` uses `page()` like the others, with the tab `preferences`. The menu behind the logo gets none. Its texts, new in each file of words:

  | | Display language | Show Antiphon in another language |
  |---|---|---|
  | `zh-TW` | 顯示語言 | 以其他語言顯示 Antiphon |
  | `zh-CN` | 显示语言 | 以其他语言显示 Antiphon |
  | `ja` | 表示言語 | Antiphon を別の言語で表示 |
  | `de` | Anzeigesprache | Antiphon in einer anderen Sprache anzeigen |

- `apps/vscode/package.json` stays as it is: VS Code needs the names there, so a test compares them with `LANGUAGE_NAMES`.
- Nothing for other laptops or the phone: for a project on another laptop, this setting already goes to the one where the user sits (`OF_USER` in `apps/desktop/src/main/laptops/calls.ts`), and a phone can't open Preferences.
- Docs: in `docs/guide.md`, the row **Preferences** of the pages names the display language, and the row of `antiphon.displayLanguage` says that it is at the top of Preferences, and what `auto` and a change mean in the desktop app. In `CHANGELOG.md`, the entry "The chat in your language" says to choose one at the top of **Preferences**. In `docs/development.md`, the steps for a new language also name `names.ts`. The README GIFs don't show this page or menu.

Tests, run by `npm test` unless it says otherwise:

- `test/unit/home.test.ts`: R1 in VS Code, R2 (all but the save through the app), R3 in VS Code. `PREFERENCES` gets `displayLanguage: 'auto'`.
- `test/unit/twoApps.test.ts`: the section is first in both apps; the first choice and the text below for the app that isn't VS Code.
- `test/unit/window.test.ts`: `preferences.set` with `{ displayLanguage: 'de' }` saves only that, and `preferences.read` gives `auto` if nothing was chosen.
- `test/unit/i18n.test.ts`: the values and names of the setting, without `auto`, are the entries of `LANGUAGE_NAMES` in the same order. It already finds missing translations.
- `test/unit/panel.test.ts`: both rows in the menu behind the gear, with and without a microphone, and in German; a click on each opens Preferences. The tooltip in VS Code uses the same text, and `test/vscode/extension.ts` checks it in `rows()`, with `npm run test:vscode`.

## Decided

- The menu behind the gear also gets a row of its own, "Display language", that leads to Preferences (the user, 2027-01-02).

## Pull requests

- [x] **1: Switch the display language under Preferences** (R1 to R4)
  - Files: all that Design names, with their tests and docs
  - Needs: nothing
