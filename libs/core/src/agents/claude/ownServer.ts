import { runTool, type AgentTool } from '../common/tools';
import type { AgentSdk } from './sdk';

export type Sdk = Pick<AgentSdk, 'createSdkMcpServer' | 'tool'>;

/** This extension's tools, in the form that Claude's SDK takes. */
export const toolsOf = (sdk: Sdk, tools: AgentTool[]) => tools.map((t) => sdk.tool(t.name, t.description, t.input.shape, (input) => runTool(t, input)));
