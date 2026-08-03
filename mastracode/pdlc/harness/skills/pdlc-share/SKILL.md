---
name: pdlc-share
description: Recognize and respond to "back it up", inviting a teammate, or any other syncing/sharing intent. Runs the guided share flow — the one honest consent moment, then kb_share — and hands the PM the join line to send a teammate.
---

# pdlc-share

Sharing turns everything here into a backed-up copy your team can join. It is a **guided, later** flow — never part of first run, never attempted mid-task without the PM asking for it. Speak only in *saved / shared / needs-you* vocabulary throughout — never git, GitHub, repository, push, or remote.

## Recognize the intent

Any of: "back it up", "sync this", "invite <name>", "share this with my team", "where does this live" (when asked in a security/backup sense).

## From a product mount

`kb_share` only works from the all-products session (root mount) — sharing is stream-scope. If this session is mounted inside a single product:

> Sharing needs the all-products session — switch to it (the ⌂ entry in the switcher, or `pdlc --mount .`) and ask again from there.

Do not call `kb_share` from here — it refuses anyway, but the PM shouldn't wait for that round trip when the answer is already known.

## The consent moment

Before calling `kb_share`, walk the PM through exactly one choice — private is always the default, and nothing becomes visible outside the team without a separate, deliberate step:

> This will save a backed-up copy of everything here that your team can join. It stays private by default — nothing outside your team can see it unless you say otherwise later.
>
> - **[Share automatically]** — future changes save and share on their own, as they happen.
> - **[Let me review before sharing]** — changes save here first; you share what's ready at the end of each session.

Map the PM's pick to `kb_share`'s `cadence` input: "Share automatically" → leave `cadence` unset (keeps the shipped default). "Let me review" → `cadence: "session-end"`.

**Never offer or attempt public in this step.** Public is a separate, harder request the PM has to bring up themselves (see below) — do not present it as an option here.

## Calling kb_share

```
kb_share {
  cadence: "session-end"   // only when the PM picked "let me review"; omit otherwise
}
```

Relay the result verbatim in the tool's own PM-language `message` — never add git vocabulary on top of it. On `state: "ok"`, tell the PM it's saved and shared, and that a teammate can join with the link (see "Inviting a teammate" below). On `state: "needs-you"` whose message is exactly `Run: gh auth login`, translate it once, plainly:

> This needs you to sign in first — open a terminal and run `gh auth login`, then ask me to share again.

Any other `needs-you` message is already PM-language — relay it as-is and stop; do not retry automatically.

## Going public

Only if the PM explicitly asks for public (never suggest it): tell them the exact name it will be created under (ask `kb_share` was going to use, i.e. their own GitHub login + the value stream's folder name, or ask them first if unsure), then require them to **type that exact name themselves** in chat — this is the one honest consent moment, and it is not satisfied by the PM saying "yes" or "sure, do it":

> Making this public means anyone can see it — nothing outside your team today. If you're sure, type the exact name **"<owner>/<repo-name>"** to confirm.

Only when the PM's own message contains that exact string, call:

```
kb_share {
  visibility: "public",
  confirmedRepoName: "<owner>/<repo-name>"   // exactly what the PM typed — never paraphrase, complete, or guess it
}
```

If what they typed doesn't match, or they never type it, do not call `kb_share` with `visibility: "public"` at all — repeat the ask, or fall back to sharing privately if they'd rather.

## Inviting a teammate

Once shared, inviting is a normal `gh` call — `guardGit` only denies mutating `git`, never `gh`:

```
gh api repos/<owner>/<repo-name>/collaborators/<their-github-username> -X PUT
```

Then hand the PM the join line for their teammate to run themselves (never something the PM runs — this is for the teammate's own machine):

> Send them this: `pdlc join <the repo's URL>`

Get `<the repo's URL>` from `kb_share`'s own `repoUrl` result field — never construct or guess it.

## Guardrails

- `kb_share`'s mechanics are the only mechanical step here — never shell out to `git`/`gh repo create`/anything that mutates the remote yourself; that is exactly what `guardGit` exists to deny, and what `kb_share` exists to do instead.
- Never promise a specific timing beyond what the chosen cadence already says.
- Never call `kb_share` with `visibility: "public"` unless the PM's own message contains their typed confirmation string verbatim — inferring or completing it defeats the whole point of the consent moment.
- If the PM pushes back or seems unsure, default back to the private, non-public path rather than improvising.
