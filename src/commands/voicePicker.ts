import { execFile, spawn } from 'node:child_process';
import * as vscode from 'vscode';
import { readConfig } from '../config';

interface VoiceItem extends vscode.QuickPickItem {
  voice: string;
  sample: string;
}

async function listVoices(): Promise<VoiceItem[]> {
  const out = await new Promise<string>((resolve) =>
    execFile('say', ['-v', '?'], (_err, stdout) => resolve(stdout ?? '')),
  );
  const items: VoiceItem[] = [];
  for (const line of out.split('\n')) {
    // "Zoe (Premium)       en_US    # Hello! My name is Zoe."
    const m = /^(.+?)\s{2,}([a-z]{2,3}_[A-Za-z0-9]+)\s+#\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, voice, locale, sample] = m;
    items.push({ label: voice.trim(), description: locale, voice: voice.trim(), sample });
  }
  // Put high-quality voices and the user's language first.
  const lang = vscode.env.language.split('-')[0];
  const score = (v: VoiceItem) =>
    (/(Premium|Enhanced)/.test(v.voice) ? 0 : 2) + (v.description?.startsWith(lang) ? 0 : 1);
  return items.sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label));
}

/** `changed` is called once the new voice is saved. */
export async function chooseVoice(changed: () => void): Promise<void> {
  const items = await listVoices();
  const systemDefault: VoiceItem = { label: 'System default', description: '', voice: '', sample: 'Hello! This is the system voice.' };
  const all = [systemDefault, ...items];
  const current = readConfig().voice;
  let preview: ReturnType<typeof spawn> | undefined;
  const play = (item: VoiceItem) => {
    preview?.kill();
    const args = item.voice ? ['-v', item.voice, item.sample] : [item.sample];
    preview = spawn('say', args);
  };

  const qp = vscode.window.createQuickPick<VoiceItem>();
  qp.title = 'Antiphon: choose a voice (move with arrows to hear a sample)';
  qp.placeholder = 'Premium and Enhanced voices sound best. Get more in System Settings → Accessibility → Spoken Content.';
  qp.items = all;
  qp.activeItems = all.filter((i) => i.voice === current).slice(0, 1);
  qp.onDidChangeActive(([item]) => item && play(item));
  const picked = await new Promise<VoiceItem | undefined>((resolve) => {
    qp.onDidAccept(() => resolve(qp.selectedItems[0]));
    qp.onDidHide(() => resolve(undefined));
    qp.show();
  });
  qp.dispose();
  preview?.kill();
  if (!picked) return;
  await vscode.workspace
    .getConfiguration('antiphon')
    .update('voice', picked.voice, vscode.ConfigurationTarget.Global);
  changed();
  void vscode.window.showInformationMessage(`Antiphon will now speak as ${picked.label}.`);
}
