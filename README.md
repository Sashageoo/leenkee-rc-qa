# Leenkee RC independent QA

Public, secret-free QA harness for the protected RC environment.

- Workflow: GitHub-hosted `ubuntu-latest` (network-enabled), RC-only.
- Secret: `RC_ACCESS_BASIC` (`rcqa:<password>`) — stored only in repository Actions secrets.
- Result: `results/latest.json` and uploaded `rc-qa-<run>` artifact.
- Trigger: `workflow_dispatch` or the six-hour schedule.

Raw latest result:

```text
https://raw.githubusercontent.com/Sashageoo/leenkee-rc-qa/main/results/latest.json
```

The repository contains only synthetic RC test code; no owner, PROD, mail or Docker credentials.

## Bot usage

If the bot has GitHub access, it can read `results/latest.json` without direct network to RC. A GitHub token with Actions write permission can trigger:

```bash
gh workflow run rc-qa.yml --repo Sashageoo/leenkee-rc-qa --ref main
```
