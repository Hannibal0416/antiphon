import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { DriverState, McpServerInfo } from '@antiphon/shared/mcp/api';
import { openHub } from '../helpers/hub';

const READY: DriverState = { version: '0.91.1', old: false, accessibility: true, screenRecording: true, reports: false };
const app = (name: string, title: string, allowed = true): McpServerInfo => ({ name, app: title, command: '', keys: [], builtIn: false, allowed });

async function page(t: TestContext, driver: DriverState, list: McpServerInfo[] = []) {
  const s = { driver, list, did: [] as unknown[] };
  const p = await openHub('apps', {
    'mcp.list': () => [{ name: 'playwright', command: 'npx it', keys: [], builtIn: true, allowed: true }, ...s.list],
    'apps.driver': () => s.driver,
    'apps.step': ({ step }) => void s.did.push(step),
    'apps.installed': () => [
      { title: 'Notes', path: '/Applications/Notes.app' },
      { title: 'Terminal', path: '/Applications/Terminal.app' },
    ],
    'apps.add': ({ path }) => {
      if (path.includes('Terminal')) throw new Error("Terminal can't be used");
      s.list = [...s.list, app('notes', 'Notes', false)];
      return { name: 'notes', servers: s.list };
    },
    'mcp.allow': ({ name }) => (s.list = s.list.map((a) => (a.name === name ? { ...a, allowed: true } : a))),
    'mcp.remove': ({ name }) => (s.list = s.list.filter((a) => a.name !== name)),
    'mcp.test': () => {
      throw new Error('the app Notes is closed');
    },
  });
  t.after(() => p.close());
  p.window.HTMLDialogElement.prototype.showModal ??= () => {};
  await p.settle(20);
  const click = async (label: string) => {
    p.button(label).click();
    await p.settle(20);
  };
  return { p, s, click };
}

test('apps page: leads through what is missing of Cua Driver, one step after the other', async (t) => {
  const { p, s, click } = await page(t, {});
  assert.match(p.text('.list'), /Cua Driver.*Needs you/);
  assert.match(p.text('.detail'), /Install Cua Driver/);
  assert.equal(p.$('[data-key="step.permissions"]'), null, 'nothing to allow yet');
  await click('Install it');
  s.driver = { ...READY, screenRecording: false, reports: true };
  await click('Check again');
  assert.match(p.text('.detail'), /0\.91\.1 is installed.*Accessibility is on, and Screen Recording is off/);
  await click('Lead me through it');
  await click('Turn them off');
  s.driver = { ...READY, version: '0.3.2', old: true };
  await click('Check again');
  await click('Update it');
  assert.deepEqual(s.did, ['install', 'permissions', 'noReports', 'update']);
  s.driver = READY;
  await click('Check again');
  assert.match(p.text('.list'), /Ready/);
  assert.match(p.text('.detail'), /All is ready\. Add the first app/);
  s.driver = { noMac: true };
  await click('Check again');
  assert.match(p.text('.detail'), /only on a Mac/);
  assert.deepEqual(p.errors, []);
});

test('apps page: an app is added, allowed, tested and removed', async (t) => {
  const { p, click } = await page(t, READY);
  await click('Add an app…');
  const add = async () => {
    p.$('.newApp .actions button').click();
    await p.settle(20);
  };
  await add();
  assert.match(p.text('.newApp [role=alert]'), /Choose an app/);
  const choice = p.$('[data-key="newApp.app"]') as any;
  choice.value = '/Applications/Terminal.app';
  await add();
  assert.match(p.text('.newApp [role=alert]'), /Terminal can't be used/);
  choice.value = '/Applications/Notes.app';
  await add();
  assert.equal(p.$('.newApp'), null);
  assert.match(p.text('.detail'), /Notes.*Called notes in workflows.*not let agents use it yet/);
  await click('Allow…');
  assert.doesNotMatch(p.text('.detail'), /not let agents/);
  assert.match(p.text('.list'), /Notes.*Allowed/);
  assert.doesNotMatch(p.text('.list'), /playwright/);
  await click('Test');
  assert.match(p.text('.detail [role=status]'), /doesn't work: the app Notes is closed/);
  await click('Remove…');
  assert.match(p.text('.list'), /None yet/);
  assert.deepEqual(p.errors, []);
});
