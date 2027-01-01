import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { agents } from '@antiphon/core/agents/index';
import { Driver, driverState } from '@antiphon/core/apps/driver';
import { AppServers } from '@antiphon/core/apps/serve';
import { Conversation } from '@antiphon/core/conversation';
import { saveWorkflow } from '@antiphon/core/workflows/store';
import { TeamChoice } from '@antiphon/core/workflows/teamChoice';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { emptyWorkflow, newMember } from '@antiphon/shared/workflows/edit';
import { AGENTS, closeAfter, noAccount, project, until, workflowsForClaude } from '../helpers/live';

/** Needs the app, signed in, and Cua Driver. The question stays in the user's history there. */
const APP = { name: 'perplexity', id: 'ai.perplexity.macv3', title: 'Perplexity' };
const isThere = async () => {
  const d = await driverState();
  return fs.existsSync('/Applications/Perplexity.app') && !!d.version && !d.old && !!d.accessibility && !!d.screenRecording;
};

for (const { agent, model } of AGENTS)
  test(`${agent.name}: an agent asks Perplexity, and writes the spec from the answer`, { timeout: 240_000 }, async (t) => {
    if (!(await isThere())) return t.skip('Perplexity or Cua Driver is not ready on this Mac');
    const cwd = project(t);
    noAccount(cwd);
    // The ready-made one, whose file lists its tools, after the button in the editor was pressed.
    const file = fs.readFileSync('ready-made/workflows/spec-driven/agents/spec-writer.md', 'utf8').replace(/^(tools: .*)$/m, '$1, mcp__workflow-perplexity');
    fs.mkdirSync(path.join(cwd, '.claude/agents'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude/agents/spec-writer.md'), file);
    const task =
      'Ask Perplexity exactly this one question: "In which year was the first version of the HTTP/2 standard published, and as which RFC?" Then write spec.md in the project folder, in at most ten lines: the answer, and a line that begins with "Sources:" and names the sources that Perplexity gives. Use nothing but its answer.';
    const w = {
      ...emptyWorkflow(),
      name: 'research',
      track: false,
      steps: [
        {
          id: 'a',
          kind: 'agents' as const,
          title: 'Write the spec',
          instructions: '',
          members: [{ ...newMember('spec-writer', task), model: agent.id === 'claude' ? 'sonnet' : '', mcp: [APP.name] }],
        },
      ],
    };
    saveWorkflow({ cwd, configDir: cwd }, { source: 'project', workflow: w });
    workflowsForClaude(cwd);
    const teams = new TeamChoice({ cwd: () => cwd, configDir: () => cwd, recall: () => undefined, remember: () => {} });
    const c = new Conversation(cwd, async () => 'yes', agents);
    // What it did there, as an agent could also find the answer in another way.
    const driver = new Driver();
    const typed: unknown[] = [];
    const servers = new AppServers({
      call: (tool, input) => {
        if (tool === 'type_text') typed.push(input.text);
        return driver.call(tool, input);
      },
      close: () => driver.close(),
    });
    closeAfter(t, async () => {
      await c.detach();
      c.dispose();
      servers.close();
    });
    const inside = c as any;
    c.useAgent(agent.id as AgentId, false);
    inside.config.model = agent.id === 'claude' ? 'sonnet' : model;
    inside.config.permissionMode = 'acceptEdits';
    c.workflow = (name) => teams.command(name);
    // As after the user allowed it.
    c.readyServers = async () => [await servers.ready(APP)];
    const asked: string[] = [];
    c.on('ask', (ask) => {
      if (ask?.kind === 'permission') setTimeout(() => (asked.push(JSON.stringify(ask)), c.answerPermission(ask.id, 'yes')), 50);
      if (ask?.kind === 'question') setTimeout(() => c.answerQuestion(ask.id, ask.options[0].label), 50);
    });
    let said = '';
    c.on('assistantText', (s: string) => (said += s));
    // The organization of a Copilot plan can forbid all MCP servers, and nothing may get around that.
    const blocked = () => /blocked by policy:.*workflow-perplexity/.test(said);
    const errors: string[] = [];
    c.on('error', (e) => errors.push(e));
    const spec = path.join(cwd, 'spec.md');
    const began = Date.now();
    await c.sendText('/research Write the spec about HTTP/2. Go ahead without asking me.');
    await until(() => errors.length > 0 || ((blocked() || fs.existsSync(spec)) && !c.busy), 200_000);
    console.log(
      `${agent.name}: ${Math.round((Date.now() - began) / 1000)} s\n${fs.existsSync(spec) ? fs.readFileSync(spec, 'utf8') : 'no spec'}\nasked: ${asked.map((a) => a.slice(0, 200)).join('\n') || 'nothing'}\nerrors: ${errors.join()}`,
    );
    if (blocked()) {
      assert.deepEqual(typed, []);
      return t.skip('the policy of this account blocks MCP servers');
    }
    assert.deepEqual(errors, []);
    assert.match(typed.join(), /HTTP\/2/, 'it asked there');
    assert.match(fs.readFileSync(spec, 'utf8'), /2015[\s\S]*7540|7540[\s\S]*2015/);
    assert.match(fs.readFileSync(spec, 'utf8'), /^\W*Sources:/m);
    // Copilot's calls don't say for sure which server they are for.
    if (agent.id !== 'copilot') assert.ok(!asked.some((a) => /workflow-perplexity/.test(a)), 'not asked before each step in the app');
  });
