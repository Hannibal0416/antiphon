import * as fs from 'node:fs';
import type { AgentId } from '@antiphon/shared/agents/common/abilities';
import { listWorkflows } from '../workflows/store';
import type { CopyItem } from '@antiphon/shared/library/api';
import { copyPlaces, makeCopies, originals, unmake, type CopyPlaces, type Original } from './copies';
import type { Places } from './places';

/**
 * Whatever is made in .agents for every agent while this runs also reaches the signed-in agents that look elsewhere, and
 * what was made from it follows it. What was there before is only shared on the Other agents page.
 */
export class Share {
  private known = new Map<string, Original>();
  private where = '';

  constructor(private readonly o: { places(): Places; ids(): AgentId[]; problem(text: string): void }) {
    this.look(this.places());
  }

  /** Call it when something may have changed. True if an agent has something new to read. */
  sync(): boolean {
    const places = this.places();
    // Another folder: nothing in it is new.
    if (this.where !== JSON.stringify(places)) {
      this.look(places);
      return false;
    }
    try {
      const now = new Map(originals(places).map((o) => [o.row.file, o]));
      let did = false;
      const wanted: CopyItem[] = [];
      const old = [...this.known].flatMap(([file, was]) => {
        const is = now.get(file);
        // It may only be broken for a moment, such as without a description.
        if (is ? is.text === was.text : fs.existsSync(file)) return [];
        return was.made.places.filter((p) => !is?.made.places.some((x) => x.target === p.target));
      });
      for (const place of old) {
        unmake(place);
        did = true;
      }
      for (const [file, { row, by, text, made }] of now) {
        const was = this.known.get(file);
        if (was?.text === text) continue;
        did = true;
        // If the user took one away, a change doesn't bring it back. One that always runs with one agent is only for that one.
        for (const to of this.o.ids())
          if (made.states[to] !== 'missing' || !by || by === to) if (made.states[to] === 'old' || (made.states[to] === 'missing' && was?.made.states[to] !== 'missing')) wanted.push({ ...row, to });
      }
      this.make(places, wanted);
      // Also if nothing is new: the user may have added or removed a link or copy.
      if (did) this.look(places);
      else this.remember(now);
      return did;
    } catch (err) {
      this.o.problem((err as Error).message);
      return false;
    }
  }

  /** Claude can only start a workflow, and the agents in it, that it finds. */
  workflowsForClaude(): boolean {
    if (!this.o.ids().includes('claude')) return false;
    const places = this.places();
    const all = originals(places);
    const missing = all.filter((o) => o.made.states.claude === 'missing');
    if (!missing.length) return false;
    const files = new Set(all.flatMap((o) => (o.row.kind === 'workflow' ? [o.row.file] : [])));
    const used = new Set(
      listWorkflows(places.cwd, places.configDir, places.home)
        .filter((w) => files.has(w.file))
        .flatMap((w) => [w.lead.agent, ...w.steps.flatMap((s) => s.members.map((m) => m.agent))]),
    );
    const wanted = missing.filter(({ row, by }) => row.kind === 'workflow' || (row.kind === 'agent' && (!by || by === 'claude') && used.has(row.name)));
    this.make(
      places,
      wanted.map(({ row }) => ({ ...row, to: 'claude' as const })),
    );
    this.look(places);
    return wanted.length > 0;
  }

  private make(places: CopyPlaces, wanted: CopyItem[]): void {
    const problems = wanted.length ? makeCopies(places, wanted) : [];
    if (problems.length) this.o.problem(`Not every agent can use what is new. ${problems.join('; ')}.`);
  }

  private look(places: CopyPlaces): void {
    const where = JSON.stringify(places);
    if (where !== this.where) this.known.clear();
    this.where = where;
    this.remember(new Map(originals(places).map((o) => [o.row.file, o])));
  }

  /** With those that can't be read right now, so that what was made from them is still known. */
  private remember(now: Map<string, Original>): void {
    this.known = new Map([...[...this.known].filter(([file]) => fs.existsSync(file)), ...now]);
  }

  private readonly places = () => copyPlaces(this.o.places());
}
