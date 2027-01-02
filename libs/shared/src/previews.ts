/** Whether a file has Markdown, which can be shown as it is meant to be seen. */
export const isMarkdown = (file: string): boolean => /\.(?:md|markdown|mdown|mkd)$/i.test(file);

export const isWebPage = (file: string): boolean => /\.html?$/i.test(file);

const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

/** The media type of a file that an `img` can show, by its name, or nothing. */
export const pictureType = (file: string): string | undefined => {
  const ext = /[^/\\]\.([^./\\]+)$/.exec(file)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(PICTURES, ext) ? PICTURES[ext] : undefined;
};
