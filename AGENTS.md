# For coding agents

Hearth is a HomeKit bridge written in Blood 0.0.28. Read `ARCHITECTURE.md` first; the README has a map of the source.

- **Writing a plugin:** follow `src/ui/guide.blood`, which `hearth docs` also prints.
- **Operating a running Hearth:** `hearth help`; add `--json` to any command.
- **The dashboard sets things up and shows how they are. It never controls devices;** Apple Home does.
  Only `hearth set` can, for scripts.
- **Nothing runs on a timer that contacts a device or a service.** See "Reading devices" in
  `ARCHITECTURE.md`.
- **Everything else must match in the dashboard and the command line.** Both go through `src/dashboard.blood`. A new
  operation needs a request there, a place in `src/ui/script.blood`, a command in `src/cli.blood`,
  a line in the table in `src/ui/docs.blood`, and a step in `test/end_to_end.mjs`.
- **Secrets** go in and never come out: not in an answer, a log line or a test.
- **Before finishing:** `blood check`, `blood test`, `blood build -o hearth`, then
  `(cd test && npm ci && npm test)`. No test may contact a real service.
