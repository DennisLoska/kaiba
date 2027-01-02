import { fail, reply, type Script } from "@pelen/kit/testing";
import type { EpicState } from "../../src/shared/contracts.ts";

/** The parts of a question that the scripted model understands. Everything else gets an echo. */
export const chatScript = ({ epic_id, epic }: EpicState): Script => ({ request: { messages } }) => {
  const question = messages.findLast(({ role }) => role === "user")?.content;
  const text = typeof question === "string" ? question : JSON.stringify(question);
  const call = (name: string, args: unknown) => reply.toolCalls([{ name, arguments: args }]);
  const [, command = "", rest = ""] = /^(\w+):\s*([\s\S]*)$/.exec(text) ?? [];
  // As somebody who has read the log of an agent before they write to it.
  if (command === "read" && messages.at(-1)?.role === "tool" && messages.filter(({ role }) => role === "tool").length === 1) {
    return call("message_node", { epic_id, node_id: "issue:43", text: rest });
  }
  if (messages.at(-1)?.role === "tool") return reply.text("Done.");
  switch (command) {
    case "open":
      return call("open_epic", { epic_id, view: rest });
    case "node":
      return call("open_node", { epic_id, node_id: rest });
    case "epic":
      return call("curate_epic", { repo: epic.repo, goal: rest });
    case "oneshot":
      return call("trigger_oneshot", { repo: epic.repo, goal: rest });
    // In the chat of a draft for the project of the fixture.
    case "propose":
      return call("propose_epic", { project_id: "project-example", name: rest, instructions: `Build ${rest}.` });
    case "tell":
      return call("message_node", { epic_id, node_id: "issue:43", text: rest });
    case "read":
      return call("read_node_chat", { epic_id, node_id: "issue:43" });
    case "say":
      return reply.text(rest);
    case "wait":
      return fail.hang();
  }
  const system = messages.find(({ role }) => role === "system")?.content;
  const page = /looks at this page of Kaiba: (\S+)/.exec(JSON.stringify(system))?.[1]?.replace(/"$/, "");
  return reply.text(`You said "${text}" on ${page ?? "no page"}.`);
};
