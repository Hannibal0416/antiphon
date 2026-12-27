import assert from 'node:assert/strict';
import { test } from 'node:test';

// docs/tla/SharedChat.tla, with the same steps under the same names. This tries every order of them, and needs no Java.

type Doing = 'wants' | 'read' | 'judge' | 'make' | 'check' | 'clear' | 'runs' | 'closing' | 'closed' | 'crashed';
type Msg = 'none' | 'way' | 'given' | 'took' | 'back';
interface State {
  /** By number. 0 = there is no such file. */
  owner: number[];
  freed: boolean[];
  pc: Doing[];
  n: number[];
  agent: boolean[];
  at: number[];
  msg: Msg[];
  given: number[];
  crashes: number;
}
interface Sizes {
  windows: number;
  takes: number;
  crashes: number;
  checks: boolean;
  stopsFirst: boolean;
  /** Windows whose user writes something: the first ones. */
  writers: number;
}

const topOf = (s: State) => s.owner.reduce((top, w, n) => (w ? n : top), 0);

/** All that can happen next. Windows count from 1. */
function* next(s: State, o: Sizes): Generator<[step: string, State]> {
  const change = (step: string, w: number, f: (x: State) => void): [string, State] => {
    const x = structuredClone(s);
    f(x);
    return [`${step}(${w})`, x];
  };
  const hangUp = (x: State, w: number) => {
    x.at.forEach((at, v) => {
      if (at !== w || v === w) return;
      x.at[v] = v;
      if (x.msg[v] === 'way' || x.msg[v] === 'given') x.msg[v] = 'back';
    });
  };
  const top = topOf(s);
  for (let w = 1; w <= o.windows; w++) {
    const n = s.n[w];
    switch (s.pc[w]) {
      case 'wants':
        if (s.at[w] === w) yield change('Look', w, (x) => ((x.n[w] = top), (x.pc[w] = top ? 'read' : 'make')));
        break;
      case 'read':
        yield change('Read', w, (x) => (x.pc[w] = s.owner[n] ? 'judge' : 'wants'));
        break;
      case 'judge': {
        const by = s.owner[n];
        yield change('Judge', w, (x) => {
          if (s.freed[n] || (by && s.pc[by] === 'crashed')) return (x.pc[w] = 'make');
          if (by && s.pc[by] === 'runs') x.at[w] = by;
          return (x.pc[w] = 'wants');
        });
        break;
      }
      case 'make':
        if (n < o.takes) yield change('Make', w, (x) => (s.owner[n + 1] ? (x.pc[w] = 'wants') : ((x.owner[n + 1] = w), (x.n[w] = n + 1), (x.pc[w] = 'check'))));
        break;
      case 'check':
        yield change('Check', w, (x) => (o.checks && top !== n ? (x.pc[w] = 'wants') : ((x.pc[w] = 'clear'), (x.agent[w] = true))));
        break;
      case 'clear':
        yield change('Clear', w, (x) => {
          if (s.freed.some((f, i) => f && i < n)) return (x.freed = s.freed.map((f, i) => f && i >= n));
          x.owner = s.owner.map((v, i) => (i < n ? 0 : v));
          return (x.pc[w] = 'runs');
        });
        break;
      case 'closed':
        yield change('Open', w, (x) => (x.pc[w] = 'wants'));
        break;
      case 'runs':
        yield change('Close', w, (x) => ((x.pc[w] = 'closing'), !o.stopsFirst && (x.freed[n] = true)));
        break;
      case 'closing':
        if (s.agent[w]) yield change('Stopped', w, (x) => (x.agent[w] = false));
        else yield change('Free', w, (x) => ((x.freed[n] = true), (x.pc[w] = 'closed'), hangUp(x, w)));
        break;
    }
    if (s.pc[w] !== 'crashed' && s.pc[w] !== 'closed' && s.crashes < o.crashes) yield change('Crash', w, (x) => ((x.pc[w] = 'crashed'), (x.agent[w] = false), x.crashes++, hangUp(x, w)));
    if (s.at[w] === w || s.pc[w] === 'crashed') continue;
    if (s.msg[w] === 'none' && w <= o.writers) yield change('Write', w, (x) => (x.msg[w] = 'way'));
    if (s.msg[w] === 'way' && s.pc[s.at[w]] === 'runs') yield change('Arrive', w, (x) => ((x.msg[w] = 'given'), x.given[w]++));
    if (s.msg[w] === 'given') yield change('Took', w, (x) => (x.msg[w] = 'took'));
  }
}

