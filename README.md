# Leenkee RC independent QA

Public, secret-free QA harness for the protected RC environment.

- GitHub-hosted `ubuntu-24.04` runner (network-enabled).
- RC-only target: `https://rc.leenkee.com`.
- Secret: `RC_ACCESS_BASIC` (`rcqa:<password>`) — repository Actions secret only.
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
