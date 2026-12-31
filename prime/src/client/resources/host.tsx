import { createSystemTelemetry, type SystemTelemetryController } from "@pelen/kit/ui";
import {
  type Accessor,
  createContext,
  createSignal,
  onCleanup,
  type ParentProps,
  useContext,
} from "solid-js";
import { formatClock } from "../inspector/format.ts";
import { type HostStatus, hostClient } from "./host-stream.ts";

export interface HostTelemetry {
  telemetry: SystemTelemetryController;
  status: Accessor<HostStatus>;
  /** Says from when the latest reading is. `undefined` when it is from now, or when there is none. */
  lastReading: Accessor<string | undefined>;
}

const HostContext = createContext<HostTelemetry>();

/**
 * Follows the hardware of the host, once for the header and every page. A hidden tab lets go of its
 * connection, because a browser opens only six to one host over HTTP/1.1, and every tab already holds
 * one for the epics.
 */
export function HostProvider(props: ParentProps) {
  const [status, setStatus] = createSignal<HostStatus>("connecting");
  const telemetry = createSystemTelemetry({
    client: hostClient({ onStatus: setStatus }),
    paused: document.hidden,
  });
  const follow = () => {
    // Until the next reading arrives, the last one is as old as the pause.
    setStatus("connecting");
    telemetry.setPaused(document.hidden);
  };
  document.addEventListener("visibilitychange", follow);
  onCleanup(() => document.removeEventListener("visibilitychange", follow));

  const lastReading = () => {
    const last = status() === "live" ? undefined : telemetry.snapshot();
    return last && `Last reading at ${formatClock(new Date(last.timestamp).toISOString())}`;
  };
  return (
    <HostContext.Provider value={{ telemetry, status, lastReading }}>
      {props.children}
    </HostContext.Provider>
  );
}

export function useHost(): HostTelemetry {
  const host = useContext(HostContext);
  if (!host) throw new Error("useHost needs a HostProvider");
  return host;
}
