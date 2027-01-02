/**
 * Files that the user attaches to a message. The page and the server both import this file.
 *
 * For the agent of a session:
 * - `POST /api/sessions/:id/attachments` takes the bytes of one file as the body, with its `Content-Type`
 *   and the header `X-Pelen-Filename` (its name, through `encodeURIComponent`). It answers 201 with
 *   `UploadResponse`. `uploadChatAttachment(file, { url })` of `@pelen/kit` does that for images, audio and
 *   video. Any other type is fine too, with an own `fetch`.
 * - `DELETE /api/sessions/:id/attachments/:attachment` removes one that was not sent. 204.
 * - `GET` of the same path gives a PNG, JPEG, GIF or WebP image back, for a thumbnail.
 * - `POST /api/sessions/:id/messages` then takes `attachments`: the IDs. Kaiba adds the path of each file
 *   to the text that the agent gets.
 *
 * The chat with the assistant takes images through the attachments of `@pelen/kit` at
 * `/api/chat/attachments`, with the same limits.
 *
 * Errors are `{ "error": string }`: 400 for a bad name or an empty file, 401 and 403 without the operator,
 * 404 for an unknown session or file, 413 for a file that is too large, 507 when the store is full.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOADS_PER_MESSAGE = 4;
export const MAX_UPLOAD_MESSAGE_BYTES = 20 * 1024 * 1024;
export const UPLOAD_NAME_HEADER = "x-pelen-filename";
export const UPLOAD_ID_PATTERN = /^att_[0-9a-f]{32}$/;
/** The types of images that the assistant takes. */
export const ASSISTANT_UPLOAD_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** The shape of a `ChatAttachmentRef` of `@pelen/kit`. */
export interface UploadResponse {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}
