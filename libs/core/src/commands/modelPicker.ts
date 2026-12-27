import { readConfig } from '../config';
import type { Conversation } from '../conversation';
import { host, pickOne, type Choice } from '../host';
import { errMessage } from '../util';

interface ModelItem extends Choice {
  value: string;
}

export async function chooseModel(c: Conversation): Promise<void> {
  const current = readConfig().model;
  const models = await host()
    .progress('Antiphon: loading models…', () => c.listModels(), { quiet: true })
    .then(
      (list) => list,
      (err: unknown) => {
        void host().tell('error', `Couldn't load the model list: ${errMessage(err)}`);
        return undefined;
      },
    );
  if (!models) return;

  const items: ModelItem[] = models.map((m) => ({
    label: m.label,
    description: `${m.value || 'default'}${m.value === current ? '  (current)' : ''}`,
    detail: m.description,
    value: m.value,
  }));
  if (!items.some((i) => i.value === '')) {
    items.unshift({ label: 'Default', description: current === '' ? '(current)' : '', detail: "Claude Code's default model", value: '' });
  }
  const picked = await pickOne(items, {
    title: 'Antiphon: choose a model',
    placeHolder: 'Switches right away and keeps the conversation. You can also say "switch to Sonnet".',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!picked) return;
  try {
    await c.setModel(picked.value, picked.label);
  } catch (err) {
    void host().tell('error', `Couldn't switch model: ${errMessage(err)}`);
  }
}
