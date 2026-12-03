# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. It is for contributors: Claude Code does not load it for people who install the plugin.

## What this repo is

The `strata-mod` plugin: a Claude Code hooks module (TypeScript the engine runs directly) that shows StrataSpace documents in the terminal. There is no build step and no package manager.

- `hooks/register.tsx` (named by `hooks/hooks.json`): the module. A document pane on `read_document` (`hooks/markdown.ts` cuts sections, folds html embeds, makes the blocks the cursor walks), a band above the prompt with revision polling over `find` info, the explorer and review queue, `@strata:` mentions, and the live tier over `strata doc watch` (`hooks/watch.ts` parses its JSON lines).
- `hooks/pane.ts`: the pure side (views, budgets, selections, anchors). `hooks/strata.ts`: reading the MCP server's answers.
- `types/index.d.ts`: the `$.state` contract, named by `plugin.json` `types`. `userConfig` in `plugin.json` declares the options.
- `.claude-plugin/plugin.json`: the manifest: state contract and user options.
- `.mcp.json`: the StrataSpace MCP server, key `strata`, at the production URL the `strata` plugin uses.

## Commands

```bash
# Validate (manifest + what the module hooks and calls) and test (hooks/*.test.ts)
claude plugin validate .
claude plugin test .
# Type-check after one load (`claude --plugin-dir .` lays .claude-plugin/types/, gitignored)
npx --package typescript tsc -p .
```

## Hooks module rules

- Every `$.state` atom, `e.plugin` comparison and contract is keyed under the plugin's own name, `strata-mod`.
- Claude Code connects one server per URL: a user's own `strata` server, or the `strata` plugin's, takes the place of this plugin's copy. So no server name is hardcoded: `session.start` asks `$.mcp.connect('strata')` for the name the session runs it under, and calls use that (colons as underscores) until the module observes an `mcp__<server>__read_document` call and uses that server.
- Every write to Strata from the pane follows a press or a keystroke; the module never writes on its own, and it never holds or denies the model's own tool calls, and it never changes what a call carries except to add `persona` (a `tool.call` hook on every `mcp__<server>__<tool>` call: may add persona, never content, and never over a `persona` the model passed). `list_personas`, `use_persona` and `create_persona` take no `persona`, so the hook leaves them alone. Review-before-write, if ever wanted, belongs on the edit tools server-side, not in a client-side gate. `$.mcp.call` raises no permission prompt.
- `$.state` values are declared in `types/index.d.ts` with a `shape` tag per atom; change the tag when a value's fields change, so a reload declines what an older version stored.
- Personas (`hooks/persona.ts`, the hook and `/strata persona` in `hooks/register.tsx`): a server is a Strata server for the persona hook only when a loop chose a persona on it (`use_persona` answered, or `/strata persona`), never by a name or prefix, so a user's own `strata` server and the plugin's copy both work. A choice is per server and per agent loop (`agentId`): a subagent does not inherit the conversation's. The main conversation's choices live in `$.state` (`personas`) and in `$.store` under `personas:<sessionId>`, one row per session as `{ at, choices }`, at most 50 rows (the oldest by `at` go, on each write). A `/clear` ends the session with no `session.start`, so `session.end` keeps the choices in module memory (`personaCarry`) for the session after it: never in the store, so no other process can take it. The session id is taken before `use_persona` goes out, so a late answer saves to the session that asked. The persona hook never wraps the call in a catch that runs it again: only the work before the call is guarded.
- Revision polling has two parts, and only the pane part runs on the clock. `pollPane` asks `find` info for the open pane's document once a minute (`PANE_POLL_MS`), and not at all when no pane is open or a connected watch reports it and its link is known. `pollLedger` asks about a rotating batch of `POLL_DOCS` ledger documents, only at the start of a person's prompt (`prompt.submit`) and at `turn.complete`. Never put the ledger part on a timer: every `find` info call writes an activity ledger entry on the server.
- No new hardcoded URLs: document links come from `find` info (`url`) or the workspace-chooser deep link in `hooks/strata.ts`.
- The live tier spawns the CLI the `cliPath` option names, `strata` by default; it must degrade to revision polling when the CLI is missing, signed out, too old, or not saying which deployment it is signed into (`probeTier`), never fail the pane. A watch follows a document only when the document's link in the web app (from `find` info) names the deployment the CLI's `status --json` `apiUrl` names (`deploymentOf`): the CLI watches by id on its own deployment, and another deployment's MCP server may hold a document of the same id. A document is the pair of its MCP server and its id everywhere the module tells documents apart (`DocumentRef`, `isViewOf`, `isRowOf`).
- Tests live beside the code (`hooks/*.test.ts`) and run with `claude plugin test .`; the kit's stand-ins for `$` calls answer `{ value }`, plain events answer their result, and a `process.spawn` stand-in is an async generator.
- `hooks/hooks.json` keeps both shapes: an empty classic `hooks` record, so a Claude Code build without hooks modules (they are rolling out) validates and loads the plugin without the module, and `modules` naming `register.tsx` for a build with them. Keep both. CI pins a Claude Code build that has `claude plugin test` and fails when the tests fail.
- The module changes its state through one queue of steps (`step` in `hooks/register.tsx`): a step reads the atoms, decides, writes and returns, and waits on nothing else (no `$.mcp.call`, no process, no question). Work that waits runs outside the queue and brings its answer in as a step judged against the state then: a fetch by the view's `nav` (one more on every navigation), the watch's events by its identity (`watching === watch`), a post by the draft's id and the field's generation. Do not add module-level sequence counters or "judged inside the update and again after" checks; add a step, or extend the runner that owns the concern (`settlePane`, `syncWatch`, `requestThreads`, `probe`, `runSearch`, `checkRevisions`). `hooks/pane.ts` is the pure side (views, budgets, selections, anchors): keep `$` out of it. `hooks/interleave.test.ts` drives the module through every ordering of held fetches, a read of the model's and a close; add to its events when adding a path that can run beside another.
