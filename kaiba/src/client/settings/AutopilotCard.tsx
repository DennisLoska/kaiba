import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  IconAlert,
  IconButton,
  IconX,
  Input,
  Skeleton,
  Switch,
} from "@pelen/kit/ui";
import Pause from "lucide-solid/icons/pause";
import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import {
  type AutopilotAction,
  type AutopilotSettings,
  type AutopilotView,
  MAX_FALLBACKS,
  MAX_LIMIT_MINUTES,
  MIN_LIMIT_MINUTES,
} from "../../shared/autopilot.ts";
import { useEpics } from "../lib/epics.tsx";
import { createLiveQuery, createReconciledList } from "../lib/live.tsx";
import { epicPath } from "../lib/route.ts";
import { LoadAlert, Moment, PanelGroup, Quiet } from "../ui.tsx";
import { actionStatus, actionTitle, changeAutopilot, loadAutopilot } from "./autopilot.ts";

const SHOWN = 10;
type Change = (now: AutopilotSettings) => Partial<AutopilotSettings>;

/** The settings of the autopilot and all that it did. Nothing for somebody who may not see them. */
export function AutopilotCard() {
  const query = createLiveQuery(loadAutopilot, (message) => message.type === "waits.changed");
  const [saved, setSaved] = createSignal<AutopilotView>();
  const [error, setError] = createSignal<string>();
  const [isSaving, setIsSaving] = createSignal(false);
  // The latest of both, as an answer to a change is newer than what was loaded before.
  createEffect(on(query.data, (data) => setSaved(data ?? undefined)));

  const save = async (change: Change): Promise<boolean> => {
    setIsSaving(true);
    try {
      setSaved(await changeAutopilot(change));
      setError(undefined);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Show when={query.data() !== null}>
      <Show
        when={saved()}
        fallback={
          <Show when={query.error()} fallback={<Skeleton class="h-96 w-full rounded-lg" />}>
            <LoadAlert title="The autopilot could not be loaded" error={query.error()} onRetry={query.refetch} />
          </Show>
        }
      >
        {(view) => <Loaded view={view()} error={error()} isSaving={isSaving()} save={save} />}
      </Show>
    </Show>
  );
}

function Loaded(props: {
  view: AutopilotView;
  error: string | undefined;
  isSaving: boolean;
  save: (change: Change) => Promise<boolean>;
}) {
  const settings = () => props.view.settings;
  const state = () =>
    settings().enabled
      ? settings().dry_run
        ? ({ text: "Dry run", variant: "info" } as const)
        : ({ text: "On", variant: "success" } as const)
      : props.view.paused_reason === null
        ? ({ text: "Off", variant: "secondary" } as const)
        : ({ text: "Stopped", variant: "warning" } as const);
  return (
    <Card role="region" aria-labelledby="autopilot-title">
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div class="flex items-center gap-2">
            <CardTitle id="autopilot-title">Autopilot</CardTitle>
            <Badge variant={state().variant} data-testid="autopilot-state">
              {state().text}
            </Badge>
          </div>
          <Show when={settings().enabled}>
            <Button
              variant="outline"
              size="sm"
              touchTarget="auto"
              disabled={props.isSaving}
              onClick={() => void props.save(() => ({ enabled: false }))}
            >
              <Pause class="size-4" aria-hidden="true" />
              Pause now
            </Button>
          </Show>
        </div>
        <CardDescription>
          Helps agents that stand still to go on: first the agent or its coordinator, then a model, then you. It never
          merges, deploys or deletes anything, and its messages approve nothing.
        </CardDescription>
      </CardHeader>
      <CardContent class="space-y-6">
        <Show when={props.view.paused_reason}>
          {(reason) => (
            <Alert>
              <IconAlert class="size-4" aria-hidden="true" />
              <AlertTitle>The autopilot stopped itself</AlertTitle>
              <AlertDescription>{reason()}</AlertDescription>
            </Alert>
          )}
        </Show>
        <Show when={props.error}>
          {(error) => (
            <Alert variant="destructive" role="alert">
              <AlertTitle>The change was not saved</AlertTitle>
              <AlertDescription>{error()}</AlertDescription>
            </Alert>
          )}
        </Show>

        <div class="space-y-4">
          <Toggle
            id="autopilot-enabled"
            label="Turn the autopilot on"
            help="It looks once a minute. While it is off, it reads and sends nothing."
            checked={settings().enabled}
            onChange={(enabled) => props.save(() => ({ enabled }))}
          />
          <Toggle
            id="autopilot-dry-run"
            label="Dry run"
            help="Writes down what it would do, and sends no message. A model can still be asked."
            checked={settings().dry_run}
            onChange={(dry_run) => props.save(() => ({ dry_run }))}
          />
          <Toggle
            id="autopilot-decide"
            label="A model may decide"
            help="The model of the chat, and only what can be undone. Merging, deploying, deleting, money, credentials, permissions, legal matters and publishing always go to you."
            checked={settings().decide}
            onChange={(decide) => props.save(() => ({ decide }))}
          />
        </div>

        <LimitField minutes={settings().limit_minutes} save={props.save} />
        <Fallbacks fallbacks={settings().fallbacks} save={props.save} />
        <PausedEpics paused={settings().paused_epics} save={props.save} />
        <Log actions={props.view.actions} />
      </CardContent>
    </Card>
  );
}

function Toggle(props: {
  id: string;
  label: string;
  help: string;
  checked: boolean;
  onChange: (checked: boolean) => Promise<boolean>;
}) {
  return (
    <div class="space-y-1">
      <Switch
        label={props.label}
        checked={props.checked}
        onChange={(checked) => void props.onChange(checked)}
        aria-describedby={`${props.id}-help`}
      />
      <p id={`${props.id}-help`} class="text-sm text-muted-foreground">
        {props.help}
      </p>
    </div>
  );
}

function LimitField(props: { minutes: number; save: (change: Change) => Promise<boolean> }) {
  const [text, setText] = createSignal("");
  createEffect(on(() => props.minutes, (minutes) => setText(`${minutes}`)));
  const minutes = () => (/^\d{1,4}$/.test(text().trim()) ? Number(text()) : Number.NaN);
  const isValid = () => minutes() >= MIN_LIMIT_MINUTES && minutes() <= MAX_LIMIT_MINUTES;
  const store = () => {
    const limit_minutes = minutes();
    if (isValid() && limit_minutes !== props.minutes) void props.save(() => ({ limit_minutes }));
  };
  return (
    <Field
      label="Minutes until it acts"
      description="How long something has to stand in the way. Then 15 minutes at least pass between two steps."
      error={isValid() ? undefined : `A whole number from ${MIN_LIMIT_MINUTES} to ${MAX_LIMIT_MINUTES}`}
    >
      {(field) => (
        <Input
          id={field.id}
          aria-describedby={field.describedBy}
          invalid={field.invalid}
          inputmode="numeric"
          class="max-w-32 tabular-nums"
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          onChange={store}
        />
      )}
    </Field>
  );
}

/** As the server checks them. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

function Fallbacks(props: { fallbacks: AutopilotSettings["fallbacks"]; save: (change: Change) => Promise<boolean> }) {
  const [provider, setProvider] = createSignal("");
  const [model, setModel] = createSignal("");
  const isSame = (a: { provider: string; model: string }, b: { provider: string; model: string }) =>
    a.provider === b.provider && a.model === b.model;
  const entry = () => ({ provider: provider().trim(), model: model().trim() });
  const canAdd = () =>
    NAME.test(entry().provider) &&
    NAME.test(entry().model) &&
    props.fallbacks.length < MAX_FALLBACKS &&
    !props.fallbacks.some((known) => isSame(known, entry()));
  const add = async (event: SubmitEvent) => {
    event.preventDefault();
    const added = entry();
    if (!canAdd()) return;
    const isSaved = await props.save(({ fallbacks }) => ({
      fallbacks: [...fallbacks.filter((known) => !isSame(known, added)), added],
    }));
    if (!isSaved) return;
    setProvider("");
    setModel("");
  };
  return (
    <PanelGroup title="Models for an agent without quota" labeled>
      <p class="mb-3 text-sm text-muted-foreground">
        When a usage limit ends too late, the thread goes on with the first of these that it has not used yet. Only in
        T3 Code, with the names that it uses.
      </p>
      <Show when={props.fallbacks.length > 0} fallback={<Quiet>None, so the coordinator decides.</Quiet>}>
        <ol class="space-y-1">
          <For each={props.fallbacks}>
            {(fallback, index) => (
              <li class="flex min-h-11 items-center gap-3 md:min-h-8">
                <span class="w-5 text-right text-xs text-muted-foreground tabular-nums">{index() + 1}</span>
                <span class="min-w-0 flex-1 text-sm break-all">
                  {fallback.provider} <span class="text-muted-foreground">/</span> {fallback.model}
                </span>
                <IconButton
                  size="sm"
                  label={`Remove ${fallback.provider} / ${fallback.model}`}
                  onClick={() =>
                    void props.save(({ fallbacks }) => ({
                      fallbacks: fallbacks.filter((known) => !isSame(known, fallback)),
                    }))
                  }
                >
                  <IconX class="size-4" aria-hidden="true" />
                </IconButton>
              </li>
            )}
          </For>
        </ol>
      </Show>
      <form class="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => void add(event)}>
        <Input
          aria-label="Provider"
          placeholder="Provider, such as codex"
          autocomplete="off"
          value={provider()}
          onInput={(event) => setProvider(event.currentTarget.value)}
        />
        <Input
          aria-label="Model"
          placeholder="Model"
          autocomplete="off"
          value={model()}
          onInput={(event) => setModel(event.currentTarget.value)}
        />
        <Button type="submit" variant="outline" disabled={!canAdd()}>
          Add
        </Button>
      </form>
    </PanelGroup>
  );
}

function PausedEpics(props: { paused: readonly string[]; save: (change: Change) => Promise<boolean> }) {
  const { epics } = useEpics();
  const open = createMemo(() => epics().filter(({ status }) => status !== "closed" && status !== "failed"));
  return (
    <PanelGroup title="Epics that it helps" labeled>
      <Show when={open().length > 0} fallback={<Quiet>No epic is open.</Quiet>}>
        <ul class="space-y-2">
          <For each={open()}>
            {(epic) => (
              <li>
                <Switch
                  label={epic.title}
                  checked={!props.paused.includes(epic.epic_id)}
                  onChange={(isHelped) =>
                    void props.save(({ paused_epics }) => {
                      const others = paused_epics.filter((id) => id !== epic.epic_id);
                      return { paused_epics: isHelped ? others : [...others, epic.epic_id] };
                    })
                  }
                />
              </li>
            )}
          </For>
        </ul>
      </Show>
    </PanelGroup>
  );
}

const VARIANTS = { claimed: "info", sent: "secondary", failed: "destructive", dry_run: "outline" } as const;

function Log(props: { actions: readonly AutopilotAction[] }) {
  const [isAll, setIsAll] = createSignal(false);
  const all = createReconciledList(() => props.actions, "id");
  const shown = () => (isAll() ? all() : all().slice(0, SHOWN));
  return (
    <PanelGroup title="What it did in the last 30 days" count={props.actions.length} labeled>
      <Show when={all().length > 0} fallback={<Quiet>Nothing yet.</Quiet>}>
        <ul class="divide-y divide-border">
          <For each={shown()}>{(action) => <Entry action={action} />}</For>
        </ul>
        <Show when={all().length > SHOWN}>
          <Button variant="outline" size="sm" class="mt-3" onClick={() => setIsAll(!isAll())}>
            {isAll() ? "Show less" : `Show all ${all().length}`}
          </Button>
        </Show>
      </Show>
    </PanelGroup>
  );
}

function Entry(props: { action: AutopilotAction }) {
  return (
    <li class="py-1">
      <details class="group">
        <summary class="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-1 text-sm focus-visible:outline-2 focus-visible:outline-ring">
          <Badge variant={props.action.kind === "alert" ? "warning" : VARIANTS[props.action.status]}>
            {actionStatus(props.action)}
          </Badge>
          <span class="min-w-0 flex-1 basis-40 font-medium break-words">{actionTitle(props.action)}</span>
          <Moment ts={props.action.created_at} class="text-xs text-muted-foreground tabular-nums" />
        </summary>
        <dl class="grid gap-x-4 gap-y-2 pt-1 pb-3 text-sm sm:grid-cols-[6rem_1fr]">
          <Fact name="Epic">
            <a class="underline underline-offset-2" href={epicPath(props.action.epic_id, "canvas")}>
              {props.action.epic_id}
            </a>
          </Fact>
          <Fact name="Blocker">{props.action.blocker_id}</Fact>
          <Fact name="Step">{props.action.step} of 3</Fact>
          <Fact name="To">{props.action.target}</Fact>
          <Fact name="Reason">{props.action.reason}</Fact>
          <Show when={props.action.error}>{(error) => <Fact name="Error">{error()}</Fact>}</Show>
          <Fact name="Text">
            <span class="whitespace-pre-wrap">{props.action.text}</span>
          </Fact>
        </dl>
      </details>
    </li>
  );
}

const Fact = (props: { name: string; children: JSX.Element }) => (
  <>
    <dt class="text-muted-foreground">{props.name}</dt>
    <dd class="min-w-0 break-words">{props.children}</dd>
  </>
);
