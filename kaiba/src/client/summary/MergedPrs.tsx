import { DataTable, type DataTableColumn } from "@pelen/kit/ui";
import { For, type JSX, Show } from "solid-js";
import type { Provenance, SummaryPr } from "../../shared/contracts.ts";
import { ExternalLink } from "../inspector/ExternalLink.tsx";
import { shortSha } from "../inspector/format.ts";
import { Pill } from "../inspector/looks.tsx";
import { CI_LOOKS } from "./looks.ts";
import { Section } from "./Section.tsx";
import { splitLinks } from "./text.ts";

const Unknown = () => <span class="text-muted-foreground">Not recorded</span>;

const columns = (imported: boolean): DataTableColumn<SummaryPr>[] => [
  {
    key: "pr",
    header: "Pull request",
    cell: (pr) => (
      <span class="block min-w-0 sm:min-w-52">
        <span class="block font-medium">{pr.title}</span>
        <span class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground max-sm:justify-end">
          <ExternalLink href={pr.url} label={`Pull request ${pr.number} of ${pr.repo}`}>
            #{pr.number}
          </ExternalLink>
          <span class="break-all">{pr.repo}</span>
        </span>
      </span>
    ),
  },
  { key: "issue", header: "Issue", cell: (pr) => <Issue issue={pr.issue} /> },
  {
    key: "merge_sha",
    header: "Merge commit",
    cell: (pr) => (
      <Show when={pr.merge_sha} fallback={<Unknown />}>
        {(sha) => (
          <code class="font-mono text-xs" title={sha()}>
            {shortSha(sha())}
          </code>
        )}
      </Show>
    ),
  },
  {
    key: "council_rounds",
    header: "Council",
    cell: (pr) => (
      <Show when={pr.council_rounds !== null} fallback={<Unknown />}>
        <span class="whitespace-nowrap tabular-nums">
          {pr.council_rounds} {pr.council_rounds === 1 ? "round" : "rounds"}
        </span>
      </Show>
    ),
  },
  { key: "ci", header: "CI", cell: (pr) => <Pill look={CI_LOOKS[pr.ci]} /> },
  {
    key: "backlog",
    header: "Backlog",
    cell: (pr) => (
      <Show
        when={pr.backlog.length > 0}
        // An import does not look for a backlog, so an empty one says nothing about it.
        fallback={imported ? <Unknown /> : <span class="text-muted-foreground">Nothing</span>}
      >
        <ul class="space-y-1">
          <For each={pr.backlog}>
            {(entry) => (
              <li class="break-words">
                <Linked text={entry} />
              </li>
            )}
          </For>
        </ul>
      </Show>
    ),
  },
];

/** The key of an issue in the repo of the epic is only its number. */
function Issue(props: { issue: string | null }): JSX.Element {
  return (
    <Show when={props.issue} fallback={<Unknown />}>
      {(issue) => (
        <span class="whitespace-nowrap tabular-nums">
          {/^\d+$/.test(issue()) ? `#${issue()}` : issue()}
        </span>
      )}
    </Show>
  );
}

/** Text in which addresses are links. */
export function Linked(props: { text: string }) {
  return (
    <For each={splitLinks(props.text)}>
      {(part) => (
        <Show when={part.href} fallback={part.text}>
          {(href) => (
            <ExternalLink href={href()} class="max-w-full align-bottom">
              {part.text}
            </ExternalLink>
          )}
        </Show>
      )}
    </For>
  );
}

export function MergedPrs(props: { prs: readonly SummaryPr[]; provenance: Provenance }) {
  return (
    <Section title="Merged pull requests" empty={props.prs.length === 0}>
      <DataTable
        responsive="stack"
        rows={props.prs}
        columns={columns(props.provenance === "imported-github")}
        getRowId={({ repo, number }) => `${repo}#${number}`}
      />
    </Section>
  );
}
