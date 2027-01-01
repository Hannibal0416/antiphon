import { execFile, spawn } from 'node:child_process';
import { readConfig } from '../config';
import { host, pickOne, type Choice } from '../host';

interface VoiceItem extends Choice {
  voice: string;
  sample: string;
}

async function listVoices(): Promise<VoiceItem[]> {
  const out = await new Promise<string>((resolve) => execFile('say', ['-v', '?'], (_err, stdout) => resolve(stdout ?? '')));
  const items: VoiceItem[] = [];
  for (const line of out.split('\n')) {
    // "Zoe (Premium)       en_US    # Hello! My name is Zoe."
    const m = /^(.+?)\s{2,}([a-z]{2,3}_[A-Za-z0-9]+)\s+#\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, voice, locale, sample] = m;
    items.push({ label: voice.trim(), description: locale, voice: voice.trim(), sample });
  }
  // Put high-quality voices and the user's language first.
  const lang = host().language.split('-')[0];
  const score = (v: VoiceItem) => (/(Premium|Enhanced)/.test(v.voice) ? 0 : 2) + (v.description?.startsWith(lang) ? 0 : 1);
  return items.sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label));
}

/** `changed` is called once the new voice is saved. */
export async function chooseVoice(changed: () => void): Promise<void> {
  const { farVoice } = host();
  // It is saved there too, and the settings that come from there have it then.
  if (farVoice) return farVoice.choose();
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

  const picked = await pickOne(all, {
    title: 'Antiphon: choose a voice (move with arrows to hear a sample)',
    placeHolder: 'Premium and Enhanced voices sound best. Get more in System Settings → Accessibility → Spoken Content.',
    active: all.find((i) => i.voice === current),
    onActive: play,
  });
  preview?.kill();
  if (!picked) return;
  await host().saveSetting('voice', picked.voice);
  changed();
  void host().tell('info', `Antiphon will now speak as ${picked.label}.`);
}
