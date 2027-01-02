import type { TurnUsage, UpdateMeta } from '../acp/protocol';

/** As version 1.6.4 sends it after each answer of its model: all of the turn so far. It gives no cost, and leaves out its subagents. */
export const antigravityUsage = (meta: UpdateMeta | null | undefined): TurnUsage | undefined => meta?.antigravity?.turnUsage;
