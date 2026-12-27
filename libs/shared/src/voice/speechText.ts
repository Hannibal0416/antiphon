/**
 * Turns Claude's streamed markdown into sentences that sound right when read
 * aloud: code blocks, tables, URLs and markdown syntax are dropped.
 */
export class SpeechChunker {
  private buffer = '';
  private inFence = false;

  /** Feed streamed text; returns sentences ready to speak. */
  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];

    // Handle complete lines first (fences and tables are line-based).
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      out.push(...this.processLine(line, true));
    }

    // For the unfinished line, speak complete sentences early.
    if (!this.inFence && !this.buffer.trimStart().startsWith('```') && !this.buffer.trimStart().startsWith('|')) {
      const re = /[.!?。！？](?=\s)|[。！？]/g;
      let last = -1;
      let m: RegExpExecArray | null;
      while ((m = re.exec(this.buffer)) !== null) last = m.index + m[0].length;
      if (last > 0) {
        const ready = this.buffer.slice(0, last);
        this.buffer = this.buffer.slice(last);
        out.push(...this.processLine(ready, false));
      }
    }
    return out;
  }

  /** Call at the end of a reply to get whatever is left. */
  flush(): string[] {
    const rest = this.buffer;
    this.buffer = '';
    const out = rest ? this.processLine(rest, true) : [];
    this.inFence = false;
    return out;
  }

  private processLine(line: string, wholeLine: boolean): string[] {
    const trimmed = line.trim();
    if (wholeLine && trimmed.startsWith('```')) {
      this.inFence = !this.inFence;
      return [];
    }
    if (this.inFence) return [];
    if (wholeLine && /^\|.*\|$/.test(trimmed)) return []; // table row
    if (wholeLine && /^[-*_]{3,}$/.test(trimmed)) return []; // horizontal rule
    const clean = cleanMarkdown(line);
    return clean ? splitSentences(clean) : [];
  }
}

export function cleanMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links -> label
    .replace(/https?:\/\/\S+/g, '') // bare URLs
    .replace(/`([^`]*)`/g, (_, code: string) => (code.length <= 40 ? code : 'that code')) // inline code
    .replace(/^\s{0,3}#{1,6}\s+/, '') // headings
    .replace(/^\s*>\s?/, '') // blockquote
    .replace(/^\s*([-*+]|\d+[.)])\s+/, '') // list markers
    .replace(/(\*\*|__)(.*?)\1/g, '$2') // bold
    .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, '$1$2') // italic
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/[*_#`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}
