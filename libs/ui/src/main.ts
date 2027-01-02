import type { PanelEvent } from '@antiphon/shared/panel/messages';
import { renderMap, showInMap } from './agentMap';
import { pictureCame } from './sentPicture';
import { has } from './app';
import { renderAsk, renderOnPhone } from './ask';
import { input, keep, placesCursor, post } from './dom';
import { renderAttachments, renderBar, renderBranch, renderCache, renderChanges, renderEditor, renderShared, renderSharing, renderSuggestion, renderTeam, setInput } from './inputBar';
import { filesFound, refreshMenu, showMenu } from './menus';
import { ui } from './state';
import { forgetTools, toolFinished, toolOutput, toolStarted } from './tools';
import { assistantMessage, clearTranscript, endReply, filesSent, messageSent, note, picture, replyText, rewindable, userMessage } from './transcript';
import { renderContext, renderUsage } from './usage';

function show(ev: PanelEvent): void {
  switch (ev.type) {
    // How things are now
    case 'state':
      ui.active = ev.active;
      ui.state = ev.state;
      ui.muted = ev.muted;
      ui.replyMode = ev.replyMode;
      renderBar();
      return renderMap();
    case 'meta':
      ui.meta = ev.meta;
      document.body.classList.toggle('noRewind', !ev.meta.agent.can.rewind && !ev.meta.agent.can.fork);
      renderBar();
      renderTeam();
      renderUsage();
      return refreshMenu('model', 'slash', 'who');
    case 'keep':
      return keep(ev.chat);
    case 'cache':
      ui.cache = ev.info;
      return renderCache();
    case 'context':
      ui.context = ev.info;
      renderContext();
      renderMap();
      return renderUsage();
    case 'sentPicture':
      return pictureCame(ev);
    case 'usage':
      ui.usage = ev.info;
      return renderUsage();
    case 'ask':
      if (ev.ask) endReply();
      return renderAsk(ev.ask);
    case 'suggestion':
      ui.suggestion = ev.text;
      return renderSuggestion();
    case 'sharing':
      return renderSharing(ev.label);
    case 'branch':
      return renderBranch(ev.place);
    case 'shared':
      return renderShared(ev);
    case 'agents':
      ui.agents = ev.items;
      return refreshMenu('who');
    case 'teams':
      ui.teams = ev.items;
      ui.team = ev.active;
      ui.orchestrator = ev.orchestrator;
      renderTeam();
      return refreshMenu('team', 'slash');
    case 'attachments':
      return renderAttachments(ev.items);
    case 'editor':
      ui.shareEditor = ev.enabled;
      renderEditor(ev.item);
      return refreshMenu('add');
    case 'tasks':
      ui.tasks = ev.tasks;
      ui.earlier = ev.earlier ?? [];
      return renderMap();
    case 'background':
      ui.background = ev.runs;
      return renderMap();
    case 'onPhone':
      return renderOnPhone({ mayAllow: ev.mayAllow });
    case 'proposal':
      return renderOnPhone({ edit: ev });
    case 'changes':
      return renderChanges(ev.count);

    // The transcript
    case 'user':
      endReply();
      return void userMessage(ev.text, ev.id);
    case 'sent':
      return messageSent(ev.id);
    case 'history':
      endReply();
      if (ev.role === 'user') rewindable(userMessage(ev.text, ev.id));
      else assistantMessage(ev.text);
      return;
    case 'assistantText':
      return replyText(ev.text);
    case 'assistantEnd':
      endReply();
      if (ev.error) note(`⚠ ${ev.error}`, 'error');
      return;
    case 'tool':
      endReply();
      return toolStarted(ev);
    case 'toolOutput':
      return toolOutput(ev);
    case 'toolResult':
      return toolFinished(ev);
    case 'picture':
      return picture(ev.data, ev.address);
    case 'info':
      return ev.files
        ? filesSent(ev.files)
        : note(ev.text, '', ev.runs, ev.undo !== undefined ? { type: 'undoJobs', group: ev.undo } : ev.undoNotes !== undefined ? { type: 'undoNotes', id: ev.undoNotes } : undefined);
    case 'error':
      return note(`⚠ ${ev.text}`, 'error');
    case 'clear':
      clearTranscript();
      // The numbers of the questions can begin again.
      renderOnPhone({ edit: undefined });
      return forgetTools();

    // One-time requests
    case 'openMenu':
      return showMenu(ev.menu);
    case 'foundFiles':
      return filesFound(ev.text, ev.files);
    case 'openMap':
      return showInMap(ev.key);
    case 'setInput':
      setInput(ev.adds && input.value.trim() ? `${input.value.trimEnd()}\n\n${ev.text}` : ev.text);
      // On a phone, that would open its keyboard.
      return has('mac') ? input.focus() : undefined;
  }
}

window.addEventListener('message', (e: MessageEvent<PanelEvent>) => show(e.data));
window.addEventListener('focus', () => post({ type: 'focus' }));

/** Esc twice goes back to an earlier message, as in Claude Code. */
const TWICE_MS = 800;
let escapedAt = -Infinity;
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  // One that closes a menu or a window, or ends Chinese/Japanese input, was meant for that.
  const counts = e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !document.querySelector('dialog[open]');
  const twice = counts && e.timeStamp - escapedAt < TWICE_MS;
  escapedAt = counts && !twice ? e.timeStamp : -Infinity;
  if (twice && ui.meta.agent.can.rewind && has('mac')) post({ type: 'rewind' });
});
post({ type: 'ready' });
if (document.body.classList.contains('tab') && !placesCursor) input.focus();
