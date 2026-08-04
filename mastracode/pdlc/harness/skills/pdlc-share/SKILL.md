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

Relay the result's `message` field verbatim — it is always PM-language, never add git vocabulary on top of it. **Never read or relay the result's `detail` field, if present, under any circumstances** — it is raw technical error text (stderr, exception messages) kept only for logs, and it carries exactly the git/GitHub vocabulary this flow exists to keep away from the PM. If the PM asks "what does that mean" or "what was the actual error", say only that it didn't go through and offer to try again — never paste or paraphrase `detail`.

On `state: "ok"`, tell the PM it's saved and shared, and that a teammate can join with the link (see "Inviting a teammate" below).

On `state: "needs-you"` whose `message` is exactly `Run: gh auth login`, translate it once, plainly:

> This needs you to sign in first — open a terminal and run `gh auth login`, then ask me to share again.

On `state: "needs-you"` whose `message` is exactly `Run: node .pdlc/pdlc-sync.mjs share-public`, translate it once, plainly (this is the "Going public" remedy — see below):

> Making this public is your call to make, not something I can do for you — open a terminal in this folder and run `node .pdlc/pdlc-sync.mjs share-public`. It'll ask you to type the repo's name to confirm before anything changes.

Any other `needs-you` message is already PM-language — relay it as-is and stop; do not retry automatically.

## Going public

Only if the PM explicitly asks for public (never suggest it): this is structurally not something the agent can do on the PM's behalf — no `kb_share` call, no chat-typed confirmation string, ever makes anything public. Explain that, and hand them the one command:

> Making this public means anyone can see it — nothing outside your team today. That's your call to make, not something I can do for you: open a terminal in this folder and run `node .pdlc/pdlc-sync.mjs share-public`. It'll show you the exact name and ask you to type it yourself before anything changes.

Do not call `kb_share` with `visibility: "public"` to try to make this happen — it always refuses (see "Calling kb_share" above) and exists only to hand back this exact remedy. There is no chat-typed confirmation string that satisfies this step; the PM must run the command themselves, in their own terminal, where the confirmation is typed live.

## Inviting a teammate

Once shared, inviting is a normal `gh` call — `guardGit` denies `gh repo edit|delete|archive|create`, any `--visibility` flag, and any `gh api repos/...` call that carries a visibility/private field or a mutating method other than this exact collaborators `PUT`, but it leaves this specific invite call open:

```
gh api repos/<owner>/<repo-name>/collaborators/<their-github-username> -X PUT
```

Then hand the PM the join line for their teammate to run themselves (never something the PM runs — this is for the teammate's own machine):

> Send them this: `pdlc join <the repo's URL>`

Get `<the repo's URL>` from `kb_share`'s own `repoUrl` result field — never construct or guess it.

## Guardrails

- `kb_share`'s mechanics are the only mechanical step here — never shell out to `git`/`gh repo create`/anything that mutates the remote yourself; that is exactly what `guardGit` exists to deny, and what `kb_share` exists to do instead.
- Never promise a specific timing beyond what the chosen cadence already says.
- Never call `kb_share` with `visibility: "public"` expecting it to make anything public — it always refuses; the only path to public is the PM running `node .pdlc/pdlc-sync.mjs share-public` themselves.
- If the PM pushes back or seems unsure, default back to the private, non-public path rather than improvising.
