import type { AgentSession } from "../../shared/sessions.ts";
import { withoutRole } from "../chat/names.ts";
import { sessionName } from "../inspector/session-model.ts";

/** The program and the title of a session, without the role that its badge says. */
export const sessionLabel = ({ provider, title }: Pick<AgentSession, "provider" | "title">): string =>
  sessionName({ provider, title: withoutRole(title) });
