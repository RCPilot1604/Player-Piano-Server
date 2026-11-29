# Player Piano Server agent instructions

Read the documents in this directory before changing the application.

- [Project requirements](project_requirements.md) defines the V1 context and V2 acceptance goals.
- [System architecture](system_architecture.md) describes the implementation on this branch, including its HTTP, Socket.IO and MIDI boundaries.
- [Verification](verification.md) describes the frontend and server test plan and the prerequisites for this branch.

Confirm the current branch with `git branch --show-current`. Trace behavior through the branch's entry points before editing. Treat the socket event names, payloads, timing units, file paths and MIDI output format as interface contracts. When a change affects both sides of an interface, update and verify the affected consumers together, including the firmware or MIDI receiver when applicable.

Use disposable library data and a mock or virtual MIDI receiver for routine verification. Record the branch, command and outcome for checks you run. Keep branch-specific implementation notes and verification steps current when behavior changes.
