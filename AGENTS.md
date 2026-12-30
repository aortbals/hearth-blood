# For coding agents

Hearth is a HomeKit bridge written in Blood 0.0.28. Read `ARCHITECTURE.md` first; the README has a map of the source.

- **Writing a plugin:** follow `src/ui/guide.blood`, which `hearth docs` also prints.
- **Operating a running Hearth:** `hearth help`; add `--json` to any command.
- **The dashboard sets things up and shows how they are. It never controls devices;** Apple Home does.
  Only `hearth set` can, for scripts.
- **Never misrepresent a device.** A control goes into HomeKit only if it works there as it does on
  the device. If HomeKit has no word for a state, leave it out of HomeKit; don't
  borrow a value that means something else. Show it on the dashboard as a `Fact` instead.
- **Nothing runs on a timer that contacts a device or a service.** See "Reading devices" in
  `ARCHITECTURE.md`.
- **Everything else must match in the dashboard and the command line.** Both go through `src/dashboard.blood`. A new
  operation needs a request there, a place in `src/ui/script.blood`, a command in `src/cli.blood`,
  a line in the table in `src/ui/docs.blood`, and a step in `test/end_to_end.mjs`.
- **Secrets** go in and never come out: not in an answer, a log line or a test.
- **No test waits for time to pass.** Give timing rules the time as an argument, as `Schedule` in
  `src/host.blood` does, and test them with made-up times.
- **Before finishing:** `blood check`, `blood test`, `blood build -o hearth`, then
  `(cd test && npm ci && npm test)`. No test may contact a real service.
