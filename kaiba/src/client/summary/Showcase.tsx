import { THEMES } from "@pelen/kit/themes";
import { createTheme, ImageViewer } from "@pelen/kit/ui";
import ImageOff from "lucide-solid/icons/image-off";
import Images from "lucide-solid/icons/images";
import ZoomIn from "lucide-solid/icons/zoom-in";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { ExecutiveSummary, SummaryAsset, SummaryShowcase } from "../../shared/contracts.ts";
import { FilterChips } from "../FilterChips.tsx";
import { Pill } from "../inspector/looks.tsx";
import { api } from "../lib/api.ts";
import { THEME_LOOKS } from "./looks.ts";
import { Section } from "./Section.tsx";
import { defaultFilter, inTheme, type ShowcaseFilter } from "./text.ts";

const FILTERS: ShowcaseFilter[] = ["all", "light", "dark"];

export function Showcase(props: { summary: ExecutiveSummary }) {
  const theme = createTheme();
  const scheme = () => THEMES.find(({ id }) => id === theme.resolved())?.scheme ?? "light";
  const [choice, setChoice] = createSignal<ShowcaseFilter>();
  // Follows the theme of the page until the reader decides.
  const filter = () => choice() ?? defaultFilter(props.summary.showcase, scheme());
  const shown = createMemo(() => props.summary.showcase.filter((item) => inTheme(item, filter())));
  const [open, setOpen] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  let opener: HTMLElement | undefined;

  const assetOf = (item: SummaryShowcase) =>
    props.summary.assets.find(({ name }) => name === item.asset);
  /** The hash makes a replaced image a new address, so the page does not keep the old one. */
  const urlOf = (item: SummaryShowcase) => {
    const hash = assetOf(item)?.sha256.slice(0, 12);
    return `${api.assetUrl(props.summary.epic_id, item.asset)}${hash ? `?v=${hash}` : ""}`;
  };

  return (
    <Section
      title="Showcase"
      empty={props.summary.showcase.length === 0}
      aside={
        <Show when={props.summary.showcase.length > 0}>
          <FilterChips
            label="Filter images by theme"
            value={filter()}
            onChange={setChoice}
            chips={FILTERS.map((value) => ({
              value,
              label: value === "all" ? "All" : THEME_LOOKS[value].label,
              icon: value === "all" ? Images : THEME_LOOKS[value].icon,
              count: props.summary.showcase.filter((item) => inTheme(item, value)).length,
            }))}
          />
        </Show>
      }
    >
      <Show
        when={shown().length > 0}
        fallback={
          <p class="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
            No image was made for this theme. The other ones are behind the filters above.
          </p>
        }
      >
        <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <For each={shown()}>
            {(item, position) => (
              <Figure
                item={item}
                asset={assetOf(item)}
                url={urlOf(item)}
                index={position()}
                onOpen={(button) => {
                  opener = button;
                  setIndex(position());
                  setOpen(true);
                }}
              />
            )}
          </For>
        </ul>
      </Show>
      <ImageViewer
        open={open()}
        onOpenChange={(next) => {
          setOpen(next);
          // The viewer has no trigger of its own that it could give the focus back to.
          if (!next) opener?.focus();
        }}
        index={index()}
        onIndexChange={setIndex}
        images={shown().map((item) => ({
          url: urlOf(item),
          alt: item.alt,
          title: item.caption,
          downloadName: item.asset,
          meta: [THEME_LOOKS[item.theme].label, ...sizeOf(assetOf(item))],
        }))}
      />
    </Section>
  );
}

const sizeOf = (asset: SummaryAsset | undefined) =>
  asset?.width && asset.height ? [`${asset.width} × ${asset.height}`] : [];

function Figure(props: {
  item: SummaryShowcase;
  asset: SummaryAsset | undefined;
  url: string;
  index: number;
  onOpen: (button: HTMLElement) => void;
}) {
  const [broken, setBroken] = createSignal(false);
  return (
    <li class="rise" style={{ "--i": props.index }}>
      <figure class="lift overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <Show
          when={!broken()}
          fallback={
            <div class="flex aspect-video flex-col items-center justify-center gap-2 bg-muted/50 text-sm text-muted-foreground">
              <ImageOff class="size-5" aria-hidden="true" />
              Image unavailable
            </div>
          }
        >
          <button
            type="button"
            aria-label={`Enlarge: ${props.item.caption}`}
            onClick={(event) => props.onOpen(event.currentTarget)}
            class="press group relative flex aspect-video w-full cursor-zoom-in items-center justify-center bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
          >
            <img
              src={props.url}
              alt={props.item.alt}
              width={props.asset?.width ?? undefined}
              height={props.asset?.height ?? undefined}
              loading="lazy"
              onError={() => setBroken(true)}
              class="max-h-full max-w-full object-contain"
            />
            <span
              class="absolute right-2 bottom-2 grid size-7 place-items-center rounded-full border border-border bg-card/90 text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              aria-hidden="true"
            >
              <ZoomIn class="size-3.5" />
            </span>
          </button>
        </Show>
        <figcaption class="flex items-start justify-between gap-2 border-t border-border px-3 py-2.5 text-sm">
          <span class="min-w-0">{props.item.caption}</span>
          <Pill look={THEME_LOOKS[props.item.theme]} />
        </figcaption>
      </figure>
    </li>
  );
}
