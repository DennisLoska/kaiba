import { createContext, type JSX } from "solid-js";

/** How somebody begins an epic. Without a provider of it, no page offers that. */
export interface NewEpicHook {
  onNewEpic: () => void;
  /** The `li` of a draft. */
  draft?: () => JSX.Element;
}

export const NewEpicContext = createContext<NewEpicHook>();
