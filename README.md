# Leenkee RC independent QA

Public, secret-free QA harness for RC.

- GitHub-hosted `ubuntu-24.04` runner (network-enabled).
- RC-only target: `https://rc.leenkee.com`.
- Set Actions secrets RC_OWNER_PIN, RC_FRIEND_PIN, RC_FOLLOWER_PIN and RC_STRANGER_PIN after rotating all four fixture PINs. Never commit values.
- Protected mode (default) also requires RC_ACCESS_BASIC. Test this mode before changing nginx.
- Set repository variable RC_MODE=direct when guest entry is enabled. Direct mode expects HTTP 200 HTML with X-Robots-Tag noindex and no rc_gate cookie. Roll back by restoring protected nginx with a fresh gate secret and setting RC_MODE=protected.
- Only main publishes check names and outcomes. No new screenshots are published.
- Latest result: `results/latest.json`
- Artifacts: `rc-qa-<run>` in Actions.
- Schedule: every six hours; manual `workflow_dispatch` also available.

The repository contains only synthetic RC test code; no owner, PROD, mail or Docker credentials.

## Read the latest result (no RC network needed)

```text
https://raw.githubusercontent.com/Sashageoo/leenkee-rc-qa/main/results/latest.json
```

## Trigger with a scoped GitHub token

A bot needs a fine-grained token scoped only to this public repository with
`Actions: write` (nothing else):

```bash
gh workflow run rc-qa.yml --repo Sashageoo/leenkee-rc-qa --ref main
```

Then poll:

```bash
gh run list --repo Sashageoo/leenkee-rc-qa --workflow rc-qa.yml --limit 1
```
