# Product suite

The apps that form one product family, and what they share.

## The apps

| App | What it does | Surface(s) | Who it is for |
| --- | ------------ | ---------- | ------------- |
|     |              |            |               |

## What the suite shares

- **Identity:** one account across the apps? (SSO / session exchange / separate logins + why)
- **Entitlements:** one plan covers the suite, or each app bills separately? Where is it read?
- **Navigation:** a product switcher, or intentionally separate surfaces?
- **Component layer:** one shared UI package? (name it)

## A user's path

A user who signs in to app A - what are they signed in to? Where do they go next? Draw it:

```mermaid
flowchart LR
  A[App A] -->|same session| B[App B]
  A --> C[App C]
```

## What is deliberately NOT shared

State the boundaries: data that must not mix between products, and why.
