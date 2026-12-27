import type { SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk';
import type { Failure } from '../../runs/api';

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
