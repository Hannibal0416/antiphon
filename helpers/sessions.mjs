// Reads and manages Claude Code's session store for a specific config folder.
// Runs as its own process because the SDK takes the folder from
// CLAUDE_CONFIG_DIR, and VS Code's extension process is shared with the
// official Claude Code extension, so it must not be changed there.
const { sdk, method, args } = JSON.parse(process.argv[2]);
const methods = ['archiveSession', 'deleteSession', 'forkSession', 'getSessionMessages', 'listSessions', 'renameSession', 'unarchiveSession'];
if (!methods.includes(method)) throw new Error(`unknown method ${method}`);
const result = await (await import(sdk))[method](...args);
process.stdout.write(JSON.stringify(result ?? null));
