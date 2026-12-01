// Rendering: human (terminal), markdown (a PR comment or an agent's summary) and json (everything
// else). Agents read the JSON; humans read the text.
import { table } from './markdown.mjs';

const ICONS = {
  pass: 'PASS',
  fail: 'FAIL',
  info: 'INFO',
  skip: '----',
  waived: 'WAIV',
  suppressed: 'SUPP',
  disabled: 'OFF ',
};

const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

function useColor() {
  return process.stdout.isTTY && !process.env.NO_COLOR;
}
function paint(s, code) {
  return useColor() ? `\u001b[${code}m${s}\u001b[0m` : s;
}
const red = (s) => paint(s, 31);
const green = (s) => paint(s, 32);
const yellow = (s) => paint(s, 33);
const dim = (s) => paint(s, 2);
const bold = (s) => paint(s, 1);

const icon = (status) => {
  switch (status) {
    case 'pass':
      return green(ICONS.pass);
    case 'fail':
      return red(ICONS.fail);
    case 'waived':
      return yellow(ICONS.waived);
    case 'info':
      return yellow(ICONS.info);
    case 'suppressed':
      return dim(ICONS.suppressed);
    default:
      return dim(ICONS[status] ?? '?');
  }
};

export function renderHuman(report, { verbose = false, quiet = false } = {}) {
  const out = [];
  const r = report.repo;
  const head = `${bold('Codwen Standard')} ${dim(`v${report.catalogVersion}`)} - ${r.slug ?? r.root}`;
  out.push(head);
  out.push(
    dim(
      `kind=${r.kind ?? 'unknown'} profiles=[${r.profiles.join(', ')}] surfaces=[${r.surfaces.join(', ')}] ` +
        `${report.durationMs}ms${report.deep ? ' (deep)' : ''}`,
    ),
  );
  for (const e of r.errors ?? []) out.push(red(`  config error: ${e}`));
  if (report.catalogDrift) out.push(yellow(`  catalog drift: project pins ${report.standardRange}, catalog is ${report.catalogVersion}`));
  out.push('');

  const failed = report.facets.filter((f) => f.status === 'fail');
  const other = report.facets.filter((f) => f.status === 'info');
  const passes = report.facets.filter((f) => f.status === 'pass');

  const renderFacet = (f) => {
    const blocking = f.checks.some((c) => c.blocking);
    const tag = f.checks.some((c) => c.status === 'fail') ? red('MISSING') : yellow('note');
    out.push(`${tag} ${bold(f.id)} ${dim(`[${f.level}/${f.severity}${f.enforce !== 'warn' ? `/${f.enforce}` : ''}]`)} - ${f.title}`);
    for (const c of f.checks) {
      if (!verbose && c.status !== 'fail' && c.status !== 'info' && c.status !== 'waived' && c.status !== 'suppressed') continue;
      const code = c.code ? dim(` ${c.code}`) : '';
      out.push(
        `   ${icon(c.status)} ${c.id}${code}${c.blocking ? red(' (blocking)') : ''}${c.baselined ? dim(' [baselined]') : ''}`,
      );
      if (c.status === 'suppressed') out.push(`        ${dim(`suppressed (${c.suppressedBy}): ${c.suppressionReason}`)}`);
      if (c.message && (c.status === 'fail' || c.status === 'info' || c.status === 'waived')) out.push(`        ${c.message}`);
      if (c.fix && (c.status === 'fail' || c.status === 'info')) out.push(`        ${dim('fix:')} ${c.fix}`);
      if (verbose && c.evidence?.length) for (const ev of c.evidence.slice(0, 3)) out.push(`        ${dim(ev)}`);
      if (c.docs) out.push(`        ${dim(c.docs)}`);
    }
    out.push('');
  };

  if (failed.length) {
    out.push(red(bold(`Missing (${failed.length} facet${failed.length > 1 ? 's' : ''})`)));
    out.push('');
    failed.sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9)).forEach(renderFacet);
  }
  if (other.length) {
    out.push(yellow(`Notes (${other.length})`));
    out.push('');
    other.forEach(renderFacet);
  }

  const s = report.summary;
  out.push(
    dim(
      `pass ${s.pass} | fail ${s.fail} | info ${s.info} | waived ${s.waived}` +
        (s.suppressed ? ` | suppressed ${s.suppressed}` : '') +
        (s.invalidSuppressions ? ` | invalid-suppression ${s.invalidSuppressions}` : '') +
        (s.expiredWaivers ? ` | ${s.expiredWaivers} expired waiver(s)` : '') +
        ` | skipped ${s.skip + s.skippedByChange} | not-applicable ${s.notApplicable} | off ${s.disabled}`,
    ),
  );
  out.push(
    s.blocking > 0
      ? red(`[!] ${s.blocking} blocking finding(s) under the current enforcement`)
      : green(`[ok] no blocking findings (${passes.length} facet(s) satisfying, ${failed.length} reported as informational)`),
  );
  if (!report.deep && report.facets.some((f) => f.checks.some((c) => c.status === 'skip' && /deep/.test(c.message ?? '')))) {
    out.push(dim('   deep checks were skipped — re-run with --deep to include scripts and live probes'));
  }
  return out.join('\n');
}

export function renderMarkdown(report) {
  const out = [];
  out.push(`## Codwen Standard — \`${report.repo.slug ?? report.repo.root}\``);
  out.push('');
  out.push(
    `kind **${report.repo.kind ?? 'unknown'}** · profiles ${report.repo.profiles.map((p) => `\`${p}\``).join(', ')} · ` +
      `surfaces ${report.repo.surfaces.map((p) => `\`${p}\``).join(', ')} · catalog \`${report.catalogVersion}\` · ${report.durationMs} ms`,
  );
  out.push('');
  const failed = report.facets.filter((f) => f.status === 'fail');
  if (!failed.length) {
    out.push('✅ No missing facets reported for this profile.');
    return out.join('\n');
  }
  out.push(`### Missing (${failed.length})`);
  out.push('');
  const rows = [];
  for (const f of failed) {
    for (const c of f.checks.filter((c) => c.status === 'fail')) {
      rows.push([
        `\`${f.id}\``,
        f.level,
        f.severity,
        `\`${c.id}\` — ${(c.message ?? '').replace(/\|/g, '\\|')}`,
        (c.fix ?? '').replace(/\|/g, '\\|'),
      ]);
    }
  }
  out.push(...table(['facet', 'level', 'severity', 'missing check', 'fix'], rows));
  return out.join('\n');
}

export function renderJson(report) {
  return JSON.stringify(report, null, 2);
}

/** A compact one-line verdict, for a hook or a VS Code task. */
export function renderVerdict(report) {
  const s = report.summary;
  return `${s.blocking ? 'FAIL' : 'WARN'} codwen-standard v${report.catalogVersion} ${report.repo.slug}: ` +
    `${s.pass} pass / ${s.fail} missing / ${s.info} notes` +
    (s.suppressed ? ` / ${s.suppressed} suppressed` : '') +
    (s.invalidSuppressions ? ` / ${s.invalidSuppressions} invalid-suppression` : '') +
    ` (${report.durationMs} ms)`;
}
