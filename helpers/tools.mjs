// Started by a coding agent, not by Antiphon. It only passes on what the agent and Antiphon say to each other:
// an agent reaches tools through a program, and the tools are in Antiphon, which runs already.
import net from 'node:net';

const antiphon = net.connect(process.env.ANTIPHON_TOOLS ?? '');
process.stdin.pipe(antiphon);
antiphon.pipe(process.stdout);
antiphon.on('error', () => process.exit(1));
antiphon.on('close', () => process.exit(0));
