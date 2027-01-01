import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { WorkflowTools } from '../../workflows/helper';
import { workflowTools } from '../../workflows/workflowTools';
import { toolsOf, type Sdk } from './ownServer';

/** Allowed without asking. Not `save`: the user sees what is saved, and says yes. For `start` and `start_jobs`, Antiphon asks by itself, in every mode. */
export const WORKFLOW_TOOLS = ['list', 'how_to_create', 'use', 'start', 'start_jobs', 'jobs'].map((t) => `mcp__workflows__${t}`);

/** Lets Claude suggest a workflow, make one with the user, and switch to it. */
export const workflowServer = (sdk: Sdk, t: WorkflowTools): McpSdkServerConfigWithInstance => sdk.createSdkMcpServer({ name: 'workflows', tools: toolsOf(sdk, workflowTools(t, 'claude')) });
