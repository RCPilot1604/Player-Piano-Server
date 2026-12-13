# Player Piano Server agent instructions

Read the documents in this directory before changing the application.

- [Project requirements](project_requirements.md) defines the V1 context and V2 acceptance goals.
- [System architecture](system_architecture.md) describes the implementation on this branch, including its HTTP, Socket.IO and MIDI boundaries.
- [Verification](verification.md) describes the frontend and server test plan and the prerequisites for this branch.

Confirm the current branch with `git branch --show-current`. Trace behavior through the branch's entry points before editing. Treat the socket event names, payloads, timing units, file paths and MIDI output format as interface contracts. When a change affects both sides of an interface, update and verify the affected consumers together, including the firmware or MIDI receiver when applicable.

Use disposable library data and a mock or virtual MIDI receiver for routine verification. Record the branch, command and outcome for checks you run. Keep branch-specific implementation notes and verification steps current when behavior changes.

## Local UI previews

Whenever you change a user-facing UI, include exact copy-pasteable PowerShell commands and browser URLs in the final response so Ethan can review it locally before pushing or deploying to Synology. Include the repository working directory, the required Node version and dependency installation, the services to start in each terminal, and any environment variables or sample data needed to see the change. Use disposable data for previews that write to the library or calibration settings. Tailor the commands to the affected screen.

The calibration dashboard is served by the backend at `http://127.0.0.1:3000/calibration` after `npm --prefix server start`. For changes that involve the Angular app, start it in a second terminal with `npm --prefix ui start -- --host 127.0.0.1` and open `http://127.0.0.1:4200/`. The Angular development app defaults to backend HTTP port 3000 and Socket.IO port 1234.
