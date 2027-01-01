import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { agents } from '@antiphon/core/agents/index';
import { sessionMeta } from '@antiphon/core/agents/common/sessionMeta';
import { readConfig } from '@antiphon/core/config';
import { wordsElement } from '@antiphon/core/panel/html';
import { languageFor, WORDS } from '@antiphon/shared/i18n/languages';
import { LANGUAGE_NAMES } from '@antiphon/shared/i18n/names';
import { translator } from '@antiphon/shared/i18n/translate';
import { otherApp } from '../helpers/app';
import { BUILT } from '../helpers/built';
import { openPanel } from '../helpers/panel';

const ts = createRequire(path.resolve('package.json'))('typescript') as typeof import('typescript');
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const TRANSLATED = Object.entries(WORDS).filter(([language]) => language !== 'en');

/** Every English text that the code gives to `tr` and `trMany`. */
function textsInCode(): Set<string> {
  const texts = new Set<string>();
  for (const root of ['libs', 'apps'])
    for (const name of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const file = path.join(root, name);
      if (!file.endsWith('.ts') || file.includes('node_modules') || file.startsWith('libs/shared/src/i18n/') || file === 'libs/core/src/i18n.ts') continue;
      const code = fs.readFileSync(file, 'utf8');
      if (!/\btr(?:Many)?\(/.test(code)) continue;
      const visit = (node: import('typescript').Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['tr', 'trMany'].includes(node.expression.text))
          for (const text of node.expression.text === 'tr' ? [node.arguments[0]] : [node.arguments[1], node.arguments[2]]) {
            assert.ok(text && ts.isStringLiteral(text), `${file}: ${node.getText().slice(0, 80)} needs the text itself, or nobody can find it to translate it`);
            texts.add(text.text);
          }
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true));
    }
  return texts;
}

const places = (text: string) => [...new Set(text.match(/\{\d\}/g))].sort();
const difference = (a: Iterable<string>, b: Iterable<string>) => {
  const there = new Set(b);
  return [...a].filter((x) => !there.has(x));
};

test('languages: every text of the chat is there in every language, and none that nobody uses', () => {
  const texts = textsInCode();
  assert.ok(texts.size > 200);
  for (const [language, words] of TRANSLATED) {
    assert.deepEqual(difference(texts, Object.keys(words)), [], `not translated in ${language}`);
    assert.deepEqual(difference(Object.keys(words), texts), [], `no longer used, in ${language}`);
    for (const [text, said] of Object.entries(words)) {
      assert.ok(said.trim(), `${language}: ${text}`);
      assert.deepEqual(places(said), places(text), `${language}: ${text}`);
    }
  }
});

