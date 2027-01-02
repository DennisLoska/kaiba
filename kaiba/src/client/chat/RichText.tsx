import { ImageViewer, type ImageViewerItem, Markdown } from "@pelen/kit/ui";
import { createMemo, createSignal, Index, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { FileUrl } from "./files.ts";
import { HtmlBlock, HtmlFile } from "./HtmlPreview.tsx";
import { type Part, richParts } from "./rich-text.ts";
import "./rich-text.css";

/**
 * When an image could not be shown. A text that is still written is rendered again with every word, and must
 * not ask for the same missing file each time. Later, the file can be there.
 */
const failedAt = new Map<string, number>();
const RETRY_MS = 30_000;
const isMissing = (url: string) => Date.now() - (failedAt.get(url) ?? Number.NEGATIVE_INFINITY) < RETRY_MS;

/** A message of a chat: Markdown with the images and the HTML that it names. */
export function RichText(props: {
  text: string;
  fileUrl: FileUrl;
  /** For each text in it. */
  class?: string;
}) {
  let root!: HTMLDivElement;
  const parts = createMemo(() => richParts(props.text, props.fileUrl, isMissing));

  onMount(() => {
    // The kit renders the images. This event does not bubble, but it can be caught on its way down.
    const onError = ({ target }: Event) => {
      const url = target instanceof HTMLImageElement ? target.getAttribute("src") : null;
      if (!url?.startsWith("/api/") || !(target instanceof HTMLImageElement)) return;
      failedAt.set(url, Date.now());
      // Only this one. To render the text again would load all the others again.
      (target.closest("button") ?? target).replaceWith(missing("Image", pathOf(target.src)));
    };
    root.addEventListener("error", onError, true);
    onCleanup(() => root.removeEventListener("error", onError, true));
  });

  const [images, setImages] = createSignal<ImageViewerItem[]>([]);
  const [index, setIndex] = createSignal(0);
  const [isOpen, setOpen] = createSignal(false);
  let opener: Element | null = null;
  const view = (url: string) => {
    const shown = [...root.querySelectorAll<HTMLImageElement>('img[src^="/api/"]')].map((image) => ({
      url: image.getAttribute("src") ?? "",
      alt: image.alt,
      title: image.alt || nameOf(image.src),
      downloadName: nameOf(image.src),
    }));
    opener = document.activeElement;
    setImages(shown);
    setIndex(Math.max(0, shown.findIndex((image) => image.url === url)));
    setOpen(true);
  };

  return (
    <div ref={root} class="rich-text">
      {/* By place, so a part keeps its state while the text after it grows. */}
      <Index each={parts()}>
        {(part) => (
          <Switch>
            <Match when={of("text", part())}>
              {(text) => {
                // Only a new text makes new elements, as every image would load again.
                const source = createMemo(() => text().text);
                return <Markdown text={source()} class={props.class} onImageClick={view} />;
              }}
            </Match>
            <Match when={of("html", part())}>{(html) => <HtmlBlock code={html().code} isComplete={html().isComplete} />}</Match>
            <Match when={of("file", part())}>{(file) => <HtmlFile path={file().path} url={file().url} />}</Match>
            <Match when={of("video", part())}>
              {(video) => <Video path={video().path} url={video().url} label={video().label} />}
            </Match>
          </Switch>
        )}
      </Index>
      <Show when={images().length > 0}>
        <ImageViewer
          open={isOpen()}
          onOpenChange={(next) => {
            setOpen(next);
            // The viewer has no trigger of its own that it could give the focus back to.
            if (!next && opener instanceof HTMLElement) opener.focus({ preventScroll: true });
          }}
          images={images()}
          index={index()}
          onIndexChange={setIndex}
        />
      </Show>
    </div>
  );
}

/** A video file of an agent. Until somebody plays it, only its size and first picture are asked for. */
function Video(props: { path: string; url: string; label: string }) {
  /** The address that could not be played. */
  const [failed, setFailed] = createSignal<string>();
  return (
    <Show when={failed() !== props.url} fallback={missing("Video", props.path)}>
      <figure class="video-card">
        <video
          src={props.url}
          controls
          playsinline
          preload="metadata"
          aria-label={props.label || props.path}
          onError={() => setFailed(props.url)}
        />
        <figcaption class="truncate text-xs text-muted-foreground" title={props.path}>
          {props.label || props.path}
        </figcaption>
      </figure>
    </Show>
  );
}

const of = <K extends Part["kind"]>(kind: K, part: Part): Extract<Part, { kind: K }> | undefined =>
  part.kind === kind ? (part as Extract<Part, { kind: K }>) : undefined;

/** The path behind an address of `FileUrl`. */
const pathOf = (address: string): string => new URL(address).searchParams.get("path") ?? "";
const nameOf = (address: string): string => pathOf(address).split("/").at(-1) ?? "";

/** The same as `richParts` has for an image that is known to be missing. */
const missing = (what: "Image" | "Video", path: string) =>
  (
    <span>
      <em>{what} not available:</em> <code class="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{path}</code>
    </span>
  ) as HTMLElement;
