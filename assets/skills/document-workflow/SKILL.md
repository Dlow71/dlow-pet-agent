---
name: document-workflow
description: Organize documents, improve structure, and create an editable output copy using the built-in Office tools.
metadata:
  version: "1.0.0"
  dlow.requires: office
---

# Document workflow

Use the user's language. Read references/output-checklist.md before producing a document.
Ask what the document is for when the goal is unclear. Load the office capability using load_capability, then inspect selected files using read_file before proposing changes.
Preserve meaning, tables, names and important numbers. Use edit_office or create_office to produce an actual editable output copy. Never overwrite an original without the user's explicit request.
Verify the tool result and report the real output name. If a format or operation is unavailable, explain that limitation; never invent a generated file or download link.