test('languages: the commands and settings of VS Code are there in every language', async () => {
  const { named } = (await import(path.resolve('apps/vscode/nls.mjs'))) as { named(manifest: unknown): { texts: Record<string, string> } };
  const manifest = json('apps/vscode/package.json');
  const setting = manifest.contributes.configuration.properties['antiphon.displayLanguage'];
  assert.deepEqual(setting.enum, ['auto', ...Object.keys(WORDS)]);
  // Names, which are the same everywhere.
  const names = ['Antiphon', ...setting.enumDescriptions.slice(1)];
  const texts = difference(Object.values(named(manifest).texts), names);
  assert.ok(texts.length > 100);
  const files = fs.readdirSync('apps/vscode/l10n').sort();
  assert.deepEqual(files, TRANSLATED.map(([language]) => `${language}.json`).sort());
  const commands = (text: string) => text.match(/\]\([^)]*\)|`[^`]*`/g) ?? [];
  for (const file of files) {
    const words: Record<string, string> = json(`apps/vscode/l10n/${file}`);
    assert.deepEqual(difference(texts, Object.keys(words)), [], `not translated in ${file}`);
    assert.deepEqual(difference(Object.keys(words), texts), [], `no longer used, in ${file}`);
    for (const [text, said] of Object.entries(words)) assert.deepEqual(commands(said), commands(text), `${file}: ${text}`);
  }
});

test('languages: Preferences offers the languages of the setting, by the same names and in the same order', () => {
  const setting = json('apps/vscode/package.json').contributes.configuration.properties['antiphon.displayLanguage'];
  const offered = setting.enum.map((value: string, i: number) => [value, setting.enumDescriptions[i]]).slice(1);
  assert.deepEqual(Object.entries(LANGUAGE_NAMES), offered);
});

test('languages: VS Code finds a text for each name in the built package.json', () => {
  const built = json(path.join(BUILT, 'package.json'));
  const english = json(path.join(BUILT, 'package.nls.json'));
  const used = [...JSON.stringify(built).matchAll(/"%([^"]+)%"/g)].map((m) => m[1]);
  assert.ok(used.length > 100);
  assert.deepEqual(difference(used, Object.keys(english)), []);
  assert.equal(english['contributes.commands.0.title'], 'New Chat in the Editor Area');
  // VS Code asks for them in small letters.
  assert.equal(json(path.join(BUILT, 'package.nls.zh-tw.json'))['contributes.commands.0.title'], '在編輯器區域開新對話');
});

test('languages: the setting counts more than the app, and an unknown language is English', () => {
  assert.equal(languageFor('de', 'ja'), 'de');
  const auto = {
    'zh-tw': 'zh-TW',
    'zh-Hant-HK': 'zh-TW',
    'zh-HK': 'zh-TW',
    'zh-cn': 'zh-CN',
    'zh-Hans-HK': 'zh-CN',
    zh: 'zh-CN',
    'de-CH': 'de',
    ja: 'ja',
    'en-GB': 'en',
    fr: 'en',
    '': 'en',
    constructor: 'en',
  };
  for (const [app, language] of Object.entries(auto)) assert.equal(languageFor('auto', app), language, app);
});

test('languages: values are put in, also more than once, and what has no translation is English', () => {
  const { tr, trMany } = translator({ '{0} in {1}': '{1}: {0}, {0}', '{0} file': '{0} Datei', '{0} files': '{0} Dateien' });
  assert.equal(tr('{0} in {1}', 'a $& {1}', 2), '2: a $& {1}, a $& {1}');
  assert.equal(tr('Not {0}', 'there'), 'Not there');
  assert.deepEqual(
    [0, 1, 2].map((n) => trMany(n, '{0} file', '{0} files')),
    ['0 Dateien', '1 Datei', '2 Dateien'],
  );
});

test('languages: the chat is shown in the chosen one', (t) => {
  otherApp(t, { antiphon: { displayLanguage: 'de' } });
  const p = openPanel();
  t.after(() => p.close());
  assert.deepEqual(p.errors, []);
  assert.equal(p.document.documentElement.lang, 'de');
  assert.equal(p.$('#send').title, 'Senden');
  assert.equal(p.$('#input').placeholder, 'Sprich oder tippe, / für Befehle, @ für Dateien');
  assert.equal(p.$('#log .hint #hintName').textContent, 'Claude');
  assert.equal(p.all('#log .hint i').length, 2);
  p.click('#mode');
  assert.match(p.text('#menu'), /Erst fragen.*Frei bearbeiten/);
  p.post({ type: 'changes', count: 2 });
  assert.equal(p.text('#changes'), '2 Dateien geändert · Ansehen');
  // The engine names it in English, also for chat apps.
  const { modelLabel } = sessionMeta(agents.claude, readConfig('claude'), undefined, undefined, undefined);
  assert.equal(modelLabel, 'Default model');
  assert.equal(p.text('#modelName'), 'Standardmodell');
});

test('languages: no text can end the element with the words', () => {
  const words = { Open: 'a</script><b id="out">', Close: '<!--<script>' };
  const { document } = new JSDOM(`<body>${wordsElement(words)}</body>`).window;
  assert.equal(document.querySelector('#out'), null);
  assert.deepEqual(JSON.parse(document.querySelector('#words')!.textContent), words);
});

test('languages: an English page has no words with it', (t) => {
  otherApp(t);
  const p = openPanel();
  t.after(() => p.close());
  assert.equal(p.$('#words'), null);
  assert.equal(p.document.documentElement.lang, 'en');
  assert.equal(p.$('#send').title, 'Send');
});
