/** An MCP server as the user set it up on this Mac, for the agents of workflows. Workflows only have its name. */
export interface McpServer {
  /** Lower case letters, digits and dashes. */
  name: string;
  /** The program and what it gets, on one line. It is started without a shell. */
  command: string;
  /** The names of variables that it needs, such as a token. What is in them is kept with the other secrets. */
  keys: string[];
}

export interface McpServerInfo extends McpServer {
  about?: string;
  /** Comes with Antiphon, and was not changed. */
  builtIn: boolean;
  /** The user let workflows start it. */
  allowed: boolean;
}

/** Only what can be used as it is, needs no account and sends nothing to its maker. The others are for the user to add. */
export const BUILT_IN_SERVERS: (McpServer & { about: string })[] = [
  { name: 'playwright', command: 'npx -y @playwright/mcp@latest', keys: [], about: 'Opens web pages in a browser, clicks, types and takes pictures' },
];

/** Longer ones could make the names of its tools too long for some models. */
export const LONGEST_SERVER = 24;

/** What agents know it by. Not only its name, so that it doesn't hide one of the user's own, or is taken for it. */
export const agentsCall = (name: string): string => `workflow-${name}`;

/** The words of a command line. Only quotes and backslashes count, as nothing else of a shell works here. Undefined if a quote is not closed. */
export function wordsOf(line: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && quote !== "'" && i + 1 < line.length) word = (word ?? '') + line[++i];
    else if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? '') + c;
  }
  if (quote) return undefined;
  return word === undefined ? words : [...words, word];
}

export interface McpApi {
  /** Those of the user, and those that come with Antiphon. */
  'mcp.list'(): McpServerInfo[];
  /** Keeps it, asks for what its keys are, and whether workflows may start it. Another one with this name is replaced. */
  'mcp.save'(p: { server: McpServer }): McpServerInfo[];
  /** Asks first. */
  'mcp.remove'(p: { name: string }): McpServerInfo[];
  /** Asks whether workflows may start it, and for keys that are missing. */
  'mcp.allow'(p: { name: string }): McpServerInfo[];
  /** Starts it once and says what it can do. */
  'mcp.test'(p: { name: string }): { tools: string[] };
}
