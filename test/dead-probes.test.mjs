// Guards for the dead-probe audit: it exists to catch a `file-exists` check that no repository can ever
// satisfy, which is the class that made `data.migrations#migration-journal` fail forever (see the header
// of src/dead-probes.mjs). A test of the audit that could pass while the audit reported nothing would be
// worthless, so every assertion here is paired with the opposite case.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  auditDeadProbes,
  fileExistsChecks,
  renderDeadProbes,
} from "../src/dead-probes.mjs";

const roots = [];
function mkroot(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
function write(root, rel, content = "") {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}
test.after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

const isDead = (report, facet, id) =>
  report.dead.some((d) => d.facet === facet && d.id === id);

test("a check that no repository can satisfy is DEAD, and one repository with the artefact clears it", async () => {
  const bare = mkroot("codwen-probe-bare-");
  write(bare, "package.json", "{}\n");

  const withJournal = mkroot("codwen-probe-journal-");
  write(withJournal, "package.json", "{}\n");
  write(
    withJournal,
    "packages/db/drizzle/meta/_journal.json",
    '{ "entries": [] }\n',
  );

  const alone = await auditDeadProbes({ roots: [bare] });
  assert.ok(
    isDead(alone, "data.migrations", "migration-journal"),
    "with no journal anywhere, migration-journal must be reported DEAD",
  );
  assert.equal(alone.repositories.length, 1);

  // The same check must NOT be DEAD once one root carries the artefact — this is what proves the audit
  // is measuring the repositories and not just printing a fixed list.
  const together = await auditDeadProbes({ roots: [bare, withJournal] });
  assert.ok(
    !isDead(together, "data.migrations", "migration-journal"),
    "one root with the journal must clear the DEAD verdict",
  );
  assert.equal(together.repositories.length, 2);
  const entry = together.partial.find(
    (p) => p.facet === "data.migrations" && p.id === "migration-journal",
  );
  assert.ok(entry, "it should still be PARTIAL: not every pattern matched");
  // `mkdtemp` appends a random suffix, so match the prefix and the count rather than the exact name.
  assert.equal(entry.matched.length, 1, "exactly one root has the journal");
  assert.match(
    entry.matched[0],
    /^codwen-probe-journal-/,
    "the root reported as matched must be the one that has it",
  );
});

test("a bare root is DEAD for a check that prescribes an exact path, and the artefact clears it", async () => {
  // `release.provenance#provenance-script` is a single literal path. Measured on the fleet 2026-11-30:
  // it matched 0/17 because nobody has adopted the scaffolded script yet — a CORRECT negative, and the
  // audit must be able to show that side too, not only "something is dead".
  const bare = mkroot("codwen-probe-prov-bare-");
  write(bare, "package.json", "{}\n");
  assert.ok(
    isDead(
      await auditDeadProbes({ roots: [bare] }),
      "release.provenance",
      "provenance-script",
    ),
  );

  const adopted = mkroot("codwen-probe-prov-");
  write(adopted, "package.json", "{}\n");
  write(adopted, "scripts/verify-provenance.mjs", "export {};\n");
  const report = await auditDeadProbes({ roots: [bare, adopted] });
  assert.ok(
    !isDead(report, "release.provenance", "provenance-script"),
    "adopting the script must clear it",
  );
});

test("the rendered report names the DEAD check and refuses to call widening a fix", () => {
  const report = {
    repositories: ["a", "b"],
    checks: 1,
    dead: [
      { facet: "x.y", id: "z", patterns: ["p"], matched: [], matchedCount: 0 },
    ],
    partial: [],
  };
  const text = renderDeadProbes(report);
  assert.match(
    text,
    /DEAD\s+x\.y#z/,
    "the facet and id must be named, or nobody can act on it",
  );
  assert.match(text, /matched 0\/2/, "the denominator is the evidence");
  assert.match(
    text,
    /do NOT widen a check/,
    "the report must say what widening would mean",
  );
});

test("fileExistsChecks only returns checks it can actually judge", () => {
  const checks = fileExistsChecks();
  assert.ok(
    checks.length > 50,
    `the catalog should carry many file-exists checks, saw ${checks.length}`,
  );
  for (const check of checks) {
    assert.ok(
      Array.isArray(check.patterns) && check.patterns.length > 0,
      `${check.facet}#${check.id} has no patterns`,
    );
    assert.ok(typeof check.id === "string" && typeof check.facet === "string");
  }
});
