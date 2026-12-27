/** The app that shows a page, such as VS Code. */
export interface App<Message, State = never> {
  send(message: Message): void;
  /** The app gives it back when it opens the page again. */
  keep(state: State): void;
}

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; setState(state: unknown): void };

/** The only place that knows how a page reaches the app around it. Once for each page: VS Code refuses a second time. */
export function connect<Message, State = never>(): App<Message, State> {
  const vscode = acquireVsCodeApi();
  return { send: (message) => vscode.postMessage(message), keep: (state) => vscode.setState(state) };
}
