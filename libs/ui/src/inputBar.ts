import { placeText } from '@antiphon/shared/git';
import type { PanelEvent } from '@antiphon/shared/panel/messages';
import type { VoiceState } from '@antiphon/shared/types';
import { AUTO } from '@antiphon/shared/workflows/api';
import { has } from './app';
import { $, button, form, input, make, post } from './dom';
import { closeMenu, EFFORTS, inputTyped, menuKey, MODES } from './menus';
import { busy, modelName, ui } from './state';
import { locale, tr, trMany } from './words';

const labels = (name: string): Record<VoiceState, string> => ({
  off: tr('Off'),
  ready: tr('Tap the mic to talk'),
  listening: tr('Listening…'),
  transcribing: tr('Got it…'),
  thinking: tr('{0} is thinking…', name),
  speaking: tr('{0} is speaking', name),
  waiting: tr('Waiting for your answer'),
  muted: tr('Microphone muted'),
});

const mic = $('mic');
const send = $('send');

// ------------------------------------------------------------------ the text

export function setInput(text: string): void {
  input.value = text;
  resize();
}

/** What the box says while there is nothing to suggest. */
let hint = input.placeholder;

/** The suggested answer is there in gray, as long as the box is empty. */
export function renderSuggestion(): void {
  const text = busy() ? undefined : ui.suggestion;
  input.placeholder = text ?? hint;
  $('write').classList.toggle('suggests', !!text);
  resize();
}

function takeSuggestion(): void {
  setInput(input.placeholder);
  input.setSelectionRange(input.value.length, input.value.length);
}
$('take').addEventListener('click', () => {
  takeSuggestion();
  // On a phone, that would open its keyboard.
  if (has('mac')) input.focus();
});

function resize(): void {
  $('take').hidden = !!input.value || !$('write').classList.contains('suggests');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  input.style.overflowY = input.scrollHeight > 200 ? 'auto' : 'hidden';
  renderSend();
}

