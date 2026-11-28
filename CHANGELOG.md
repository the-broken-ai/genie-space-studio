# Changelog

## 0.1.0 (unreleased)

Fixes from the first live run (Databricks Free Edition):

- After a push the local file now matches what the workspace stored. The workspace re-splits text into lines
  (`["a", "\nb"]` is stored as `["a\n", "b"]`), so the old behaviour left the file "different" and every
  second push offered changes that were not there. Diffs also ignore where text lines are split.
- A rejected token (HTTP 403 with a numeric `error_code`) now gets a string code and a hint to renew the token.
- New optional `npm run test:live` suite that drives the real extension against a real workspace.

- Initial release.
- Pull, edit, validate, format, diff and push Genie spaces as `*.geniespace.json` files with
  etag-protected updates and a `*.genie-meta.json` sidecar.
- Create spaces from a file, clone spaces across workspaces, and trash spaces.
- Genie Space Studio activity bar with a **Workspaces** tree (profiles → spaces → instructions,
  data sources, sample questions, trusted SQL and benchmarks, with click-to-locate in the remote JSON)
  and a **Local Spaces** tree (watcher-driven file list, linked state and on-demand sync status).
- Webview chat panel per space and host: status line, safe Markdown answers, SQL actions, result
  tables with numeric alignment, suggested follow-ups, 👍/👎 feedback, cancel, new conversation,
  expired-result re-run and Markdown export. Strict CSP, nonce, `media/`-only resource roots and
  DOM built without `innerHTML`.
- Benchmark evaluations (Beta) with a Markdown report.
- Status bar item that is always visible and shows the profile in use (or "Select profile"). When nothing has
  been picked it uses `DATABRICKS_CONFIG_PROFILE`, then `DEFAULT`, then the only profile, without persisting that
  fallback.
- Authentication from Databricks CLI profiles (PAT, OAuth M2M, Azure service principal, Azure CLI,
  `databricks auth token`) plus a host + PAT connection stored in VS Code SecretStorage.
- Push now saves a dirty editor first and rewrites a non-canonical file after a successful push, so
  local and remote stay byte-comparable.
- Extension icon (`media/icon.png`) generated once by `scripts/make-icon.mjs`.
- Chat shows every query attachment of a message, each with its own SQL, result table and expired-result re-run.
- File commands and editor title buttons are limited to `file:` documents, so they no longer appear on read-only
  `genie-remote:` diffs. Open Chat is also the first entry of the space context menu.
- The Azure CLI is called as `az.cmd` on Windows (no shell); the Databricks CLI path is unchanged.
- Push compares the etag of the space it reads before sending with the sidecar etag, so a stale file is caught
  before any PATCH; overwriting then uses the fresh remote etag. A rejected PATCH (409/412, or a 400 mentioning the
  etag) still falls back to the same choice and overwrites without an etag. Both paths are covered by the
  extension-host suite and the decision is a unit-tested pure function.
