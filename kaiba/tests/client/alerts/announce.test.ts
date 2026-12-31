import { describe, expect, test } from "bun:test";
import type { Alert } from "../../../src/client/alerts/alerts.ts";
import {
  announcement,
  type Heard,
  hear,
  NOTHING_HEARD,
} from "../../../src/client/alerts/announce.ts";

function alert(title: string): Alert {
  return {
    id: title,
    source: "host",
    severity: "critical",
    title,
    detail: "Detail",
    signature: "sig",
  };
}

test("nothing new announces nothing", () => {
  expect(announcement([])).toBe("");
});

test("one new alert announces its title", () => {
  expect(announcement([alert("Temp disk is 91% full")])).toBe(
    "New alert: Temp disk is 91% full",
  );
});

test("several new alerts announce their count and titles", () => {
  expect(announcement([alert("Postgres is down"), alert("Quota is spent")])).toBe(
    "2 new alerts: Postgres is down; Quota is spent",
  );
  expect(announcement([alert("A"), alert("B"), alert("C")])).toBe("3 new alerts: A; B; C");
});

describe("what is new", () => {
  const all = () => true;
  const both = ["epic", "host"] as const;
  const titles = (alerts: readonly Alert[]) => alerts.map(({ title }) => title);
  const after = (...present: Alert[]): Heard => hear(NOTHING_HEARD, present, both, all).heard;

  test("the first alerts of a source are not", () => {
    const epic = hear(NOTHING_HEARD, [], ["epic"], all);
    expect(epic.fresh).toEqual([]);
    // The host answers later than the epic.
    const host = hear(epic.heard, [alert("Postgres is down")], both, all);
    expect(host.fresh).toEqual([]);
    expect(titles(hear(host.heard, [alert("Quota is spent")], both, all).fresh)).toEqual([
      "Quota is spent",
    ]);
  });

  test("an alert that stays is not, and one that changed is", () => {
    const heard = after(alert("A"));
    expect(hear(heard, [alert("A")], both, all).fresh).toEqual([]);
    const worse = { ...alert("A"), signature: "worse" };
    expect(titles(hear(heard, [worse], both, all).fresh)).toEqual(["A"]);
  });

  test("an alert that came back is", () => {
    const gone = hear(after(alert("A")), [], both, all);
    expect(gone.isAnyGone).toBe(true);
    expect(titles(hear(gone.heard, [alert("A")], both, all).fresh)).toEqual(["A"]);
  });

  test("an alert that was unknown for a moment is not", () => {
    const unknown = hear(after(alert("A")), [], both, () => false);
    expect(unknown.isAnyGone).toBe(false);
    expect(hear(unknown.heard, [alert("A")], both, all).fresh).toEqual([]);
  });
});
