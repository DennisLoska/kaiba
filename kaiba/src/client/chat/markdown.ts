/**
 * Turns each image of a Markdown text into a link. The address of an image comes from a model and could
 * carry data to another site. The CSP blocks that as well, but would leave a broken picture.
 */
export function withoutImages(markdown: string): string {
  /** Where each open bracket starts, with the "!" of an image. The kit pairs them in the same way. */
  const open: number[] = [];
  const images = new Set<number>();
  // An escaped character is matched first, so it is no bracket.
  for (const { 0: mark, index } of markdown.matchAll(/\\[^]|!?\[|\]/g)) {
    if (mark === "[" || mark === "![") open.push(index);
    else if (mark === "]") {
      const start = open.pop();
      if (start !== undefined && markdown[index + 1] === "(") images.add(start);
    }
  }
  return markdown.replace(/!(?=\[)/g, (mark, index: number) => (images.has(index) ? "" : mark));
}
