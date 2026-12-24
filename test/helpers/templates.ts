import type { Workflow } from '../../src/workflows/api';
import { emptyWorkflow, newMember } from '../../src/workflows/edit';

/** Workflows to test with. */
export const TEMPLATES: { title: string; about: string; workflow: Workflow }[] = [
  {
    title: 'Blank',
    about: 'Just the team lead. Add the steps yourself.',
    workflow: emptyWorkflow(),
  },
  {
    title: 'Build and review',
    about: 'One agent builds, another reviews, and problems go back.',
    workflow: {
      ...emptyWorkflow(),
      name: 'build-and-review',
      description: 'Builds a change and has it reviewed',
      steps: [
        {
          id: 'build',
          kind: 'agents',
          title: 'Build',
          instructions: '',
          members: [newMember('general-purpose', 'Make the change the user asked for and run the checks of the project.')],
        },
        {
          id: 'review',
          kind: 'agents',
          title: 'Review',
          instructions: '',
          members: [newMember('general-purpose', 'Review the change for mistakes and missing parts. Do not change any files.')],
          repeat: { step: 'build', maxRounds: 3 },
        },
      ],
    },
  },
  {
    title: 'Plan, approve, build, test',
    about: 'You approve the plan before anything is built.',
    workflow: {
      ...emptyWorkflow(),
      name: 'plan-and-build',
      description: 'Plans a change, asks for approval, then builds and tests it',
      steps: [
        {
          id: 'plan',
          kind: 'agents',
          title: 'Plan',
          instructions: '',
          members: [newMember('Plan', 'Study the code and write a plan for the change, with the files it touches and how to test it.')],
        },
        { id: 'approve', kind: 'approval', title: 'Your approval', instructions: '', members: [], repeat: { step: 'plan', maxRounds: 3 } },
        {
          id: 'build',
          kind: 'agents',
          title: 'Build',
          instructions: '',
          members: [newMember('general-purpose', 'Build what the approved plan says.')],
        },
        {
          id: 'test',
          kind: 'agents',
          title: 'Test',
          instructions: '',
          members: [newMember('general-purpose', 'Test the change against the plan, write missing tests, and report what fails.')],
          repeat: { step: 'build', maxRounds: 3 },
        },
      ],
    },
  },
  {
    title: 'Research in parallel',
    about: 'Several agents look at a question from different sides.',
    workflow: {
      ...emptyWorkflow(),
      name: 'research',
      description: 'Looks into a question from several sides and brings the answers together',
      steps: [
        {
          id: 'research',
          kind: 'agents',
          title: 'Research',
          instructions: 'Give each agent its own part of the question, so they do not do the same work.',
          members: [
            newMember('Explore', 'Find what the code of this project says about it.'),
            newMember('general-purpose', 'Find what the documentation and the web say about it.'),
          ],
        },
        {
          id: 'check',
          kind: 'agents',
          title: 'Check and combine',
          instructions: '',
          members: [newMember('general-purpose', 'Check the findings against each other and their sources, and write one answer.')],
        },
      ],
    },
  },
];
