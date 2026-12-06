// Plan — turn a census into the two artifacts a reviewer reads before anything is edited:
//   inventory.md — every occurrence, grouped by file and class
//   plan.md      — ordered SLICES (by surface), each with its blast radius, the command that
//                  verifies it, and the store-republication impact to fill in.
// This is the doc `docs/status/2026-12-04-codwen-rename-plan.md` had to be written by hand; here it
// is generated from the same census the apply step uses, so it can never drift from reality.
import { byFile } from './census.mjs';

/** The slice a path belongs to: apps/<x>, packages/<x>, or the top segment. */
export function sliceOf(path) {
  const seg = path.split('/');
  if ((seg[0] === 'apps' || seg[0] === 'packages') && seg.length > 1) return `${seg[0]}/${seg[1]}`;
  return seg[0] || '(root)';
}

function verifyHint(slice) {
  if (slice === 'apps/web' || slice === 'apps/hub' || slice === 'apps/pay') return 'gate:brand + the app typecheck + a live smoke of one page';
  if (slice.startsWith('apps/phone') || slice === 'apps/ios' || slice.startsWith('apps/desktop')) return 'native build smoke (gradle / xcode / tauri) + check-brand';
  if (slice.startsWith('apps/docs')) return 'gate:docs + check-brand';
  if (slice.startsWith('packages/sdk')) return 'SDK regen + check-brand + registry-drift';
  if (slice.startsWith('packages')) return 'package unit tests + check-brand';
  if (slice.startsWith('terraform') || slice === 'deploy' || slice === 'infra') return 'terraform plan (no apply) + check-brand';
  return 'check-brand + check-brand-legacy';
}

const STORE_ROWS = [
  'Google Play (ro.codai.phone, phone/wear/tv): keep the id — republish listing copy + screenshots only.',
  'Apple App Store (iOS bundle id): id immutable in place — republish listing copy only.',
  'Microsoft Store (MSIX identity): keep id — republish listing copy; cancel an in-flight old-brand submission first.',
  'VS Code Marketplace: extension id immutable — displayName is changeable.',
];

export function buildInventoryMd(c) {
  const files = [...byFile(c).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const lines = [
    `# Rename inventory — ${c.manifest.id}`,
    '',
    `Root: \`${c.root}\` · terms: ${c.tokens.map((t) => `\`${t}\``).join(', ')}`,
    '',
    `Totals: display ${c.byClass.display} · ident ${c.byClass.ident} · record ${c.byClass.record} · generated ${c.byClass.generated}`,
    '',
  ];
  for (const [path, n] of files) {
    lines.push(`## ${path}  (display ${n.display} · ident ${n.ident} · record ${n.record} · generated ${n.generated})`, '');
    for (const o of c.occurrences.filter((x) => x.path === path)) {
      lines.push(`- ${o.class} · L${o.line}:${o.col} · ${JSON.stringify(o.text)}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

export function buildPlanMd(c) {
  const slices = new Map();
  for (const o of c.occurrences) {
    const s = sliceOf(o.path);
    if (!slices.has(s)) slices.set(s, { display: [], ident: 0, record: 0, generated: 0 });
    const b = slices.get(s);
    if (o.class === 'display') b.display.push(o);
    else b[o.class]++;
  }
  const ordered = [...slices.entries()].sort((a, b) => b[1].display.length - a[1].display.length || a[0].localeCompare(b[0]));

  const lines = [
    `# Rename plan — ${c.manifest.id}`,
    '',
    `Generated from the census of \`${c.root}\`. Slices are ordered safest/most-display first.`,
    'Each slice is one edit + one verify command; commit a slice at a time.',
    '',
  ];
  let i = 0;
  for (const [slice, b] of ordered) {
    i++;
    const files = new Set(b.display.map((o) => o.path));
    lines.push(
      `## Slice ${i} — \`${slice}\``,
      '',
      `- Display strings to rewrite: **${b.display.length}** across ${files.size} file(s).`,
      `- Frozen in this surface: ident ${b.ident}, record ${b.record}, generated ${b.generated} — do NOT touch.`,
      `- Example: ${b.display.slice(0, 3).map((o) => `\`${o.path}:${o.line}\``).join(', ') || '(none)'}`,
      `- Verify: \`${verifyHint(slice)}\`.`,
      `- Store impact: ${['apps/web', 'apps/hub', 'apps/pay', 'apps/phone-android', 'apps/ios', 'apps/desktop'].includes(slice) || slice.startsWith('apps/') ? 'republication copy only (see below) — id unchanged' : 'none'}.`,
      '',
    );
  }

  const noDisplay = ordered.filter(([, b]) => b.display.length === 0);
  if (noDisplay.length) {
    lines.push('## Frozen surfaces (no display hits — leave alone)', '');
    for (const [slice, b] of noDisplay) {
      lines.push(`- \`${slice}\`: ident ${b.ident}, record ${b.record}, generated ${b.generated}.`);
    }
    lines.push('');
  }

  if ((c.manifest.shims ?? []).length) {
    lines.push('## Compatibility shims (identifiers that must move safely)', '');
    for (const s of c.manifest.shims) {
      lines.push(`- \`${s.kind}\` ${s.from} -> ${s.to}${s.note ? ` — ${s.note}` : ''}`);
    }
    lines.push('');
  }

  lines.push('## Store republication matrix', '', ...STORE_ROWS.map((r) => `- ${r}`), '');
  return `${lines.join('\n')}\n`;
}

export function buildPlan(root, c) {
  return { inventoryMd: buildInventoryMd(c), planMd: buildPlanMd(c) };
}
