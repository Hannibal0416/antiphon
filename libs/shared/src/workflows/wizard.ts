import type { Draft, Member, Step, Workflow } from './api';
import { emptyWorkflow, freeName, newMember } from './edit';

/** What the wizard asks, one page after the other. */
export interface Answers {
  goal: string;
  kind: KindId;
  /** Which steps are switched on, by ID. */
  on: Record<string, boolean>;
  members: Record<string, Member[]>;
  maxRounds: number;
  /** Empty = the suggested one. */
  name: string;
  source: Draft['source'];
  track: boolean;
}

export interface WizardStep {
  id: string;
  title: string;
  about: string;
  /** Who starts with it; none if the user approves. */
  members: [agent: string, task: string][];
  /** Goes back to this step while there are problems. */
  back?: string;
  /** Switched on at first; `always` can't be switched off. */
  on: boolean | 'always';
}

export type KindId = 'build' | 'research' | 'write' | 'other';
interface Kind {
  title: string;
  about: string;
  /** For a goal that no name can be made from. */
  name: string;
  steps: WizardStep[];
}

const ANY = 'general-purpose';
const approvePlan = (on: boolean): WizardStep => ({ id: 'approvePlan', title: 'You approve the plan', about: 'Nothing is started before you say yes.', members: [], back: 'plan', on });
const approveResult = (on: boolean): WizardStep => ({ id: 'approveResult', title: 'You approve the result', about: 'You say whether it is good, or what to change.', members: [], back: 'work', on });

/** They use agents that everyone has; the user chooses their own instead. */
export const KINDS: Record<KindId, Kind> = {
  build: {
    title: 'Build or change software',
    about: 'Plan, write code, review it, test it.',
    name: 'build',
    steps: [
      {
        id: 'plan',
        title: 'Plan',
        about: 'An agent studies the code and writes a plan first.',
        members: [['Plan', 'Study the code and write a plan for the change, with the files it touches and how to test it.']],
        on: true,
      },
      approvePlan(true),
      {
        id: 'work',
        title: 'Build',
        about: 'The work itself.',
        members: [[ANY, 'Make the change the user asked for, following the plan if there is one, and run the checks of the project.']],
        on: 'always',
      },
      {
        id: 'review',
        title: 'Review',
        about: 'Another agent looks for mistakes, and problems go back.',
        members: [[ANY, 'Review the change for mistakes and missing parts. Do not change any files.']],
        back: 'work',
        on: true,
      },
      { id: 'test', title: 'Test', about: 'An agent tests it, and what fails goes back.', members: [[ANY, 'Test the change, write missing tests, and report what fails.']], back: 'work', on: false },
      approveResult(false),
    ],
  },
  research: {
    title: 'Research a question',
    about: 'Several agents look into it, then the facts are checked.',
    name: 'research',
    steps: [
      {
        id: 'plan',
        title: 'Plan',
        about: 'An agent splits the question into parts first.',
        members: [[ANY, 'Split the question into parts that can be looked into separately. Do not answer it yet.']],
        on: false,
      },
      approvePlan(false),
      {
        id: 'work',
        title: 'Research',
        about: 'The agents work at the same time, each on its own part.',
        on: 'always',
        members: [
          ['Explore', 'Find what the files of this project say about it.'],
          [ANY, 'Find what the documentation and the web say about it, with sources.'],
        ],
      },
      {
        id: 'review',
        title: 'Check the facts',
        about: 'Another agent checks the findings, and doubts go back.',
        members: [[ANY, 'Check the findings against each other and their sources. Report what is wrong or has no source.']],
        back: 'work',
        on: true,
      },
      {
        id: 'report',
        title: 'Write the answer',
        about: 'One agent brings everything together.',
        members: [[ANY, 'Write one answer from the checked findings, in the form the user asked for, with the sources.']],
        on: true,
      },
      { ...approveResult(false), back: 'report' },
    ],
  },
  write: {
    title: 'Write something',
    about: 'A text, a page or a report: outline, write, edit.',
    name: 'write',
    steps: [
      {
        id: 'plan',
        title: 'Outline',
        about: 'An agent makes an outline first.',
        members: [[ANY, 'Write an outline: who it is for, the parts, and what each part says. Do not write the text yet.']],
        on: true,
      },
      { ...approvePlan(true), title: 'You approve the outline' },
      { id: 'work', title: 'Write', about: 'The work itself.', members: [[ANY, 'Write it, following the outline if there is one.']], on: 'always' },
      {
        id: 'review',
        title: 'Edit',
        about: 'Another agent reads it critically, and problems go back.',
        members: [[ANY, 'Read it as its readers would. Report what is wrong, unclear or missing. Do not change it yourself.']],
        back: 'work',
        on: true,
      },
      approveResult(true),
    ],
  },
  other: {
    title: 'Something else',
    about: 'One step of work; you choose what comes around it.',
    name: 'team',
    steps: [
      { id: 'plan', title: 'Plan', about: 'An agent makes a plan first.', members: [[ANY, 'Write a short plan for the work. Do not start it yet.']], on: false },
      approvePlan(false),
      { id: 'work', title: 'Work', about: 'The work itself.', members: [[ANY, 'Do what the user asked for.']], on: 'always' },
      {
        id: 'review',
        title: 'Check',
        about: 'Another agent checks it, and problems go back.',
        members: [[ANY, 'Check the result against what the user asked for. Report what is wrong or missing.']],
        back: 'work',
        on: true,
      },
      approveResult(false),
    ],
  },
};

