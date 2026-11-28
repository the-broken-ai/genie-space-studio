# Genie Space Studio for Databricks

Edit, version, validate, diff and chat with Databricks **Genie spaces** (also called Genie Agents) from VS Code.

> Unofficial community tool. Not affiliated with, endorsed by or supported by Databricks.
>
> Repository: <https://github.com/the-broken-ai/genie-space-studio> ·
> Issues: <https://github.com/the-broken-ai/genie-space-studio/issues>

> **Status:** preview. Tested with unit tests, a VS Code extension-host suite against a fake Databricks
> server, and a live run (`npm run test:live`) against one **Databricks Free Edition (AWS)** workspace with a
> personal access token. Not yet tested with OAuth, Azure, Windows or macOS.

This extension exists because Genie spaces have no usable "as code" workflow in VS Code: there is no copy/paste
between spaces, no reviewable text representation of instructions and examples, and no diff before a change goes
live. The only official path is `databricks bundle generate genie-space`, which needs a Databricks Asset Bundle
project. Genie Space Studio adds a lightweight, git-friendly loop: **pull → edit → validate → diff → push**, plus
chat and benchmark evaluation from the editor.

## Features

- Pull any Genie space to `<workspace>/genie/<slug>.geniespace.json`, in exactly the format the Databricks CLI
  writes (`bundle generate genie-space`), so files move between this extension and bundles unchanged.
- Live validation of the `serialized_space` rules (ids, sorting, uniqueness, limits, join specs, benchmarks) with
  quick fixes: **Sort collections (canonical order)** and **Generate missing/invalid ID**.
- Format the file canonically: sorted keys and collections, 2-space indent, trailing newline.
- Diff the local file against the remote space in the normal VS Code diff editor.
- Push with etag concurrency protection. The etag read just before pushing is compared with the sidecar's; when
  the space changed remotely you can show the diff, overwrite anyway (sent with the current remote etag), or
  cancel — and if Databricks rejects the PATCH anyway, overwriting re-sends it without an etag.
- Create a space from a file, clone a space into another workspace (dev → prod), and trash a space.
- A **Genie Space Studio** activity bar with two live views: **Workspaces** (profiles → spaces → instructions,
  data sources, sample questions, trusted SQL and benchmarks) and **Local Spaces** (every `*.geniespace.json`, with
  linked/unlinked state and on-demand sync status).
- A **webview chat panel** per space: streaming status, safe Markdown answers, one SQL block and result table per
  query attachment (Copy / Open in Editor / Add as Trusted SQL, sticky headers, numeric alignment), suggested
  follow-ups and 👍/👎 feedback. Cancel while it runs and start a new conversation at any time.
- Click any item in the Workspaces view to jump to the exact line in the read-only remote configuration.
- Run benchmark evaluations (Beta) and get a Markdown report with per-question status, assessment and reasons.
- No runtime dependencies: the extension talks to the Databricks REST API with `fetch`.

## Requirements

- VS Code 1.95 or newer.
- A Databricks workspace with Genie enabled, and a SQL warehouse you can use.
- **CAN EDIT** permission on a space to pull or push it: `include_serialized_space` and the update endpoints
  require it. CAN VIEW is enough to chat.
- `SELECT` on the Unity Catalog tables and metric views the space uses.
- The Databricks CLI (`databricks`) for CLI-profile authentication, or the Azure CLI (`az`) for Azure CLI auth.
  A host + personal access token connection needs neither. On Windows the extension calls `az.cmd` for Azure CLI
  profiles (the native `databricks.exe` is resolved by `execFile` as usual); it never uses a shell.

## Authentication

Workspace connections come from the Databricks CLI config: `~/.databrickscfg` plus `DATABRICKS_CONFIG_FILE`
(the environment file wins on name clashes, like the CLI). Run **Genie: Select Workspace Profile** to pick one; if
nothing has been picked yet the extension uses the profile named in `DATABRICKS_CONFIG_PROFILE`, then `DEFAULT`,
then the only profile when exactly one exists (see the status bar below).

The supported profile shapes, matching the Databricks SDKs' common cases:

```ini
# Personal access token
[dev]
host = https://dbc-xxxxxxxx-xxxx.cloud.databricks.com
token = dapi********************************

# Interactive login (OAuth U2M): run `databricks auth login --profile dev` first
[dev-u2m]
host = https://dbc-xxxxxxxx-xxxx.cloud.databricks.com

# Databricks service principal (OAuth M2M)
[dev-spn]
host = https://dbc-xxxxxxxx-xxxx.cloud.databricks.com
client_id = 00000000-0000-0000-0000-000000000000
client_secret = ********************************

# Azure service principal (Microsoft Entra ID client secret)
[prod-spn]
host = https://adb-1234567890123456.7.azuredatabricks.net
azure_tenant_id = 00000000-0000-0000-0000-000000000000
azure_client_id = 00000000-0000-0000-0000-000000000000
azure_client_secret = ********************************

# Azure CLI login: run `az login` first
[azure-user]
host = https://adb-1234567890123456.7.azuredatabricks.net
auth_type = azure-cli
azure_tenant_id = 00000000-0000-0000-0000-000000000000
```

