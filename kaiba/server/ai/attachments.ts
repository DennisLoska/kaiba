import { ChatAttachmentCapacityError, type ChatAttachmentStore, memoryAttachmentStore } from "@pelen/kit/chat/server";

/** They are in memory, like the conversations that show them. */
const MAX_BYTES = 128 * 1024 * 1024;

/** The images of the chat. When they are full, the oldest ones go, so an upload never fails for that. */
export function createAttachmentStore(): ChatAttachmentStore {
  const store = memoryAttachmentStore({ maxBytes: MAX_BYTES });
  const oldest: { principal: string; id: string }[] = [];
  return {
    async put(principal, input, signal) {
      for (;;) {
        try {
          const stored = await store.put(principal, input, signal);
          oldest.push({ principal, id: stored.id });
          return stored;
        } catch (error) {
          const gone = oldest.shift();
          if (!(error instanceof ChatAttachmentCapacityError) || !gone) throw error;
          await store.delete(gone.principal, gone.id);
        }
      }
    },
    stat: (principal, id, signal) => store.stat(principal, id, signal),
    read: (principal, id, signal) => store.read(principal, id, signal),
    async delete(principal, id, signal) {
      const isGone = await store.delete(principal, id, signal);
      const at = isGone ? oldest.findIndex((one) => one.id === id) : -1;
      if (at >= 0) oldest.splice(at, 1);
      return isGone;
    },
  };
}
