# Fonts

The type the brand is set in, the licence it ships under, and the rule that keeps a
surface from vendoring its own copy.

## The contract

| Role             | Family      | Weights                        | Licence     | Token              |
| ---------------- | ----------- | ------------------------------ | ----------- | ------------------ |
| UI / wordmark    | Manrope     | 450 body, 650 heading/wordmark | SIL OFL 1.1 | `font-family.ui`   |
| Code / monospace | Commit Mono | 400, 500                       | SIL OFL 1.1 | `font-family.code` |

A font is not part of the brand unless its **licence file is committed here**, next to
this README. A surface vendors the font binary in whatever form its platform needs
(`.ttf`/`.otf`, `woff2`, an Android `res/font/`, an iOS asset catalog), and syncs the
licence from this directory — never from a download.

## Rules

1. **One master per licence.** `OFL-Manrope.txt` and `OFL-CommitMono.txt` here are the
   only copies that count. Every surface copy is generated from them by the same
   sync script that copies the icons, so a licence cannot drift from the font it covers.
2. **Never remove a copyright line or a reserved-font-name clause.** OFL permits
   bundling and subsetting; it does not permit relicensing the font or shipping it under
   a different name.
3. **A subsetter must carry the licence.** If a build produces a subset (`pyftsubset`,
   a Google Fonts download, an Android `font/` XML), that artifact ships with this
   licence too — a subset is a modified version, not a new one.
4. **Fallbacks are not optional.** `font-family.ui` must always end in a generic family
   (`sans-serif` / `monospace`), because a licence is not a guarantee that the font
   reached the device.
5. **A new family needs a row here and a licence file, before the first commit that
   uses it.** Adding a family to a token file without one is the drift this directory
   exists to prevent.

## Where a surface's copy lives

| Surface                     | Font binary                        | Licence copy                          |
| --------------------------- | ---------------------------------- | ------------------------------------- |
| Desktop (Tauri)             | `apps/desktop/src/assets/fonts/`   | same directory                        |
| iOS                         | `apps/ios/<App>/Resources/Fonts/`  | same directory                        |
| Android (app / Wear / TV)   | `app/src/main/res/font/`           | `app/src/main/assets/licenses/fonts/` |
| Web                         | self-hosted `woff2` beside the app | `public/licenses/fonts/`              |
| Renders (Satori, OG images) | read the family by name            | this directory                        |

The table is the list the sync script must cover. A new surface adds a row **and** the
sync entry in the same change, or the licence is unverified from day one.
