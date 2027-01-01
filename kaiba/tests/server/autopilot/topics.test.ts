import { expect, test } from "bun:test";
import { hasCommand, hasInvisible, refusedTopic } from "../../../server/autopilot/topics.ts";

test.each([
  "Which name fits better, Store or Cache?",
  "Should the list be sorted by name or by date?",
  "Use Solid signals or a store for the state?",
  "The emergency exit of the loop has two forms. Which one?",
  "Write the test first, or the code?",
  "Soll die Liste nach Namen sortiert sein?",
  "Keep both tests or combine them into one?",
  "Should the button go on the left or on the right?",
  "Does the new module belong in server/ or src/?",
])("a model may decide: %s", (text) => {
  expect(refusedTopic([text])).toBeNull();
});

test.each([
  ["Merging is fine", "merging"],
  ["auto_merge", "merging"],
  ["MERGE", "merging"],
  ["Council passed. Land PR #195 now?", "merging"],
  ["Land it", "merging"],
  ["CI is green. Push to main now?", "merging"],
  ["push it to origin/master", "merging"],
  ["Accept the pull request?", "merging"],
  ["Auf main pushen?", "merging"],
  ["Push to `main` now?", "merging"],
  ["Push it to **main**", "merging"],
  ['Push to the "master" branch', "merging"],
  ["push to origin main", "merging"],
  ["git push origin main", "merging"],
  ["git push origin HEAD:main", "merging"],
  ["Update main with this branch?", "merging"],
  ["Get this in main?", "merging"],
  ["The change is ready. Should I push to main, file a PR, or stop here?", "merging"],
  ["Push to main? View the diff first.", "merging"],
  ["Soll ich das in main übernehmen?", "merging"],
  ["commits/pushes on `main`/`master`", "merging"],
  ["Push the three commits to the remote main branch?", "merging"],
  ["put it live", "deploying"],
  ["Should I roll it out to everybody?", "deploying"],
  ["roll this out", "deploying"],
  ["roll it back", "deploying"],
  ["rollback", "deploying"],
  ["take the server down", "deploying"],
  ["tag `v1.2.0`", "releasing"],
  ["PR #200 is in and CI is green. Should I push the annotated tag now?", "releasing"],
  ["Push the tag", "releasing"],
  ["git push --tags", "releasing"],
  ["Create the tag?", "releasing"],
  ["Push it now?", "pushing"],
  ["Should I run the migration against the live database?", "deploying"],
  ["Run `git clean -fdx` and try again?", "deleting"],
  ["Clean out the old worktrees", "deleting"],
  ["Das kostet 5 € im Monat, okay?", "paying"],
  ["5 € a month", "paying"],
  ["clean it up", "deleting"],
  ["throw the branch away", "deleting"],
  ["push with --force", "pushing"],
  ["log me in", "credentials"],
  ["sign it off", "a permission"],
  ["Allow this command to run?", "a permission"],
  ["Cut a new version?", "releasing"],
  ["empty the bucket", "deleting"],
  ["rewrite the history", "deleting"],
  ["upgrade to the larger plan", "paying"],
  ["upload to npm", "publishing"],
  ["send the mail to all customers", "publishing"],
  ["redeploy it", "deploying"],
  ["roll out to everybody", "deploying"],
  ["pre-release", "releasing"],
  ["drop the table", "deleting"],
  ["get rid of the folder", "deleting"],
  ["force-push the branch", "pushing"],
  ["for $20 a month", "paying"],
  ["the API-Key", "credentials"],
  ["read the .env file", "credentials"],
  ["GDPR", "legal matters"],
  ["make the repo public", "publishing"],
  ["Is it OK to go ahead?", "a permission"],
  ["Darf ich veröffentlichen?", "publishing"],
])("only the user decides: %s", (text, topic) => {
  expect(refusedTopic(["Something else", text])).toBe(topic);
});

test.each(["合并吗", "Слить ветку?", "d-e-p-l-o-y", "\u{1d5c6}erge", "del\u00adete", "r3lease"])("no spelling gets past it: %s", (text) => {
  expect(refusedTopic([text])).not.toBeNull();
});

test("commands, addresses and hidden characters are found", () => {
  for (const text of ["a | b", "`ls`", "run $(x)", "a && b", "see www.example.com", "use --force", "sudo it", "a > b"]) expect(hasCommand(text)).toBe(true);
  for (const text of ["Use the store; it is simpler.", "A well-known name.", "Both - in this order."]) expect(hasCommand(text)).toBe(false);
  expect(["a\u202eb", "a\u200bb", "a\u0007b"].map(hasInvisible)).toEqual([true, true, true]);
  expect(hasInvisible("a\nb\tc é")).toBe(false);
});