Profiles with a PAT, OAuth M2M credentials, an Azure client secret or `auth_type = azure-cli` are signed in
directly. Everything else goes through `databricks auth token -p <profile>` with the config file the profile came
from, which covers `databricks auth login` profiles.

**Host + PAT without a CLI profile:** choose **Connect with host and PAT…** in the profile picker. The host is
stored in VS Code global state and the token in **SecretStorage** — never in settings or on disk. It appears as a
virtual profile named `host:<hostname>`; **Sign out of host…** removes the stored token.

Tokens are cached in memory until shortly before expiry (5 minute skew, refreshed no later than half-life), sent
only as `Authorization: Bearer`, and redacted from every error message and log line.

## File layout

Pulled spaces live inside the workspace, one JSON file plus a sidecar that links it to the remote space:

```
genie/
  sales_analytics.geniespace.json    # configuration, canonical format
  sales_analytics.genie-meta.json    # sidecar: spaceId, title, warehouseId, profile, host, etag, pulledAt
```

```json
{
  "description": "Ask questions about orders and customers.",
  "etag": "6f1ed002ab5595859014ebf0951522d9f4b1b0b4c3b9d5c8e2a7f6d1c0b9a8e7",
  "host": "https://dbc-xxxxxxxx-xxxx.cloud.databricks.com",
  "profile": "dev",
  "contentHash": "4d1f0c3e…",
  "pulledAt": "2026-11-28T10:00:00.000Z",
  "spaceId": "e1ef34712a29169db030324fd0e1df5f",
  "title": "Sales Analytics",
  "warehouseId": "a7066a8ef796be84"
}
```

`contentHash` is the SHA-256 of the file text at the last pull or push; the Local Spaces view uses it together with
`etag` to tell **in sync**, **local changes**, **remote changed** and **conflict** apart. The sidecar never contains
secrets. The `.geniespace.json` file is offered JSON Schema validation and is
byte-compatible with the file the Databricks CLI generates, so you can migrate to a Databricks Asset Bundle later
by copying it into the bundle's resource directory.

## Sidebar and chat

The **Genie Space Studio** icon in the activity bar opens two views.

**Workspaces** shows every CLI profile and every host + PAT connection. Profiles expand into their spaces (the
list is loaded once per profile and cached until you refresh). Each space expands into five categories —
Instructions (text instructions, join specs, SQL snippets and SQL functions), Data sources (tables, metric views
and MCP connections), Sample questions, Trusted SQL and Benchmarks — with counts in the category description.
Clicking a leaf opens the remote canonical JSON at that item. Right-click a space for Open Chat (also an inline
button), Pull to File, Diff with Local File (when a sidecar links one), Run Benchmarks, Clone, Open in Browser,
Copy Space ID and Move to Trash. The view title has Refresh, Select Profile, Connect with Host and PAT and Pull
Space.

**Local Spaces** lists every `*.geniespace.json` in the workspace and reacts to files being added, changed or
deleted. Each file shows the linked space and profile, or "not linked". The refresh button reloads the list;
**Check Sync Status** (the sync button in the view title) compares the file with the remote space and marks it
`in sync`, `local changes`, `remote changed` or `conflict`. Sync status is never computed implicitly, so expanding
the view does not call the API. Right-click a file for Push, Diff with Remote, Validate, Format, Create Space from
File (when unlinked) and Open Chat (when linked).

The status bar item is always visible once the extension is active: `$(sparkle) Genie: <profile>` for the profile
in use, or `$(sparkle) Genie: Select profile` when there is none. Both open the profile picker. Until you choose a
profile explicitly, the extension falls back to the profile named in `DATABRICKS_CONFIG_PROFILE`, then `DEFAULT`,
then the only profile when exactly one exists; with several profiles and no hint it waits for you to pick. That
fallback is recomputed from the config on activation and whenever the selection changes, and is never written to
workspace state; an explicit choice is remembered per workspace.

## Chat panel

