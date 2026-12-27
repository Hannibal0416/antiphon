import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { newDir } from '@antiphon/core/library/places';
import { installedPlugins } from '@antiphon/core/agents/claude/plugins';
import type { HubContext } from '@antiphon/core/hub/context';
import type { Handlers } from '@antiphon/shared/hub/messages';
import type { Draft, WorkflowsApi } from '@antiphon/shared/workflows/api';
import { allPlaces, ASK_PROJECT, cleanChoice, cleanPlace, keepPlace, projectPlace } from '@antiphon/core/workflows/askPlaces';
import { connectedOf } from '@antiphon/core/messengers/handlers';
import { workflowRequest } from '@antiphon/core/workflows/helper';
import { importPackage, packWorkflow, readPackage, viewPackage, writePackage, type Package } from '@antiphon/core/workflows/package';
import { listReady, readReady } from '@antiphon/core/workflows/ready';
import { listWorkflows, ownWorkflow, saveWorkflow } from '@antiphon/core/workflows/store';
import { readTeam, setTeamValue } from '@antiphon/core/workflows/team';
import { SCOPES, TEAM_PLUGIN } from '@antiphon/shared/workflows/teamKeys';

const DRAFTS = 'workflows.drafts';
/** On, unless it was switched off in this project. */
export const TRACK_PLUGIN = 'workflows.trackPlugin';

/** `home` is where the plugin team keeps the user's settings. */
export function workflowsHandlers(ctx: HubContext, home = os.homedir()): Handlers<WorkflowsApi> {
  const places = () => ({ cwd: ctx.cwd(), configDir: ctx.configDir() });
  const teamPlaces = () => ({ home, cwd: ctx.cwd() });
  const teamIsLoaded = () => installedPlugins(ctx.configDir(), ctx.cwd()).some((p) => p.name === TEAM_PLUGIN);
  const changed = () => {
    ctx.setupChanged();
    ctx.changed('workflows');
  };
  let read: Package | undefined;
  return {
    'workflows.list': () => ({
      workflows: listWorkflows(ctx.cwd(), ctx.configDir()),
      projectDir: newDir(places(), 'commands', 'project'),
      userDir: newDir(places(), 'commands', 'user'),
      drafts: ctx.recall<Draft[]>(DRAFTS) ?? [],
    }),
    'workflows.keepDrafts': ({ drafts }) => ctx.remember(DRAFTS, drafts),
    'workflows.save': (p) => {
      const saved = saveWorkflow(places(), p);
      const was = p.file && path.basename(p.file, '.md');
      keepPlace(ctx, saved.name, cleanChoice(p.ask), was);
      if (was && was !== saved.name) ctx.inbox()?.workflowRenamed(was, saved.name);
      changed();
      return saved;
    },
    'workflows.asking': async () => ({ connected: await connectedOf(ctx.messengers), project: projectPlace(ctx), places: allPlaces(ctx), starters: ctx.inbox?.()?.starters() ?? [] }),
    'workflows.askProject': ({ ask }) => {
      const place = cleanPlace(ask);
      if (ask && !place) throw new Error('choose a channel and who answers');
      ctx.remember(ASK_PROJECT, place);
    },
    'workflows.export': async ({ file }) => {
      const w = ownWorkflow(places(), file);
      const [to] = (await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: `Export ${w.name}`, openLabel: 'Export here' })) ?? [];
      if (!to) return false;
      const dir = path.join(to.fsPath, w.name);
      const { files, dropped, needs } = packWorkflow(places(), w);
      const there = [...files.keys()].filter((f) => fs.existsSync(path.join(dir, f)));
      if (
        there.length &&
        (await vscode.window.showWarningMessage(`Replace the workflow in ${dir}?`, { modal: true, detail: `These files are replaced: ${there.join(', ')}` }, 'Replace')) !== 'Replace'
      )
        return false;
      writePackage(dir, files);
      const notes = [dropped.length && `Left out, as they can run commands or hold keys: ${dropped.join(', ')}.`, needs.length && `Not included: ${needs.join(', ')}.`].filter(Boolean);
      const show = 'Show in Finder';
      void vscode.window.showInformationMessage([`Exported to ${dir}.`, ...notes].join(' '), show).then((pick) => {
        if (pick) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(dir, 'workflow.yml')));
      });
      return true;
    },
    'workflows.readPackage': async () => {
      const [from] = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, title: 'Import a workflow', openLabel: 'Import', filters: { Workflow: ['yml'] } })) ?? [];
      if (!from) return undefined;
      read = readPackage(from.fsPath);
      return viewPackage(places(), read);
    },
    'workflows.ready': () => listReady(),
    'workflows.readReady': ({ id }) => {
      read = readReady(id);
      return viewPackage(places(), read);
    },
    'workflows.import': (p) => {
      if (!read) throw new Error('choose the workflow again');
      const saved = importPackage(places(), read, p);
      read = undefined;
      keepPlace(ctx, saved.name, undefined); // of one that had this name before
      changed();
      ctx.changed('agents');
      return saved;
    },
    'workflows.chat': ({ idea, source }) => {
      const personal = source === 'user';
      const maker = ctx.maker();
      const { text, note } = maker.claude ? workflowRequest(idea, personal) : ctx.workflowByText().begin(idea, personal, maker);
      return ctx.send(text, note);
    },
    'workflows.delete': async ({ file }) => {
      const found = ownWorkflow(places(), file);
      await vscode.workspace.fs.delete(vscode.Uri.file(found.file), { useTrash: true });
      keepPlace(ctx, found.name, undefined);
      changed();
      return true;
    },
    'workflows.teamSettings': ({ scope }) => {
      if (!SCOPES.includes(scope)) throw new Error('unknown place');
      return teamIsLoaded() ? [readTeam(teamPlaces(), scope)] : [];
    },
    'workflows.teamTrack': () => ctx.recall<boolean>(TRACK_PLUGIN) !== false,
    'workflows.setTeamTrack': ({ track }) => ctx.remember(TRACK_PLUGIN, track),
    'workflows.setTeamSetting': ({ plugin, scope, key, value }) => {
      if (plugin !== TEAM_PLUGIN || !teamIsLoaded()) throw new Error(`the plugin ${plugin} is not loaded`);
      return setTeamValue(teamPlaces(), scope, key, value);
    },
  };
}
