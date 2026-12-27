# ▶ HANDOFF TO CLAUDE CODE — READ THIS FIRST

You are picking up a project that was architected in a separate conversation. This document is
the complete source of truth for it. Read it fully before writing code. This preamble orients you
and hands you **Phase 0** with a specific definition of done.

## The project in one paragraph
Add a **recipe-translation view** to an *existing* Netlify governance dashboard. Translators edit
recipe fields on a rendered replica of the recipe, stage edits into a Postgres pending store; an
approver reviews the whole pending set as a diff and ships it in one action, which commits the
source JSON to git and fires a Netlify build hook. It is deliberately a hand-written REST API over
Postgres (résumé goal — see §13). It is NOT a separate app: it's a new view in the dashboard that
already exists in this repo.

## Git baseline — verify BEFORE creating files
- **Netlify deploys the live site from the `translation-pipeline` branch.** Not `main`.
- **`main` is a fossil** (the old GitHub Pages build), ~22 commits behind. Do not branch from it,
  do not merge to it. Treat `translation-pipeline` as the real default branch.
- There is a one-commit divergence on `main` only (`HANDOFF.md`); ignore it for this work.
- This session's CSS/cleanup lives on `mobile-and-design-fixes`, which should be merged into
  `translation-pipeline` first. Confirm that merge happened (`git log translation-pipeline`) before
  starting. **Branch all new work off `translation-pipeline`.**

## Environment facts you need
- Static site. `generate-index.js` builds everything into `dist/`; Netlify rebuilds on push to
  `translation-pipeline`. `npm run build` runs it locally. Build wipes and re-copies `dist` each run.
- **Edit target: `sections/recipes/all-recipes.json`** — the single source of truth (§1). All other
  recipe files (`.jsonld`, page HTML, cards) are generated from it; never edit those.
- **Reuse the existing dashboard, do not reinvent it** (§2, §7, §12). Already built and working:
  - `admin.js` / `index.html` — the dashboard shell, Netlify Identity auth, the `renderDiff` diff
    table, the "poll `metadata.json` until `lastBuild` changes" deploy-confirm.
  - `netlify/functions/fetch-preview.js` — the live-vs-source diff pattern to mirror.
  - `netlify/functions/trigger-sync.js` — the role gate to extract into a shared helper (§2), and
    the Netlify-build-hook trigger to reuse (§6).
- The UI-strings pipeline (Google Sheets → `sync-google-sheets.js`) stays **untouched**. Recipes
  are a parallel view, not a rewrite of it (§0, §9).

## ▶ PHASE 0 — your task now
**Goal:** stand up the Recipes view skeleton inside the existing dashboard, role-gated, with an
empty React island mounted — no recipe data, no DB, no editing yet. This is scaffolding whose only
job is to prove the new view slots into the existing shell cleanly.

**Do:**
1. Confirm the git baseline above; branch `phase/recipe-admin` (or similar) off `translation-pipeline`.
2. Add a way to reach a "Recipes" view alongside the existing UI-strings dashboard (tab/route
   toggle in `index.html` / `admin.js`) — gate it on Netlify Identity role.
3. Introduce React + Vite for this view *only* (mount a React island; leave the vanilla-JS shell and
   UI-strings view as-is). A placeholder component that renders "Recipes view — Phase 0" is enough.
4. Wire the build so the React island is produced and served alongside the static site without
   breaking `generate-index.js` or the existing dashboard.

**Definition of done:** logged in with the right role, you can switch to a Recipes view that renders
a React placeholder; the existing UI-strings dashboard and `npm run build` still work unchanged;
committed to the phase branch. No API, no DB, no recipe rendering yet.

**Then Phase 1 is the real risk-retirement step** (§10): render a read-only replica of a *real*
recipe from `all-recipes.json` and eyeball it against the live recipe page. The whole architecture
("render from JSON, don't touch built pages") lives or dies there — so get to a rendered replica
against real data as fast as the phases allow. Everything after Phase 1 is comparatively routine.

## When to stop and go back to conversation, not code
Build the phases here. But **decisions** — a backend approach fighting you (e.g. serverless
Postgres pooling), the client's pending "About page" requirements changing the data model, or any
"should we" fork — are better resolved in a planning conversation than solved in code. Use the spec
as the shared artifact across both modes: implement here, decide there.

---

# Recipe Translation Tool — Build Spec (v2)

A recipe-translation view added to the **existing Translation Governance Dashboard**.
Translators edit recipe fields on a faithful rendered replica of the recipe;
they stage edits into a pending store; an approver reviews the whole pending set as a diff and
ships it in one action, which commits the source JSON and triggers a Netlify rebuild.

Built as a portfolio piece. The one deliberate "slower but stronger for the résumé" choice is a
**hand-written REST API over hosted Postgres** (rather than a generated BaaS layer), because API
design is a recurring ask in target job postings, and Postgres ladders onto the existing
Oracle/PL-SQL background as a "modernization" story.

> **v2 note.** This revises v1 after reviewing the *already-built* ui-strings governance
> dashboard (`admin.js` / `index.html`) and its functions (`fetch-preview.js`,
> `trigger-sync.js`). Much of what v1 treated as new work is already solved there and is reused
> here. The recipe tool is **that dashboard's pattern + a replica editor + a pending store**.

---

## 0. Why recipes need a store when ui-strings doesn't (the core insight)

The ui-strings flow has **no pending store and no per-edit state** — and that's not an oversight,
it's the architecture. Translators edit the **Google Sheet directly**; `fetch-preview` diffs
*live-site JSON vs. current-Sheet* on demand; approval fires a build hook, and
`sync-google-sheets.js` re-pulls the whole Sheet *during* the build. **The Sheet is the staging
area.**

Recipes have **no external editing surface** — editing happens inside the React replica — so
there is nowhere for a pending edit to live except a store we build. *That* is the only reason
recipes need Postgres and ui-strings doesn't: ui-strings outsourced its staging to Sheets;
recipes can't. Everything else (auth, diff UI, build trigger, deploy-poll) is shared.

---

## 0.5 Language roles (what "Arabic priority" does and doesn't mean)

- **English is the source / reference language.** The `.en` values are the authored originals;
  they are read-only in the editor and shown as the reference the translator works against.
- **French, Arabic, and Armenian are targets.** The translator reads EN and writes the
  translation into `.fr` / `.ar` / `.hy`.
- **All target languages are treated identically** in the schema, API, and `fieldPath` grammar —
  there is nothing structurally special about `ar`.
