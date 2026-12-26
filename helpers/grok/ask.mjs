// Started by Grok before it uses a tool, not by Antiphon. Grok takes over what Claude's and its own settings allow, such
// as "acceptEdits", and would then not ask, although the panel says that it does. A hook that says "ask" counts more.
// It never allows anything: when it says nothing, Grok decides as usual.
import { onlyLooks } from './onlyLooks.mjs';

let text = '';
for await (const chunk of process.stdin) text += chunk;
const call = JSON.parse(text);
const looks = call.tool_name === 'run_terminal_command' && !call.toolInputTruncated && onlyLooks(call.tool_input?.command);
if (!looks) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Antiphon' } }));
