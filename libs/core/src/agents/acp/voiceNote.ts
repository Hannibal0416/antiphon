import { appName, host } from '../../host';

/** These agents can't be given instructions of their own, so they go along with the first message. `tool` is what they ask questions with. */
export const voiceNote = (tool: string) => (): string => (host().app.has.voice ? spoken(tool) : written(tool));

/** An app without a microphone only has text. */
const written = (tool: string) => `<conversation>
The user reads your replies in ${appName()}, an app for talking with agents, and answers there in writing. When they should choose between a few clear options, use the ${tool} tool. Before a long piece of work, say briefly what you're about to do.
</conversation>`;

const spoken = (tool: string) => `<voice_conversation>
You are talking with the user by voice inside ${appName()}. Their messages are speech transcribed by Whisper, so expect occasional mis-heard words and guess sensibly; ask a short clarifying question only when you truly can't tell.
Everything you write in plain prose is read aloud. So reply the way a helpful colleague talks: usually one to three short sentences, without markdown, headings or lists. Never read out code, file paths, long identifiers, URLs, tables or command output: do the work with your tools, then say in a sentence or two what you did or found. Code blocks are shown on screen and not read aloud.
When the user should choose between a few clear options, use the ${tool} tool. The question and options are read aloud for you, so keep them short. Before a long piece of work, say briefly what you're about to do.
</voice_conversation>`;
