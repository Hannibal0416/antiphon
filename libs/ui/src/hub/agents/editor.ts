import type { AgentInfo, AgentSettings, ReadAgent } from '@antiphon/shared/library/api';
import { IGNORED_IN_PLUGINS } from '@antiphon/shared/library/fields';
import { button, make } from '../../elements';
import { chatBox } from '../chatBox';
import { askDelete, toTrash } from '../otherAgents';
import { attempt } from '../page';
import { more } from '../split';
import { call } from '../rpc';
import { agentForm, field, select, type Form } from './form';

export type Source = 'project' | 'user';
export const SOURCES: Record<Source, string> = { project: 'This project', user: 'Personal' };

/** An agent that is open, or a new one that has no file yet. */
export interface Draft {
  agent?: AgentInfo;
  /** Where a new one goes. */
  source: Source;
  settings: AgentSettings;
  /** The agent a new one is a copy of. */
  from?: AgentInfo;
  /** The file a new one was read from. */
  imported?: ReadAgent;
}

export interface EditorActions {
  /** Where new agents can go. */
  sources: Source[];
  duplicate(agent: AgentInfo, to: Source): void;
  saved(agent: AgentInfo): void;
  /** Claude was asked to make a new agent. */
  asked(): void;
  /** Closes it without asking. */
  close(): void;
  deleted(): void;
  /** Loads the file again after changes were thrown away. */
  reload(): void;
}

/** The right side of the page: one agent. */
export class Editor {
  readonly el = make('div', 'editor');
  private readonly form: Form;
  private readonly title = make('h2', '');
  private readonly status = make('span', 'dim');
  private readonly buttons = make('div', 'buttons');
  private readonly notes = make('div', 'notes');
  private readonly place: HTMLSelectElement;
  private readonly placeField: HTMLElement;
  private readonly chat;
  /** What the fields held after they were filled; anything else is a change. */
  private shown!: AgentSettings;
  private saving = false;
  private outside = '';

