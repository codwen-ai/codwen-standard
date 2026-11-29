# User workflows

One file per journey the user actually walks. Keep each to a screen of text plus a diagram.

## What a workflow file answers

1. **Goal** - what the person is trying to do, in their words.
2. **Entry** - how they arrive (a link, a list, a notification).
3. **Steps** - the ordered states, each naming the screen and the decision.
4. **Failure paths** - no network, no permission, empty data, expired session.
5. **Done** - what "finished" looks like and where they land.
6. **Diagram** - a Mermaid flowchart (diffable text, never a screenshot).

## Template

````markdown
# <Journey name>

Goal: <one sentence>.

## Steps

```mermaid
flowchart LR
  A[Entry] --> B{Auth?}
  B -- yes --> C[Dashboard]
  B -- no --> D[Sign in]
  D --> C
  C --> E[Create]
  E --> F{Valid?}
  F -- no --> E
  F -- yes --> G[Done]
```

## Failure paths

- No network: <what the person sees and can do>
- No permission: <message + route back>
- Empty data: <the designed empty state>

## Done

<where the person lands and what they see>
````

List the journeys here as you add them.