function renderSend(): void {
  const stop = busy() && !input.value.trim();
  send.classList.toggle('stop', stop);
  send.title = stop ? tr('Stop {0}', ui.meta.agent.name) : tr('Send');
  send.setAttribute('aria-label', send.title);
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) {
    if (busy()) post({ type: 'interrupt' });
    return;
  }
  closeMenu();
  ui.suggestion = undefined;
  renderSuggestion();
  setInput('');
  post({ type: 'send', text });
});
window.addEventListener('resize', resize);
input.addEventListener('input', () => {
  resize();
  inputTyped();
});
input.addEventListener('keydown', (e) => {
  if (e.isComposing) return; // Enter is confirming Chinese/Japanese input, not sending
  if (menuKey(e)) return e.preventDefault();
  // Only then: at all other times, Tab goes to the next button.
  if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !$('take').hidden) {
    e.preventDefault();
    return takeSuggestion();
  }
  if (e.key !== 'Enter' || e.shiftKey) return;
  // The keyboard of a phone has no other way to a new line. With one of its own, an iPad sends with Command.
  if (!has('mac') && !e.metaKey) return;
  e.preventDefault();
  // Enter on an empty box shouldn't interrupt Claude; the stop button does that.
  if (input.value.trim()) form.requestSubmit();
});
input.addEventListener('paste', (e) => {
  for (const item of e.clipboardData?.items ?? []) {
    const file = item.type.startsWith('image/') ? item.getAsFile() : null;
    if (!file || !has('mac')) continue;
    e.preventDefault();
    const reader = new FileReader();
    reader.onload = () => post({ type: 'pasteImage', mediaType: file.type, data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  }
});

// --------------------------------------------------------------- the buttons

/** Everything that depends on the state of the conversation and its settings. */
export function renderBar(): void {
  const { active, state, muted, meta } = ui;
  const tap = meta.micMode === 'tapToTalk';
  const live = active && state === 'listening';
  $('status').hidden = state === 'off';
  document.body.dataset.state = state;
  $('label').textContent = state === 'listening' && tap ? tr('Listening… tap the mic to send') : labels(ui.meta.agent.name)[state];
  mic.classList.toggle('live', live);
  mic.classList.toggle('off', !tap && active && muted);
  mic.title = !active ? tr('Start talking') : tap ? (live ? tr('Tap to send') : tr('Tap to talk')) : muted ? tr('Microphone is muted. Click to unmute') : tr('Mute the microphone');
  $('modelName').textContent = modelName();
  $('effortName').textContent = meta.effort ? EFFORTS[meta.effort] : '';
  $('mode').textContent = MODES.find((m) => m.value === meta.permissionMode)?.label ?? meta.permissionMode;
  renderSuggestion();
}

export function renderCache(): void {
  const { cache } = ui;
  const el = $('cache');
  el.hidden = !cache;
  if (!cache) return;
  const left = cache.expiresAt - Date.now();
  const size = cache.tokens >= 1000 ? `${Math.round(cache.tokens / 1000)}k` : String(cache.tokens);
  el.classList.toggle('expired', left <= 0);
  if (left <= 0) {
    el.textContent = `◷ ${tr('expired')}`;
    el.title = tr('The prompt cache has expired. Your next message re-reads the whole conversation (about {0} tokens), which uses more of your limit.', size);
  } else {
    const minutes = Math.ceil(left / 60000);
    el.textContent = `◷ ${minutes}m`;
    el.title = tr('Prompt cache: Claude remembers this conversation (about {0} tokens) cheaply for {1} more min. Every message resets it to {2} min.', size, minutes, cache.ttlMinutes);
  }
}
setInterval(renderCache, 5000);

mic.addEventListener('click', () => post({ type: 'mic' }));
$('screenshot').addEventListener('click', () => {
  closeMenu();
  post({ type: 'screenshot' });
  input.focus();
});

// Also in a chat that runs in another window: the screen is the one in front of the user.
$('comment').addEventListener('click', () => {
  closeMenu();
  post({ type: 'commentOnScreen' });
});

/** The top row says who you are talking to: Claude alone, or a team it leads. */
export function renderTeam(): void {
  const team = ui.teams.find((t) => t.file === ui.team);
  const auto = ui.team === AUTO;
  const { agent } = ui.meta;
  const leads = agent.can.teams;
  const who = $('who');
  who.dataset.agent = agent.id;
  who.title = has('mac') ? tr('You are talking to {0}. Click to switch', agent.name) : tr('You are talking to {0}.', agent.name);
  who.setAttribute('aria-label', who.title);
  $('whoName').textContent = agent.name;
  $('hintName').textContent = agent.name;
  $('mode').title = tr('What {0} may do without asking', agent.name);
  $('changes').title = tr('Compare the files {0} edited with how they were before', agent.name);
  $('chatKind').textContent = !leads ? '' : auto ? tr('Team: Auto') : team ? tr('Team: {0}', team.name) : tr('Regular chat');
  const el = $('team');
  el.hidden = !leads;
  el.classList.toggle('on', auto || !!team);
  el.title = auto
    ? ui.orchestrator?.on && !ui.orchestrator.problem
      ? tr('{0} hands work over to your workflows. Click to change', agent.name)
      : tr('{0} suggests a workflow when one fits your request. Click to change', agent.name)
    : team
      ? tr('{0} leads the agent team {1}. Click to change', agent.name, team.name)
      : tr('Use an agent team instead of a regular chat');
  el.setAttribute('aria-label', el.title);
}

// ------------------------------------------ what goes along with the message

type Event<T extends PanelEvent['type']> = Extract<PanelEvent, { type: T }>;

function chip(label: string, title: string, remove: () => void): HTMLElement {
  const el = make('span', 'chip');
  el.title = title;
  const x = button('×', '', remove);
  x.setAttribute('aria-label', tr('Remove {0}', label));
  el.append(make('span', '', label), x);
  return el;
}

export function renderAttachments(items: Event<'attachments'>['items']): void {
  $('chips').replaceChildren(...items.map((a) => chip(a.label, a.title, () => post({ type: 'removeAttachment', id: a.id }))));
}

export function renderEditor(item: Event<'editor'>['item']): void {
  if (!item) return $('editorChip').replaceChildren();
  const el = chip(item.label, tr('Shared with your next message: {0}', item.title), () => post({ type: 'dismissEditor' }));
  el.classList.add(item.selection ? 'selection' : 'file');
  $('editorChip').replaceChildren(el);
}

export function renderBranch(place: Event<'branch'>['place']): void {
  const el = $('branch');
  el.hidden = !place;
  if (!place) return;
  const { branch, commit, worktree } = place;
  $('branchName').textContent = placeText(place);
  el.title = branch
    ? worktree
      ? tr('The agent works on the git branch {0}, in the worktree {1}', branch, worktree)
      : tr('The agent works on the git branch {0}', branch)
    : worktree
      ? tr('The agent works at the commit {0}, on no branch, in the worktree {1}', commit ?? '', worktree)
      : tr('The agent works at the commit {0}, on no branch', commit ?? '');
}

/** One chat in two windows of this Mac. */
export function renderShared({ runsIn, alsoIn }: Event<'shared'>): void {
  ui.runsIn = runsIn;
  // The microphone, the screen and the editor are those of the window that runs it.
  document.body.classList.toggle('runsElsewhere', !!runsIn);
  hint = has('voice') && !runsIn ? tr('Talk or type, / for commands, @ for files') : tr('Type, / for commands, @ for files');
  renderSuggestion();
  const el = $('shared');
  const text = runsIn ? tr('Runs in {0}', runsIn) : alsoIn.length ? tr('Also open in {0}', new Intl.ListFormat(locale ?? 'en').format(alsoIn)) : '';
  el.hidden = !text;
  el.textContent = text;
  el.title = runsIn ? tr('You can write and answer here too. If you close the chat in {0}, it goes on here.', runsIn) : tr('You can write and answer in both. If you close it here, it goes on there.');
  closeMenu();
}

export function renderSharing(label: string | undefined): void {
  $('sharing').hidden = !label;
  $('sharingLabel').textContent = label ? tr('{0} can see: {1}', ui.meta.agent.name, label) : '';
  $('sharingLabel').title = label ?? '';
  const share = $('share');
  share.classList.toggle('on', !!label);
  share.title = label ? tr('Stop sharing') : tr('Share a window or your screen');
  share.setAttribute('aria-label', share.title);
}
$('share').addEventListener('click', () => {
  closeMenu();
  post({ type: $('sharing').hidden ? 'shareScreen' : 'stopSharing' });
});
$('stopSharing').addEventListener('click', () => post({ type: 'stopSharing' }));

export function renderChanges(count: number): void {
  const b = $('changes');
  b.hidden = !count;
  b.textContent = `${trMany(count, '{0} file changed', '{0} files changed')} · ${tr('Review')}`;
}
$('changes').addEventListener('click', () => post({ type: 'showChanges' }));
