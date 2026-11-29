// Behaviour tests for `codwen perf`: the static hook facts, the timing collectors and the ratchet.
// The point of the tool is that a gate time regression is VISIBLE rather than felt, so the tests pin
// the parsing and the tolerance verdict, not the formatting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  collectHookFacts,
  collectTimings,
  runPerf,
  mergePerfBaseline,
  writePerfBaseline,
  renderPerf,
  DEFAULT_TOLERANCE_PCT,
} from '../src/perf.mjs';

/** Build a throwaway repo directory, run the body, always clean up. */
function withRepo(build, run) {
  const dir = mkdtempSync(join(tmpdir(), 'codwen-perf-'));
  try {
    build(dir);
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('hook facts: a husky + lint-staged repo is "staged" but not "parallel"', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.husky'), { recursive: true });
      writeFileSync(join(dir, '.husky', 'pre-commit'), 'npx lint-staged\n', 'utf8');
    },
    (dir) => {
      const facts = collectHookFacts(dir);
      assert.equal(facts.staged, true);
      assert.equal(facts.parallel, false);
    },
  );
});

test('hook facts: lefthook with parallel and staged_files is both', () => {
  withRepo(
    (dir) => {
      writeFileSync(join(dir, 'lefthook.yml'), 'pre-commit:\n  parallel: true\n  commands:\n    fmt:\n      run: prettier {staged_files}\n', 'utf8');
    },
    (dir) => {
      const facts = collectHookFacts(dir);
      assert.equal(facts.staged, true);
      assert.equal(facts.parallel, true);
      assert.ok(facts.files.some((f) => f.path === 'lefthook.yml'));
    },
  );
});

test('hook facts: lint-staged inside package.json counts as staged', () => {
  withRepo(
    (dir) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ 'lint-staged': { '*.ts': 'eslint' } }), 'utf8'),
    (dir) => {
      const facts = collectHookFacts(dir);
      assert.equal(facts.staged, true);
      assert.ok(facts.files.some((f) => f.path === 'package.json#lint-staged'));
    },
  );
});

test('timings: a markdown table and a gate log are both parsed, slowest wins per name', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'performance.md'), '| gate | seconds |\n|---|---|\n| gate:knip | 178.0s |\n| gate:i18n | 46.1s |\n', 'utf8');
      mkdirSync(join(dir, '.copilot-tmp', 'build-logs'), { recursive: true });
      writeFileSync(
        join(dir, '.copilot-tmp', 'build-logs', '20260101-gate-platform.log'),
        'gate-run: "gate:knip" took 150.00s — above the soft warning 20s (own verdict: pass)\ngate-run: total wall 222.87s (sum of member time 953.24s, concurrency 8)\n',
        'utf8',
      );
    },
    (dir) => {
      const { timings, evidence } = collectTimings(dir, {});
      const knip = timings.find((t) => t.name === 'gate:knip');
      assert.equal(knip.seconds, 178, 'the worst run of a gate is the one kept');
      assert.ok(evidence.some((e) => e.includes('performance.md')));
      assert.ok(timings.some((t) => t.name === 'gate-run:total-wall' && t.seconds === 222.87));
    },
  );
});

test('a regression is flagged only above the tolerance, never below', () => {
  const project = { standard: { perf: { tolerancePct: 25, baseline: { 'gate:knip': 100 } } } };
  withRepo(
    (dir) => {
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'performance.md'), '| gate | seconds |\n|---|---|\n| gate:knip | 120.0s |\n| gate:other | 100.0s |\n', 'utf8');
    },
    (dir) => {
      const report = runPerf({ root: dir, project });
      const knip = report.gates.find((g) => g.name === 'gate:knip');
      assert.equal(knip.growthPct, 20);
      assert.equal(knip.regression, false, 'a 20% growth under a 25% tolerance is not a regression');

      project.standard.perf.baseline['gate:knip'] = 90; // now 120 vs 90 = +33%
      const second = runPerf({ root: dir, project });
      assert.equal(second.gates.find((g) => g.name === 'gate:knip').regression, true);
      assert.deepEqual(second.regressions, ['gate:knip']);
    },
  );
});

test('a gate with no baseline is never a regression', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'performance.md'), '| gate | seconds |\n|---|---|\n| gate:new | 999.0s |\n', 'utf8');
    },
    (dir) => {
      const report = runPerf({ root: dir, project: {} });
      assert.equal(report.gates[0].baseline, null);
      assert.equal(report.gates[0].regression, false);
      assert.equal(report.tolerancePct, DEFAULT_TOLERANCE_PCT);
    },
  );
});

test('mergePerfBaseline records every timing and writePerfBaseline honours dryRun', () => {
  withRepo(
    (dir) => {
      const standard = { standard: '^1.3.0', perf: { baseline: { old: 5 } } };
      const next = mergePerfBaseline(standard, [{ name: 'gate:knip', seconds: 178.006 }]);
      assert.equal(next.perf.baseline['gate:knip'], 178.01, 'rounded to 2 decimals');
      assert.equal(next.perf.baseline.old, 5, 'the old entry survives');

      const path = join(dir, 'codwen.standard.json');
      writePerfBaseline(path, next, { dryRun: true });
      assert.equal(existsSync(path), false, 'dryRun must not write');
      writePerfBaseline(path, next, { dryRun: false });
      assert.match(readFileSync(path, 'utf8'), /"gate:knip": 178.01/);
    },
    () => {},
  );
});

test('renderPerf is ASCII-only and marks a regression', () => {
  const text = renderPerf({
    hooks: { files: [{ path: 'lefthook.yml', staged: true, parallel: true }], staged: true, parallel: true },
    gates: [{ name: 'gate:knip', seconds: 178, baseline: 100, growthPct: 78, regression: true, source: 'docs/performance.md' }],
    regressions: ['gate:knip'],
    tolerancePct: 25,
  });
  // eslint-disable-next-line no-control-regex
  assert.equal(/[^\x00-\x7f]/.test(text), false, 'human output must be ASCII');
  assert.match(text, /REGRESSION/);
  assert.match(text, /1 gate\(s\) grew past 25%/);
});
