# FlashBoard Analytics Checks

Catch a broken chart reference before merge. On a trusted runner, compare the same order ID under two viewer sessions and see which other dashboards a metric change affects.

## Check a pull request

Commit a [FlashBoard analytics project](https://nexusfox88.github.io/FlashBoard/analytics-as-code/) under `analytics/`. Save this workflow as `.github/workflows/analytics.yml`. It only needs read access to the checkout.

```yaml
name: Dashboard dependencies
on: pull_request
permissions:
  contents: read
jobs:
  analytics:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          persist-credentials: false
      - uses: NexusFox88/flashboard-action@v1
        with:
          mode: validate
          project: analytics
```

Use a Linux runner with Docker and access to the public GHCR image. The action runs the FlashBoard 0.8.1 CLI pinned by image digest. It mounts the project read-only. For protected branches, pin the action to a reviewed release commit and require the job in branch rules.

| Mode                 | What a green check establishes                                                                                          | Access                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `validate` (default) | The project is nonempty and asset dependencies resolve. No SQL runs.                                                    | Offline after image pull               |
| `plan`               | The service returned a read-only change plan with no proposed deletions. Inspect downstream asset names in the summary. | Service URL and scoped token           |
| `test`               | One or more cases in acceptance.json passed against the supplied viewers.                                               | Service URL and private viewer context |
| `refund`             | The built-in synthetic ledger matches a candidate calculation. It never checks your project.                            | Disposable SQLite fixture              |

## Add staging checks

Run these steps only after reviewing the checkout, in a trusted job protected by your environment. Never pass secrets to fork code or use pull_request_target to run an untrusted checkout. Both online modes use Linux host networking to reach staging. Use HTTPS, or loopback for a local fixture.

```yaml
- uses: NexusFox88/flashboard-action@v1
  with:
    mode: plan
    environment: test
  env:
    FLASHBOARD_URL: ${{ vars.STAGING_URL }}
    FLASHBOARD_TOKEN: ${{ secrets.CATALOG_READ_TOKEN }}
- uses: NexusFox88/flashboard-action@v1
  with:
    mode: test
  env:
    FLASHBOARD_URL: ${{ vars.STAGING_URL }}
    FLASHBOARD_TEST_CONTEXT: ${{ runner.temp }}/viewers.json
```

Use the environment name from your project bindings. Have your trusted host issue fresh, narrowly scoped preview sessions **for this revision** before the test step. The action does not publish a draft, prove session provenance or grant approval. Write the CLI test context with inline session tokens, expected identities and origins to a runner-owned 0600 file outside the workspace. Only this one file is mounted. Remove it in an always-run cleanup step. See the [two-tenant fixture](test/service.mjs) for a complete local example.

Every mode fails on incomplete checks. The step exposes `passed`, `failed`, `affected` (downstream count in plan mode) and `junit` (local XML path). The summary and XML include case identifiers and failure categories. Keep asset names and assertion IDs public-safe. Private amounts, session data and raw service errors stay out of the summary. Reproduce failures with the CLI in a trusted environment.

## Try a refund regression

Set `mode: refund` and `candidate: pending` to see a $10 error. Counting a pending refund reduces Alpha revenue to $1,120. With `candidate: net`, only settled refunds count and the ledger agrees at $1,130. The lesson checks totals, detail and CSV for two tenants and two roles, plus chart impact.

With Node 24 and Docker, run `node test/integration.mjs` from this directory to exercise all four modes, including failing cases, without accounts or cloud credentials.
