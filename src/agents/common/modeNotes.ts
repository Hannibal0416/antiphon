import type { ReplyMode } from '@antiphon/shared/types';

/** Tells the agent how its replies are delivered, whenever that changes. */
export const MODE_NOTES: Record<ReplyMode, string> = {
  voice:
    '[Voice mode: the user is speaking to you (transcribed by Whisper, so expect mis-heard words) and your prose replies are read aloud. Keep replies short and conversational; never read out code, paths or markdown.]',
  text: '[Text-reply mode: the user is still speaking to you (transcribed by Whisper), but your replies are now shown as text on screen and not read aloud. Normal formatting, code blocks and detail are fine.]',
};

export const stripModeNote = (text: string): string => text.replace(/^\[(Voice mode|Text-reply mode):[^\]]*\]\s*/, '');
