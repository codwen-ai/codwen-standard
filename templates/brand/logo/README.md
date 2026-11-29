# Logo masters — commit them here

This folder holds the **committed vector masters**. Everything else is generated into the gitignored
`dist/`, so a second repository can copy `logo/` + `tokens/` + the motion source + the templates and
have the whole identity without running your generator.

Commit at least:

| File                                           | What it is                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| `mark.mjs` (or the master `.svg`)              | **The one source.** Every asset below derives from it.                          |
| `symbol-{master,small,micro}-{dark,light}.svg` | The symbol per optical cut and theme.                                           |
| `symbol-16-pixel.svg`                          | A hand-placed 16 px cut. A scaled-down master is mush at 16 px.                 |
| `symbol.svg`                                   | The generic web symbol.                                                         |
| `mono/symbol-{black,white}.svg`                | One-colour: engraving, single-ink print, busy photos.                           |
| `wordmark-{dark,light}.svg`                    | The lettering.                                                                  |
| `lockup-{horizontal,stacked}-{dark,light}.svg` | The two lockups (side-by-side, stacked).                                        |
| `construction.svg`                             | The keyline grid with radii and strokes — what a printer or an agency asks for. |

Rules:

- **Never hand-edit a file in this folder.** Edit the source and regenerate.
- **Never scale a small cut up.** Below a placement's minimum you step down the form
  (`brand.json` → `placements.rows`, and the table in `BRAND.md`).
- The one-colour form is `mono/`, never a threshold or a hue-shifted copy of the colour mark.

Then wire the drift gate: a `build.mjs --check` that fails when a committed output is stale, and a
sync step that `--check`s every copy a surface consumes.
