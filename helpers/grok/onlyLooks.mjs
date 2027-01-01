/** Any arguments are fine for these. */
const ANY = new Set('ls cat pwd whoami uptime which head tail wc tr cut grep stat du df diff strings readlink realpath basename dirname true false uname nproc'.split(' '));
/** Arguments with which a command does more than look. Long ones can be shortened, and short ones can be joined. */
const UNLESS = {
  date: /^(?:-[a-zA-Z]*s|--s)/,
  file: /^(?:-[a-zA-Z]*C|--co)/,
  ps: /^(?:-[a-zA-Z]*E|[a-zA-Z]*e)/, // the environment, which can hold keys
  find: /^-(?:exec|ok|delete|fprint|fls)/,
  rg: /^--(?:pre|hostname)/,
  sort: /^(?:-[a-zA-Z]*[oT]|--(?:o|c|t))/,
};
const GIT = new Set('status log diff ls-files show rev-parse blame describe merge-base shortlog check-ignore cat-file ls-tree show-ref for-each-ref rev-list name-rev count-objects'.split(' '));
const GIT_UNLESS = /^--(?:ou|ext|textc)/;

/**
 * Whether a shell command only looks at things. If it is not sure, it says no, and the user is asked once more than
 * needed. Anything with a variable, a file it writes to or a command inside a command is not sure.
 */
export function onlyLooks(command) {
  const commands = typeof command === 'string' ? split(command) : undefined;
  return !!commands?.length && commands.every(looks);
}

function looks({ words: [name, ...args], pattern }) {
  // What a program was started with can hold keys.
  if (args.some((a) => /(?:^|\/)proc(?:\/|$)|^\/[^/]*[*?[]/.test(a))) return false;
  if (ANY.has(name)) return true;
  if (pattern) return false;
  if (UNLESS[name]) return !args.some((a) => UNLESS[name].test(a));
  if (name === 'hostname') return !args.length;
  if (name === 'uniq') return args.filter((a) => !a.startsWith('-')).length < 2; // the second one is written
  if (name !== 'git') return false;
  if (args[0] === '--no-pager') args.shift();
  const [what, ...rest] = args;
  if (what === 'branch') return rest.every((a) => /^(?:-[arv]+|--(?:all|remotes|list|verbose|show-current))$/.test(a));
  if (what === 'remote') return rest.every((a) => /^(?:-v|--verbose)$/.test(a));
  return GIT.has(what) && !rest.some((a) => GIT_UNLESS.test(a));
}

/** The words of each command in a line, and whether the shell puts names of files in the place of one. It is undefined if the shell would do more with it than that. */
function split(line) {
  const commands = [{ words: [], pattern: false }];
  // Errors that are thrown away, or shown with the rest, are common and write nothing.
  let rest = line.trim().replace(/ 2>(?:\/dev\/null|&1)(?=\s|$)/g, '');
  while (rest) {
    const between = /^\s*(?:&&|\|\|?|;|\n)\s*/.exec(rest);
    const word = /^(?:[^\s'"\\$`<>|&;(){}#!]|'[^']*'|"(?:[^"\\$`]|\\[^$`])*")+/.exec(rest);
    const found = between ?? word ?? /^[ \t]+/.exec(rest);
    if (!found) return undefined;
    if (between) commands.push({ words: [], pattern: false });
    else if (word) {
      const command = commands.at(-1);
      // A file can have the name of an option, or be a second one.
      if (/^[*?[]/.test(word[0]) || (command.words[0] === 'uniq' && /[*?[]/.test(word[0]))) command.pattern = true;
      command.words.push(word[0].replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"/gs, (_, a, b) => a ?? b));
    }
    rest = rest.slice(found[0].length);
  }
  return commands.every((c) => c.words.length) ? commands : undefined;
}
