import { cn, CodeBlock, Spinner } from "@pelen/kit/ui";
import Code from "lucide-solid/icons/code";
import Eye from "lucide-solid/icons/eye";
import FileCode from "lucide-solid/icons/file-code";
import { createEffect, createSignal, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ApiError } from "../lib/api.ts";
import { checkPreview, createPreview, readSource } from "./files.ts";

type View = "code" | "preview";
const VIEWS = [
  { view: "code", label: "Code", icon: Code },
  { view: "preview", label: "Preview", icon: Eye },
] as const;
/** More of a file would hold up the page, and nobody reads it here. */
const MAX_SHOWN = 60_000;

/** HTML that an agent wrote into its message. Nothing of it is rendered until somebody asks for it. */
export function HtmlBlock(props: { code: string; isComplete: boolean }) {
  const [view, setView] = createSignal<View>("code");
  const [page, setPage] = createSignal<string>();
  const [problem, setProblem] = createSignal<string>();
  const open = async (next: View) => {
    setView(next);
    // A new one each time, as Kaiba keeps a preview only for some minutes.
    setPage();
    setProblem();
    if (next === "code") return;
    const { code } = props;
    try {
      const url = await createPreview(code);
      if (props.code === code && view() === "preview") setPage(url);
    } catch (error) {
      setProblem(reasonOf(error));
    }
  };
  createEffect(
    on(
      () => props.code,
      () => {
        setPage();
        setView("code");
      },
      { defer: true },
    ),
  );
  return (
    <Card title="HTML" view={view()} onView={(next) => void open(next)} canPreview={props.isComplete}>
      <Show when={view() === "preview"} fallback={<Source code={props.code} />}>
        <Show when={page()} fallback={<Wait problem={problem()} />}>
          {(url) => <Frame url={url()} title="Preview of the HTML" />}
        </Show>
      </Show>
    </Card>
  );
}

/** An HTML file that a message links to. It loads when somebody opens it. */
export function HtmlFile(props: { path: string; url: string }) {
  const [view, setView] = createSignal<View>();
  const [source, setSource] = createSignal<string>();
  const [hasPreview, setHasPreview] = createSignal(false);
  const [problem, setProblem] = createSignal<string>();
  const close = () => {
    setView();
    setSource();
    setHasPreview(false);
    setProblem();
  };
  const open = async (next: View) => {
    const { url } = props;
    close();
    setView(next);
    const isCurrent = () => props.url === url && view() === next;
    try {
      if (next === "code") {
        const text = await readSource(url);
        if (isCurrent()) setSource(text);
      } else {
        // A frame does not tell why it is empty.
        await checkPreview(url);
        if (isCurrent()) setHasPreview(true);
      }
    } catch (error) {
      if (isCurrent()) setProblem(reasonOf(error));
    }
  };
  // The files of a message are kept by place, and one can come before this one while the agent writes.
  createEffect(on(() => props.url, close, { defer: true }));
  return (
    <Card title={props.path} isFile view={view()} onView={(next) => void open(next)} canPreview>
      <Switch>
        <Match when={source() !== undefined}>
          <Source code={source() ?? ""} />
        </Match>
        <Match when={view() !== undefined && !hasPreview()}>
          <Wait problem={problem()} />
        </Match>
        <Match when={hasPreview()}>
          <Frame url={props.url} title={`Preview of ${props.path.split("/").at(-1)}`} />
        </Match>
      </Switch>
    </Card>
  );
}

function Card(props: {
  title: string;
  isFile?: boolean;
  view: View | undefined;
  onView: (view: View) => void;
  canPreview: boolean;
  children: JSX.Element;
}) {
  return (
    <section class="html-card" data-file={props.isFile ? "" : undefined} aria-label={props.isFile ? `HTML file ${props.title}` : "HTML"}>
      <div class="html-card-bar">
        <FileCode class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class={cn("min-w-0 flex-1 truncate text-xs", props.isFile ? "html-card-path font-mono" : "font-medium")} title={props.title}>
          {/* The end of a path says more than its start, and is what stays. */}
          <bdi>{props.title}</bdi>
        </span>
        <div class="html-card-views" role="group" aria-label="View">
          <For each={VIEWS}>
            {({ view, label, icon }) => (
              <button
                type="button"
                class="press"
                aria-pressed={props.view === view}
                disabled={view === "preview" && !props.canPreview}
                onClick={() => props.onView(view)}
              >
                <Dynamic component={icon} class="size-3.5" aria-hidden="true" />
                {label}
              </button>
            )}
          </For>
        </div>
      </div>
      {props.children}
    </section>
  );
}

const Source = (props: { code: string }) => (
  <>
    <CodeBlock code={props.code.slice(0, MAX_SHOWN)} language="html" maxHeight="24rem" class="html-card-code" />
    <Show when={props.code.length > MAX_SHOWN}>
      <p class="px-3 py-1.5 text-xs text-muted-foreground italic">Cut off here.</p>
    </Show>
  </>
);

/** An empty `sandbox` allows nothing: no script, no form, no window, and no access to Kaiba. */
const Frame = (props: { url: string; title: string }) => (
  <iframe class="html-card-frame" src={props.url} title={props.title} sandbox="" referrerpolicy="no-referrer" />
);

const Wait = (props: { problem: string | undefined }) => (
  <p class="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground" role="status">
    <Show when={props.problem} fallback={<Spinner size={14} label="Loading" />}>
      {(problem) => problem()}
    </Show>
  </p>
);

function reasonOf(error: unknown): string {
  if (!(error instanceof ApiError)) return "Kaiba gave no answer. Try it again.";
  if (error.status === 404) return "File not available.";
  return error.status === 413 || error.status === 400 ? "This is too long to show here." : error.message;
}
