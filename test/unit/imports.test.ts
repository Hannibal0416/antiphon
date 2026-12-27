import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

// Another app than VS Code should be able to use most of this code. So this reads what every file imports, also
// types, because a type from the wrong place ties two parts together just as much.

/**
 * The only files that may use `vscode`: what is about its editor, its windows and its dialogs. Everything else asks the
 * `Host` in src/host.ts. Take a file out when it no longer needs it, and think twice before you add one.
 */
const USES_VSCODE = [
  'accounts/terminal.ts',
  'assistants/handlers.ts',
  'board/handlers.ts',
  'commands/addFiles.ts',
  'commands/modelPicker.ts',
  'commands/openFile.ts',
  'commands/rewindPicker.ts',
  'commands/sessionPicker.ts',
  'commands/setup.ts',
  'commands/shareScreen.ts',
  'commands/voicePicker.ts',
  'editor/changedFiles.ts',
  'editor/diffReview.ts',
  'editor/editorContext.ts',
  'editor/rewind.ts',
  'extension.ts',
  'hub/hub.ts',
  'inbox/watch.ts',
  'library/handlers.ts',
  'messengers/pickChat.ts',
  'oldName.ts',
  'panel/chat.ts',
  'panel/chats.ts',
  'panel/panel.ts',
  'panel/showConversation.ts',
  'panel/sideMenu.ts',
  'preferences/handlers.ts',
  'remote/choose.ts',
  'schedules/handlers.ts',
  'vscodeHost.ts',
  'workflows/chooseMain.ts',
  'workflows/handlers.ts',
];

const SRC = path.resolve('src');
const slashes = (p: string) => p.split(path.sep).join('/');
const files = new Set(
  fs
    .readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map(slashes)
    .filter((f) => f.endsWith('.ts')),
);

/** `import … from 'x'`, `export … from 'x'`, `import 'x'`, `import('x')`, `typeof import('x')` and `require('x')`. */
const IMPORT = /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\b(?:import|require)\(\s*['"]([^'"]+)['"]/gm;
const importsIn = (text: string): string[] => [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]);

/** Files of ours as their path in src, and everything else, such as `node:fs`, by its name. */
const imports = new Map(
  [...files].map((file) => [
    file,
    importsIn(fs.readFileSync(path.join(SRC, file), 'utf8')).map((name) => {
      if (!name.startsWith('.')) return name;
      const to = path.posix.join(path.posix.dirname(file), name);
      return [to, `${to}.ts`, `${to}/index.ts`].find((f) => files.has(f)) ?? `${to} (not TypeScript)`;
    }),
  ]),
);

/** Everything the files get to, also through others, each with the way there. It doesn't go on from what `stop` says. */
function reached(from: string[], stop: (file: string) => boolean = () => false): Map<string, string[]> {
  const ways = new Map(from.map((f) => [f, [f]]));
  for (const [file, way] of ways) if (!stop(file)) for (const next of imports.get(file) ?? []) if (!ways.has(next)) ways.set(next, [...way, next]);
  return ways;
}
const isPage = (file: string) => file.startsWith('webview/');

test('the imports are found, however they are written', () => {
  const text = [
    "import a, { b } from 'one';",
    "import type { C } from 'two';",
    "import {\n  d,\n  e,\n} from 'three';",
    "import 'four';",
    "export * from 'five';",
    "type F = typeof import('six');",
    "const g = await import('seven');",
    "const h = require('eight');",
  ].join('\n');
  assert.deepEqual(importsIn(text).sort(), ['eight', 'five', 'four', 'one', 'seven', 'six', 'three', 'two']);
  assert.ok(imports.get('extension.ts')!.includes('host.ts') && imports.get('extension.ts')!.includes('vscode'));
});

test('only the files that are about VS Code use it, also through another file', () => {
  const allowed = new Set(USES_VSCODE);
  for (const file of files) {
    if (allowed.has(file)) continue;
    const way = reached([file]).get('vscode');
    assert.ok(!way, `${way?.join(' → ')}: ask host() in src/host.ts instead`);
  }
  for (const file of USES_VSCODE) assert.ok(imports.get(file)?.includes('vscode'), `${file} doesn't use VS Code any more, so take it out of the list in this test`);
});

test('the pages, and what they share with the rest, need neither Node nor an editor', () => {
  const ways = reached([...files].filter(isPage));
  const shared = [...ways.keys()].filter((f) => files.has(f) && !isPage(f));
  assert.ok(shared.includes('types.ts'));
  for (const file of shared) for (const next of imports.get(file)!) assert.ok(files.has(next), `${ways.get(file)!.join(' → ')} → ${next}: a page can't use that`);
});

test('nothing but the pages uses the code of the pages', () => {
  for (const [file, all] of imports) if (!isPage(file)) assert.deepEqual(all.filter(isPage), [], file);
});

test('only the host knows where the files are that ship with Antiphon', () => {
  const knows = [...files].filter((f) => /\b(?:__dirname|__filename)\b|\bimport\.meta\b/.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
  assert.deepEqual(knows, ['vscodeHost.ts'], 'use shipped() from src/host.ts');
});
