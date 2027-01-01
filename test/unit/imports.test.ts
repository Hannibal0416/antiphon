import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';

// Another app than VS Code should be able to use most of this code. So this reads what every file imports, also
// types, because a type from the wrong place ties two parts together just as much. LIBS says what each lib may use. The
// extension in apps/vscode may use all of them but the pages, and vscode only in the files of USES_VSCODE.

interface Lib {
  /** Other libs. */
  libs: string[];
  /** Whether it may use Node. */
  node: boolean;
  /** By the name they are imported with. Its package.json has to name them too. */
  packages: string[];
  /** Packages of which only the types may be used, because they must not be built into an app. */
  types: string[];
  /** Not packages: parts of macOS that scripts for osascript load. */
  macOS: string[];
}

/** Every folder in libs/ has to be here, so that nobody can add one that no check looks at. */
const LIBS: Record<string, Lib> = {
  shared: { libs: [], node: false, packages: [], types: [], macOS: [] },
  // The packages are built into the pages.
  ui: {
    libs: ['shared'],
    node: false,
    packages: ['@xterm/addon-fit', '@xterm/addon-unicode11', '@xterm/xterm', 'blockly/core', 'blockly/msg/en', 'highlight.js/lib/common', 'markdown-it', 'three'],
    types: [],
    macOS: [],
  },
  // The Agent SDK is loaded when Claude is used; see libs/core/src/agents/claude/sdk.ts.
  core: { libs: ['shared'], node: true, packages: ['yaml', 'zod'], types: ['@anthropic-ai/claude-agent-sdk'], macOS: ['AppKit', 'CoreGraphics'] },
};

/**
 * The only files that may use `vscode`: what is about its editor, its windows and its dialogs. Everything else asks the
 * `Host` in libs/core/src/host.ts. Take a file out when it no longer needs it, and think twice before you add one.
 */
const USES_VSCODE = [
  'accounts/terminal.ts',
  'design/browser.ts',
  'design/commentOnPage.ts',
  'editor/diffReview.ts',
  'editor/editorContext.ts',
  'extension.ts',
  'hub/hub.ts',
  'oldName.ts',
  'panel/panel.ts',
  'panel/sideMenu.ts',
  'screen/extension.ts',
  'screen/farScreen.ts',
  'vscodeHost.ts',
].map((f) => `apps/vscode/src/${f}`);

/** The same for the desktop app and `electron`. Its engines run without a window, and what the window decides is in desk.ts. */
const USES_ELECTRON = ['main/main.ts', 'main/menu.ts', 'main/running.ts', 'main/views.ts', 'main/windows.ts', 'preload.ts', 'sealedPreload.ts'].map((f) => `apps/desktop/src/${f}`);

const read = (file: string) => fs.readFileSync(path.resolve(file), 'utf8');
/** What is really there. macOS leaves a .DS_Store in libs/, and after a change of branches the folder of a lib can stay without its files. */
const libs = fs.readdirSync(path.resolve('libs')).filter((lib) => fs.existsSync(path.resolve('libs', lib, 'package.json')));
const srcOf = (lib: string) => `libs/${lib}/src/`;
const [SRC, DESKTOP, PHONE, UI] = ['apps/vscode/src/', 'apps/desktop/src/', 'apps/phone/src/', srcOf('ui')];
const files = new Set(
  [SRC, DESKTOP, PHONE, ...libs.map(srcOf)].flatMap((part) =>
    fs
      .readdirSync(path.resolve(part), { recursive: true, encoding: 'utf8' })
      .map((f) => part + f.split(path.sep).join('/'))
      .filter((f) => f.endsWith('.ts')),
  ),
);
const inPart = (part: string) => [...files].filter((f) => f.startsWith(part));

/** Spaces and comments. */
const GAP = String.raw`(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*`;
/**
 * `import … from 'x'`, `export … from 'x'`, `import 'x'`, `import('x')`, `typeof import('x')` and `require('x')`. Also after
 * another one on the same line, and with comments in between, which can have quotes of their own.
 */