**Genie: Open Chat** (or the inline button on a space) opens one panel per space and host, reveals it if it is
already open, and keeps its transcript when you switch tabs. The composer sends on Enter and adds a line on
Shift+Enter; the Send button becomes Cancel while Genie works. Answers show the text, a live status line with
friendly labels (`Reading metadata…`, `Waiting for the SQL warehouse…`, …), the generated SQL and description, a
result table whose numeric columns come from the manifest's `type_name`, suggested follow-up chips and 👍/👎
feedback (`POST …/messages/{id}/feedback`, with an optional comment in the API). A message with several query
attachments shows each one in order, with its own SQL, description and result table; if only one result has
expired, that block offers **Re-run query**, which calls the execute-query endpoint for its attachment. **Add as Trusted SQL to Local File** appends
the question and SQL to the linked local file (or asks which `*.geniespace.json` to use). **Export** — also
available as **Genie: Export Conversation as Markdown** — opens the transcript in a read-only Markdown document.

Webview security: the panel has a strict CSP with a per-load nonce and `default-src 'none'`, its resource roots are
limited to `media/`, the script never uses `innerHTML` (all server and user text goes through `textContent`), and
every message from the webview is validated by type guards before it reaches a command or the API.

## Workflow

1. **Genie: Select Workspace Profile** and pick a workspace.
2. **Genie: Pull Space to File** and pick a space. The file and sidecar are written under `genie/`.
3. Edit the JSON. Problems appear as you type; **Genie: Validate File** shows the full list, and quick fixes sort
   collections or generate ids.
4. **Genie: Diff with Remote** to review exactly which tables, instructions, examples, joins, snippets and
   benchmarks changed.
5. **Genie: Push Space**. The validator must pass, then you confirm a semantic summary and the update is sent with
   the sidecar's etag. The etag of the space read for the diff is checked first: if it differs from the sidecar's,
   you choose **Show diff**, **Overwrite anyway** (re-sent with the current etag), or **Cancel** before any update is
   sent; if the server rejects the PATCH anyway, the same choice appears and overwriting re-sends without an etag.

Promotion dev → prod: **Genie: Clone Space to Another Workspace** reads the source space and creates a copy in
another profile's workspace (pick the target warehouse and title). Commit the `*.geniespace.json` file instead if
you want the target configuration to be versioned and pushed deliberately.

## Commands

