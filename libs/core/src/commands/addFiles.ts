import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Conversation } from '../conversation';
import type { EditorShare } from '../editor/share';
import { host, type Choice } from '../host';
import type { FileToAdd } from '../together/messages';
import { userScreen } from '../screen/userScreen';
import { explainScreenAccess } from './shareScreen';

/** Holds pasted images and screenshots until the app closes. */
let imageDir: string | undefined;

export function removeImages(): void {
  if (imageDir) fs.rmSync(imageDir, { recursive: true, force: true });
  imageDir = undefined;
}

interface FileItem extends Choice {
  path: string;
}

/** Adds files to the next message. `editor`: the file the user has open, in an app that has an editor. */
export async function addFiles(add: (files: FileToAdd[]) => void, from: 'project' | 'computer' | 'editor', editor?: EditorShare): Promise<void> {
  if (from === 'editor') {
    const open = await editor?.file();
    if (open) add([open]);
    else void host().tell('info', 'Open a file in the editor first.');
    return;
  }
  if (from === 'computer') {
    const files = await host().chooseFiles({ files: true, many: true, openLabel: 'Add', title: 'Add files for Claude' });
    if (files) add(files.map((path) => ({ path })));
    return;
  }
  const items = (await host().projectFiles()).map(({ file, shown }): FileItem => {
    const dir = path.dirname(shown);
    return { label: path.basename(file), description: dir === '.' ? '' : dir, path: file };
  });
  const picked = await host().pickMany(
    items.sort((a, b) => a.label.localeCompare(b.label)),
    { matchOnDescription: true, title: 'Add files to your next message', placeHolder: 'Type to search files in this project' },
  );
  if (picked?.length) add(picked.map((p) => ({ path: p.path })));
}

const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
let imageCount = 0;

/** A new file name in a private temporary folder, removed when the app closes. */
function imageFile(name: string, ext: string): string {
  imageDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'antiphon-paste-'));
  return path.join(imageDir, `${name}-${++imageCount}.${ext}`);
}

/** Adds one picture of this window to the next message. */
export async function addScreenshot(c: Conversation): Promise<void> {
  const file = imageFile('window', 'png');
  const taken = await userScreen().picture(file);
  if (taken) c.attach([{ path: file, label: 'Screenshot' }]);
  else if (taken === false) await explainScreenAccess('screenshot');
}

export async function pasteImage(c: Conversation, mediaType: string, data: string): Promise<void> {
  const ext = IMAGE_TYPES[mediaType];
  if (!ext) throw new Error(`${mediaType} isn't supported. Use PNG, JPEG, GIF or WebP.`);
  const file = imageFile('pasted-image', ext);
  await fs.promises.writeFile(file, Buffer.from(data, 'base64'), { mode: 0o600 });
  c.attach([{ path: file }]);
}
