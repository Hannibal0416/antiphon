import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { HELPER_AGENTS, type AgentId } from '@antiphon/shared/agents/common/abilities';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { AgentsApi } from '@antiphon/shared/library/api';
import { chatRequest, commandRequest, hookRequest } from '@antiphon/core/library/chat';
import { isLink } from '@antiphon/core/workflows/files';
import { copyPlaces, listCopies, madeOf, makeCopies, removeCopy, unmake } from '@antiphon/core/library/copies';
import { editableCommand, listCommands, saveCommand } from '@antiphon/core/library/commands';
import { addHook, hookPlaces, hooksFile, listHooks, removeHook } from '@antiphon/core/library/hooks';
import { agentFolders, homeOf, howToWrite } from '@antiphon/core/library/homes';
import { folders, newDir, newSources, type Kind, type Places } from '@antiphon/core/library/places';
import { editableSkill, listSkills, saveSkillSettings } from '@antiphon/core/library/skills';
import { editableAgent, listAgents, readAgentFile, saveAgent } from '@antiphon/core/library/store';

export function agentsHandlers(ctx: HubContext): Handlers<AgentsApi> {
  const places = (): Places => ({ cwd: ctx.cwd(), configDir: ctx.configDir() });
  /** Agents, skills, commands and hooks as Claude Code last knew them. */
  const snapshot = () => JSON.stringify([listAgents(places()), listSkills(places()), listCommands(places()), listHooks(places())]);
  let known = '';
  const changed = () => {
    known = snapshot();
    ctx.setupChanged();
    ctx.changed('agents');
  };

  // Claude or the user may also change the files outside the page.
  let watched = '';
  let watchers: vscode.Disposable[] = [];
  let timer: NodeJS.Timeout | undefined;
  const check = () => {
    if (watched && snapshot() !== known) changed();
  };
  // VS Code doesn't notice files in a folder outside the project that didn't exist before.
  ctx.onReply(check);
  const watch = () => {
    const dirs = (['agents', 'skills', 'commands'] as Kind[]).flatMap((kind) => (kind === 'agents' ? agentFolders(places()) : folders(places(), kind)).map((f) => f.dir));
    if (watched === dirs.join()) return;
    watched = dirs.join();
    known = snapshot();
    for (const w of watchers) w.dispose();
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 300);
    };
    const patterns = [
      ...dirs.map((dir) => [dir, '**/*.{md,toml}']),
      ...hookPlaces(places())
        .map((p) => hooksFile(places(), p))
        .map((file) => [path.dirname(file), path.basename(file)]),
    ];
    watchers = patterns.flatMap(([dir, pattern]) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), pattern));
      return [w, w.onDidChange(soon), w.onDidCreate(soon), w.onDidDelete(soon)];
    });
  };
  const trash = async (file: string) => {
    // A link is only taken away: what it leads to is kept elsewhere for a reason.
    if (isLink(file)) fs.unlinkSync(file);
    else await vscode.workspace.fs.delete(vscode.Uri.file(file), { recursive: true, useTrash: true });
  };
  /** Moves an original to the Trash, and takes away what other agents got of it if the user wants that. */
  const drop = async (original: string, file: string, copies?: boolean) => {
    const { places: made } = copies ? madeOf(copyPlaces(places()), original) : { places: [] };
    await trash(file);
    made.forEach(unmake);
    changed();
  };
  const others = (ids: string[]) => ids.filter((id): id is AgentId => Object.hasOwn(HELPER_AGENTS, id));
  return {
    'copies.list': ({ to }) => {
      watch();
      return listCopies(copyPlaces(places()), others(to));
    },
    'copies.make': ({ items }) => {
      const problems = makeCopies(
        copyPlaces(places()),
        items.filter((i) => others([i.to]).length),
      );
      ctx.setupChanged(); // the agent the user talks to may be one of them
      return problems;
    },
    'copies.remove': async ({ item }) => {
      if (!others([item.to]).length) throw new Error(`unknown agent ${item.to}`);
      await removeCopy(copyPlaces(places()), item, trash);
      ctx.setupChanged();
    },
    'copies.of': ({ file }) => {
      const { states } = madeOf(copyPlaces(places()), file);
      return (Object.keys(states) as AgentId[]).filter((id) => ['linked', 'copied', 'old'].includes(states[id]!));
    },
    'agents.list': () => {
      watch();
      check(); // a plugin may have been changed or updated elsewhere
      return { agents: listAgents(places()), projectDir: newDir(places(), 'agents', 'project'), userDir: newDir(places(), 'agents', 'user') };
    },
    'agents.readFile': async () => {
      const [from] = (await vscode.window.showOpenDialog({ canSelectFiles: true, title: 'Import a sub-agent', openLabel: 'Import', filters: { 'Sub-agent': ['md', 'toml'] } })) ?? [];
      if (!from) return undefined;
      const read = readAgentFile(from.fsPath);
      const skills = listSkills(places()).map((s) => (s.plugin ? `${s.plugin}:${s.name}` : s.name));
      return { ...read, missing: read.settings.skills.filter((s) => !skills.includes(s)) };
    },
    'skills.list': () => {
      watch();
      return { skills: listSkills(places()), sources: newSources(places(), 'skills') };
    },
    'skills.saveSettings': (p) => {
      saveSkillSettings(places(), p);
      changed();
    },
    'agents.chat': async (p) => {
      watch();
      const source = p.source === 'project' ? 'project' : 'user';
      const agent = p.what === 'agent' && p.file ? editableAgent(places(), p.file) : undefined;
      const name = agent?.name ?? (p.file && editableSkill(places(), p.file).name);
      const by = p.what === 'agent' ? (agent ?? p.draft)?.by?.agent : undefined;
      // One that is kept elsewhere is written the way that everyone reads.
      const own =
        by && Object.hasOwn(HELPER_AGENTS, by) && (!agent || agent.file.startsWith(homeOf(places(), source, by).dir + path.sep)) ? howToWrite(by, homeOf(places(), source, by).dir) : undefined;
      const { text, note } = chatRequest(p, { name, dir: newDir(places(), p.what === 'skill' ? 'skills' : 'agents', source), own }, ctx.maker());
      await ctx.send(text, note);
    },
    'commands.list': () => {
      watch();
      check();
      return { commands: listCommands(places()), sources: newSources(places(), 'commands') };
    },
    'commands.save': (p) => {
      const saved = saveCommand(places(), p);
      changed();
      return saved;
    },
    'commands.delete': ({ file, copies }) => drop(file, editableCommand(places(), file).file, copies),
    // Its folder, with everything in it.
    'skills.delete': ({ file, copies }) => drop(file, path.dirname(editableSkill(places(), file).file), copies),
    'commands.chat': async (p) => {
      watch();
      const name = p.file && editableCommand(places(), p.file).name;
      const { text, note } = commandRequest(p, { name, dir: newDir(places(), 'commands', p.source === 'project' ? 'project' : 'user') }, ctx.maker());
      await ctx.send(text, note);
    },
    'hooks.list': () => {
      watch();
      check();
      return listHooks(places());
    },
    'hooks.add': (p) => {
      addHook(places(), p);
      changed();
    },
    'hooks.remove': (p) => {
      removeHook(places(), p);
      changed();
    },
    'hooks.chat': async (p) => {
      watch();
      const all = listHooks(places());
      // The hook comes from the page, so only listed ones count.
      const same = p.hook && JSON.stringify(p.hook);
      const group = same ? all.find((g) => g.hooks.some((h) => JSON.stringify(h) === same)) : all.find((g) => g.source === p.place);
      if (!group || group.source === 'plugin') throw new Error(same ? 'this hook can no longer be changed' : "hooks can't be saved there");
      const { text, note } = hookRequest(p, group.file ?? '', false, ctx.maker());
      await ctx.send(text, note);
    },
    'agents.save': (p) => {
      const old = p.file === undefined ? undefined : editableAgent(places(), p.file);
      const by = p.settings.by?.agent;
      // One that is set to one agent is only for that one from now on.
      const made = old && by && by !== old.by?.agent ? madeOf(copyPlaces(places()), old.file).places : [];
      const saved = saveAgent(
        places(),
        p,
        made.map((m) => m.target),
      );
      made.filter((m) => m.target !== saved.file).forEach(unmake);
      changed();
      return saved;
    },
    'agents.delete': async ({ file, copies }) => {
      await drop(file, editableAgent(places(), file).file, copies);
      return true;
    },
  };
}
