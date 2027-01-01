import type { Note } from '@antiphon/shared/screen/picked';

/** The notes as text, for another program: what the user wrote, and what each is about. */
export function copyOf(notes: Note[], withDetails: boolean): string {
  return notes
    .map(({ text, picked, shapes }, i) => {
      const { element, details, name } = picked;
      const about = shapes
        ? ['A drawing on the page']
        : [name === element.tag ? name : `${name} ${element.tag}`, `Selector: ${element.selector}`, ...(element.source ? [`Source: ${element.source}`] : [])];
      const more = withDetails && details && !shapes ? [`Path: ${details.path}`, `Size: ${details.size}`, `HTML: ${details.html}`] : [];
      return [`#${i + 1} ${text}`.trim(), ...about, `Page: ${element.page}`, ...more].join('\n');
    })
    .join('\n\n');
}