| Command | What it does |
| --- | --- |
| Genie: Select Workspace Profile | Pick a CLI profile, connect with host + PAT, or sign out of a stored token. |
| Genie: List Spaces | Browse spaces; pull, open in the browser, ask a question, or copy the space id. |
| Genie: Pull Space to File | Pull a space (or the active file's space) into `genie/` with its sidecar. |
| Genie: Push Space | Validate, diff and PATCH the active `*.geniespace.json` with etag protection. |
| Genie: Create Space from File | Create a new space from the active file: warehouse, title, optional parent folder. |
| Genie: Clone Space to Another Workspace | Copy a space into another profile's workspace (dev → prod). |
| Genie: Diff with Remote | Open the diff editor between the remote configuration and the local file. |
| Genie: Validate File | Run all validation rules and show the Problems panel. |
| Genie: Format File | Rewrite the active file in canonical order and formatting. |
| Genie: Insert ID | Insert a fresh time-ordered 32-hex id at the cursor. |
| Genie: Connect with Host and PAT | Add a workspace URL + token connection without a CLI profile. |
| Genie: Refresh Sidebar | Reload both sidebar views and drop the cached spaces/configuration. |
| Genie: Open Chat | Open (or reveal) the chat panel for a space, a linked file, or a picked space. |
| Genie: Ask Genie | Prompt for a question, open the chat panel and send it. |
| Genie: Export Conversation as Markdown | Write the last focused chat transcript to a read-only Markdown document. |
| Genie: Diff with Local File | Diff a workspace space with its linked `*.geniespace.json`. |
| Genie: Open Space in Browser | Open the Genie space in the Databricks workspace. |
| Genie: Copy Space ID | Copy a space id to the clipboard. |
| Genie: Check Sync Status | Compare every linked local file with its remote space. |
| Genie: Run Benchmarks (Beta) | Start an evaluation run and open a Markdown report. |
| Genie: Trash Space | Move a space to the Databricks trash after typing its title. |
| Genie: Show Log | Open the Genie Space Studio output channel (requests, status, timings; no tokens). |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `genieStudio.databricksCliPath` | `databricks` | Databricks CLI executable used for `databricks auth token`. |
| `genieStudio.azureCliPath` | `az` | Azure CLI executable used for `azure-cli` profiles. |
| `genieStudio.pollTimeoutSeconds` | `600` | How long to wait for a Genie answer or benchmark run. |
| `genieStudio.spacesFolder` | `genie` | Workspace-relative folder for pulled space files. |
| `genieStudio.requestTimeoutSeconds` | `60` | Timeout for a single Databricks REST request. |

## API stability

The Genie space management endpoints (list, get, create, update, trash) and the conversation endpoints (start,
send, get message, attachments) are **GA**. The benchmark evaluation endpoints (`eval-runs` and results) are
**Beta**: their statuses and fields can change, which is why the extension labels benchmark features "Beta".

## Privacy

- Tokens come from the Databricks CLI, the Azure CLI, or VS Code SecretStorage. They are never written to
  settings, `*.genie-meta.json`, logs, error messages or the output channel.
- The extension talks only to the workspace host you selected, plus `login.microsoftonline.com` for Azure service
  principal tokens and the `az` CLI for Azure CLI tokens.
- Space files contain table identifiers and instructions you wrote. They are plain workspace files; review them
  before committing if your workspace has sensitive table names.
- No telemetry is collected by the extension.

## Limitations

- Pull and push need CAN EDIT; a CAN VIEW identity can chat but cannot export `serialized_space`.
- Generated visualizations are not rendered (the query attachment's viz metadata is ignored); every query
  attachment is shown, but each result table is capped at the first 200 rows, with a note when the full result is
  larger.
- Benchmark runs evaluate all benchmark questions in the space; selecting a subset is available in the API but not
  exposed by a command yet.
- Only one text instruction is allowed by the API; the validator enforces it.
- File names come from the space title (`lowercase_with_underscores`); two spaces with the same title map to the
  same file name, so keep titles distinct or rename files and sidecars together.
- Trashing a space does not delete local files.
- The sidebar loads space configuration with `include_serialized_space` when a space is expanded. Without CAN EDIT
  the space shows a single "Configuration needs CAN EDIT permission" item, while chat keeps working.

## Verified vs. not verified

Verified by the checks in this repository:

- The TypeScript build, `eslint` and `node:test` unit tests: auth config parsing and token request shapes, the REST
  client against a fake `fetch` (pagination, etag updates, 401 retry, 429 backoff, polling), the validator and
  diff, the sidebar outline, the DOM-free chat controller (including messages with several query attachments), the
  webview message guards, the command/menu manifest rules and the CLI path rules.
- A VS Code **extension-host** suite that loads the real extension against a fake Databricks server whose
  responses are copied from the API reference: activation and command registration, profile auto-selection, two
  pages of spaces, the five configuration categories and leaves, pull to a canonical file plus sidecar, an
  etag-protected push, the read-ahead etag conflict (overwrite with the fresh etag) and the rejected-PATCH
  fallback (overwrite without an etag), and a chat round trip with SQL, typed columns and rows.

Not verified yet:

- Live run on 2026-11-28 against Databricks Free Edition (AWS, PAT from a CLI profile): create from file, pull,
  edit, validate, etag push, a real stale-etag conflict (HTTP 409 `ABORTED`), chat with follow-ups, benchmarks
  (Beta), diff, clone, trash. Still untested live: OAuth M2M, Azure service principal / Azure CLI,
  `databricks auth token` profiles, permission edge cases (a space you cannot edit), Azure and GCP workspaces.
- The sidebar and webview were exercised through their providers and protocol, not pixel-reviewed in every theme.
- The extension-host suite runs on Linux (under `xvfb-run`); Windows and macOS were not run.

## Development

```bash
npm ci
npm run typecheck
npm run lint
npm test                    # node:test unit tests, no network
npm run build
xvfb-run -a npm run test:integration   # downloads VS Code into .vscode-test/
# Optional, needs a real workspace: creates one space, then trashes it
GENIE_LIVE_PROFILE=<profile> xvfb-run -a npm run test:live
npx @vscode/vsce package --no-dependencies
```

The extension-host test (`test/integration`) starts a fake Databricks server on `127.0.0.1`, writes a temporary
`databrickscfg` and workspace, and asserts activation, command registration, profile auto-selection, the
Workspaces tree (two pages of spaces, five categories, leaves), a pull, an etag-protected push, the 409 conflict
path and a chat round trip. It runs headless on Linux
with `xvfb-run -a`; the VS Code download is cached in `.vscode-test/` (gitignored).

`npm run watch` rebuilds the bundle on change; `.vscode/launch.json` launches an Extension Development Host.
Core logic lives in `src/core` and must not import `vscode`; it is unit-tested with the built-in `node:test`
runner and injected `fetchFn`, `now`, `runCli` and filesystem environment. `src/extension.ts`, `src/commands` and
`src/vscode` are the only code that touches the VS Code API. `activate()` returns a small `{ workspacesTree,
localSpacesTree, studio }` object used only by the extension-host tests.

## License

MIT. See [LICENSE](LICENSE).

Databricks, Genie and Unity Catalog are trademarks of Databricks, Inc. This project is unofficial and not
affiliated with Databricks.
