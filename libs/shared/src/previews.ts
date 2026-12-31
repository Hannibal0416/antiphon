/** Whether a file has Markdown, which can be shown as it is meant to be seen. */
export const isMarkdown = (file: string): boolean => /\.(?:md|markdown|mdown|mkd)$/i.test(file);

export const isWebPage = (file: string): boolean => /\.html?$/i.test(file);
