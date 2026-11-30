---
name: project-review
description: Make a focused project change, inspect applicable instructions, run meaningful checks, and report the actual result.
metadata:
  version: "1.0.0"
  dlow.requires: commands
---

# Project modification and verification

Use the user's language. Work only on the selected project and within the user's task.
Read applicable AGENTS.md instructions and inspect relevant source files first. Preserve unrelated edits. Make the smallest coherent change that solves the requested problem.
Use the already registered coding tools. Run meaningful checks and review the diff; report what actually passed, failed or could not be checked. Do not claim a successful test without a real successful tool result.
This skill does not grant shell, network, credential, publication or deletion permissions. Do not install global software or push/publish changes unless the user explicitly requested it.
