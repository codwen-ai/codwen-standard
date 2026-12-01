// One implementation of a padded Markdown table.
//
// Three renderers emit tables: the ledger's csv/md views, the conformance
// report and the issue bodies. Each padded or did not pad on its own, and the
// ledger's view was refused by a consuming repo's pre-commit hook because the
// generator wrote it unpadded while the formatter wanted it padded (2026-12-01).
// The padding has to be right for every consumer that ever writes the output to
// a file, so it lives here instead of in three places.
//
// The rule is prettier's: each cell is padded with spaces to the widest cell in
// its column (at least three, so a one-character header still gets `---`), and
// the delimiter row is exactly that wide.
export function table(header, rows) {
  const cells = rows.map((row) => row.map((cell) => String(cell)));
  const width = header.map((h, i) => Math.max(3, h.length, ...cells.map((row) => row[i].length)));
  const pad = (text, size) => text + ' '.repeat(size - text.length);
  const out = [
    `| ${header.map((h, i) => pad(h, width[i])).join(' | ')} |`,
    `| ${width.map((size) => '-'.repeat(size)).join(' | ')} |`,
  ];
  for (const row of cells) out.push(`| ${row.map((cell, i) => pad(cell, width[i])).join(' | ')} |`);
  return out;
}
