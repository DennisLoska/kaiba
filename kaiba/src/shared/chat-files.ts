/**
 * The images and the HTML that the messages of a chat show. The page and the server both import this file.
 *
 * - `GET /api/sessions/:id/file?path=` answers with an image or an HTML file that the session names: one in
 *   its checkout, one of its attachments in T3 Code, or one in its own temp folder. 404 is for a missing and
 *   for a refused one, and for a file over 16 MB. 413 is for other HTML that is too long. An HTML file comes
 *   as its preview, and with `view=source` as text.
 * - `GET /api/chat/file?path=` is the same for the assistant, with the files of every session that Kaiba has
 *   listed. Its path has to be a whole one. Like the chat itself, it needs an operator.
 * - `POST /api/previews` takes `PreviewRequest` and answers 201 with `PreviewResponse`. Its page is there for
 *   ten minutes. It needs a matching `Origin` and `Content-Type: application/json`, and no operator.
 */

/** In JSON, a character can need six bytes, and a body has 64 KiB. Almost none does. */
export const MAX_PREVIEW_CHARS = 60_000;

export interface PreviewRequest {
  html: string;
}

export interface PreviewResponse {
  /** For the frame. */
  url: string;
}
