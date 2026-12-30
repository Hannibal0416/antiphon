import type { AgentInfo } from '@antiphon/shared/library/api';
import type { Draft, Member, Workflow } from '@antiphon/shared/workflows/api';
import { asInFile, fileOf, findErrors, MAX_ROUNDS, MODELS, newMember } from '@antiphon/shared/workflows/edit';
import { chosenSteps, firstAnswers, KINDS, startOf, suggestName, wizardWorkflow, type Answers, type KindId, type WizardStep } from '@antiphon/shared/workflows/wizard';
import { button, make } from '../../elements';
import { nameOf } from '../otherAgents';
import { agentSelect, byField, byModelFields, byNote, capital, field, NEW_AGENT, select, textArea, textInput, toggle, trackToggle } from './parts';

export interface WizardHost {
  /** Undefined while they are not known. */
  agents(): AgentInfo[] | undefined;
  /** Names that other workflows have. */
  taken(): string[];
  draw(): void;
  /** False if it was not saved. */
  save(workflow: Workflow, source: Draft['source']): Promise<boolean>;
  /** Opens it in the editor, without saving. */
  edit(workflow: Workflow, source: Draft['source']): void;
  /** Asks for a new sub-agent, and gives back what it is called. */
  newAgent(source: Draft['source']): Promise<string | undefined>;
}

const PAGES = ['What it is for', 'Steps', 'Agents', 'Name and save'];
/** Builds a workflow by asking one thing after the other. What was answered stays until it is saved. */
export class Wizard {
  private a: Answers = firstAnswers();
  private page = 0;
  private problem = '';
  private busy = false;

  constructor(private readonly host: WizardHost) {}

  view(): HTMLElement {
    const el = make('section', 'wizard box');
    const steps = make('ol', 'wizardPages');
    PAGES.forEach((title, i) => {
      const li = make('li', i === this.page ? 'on' : i < this.page ? 'done' : '', title);
      if (i === this.page) li.setAttribute('aria-current', 'step');
      steps.append(li);
    });
    const body = make('div', 'wizardBody');
    body.append(...[() => this.purpose(), () => this.steps(), () => this.agents(), () => this.finish()][this.page]());
    const actions = make('div', 'actions');
    const last = this.page === PAGES.length - 1;
    actions.append(
      this.key(
        button(last ? 'Save workflow' : 'Next', '', () => (last ? void this.save() : this.next())),
        'wizard.next',
      ),
    );
    if (this.page)
      actions.append(
        this.key(
          button('Back', 'secondary', () => this.turn(this.page - 1)),
          'wizard.back',
        ),
      );
    if (last)
      actions.append(
        this.key(
          button('Open in the editor', 'secondary', () => this.open()),
          'wizard.edit',
        ),
      );
    actions.append(make('span', 'dim', `Step ${this.page + 1} of ${PAGES.length}`));
    el.append(steps, body);
    if (this.problem) {
      const note = make('p', 'note', this.problem);
      note.setAttribute('role', 'alert');
      el.append(note);
    }
    el.append(actions);
    actions.querySelectorAll('button').forEach((b) => (b.disabled = this.busy));
    return el;
  }

  // ---- the pages

  private purpose(): HTMLElement[] {
    const goal = textArea('wizard.goal', this.a.goal, 'For example: research a topic, have the facts checked, and write an HTML report', 3, (v) => (this.a.goal = v));
    const kinds = make('fieldset', 'kinds');
    kinds.append(make('legend', '', 'What kind of work is it?'));
    for (const [id, kind] of Object.entries(KINDS) as [KindId, (typeof KINDS)[KindId]][]) {
      const label = make('label', 'kind box');
      const radio = make('input', '');
      radio.type = 'radio';
      radio.name = 'wizardKind';
      radio.dataset.key = `wizard.kind.${id}`;
      radio.checked = this.a.kind === id;
      radio.addEventListener('change', () => {
        this.a = { ...this.a, ...startOf(id) };
        this.host.draw();
      });
      const text = make('span', '');
      text.append(make('strong', '', kind.title), make('span', 'hint', kind.about));
      label.append(radio, text);
      kinds.append(label);
    }
    return [field('What should the team do?', goal, 'The team lead reads this to know which requests are for the team.'), kinds];
  }

  private steps(): HTMLElement[] {
    const { a } = this;
    const list = KINDS[a.kind].steps.map((s) => {
      const el = toggle(`wizard.on.${s.id}`, s.title, s.about, a.on[s.id], (on) => {
        a.on[s.id] = on;
        this.host.draw();
      });
      if (s.on === 'always') el.querySelector('input')!.disabled = true;
      return el;
    });
    const parts = [make('p', 'hint', 'Work goes through these steps from top to bottom. The team lead talks to you and hands out the work.'), ...list];
    if (wizardWorkflow(a).steps.some((s) => s.repeat)) {
      const rounds = Array.from({ length: MAX_ROUNDS }, (_, i) => String(i + 1)).map((n): [string, string] => [n, n === '1' ? 'Once' : `${n} times`]);
      parts.push(
        field(
          'Send work back at most',
          select('wizard.rounds', rounds, String(a.maxRounds), (n) => (a.maxRounds = Number(n))),
          'After that, the team lead asks you what to do.',
        ),
      );
    }
    return parts;
  }

  private agents(): HTMLElement[] {
    const steps = chosenSteps(this.a).filter((s) => s.members.length);
    return [make('p', 'hint', 'Who does each step, and what is their task? Agents in the same step work at the same time.'), ...steps.map((s) => this.stepAgents(s))];
  }