  constructor(
    private draft: Draft,
    private readonly on: EditorActions,
  ) {
    this.form = agentForm(draft.agent?.editable === false);
    this.place = select(on.sources.map((s) => [s, SOURCES[s]]));
    this.place.value = draft.source;
    this.placeField = field('Save in', this.place, 'Personal sub-agents work in all your projects.');
    this.status.setAttribute('role', 'status');
    const head = make('header', '');
    const top = make('div', 'top');
    top.append(this.title, this.status);
    head.append(top, this.buttons);
    const { agent, from, imported } = draft;
    this.chat = chatBox({
      title: agent ? 'What should be different?' : 'What should the sub-agent do?',
      placeholder: agent ? 'For example: it should also check the tests' : 'For example: review my changes for security problems before I commit',
      after: agent ? 'It goes on in the chat. Its changes show up here.' : 'It goes on in the chat. The sub-agent opens here once it is saved.',
      send: (idea) => this.chatAbout(idea),
    });
    this.chat.el.hidden = !!agent || !!from || !!imported;
    const byHand = make('p', 'hint', 'Or fill it in yourself:');
    byHand.hidden = this.chat.el.hidden;
    this.el.append(head, this.notes, this.placeField, this.chat.el, byHand, this.form.el);
    this.el.addEventListener('input', () => this.showStatus());
    this.el.addEventListener('change', () => this.showStatus());
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 's' || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      if (this.editable) void this.save();
    });
    this.fill();
  }

  get file(): string | undefined {
    return this.draft.agent?.file;
  }

  get name(): string {
    return this.form.read().name || 'the new sub-agent';
  }

  get dirty(): boolean {
    return this.changedKeys().length > 0;
  }

  focus(): void {
    if (this.chat.el.hidden) this.form.focus();
    else this.chat.focus();
  }

  /** Works on this agent with Claude. What is already typed for a new one goes along. */
  private async chatAbout(idea: string): Promise<boolean> {
    const { agent, source } = this.draft;
    const { dirty } = this;
    const sent = await attempt("Couldn't start the chat", async () => {
      if (agent && dirty) throw new Error('save or discard your changes first, because the agent works on the file');
      const draft = !agent && dirty ? this.form.read() : undefined;
      await call('agents.chat', { what: 'agent', idea, source: agent ? source : (this.place.value as Source), file: agent?.file, draft });
      return true;
    });
    if (sent && !agent) this.on.asked();
    return !!sent;
  }

  /** Other agents can be chosen now. */
  signedIn(): void {
    this.form.offer();
  }

  /** The agents were read again. Never touches what the user typed. */
  update(agent: AgentInfo | undefined): void {
    if (!this.draft.agent) return;
    if (!agent) {
      // Its file is gone, but the text isn't: it becomes a new agent.
      const { settings, agent: old } = this.draft;
      this.draft = { settings, source: old.source === 'user' ? 'user' : this.on.sources[0] };
      this.place.value = this.draft.source;
      this.outside = 'The file of this sub-agent is gone. Saving creates it again.';
      return this.render();
    }
    if (this.saving || JSON.stringify(agent) === JSON.stringify(this.draft.agent)) return;
    if (this.dirty) {
      this.outside = 'The file also changed outside this page. Saving writes only what you changed here.';
      return this.render();
    }
    this.draft = { ...this.draft, agent, settings: agent };
    this.fill();
  }

  private get editable(): boolean {
    return this.draft.agent?.editable !== false;
  }

  private fill(): void {
    this.form.fill(this.draft.settings);
    this.shown = this.form.read();
    this.outside = '';
    this.render();
  }

  private changedKeys(now = this.form.read()): (keyof AgentSettings)[] {
    return (Object.keys(now) as (keyof AgentSettings)[]).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(this.shown[k]));
  }

  private render(): void {
    const { agent, from, imported } = this.draft;
    const { sources } = this.on;
    const file = agent?.file;
    this.title.textContent = agent?.name ?? (imported ? 'Import a sub-agent' : 'New sub-agent');
    this.placeField.hidden = !!agent || sources.length < 2;

    const buttons: HTMLButtonElement[] = [];
    let menu: HTMLElement | undefined;
    if (this.editable) buttons.push(button(agent ? 'Save' : imported ? 'Import' : 'Create sub-agent', '', () => void this.save()));
    buttons.push(button(agent ? 'Discard changes' : 'Cancel', 'secondary discard', () => void this.discard()));
    if (agent && this.editable) {
      buttons.push(
        button('Chat about this', 'secondary', () => {
          this.chat.el.hidden = !this.chat.el.hidden;
          if (!this.chat.el.hidden) this.chat.focus();
        }),
      );
    }
    if (agent) {
      const copies = sources.map((s) => button(`Duplicate to ${s === 'project' ? 'this project' : 'personal'}`, this.editable ? 'secondary' : '', () => this.on.duplicate(agent, s)));
      const rare: HTMLElement[] = [];
      // One that can't be changed is there to be copied.
      (this.editable ? rare : buttons).push(...copies);
      rare.push(button('Open file', 'secondary', () => void attempt("Couldn't open the file", () => call('hub.openFile', { path: agent.file }))));
      if (this.editable) rare.push(button('Delete', 'secondary', () => void this.delete(agent)));
      menu = more(rare);
    }
    // The buttons are new ones; give the focus back.
    const focused = this.buttons.contains(document.activeElement) ? document.activeElement!.textContent : undefined;
    this.buttons.replaceChildren(...buttons, ...(menu ? [menu] : []));
    if (focused) (buttons.find((b) => b.textContent === focused && !b.hidden) ?? buttons[0]).focus();

    const notes: string[] = [];
    if (agent?.editable === false) {
      const why = agent.readOnly ? `${agent.readOnly} ` : '';
      notes.push(`Read-only. ${why}To change it, duplicate it and edit the copy.`);
    }
    if (agent?.problem) notes.push(agent.problem);
    const ignored = agent?.source === 'plugin' ? IGNORED_IN_PLUGINS.filter((k) => new RegExp(`^${k}\\s*:`, 'm').test(agent.extra)) : [];
    if (ignored.length) notes.push(`Claude Code ignores ${ignored.join(', ')} in the sub-agents of a plugin.`);
    if (agent?.hidden) notes.push('Not used in this project: a project sub-agent has the same name, and Claude Code uses that one.');
    if (from) {
      const both = from.source === 'plugin' ? ` The original stays, so Claude can use both. Claude Code ignores ${IGNORED_IN_PLUGINS.join(', ')} in plugins, so these are left out of the copy.` : '';
      notes.push(`A copy of ${from.ref}. It is not saved yet.${both}`);
    }
    if (imported && !agent) {
      const { settings, dropped, missing } = imported;
      notes.push('Someone else may have written this, so read its instructions before you import it. Nothing is saved yet.');
      if (settings.name !== this.draft.settings.name) notes.push(`You have another sub-agent called ${settings.name}, so this one gets a new name.`);
      if (dropped.length) notes.push(`Left out: ${dropped.join(', ')}. These can run commands, give more rights, or mean nothing here. Add them yourself if you need them.`);
      if (missing.length) notes.push(`It uses skills that you don't have: ${missing.join(', ')}.`);
    }
    if (this.outside) notes.push(this.outside);
    this.notes.replaceChildren(...notes.map((n) => make('p', 'note', n)));
    if (file) {
      const where = make('p', 'hint path', agent!.source === 'plugin' ? `${agent!.ref} · ${file}` : file);
      this.notes.append(where);
    }
    this.showStatus();
  }

  private showStatus(text?: string): void {
    const { dirty } = this;
    this.status.textContent = text ?? (dirty ? 'Unsaved changes' : '');
    const discard = this.buttons.querySelector<HTMLElement>('.discard');
    if (!discard) return;
    const hide = !!this.draft.agent && !dirty;
    // A hidden button can't keep the keyboard focus.
    if (hide && document.activeElement === discard) this.buttons.querySelector('button')!.focus();
    discard.hidden = hide;
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    const { agent, source, settings, from } = this.draft;
    const now = this.form.read();
    const changed = Object.fromEntries(this.changedKeys(now).map((k) => [k, now[k]]));
    const saved = await attempt("Couldn't save the agent", async () => {
      const problem = this.form.problem();
      if (problem) throw new Error(problem);
      return call('agents.save', {
        file: agent?.file,
        source: agent ? source : (this.place.value as Source),
        settings: { ...pick(settings), ...changed },
        before: agent && pick(settings),
        from: from?.file,
      });
    });
    this.saving = false;
    if (!saved) return;
    this.draft = { agent: saved, source, settings: saved };
    // Something may have been typed while it was being saved.
    const typed = this.changedKeys().some((k) => JSON.stringify(this.form.read()[k]) !== JSON.stringify(now[k]));
    if (typed) {
      this.shown = now;
      this.outside = '';
      this.render();
    } else {
      this.fill();
      this.showStatus('Saved');
    }
    this.on.saved(saved);
  }

  private async discard(): Promise<void> {
    if (this.dirty && !(await confirmDiscard(this.name))) return;
    if (!this.draft.agent) return this.on.close();
    this.fill();
    this.on.reload();
  }

  private async delete(agent: AgentInfo): Promise<void> {
    const done = await attempt("Couldn't delete the agent", async () => {
      const sure = await askDelete(`Delete the sub-agent “${agent.name}”?`, `${toTrash(`The file ${agent.file}`)}.`, agent.file);
      return sure ? call('agents.delete', sure) : false;
    });
    if (done) this.on.deleted();
  }
}

export async function confirmDiscard(name: string): Promise<boolean> {
  const question = { message: `Discard your changes to “${name}”?`, detail: 'They have not been saved.', action: 'Discard changes' };
  return (await attempt("Couldn't ask", () => call('hub.confirm', question))) ?? false;
}

/** Only the settings, without the rest of the agent. */
function pick(s: AgentSettings): AgentSettings {
  const { name, description, model, effort, by, tools, skills, color, extra, prompt } = s;
  return { name, description, model, effort, by, tools, skills, color, extra, prompt };
}
