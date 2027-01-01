import type { DeskCommand, DeskEvent, DeskProject, DeskShell, TerminalCommand } from '@antiphon/shared/desk/messages';
import { button, make } from '../elements';
import { keepingFocus, named } from './again';
import type { BottomTab } from './bottom';
import { icon } from './icons';
import { openMenu, type Item } from './menu';
import { Screen } from './screen';
import { iconButton } from './side';
import { newName } from './view';

export interface TerminalsHost {
  send(command: DeskCommand): void;
  /** The window of its own that this is in. Without one, it is the panel below the chats. */
  window?: string;
  /** The user ended the last one of the project in front. */
  empty(): void;
}

const NEW = 'New Terminal';
const NEW_WINDOW = 'New Terminal Window';
const SPLIT = 'Split Terminal';
const KILL = 'Kill Terminal';

/** The terminals of each project: those of one group next to each other, and a list of all at the side, as in VS Code. */
export class Terminals implements BottomTab {
  readonly id = 'terminal';
  readonly name = 'Terminal';
  readonly element = make('div', 'terminals');
  /** The buttons for the one in front. */
  readonly actions = make('div', 'terminalActions');
  private readonly places = make('div', 'screens');
  private readonly list = make('div', 'terminalList');
  /** By the ids of their shells. */
  private readonly screens = new Map<string, Screen>();
  /** The one that the user was in last, by project. */
  private readonly active = new Map<string, string>();
  /** Made here, and not yet there, by project. */
  private readonly coming = new Map<string, string>();
  private project: DeskProject | undefined;
  /** Those of the project in front. */
  private shells: DeskShell[] = [];
  private wantsCursor = false;

