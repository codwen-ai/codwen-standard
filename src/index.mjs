// Public API. Everything a program (an MCP server, a custom reporter, a test) needs.
export { loadCatalog, validateCatalog, resolveProfile, API_VERSION, PACKAGE_ROOT, CATALOG_DIR } from './catalog.mjs';
export { loadProject, deriveSurfaces, deriveProfiles, STANDARD_FILENAME, PROJECT_FILENAME, PLATFORM_FILENAME } from './manifest.mjs';
export { createGlobber, globToRegExp, normalise, ALWAYS_IGNORE } from './glob.mjs';
export { runCheck } from './checks.mjs';
export { runStandard, satisfies } from './run.mjs';
export { renderHuman, renderJson, renderMarkdown, renderVerdict } from './report.mjs';
export { mergeBaseline, tightenBaseline, newFailures, resolvedFailures, writeBaseline } from './ratchet.mjs';
export { runPerf, collectHookFacts, collectTimings, mergePerfBaseline, writePerfBaseline, renderPerf, DEFAULT_TOLERANCE_PCT } from './perf.mjs';
export { hookSurfaces, configuredHooksPath, gitDirOf, STAGED_RE, PARALLEL_RE } from './hooks.mjs';