const IMPORT = new RegExp(
  [
    String.raw`(?:^|;)\s*(?:import|export)\b(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|[^'"\`;/]|\/(?![/*]))*?\bfrom${GAP}['"]([^'"]+)['"]`,
    String.raw`(?:^|;)\s*import${GAP}['"]([^'"]+)['"]`,
    String.raw`\b(?:import|require)\(${GAP}['"\`]([^'"\`]+)['"\`]`,
  ].join('|'),
  'gm',
);
const importsIn = (text: string): string[] => [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]);

/** Files of ours as their path in the repository, and everything else, such as `node:fs`, by its name. */
const imports = new Map(
  [...files].map((file) => [
    file,
    importsIn(read(file)).map((name) => {
      const lib = /^@antiphon\/([^/]+)\/(.+)$/.exec(name);
      if (!lib && !name.startsWith('.')) return name;
      const to = lib ? `libs/${lib[1]}/src/${lib[2]}` : path.posix.join(path.posix.dirname(file), name).replace(/\.js$/, '');
      return [to, `${to}.ts`, `${to}/index.ts`].find((f) => files.has(f)) ?? `${to} (not TypeScript)`;
    }),
  ]),
);

/** Everything the files get to, also through others, each with the way there. */
function reached(from: string[]): Map<string, string[]> {
  const ways = new Map(from.map((f) => [f, [f]]));
  for (const [file, way] of ways) for (const next of imports.get(file) ?? []) if (!ways.has(next)) ways.set(next, [...way, next]);
  return ways;
}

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
    'const i = import(`nine`);',
    "import {\n  // what's shown; and more\n  j, /* it's */\n} from 'ten';",
    "import type { K } from 'eleven'; import * as l from 'twelve'; import 'thirteen';",
    "const n = () => import(/* it's here */ 'fourteen');",
    "const o = require(\n  // or here\n  'fifteen',\n);",
    "import p from /* and here */ 'sixteen';",
  ].join('\n');
  assert.deepEqual(importsIn(text), ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen']);
  for (const [file, all] of imports) for (const to of all) assert.ok(!to.endsWith('(not TypeScript)') || to.includes('.css '), `${file} → ${to}`);
  const extension = imports.get(`${SRC}extension.ts`)!;
  for (const to of ['libs/core/src/host.ts', 'libs/core/src/window/window.ts', `${SRC}vscodeHost.ts`, 'vscode']) assert.ok(extension.includes(to), to);
  assert.ok(imports.get('libs/core/src/window/window.ts')!.includes('libs/shared/src/types.ts'));
});

test('only the files that are about VS Code use it, also through another file', () => {
  const allowed = new Set(USES_VSCODE);
  for (const file of files) {
    if (allowed.has(file)) continue;
    const way = reached([file]).get('vscode');
    assert.ok(!way, `${way?.join(' → ')}: ask host() in libs/core/src/host.ts instead`);
  }
  for (const file of USES_VSCODE) assert.ok(imports.get(file)?.includes('vscode'), `${file} doesn't use VS Code any more, so take it out of the list in this test`);
});

test('only the files of the window use Electron, and an engine gets to none of them', () => {
  for (const [file, all] of imports) assert.equal(all.includes('electron'), USES_ELECTRON.includes(file), file);
  assert.ok(!reached([`${DESKTOP}engine/main.ts`]).has('electron'));
  assert.ok(reached([`${DESKTOP}main/main.ts`]).has(`${DESKTOP}main/desk.ts`));
});

test('the apps use nothing of each other', () => {
  for (const [file, all] of imports) for (const to of all) for (const app of [SRC, DESKTOP, PHONE]) assert.ok(!to.startsWith(app) || file.startsWith(app), `${file} → ${to}`);
});