  constructor(private readonly host: TerminalsHost) {
    this.list.setAttribute('role', 'group');
    this.list.setAttribute('aria-label', 'Terminals');
    this.element.append(this.places, this.list);
    this.places.addEventListener('focusin', (e) => {
      const at = [...this.screens].find(([, screen]) => screen.element.contains(e.target as Node))?.[0];
      if (at !== undefined && at !== this.now?.id) this.choose(at, false);
    });
    // Before xterm, which would take them for something that is typed.
    this.element.addEventListener(
      'keydown',
      (e) => {
        if (!e.metaKey || !e.shiftKey || e.ctrlKey || e.altKey || !(e.code === 'BracketLeft' || e.code === 'BracketRight')) return;
        e.preventDefault();
        e.stopPropagation();
        this.step(e.code === 'BracketRight' ? 1 : -1);
      },
      { capture: true },
    );
    new ResizeObserver(() => this.fit()).observe(this.places);
    const paint = () => this.screens.forEach((screen) => screen.paint());
    // Another style is an attribute of the page, and light or dark is a class of its body.
    new MutationObserver(paint).observe(document.documentElement, { attributes: true });
    new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  /** The one that the buttons are about. */
  get now(): DeskShell | undefined {
    const active = this.project && this.active.get(this.project.id);
    return this.shells.find((s) => s.id === active) ?? this.shells[0];
  }

  /** What the app says about all projects. Those that are gone from this window go here too, also while nothing of this is seen. */
  known(projects: DeskProject[]): void {
    const here = new Set(projects.flatMap((p) => this.in(p).map((s) => s.id)));
    for (const [id, screen] of this.screens) {
      if (here.has(id)) continue;
      screen.close();
      this.screens.delete(id);
    }
    for (const id of this.coming.keys()) if (!projects.some((p) => p.id === id && p.state === 'open')) this.coming.delete(id);
  }

  private in(project: DeskProject): DeskShell[] {
    return project.shells.filter((s) => s.window === this.host.window);
  }

  draw(project: DeskProject | undefined): void {
    const before = this.project;
    const { shells: had, now: wasIn } = this;
    this.project = project;
    if (!project) return;
    this.shells = this.in(project);
    const coming = this.coming.get(project.id);
    if (coming !== undefined && this.shells.some((s) => s.id === coming)) {
      this.coming.delete(project.id);
      this.active.set(project.id, coming);
      this.wantsCursor = true;
    } else if (before?.id === project.id && wasIn && !this.shells.some((s) => s.id === wasIn.id)) {
      // As in VS Code: first the one next to it, then the one that has its place in the list.
      const at = had.findIndex((s) => s.id === wasIn.id);
      const next = this.shells.filter((s) => s.group === wasIn.group).at(-1) ?? this.shells[Math.min(at, this.shells.length - 1)];
      if (next) this.active.set(project.id, next.id);
      this.wantsCursor = true;
    }
    if (!this.shells.length && !this.coming.has(project.id)) {
      // The user ended the last one. Else there was none yet.
      if (before?.id === project.id && had.length) return this.host.empty();
      if (this.host.window === undefined) this.make();
    }
    this.show();
  }

  focus(): void {
    const { now } = this;
    if (now) this.screens.get(now.id)?.focus();
    // It is on its way.
    else this.wantsCursor = true;
  }

  hear(event: Extract<DeskEvent, { shell: string }>): void {
    const screen = this.screens.get(event.shell);
    if (event.type === 'shellOutput') screen?.output(event.text, event.again);
    else if (event.type === 'shellEnded') screen?.ended(event.code, event.error);
  }

  does(command: TerminalCommand): void {
    const { project, now } = this;
    if (!project) return;
    // Showing the panel has just made the first one.
    if (!now && this.coming.has(project.id) && command !== 'newTerminalWindow') return;
    if (command === 'newTerminal') this.make();
    else if (command === 'newTerminalWindow') newTerminalWindow(project.id, this.host.send);
    else if (command === 'splitTerminal') this.make(now?.id);
    else if (now) this.kill(now.id);
  }

  /** Puts this one in front. */
  choose(id: string, withCursor = true): void {
    if (!this.project) return;
    this.active.set(this.project.id, id);
    this.wantsCursor = withCursor;
    this.show();
  }

  /** Also over a click on the button while the one before is still on its way. */
  private make(beside?: string): void {
    const project = this.project!.id;
    const shell = newName('t');
    this.coming.set(project, shell);
    this.host.send({ type: 'shellNew', project, shell, ...(beside !== undefined && { beside }) });
  }

  private kill(shell: string): void {
    this.host.send({ type: 'shellKill', project: this.project!.id, shell });
  }

  private step(by: 1 | -1): void {
    const { shells, now } = this;
    if (!now || shells.length < 2) return;
    this.choose(shells[(shells.indexOf(now) + by + shells.length) % shells.length].id);
  }

  /** Draws the group in front, the list and the buttons. */
  private show(): void {
    const { shells, now, project } = this;
    const group = shells.filter((s) => s.group === now?.group);
    for (const [id, screen] of this.screens) screen.element.hidden = !group.some((s) => s.id === id);
    // In the order of the list, without moving any: that would take the cursor out of it.
    group.forEach(({ id, title }, i) => {
      if (!this.screens.has(id)) this.screens.set(id, new Screen(this.places, (c) => this.host.send({ ...c, project: project!.id, shell: id } as DeskCommand)));
      const { element } = this.screens.get(id)!;
      element.style.order = String(i);
      element.classList.toggle('first', !i);
      element.classList.toggle('active', group.length > 1 && id === now?.id);
      element.setAttribute('role', 'group');
      element.setAttribute('aria-label', `Terminal ${title}`);
    });
    this.drawList();
    this.drawActions();
    this.fit();
    if (!this.wantsCursor || !now) return;
    this.wantsCursor = false;
    this.screens.get(now.id)!.focus();
  }

  private fit(): void {
    for (const screen of this.screens.values()) if (!screen.element.hidden && this.project) screen.fit();
  }

  private drawList(): void {
    const { shells, now } = this;
    this.list.hidden = shells.length < 2;
    keepingFocus(this.list, () => {
      this.list.replaceChildren(...(this.list.hidden ? [] : shells.map((s, i) => this.line(s, s === now, shells[i - 1]?.group === s.group, shells[i + 1]?.group === s.group))));
      return this.list;
    });
  }

  /** `after` and `before`: whether the one above and the one below are next to it. */
  private line(shell: DeskShell, isNow: boolean, after: boolean, before: boolean): HTMLElement {
    const el = make('div', 'terminalLine');
    const name = named(
      button('', 'row', () => this.choose(shell.id)),
      `terminal ${shell.id}`,
    );
    const branch = after ? (before ? '├' : '└') : before ? '┌' : '';
    if (branch) {
      const tie = make('span', 'tie', branch);
      tie.setAttribute('aria-hidden', 'true');
      name.append(tie);
    }
    name.append(icon('terminal')!, make('span', 'rowText', shell.title));
    name.title = shell.title;
    name.setAttribute('aria-pressed', String(isNow));
    const split = named(
      iconButton('split', SPLIT, () => this.make(shell.id)),
      `split ${shell.id}`,
    );
    const kill = named(
      iconButton('trash', KILL, () => this.kill(shell.id)),
      `kill ${shell.id}`,
    );
    el.append(name, split, kill);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMenu(name, shell.title, this.aboutOne(shell));
    });
    return el;
  }

  private aboutOne(shell: DeskShell): (Item | null)[] {
    return [{ label: SPLIT, about: '⌘\\', run: () => this.make(shell.id) }, ...this.ways(shell), null, { label: KILL, run: () => this.kill(shell.id) }];
  }

  /** Where else it can go. */
  private ways(shell: DeskShell): Item[] {
    const move = (to: 'window' | 'panel') => this.host.send({ type: 'moveShell', project: this.project!.id, shell: shell.id, to });
    const inOwn = this.host.window !== undefined;
    return [
      // One that is alone in its window has gone there already.
      ...(inOwn && this.shells.length < 2 ? [] : [{ label: 'Move Terminal into New Window', run: () => move('window') }]),
      ...(inOwn ? [{ label: 'Move Terminal into Panel', run: () => move('panel') }] : []),
    ];
  }

  private drawActions(): void {
    const { now, shells } = this;
    keepingFocus(this.actions, () => {
      const more = iconButton('more', 'More about this terminal', () =>
        openMenu(more, 'This terminal', [
          ...this.ways(now!),
          ...(shells.length > 1
            ? [
                { label: 'Next Terminal', about: '⇧⌘]', run: () => this.step(1) },
                { label: 'Previous Terminal', about: '⇧⌘[', run: () => this.step(-1) },
              ]
            : []),
        ]),
      );
      more.setAttribute('aria-haspopup', 'menu');
      const launch = iconButton('down', 'Start a terminal…', () =>
        openMenu(launch, 'Start', [
          { label: NEW, about: '⌃⇧`', run: () => this.does('newTerminal') },
          { label: NEW_WINDOW, about: '⌃⌥⇧`', run: () => this.does('newTerminalWindow') },
          { label: SPLIT, about: '⌘\\', run: () => this.does('splitTerminal') },
        ]),
      );
      launch.classList.add('launch');
      launch.setAttribute('aria-haspopup', 'menu');
      const parts: HTMLElement[] = [];
      // The list says it, once there is one.
      if (now && shells.length === 1) {
        const name = make('span', 'terminalName');
        name.append(icon('terminal')!, make('span', '', now.title));
        parts.push(name);
      }
      parts.push(
        iconButton('plus', NEW, () => this.does('newTerminal')),
        launch,
      );
      if (now)
        parts.push(
          iconButton('split', SPLIT, () => this.does('splitTerminal')),
          iconButton('trash', KILL, () => this.does('killTerminal')),
          more,
        );
      this.actions.replaceChildren(...parts);
      return this.actions;
    });
  }
}

export const newTerminalWindow = (project: string, send: (command: DeskCommand) => void): void => send({ type: 'shellWindow', project, shell: newName('t') });
