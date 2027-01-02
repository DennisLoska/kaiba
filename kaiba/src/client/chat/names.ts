import { roleOf } from "../../shared/role.ts";

/** The title of a session without the `<role>: ` that it can begin with, as a badge says that. */
export function withoutRole(title: string | null): string | null {
  const name = title && roleOf(title) !== null ? title.slice(title.indexOf(":") + 1).trim() : title;
  return name || null;
}