test('the extension has only what is about VS Code', () => {
  // Another app can't use what is there.
  const other = inPart(SRC).filter((f) => !USES_VSCODE.includes(f));
  assert.deepEqual(other, [], 'without vscode, it belongs in libs/core');
});

test('esbuild finds no way to VS Code from the other files either, and no package of which only the types may be used', async () => {
  // It reads the code for real, so it also sees what is written in a way that the search above doesn't know. But it leaves types out.
  const { build } = createRequire(path.resolve('package.json'))('esbuild') as typeof import('esbuild');
  const { metafile } = await build({
    entryPoints: [...files].filter((f) => !f.startsWith(UI) && !f.startsWith(PHONE)),
    bundle: true,
    write: false,
    metafile: true,
    outdir: 'out',
    platform: 'node',
    packages: 'external',
    logLevel: 'silent',
  });
  const uses = (name: string) => Object.keys(metafile.inputs).filter((file) => metafile.inputs[file].imports.some((i) => i.path === name));
  assert.deepEqual(
    uses('vscode').filter((file) => !USES_VSCODE.includes(file)),
    [],
  );
  for (const name of Object.values(LIBS).flatMap((lib) => lib.types)) assert.deepEqual(uses(name), [], `${name} would be built into an app: use "import type"`);
});

test('no other file uses a type that VS Code makes known everywhere', () => {
  for (const file of files) if (!USES_VSCODE.includes(file)) assert.doesNotMatch(read(file), /\bThenable\b/, `${file}: PromiseLike is the same`);
});

test('an app uses no npm package that it does not name', () => {
  // It would work all the same, as npm puts everything into one folder, but possibly with another version.
  for (const app of ['apps/vscode', 'apps/desktop', 'apps/phone']) {
    const named = Object.keys(JSON.parse(read(`${app}/package.json`)).devDependencies);
    for (const file of inPart(`${app}/src/`))
      for (const to of imports.get(file)!)
        assert.ok(files.has(to) || to.startsWith('node:') || to === 'vscode' || named.some((n) => to === n || to.startsWith(`${n}/`)), `${file} → ${to}: name it in ${app}/package.json`);
  }
});

test('a page reaches the app only through app.ts', () => {
  // VS Code gives its interface once for each page and throws the second time.
  assert.deepEqual(
    inPart(UI).filter((f) => read(f).includes('acquireVsCodeApi')),
    [`${UI}app.ts`],
  );
});

test('each lib uses only what it may', () => {
  for (const lib of libs) {
    const may = LIBS[lib];
    assert.ok(may, `say in LIBS in this test what libs/${lib} may use`);
    assert.ok(inPart(srcOf(lib)).length > 20, lib);
    for (const file of inPart(srcOf(lib)))
      for (const to of imports.get(file)!)
        assert.ok(
          [lib, ...may.libs].some((l) => to.startsWith(srcOf(l))) || (may.node && to.startsWith('node:')) || [...may.packages, ...may.types, ...may.macOS].includes(to),
          `${file} → ${to}: libs/${lib} can't use that`,
        );
  }
});

test('the phone’s page has nothing of the Mac in it', () => {
  for (const file of reached(inPart(PHONE)).keys()) assert.ok([PHONE, UI, srcOf('shared')].some((part) => file.startsWith(part)) || LIBS.ui.packages.includes(file), file);
});

test('nothing but the pages uses the code of the pages', () => {
  for (const [file, all] of imports)
    if (!file.startsWith(UI) && !file.startsWith(PHONE))
      assert.deepEqual(
        all.filter((to) => to.startsWith(UI)),
        [],
        file,
      );
});

