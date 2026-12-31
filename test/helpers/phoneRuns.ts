import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { PanelCommand } from '@antiphon/shared/panel/messages';
import type { ListedRun } from '@antiphon/shared/runs/api';
import type { PhoneRun, PhoneRunView, RunRef } from '@antiphon/shared/phone/messages';
import { TEMPLATES } from './templates';
import { door } from './phone';
import { tool } from './together';
import { steps, until } from './window';

export { tool };

/** A real window with its door for phones, a phone, and the workflow /look in the project. */
export async function withRuns(t: TestContext, root?: string) {
  const w = await door(t, root);
  const two = structuredClone(TEMPLATES.find((x) => x.title === 'Build and review')!.workflow);
  const report = { ...two.steps[0], id: 'report', title: 'Report' };
  const workflow = { ...two, name: 'look', steps: [...two.steps, report] };
  await w.hub.ask('workflows.save', { source: 'project', workflow });
  const p = await w.phone();
  const runs = () => w.hub.ask('runs.list') as Promise<ListedRun[]>;
  const listed = (): PhoneRun[] =>
    p
      .of('list')
      .at(-1)
      ?.projects.flatMap((x) => x.runs) ?? [];
  /** One in the background, whose lead does this. Gives it as the phone's list has it. */
  const start = async (...todo: object[]): Promise<PhoneRun> => {
    const before = new Set(listed().map((r) => r.id));
    await w.hub.ask('runs.start', { workflow: 'look', request: steps(...todo), where: 'project' });
    const found = () => listed().find((r) => !before.has(r.id));
    await until(found, 'the run in the list');
    return found()!;
  };
  /** A step at which the pretend agent stays until `go()`, so that no test depends on how long something takes. */
  const hold = (name = 'go') => {
    const file = path.join(w.dir, name);
    return { until: file, go: () => fs.writeFileSync(file, '') };
  };
  const inList = (id: string) => listed().find((r) => r.id === id)!;
  /** The page of a run, opened on the phone. */
  const open = async (run: { window: string; id: string }) => {
    const ref: RunRef = { window: run.window, run: run.id };
    assert.equal((await p.do({ type: 'open', run: ref })).status, 200);
    const views = (): PhoneRunView[] => p.of('run').flatMap((m) => (m.run.run === ref.run ? [m.view] : []));
    /** Waits for one like this, and gives it. */
    const shows = async (like: (view: PhoneRunView) => unknown, what: string) => {
      await until(() => views().length && like(views().at(-1)!), what);
      return views().at(-1)!;
    };
    const closed = async () => {
      const found = () => p.of('closed').find((m) => m.run?.run === ref.run);
      await until(found, 'the page of the run is closed');
      return found()!;
    };
    /** What the user does there. */
    const act = (command: object, key?: string) => p.do({ type: 'do', run: ref, command: command as PanelCommand }, key);
    return { ref, views, shows, closed, act };
  };
  return { ...w, p, runs, listed, start, hold, inList, open };
}
