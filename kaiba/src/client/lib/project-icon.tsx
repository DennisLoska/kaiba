import { cn } from "@pelen/kit/ui";
import { createSignal, Show } from "solid-js";
import { epicColor } from "./epic-color.ts";
import { projectIconUrl, projectInitials } from "./project-icon-model.ts";
import "./project-icon.css";

/**
 * The logo of the project of an epic, round. Without one, the initials of the repo on the color of the epic,
 * which also stand there while a logo loads, and again when it fails.
 */
export function ProjectIcon(props: {
  epicId: string;
  /** `owner/name`. The initials come from the name. */
  repo: string;
  /** The `icon_url` of the epic. Left out, the icon route of the epic is asked. Null has no logo to ask for. */
  url?: string | null;
  /** Width and height in pixels. */
  size?: number;
  /** For an icon right next to the name of the project, which a screen reader must not say twice. */
  decorative?: boolean;
  class?: string;
}) {
  // The addresses and not flags, so that a new one gets its own chance.
  const [failed, setFailed] = createSignal<string>();
  const [loaded, setLoaded] = createSignal<string>();
  const url = () => {
    const wanted = projectIconUrl(props.epicId, props.url);
    return wanted === failed() ? null : wanted;
  };
  const initials = () => projectInitials(props.repo);
  return (
    <span
      class={cn("project-icon", props.class)}
      style={{ "--epic": epicColor(props.epicId), "--size": `${props.size ?? 20}px` }}
      role={props.decorative ? undefined : "img"}
      aria-label={props.decorative ? undefined : props.repo}
      aria-hidden={props.decorative ? "true" : undefined}
      title={props.repo}
      data-letters={[...initials()].length}
      data-loaded={url() !== null && url() === loaded() ? "" : undefined}
    >
      <span class="project-icon-initials" aria-hidden="true">
        {initials()}
      </span>
      <Show when={url()} keyed>
        {(src) => (
          <img src={src} alt="" draggable={false} onLoad={() => setLoaded(src)} onError={() => setFailed(src)} />
        )}
      </Show>
    </span>
  );
}