  private stepAgents(s: WizardStep): HTMLElement {
    const members = this.a.members[s.id];
    const el = make('section', 'wizardStep');
    el.append(make('h3', '', s.title));
    members.forEach((m, i) => {
      const key = `wizard.${s.id}.${i}`;
      const change = (c: Partial<Member>) => Object.assign(m, c);
      const row = make('div', 'wizardMember');
      const who = agentSelect(
        `${key}.agent`,
        this.host.agents(),
        'Choose an agent',
        m.agent,
        (agent) => {
          change({ agent });
          this.host.draw();
        },
        () => this.host.newAgent(this.a.source),
      );
      const file = fileOf(m.agent, this.host.agents())?.by;
      const model = select(`${key}.model`, [['', 'Its usual model'], ...MODELS.map((x): [string, string] => [x, capital(x)])], m.model, (v) => {
        change({ model: v });
        if (file) this.host.draw(); // who does it depends on that
      });
      const by = byField(`${key}.by`, m.by, file, (v) => {
        change({ by: v, model: '', effort: '' });
        this.host.draw();
      });
      row.append(field('Agent', who), ...by);
      if (m.by) row.append(...byModelFields(key, { ...m, by: m.by }, file, change));
      else row.append(field('Claude model', model));
      if (members.length > 1) {
        const remove = this.key(
          button('Remove', 'secondary', () => {
            members.splice(i, 1);
            this.host.draw();
          }),
          `${key}.remove`,
        );
        remove.setAttribute('aria-label', `Remove agent ${i + 1} from ${s.title}`);
        row.append(remove);
      }
      el.append(row);
      el.append(...byNote(m, file));
      el.append(
        field(
          'Task',
          textArea(`${key}.task`, m.task, 'What this agent does in this step', 2, (task) => change({ task })),
        ),
      );
    });
    el.append(
      this.key(
        button('Add another agent at the same time', 'secondary', () => {
          members.push(newMember('general-purpose'));
          this.host.draw();
        }),
        `wizard.${s.id}.add`,
      ),
      ' ',
      this.key(
        button(
          NEW_AGENT,
          'secondary',
          () =>
            void this.host.newAgent(this.a.source).then((agent) => {
              if (!agent) return;
              members.push(newMember(agent));
              this.host.draw();
            }),
        ),
        `wizard.${s.id}.new`,
      ),
    );
    return el;
  }

  private finish(): HTMLElement[] {
    const { a } = this;
    const suggested = suggestName(a, this.host.taken());
    const name = textInput('wizard.name', a.name, suggested, (v) => (a.name = v.trim()));
    name.spellcheck = false;
    const where = select(
      'wizard.source',
      [
        ['project', 'This project'],
        ['user', 'Personal, all projects'],
      ],
      a.source,
      (v) => (a.source = v as Draft['source']),
    );
    const list = make('ol', 'wizardSummary');
    for (const s of wizardWorkflow(a).steps) {
      const li = make('li', '');
      const back = s.repeat && `goes back to “${chosenSteps(a).find((x) => x.id === s.repeat!.step)!.title}” if there are problems`;
      const who = s.members
        .map((x) => asInFile(x, this.host.agents()))
        .map((m) => (m.by || m.model ? `${m.agent} (${m.by ? nameOf(m.by, m.model) : capital(m.model)})` : m.agent))
        .join(' + ');
      li.append(make('strong', '', s.title), make('span', 'dim', [who, back].filter(Boolean).join(' · ')));
      list.append(li);
    }
    return [
      field('Name (its slash command)', name, `Left empty, it is called /${suggested}.`),
      field('Save for', where),
      trackToggle(a.track, (on) => (a.track = on)),
      make('h3', '', 'This is your team'),
      list,
    ];
  }

  // ---- what the buttons do

  private next(): void {
    if (this.page === 0 && !this.a.goal.trim()) return this.say('Say in a few words what the team should do.', 'wizard.goal');
    const empty = this.page === 2 && chosenSteps(this.a).find((s) => this.a.members[s.id].some((m) => !m.agent));
    if (empty) return this.say(`Choose an agent for every place in “${empty.title}”.`);
    this.turn(this.page + 1);
  }

  private turn(to: number): void {
    this.page = to;
    this.say('');
    document.querySelector<HTMLElement>('.wizardBody :is(textarea, input:not([type=radio], :disabled), select)')?.focus();
  }

  private say(problem: string, focus?: string): void {
    this.problem = problem;
    this.host.draw();
    if (focus) document.querySelector<HTMLElement>(`[data-key="${focus}"]`)?.focus();
  }

  private async save(): Promise<void> {
    const workflow = this.workflow();
    const [error] = findErrors(workflow);
    if (error) return this.say(error, 'wizard.name');
    await this.working(async () => {
      if (await this.host.save(workflow, this.a.source)) this.startAgain();
    });
  }

  private open(): void {
    const { source } = this.a;
    const workflow = this.workflow();
    this.startAgain();
    this.host.edit(workflow, source);
  }

  /** Nothing can be pressed twice meanwhile. */
  private async working(work: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.say('');
    try {
      await work();
    } finally {
      this.busy = false;
      this.host.draw();
    }
  }

  private workflow(): Workflow {
    return wizardWorkflow(this.a, this.host.taken());
  }

  private startAgain(): void {
    this.a = firstAnswers();
    this.page = 0;
    this.problem = '';
  }

  private key<T extends HTMLElement>(el: T, key: string): T {
    el.dataset.key = key;
    return el;
  }
}