test('a lib is asked for by its name, not by a path to its folder', () => {
  // A path would break when the folder moves, and Nx and the linter know a lib by its name.
  for (const file of files) for (const name of importsIn(read(file))) assert.doesNotMatch(name, /^\..*\blibs\//, `${file} → ${name}`);
  for (const part of libs.map(srcOf))
    for (const file of inPart(part))
      for (const name of importsIn(read(file))) if (name.startsWith('.')) assert.ok(path.posix.join(path.posix.dirname(file), name).startsWith(part), `${file} → ${name}`);
});

test('every lib is where esbuild, Nx and the type check look for it', () => {
  const { paths } = JSON.parse(read('tsconfig.json')).compilerOptions;
  const { devDependencies, scripts } = JSON.parse(read('package.json'));
  assert.ok(libs.length > 2);
  for (const lib of libs) {
    // node_modules leads to the libs too. But a Git worktree inside the project has none of its own, and would build with the libs of the project around it.
    assert.deepEqual(paths[`@antiphon/${lib}/*`], [`./libs/${lib}/src/*`], `${lib} is missing under "paths" in tsconfig.json`);
    // Nx looks here for what uses a lib, not at the imports. Otherwise it takes old results after a change in the lib.
    assert.equal(devDependencies[`@antiphon/${lib}`], '*', `${lib} is missing in package.json`);
    // The type check of the root reads only the files of a lib that something uses, and not with the settings of the lib.
    assert.ok(scripts.typecheck.split(' && ').includes(`tsc --noEmit -p libs/${lib}`), `${lib} is missing in "typecheck" in package.json`);
    const own = JSON.parse(read(`libs/${lib}/package.json`));
    assert.equal(own.scripts?.typecheck, 'tsc --noEmit', `Nx finds no type check in libs/${lib}/package.json`);
    const may = LIBS[lib];
    assert.deepEqual(
      Object.keys(own.dependencies ?? {}),
      may.libs.map((l) => `@antiphon/${l}`),
      `libs/${lib}/package.json has to name the libs that it uses, for Nx`,
    );
    // Otherwise npm can put another version where the lib finds it, such as the one of a tool. They are built in, so they are dev dependencies, as in the root.
    const packages = [...may.packages, ...may.types].map((p) => /^(?:@[^/]+\/)?[^/]+/.exec(p)![0]);
    assert.deepEqual(
      own.devDependencies ?? {},
      Object.fromEntries(packages.map((p) => [p, devDependencies[p]])),
      `libs/${lib}/package.json has to name the packages that it uses, with the root's versions`,
    );
    assert.ok(fs.existsSync(path.resolve('libs', lib, 'tsconfig.json')), `libs/${lib} has no tsconfig.json`);
  }
});

test('each app is where Nx and the type check look for it', () => {
  const { devDependencies, scripts } = JSON.parse(read('package.json'));
  const names = ['vscode', 'desktop', 'phone'].map((app) => {
    const own = JSON.parse(read(`apps/${app}/package.json`));
    assert.ok(scripts.typecheck.split(' && ').includes(`tsc --noEmit -p apps/${app}`), 'the type check of the root reads only the files that a test uses');
    assert.equal(own.scripts?.typecheck, 'tsc --noEmit');
    // Under devDependencies, because all of them are built in. VS Code would look for the others.
    assert.equal(own.dependencies, undefined);
    const uses = { vscode: [...libs, '@types/vscode'], desktop: [...libs, 'electron', 'node-pty'], phone: ['shared', 'ui'] }[app]!.map((name) => (libs.includes(name) ? `@antiphon/${name}` : name));
    assert.deepEqual(own.devDependencies, Object.fromEntries(uses.map((name) => [name, devDependencies[name]])));
    return own.name;
  });
  // The tests are in the root. Without this, Nx would take their old results after a change in an app.
  if (fs.existsSync(path.resolve('project.json'))) assert.deepEqual(JSON.parse(read('project.json')).implicitDependencies, names);
});

test('only the host knows where the files are that ship with Antiphon', () => {
  const knows = [...files].filter((f) => /\b(?:__dirname|__filename)\b|\bimport\.meta\b/.test(read(f)));
  assert.deepEqual(knows, [`${SRC}vscodeHost.ts`, `${DESKTOP}main/main.ts`], 'use shipped() from libs/core/src/host.ts');
});
