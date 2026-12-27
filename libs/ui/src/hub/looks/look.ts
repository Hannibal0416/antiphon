import type { Graph, GraphNode } from '../home/graph';
import type { StepsModel } from '../steps/model';

/** One way to show what goes on. */
export interface Look {
  /** What is kept in the settings. */
  id: string;
  title: string;
  about: string;
  /** A small picture for the choice: the inside of an SVG of 120 by 64. */
  picture: string;
  show(host: HTMLElement, graph: Graph, open: (node: GraphNode) => void): Shown;
  /** The steps of a workflow or a run. Without it they are drawn flat. */
  steps?(host: HTMLElement, model: StepsModel, open: (key: string) => void): Shown<StepsModel>;
}

export interface Shown<T = Graph> {
  /** Something changed. */
  update(now: T): void;
  /** It is taken off the page: nothing of it may go on. */
  close(): void;
}

export const nothingMoves = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
