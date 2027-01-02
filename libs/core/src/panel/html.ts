import type { AppHas } from '@antiphon/shared/app';
import { displayLanguage } from '../i18n';
import { WORDS, type Language } from '@antiphon/shared/i18n/languages';
import { fill, translator, type Words } from '@antiphon/shared/i18n/translate';
import { host } from '../host';
import { aboutApp, escaped } from '../page';

export interface PageOptions {
  css: unknown;
  script: unknown;
  cspSource: string;
  nonce: string;
  /** In the editor area, which is wider than a side bar. */
  inTab: boolean;
  /** Colors for an app that gives its pages none. */
  theme?: string;
  /** Where it is shown, if that isn't the app of this window. */
  app?: { name: string; has: AppHas };
  /** Instead of the one of this window. */
  language?: Language;
}

/** The words for the page, as data that isn't run. No text in it can end the element. */
export const wordsElement = (words: Words): string => `<script type="application/json" id="words">${JSON.stringify(words).replaceAll('<', '\\u003c')}</script>`;

/** The panel's page. libs/ui/src fills it. */
export function pageHtml(o: PageOptions): string {
  const app = o.app ?? host().app;
  const language = o.language ?? displayLanguage();
  const { tr } = translator(WORDS[language]);
  const say = escaped;
  const named = (text: string) => `title="${say(text)}" aria-label="${say(text)}"`;
  return `<!doctype html>
<html lang="${language}" ${aboutApp(app)}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${o.cspSource}; img-src data:; ${o.theme ? `font-src ${o.cspSource}; ` : ''}script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
${o.theme ? `<link rel="stylesheet" href="${o.theme}">\n` : ''}<link rel="stylesheet" href="${o.css}">
<title>Antiphon</title>
</head>
<body${o.inTab ? ' class="tab"' : ''}>
<header id="top">
  <button type="button" class="tool" id="who" aria-haspopup="menu">
    <svg class="claude" viewBox="0 0 16 16"><path d="M8 2.5v11M3.2 5.25l9.6 5.5M12.8 5.25l-9.6 5.5"/></svg>
    <svg class="copilot" viewBox="0 0 16 16"><path d="M8 2l6 6-6 6-6-6z"/></svg>
    <svg class="codex" viewBox="0 0 16 16"><path d="M8 2l5.2 3v6L8 14l-5.2-3V5zM6 6.3L7.7 8 6 9.7M8.8 9.7h1.9"/></svg>
    <svg class="antigravity" viewBox="0 0 16 16"><path d="M2.5 13.5C5 13.5 6 2.5 8 2.5s3 11 5.5 11"/></svg>
    <svg class="grok" viewBox="0 0 16 16"><path d="M13.5 2.5l-11 11M10.9 4.2A4.8 4.8 0 0 0 4.2 10.9M5.1 11.8A4.8 4.8 0 0 0 11.8 5.1"/></svg>
    <svg class="opencode" viewBox="0 0 16 16"><path d="M3.5 2.5h9v11h-9zM6.5 5.5h3v5h-3z"/></svg>
    <svg class="pi" viewBox="0 0 16 16"><path d="M2.5 4.5h11M5.5 4.5v9M10.5 4.5v7q0 2 2 2"/></svg>
    <span id="whoName">Claude</span>
    <svg class="arrow" viewBox="0 0 16 16"><path d="M5 6.5l3 3 3-3"/></svg></button>
  <span id="chatKind">${say(tr('Regular chat'))}</span>
  <button type="button" class="tool needsMac" id="team" ${named(tr('Use an agent team instead of a regular chat'))} aria-haspopup="menu">
    <svg viewBox="0 0 16 16"><circle cx="8" cy="4.5" r="2"/><path d="M4.5 12.5v-1a3.5 3.5 0 0 1 7 0v1"/><circle cx="2.9" cy="6.6" r="1.4"/><circle cx="13.1" cy="6.6" r="1.4"/><path d="M1 12v-.6a2.2 2.2 0 0 1 2-2.2M15 12v-.6a2.2 2.2 0 0 0-2-2.2"/></svg></button>
  <button type="button" class="tool needsMac" id="settings" ${named(tr('Sub-agents, workflows, project board and settings'))} aria-haspopup="menu">
    <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/><path d="M6.9 1.5h2.2l.4 1.9 1.2.5 1.6-1.1 1.6 1.6-1.1 1.6.5 1.2 1.9.4v.8l-1.9.9-.5 1.2 1.1 1.6-1.6 1.6-1.6-1.1-1.2.5-.4 1.9H6.9l-.4-1.9-1.2-.5-1.6 1.1-1.6-1.6 1.1-1.6-.5-1.2-1.9-.4V6.9l1.9-.4.5-1.2-1.1-1.6 1.6-1.6 1.6 1.1 1.2-.5z"/></svg></button>
</header>
<main id="log">
  <p class="hint needsVoice">${fill(say(tr('Click the microphone and just talk. Pause for a moment and {0} answers out loud. Say {1}"stop"{2} to interrupt, or {1}"goodbye"{2} to end.')), '<span id="hintName">Claude</span>', '<i>', '</i>')}</p>
</main>
<div id="toEndPlace"><button type="button" id="toEnd" hidden>
  <svg viewBox="0 0 16 16"><path d="M8 3v10M4 9l4 4 4-4"/></svg></button></div>
<section id="ask" aria-live="polite" hidden></section>
<form id="form">
  <div id="menu" role="menu" hidden></div>
  <div id="status" role="status" hidden><span id="dot"></span><span id="label"></span></div>
  <div id="shared" role="status" hidden></div>
  <div id="sharing" role="status" hidden><span class="live"></span><span id="sharingLabel"></span><button type="button" id="stopSharing">${say(tr('Stop sharing'))}</button></div>
  <div class="chips"><span id="branch" hidden><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 6.7c0 2.6-3 2.3-5 3.2"/></svg><span id="branchName"></span></span><span id="editorChip"></span><span id="chips"></span><button type="button" class="needsMac" id="changes" title="${say(tr('Compare the edited files with how they were before'))}" hidden></button></div>
  <div id="write"><textarea id="input" rows="1" placeholder="${say(!app.has.mac ? tr('Type, / for your workflows') : app.has.voice ? tr('Talk or type, / for commands, @ for files') : tr('Type, / for commands, @ for files'))}" aria-label="${say(tr('Message'))}"></textarea>
    <button type="button" id="take" title="${say(tr('Use the suggested answer. You can change it before you send it'))}" aria-label="${say(tr('Use the suggested answer'))}" hidden>${app.has.mac ? 'Tab' : say(tr('Use'))}</button></div>
  <div class="bar">
    <button type="button" class="tool needsMac" id="add" title="${say(tr('Add files to your next message (spoken or typed)'))}" aria-label="${say(tr('Add files'))}" aria-haspopup="menu">
      <svg viewBox="0 0 16 16"><path d="M8 2.5v11M2.5 8h11"/></svg></button>
    <button type="button" class="tool needsScreen" id="screenshot" title="${say(tr('Add a screenshot of this {0} window to your next message', app.name))}" aria-label="${say(tr('Add a screenshot'))}">
      <svg viewBox="0 0 16 16"><path d="M1.5 5.5a1 1 0 0 1 1-1h2l1.2-2h4.6l1.2 2h2a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/><circle cx="8" cy="8.75" r="2.4"/></svg></button>
    <button type="button" class="tool" id="comment" ${named(tr('Freeze the screen, and comment on what you click'))}>
      <svg viewBox="0 0 16 16"><path d="M7 11.5H5.5L3 14v-2.5H2.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1V7"/><path d="M9 8l5.5 2-2.4 1L11 13.5z"/></svg></button>
    <button type="button" class="tool needsScreen" id="share" ${named(tr('Share a window or your screen'))}>
      <svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="9" rx="1.5"/><path d="M5.5 14h5M8 9.5v-4M6.2 7.2L8 5.4l1.8 1.8"/></svg></button>
    <button type="button" class="tool" id="slash" ${named(tr('Slash commands'))} aria-haspopup="menu">
      <svg viewBox="0 0 16 16"><rect x="1.5" y="1.5" width="13" height="13" rx="3"/><path d="M9.5 5l-3 6"/></svg></button>
    <button type="button" class="tool" id="usage" ${named(tr('Context and plan usage'))} aria-haspopup="dialog" hidden>
      <svg viewBox="0 0 16 16"><circle class="track" cx="8" cy="8" r="6"/><circle class="used" cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"/></svg></button>
    <button type="button" class="tool" id="chat" title="${say(!app.has.mac ? tr('Agent map and usage') : app.has.claudePanel ? tr('Conversation: new, switch, or open in Claude Code') : tr('Conversation: new, switch, rewind or fork'))}" aria-label="${say(tr('Conversation'))}" aria-haspopup="menu">
      <svg viewBox="0 0 16 16"><path d="M2 3.5h12v8H7.5L4.5 14v-2.5H2z"/></svg></button>
    <button type="button" class="tool" id="agents" aria-haspopup="dialog" hidden>
      <svg viewBox="0 0 16 16"><circle cx="2.2" cy="8" r="1.3"/><circle cx="8" cy="8" r="2.8"/><circle cx="13.8" cy="8" r="1.3"/></svg><span id="agentCount"></span></button>
    <button type="button" class="tool" id="model" title="${say(tr('Model and effort'))}" aria-haspopup="menu"><span id="modelName">${say(tr('Default model'))}</span> <span id="effortName" class="dim"></span></button>
    <span class="grow"></span>
    <span id="cache" class="dim" hidden></span>
    <span class="split needsVoice">
      <button type="button" class="tool" id="mic" aria-label="${say(tr('Microphone'))}">
        <svg viewBox="0 0 16 16"><rect x="5.75" y="1.5" width="4.5" height="8" rx="2.25"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"/><path class="slashed" d="M2.5 2l11 12"/></svg></button>
      <button type="button" class="tool caret" id="micMenu" ${named(tr('Voice options'))} aria-haspopup="menu">
        <svg viewBox="0 0 16 16"><path d="M5 6.5l3 3 3-3"/></svg></button>
    </span>
    <button type="button" class="tool" id="mode" title="${say(tr('What the agent may do without asking'))}" aria-haspopup="menu">${say(tr('Ask first'))}</button>
    <button type="submit" id="send" ${named(tr('Send'))}>
      <svg viewBox="0 0 16 16"><path class="arrow" d="M8 13V3M4 7l4-4 4 4"/><rect class="square" x="4.5" y="4.5" width="7" height="7" rx="1"/></svg></button>
  </div>
</form>
<dialog id="usageDialog" aria-labelledby="usageTitle">
  <div class="dialogBody">
    <div class="dialogHead">
      <h2 id="usageTitle">${say(tr('Context usage'))}</h2>
      <button type="button" class="tool" id="usageClose" ${named(tr('Close'))}>
        <svg viewBox="0 0 16 16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>
    </div>
    <div class="summary">
      <div><div id="usageModel"></div><strong id="usageTotal">${say(tr('Loading…'))}</strong></div>
      <button type="button" class="needsMac" id="compact" title="${say(tr('Summarize older messages to free up space'))}">${say(tr('Compact'))}</button>
    </div>
    <div id="usageBar" aria-hidden="true"></div>
    <table>
      <thead><tr><th scope="col">${say(tr('Category'))}</th><th scope="col">${say(tr('Tokens'))}</th><th scope="col">%</th></tr></thead>
      <tbody id="usageRows"></tbody>
    </table>
    <h3>${say(tr('Plan limits'))}</h3>
    <div id="planLimits"></div>
  </div>
</dialog>
<dialog id="mapDialog" aria-labelledby="mapTitle">
  <div class="dialogBody">
    <div class="dialogHead">
      <button type="button" class="tool" id="mapBack" ${named(tr('Back'))} hidden>
        <svg viewBox="0 0 16 16"><path d="M10 3L5 8l5 5"/></svg></button>
      <h2 id="mapTitle">${say(tr('Agent map'))}</h2>
      <button type="button" class="tool" id="mapClose" ${named(tr('Close'))}>
        <svg viewBox="0 0 16 16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>
    </div>
    <div id="mapBody"></div>
  </div>
</dialog>
<dialog id="pictureDialog" aria-labelledby="pictureTitle">
  <div class="dialogBody">
    <div class="dialogHead">
      <h2 id="pictureTitle"></h2>
      <button type="button" class="tool" id="pictureClose" ${named(tr('Close'))}>
        <svg viewBox="0 0 16 16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button>
    </div>
    <p id="pictureSays" role="status"></p>
    <img id="picture" hidden>
  </div>
</dialog>
${language === 'en' ? '' : `${wordsElement(WORDS[language])}\n`}<script nonce="${o.nonce}" src="${o.script}"></script>
</body>
</html>`;
}
