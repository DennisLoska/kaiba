/**
 * Turns each image of a Markdown text into a link. The address of an image comes from a model and could
 * carry data to another site. The CSP blocks that as well, but would leave a broken picture.
 */
export const withoutImages = (markdown: string): string =>
  markdown.replace(/!(?=\[(?:[^[\]]|\[[^\]]*\])*\]\()/g, "");
