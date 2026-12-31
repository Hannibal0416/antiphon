import type { ContextInfo } from '@antiphon/shared/types';
import { has } from './app';
import { $, input, make, post } from './dom';
import { level, limitBars } from './limits';
import { closeMenu } from './menus';
import { modelName, ui } from './state';
import { tr } from './words';

const dialog = $<HTMLDialogElement>('usageDialog');

export function formatTokens(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function share(part: number, whole: number): string {
  const p = whole > 0 ? (part / whole) * 100 : 0;
  return p > 0 && p < 0.1 ? '<0.1%' : `${p.toFixed(1)}%`;
}

/** The ring in the input bar. Like in Claude Code, it is only there once half of the context is used. */
export function renderContext(): void {
  const el = $('usage');
  const { context } = ui;
  const used = el.querySelector<SVGElement>('.used')!;
  const percent = context ? 100 - context.percentLeft : 0;
  el.hidden = percent < 50;
  used.style.strokeDasharray = `${percent} 100`;
  el.className = `tool ${context ? level(context.percentLeft) : ''}`;
  el.title = !context
    ? tr('Context and plan usage')
    : context.autoCompact
      ? tr('{0}% of context remaining until auto-compact. Click to see usage or compact.', context.percentLeft)
      : tr('{0}% of context remaining. Click to see usage or compact.', context.percentLeft);
  el.setAttribute('aria-label', el.title);
}

export function openUsage(): void {
  closeMenu();
  dialog.showModal();
  renderUsage();
  post({ type: 'loadUsage' });
}

/** The pop-up, if it is open. */
export function renderUsage(): void {
  if (!dialog.open) return;
  const { context } = ui;
  $('usageModel').textContent = modelName();
  if (context) {
    renderCategories(context);
  } else {
    $('usageTotal').textContent = tr('Loading…');
    $('usageBar').replaceChildren();
    $('usageRows').replaceChildren();
  }
  $<HTMLButtonElement>('compact').disabled = !context?.categories.some((c) => c.id === 'messages');
  renderLimits();
}

function renderCategories({ usedTokens, windowTokens, categories }: ContextInfo): void {
  const order = { used: 0, free: 1, buffer: 2 };
  const colour = (c: ContextInfo['categories'][number]) => `cat ${c.kind} ${c.id.replace(/[^a-z_]/g, '')}`;
  const sorted = [...categories].sort((a, b) => order[a.kind] - order[b.kind]);
  const percent = windowTokens > 0 ? Math.round((usedTokens / windowTokens) * 100) : 0;
  $('usageTotal').textContent = tr('{0} / {1} tokens ({2}%)', formatTokens(usedTokens), formatTokens(windowTokens).replace('.0', ''), percent);
  $('usageBar').replaceChildren(
    ...sorted.map((c) => {
      const part = make('span', colour(c));
      part.style.flexGrow = String(c.tokens);
      return part;
    }),
  );
  $('usageRows').replaceChildren(
    ...sorted.map((c) => {
      const name = make('td', '');
      name.append(make('span', `swatch ${colour(c)}`), c.name);
      const row = make('tr', '');
      row.append(name, make('td', '', formatTokens(c.tokens)), make('td', 'dim', share(c.tokens, windowTokens)));
      return row;
    }),
  );
}

function renderLimits(): void {
  const { usage } = ui;
  const box = $('planLimits');
  if (!usage?.limits?.length) {
    const text = !usage
      ? tr('Loading…')
      : usage.error
        ? tr("Couldn't load plan limits.")
        : usage.signedOut
          ? tr("You're not signed in. Click the agent's name in the upper left and choose Accounts.")
          : tr('This account has no plan limits to show.');
    box.replaceChildren(make('div', 'detail', text));
    return;
  }
  box.replaceChildren(...limitBars(usage.limits));
}

$('usage').addEventListener('click', openUsage);
$('usageClose').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close(); // outside the box
});
dialog.addEventListener('close', () => has('mac') && input.focus());
$('compact').addEventListener('click', () => {
  dialog.close();
  post({ type: 'send', text: '/compact' });
});
