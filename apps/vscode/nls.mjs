// VS Code takes the texts of a package.json in the user's language from files next to it, package.nls.<language>.json, and wants
// only names of them in package.json itself. Ours keeps the English texts, because the desktop app and the tests read them too, so
// the build makes those files. The translations are in l10n/, by the English text.
import * as fs from 'node:fs';
import * as path from 'node:path';

const isText = (key) => ['title', 'description', 'name', 'altText'].includes(key);

/** The package.json with names in place of what the user reads, and the English text for each name. */
export function named(manifest) {
  const texts = {};
  const walk = (value, at, key) => {
    if (typeof value === 'string' && isText(key)) {
      texts[at] = value;
      return `%${at}%`;
    }
    // Each of them is a text.
    if (Array.isArray(value)) return value.map((v, i) => walk(v, `${at}.${i}`, key === 'enumDescriptions' ? 'description' : undefined));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, `${at}.${k}`, k)]));
    return value;
  };
  return { manifest: { ...manifest, ...(manifest.contributes && { contributes: walk(manifest.contributes, 'contributes') }) }, texts };
}

/** The part of the build that makes all of them. */
export function manifestFiles(out, app) {
  const file = path.resolve(app, 'package.json');
  const folder = path.resolve(app, 'l10n');
  const languages = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /^[\w-]+\.json$/.test(f)) : [];
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  return {
    entryPoints: { package: file, 'package.nls': 'words:package.json', ...Object.fromEntries(languages.map((f) => [`package.nls.${f.slice(0, -5).toLowerCase()}`, `words:${f}`])) },
    outdir: out,
    plugins: [
      {
        name: 'texts of package.json',
        setup(build) {
          build.onResolve({ filter: /^words:/ }, ({ path: name }) => ({ path: name.slice('words:'.length), namespace: 'words' }));
          build.onLoad({ filter: /./, namespace: 'words' }, ({ path: name }) => {
            const { texts } = named(read(file));
            const own = name === 'package.json' ? undefined : path.join(folder, name);
            const words = own ? read(own) : {};
            // Without a translation, VS Code takes the English text.
            const said = Object.entries(texts).flatMap(([at, text]) => (own ? (words[text] ? [[at, words[text]]] : []) : [[at, text]]));
            return { contents: JSON.stringify(Object.fromEntries(said), null, 2), loader: 'copy', watchFiles: [file, ...(own ? [own] : [])] };
          });
          build.onLoad({ filter: /package\.json$/ }, () => ({ contents: JSON.stringify(named(read(file)).manifest, null, 2), loader: 'copy' }));
        },
      },
    ],
    logLevel: 'warning',
  };
}
