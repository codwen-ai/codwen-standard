# Store listings

One directory per distribution channel, so a submission is reproducible from the repo.

```
store/
  play/            Android (Google Play)
    listing.md     title, short + full description
    release-notes.md
    screenshots/
  app-store/       iOS / macOS
    listing.md
    release-notes.md
  microsoft-store/ Windows
  winget/          winget manifest
  homebrew/        Cask / Formula
  marketplace/     VS Code / browser extension
  npm/             package README + versioning notes
```

## Per channel, record

- **Identifier** - bundle id / package id / product id on that store.
- **Status** - live, in-review, draft, planned, delisted.
- **Privacy disclosure** - where the data-safety / privacy-manifest source lives.
- **Listing source** - the path under `store/<channel>/` that holds the text and screenshots.
- **Reviewer notes** - credentials/tester path if the store needs one (never a real secret in the repo).

## Release checklist (every version)

- [ ] Version bumped in every manifest.
- [ ] `store/<channel>/release-notes.md` updated with the NEW version's notes.
- [ ] Privacy disclosure still matches the binary's SDKs.
- [ ] Artifact signed / notarised.
- [ ] Listing screenshots still reflect the current UI.