const RULES: Record<string, (s: State) => boolean> = {
  OneAgent: (s) => s.agent.filter(Boolean).length <= 1,
  Once: (s) => s.given.every((n) => n <= 1),
  NotLost: (s) => s.msg.every((m, w) => (m !== 'took' || s.given[w] === 1) && (m !== 'way' || s.at[w] !== w)),
};

/** Tries every order. Gives back the first rule that is broken, and how it came to that. */
function explore(o: Sizes): { states: number; broken?: string; how?: string[] } {
  const each = <T>(value: T) => Array.from({ length: o.windows + 1 }, () => value);
  const files = <T>(value: T) => Array.from({ length: o.takes + 1 }, () => value);
  const first: State = {
    owner: files(0),
    freed: files(false),
    pc: ['crashed', ...each<Doing>('wants').slice(1)],
    n: each(0),
    agent: each(false),
    at: each(0).map((_, w) => w),
    msg: each<Msg>('none'),
    given: each(0),
    crashes: 0,
  };
  /** Each state, and the one before it. */
  const seen = new Map<string, { from?: string; step?: string }>([[JSON.stringify(first), {}]]);
  /** Who can get to which state, for the last rule. */
  const before = new Map<string, string[]>();
  const goal: string[] = [];
  const wanting: string[] = [];
  const how = (key: string) => {
    const steps: string[] = [];
    for (let at = seen.get(key)!; at.step; at = seen.get(at.from!)!) steps.unshift(at.step);
    return steps;
  };
  for (const key of seen.keys()) {
    const s = JSON.parse(key) as State;
    for (const [name, holds] of Object.entries(RULES)) if (!holds(s)) return { states: seen.size, broken: name, how: how(key) };
    const isFull = topOf(s) >= o.takes;
    if (s.agent.some(Boolean) || isFull) goal.push(key);
    else if (s.pc.some((p) => !['closed', 'crashed', 'closing'].includes(p))) wanting.push(key);
    for (const [step, x] of next(s, o)) {
      // A number that nobody looks at any more makes no difference.
      x.pc.forEach((p, w) => ['wants', 'closed', 'crashed'].includes(p) && (x.n[w] = 0));
      const to = JSON.stringify(x);
      if (!seen.has(to)) seen.set(to, { from: key, step });
      if (step.startsWith('Crash')) continue;
      before.set(to, [...(before.get(to) ?? []), key]);
    }
  }
  // Someone: wherever a window wants it, it can still come to a window that runs it, without another crash.
  const reaches = new Set(goal);
  for (const key of reaches) for (const b of before.get(key) ?? []) reaches.add(b);
  const stuck = wanting.find((key) => !reaches.has(key));
  return { states: seen.size, ...(stuck && { broken: 'Someone', how: how(stuck) }) };
}

const SIZES: Sizes = { windows: 2, takes: 4, crashes: 1, checks: true, stopsFirst: true, writers: 2 };

test('a shared chat has one agent at a time, and no message is lost or sent twice, whatever happens in which order', () => {
  const two = explore(SIZES);
  assert.equal(two.broken, undefined, two.how?.join(' '));
  const three = explore({ ...SIZES, windows: 3, writers: 1, takes: 3 });
  assert.equal(three.broken, undefined, three.how?.join(' '));
  assert.ok(three.states > 10_000);
});

test('the rules catch it if a window doesn’t look again, or lets go before its agent has stopped', () => {
  assert.equal(explore({ ...SIZES, stopsFirst: false }).broken, 'OneAgent');
  const slow = explore({ ...SIZES, windows: 3, writers: 0, checks: false });
  assert.equal(slow.broken, 'OneAgent');
});