- **Arabic is the *priority target*** only in the business sense (the bulgur/falafel market is the
  reason the tool exists). Its one real technical consequence is that **RTL is a first-class UI
  concern from the start** (FR/HY are LTR; if Arabic were an edge case, RTL could be deferred —
  it can't). "Priority" = where the UI and RTL effort centers, not a data-model role.

---

## 1. Source of truth & edit target

Recipe content lives in one file: **`sections/recipes/all-recipes.json`** — `{ recipes: [ … ] }`,
43 recipes (2026-09-29): 40 after the 2026-09 content pass (down from 44: three fabricated slugs removed in the authentic-set reconciliation, and the fabricated `hearty-bulgur-pilaf` dropped afterwards — §14), plus three from the original shehirian.com added 2026-09-29 (§10.1). Every translatable field is an object keyed by language; times are language-neutral. Each recipe also carries a per-language publish gate `published: { en, fr, ar, hy }` — see §10.1.

```
recipe = {
  slug:            "royal-soup",          // stable id
  featuredRecipe:  true,
  published:       { en, fr, ar, hy },    // per-language publish gate (§10.1)
  categoryId:      "soup",
  title:           { en, fr, ar, hy },
  description:     { en, fr, ar, hy },
  recipeCategory:  { en, fr, ar, hy },
  recipeCuisine:   { en, fr, ar, hy },
  recipeYield:     { en, fr, ar, hy },
  ingredients:     { en:[…], fr:[…], ar:[…], hy:[…] },
  instructions:    { en:[…], fr:[…], ar:[…], hy:[…] },
  prepTime, cookTime, totalTime,          // language-neutral (ISO 8601, e.g. "PT15M")
  keywords
}
```

Everything else in the build (per-language `.jsonld`, recipe page HTML, cards) is **generated
from this file** by `generate-index.js` and must never be edited directly.

**A translation edit is:** set `recipes[slug].<field>.<lang>` (scalar) or
`recipes[slug].<field>.<lang>[<index>]` (array item) to a new value.

`fieldPath` grammar (v1):
- scalar: `title`, `description`, `recipeCategory`, `recipeCuisine`, `recipeYield`
- array item: `ingredients[2]`, `instructions[0]`
- whole list (added 2026-12, "Match English"): `ingredients`, `instructions` with no index. The
  value is the language's entire list as JSON (`["…","…"]`), so the conflict guard compares the
  whole list as one string and approve writes the whole array.

### v1 scope boundary

v1 edits **existing strings in place**. No structural changes: no add/remove/reorder of
ingredients or steps, no create/delete recipes, no editing `slug`/`categoryId`/times. Those are
v2 (index-based `fieldPath` assumes stable array shape).

**Exception, 2026-12: Match English.** Many FR/AR/HY lists came from a condensed source and don't
have the English number of lines (on 2026-12-26: 18 of 43 recipes differ, 6 have no FR/AR/HY
items at all). Step photos (`stepImages`) are stored by step number, so they only line up when a
language's steps match the English count. The editor therefore offers one controlled reshape: a
**Match English** button, shown when a list's count differs from English, sets that list to the
English length (existing lines keep their place, missing ones are empty boxes, lines past the
English count are marked for removal). It's saved as one whole-list edit (`fieldPath`
`ingredients` / `instructions`) and approved like any other edit. Rules, enforced in
`edit-create.js`: saving a list edit drops the translator's own pending item edits on that list
(folded into the list in the editor) and any rejected ones; it is refused (409) while someone else
has a pending item edit on that list; an item edit is refused (409) while a list edit is pending on
its list. At approve time an item edit in the same batch as a list edit for the same list is
skipped as a conflict (`replaced-by-list`). The approve dry run also returns `countWarnings`
(lists in the batch's recipes that would still differ from English, or hold an empty line), shown
in the confirm panel; approving is still allowed. Free-form add/remove/reorder is still v2.

**Blank-line filter (2026-12).** Empty or space-only ingredient and step lines are left out of
built pages, JSON-LD and the public `recipes.<lang>.json`, and out of the admin Preview. Steps keep
their original number for their photos (`netlify/functions/_shared/listItems.js`).

---

## 2. Roles & auth  — REUSED, already solved

**Netlify Identity**, two roles: `translator`, `approver`. The role check already exists in
`trigger-sync.js` and is the robust version (Identity has historically nested roles under
`app_metadata.authorization.roles`). **Extract it into one shared helper** and use it in every
function, old and new:

```js
// _shared/requireRole.js
function getRoles(user) {
  return (user && (
    (user.app_metadata && user.app_metadata.authorization && user.app_metadata.authorization.roles) ||
    (user.app_metadata && user.app_metadata.roles)
  )) || [];
}
function requireRole(role, context) {
  const user = context.clientContext && context.clientContext.user;
  const roles = getRoles(user);
  if (!user) return { ok: false, status: 401, error: 'Not authenticated.' };
  if (!roles.includes(role)) return { ok: false, status: 403, error: 'Unauthorized.' };
  return { ok: true, user, roles };
}
module.exports = { requireRole, getRoles };
```

> Note: `fetch-preview.js` currently checks only `app_metadata.roles` — the shared helper fixes
> that inconsistency for both tools.

Role is always read from the verified token, never from the request body.

---

## 3. Architecture (data flow)

```
Translator (Identity: translator)
  │  Dashboard → "Recipes" view → recipe picker → select recipe
  ▼
React ──GET /api/recipes/:slug──► fn ──► reads all-recipes.json (GitHub raw)
  │  renders EDITABLE REPLICA  (EN reference | AR editable)
  │  edits fields, clicks Save
  ▼
React ──POST /api/edits (one per staged field)──► fn ──► UPSERT pending edit ──► Neon Postgres
  │
  │  translator sees their pending edits (GET /api/edits/mine)
  ▼
Approver (Identity: approver)
  │  Dashboard → "Recipes" view → Preview
  ▼
React ──GET /api/recipes/preview──► fn
        ├─ reads current all-recipes.json (live)
        ├─ reads ALL pending edits from Postgres
        ├─ applies them to a copy  ==>  "proposed"
        └─ returns live-vs-proposed DIFF   (same shape as ui-strings fetch-preview)
  │  approver reviews colored diff (reuses renderDiff UI)
  │  clicks "Approve & Deploy"  (BATCH — ships the whole pending set)
  ▼
React ──POST /api/recipes/approve──► fn   (dryRun first for an accurate confirm-panel count)
        ├─ CONFLICT GUARD per edit (current value === old_value?)
        ├─ IDEMPOTENCY GUARD (edit_log.commit_sha — safe to retry after a partial failure)
        ├─ applies all non-conflicting, not-already-shipped edits to all-recipes.json
        ├─ commits all-recipes.json via GitHub API   (ONE commit — the point of no return)
        ├─ marks applied edits 'approved', writes edit_log (one DB transaction)
        └─ fires Netlify BUILD HOOK  (last — the most harmless step to retry)
     conflicts are marked 'conflict' (not left 'pending') and reported in the response
  │  React polls metadata.json until lastBuild changes  (reused deploy-poll)
  ▼
Netlify build-on-hook → generate-index.js → deploy
```

**Key architectural move (unchanged from v1):** the React app renders a *replica* of the recipe
from `all-recipes.json`, using the same field logic `generate-index.js` uses. Because the replica
renders *from* the JSON, every on-screen field already knows its `fieldPath` — no `data-*`
instrumentation, no reverse-mapping clicked words.

**Batch approval (changed from v1):** edits are *stored* per-field (that's how staging works),
but *approved in bulk* — the approver reviews the whole pending diff and ships it in one commit,
mirroring the ui-strings "approve the diff" flow. No per-field approve/reject in v1.

**Accepted tax:** recipe layout exists in two places (`generate-index.js` + React replica); keep
parallel and documented in v1, shared render module in v2.

---

## 4. The API (first-class — the résumé surface)

Hand-written REST over Netlify Functions (Node), same-origin with the dashboard. All handlers
wrapped in `requireRole`.

### Endpoints

| Method | Path                        | Role       | Purpose                                             |
|--------|-----------------------------|------------|-----------------------------------------------------|
| GET    | `/api/recipes`              | translator | List `{slug, title.en, categoryId}` for the picker  |
| GET    | `/api/recipes/:slug`        | translator | Full recipe object (all langs) for the replica      |
| POST   | `/api/edits`                | translator | Stage/update one pending field edit (upsert)        |
| GET    | `/api/edits/mine`           | translator | Caller's own pending edits                          |
| DELETE | `/api/edits/:id`            | translator | Discard one of caller's own pending edits           |
| GET    | `/api/recipes/preview`      | approver   | Live-vs-proposed diff of ALL pending edits          |
| POST   | `/api/recipes/approve`      | approver   | Apply all pending → commit → build hook (BATCH)     |

> No per-id approve/reject endpoint in v1 — approval is the single batch action. `DELETE
> /api/edits/:id` covers "translator retracts a mistake before approval."

### Contracts

`POST /api/edits` (upsert — re-editing the same field replaces the pending value):
```json
{
  "recipeSlug": "royal-soup",
  "lang": "ar",
  "fieldPath": "ingredients[2]",
  "refValue": "1/4 cup raw rice",              // EN reference at edit time (for the diff)
  "oldValue": "<current ar value at edit time>",// conflict guard baseline
  "newValue": "<translator's new ar value>"
}
```
Unique key `(recipe_slug, lang, field_path)` → editing the same field again updates the row
rather than creating duplicates. Returns `200` with the stored edit.

`GET /api/recipes/preview` (✅ Phase 4) → **not** the ui-strings `fetch-preview` flat-rows shape
(`{ rows, ... }`) — recipes are grouped by recipe, not a flat key/value list, per the build spec's
own instruction for this view (§7). Actual shape:
```json
{
  "totalChanges": 2,
  "changesByLang": { "fr": 0, "ar": 2, "hy": 0 },
  "recipes": [
    {
      "slug": "royal-soup",
      "title": "Royal Soup",
      "edits": [
        { "id": "uuid", "lang": "ar", "fieldPath": "title",
          "oldValue": "<current live value>", "newValue": "<pending edit's value>",
          "editorEmail": "translator@example.com", "updatedAt": "..." }
      ]
    }
  ]
}
```
Reads **all** `status = 'pending'` rows (every translator's, not just the caller's — this is the
approver's view of the whole queue), applied against a fresh read of `all-recipes.json`. "old" is
the *current live value*, read fresh at request time — not the edit's stored `old_value` column,
which is the Phase 5 conflict-guard baseline, a different thing. `renderDiff`'s **CSS classes**
are reused (chip/diff-table-wrap/row-changed/val-old/val-new) for visual consistency; the vanilla-
JS `renderDiff` *function* itself is not, since the recipe-grouped shape needs its own render logic
(`<RecipeApprovalView>`, §7).

**No conflict detection in this endpoint.** Conflict surfacing (comparing `old_value` at stage-time
against the current live value to flag a stale edit) is deferred entirely to the Phase 5 approve
action, per that phase's design (§6) — this is a plain live-vs-proposed read, nothing more.

`POST /api/recipes/approve` (✅ Phase 5) — full ordering rationale, idempotency mechanism, and
config-driven requirement in §6. Request:
```json
{
  "editIds": ["uuid", "uuid"],
  "confirmed": true,     // required on the real call — refused without it, see §6
  "dryRun": false        // true = read-only conflict/idempotency check, no writes, powers the confirm gate
}
```
Response (same shape for both `dryRun: true` and the real call — `dryRun: true` just guarantees
nothing was written):
```json
{
  "dryRun": false,
  "committed": true,             // false if nothing needed a fresh commit (all-conflict, or
                                  // fully already-shipped — see the idempotency case in §6)
  "commitSha": "abc123...",      // null when committed is false
  "applied": [
    { "id": "uuid", "recipeSlug": "royal-soup", "lang": "ar", "fieldPath": "title" }
  ],
  "conflicts": [
    { "id": "uuid", "recipeSlug": "royal-soup", "lang": "ar", "fieldPath": "ingredients[2]",
      "reason": "stale", "currentValue": "<the live value that moved>" }
  ],
  "totalRequested": 2, "totalApplied": 1, "totalConflicts": 1
}
```
Any requested id no longer `pending` (approved by a concurrent call, or otherwise resolved) is
silently dropped from the batch — not an error, and exactly the situation a client retry after a
partial failure produces (§6).

---

## 5. Database (Neon Postgres)

**Neon**, for managed Postgres *and* because it solves the serverless connection problem (below).
Edits are stored per-field even though approval is batch.

**Two tables, two different jobs.** `edits` is the mutable *current pending state* — upserted per
save, drives the editing UI, unchanged in semantics from v1. `edit_log` is a second, **append-only**
audit trail — written only at approval time, one row per field actually shipped in an approved
batch. This split exists because `edits`' upsert-on-save behavior (by design — the pending set is
"latest value per field," never a pile of superseded edits) means a translator's re-edits overwrite
the row, leaving no durable, queryable history of who changed what and when beyond the git commit
itself — which has the content but not the structured attribution. `edit_log` is that missing
history, scoped to *approved* changes so it grows once per shipped field, not once per keystroke.

```sql
create table edits (
  id           uuid primary key default gen_random_uuid(),
  recipe_slug  text        not null,
  lang         text        not null,          -- 'ar' (target), etc.
  field_path   text        not null,          -- 'title' | 'ingredients[2]' | 'instructions[0]'
  ref_value    text,                          -- EN reference at edit time
  old_value    text,                          -- target value at edit time (conflict guard)
  new_value    text        not null,
  editor_email text        not null,
  status       text        not null default 'pending',  -- pending|approved|conflict
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  text,
  unique (recipe_slug, lang, field_path)       -- upsert target; one pending edit per field
);

create index edits_status_idx on edits (status);
create index edits_editor_idx on edits (editor_email);

-- Append-only audit log. Insert-only — never update or delete a row here.
-- No unique constraint: unlike `edits`, this table is meant to accumulate
-- one row per approved change over time, not upsert to a single latest row.
create table edit_log (
  id           uuid primary key default gen_random_uuid(),
  recipe_slug  text        not null,
  lang         text        not null,
  field_path   text        not null,
  old_value    text,
  new_value    text        not null,
  action       text        not null default 'approved',  -- room for future action types
  editor_email text        not null,          -- translator who authored the edit
  resolved_by  text        not null,          -- approver who shipped it
  commit_sha   text        not null,          -- git commit this batch produced
  created_at   timestamptz not null default now()
);

create index edit_log_recipe_idx on edit_log (recipe_slug);
create index edit_log_commit_idx on edit_log (commit_sha);
```

> `unique (recipe_slug, lang, field_path)` on `edits` makes re-editing a field an UPSERT, so the
> pending set is always "latest value per field," never a pile of superseded edits. `edit_log` has
> deliberately no such constraint — it's meant to grow.

### Connection pooling (budget an evening → then it's a résumé line)

Netlify Functions are ephemeral; classic Postgres drivers exhaust the connection limit. Use the
**`@neondatabase/serverless` driver** — it talks over HTTP/WebSocket, so there's no long-lived
connection to pool. (Fallback: Neon's PgBouncer pooled connection string with `pg`.) Go with the
serverless driver.

---

## 6. Approval → commit → build hook → confirm (✅ Phase 5)

This is where recipes differ from ui-strings by **exactly one step**:

- **ui-strings approve** = fire build hook. No commit — the *Sheet* is the source, re-pulled at
  build time by `sync-google-sheets.js`. (`trigger-sync.js` already does this.)
- **recipes approve** = **commit `all-recipes.json` first, THEN fire the build hook.** Because
  the committed JSON *is* the source of truth; there's no external system to re-pull from.

This is the one action in the whole tool that writes to production, so its ordering is a hard
requirement, not an implementation detail — reproduced here from the code comment in
`netlify/functions/recipes-approve.js` that carries it (the actual source of truth if the two
ever drift):

1. **Conflict check** — read-only. For each pending edit, read the *current* value at its
   `fieldPath` in `all-recipes.json` and compare to the edit's own `old_value` (the value it
   recorded as current when it was staged):
   - current `===` the edit's `new_value` → **not a conflict** — the field is already correct in
     the file. Either a genuine no-op re-edit, or (see step 2) the retry side of a partial
     failure. Excluded from the commit, but not blocked from finishing its bookkeeping.
   - current `===` the edit's `old_value` → clean, nothing else has touched it since staging.
   - anything else → **conflict**: the live value moved to a *third* value since staging (someone
     else's approved change landed). Marked `status='conflict'` in Postgres right away — a safe,
     recoverable write (not the irreversible one) that also drops it from the approver's pending
     queue. A translator recovers a conflicted field by simply re-editing it: `POST /api/edits`'s
     upsert unconditionally resets status back to `pending` on save, regardless of what it was.
   - Nothing has been written to the repo at this point — a failure or abort here is always safe
     to just retry.
2. **Idempotency check** — also read-only, also safe to abort. Compares the batch against
   `edit_log`: an edit whose exact content (`recipe_slug`, `lang`, `field_path`, `new_value`)
   already has a logged row was already shipped in a past call and must not be recommitted or
   relogged — `commit_sha` is the idempotency key. This is what makes step 3 below safe to retry:
   see the ordering rationale below for the failure mode this specifically closes.
3. **Commit `all-recipes.json`** — **THE POINT OF NO RETURN**, the only irreversible,
   externally-visible effect in this whole action. Apply every non-conflicting, not-already-shipped
   edit to a copy of the parsed object; re-serialize with the repo's existing 2-space indent, no
   trailing newline (matches the file's actual committed bytes — keeps the diff to the fields that
   actually changed); `PUT` **one commit for the whole batch**, message e.g. `i18n: approve batch —
   7 field(s) across 3 recipe(s)`. Capture the resulting commit SHA — steps 4–5 need it. Skipped
   entirely if nothing in the batch actually needs a fresh write (e.g. everything was a conflict).
4. **Flip `edits` rows to `approved`** — done FIRST among the after-commit steps because it's the
   *double-apply guard*: if these rows stayed `pending`, the next approve call would try to
   re-apply changes that already shipped. Not "just bookkeeping" — load-bearing. Bundled into one
   database transaction with step 5 (`sql.transaction([...])`) so that, within any single call,
   "status flipped but not logged" can't happen on its own.
5. **Write the audit trail** — one `edit_log` row per field actually shipped this call (or newly
   confirmed as shipped, in the retry case): `recipe_slug`, `lang`, `field_path`, `old_value`,
   `new_value` (carried from the `edits` row), `action='approved'`, `editor_email` (the
   translator, carried from the `edits` row — **not** the approver), `resolved_by` (the approver),
   `commit_sha`. A field whose commit didn't happen *this* call (the retry/idempotency case) is
   attributed to the branch's current HEAD commit at read time — the honest answer, since this
   call didn't make the commit that carries that content, an earlier one did.
6. **Fire the Netlify build hook** — **LAST**, reusing `trigger-sync.js`'s
   POST-to-`NETLIFY_BUILD_HOOK_ID` pattern exactly. Last because it's the most harmless step to
   retry (worst case: one extra rebuild of content that's already safely committed). Only fires if
   step 3 actually produced a fresh commit.
7. Front end polls `metadata.json` until `lastBuild` changes (reuse the existing poll-confirm —
   same 10s-interval/24-attempt shape as `admin.js`'s ui-strings deploy poll), with a graceful
   timeout message rather than polling forever if the deploy is slow or fails.

**Ordering rationale, in full:** steps 1–2 are read-only comparisons — a crash or error there
means nothing has changed anywhere, so simply retrying the whole call is always safe. Step 3 is
the only step with an irreversible external effect. Steps 4–7 are designed to be safely
re-runnable: if the function crashes after step 3 succeeds but before steps 4–5 finish, a retry's
own step 1 finds the affected fields' live values already equal to `new_value` rather than
`old_value` — not a conflict, the "already applied in file" case — and step 2 either finds a
matching `edit_log` row already (nothing left to log, just re-flip status) or doesn't (log it now,
attributed to current HEAD as described above). Either way, the retry completes the bookkeeping
instead of re-committing. Verified directly against a real GitHub commit (§ testing below): after
a successful approve, manually resetting the same row back to `pending` (simulating exactly this
crash — commit succeeded, status flip didn't) and re-submitting produces no second commit, no
duplicate `edit_log` row, and correctly re-flips status to `approved`.

**Confirm gate.** Because this action commits to the repo *and* deploys to production, the
approver gets an explicit confirmation step before it fires — `dryRun: true` runs steps 1–2 only
(genuinely nothing written) and returns the real `totalApplied`/`totalConflicts` counts, which the
confirm panel displays ("You're about to publish N changes to the live site" plus the conflict
count, if any) before the real call. The real call additionally requires `confirmed: true` in the
body — defense-in-depth alongside the UI's own confirm panel, refused otherwise, so this can't
fire from a stray retry or a button wired up without the gate.

**Config-driven — hard requirement, not a convenience default.** Commit target repo (`GITHUB_REPO`),
branch (`GITHUB_BRANCH`), file path (`GITHUB_RECIPES_PATH`), `DATABASE_URL`, `GITHUB_TOKEN`, and
`NETLIFY_BUILD_HOOK_ID` are all read from env — same `process.env.X || 'default'` pattern the
read-only recipe functions already use, never hardcoded. `GITHUB_BRANCH` matters most: it's what
lets testing point this action at a scratch branch (`test/phase5-scratch`) instead of
`translation-pipeline`. Netlify only builds `translation-pipeline` (`netlify.toml`'s `[build]`), so
a commit to any other branch triggers no deploy, independent of whether the build hook also fires
— that's what makes the real-commit integration test (below) safe to run for real, repeatedly,
without touching production.

**GitHub auth:** fine-scoped token (`contents:write`, one repo) in Netlify env and local `.env`.
Never client-side. Reads use the Contents API (not the `raw.githubusercontent.com` CDN the
read-only recipe functions use) — the approve flow needs the file's blob SHA to commit, and a
CDN-cached read would risk the conflict check comparing against a stale value.

**One commit per batch** (not per edit) — avoids rebuild storms, since batch approval collects
everything into a single push.

### Testing this safely

- **Pure logic, unit-tested, no I/O:** the conflict-guard comparison, the apply-edits-to-JSON
  transform, and the idempotency filter all live in `netlify/functions/_shared/approveLogic.js` as
  plain functions with no DB/GitHub/env access — fixture data in, plain data out. Covered by
  `tests/unit/approveLogic.test.js` (`node --test`, no extra dependency). This is where most of
  the correctness risk in this action actually lives, and it's fully testable offline.
- **Real-commit integration test:** `tests/integration/approve-scratch-branch.js` runs the real
  `recipes-approve.js` handler against a real database and a real GitHub commit, with
  `GITHUB_BRANCH` overridden to `test/phase5-scratch` (created off `translation-pipeline` on first
  run if it doesn't exist yet). Seeds a real pending edit, exercises the dry run, the real approve
  call, a simple resubmit-of-a-resolved-id check, and the deeper crash-recovery replay described
  above — then asserts, among other things, that `translation-pipeline`'s blob SHA is provably
  unchanged before vs. after. Never commits to `translation-pipeline`. Full procedure in
  `LOCAL_DEV.md`.

**Rollback / audit trail — two layers now.** Because approval commits `all-recipes.json`, every
approved batch is also a git commit — a versioned, reversible history of *content*: to roll back,
revert the commit; the next build restores the prior state. This is a genuine advantage over the
ui-strings side, whose approval fires a build hook but does **not** commit (its history lives in
Google Sheets' revision log instead) — recipes get git-native backup for free; ui-strings relies on
Sheets versioning. `edit_log` (§5) is the second layer: git has the content diff, but not "who
authored this translation, who approved it, when" as structured, queryable data — `edit_log` is
exactly that, one row per shipped field, keyed to the commit SHA that shipped it. The two are
complementary: `commit_sha` on each `edit_log` row is the join key back to git history if you need
the actual diff behind a logged change.

---

## 7. Front end — a new VIEW in the existing dashboard

Not a separate app. The dashboard (`index.html` / `admin.js`) gets a **"Recipes" view** beside
the current UI-strings view (a tab/route toggle). Shared, reused as-is:

- Netlify Identity auth + `getToken()`.
- The **diff renderer** (`renderDiff`, the colored old/new table, chips, show-unchanged toggle).
- The **deploy-poll** (approve → poll `metadata.json` → refresh).
- Build status panel.

New for recipes (needs React — the vanilla-JS diff table can't do a stateful inline editor):

```
Recipes view
├─ <RecipeList>            picker (GET /api/recipes)
└─ <RecipeReplica>         one recipe's whole edit session — fetches the recipe AND
    │                      the translator's own pending edits (GET /api/edits/mine),
    │                      reconciling per field on load (§ three-state model)
    ├─ view mode: edit     the default working view — EN reference (read-only, LTR) |
    │                      AR editable (RTL), side by side. Every editable AR field is
    │                      an <EditableField> — click-to-edit, rename-style, colour-
    │                      coded by state.
    ├─ view mode: preview  <RecipePagePreview> — a faithful reproduction of the real,
    │                      deployed recipe page (see below), with the translator's
    │                      *current* edits applied: dirty (unsaved) as well as pending
    │                      (saved) — a live working aid, not a DB-only snapshot
    └─ back to admin/list  returns to <RecipeList>, guarded if dirty fields exist
└─ <RecipeApprovalView>    ✅ Phase 4+5 — approver: GET /api/recipes/preview → recipe-grouped diff
                           with per-edit include checkboxes → Approve & Deploy → confirm gate
                           (dry-run count) → POST /api/recipes/approve → deploy poll
```

**Role-based routing (`<RecipesApp>`).** Reads the caller's roles client-side (same
`app_metadata.authorization.roles` / `app_metadata.roles` shape `requireRole` reads server-side).
Translator-only: unchanged from Phase 0–3, no mode toggle, no Review tab — exactly the pre-Phase-4
experience. Approver-only: skips the translate flow entirely and lands directly on
`<RecipeApprovalView>` — `GET /api/recipes` and `GET /api/recipes/:slug` both require `translator`,
so a real approver-only account hitting the translate flow would just 403; routing around that
dead end is the point, not a nicety. Both roles: a small mode toggle (Translate | Review) appears.

**The three-state field (Phase 3).** Every editable AR field is in exactly one of:
- **clean** — matches the saved (live or previously-approved) value. Default look, a hover
  affordance hints it's editable.
- **dirty** — edited locally, not yet saved. In-memory only: no localStorage, no per-keystroke
  API calls, no cross-session persistence. Lost on navigate-away/reload — see the unsaved-changes
  guard below. Distinct colour (amber) from pending.
- **pending** — saved via `POST /api/edits`, awaiting approval. Distinct colour (blue). This state
  survives reloads: on load, `<RecipeReplica>` reconciles each field against the translator's own
  `GET /api/edits/mine` results (filtered client-side to this recipe) and initializes any field
  with a matching pending edit straight into `pending` (showing the saved value, not the live one)
  rather than `clean` — otherwise "pending" would only ever be true within a single browser session,
  which defeats the point of it being a real, durable state backed by the DB.

**Editing interaction:** click an AR field → inline input, pre-populated and selected (rename-
style) → click out / **Enter** commits to local `dirty` state only — not the API, not per-keystroke.
**Escape** reverts to the pre-edit value without committing (not explicitly speced, cheap standard
affordance for this interaction — flag if unwanted).

**Saving:** an explicit **Save** action `POST`s one request per `dirty` field (the endpoint upserts
on `(recipe_slug, lang, field_path)`, so re-saving a field just updates its pending row). Deliberate,
not automatic — the translator can edit several fields, including re-correcting her own mistakes,
before committing anything. Dirty fields that fail to save stay `dirty` (nothing is lost;
Save again to retry) and a message reports the failure count. Successful ones flip to `pending`.
**Stays on the recipe after Save** — no navigation. A persistent pending-count badge ("N pending
edits") is always visible while editing, alongside the field colour states.

**Unsaved-changes guard:** if the translator tries to leave with `dirty` fields present — closing
the tab, reloading (`beforeunload`), or clicking the in-app Back button — she's warned ("You have
unsaved changes. Leave anyway?"). `pending`/`clean` fields need no warning; they're safe in the DB
or unchanged.

**Preview view mode.** Originally (first Phase 3 pass) this reused the edit view's own read-only
column layout minus the editing chrome — which made it feel near-redundant with the editor, since
it was just the same stripped-down field list restyled. Revised: Preview now reproduces the *real*
deployed recipe page — `<main class="recipe-page">`, `<header class="recipe-header">`,
`<section class="recipe-section recipe-ingredients">` etc. — the same structure and class names
`generate-index.js`'s `writeAllRecipesPages()` emits for one recipe (not the card), rendered from
JSON via `recipePageHtml.js` (kept deliberately parallel to that function, the same "layout
maintained twice" tax §3 already accepts) into an `<iframe srcDoc>` that loads the real
`/assets/css/style.css` — so it's styled by the actual stylesheet the live page uses, not bespoke
preview CSS, and stays in sync automatically when that CSS changes. An iframe with its own
independent `<html>`/`<body>` was necessary, not just convenient: the real template puts `dir` on
`<html>` (never `<body>` — confirmed against both the generator and the live page; style.css's
`body[dir="rtl"] …` rules are consequently dead on the real site too, faithfully reproduced rather
than "fixed"), and inlining the markup into the admin dashboard's shared body would mean fighting
that body for CSS scope. Section labels ("Ingredients," "Category," …) come from `ui-strings.json`
(fetched client-side, same source the real page's `t()` labels use at build time) so they're
correctly localized, not hardcoded English. No recipe photo: the real template has none (no image
field anywhere in `all-recipes.json`), so none was invented here either. The top breadcrumb/language-
switcher nav is deliberately excluded — shared site chrome, not part of "the recipe," and its links
have no sensible target inside an admin preview pane.

Preview shows the recipe with **all current field states applied — dirty (unsaved) as well as
pending (saved)**, not just what's in the database. The translator can type a field, switch to
Preview without saving, and see her in-progress translation in context immediately — Preview is a
live working aid keyed to the same `fieldStates` the editor uses, not a separate DB-backed view.
(This is distinct from Phase 4's approver-facing preview, `GET /api/recipes/preview` — see §10.)

Verified by direct comparison against the live deployed page (`royal-soup`, Arabic): identical
computed styles (font, size, color, layout), identical DOM class structure, identical localized
labels, `dir` placement matching exactly.

**Scope boundary (v1):** existing strings only. Array fields (`ingredients`, `instructions`) are
editable per existing item (`ingredients[2]`) — no add/remove/reorder UI, no "+ add ingredient."
Matches the `fieldPath` grammar's existing assumption of stable array shape (§1).

**RTL — functional, not polished.** AR fields (both display and the inline input) render
`dir="rtl"`; EN reference is LTR, kept in a clearly separated column. Mixed Latin/numeral runs
inside Arabic text may render imperfectly for now — deferred, to be tuned against real content
once the translator starts using it.

**`<RecipeApprovalView>` (Phase 4) — review only, no approve action.** Fetches
`GET /api/recipes/preview` (§4) and renders it grouped by recipe — each recipe a collapsible
`<details>` section (native, no extra open/close state to manage) containing its changed fields:
language, `fieldPath`, old value → new value, and which translator authored it. Deliberately
recipe→field hierarchy, not the ui-strings tool's flat key/value rows — reuses that tool's diff
**CSS classes** (chip, diff-table-wrap, row-changed, val-old/val-new/val-empty) for a consistent
look, not its flat-row assumptions.

*Per-edit include checkbox — the key interaction, and the one with a hard constraint:* every
pending edit has a checkbox, **checked by default**. Unchecking means "not this round" — the edit
is simply left out of the batch and stays `pending` in the database, appearing again next time the
view loads. Purely local component state; nothing is written anywhere when a box is (un)checked.
**There is no approver-side delete, reject, or discard control anywhere on this screen, by design.**
Approvers only ever promote work forward; only a translator can remove their own edit, via the
`DELETE /api/edits/:id` that already exists for exactly that (§4) — that endpoint has no route by
which an approver's checkbox state could reach it. Verified directly: created real pending edits,
unchecked one in the approval view, reloaded the page — both edits were still there, `pending`,
untouched; the deselection was never anything but local UI state.

The "Approve & Deploy (N selected)" button (✅ Phase 5) is disabled only while `N === 0` or a
publish is already in flight — otherwise it starts the real flow: a `dryRun` call reports the
actual applyable/conflict counts, a confirm panel shows them ("You're about to publish N changes…
M conflicting will be skipped") and requires an explicit "Yes, publish," then the real
`confirmed: true` call commits, and the view polls `metadata.json` for deploy confirmation with a
graceful timeout message rather than hanging. Full mechanics, ordering, and safety guarantees in
§6.

> **React integration:** introduce React/Vite for the Recipes *editor view* only. The existing
> dashboard shell and the UI-strings view stay as-is (vanilla JS). Don't uproot what works;
> mount React where the interactivity actually needs it.

---

## 8. Tech stack summary

- **Shell + UI-strings view:** existing vanilla-JS dashboard (unchanged).
- **Recipes editor view:** React + Vite, mounted into the dashboard.
- **Auth:** Netlify Identity (`translator` / `approver`), shared `requireRole` helper.
- **Backend:** Netlify Functions (Node), same-origin.
- **DB:** Neon Postgres via `@neondatabase/serverless`.
- **Source write:** GitHub Contents API (fine-scoped token in Netlify env) — recipes only.
- **Rebuild trigger:** Netlify build hook (reused from `trigger-sync.js`).
- **Source of truth:** `sections/recipes/all-recipes.json` in the **site repo** (dashboard lives
  here too — same-origin functions + relative paths, as the existing code already relies on).

---

## 9. Housing decision — site repo, one dashboard

Confirmed by the existing code: the dashboard and its functions use same-origin relative paths
(`/.netlify/functions/…`, `/metadata.json`, `/ui-strings.json`) and live in the site repo.
Moving to a separate repo would break those paths or force cross-origin calls, for less coherence.

**Build the recipe tool as a second view in this dashboard, in the site repo.** UI-strings stays
exactly as-is (Sheets pipeline untouched — right tool for flat key/value data). The two views
share auth, diff-render, and deploy-poll; recipes add the replica editor and the Postgres pending
store. Résumé framing: *one* translation governance dashboard handling two data types with the
right backend for each.

---

## 10. Build order (phased — each phase demoable)

- **Phase 0 — Scaffold the Recipes view.** Add the view/route to the dashboard; role-gate it;
  mount an empty React island. Reuse existing auth. No data yet.
- **Phase 1 — Read-only replica.** `GET /api/recipes` + `GET /api/recipes/:slug` (read
  `all-recipes.json` from GitHub raw). `<RecipeReplica>` renders EN + AR side by side, no editing.
  *Riskiest visual piece — proves render-from-JSON — so it goes first.*
- **Phase 2 — API + DB.** Neon schema + `@neondatabase/serverless`; `POST /api/edits` (upsert),
  `GET /api/edits/mine`, `DELETE /api/edits/:id`; shared `requireRole`.
- **Phase 3 — Inline editing.** ✅ `<EditableField>` — click-to-edit, rename-style, three-state
  (clean/dirty/pending, colour-coded). Dirty is in-memory only, committed on click-out/Enter, never
  auto-saved. Explicit **Save** flushes dirty fields via `POST /api/edits` (upsert), stays on the
  recipe, shows a persistent pending count. Unsaved-changes guard on nav-away/reload. Added a
  translator-facing **preview** *view mode* within `<RecipeReplica>` — a faithful reproduction of
  the real deployed recipe page (`generate-index.js`'s structure/classes, the real
  `/assets/css/style.css`, via `<iframe srcDoc>`), with *all current edits* applied — dirty
  (unsaved) as well as pending (saved), a live working aid, not a DB-only snapshot — **not** the
  same thing as Phase 4's approver-facing preview below; that one diffs the whole pending set
  against live for the approver, this one just lets the translator read her own in-context
  translation as she types. Functional-only RTL. No array add/remove/reorder (existing items
  only). Full detail in §7.
- **Phase 4 — Approval review.** ✅ `GET /api/recipes/preview` (approver-gated; reads *all*
  translators' pending edits, applies them to a fresh copy of `all-recipes.json`, diffs live vs.
  proposed — full contract in §4). `<RecipeApprovalView>` renders it recipe-grouped (not flat
  key/value), reusing the ui-strings diff table's CSS classes. Per-edit include checkbox,
  checked by default, purely local selection state — unchecking is non-destructive, the edit stays
  `pending` and reappears next load; no approver-side delete/reject exists anywhere. "Approve &
  Deploy" is present but permanently disabled — stubbed for Phase 5, not wired. Conflict detection
  explicitly deferred to Phase 5, noted in the UI rather than attempted here. Distinct from Phase
  3's translator-facing preview *view mode* (§7) — that one is a single recipe's in-progress
  translation in context; this one is the approver's queue across every recipe. Auth-stub extended
  with a `STUB_ROLE` toggle (`dev:auth-stub:translator` / `:approver`) so both roles — including
  approver *without* translator, which the real role gate makes a materially different experience
  — are testable locally without a real Identity account (`LOCAL_DEV.md` §2). Full detail in §7.
- **Phase 5 — Approve → commit → hook.** ✅ `POST /api/recipes/approve`: conflict guard,
  idempotency guard (safe to retry after a partial failure — `commit_sha` in `edit_log` is the
  idempotency key), GitHub commit (the one irreversible step — everything before it is safe to
  abort, everything after it is safely re-runnable), status flip + audit log in one transaction,
  build hook fired last, front end polls `metadata.json` for deploy confirmation. Config-driven
  commit target (repo/branch/path all env-driven — testing points `GITHUB_BRANCH` at a scratch
  branch instead of production) and an explicit confirm gate (`dryRun` for a real pre-commit
  count, `confirmed: true` required on the real call) since this is the one action that touches
  production. End-to-end: edit → approve (with confirm) → commit → deploy. Full detail in §6.
- **Phase 6 — Polish.** Color-coding vs ui-strings, conflict/empty/error states, translator's
  pending list.
  - ~~**Recipe list grouped by category — do before the reveal.**~~ **Done:** a summary line (total
    recipes, categories, published counts per language, Expand/Collapse all), one collapsible
    section per category in menu order with per-language published counts, pills on each
    recipe's row; open sections remembered per tab (sessionStorage). In `RecipeList.jsx` (both the
    translator's Translate list and the approver's Publish list), group recipes into collapsible
    sections by `categoryId` with a count, e.g. "Soup (4)", using the native `<details>` pattern
    `RecipeApprovalView` already uses, and labels from `sections/categories.json`. Move the
    en/fr/ar/hy publish pills up onto the recipe's own row, where the category label sits now (the
    label becomes redundant once grouped). Small change (one ~140-line component + CSS), but it
    is the screen the approver (Vartan) lands on under the ops banner, where a flat 40-row list is
    the least finished-looking part.
  - **Translation check for the brothers' pass:** `sections/categories.json` has `hy` for
    `dessert` as "Կրկեսային" (appears to mean "circus-related"); the usual word is "Աղանդեր".
    Not changed — flagged for the Armenian re-translation rather than fixed unreviewed.
- **Phase 7 (capstone, post-core) — Unify the recipe + ui-strings review into one decision
  surface.** Planned, not built, no branch yet — recorded here so the reasoning survives until it's
  reached. Present both approval flows in a single screen: collapsible groups, recipes grouped by
  recipe (as Phase 4 already does) alongside ui-strings as its own collapsible group, so the
  approver has one place to make every decision instead of switching tabs. Deliberately sequenced
  **after** both flows work independently, not before — the two backends stay fundamentally
  different under the hood even once visually unified: recipes are a Postgres pending store where
  approval commits `all-recipes.json` and fires the build hook (§6), ui-strings is an on-demand
  Sheet-vs-live diff where approval fires the build hook only, no commit and no store (§0). They
  cannot share a single approve action — each group keeps its own backend fetch and its own approve
  call; the unification is presentational, not architectural. Building this after Phase 6 means
  unifying two *proven, understood* flows rather than inventing the recipe flow and the merge at
  the same time — lower risk, and the stronger portfolio story: "unified two working heterogeneous
  systems behind one decision surface" beats "built one screen over two mismatched backends before
  either was proven." It also can't be designed well any earlier — Phase 4 is what teaches what
  recipe approval actually needs before attempting to fold it in alongside ui-strings'.
  **Also folds in instruction unification:** the Recipes view's workflow-steps (added as a
  deliberately light "Pick a recipe → click a field → Save to submit" in the Phase 4 polish pass,
  §7) and the ui-strings tab's own workflow-steps currently exist as two separate, slightly-
  duplicated guidance blocks. Reconciling them into one shared instruction set — the same way the
  two approval flows get reconciled into one screen — is part of this capstone, not a separate
  effort; doing it now would mean guessing at a unified voice before the two flows are even done
  diverging.

## 10.1 Post-core features delivered (published flag, multi-language editing, RTL step numbers)

Built after the Phase 0–5 core, recorded here so the reasoning survives.

- **Published flag — per recipe, per language.** Each recipe carries `published: { en, fr, ar, hy }`. A language renders as the real recipe page only when its flag is `true`; otherwise the page shows a "translation coming soon" watermark card (`.recipe-coming-soon`, `assets/css/style.css`). It is **SEO-gated**: an unpublished language page emits `noindex`, and only published languages are written into the sitemap and the `hreflang` alternates. It is also **data-layer gated**: content for an unpublished language is not emitted into that language's `recipes.<lang>.json` build artifact, so unverified/awaiting-final content cannot leak into the shipped data even indirectly. Publish state is flipped by an approver through the admin tool, reusing the approve flow's commit-to-branch + build-hook mechanism (§6) — `netlify/functions/recipes-publish.js`, approver-gated. `scripts/migrate-add-published-flag.js` seeded the flags (all `false`) across `all-recipes.json`. Default posture is **everything unpublished until verified** — this is what lets the corrected-but-unverified content sit safely on production (§14) while English is published recipe-by-recipe.
- **Multi-language editing.** §7 originally described an "EN reference | AR editable" two-column editor. The editor now edits all three targets (FR / AR / HY) via a language selector; `buildEditableFieldPaths(recipe, lang)` (`recipes-app/src/fieldUtils.js`) determines which fields are editable for the selected language and `<RecipeReplica>` renders reference + editable columns for that target. The API, schema, and `fieldPath` grammar were already language-agnostic (§0.5), so this was a UI change only — no data-model or endpoint change.
- **RTL recipe-page step numbers (fix).** Ordered-list step numbers on Arabic recipe pages rendered wrong — numeral/period order reversed (".6" instead of "6.") and pushed to the wrong side. Fixed in `assets/css/recipes.css` by rendering the instruction list with Eastern Arabic-Indic numerals (`list-style-type: arabic-indic`) and removing `direction: ltr` from the `::marker` rule (that rule, confirmed in the user's real Edge/Chrome, was causing the misplacement). **The rendering authority for RTL is the real browser, not headless** — headless Chrome could not reproduce the bug at all. This is a recipe-page concern distinct from the broader `body[dir="rtl"]`-vs-`html[dir]` launch blocker still tracked in §11.
- **Recipe variations render (feature).** The recipe-page template now emits a `recipe-section recipe-variations` block after instructions (commit `8dfa396`), gated on `isPublished`. It joins each variation's `name.{lang}` as a sub-heading and shows `note.{lang}`, rendering a variation only for a language with a translated note (skip-if-untranslated; heading falls back to the English name). Mirrored in `recipePageHtml.js`. `section_variations` was added to `ui-strings.json` and the Google Sheet. Closes the §11 pre-publish gate and frees `bulgur-cherry-custard` and `bulgur-carrot-pineapple-salad` to publish.
- **Operations pulse banner (demo) for approvers.** `recipes-app/src/OpsBanner.jsx` renders a slim strip at the top of the admin dashboard, above the UI Strings / Recipes tabs (its own mount point, `#ops-banner-root` in `admin/index.html`, rendered by `main.jsx`), for the `approver` role only (the intended approver is Vartan): order backlog with a 6-week sparkline, a due-date pressure gauge for the next order (remaining MT ÷ run-rate vs days until due; green ≥1 day early, amber within ±1 day, red >1 day late, always with an icon + label), and durum wheat days-of-cover against a reorder point. It links to `/admin/ops.html`, the full demo operations snapshot (`noindex`). **Every figure is illustrative sample data, labelled "Demo data" in the UI** — it's a teaser of what a live BI view could do, not a feed. Keep the label until real order/production data is wired in. Styles: the `.ops-*` block at the end of `admin/admin.css`.
- **In-store sales panel from Clover (sandbox now, live later).** `admin/ops.html` has an "In-store sales · Clover" panel: six-week revenue, orders, average basket, units, a weekly revenue chart and top products. It calls `GET /api/ops/clover-sales` (`netlify/functions/clover-sales.js`, approver-only), which reads orders server-side and returns aggregates only — the Clover token never reaches the browser. Summary logic lives in `netlify/functions/_shared/cloverSales.js` (pure, unit-tested in `tests/ops/cloverSales.test.js`). **Environment (Netlify + local `.env`):** `CLOVER_API_TOKEN`, `CLOVER_MERCHANT_ID`, optional `CLOVER_API_BASE` (defaults to the North America sandbox, `https://apisandbox.dev.clover.com`). While the base is the sandbox, responses are flagged `mode: "sandbox"` and the panel says "Sandbox · demo data"; switching to the store's real account means `CLOVER_API_BASE=https://api.clover.com` plus a production token from a Clover app the store approves (read-only Orders/Inventory), after which the panel says "Live" and counts only paid orders by Toronto local day. Without the variables the panel shows "Clover isn't connected yet" rather than failing.
  - **Sandbox tooling (run on a machine that can reach Clover):** `scripts/clover-sandbox-check.js` (read-only connection check; prints merchant name and country — use the **CA** test merchant so behaviour matches the real storefront), `scripts/clover-sandbox-seed.js` (populates the sandbox; `--dry-run`, `--reset`; refuses any non-sandbox base), `scripts/clover-checkout-test.js` (Hosted Checkout test, see §11). The old `unstyled-payment-integration` prototype pointed at `sandbox.dev.clover.com` — the dashboard website, not the API — which is why it never connected.
  - **Demo catalogue and dates.** Seeded products follow the real line: *Shirag Bulgor* (brand on the bags) × Soft Wheat Fine/Medium/Coarse/Extra Coarse and Red Wheat Fine/Medium/Coarse (shehirian.com/Products) × 1Kg/2Kg/5Kg/25Kg, plus *Mr. Falafel Mix* 10 lb and case of 5 × 10 lb (read off the site's product photo) and a 5 lb bag (**size estimated**, not confirmed). Prices are placeholders. Clover can't backdate orders through its API, so each demo order's title carries the day it represents (`demo:YYYY-MM-DD`); sandbox mode buckets by that tag, live mode ignores it.

- **Demo certifications removed (2026-09-29).** The homepage "Our Certifications" section, the hero badges and nav link, the four `/<lang>/certifications/*.html` pages and the certifications JSON-LD (which told search engines the company was *Certified Organic* and *Halal Certified*) are no longer built. Only one real certification is believed to exist. Source files stay in the repo; `SHOW_CERTIFICATIONS=true` builds them again. Old URLs 301 to the language home page (`netlify.toml`).
- **About sections on the brand product pages (2026-09-29).** `/<lang>/products/shirag.html` gets *About Bulgor* and `/<lang>/products/mr-falafel.html` gets *About Falafel*, each with a Nutrition Facts panel. Content lives in `sections/productAbout/productAbout.json`; text and values are from the original shehirian.com (About Bulgor, About the Company, Products, NutFactBulgor, NutFactFalafel). "Hitittes" on the old site corrected to "Hittites". The one-line falafel description is general wording, not from the old site (it had no falafel text). fr/ar/hy are our translations.

- **Three recipes from the original shehirian.com (2026-09-29).** `basic-bulgor-pilaf` (side), `shirag-tabulee-salad` (salad) and `seenee-quefteah` (main, **third featured recipe**). Text follows the old site with light copy-editing; fractions recovered by decoding the pages as Windows-1252. English published; fr/ar/hy empty, for the translation tool. Photos (19) in `assets/img/recipes/<slug>/`; Seenee Quefteah's card uses `card.jpg`, a centred zoom of the finished tray. How they relate to existing recipes: Basic Pilaf sits between `how-to-cook-bulgor` and `armenian-pilaf`; the website Tabulee differs from the booklet `tabulee-salad` (fine Bulgor, 1 cup parsley, lemon, no radish); Seenee Quefteah is the baked tray dish and is distinct from `raw-meat-platter` (chi kufta), though both use the same kneaded meat-and-Bulgor mixture. Two items in the Seenee ingredient list come from its steps with no amount given on the old site: olive oil for the pan and butter for the top.
- **Recipe-page meta (2026-09-29).** Only filled values are shown (no empty "Prep Time:" labels), yield added; same in the admin preview (`recipePageHtml.js`).

---

## 11. Risks & open items

- **Layout drift** (replica vs `generate-index.js`) — parallel+documented in v1; shared module v2.
- ~~**Concurrency**~~ — **closed.** Batch approve applies the conflict guard per edit (§6); conflicting
  edits are marked `conflict` and reported, the rest ship in one commit. With a single approver
  this is rare in practice, but the guard — and the separate idempotency guard for partial-failure
  retries — is real, not aspirational; both are covered by the scratch-branch integration test.
- ~~**No conflict detection in Phase 4's preview**~~ — **closed by design, not by building it into
  the preview.** `GET /api/recipes/preview` (§4) stays a plain live-vs-proposed read, no conflict
  check — that check lives entirely in the approve action's step 1 (§6), which is where it
  actually needs to gate a write. Listed here only as a pointer now that Phase 5 exists; nothing
  left to do.
- **Array structural edits** — out of v1 scope (index `fieldPath` assumes stable arrays).
- **GitHub token** — fine-scoped `contents:write`, one repo, Netlify env only.
- **Identity role assignment** — confirm how `translator`/`approver` get set on Identity users;
  the whole gate depends on it. (`translator` already works today.)
- **`preview` cost** — reads `all-recipes.json` + all pending edits each call; fine at this scale.
- ~~**Structured audit trail**~~ — **closed.** git commits had the content history but not
  structured attribution (who/when per field, queryably). `edit_log` (§5), written at approval time
  (§6), closes this: one append-only row per shipped field, keyed to the commit SHA that shipped it.
- **LAUNCH BLOCKER — RTL dead on live Arabic pages** (site bug, not the admin tool): `dir` is set on
  `<html>`, never `<body>`, on deployed recipe pages, so every `body[dir="rtl"]` rule in `style.css`
  is dead — found while verifying the Preview view mode against a real page (§7). Tracked and parked
  on `fix/rtl-dir-attribute` (off `translation-pipeline`); not fixed yet. Must resolve before launch. (Distinct from the recipe-page ordered-list *step-number* RTL fix that landed this segment — §10.1 — which addressed marker/numeral rendering, a different RTL concern from these dead `body[dir="rtl"]` rules.)
- ~~**LAUNCH GATE — developer-facing scaffolding in the approver UI**~~ — **closed by Phase 5.**
  The inert Approve button's blunt "ships in Phase 5 — not implemented yet" `title` and the static
  conflict-deferral note are both gone — replaced by the real confirm gate and the real,
  server-reported conflict count (§6, §7). Nothing developer-facing left on this screen to strip.
- **DEFERRED — Retire fossils + make `main` the real production branch (rescue unique work
  first).** Repo-hygiene task, not started; parked here so it doesn't get interleaved with content
  work. Current confusing state: `translation-pipeline` **is** production (Netlify Production
  Branch setting = `translation-pipeline`, confirmed; the `GITHUB_BRANCH` Production-context env
  var is also set to `translation-pipeline`). `main` is a dead GitHub-Pages-era fossil — confirmed
  a strict git ancestor of `translation-pipeline` (0 commits ahead, 66 behind), zero unique
  content. `shehirian-site` is a fossil repo still connected to Netlify. The branch names mislead:
  `main` looks like production but is dead; `translation-pipeline` looks like a working branch but
  is the actual trunk. A read-only branch inventory has already been completed and established
  exactly what's safe to delete vs. what holds unique, irrecoverable work.
  - **Step 1 — rescue unique work BEFORE any deletion.** Two branches hold work that exists
    nowhere else and would be permanently lost if deleted:
    - `unstyled-payment-integration` — the Clover POS integration prototype (commit `1b7da97`): a
      Next.js app under `payment-integration-prototype/` with `lib/clover.ts`, Clover
      order/inventory API routes, plus Shopify Shipping and Amazon FBA fulfillment code. 14 unique
      commits. High value — genuinely reusable integration work. Preserve it (recommended:
      annotated git tag e.g. `archive-clover-poc`, or rename to `archive/clover-poc`) before
      deleting.
    - `styled-v1-recipe-click-tracking` — a custom self-hosted recipe click-tracker (commit
      `78c4132`): `assets/js/recipe-click-tracker.js` + `netlify/functions/track-recipe.js` +
      docs (`TRACKING_README.md`, `TRACKING_IMPLEMENTATION_SUMMARY.md`). **Not** StatCounter —
      custom-built. 4 unique commits. Preserve (tag/archive-rename) before deleting.
    - (Note: no StatCounter exists anywhere in the repo — that memory was likely this custom
      click-tracker, or something pasted directly into a hosting panel that was never
      version-controlled. Nothing to rescue there.)
  - **Step 2 — glance at, then decide on:** four `origin/copilot/*` remote branches carry a few
    unique commits each (GitHub Pages deploy-workflow fixes + a recipe JSON-LD fix). Low value, but
    check the JSON-LD fix in case it's still relevant to current recipe JSON-LD before deleting.
    Keep or delete after a look.
  - **Step 3 — safe to delete** (inventory-confirmed zero unique content, each proven via
    `merge-base --is-ancestor` plus tree diffs): `main`, `client-visual-tweaks` (identical SHA to
    `main`), `mobile-and-design-fixes`, `styled-v1` (strict ancestor of production, fully
    absorbed), `gh-pages` (generated build output, not source). `modular-v1-unstyled`'s commits
    are all also reachable via `unstyled-payment-integration`, so it's safe to delete once that one
    is rescued.
  - **Step 4 — rename `translation-pipeline` → `main`** to fix the naming, after the fossil `main`
    is deleted: `git branch -m translation-pipeline main`, push, delete the old remote branch, and
    set Netlify's Production Branch **and** the `GITHUB_BRANCH` Production env var to `main`.
    Disconnect the fossil `shehirian-site` repo from Netlify.
  - **CRITICAL FOOTGUN — reference sweep.** Step 4 is **not** just a branch rename. Every reference
    to the string `translation-pipeline` in code/config/docs must be updated or things break —
    notably the `GITHUB_BRANCH` fallback default (likely `|| 'translation-pipeline'`) in the
    approve function, `scripts/dev-server.js`, `LOCAL_DEV.md`, this spec, and any tests. Do a full
    `translation-pipeline` search as the first action of Step 4 and work through every hit.
  - **Preserve:** `test/phase5-scratch` is load-bearing for local dev — do **not** delete it as
    part of this cleanup.
  - **Why deferred:** this is production-pipeline-affecting. Do it as its own focused task with
    post-rename production-deploy verification (confirm the live site builds green from the
    renamed `main`), not interleaved with content work.
- **DEFERRED — Post-launch: anonymous per-recipe-per-language "want this translated" demand
  counter on coming-soon pages**, to prioritize Arabic/Armenian translation order by actual
  demand. Count-only — **no email/PII/notifications** (avoids consent/obligation surface — a
  demand signal doesn't need to know who asked, and adding a "notify me" surface would create an
  obligation this tool has no mechanism to fulfill). Adapt from the rescued
  `styled-v1-recipe-click-tracking` click-tracker (§11 Step 1 above — the custom self-hosted
  recipe click-tracker, not StatCounter): same pattern, public button → Netlify function → Neon
  counter, keyed by `recipe_slug` + `lang` instead of the tracker's original key. Build once
  there's real traffic to feed it — collects nothing useful until the published-flag feature is
  actually launched and coming-soon pages are getting real visits. Tied to the click-tracker
  rescue in the fossil-cleanup task above, since it's the reason that branch is worth preserving
  rather than just archiving as reference.
- **DEFERRED — Recipe images.** Most recipes currently lack images. The site needs to (a)
  source/create images and (b) render with-image and without-image page formats consistently
  across all recipe pages. Significant content + rendering work with a content-sourcing question
  (where images come from) — matters substantially for recipe-site appeal and SEO. `recipe.image`
  is already wired into the published-flag rendering (both the real recipe page and the coming-soon
  watermark degrade cleanly with or without one — generate-index.js's `buildRecipeImageHtml`), so
  the rendering half is a non-issue once images exist; what's deferred is actually sourcing them
  and any per-recipe editorial work that implies. Scope separately as its own project.
  **Update 2026-09-29:** the three recipes from the original shehirian.com now carry its photos
  (300×200, the only size on the old site; Vartan's originals not located). Added `stepImages`
  (photo under a step) and `cardImage` (card title-band background). The other 40 still have none.
- ~~**PRE-PUBLISH REQUIREMENT — Variations do not render on recipe pages (template gap)**~~ —
  **closed (commit `8dfa396`).** The recipe-page template now renders a `recipe-section
  recipe-variations` block after the instructions section, gated on `isPublished` like the other
  sections (§10.1). It iterates `recipe.variations`, joins each variation's `name.{lang}` as a
  sub-heading and shows `note.{lang}` as the body, and renders a variation only for a language that
  has a translated `note` — so non-English pages omit it rather than show English text or a blank
  sub-section (skip-if-untranslated; the heading falls back to the English name(s)). Mirrored in the
  admin preview replica (`recipePageHtml.js`). The `section_variations` UI-string was added to
  `ui-strings.json` (en/fr filled; ar/hy provisional) **and to the Google Sheet**, so the production
  Sheet-sync build keeps it. `bulgur-carrot-pineapple-salad` and `bulgur-cherry-custard` are now
  free to publish.
- **FIXED 2026-12-14 — `formatDuration` showed English durations on FR/HY.** The built pages
  (`generate-index.js`) and the homepage section (`sections/recipes/render.js`) already had FR
  and HY wording; the admin preview copy (`recipes-app/src/formatDuration.js`) still only
  special-cased `ar`, so the admin tool's Preview and replica showed FR/HY times in English. All
  three copies now match, carry 60+ minutes into hours (`PT65M` reads `1 h 5 min`), and
  `tests/unit/formatDuration.test.js` checks every copy in all four languages.
- **TESTED 2026-09-29 — works in the Canadian sandbox; confirm production with the Clover rep.** The CA test merchant offers Ecommerce API tokens (type "Hosted checkout"); `scripts/clover-checkout-test.js` created a checkout session, a sandbox test-card payment went through, and Clover recorded a paid (`locked`) order for the exact cart total ($18.97). So the "US-only" region table looks outdated, at least for the sandbox. Remaining: ask the store's Clover rep to enable Hosted Checkout (ecommerce) on the live account and quote online fees. The ecommerce private key lives only in local `.env` (`CLOVER_ECOMM_PRIVATE_KEY`); nothing on the site uses it yet.
  Original question, kept for context: **Can the store take online payments through Clover in Canada?** Needed for the "order online, pick up in store" pilot (or shipped orders). Clover's docs conflict: the Hosted Checkout page lists the US and Canada, but the region-features table lists the Ecommerce API (which Hosted Checkout is part of) as US-only. Test it on the Canadian sandbox merchant with `scripts/clover-checkout-test.js` (needs the merchant's Ecommerce private key from Settings > Ecommerce > Ecommerce API tokens — if that setting is missing for a Canadian merchant, that is the answer), then confirm with the store's Clover rep before pitching it. Fallback if Clover can't: take payment with a processor that supports Canada (e.g. Stripe) and push the order into Clover via the Orders REST API, which isn't region-restricted — the shopkeeper's side stays the same, at the cost of a second set of fees and a second account.

---

## 12. What's reused vs. new (at a glance)

| Concern              | ui-strings (exists)                    | recipes (build)                          |
|----------------------|----------------------------------------|------------------------------------------|
| Auth / role gate     | `trigger-sync` check                   | **same helper, extracted**               |
| Staging area         | Google Sheet                           | **Postgres pending store** (new)         |
| Editing surface      | the Sheet                              | **React replica editor** (new)           |
| Diff                 | `fetch-preview` (live vs Sheet)        | live vs (committed + pending) — same shape|
| Diff UI              | `renderDiff` table                     | **reused**                               |
| Approve              | fire build hook                        | **commit JSON, then** build hook         |
| Deploy confirm       | poll `metadata.json`                   | **reused**                               |
| Source of truth      | Google Sheet                           | `all-recipes.json` (repo)                |

---

## 13. Résumé framing

- "Designed and built a **REST API** with **role-based auth** and a batch **review/approval**
  workflow" — the hand-written functions over Postgres.
- "**Postgres** data layer" — modernization arc onto existing Oracle/PL-SQL depth.
- "Handled **connection pooling for serverless** functions against Postgres" — Neon HTTP driver.
- "**Git-triggered rebuild** pipeline — approvals commit to the source repo and drive a static
  redeploy" — clever reuse of existing infra as the review + deploy layer.
- "**RTL-aware translation UX** rendering an editable replica from the same source the static
  build consumes" — the architectural insight (data is truth, page is a view).
- "Extended a **governance dashboard** to handle a second content type, choosing the right
  backend per data shape (Sheets for flat strings, Postgres for structured recipes)" — judgment.

---

## 14. Content strategy — authentic recipe set (2026-09-03)

Recorded after a scan-vs-JSON reconciliation of `all-recipes.json` against the source scans in
`sections/recipes/scans` (`ShehirianBulgorRecipes-3-6.pdf` = pp.2–6 rescans;
`recipesPGs7-18.pdf` = pp.7–18, skips 13–14; `page13and14.pdf` = the only source for pp.13–14 —
**not** an overlap/duplicate of anything in the 7–18 file, contrary to an earlier assumption). This
section is the record of what's authentic, what's fabricated, and the decisions that follow —
kept separate from the dashboard-build risk log in §11 because it's a content question, not a
tool-build one.

**The scans hold 40 headed recipes + 5 named sub-variants** (the Bulgor Cherry Custard fruit
substitutions on p.17) — 45 distinct named items. The pre-cleanup `all-recipes.json` had 44 slugs.
Reconciling the two directions (every slug traced to a scan heading or flagged as unsourced; every
scan heading traced to a slug or flagged as unrepresented) found:

- **38 slugs** map cleanly 1:1 to a scan heading (authentic).
- **1 slug** (`bulgur-carrot-raisin-salad`) is a legitimate scan-authored variation of another slug
  (`bulgur-carrot-pineapple-salad`), not an independent recipe — see the variation rule below.
- **4 slugs** have no scan source anywhere and read as AI-invented: `bulgur-wheat-salad`,
  `classic-tabbouleh`, `hearty-bulgur-pilaf`, `spiced-lentil-soup`. (`classic-tabbouleh` also
  duplicates a fifth slug, `tabbouleh-salad`, near-verbatim — see below.)
- **1 slug** (`bulgur-garden-salad`) is an unresolved, low-confidence link to the scan's plain
  "Bulgor Salad" (p.6) — shares only the "2 hard-cooked eggs" detail, everything else differs.
  Unresolved as fabricated-vs-heavily-rewritten; not acted on structurally, see Part 2 log below.
- On the scan side: of the 40 headed recipes, 1 (the plain "Bulgor Salad," p.6) has no confident
  slug — the same open item as `bulgur-garden-salad` above, from the other direction. The 5 named
  Bulgor Cherry Custard fruit sub-variants (Apricot, Blueberry, Boysenberry, Pineapple, Peach) have
  **zero** slug representation.

Full recipe-by-recipe mapping, confidence ratings, and the fidelity assessment (which recipes are
faithful vs. altered vs. rewritten) live in session notes, not duplicated here — this section
records the *decisions*, not the working detail.

### Uniform variation rule

When the scan phrases a recipe as **"substitute X for Y in the above recipe"** (rather than giving
it a full standalone ingredient/method list), it is recorded in `all-recipes.json` as a **noted
variation on the base recipe** — never as its own slug/page. Reasons: (1) SEO — a near-duplicate
page competing with its own base recipe is duplicate content, not new content; (2) consistency —
the base recipe's full method still applies, so splitting it into a separate "recipe" with a
sparse or copy-pasted ingredient list misrepresents what the scan actually says.

This rule is retroactive and prospective:
- **`bulgur-carrot-raisin-salad`** (currently its own slug) is being collapsed into
  `bulgur-carrot-pineapple-salad` as a variation note — mechanical retirement done in this pass
  (Part 2 below); the variation text itself is scan-sourced and left for direct entry from the
  scan.
- **The 5 Bulgor Cherry Custard fruit variants** (p.17: "Substitute 1 can (1 lb.) of any of these
  fruits for the 1 can (1 lb.) red sour pitted cherries in the above recipe") will be added as
  variation notes on `bulgur-cherry-custard`, not as five new slugs. Not yet done — scan-sourced,
  pending.
- **Any other instance found in the scans** going forward (translation work, not this pass) should
  be checked against this rule before being given its own slug.

### Spelling convention: "Bulgor" (2026-09-04)

**Authored English prose uses "Bulgor" (capital B — Shehirian family / booklet spelling), never
the common "bulgur."** Transcribed content preserves the scan's spelling (also "Bulgor" — the
booklet itself always capitalizes it, brand-name style, even mid-sentence). Applies to all
descriptions, About/intro content, and any other composed prose. Enforced in a full audit pass
(2026-09-04): ~193 case-insensitive "bulgur" occurrences in `all-recipes.json` were categorized by
context — composed English prose (`title.en`, `description.en`, `keywords.en`) was corrected to
"Bulgor" throughout (88 instances, 38 recipes); everything else was deliberately left alone:
slugs, transcribed `ingredients.en`/`instructions.en` (a "bulgur" surviving there is a signal of
un-verified content — see the flagged list in that pass's report, not duplicated here), and every
non-English field (translation spelling is its own later question). Full per-instance detail is in
that session's report, not the repo.

**UI/chrome sweep (2026-09, `27fc4c9`).** The 2026-09-04 audit covered `all-recipes.json` only. A follow-up sweep applied the same "Bulgor" rule to public-facing site chrome outside that file: `welcome.html` (logo `alt`, footer), the four certification pages (`certifications/*.en.html` body copy), the all-recipes page intro + `meta description`, the homepage "Our Companies" blurb (`sections/ourCompanies/ourCompanies.en.json`), and the Shirag product descriptions (`shirag-products.html`). The Shirag descriptions are scraped verbatim by `generate-index.js` as **exact-match dictionary keys** (`productTextTranslations`) supplying the FR/AR/HY text, so the matching English keys in `generate-index.js` were updated in lockstep — otherwise the FR/AR/HY lookups would have silently fallen back to English. `ui-strings.json` already used "Bulgor" throughout (Sheet-synced, untouched). SEO-sensitive strings (meta/intro/product copy) were defaulted to "Bulgor" but stay flagged for the brothers' spelling decision (item 5 below). Committed on `translation-pipeline` as `27fc4c9` — **local-only, not yet pushed** at time of writing.

**Slug spelling — deferred, do not change during content work.** Slugs currently mix "bulgur" and
"bulgor" (e.g. `bulgur-salad` vs. `scalloped-bulgor-with-wieners`). Unlike prose, this is a
URL/SEO-affecting decision, not a content-fidelity one — and the common spelling ("bulgur") is
actually the *better* one for slugs, since it matches what people actually search, giving the
common-spelling URLs a small SEO edge the brand-spelling ones don't get. So standardizing slugs
toward "bulgur" — or simply leaving the current mix — may be preferable to forcing everything to
"bulgor." Do not change slugs during content/translation work; this is a deferred, deliberate
URL/links/code-references decision, listed in the brothers' decision list below.

### Editorial-correction policy (2026-09-06)

Obvious errors in the original booklet (clear typos) may be corrected in transcription, but
**only at the user's explicit direction** — Claude flags candidates, the user decides each; Claude
never silently corrects. Two examples already handled this way: `scotch-broth`'s "skin off all
fat" → "skim off all fat" and "curry power" → "curry powder" (the latter already spelled correctly
in the same recipe's own ingredient list) — both flagged during transcription, both fixed only
once the user confirmed each. Brand/proper-term casing (**Bulgor**, **French**, **Swiss**) is
normalized to the standard/brand convention wherever it appears inconsistently in transcribed
content, on the same user-confirms-first basis — see `chefs-bulgur-salad`, where the scan itself
inconsistently cased "bulgor"/"french"/"swiss" mid-recipe.

### Instruction formatting (2026-09-10)

Prefer short, discrete, sequenced steps (one action or tight action-group per step) over long
compound prose blocks. This matches the booklet's own `[action]: [ingredients]` step structure,
reads better on the recipe pages, and translates more cleanly — short simple sentences reduce
translation ambiguity/error, especially for the AR/HY re-translation and RTL rendering. Applies to
reconstructions and any future instruction work.

### Recipe-set changes made this pass (Part 2 — mechanical only, no scan-sourced content written)

- **Removed** (fabricated, no bulgur, no scan basis): `spiced-lentil-soup`.
- **Removed** (fabricated/duplicate, no scan basis): `bulgur-wheat-salad`, `classic-tabbouleh`.
- **Parked**, then **dropped** (2026-09-25): `hearty-bulgur-pilaf` — see item 4 in the brothers'
  list below.
- **Parked as a placeholder** (`published: false`, inline "TO BE REPLACED" note), not deleted,
  because the replacement is scan-sourced content that is the user's task: `tabbouleh-salad` → to
  be replaced by a user-built `tabulee-salad` from p.5 ("TABULEE SALAD").
- **Parked as a placeholder** (`published: false`, inline note), same reason: `bulgur-garden-salad`
  → to be replaced by a user-built `bulgur-salad` from p.6 ("BULGOR SALAD").
- **Parked as a placeholder** (`published: false`, inline note): `bulgur-carrot-raisin-salad` → to
  be collapsed into `bulgur-carrot-pineapple-salad` as a variation; variation text to be written
  from the p.5 scan by the user.
- **Not created** (scan-sourced, user's task, no action taken): the 5 Bulgor Cherry Custard fruit
  variants as variation notes on `bulgur-cherry-custard`.

Exact per-item mechanics (why some were deletable outright and others had to stay as
build-coherent placeholders) are in the Part 2 commit and its report.

### Deep-comparison verification pass, corrections, and production merge (2026-09)

After the reconciliation (Parts above) settled *which* recipes were authentic, a separate page-by-page **deep-comparison pass** verified the *content* of every recipe against the source scans. This was necessary because the entire corpus is unverified machine (Gemini) output, and spot-checks had already surfaced meaning-changing alterations on a bulgur company's own recipes: bulgur silently dropped from recipes (e.g. Royal Soup — where the bulgur is the point), lamb→beef substitutions, fabricated recipes, dropped techniques and alternative methods, fabricated Celsius conversions, fabricated prep/cook times, and silently truncated time ranges.

Key finding: **triage "CLEAN" verdicts proved unreliable.** Every triage-CLEAN recipe that was then deep-checked (pages 7–9 especially) still held real corruption — dropped ingredient words, "bulgur" where the scan says "Bulgor", dropped alternative methods, a bake-time range collapsed to its low end (an under-baking risk if followed literally). So all ~41 recipes were deep-compared against the scans rather than trusting triage, and the gutted ones were reconstructed from the scans. The pass is **complete**.

Correction conventions applied (all at the user's per-item direction — Claude flags candidates, the user rules on each; Claude never silently corrects):
- **Verbatim content, relaxed punctuation** — transcribe the scan's wording; readability-only commas/colons/semicolons already present are kept and flagged, never silently added.
- **Fabricated data removed** — Celsius conversions not in the booklet, and prep/total times invented from nothing, are cleared.
- **Ranges preserved, never collapsed** — a stated "3/4 to 1 hour" stays a range; the structured `prepTime`/`cookTime`/`totalTime` fields are left **empty** for range-only or multi-stage timings, with the timing carried in the instruction text instead (fraction-of-hour → minutes is fine).
- **Odd layouts normalized** to the standard ingredient/instruction structure; sequenced discrete steps preferred over compound prose (per the 2026-09-10 instruction-formatting note above).
- **Traditional-name candidates** flagged for the brothers, never renamed (e.g. `raw-meat-platter` ≈ çiğ köfte / "Chee Kufta") — see `sections/recipes/traditional-name-candidates.md`.

Supporting docs from this work live in the repo alongside the recipes: `sections/recipes/booklet-intro.md`, `sections/recipes/traditional-name-candidates.md`, `sections/recipes/altered-recipes-discrepancy-log.md`.

**Merged to production, staged behind flags.** The corrected content was merged into `translation-pipeline` (`041c8a2`), but every recipe stays **unpublished** (`published` all-`false`) so corrected-but-unverified content does not surface publicly (see the published flag, §10.1). English was then published: `royal-soup` and `armenian-style-lentil-soup` first (commits `1b4242e`, `032f4e3`), then **all remaining English recipes** once the variations-render gap closed (`8dfa396`) and a pre-publish sanity sweep came back clean (`5fe9208`, 2026-09-25) — **English is fully published (40/40)**. FR/AR/HY remain unpublished pending re-translation.

**Scan sources — keep all three files, do not consolidate or delete** (too risky): `ShehirianBulgorRecipes-3-6.pdf` (pp.2–6 rescans), `recipesPGs7-18.pdf` (pp.7–18, skips 13–14), `page13and14.pdf` (the only source for pp.13–14).

**Re-translation still owed.** The corrections above are to the **English source only**. FR/AR/HY were machine-translated from the *old, corrupted* English and additionally carry the artifacts in the brothers' list below, so a re-translation pass (from corrected English, folding in the re-sequencing) is still outstanding for every non-English field before any FR/AR/HY recipe can publish.

### Decisions for the Shehirian brothers (brief once, comprehensively)

1. **Armenian needs a full retranslation, not a review pass.** Frame it to them as a corruption
   fix, not a quality check — the `hy` fields contain literal dictionary-substitution artifacts,
   not just awkward phrasing. Concrete evidence sitting in the current JSON: the English substring
   `"oil"` inside unrelated English words has been naively substring-replaced with the Armenian
   word for oil, producing garbage like `"hard-bձեթed ձուs"` (intended: "hard-boiled eggs" —
   "boiled" contains "oil" as a substring, which is what triggered the bad replace) sitting
   alongside *correctly* handled instances elsewhere in the same file (`"2 hard-եփելed ձու"`,
   using the real word for "boiled/cooked"). Inconsistent, automated, and not fixable by
   spot-editing — the whole `hy` column needs redoing.
2. **Arabic numeral preference — open decision, needs their call.** Current `ar` fields mix Western
   digits (4, 1/2, 6-8…) into Arabic script throughout. Ask whether they want Eastern Arabic-Indic
   numerals (٤, ١/٢) instead, for step numbers and quantities, before the Arabic pass is treated as
   final.
3. **Confirm Armenian numeral convention.** `hy` fields currently also use Western digits
   throughout. Unlike Arabic, Armenian typography doesn't have a live Eastern-numeral alternative
   in general use — this is very likely already correct — but get an explicit confirmation from the
   brothers rather than assuming, since it's being asked in the same breath as the Arabic question.
4. ~~**`hearty-bulgur-pilaf` — keep or drop?**~~ — **resolved: dropped (2026-09-25), not put to the
   brothers.** It has no source in the booklet and was never published, so it isn't part of the
   family collection and there's nothing for them to decide — asking would have meant explaining
   where it came from. Removed from `all-recipes.json` along with its generated JSON-LD files.
5. **"Bulgor" vs. "bulgur" for SEO/discoverability.** Recommendation: use "Bulgor" as the
   brand/heritage spelling (brand name, headings, recipe content — authenticity), **and** include
   the common "bulgur" spelling in descriptions/searchable text/meta (discoverability — "bulgur" is
   overwhelmingly the more-searched term; using only "Bulgor" would make the site hard to find).
   Decision for the brothers: how *visible* should the common "bulgur" be —
   (a) woven visibly into descriptions, e.g. "Bulgor salad (bulgur wheat)…", or
   (b) kept only in invisible meta/keywords so visible text always shows "Bulgor"?
   Both work for SEO; it's a brand-voice comfort call. Once decided, a later authored-content pass
   adds the common spelling accordingly. (Separate from, but related to, the slug-spelling question
   above — that one's about URLs, this one's about visible/meta text.)
6. **`bulgur-cheese-casserole` — unused tomatoes, apparent booklet omission.** The booklet lists
   "1 (15 oz.) can tomatoes" as an ingredient, but the instructions never use it — only Bulgor,
   mushrooms, green peppers, onion, salt, and pepper get blended and layered. Preserved as-is
   (faithful to the booklet); not guessed at or dropped. The brothers may know the intended use
   (most likely a dropped step) — confirm whether/where the tomatoes should be incorporated.
7. **`persian-pilaf` — broth quantity underspecified in the booklet.** The recipe uses broth in
   two places: the Bulgor is cooked in "boiling broth" (no amount stated), then drained; separately,
   "1 cup of broth" is poured around the edges of the meat before baking. It's unclear whether that
   1 cup is fresh/additional or reserved from the drained Bulgor-cooking broth, and the total amount
   of boiling broth needed is never stated at all. Kept faithful to the booklet — no quantity was
   invented for either use. The brothers may know the family's actual practice here.
8. **`white-bread-with-bulgor` assembly sequence.** The booklet's terse column layout was interpreted
   as — stir the milk into the yeast mixture; sift together the flour, salt, and sugar; reserve 1/4
   cup of the flour mixture; add the remainder to the yeast mixture with the cooked Bulgor. This is
   our reading of an ambiguous terse layout (the conventional bread sequence, and the one internally
   consistent with reserving dry flour). The brothers may not have made this specific recipe, but if
   they have, confirm this matches the family's intended method.

9. **Online ordering with in-store pickup (for Vartan).** Suggested wording: *"I know you're still
   weighing whether online orders are worth it. There's a middle ground that avoids shipping
   altogether: customers order and pay on the website, then pick up at the store. It runs through
   the Clover system you already have — online orders land in Clover like any other sale. I've
   tested it on a Clover practice account set up like your store, and it works. All it would take
   is asking your Clover rep whether online payments ('Hosted Checkout') can be turned on for your
   account, and what the fees would be."* Basis: the Canadian sandbox test in §11 (2026-09-29).
   The practice account is a test merchant under Laurence's own Clover developer login — not
   theirs. If the rep says no, the fallback is a separate payment processor feeding orders into
   Clover (§11).
10. **Nutrition facts and the falafel range.** The nutrition panels now on the Shirag and Mr. Falafel
   pages are copied from the old website. Ask whether they still match what's printed on the bags
   today. Also ask what the Mr. Falafel range actually is: the new page lists six mixes (Small 1 lb,
   Medium 3 lb, Large 5 lb, Bulk 10 lb, Premium 2 lb, Spicy 2 lb) that don't trace to any source;
   the only confirmed pack is the box in the photo.
11. **The three recipes from the old website.** They're now on the new site with the original photos.
   Confirm: how much butter goes on top of the Seenee Quefteah; what's in the "seven spices"; and the
   two Tabulee recipes — the old website's (now "Shirag Tabulee Salad") and the booklet's — which one
   is the family's, and what each should be called. If the original full-size photos still exist,
   they'd look much better than the 300-pixel web copies.

### Answers from the brothers (2026-10-02)

Laurence's "Website questions" email to Hrach (2026-09-29) re-numbered the list above into 13
questions. Answers as relayed by Laurence, keyed to that email's numbering, with what was done:

1. **Seenee Quefteah** — butter is "a dollop" per piece; "7 Spices" is the *name* of a ready-made
   spice blend, not a list to spell out. Ingredient now reads "1 tsp 7 Spices (spice blend)";
   butter line and step now say "a dollop". *(Done.)*
2. **Tabulee** — the old website's recipe ("Shirag Tabulee Salad") is the family's; the booklet's
   `tabulee-salad` is **unpublished** (`published.en = false`). Keep the "Tabulee" spelling, not
   "Tabbouleh". *(Done.)*
3. **Full-size photos** — Vartan is looking for them. *(Waiting.)*
4. **Cheese Casserole tomatoes** — Hrach assumes they go in "with everything else"; step 1 now
   blends the tomatoes with the Bulgor, mushrooms, peppers and onion. This is the family's best
   guess, not something the booklet states. *(Done — closes brothers' item 6.)*
5. **Persian Pilaf broth** — equal parts: 1 cup Bulgor to 1 cup broth. Recipe now cooks the
   2 cups Bulgor in 2 cups boiling broth, and the ingredient line totals 3 cups (2 for the Bulgor,
   1 poured around the meat before baking — so that 1 cup is fresh, not reserved). The booklet's
   "drain" is kept verbatim; at 1:1 there may be little or nothing to drain. *(Done — closes item 7.)*
6. **White Bread sequence** — doesn't know. Our reading stands. *(Item 8 stays as-is.)*
7. **Armenian** — the family uses **Western Armenian**; the language of Armenia (and of Google
   Translate's `hy`) is **Eastern Armenian**. So re-running Google Translate would produce the
   wrong dialect. Western Armenian has its own language code (`hyw`), so carrying both is
   technically possible (a fifth language), but it doubles the Armenian translation work; the
   practical path is to make the site's one Armenian version Western, translated by a person
   (e.g. Hrach with the translator role). *(Decision pending — see item 1 above: still a full
   retranslation, now specifically into Western Armenian.)*
8. **Numerals** — Western digits for Arabic, and for Armenian as well. Already what the site
   renders; nothing to change. *(Closes items 2 and 3; TODO.md item 3 marked answered.)*
9. **"Bulgor" vs "bulgur"** — option (b): visible text always says "Bulgor"; "bulgur" lives only
   in the background. Implemented as a `<meta name="keywords">` tag on the home, product and
   recipe pages, and a `keywords` field in each recipe's JSON-LD (the recipe's own keywords plus
   "bulgur, bulgur wheat"). Note: Google ignores the meta keywords tag, so on its own this is a
   weak signal; the slug spellings (`bulgur-…`) remain the strongest hidden "bulgur" signal, which
   argues for leaving them as-is. *(Done — closes item 5.)*
10. **Nutrition facts** — still match the bags. *(Closes item 10, first half.)*
11. **Mr. Falafel range** — falafel mix in **2 lb and 10 lb bags**. The six placeholder products
   are replaced with those two. *(Done — closes item 10, second half.)*
12. **Certifications** — CFIA and HACCP. The certifications section stays off the site until it's
   confirmed which of these is held today vs. in progress, and what can be shown for each (e.g. a
   CFIA Safe Food for Canadians licence number, a HACCP certificate and its issuer). *(Follow-up.)*
13. **Online orders** — stay parked. *(Item 9 parked.)*

### Admin: Reject, and queued publishing (2026-10-02)

Requested by Laurence and Hrach after using the admin tool:

- **Reject.** The Review table has a **Reject** column beside **Include**. Ticking it strikes the
  row through and leaves it out of the approve batch; the red **Reject (N selected)** button,
  after a confirm, sets those edits to `status = 'rejected'` and writes an `edit_log` row each
  (`action = 'rejected'`, `commit_sha = null`). Nothing is committed or deployed. A translator can
  resubmit a rejected field by editing it again (the upsert resets it to pending). Endpoint:
  `POST /api/recipes/reject` → `edits-reject.js`. "Reject" was the wording both preferred over
  delete/disapprove.
- **Queued publishing.** Clicking a language pill on the Publish list no longer commits and
  redeploys. It queues a request — a row in `edits` with `field_path = 'published'` and
  `'true'`/`'false'` as the value — shown on the list as a dashed pill with an arrow. Clicking it
  again withdraws the request. Queued requests appear on the Review page (field "Visibility",
  Published / Not published) alongside translations and go live only when approved there, in the
  same single commit and deploy as the rest of the batch, through the existing conflict guard and
  audit trail. `fieldPath.js` reads `published` as the string `'true'`/`'false'` and writes it
  back as a real boolean.
- **Rejections shown to translators.** The Reject confirmation has an optional *Reason for the
  translator* box (one reason per batch, up to 500 characters), stored in `edits.reject_reason`
  and in `edit_log.note`. The rejected row stays in `edits`, and `GET /api/edits/mine` now also
  returns rejected rows — **every translator's**, not just the author's, since the point is that
  nobody resubmits the same thing. In the editor the field shows the live value with a red note
  underneath: who rejected it, the reason, and the rejected wording. The toolbar and the recipe
  list show an "N rejected" badge. Saving a new version of the field resets the row to pending
  and clears the reason; the history stays in `edit_log`. Rejected publish requests aren't shown
  to translators.
- **Schema change (must run before deploying):** `edit_log.commit_sha` is now nullable,
  `edit_log.note` and `edits.reject_reason` are new. Run `netlify dev:exec node db/migrate.js`
  once; it's idempotent.
