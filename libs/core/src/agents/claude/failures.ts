import type { SDKAssistantMessageError, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk';
import type { Failure } from '@antiphon/shared/runs/api';

/** The kind of an API error. Those not listed are 'other'. */
export const KIND_OF_ERROR: Partial<Record<SDKAssistantMessageError, Failure['kind']>> = {
  rate_limit: 'limit',
  authentication_failed: 'signIn',
  oauth_org_not_allowed: 'signIn',
  billing_error: 'billing',
  overloaded: 'server',
  server_error: 'server',
};

/**
 * The API error in what Claude Code says about a subagent that failed: "Agent terminated early due to an API error: …
 * (error type rate_limit, HTTP 429, …)". For a subagent that the lead waits for, it is said nowhere else (Claude Code 2.1.358).
 */
export function errorIn(text: string | undefined): SDKAssistantMessageError | undefined {
  if (!text) return undefined;
  const type = /\berror type (\w+)/.exec(text)?.[1];
  if (type) return type as SDKAssistantMessageError;
  return /\bdue to an API error\b[^]*\b429\b/.test(text) ? 'rate_limit' : undefined;
}

/** The model in the same text, "(error type rate_limit, HTTP 429, model sent to the API: claude-opus-5)". */
export const modelIn = (text: string | undefined): string | undefined => /\bmodel\b[^,)]*?\b(claude-[\w.-]+)/.exec(text ?? '')?.[1];

/** A limit that was reported this long ago is no longer the reason why a subagent stops now. */
const JUST_NOW_MS = 10 * 60_000;

/** Only a Claude plan says when a limit resets, and only a reset time still ahead counts. */
export function limitFailure(info: SDKRateLimitInfo | undefined, now = Date.now()): Failure {
  const resetsAt = info?.status === 'rejected' && info.resetsAt ? info.resetsAt * 1000 : 0;
  return resetsAt > now ? { kind: 'limit', resetsAt } : { kind: 'limit' };
}

/** A limit of one model, such as "seven_day_opus". */
const modelOf = (type: string) => /_(opus|sonnet|haiku|fable)\b/.exec(type)?.[1];

/**
 * The limits that a plan has reached. Another request may go through right after one was refused, so a subagent's
 * failure can come later than the next report. An account has several limits, and some count for one model only.
 */
export class Limits {
  private readonly reached = new Map<string, { info: SDKRateLimitInfo; at: number }>();

  constructor(private readonly now = () => Date.now()) {}

  reported(info: SDKRateLimitInfo): void {
    const type = info.rateLimitType;
    if (info.status === 'rejected') this.reached.set(type ?? '', { info, at: this.now() });
    // One that doesn't say which limit it is about may be about another model.
    else if (type) this.reached.delete(type);
  }

  /** What stopped a request that was refused just now. `model`: the one it was for, if that is known. */
  failure(model?: string): Failure {
    const mine = [...this.reached].flatMap(([type, { info, at }]) => {
      const only = modelOf(type);
      return this.now() - at < JUST_NOW_MS && (!only || model?.includes(only)) ? [limitFailure(info, this.now()).resetsAt ?? 0] : [];
    });
    const resetsAt = Math.max(0, ...mine);
    return { kind: 'limit', ...(resetsAt && { resetsAt }) };
  }
}
