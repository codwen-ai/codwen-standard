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
const isDeadText = (report, facet, id) =>
  (report.deadText ?? []).some((d) => d.facet === facet && d.id === id);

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

  // One root is deliberate here — the claim is about THIS tree — so the floor is lowered explicitly,
  // which by design is the only way to ask the one-tree question.
  const alone = await auditDeadProbes({ roots: [bare], minRoots: 1 });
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
      await auditDeadProbes({ roots: [bare], minRoots: 1 }),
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

test("the audit refuses a single root by default, and says how to mean it", async () => {
  const bare = mkroot("codwen-probe-refuse-");
  write(bare, "package.json", "{}\n");

  const refused = await auditDeadProbes({ roots: [bare] });
  assert.equal(
    refused.refused,
    "too-few-roots",
    "one root cannot tell 'dead everywhere' from 'absent here', so it must refuse",
  );
  assert.equal(refused.provided, 1);
  assert.ok(refused.minRoots >= 2, "the floor must be at least two roots");
  assert.equal(refused.dead, undefined, "a refusal carries no verdict at all");
  const text = renderDeadProbes(refused);
  assert.match(text, /REFUSED\s+too-few-roots/, "the refusal must be visible");
  assert.match(text, /--min-roots 1/, "and must name the deliberate way past it");

  // A default is not a wall: lowering it produces the one-tree answer, with a real verdict.
  const allowed = await auditDeadProbes({ roots: [bare], minRoots: 1 });
  assert.equal(allowed.refused, undefined);
  assert.ok(Array.isArray(allowed.dead), "the one-tree answer is still a report");
});

test("a text-match regex that matches nothing anywhere is DEAD-TEXT, a live one is not", async () => {
  const a = mkroot("codwen-probe-text-a-");
  const b = mkroot("codwen-probe-text-b-");
  write(a, "note.txt", "hello world\n");
  write(b, "note.txt", "hello again\n");
  const catalogs = (pattern) => ({
    facets: [
      {
        id: "fx",
        checks: [
          { id: "re", type: "text-match", pattern, globs: ["**/*.txt"] },
        ],
      },
    ],
  });

  const dead = await auditDeadProbes({
    roots: [a, b],
    catalog: catalogs("NEVER_THIS_[0-9]{4}"),
  });
  assert.ok(
    isDeadText(dead, "fx", "re"),
    "a regex that compiles and matches nothing must be reported",
  );
  assert.equal(dead.textChecks, 1, "the count must cover the text half too");

  // The control for the control: the same harness, a pattern that DOES occur, must stay silent — a test
  // that reported every text-match check would pass the assertion above and mean nothing.
  const live = await auditDeadProbes({
    roots: [a, b],
    catalog: catalogs("hello"),
  });
  assert.ok(!isDeadText(live, "fx", "re"), "a regex that matches must not be called dead");
});

test("a silent `none` check is UNPROVEN, never DEAD: absence is what that mode is for", async () => {
  const a = mkroot("codwen-probe-none-a-");
  const b = mkroot("codwen-probe-none-b-");
  write(a, "note.txt", "clean\n");
  write(b, "note.txt", "clean\n");
  const catalog = {
    facets: [
      {
        id: "fx",
        checks: [
          {
            id: "none-re",
            type: "text-match",
            pattern: "SECRET_[A-Z]+",
            mode: "none",
            globs: ["**/*.txt"],
          },
        ],
      },
    ],
  };
  const report = await auditDeadProbes({ roots: [a, b], catalog });
  assert.ok(
    !isDeadText(report, "fx", "none-re"),
    "a guard that stays silent is not a broken guard",
  );
  const entry = (report.inconclusiveText ?? []).find((e) => e.id === "none-re");
  assert.ok(entry, "it must still be reported, as unproven");
  assert.equal(entry.unproven, "silent none-check");
  assert.match(
    renderDeadProbes(report),
    /UNPROVEN\s+fx#none-re/,
    "and it renders under its own heading, not the dead one",
  );
});
