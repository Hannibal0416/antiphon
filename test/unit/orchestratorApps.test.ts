import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { AppServers, setAppServers } from '@antiphon/core/apps/serve';
import { press } from '../helpers/app';
import { autoChat, flow, writes } from '../helpers/autoChat';
import { until } from '../helpers/window';

// Auto with Orchestrator, where the workflows use an app of the Mac.

test('orchestrator: jobs of a workflow that uses an app of the Mac get it, and the app is allowed only once', async (t) => {
  const looked: string[] = [];
  const window = { pid: 7, window_id: 70, layer: 0 };
  setAppServers(new AppServers({ call: async (tool) => (looked.push(tool), { text: '', data: { windows: [window] } }) as never }));
  t.after(() => setAppServers());
  const w = await autoChat(t);
  const file = path.join(os.homedir(), '.antiphon/apps.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([{ name: 'ask', id: 'com.example.ask', title: 'Ask' }]));
  t.after(() => fs.rmSync(file, { force: true }));
  // It is asked about when the workflow is saved.
  w.app.answers.push(press('Allow'));
  await w.hub.ask('workflows.save', { source: 'project', workflow: { ...flow('research'), lead: { ...flow('research').lead, mcp: ['ask'] } } });
  const yes = w.c.workflowTools!.startJobs!([
    { workflow: 'research', title: 'One', request: writes('one.txt', 'x\n') },
    { workflow: 'research', title: 'Two', request: writes('two.txt', 'x\n') },
  ]);
  await w.answer('yes');
  await yes;
  await until(() => fs.existsSync(path.join(w.project, 'two.txt')), `the result: ${w.infos().join(' | ')}`, 15_000);
  assert.equal(w.read('one.txt'), 'x\n');
  assert.equal(w.app.asked.filter((a: any) => /Let agents use Ask/.test(a.text)).length, 1);
  assert.deepEqual([...new Set(looked)], ['list_windows']);
});
