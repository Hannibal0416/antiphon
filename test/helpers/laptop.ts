import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestContext } from 'node:test';
import type { DeskProject, EngineCommand, EngineStart, LaptopsView } from '@antiphon/shared/desk/messages';
import { idOf } from '../../apps/desktop/src/main/laptops/laptops';
import { app, folder, known, tick, type Known, type Program } from './deskMain';
import { freePort, throughTailscale } from './laptopLink';
import { fakeTailscale, NAME } from './phone';
import { until } from './window';

export type Side = ReturnType<typeof app>;

/** What the engine was told, without what it was told at the start. */
export const told = (p: Program, ...types: EngineCommand['type'][]): EngineCommand[] => p.got.filter((c) => c.type !== 'start' && (!types.length || types.includes(c.type)));
export const startOf = (p: Program): EngineStart => (p.got.find((c) => c.type === 'start') as { start: EngineStart }).start;
/** What the dialog of this one shows. */
export const viewOf = (side: Side): LaptopsView => (side.sent.filter((e) => e.type === 'laptops').at(-1) as { view: LaptopsView }).view;
export const projectOf = (side: Side): DeskProject => side.state.projects[0];

/** A busy Mac can hold up a test for longer than a moment, and that is no connection that broke. Tests break it themselves. */
const PATIENT = { beats: 30, dead: 30_000 };

/**
 * The app on two laptops of the user, both without Electron and with pretended programs: `air`, where the user sits, and `studio`
 * with the projects. They find each other through a pretended Tailscale. `isAdded`: as after the user typed the code.
 */
export async function twoLaptops(t: TestContext, { isAdded = true, grace = 60 } = {}) {
  const dir = folder(t);
  const tailscale = fakeTailscale(dir);
  const port = await freePort();
  process.env.ANTIPHON_LAPTOP_PORT = String(port);
  const me = { air: known('Air'), studio: known('Studio') };
  const way = throughTailscale();
  const peers = async () => [{ name: NAME, mac: 'Studio', online: true }];
  const start = (name: string, who: Known, more = {}): Side => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    const side = app(t, path.join(dir, name), true, who, { reach: way.reach, tailscale: { peers }, link: { pace: PATIENT, again: [20, 50] }, grace, rests: 60, ...more });
    side.wired.dialog.start();
    void side.send({ type: 'ready' });
    return side;
  };
  const it = {
    dir,
    me,
    way,
    port,
    tailscale,
    air: undefined as unknown as Side,
    studio: undefined as unknown as Side,
    startAir: (more = {}) => (it.air = start('air', me.air, more)),
    startStudio: (more = {}) => (it.studio = start('studio', me.studio, more)),
    /** As when the app is closed. */
    quit: (side: Side) => side.wired.leaveAll(),
    /** What the studio is called on the other one. */
    get id(): string {
      return idOf({ key: me.studio.key.open });
    },
    /** Opens this folder of the studio on the other one, which trusts it already. */
    async open(name = 'shop'): Promise<{ folder: string; there: Program; project: DeskProject }> {
      const there = it.studio.project(name);
      it.studio.desk.folders.trust(there);
      await it.air.send({ type: 'openProject', laptop: it.id, folder: there });
      await until(() => it.studio.programs.some((p) => p.folder === there), 'the program of the project over there');
      const program = it.studio.programs.filter((p) => p.folder === there).at(-1)!;
      program.say({ type: 'open', pages: { chat: 'their chat', hub: 'their hub' } });
      await until(() => it.air.state.projects.some((p) => p.folder === there && p.state === 'open'), 'the project on this one');
      return { folder: there, there: program, project: it.air.state.projects.find((p) => p.folder === there)! };
    },
    /** As long as it takes until both have said everything. */
    async settled(): Promise<void> {
      for (let i = 0; i < 4; i++) await tick();
    },
  };
  if (isAdded) {
    const guest = { id: 'air-1', name: 'Air', key: me.air.key.open, added: 1, seen: 1 };
    me.studio.shelf.change({ guests: [guest] });
    me.air.shelf.change({ others: [{ id: guest.id, host: `${NAME}:${port}`, mac: 'Studio', key: me.studio.key.open }] });
    const door = path.join(dir, 'studio/data/door');
    fs.mkdirSync(door, { recursive: true });
    fs.writeFileSync(path.join(door, 'door.json'), JSON.stringify({ on: true, port }));
  }
  it.startStudio();
  it.startAir();
  if (isAdded) await until(() => it.studio.wired.dialog.isReady, 'the door');
  return it;
}
