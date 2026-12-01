// The three renderers share one table shape, because a generator that pads its
// own way is how the ledger view came to be refused by a consumer's pre-commit
// hook (2026-12-01). Each case below fails on an unpadded table.
import test from 'node:test';
import assert from 'node:assert/strict';

import { table } from '../src/markdown.mjs';
import { renderMarkdown } from '../src/report.mjs';
import { emitIssues } from '../src/issues.mjs';

test('every cell and the delimiter are padded to the widest cell in the column', () => {
  const lines = table(['a', 'longest'], [['1', 'x'], ['wide cell', 'y']]);
  assert.deepEqual(lines, [
    '| a         | longest |',
    '| --------- | ------- |',
    '| 1         | x       |',
    '| wide cell | y       |',
  ]);
});

test('a one-character column still gets a three-wide delimiter', () => {
  // `|-|` is not a delimiter row: GitHub needs at least three characters.
  assert.equal(table(['a'], [['1']])[1], '| --- |');
});

test('the count of delimiters matches the header, so no cell can be swallowed', () => {
  const lines = table(['facet', 'level', 'severity', 'missing check', 'fix'], [['x', 'core', 'high', 'csp', 'Add one']]);
  const bars = (line) => (line.match(/\|/g) ?? []).length;
  for (const line of lines) assert.equal(bars(line), 6);
});

/** A report with one failing facet, as the report renderer reads it. */
function report() {
  return {
    repo: { slug: 'demo', kind: 'service', profiles: ['core'], surfaces: ['api'] },
    catalogVersion: '1.0.0',
    durationMs: 12,
    facets: [
      {
        id: 'sec',
        title: 'Security',
        level: 'core',
        severity: 'high',
        status: 'fail',
        checks: [
          { id: 'csp', status: 'fail', message: 'Content-Security-Policy missing', fix: 'Add a header' },
          { id: 'ok', status: 'pass' },
        ],
      },
    ],
  };
}

test('the report markdown table is padded, so a formatter leaves it alone', () => {
  const md = renderMarkdown(report());
  assert.match(md, /^\|\s*facet\s+\|\s*level\s+\|\s*severity\s+\|\s*missing check\s+\|\s*fix\s+\|$/m);
  assert.ok(!md.includes('|---|---|---|---|---|'), 'the unpadded delimiter row is what this pins');
});

test('the issue body table is padded too, from the same helper', () => {
  const res = emitIssues(report(), { labels: [] });
  const body = res.created[0].body;
  assert.match(body, /^\|\s*check\s+\|\s*what is missing\s+\|\s*fix\s+\|$/m);
  assert.ok(!body.includes('|---|---|---|'));
  assert.ok(body.includes('Content-Security-Policy missing'));
});