export function firstAnswers(kind: KindId = 'build'): Answers {
  return { goal: '', maxRounds: 3, name: '', source: 'project', track: true, ...startOf(kind) };
}

/** The steps and agents a kind of work starts with. */
export function startOf(kind: KindId): Pick<Answers, 'kind' | 'on' | 'members'> {
  const { steps } = KINDS[kind];
  return {
    kind,
    on: Object.fromEntries(steps.map((s) => [s.id, !!s.on])),
    members: Object.fromEntries(steps.map((s) => [s.id, s.members.map(([agent, task]) => newMember(agent, task))])),
  };
}

export const chosenSteps = (a: Answers): WizardStep[] => KINDS[a.kind].steps.filter((s) => a.on[s.id]);

/** The workflow these answers describe. `taken` are the names that are in use. */
export function wizardWorkflow(a: Answers, taken: string[] = []): Workflow {
  const chosen = chosenSteps(a);
  const steps = chosen.map((s, i): Step => {
    // Without the step it goes back to, such as a plan that is switched off, there is nothing to repeat.
    const back = chosen.slice(0, i).some((x) => x.id === s.back) && s.back;
    return {
      id: s.id,
      kind: s.members.length ? 'agents' : 'approval',
      title: s.title,
      instructions: a.members[s.id].length > 1 ? 'Give each agent its own part, so they do not do the same work.' : '',
      members: a.members[s.id],
      ...(back && { repeat: { step: back, maxRounds: a.maxRounds } }),
    };
  });
  return { ...emptyWorkflow(), name: a.name || suggestName(a, taken), description: a.goal.replace(/\s+/g, ' ').trim(), track: a.track, steps };
}

const SMALL = new Set(
  'a an the and or of to for in on with my our your their it its this that these those is are be have has me us we i you then into from by as at so new please want need should would like something some make create'.split(
    ' ',
  ),
);

/** "check-links-docs" for "Check the links in my docs". */
export function suggestName(a: Pick<Answers, 'goal' | 'kind'>, taken: string[]): string {
  const words =
    a.goal
      .toLowerCase()
      .replace(/['’]/g, '')
      .match(/[a-z0-9]+/g) ?? [];
  const name = words
    .filter((w) => !SMALL.has(w))
    .slice(0, 3)
    .join('-')
    .slice(0, 40)
    .replace(/-$/, '');
  return freeName(/[a-z]/.test(name) ? name : KINDS[a.kind].name, taken);
}
