#!/usr/bin/env node
// The `codwen` launcher. All logic lives in ../src/cli.mjs so this file stays a one-liner.
import { main } from '../src/cli.mjs';

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`codwen: ${err?.stack ?? err}\n`);
  process.exit(2);
});
