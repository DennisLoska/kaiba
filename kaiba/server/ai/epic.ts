import { randomUUID } from "node:crypto";
import { type ChatTool, toolCustomResult } from "@pelen/kit/chat/server";
import { EPIC_PART, type EpicProposal } from "../../src/shared/ai.ts";
import { MAX_EPIC_NAME_CHARS, MAX_INSTRUCTIONS_CHARS } from "../../src/shared/projects.ts";
import { checkEpicName, checkInstructions } from "../launches/check.ts";
import type { Projects } from "../projects/index.ts";
import { ArgumentError, parameters, text, type Toolkit, type ToolTurn } from "./toolkit.ts";

/** The tool of the chat that drafts an epic. It starts nothing: the page does, after a click of the user. */
export function createEpicTool({ tool }: Toolkit, projects: Pick<Projects, "find"> | undefined): ChatTool<ToolTurn> {
  return tool(
    "propose_epic",
    "Preparing the epic",
    "Proposes the new epic that the user drafts in this chat. It starts nothing: the user has to confirm it.",
    parameters({
      project_id: text("The project_id of the draft, as the instructions of this chat name it"),
      name: text("A short name of the epic, in one line", { maxLength: MAX_EPIC_NAME_CHARS }),
      instructions: text("What the epic has to do, as the agent and the user will read it", {
        maxLength: MAX_INSTRUCTIONS_CHARS,
      }),
    }),
    async (args, _signal, { draft }) => {
      if (!draft) throw new ArgumentError("This chat drafts no epic. The user starts one from the Epics page");
      // The one that the user chose, so no text can move the epic elsewhere.
      if (args.project_id !== draft.id) throw new ArgumentError("project_id must be the project of this draft");
      const project = await projects?.find(draft.id);
      if (!project) throw new ArgumentError("T3 Code no longer has this project");
      const name = checkEpicName(args.name);
      if (!name.ok) throw new ArgumentError(name.error);
      const instructions = checkInstructions(args.instructions);
      if (!instructions.ok) throw new ArgumentError(instructions.error);
      const proposal: EpicProposal = {
        project_id: project.id,
        project_title: project.title,
        name: name.value,
        instructions: instructions.value,
      };
      return toolCustomResult(
        {
          status: "waiting_for_the_user",
          note: "A card shows the epic. It starts only when the user confirms it there. You cannot confirm it.",
        },
        [{ type: "custom", id: `epic-${randomUUID()}`, kind: EPIC_PART, data: { ...proposal } }],
        "Waiting for the user",
      );
    },
  );
}
