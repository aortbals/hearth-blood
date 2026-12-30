# Architecture

Hearth is a single program that makes unsupported devices show up in Apple Home. There's no database and nothing else to run alongside it.

```mermaid
flowchart LR
  phone["Apple Home"] <-->|"HomeKit, encrypted"| loop
  browser["Dashboard"] <-->|"HTTP"| loop
  cli["hearth command"] <-->|"HTTP on this machine"| loop
  subgraph hearth["Hearth"]
    loop["Event loop<br/>pairing, accessories, events"]
    loop -->|"commands"| host
    host -->|"reports"| loop
    host["Host and plugin<br/>one thread per plugin"]
    loop --- files[("config.json<br/>hearth-state.json")]
  end
  host <-->|"HTTPS"| cloud["Device or its maker's cloud"]
```

## Threads

**The event loop** (`server.blood`) owns every socket and all shared state: HomeKit connections, browsers, Bonjour, signals. Its sockets never block, and it never calls a plugin, so a slow cloud cannot make Apple Home wait. The slowest thing it does is flush the state file to disk.

**Each plugin** (`host.blood`) has a thread of its own. The host there calls the plugin, one call at a time, and handles timing, retries and merging.

They don't share memory. They send each other two kinds of messages:

| Message | Direction | Carries |
|---|---|---|
| Command | loop to plugin | Changes to make, and a number that counts up |
| Report | plugin to loop | Every accessory as it now stands or what went wrong, and the number of the last command it includes |

## A change, step by step

Someone drags the temperature in Apple Home:

1. `hub.blood` decrypts the request, and `database.blood` checks the value against the accessory's type and range. A bad value is refused here and never reaches a plugin.
2. The new value is shown at once to every phone and browser.
3. The loop sends the plugin a command. The host waits 300 ms for more, so a whole drag becomes one call.
4. The plugin's `apply` sends it to the device and returns the accessories as they should now stand.
5. If that fails, the host reports the last known values and the control moves back.
6. After 10 seconds the host reads the device again to confirm.

**Old answers can't undo new changes.** A read may already be on its way when someone changes a value. Its report carries an older command number, so the loop ignores it.

`hearth set` takes the same path from step 1, so phones hear of its changes too. The dashboard only shows devices.

Hearth never misrepresents a device. HomeKit has no word for some states, such as a mini split's dry mode or the position of its vane, and some controls would not work there as they do on the device, such as its fan and swing. Hearth leaves those out of HomeKit instead of passing them off as something else. The plugin hands them over as `facts`, and only the dashboard and the command line show them.

## Reading devices

Nothing is read on a timer. The host calls `refresh`:

- when Hearth starts,
- when a phone reads values, which happens when someone opens the Home app,
- when someone opens the dashboard's Home page or runs `hearth status`,
- 10 seconds after a change, to confirm it.

Whoever asked gets the last known values at once, and any news a moment later. However many ask, a plugin is asked to look at most every 30 seconds.

If a read fails, the host tries again after 10 seconds, then 20, 40 and so on. After three failures the accessories show "No Response". After six, about five minutes, it stops until someone looks again. A plugin that has not answered since Hearth started keeps trying, at least every 5 minutes. A device that is out of reach is looked for on the same schedule, five times, so a short dropout doesn't stay on screen. Changes are always passed on, even to a device last seen out of reach, so a scheduled automation still gets its chance.

Only values that changed are sent to phones, and only to those that asked for them.

## What must never be lost

Apple Home ties rooms, scenes and automations to numbers that identify each accessory and control. If one goes missing or changes, Home forgets them. So:

- An accessory's number is assigned once and kept for good, even if the device disappears.
- A control's number comes from its `slot` and `Kind`, which plugins must never renumber.
- Plugins show a device that goes missing as offline. They don't remove it.
- After a restart, Hearth stays closed to HomeKit until every plugin with known accessories has answered. The dashboard opens at once, to show what it is waiting for. The downside: one broken plugin keeps everything out of Home until you fix or remove it.
- Pairing is written to disk and flushed before the phone hears that it worked. Files are replaced in one step, so a power cut leaves the old one or the new one. A damaged state file stops Hearth instead of starting over.

## Files

Both live in one folder, `/var/lib/hearth` on Linux, readable only by Hearth and root.

| File | Holds |
|---|---|
| `config.json` | Name, ports, plugins and their settings, including passwords |
| `hearth-state.json` | HomeKit identity and paired phones, accessory numbers, signed-in browsers, the command line's token |

Activity goes to `log/activity.log` in the same folder, one JSON object per line, so a restart loses none of it. At 1 MB the file is compressed to `activity-00000001.log.gz` and so on, and the oldest are deleted before the folder can pass 100 MB. `journal.blood` does this without any outside tool. The last 500 lines are also held in memory, for the dashboard and `hearth activity`. Lines are not flushed one by one, so a power cut can lose the last few seconds.

Messages about starting, stopping and network trouble go to the system's log instead: `journalctl` on Linux, which has its own limit, and `~/Library/Logs/Hearth.log` on a Mac.

## One set of operations

The dashboard and the command line both go through `dashboard.blood`, so they follow the same rules. The one difference is that only the command line can change a device.

To apply a new configuration, Hearth saves it and runs itself again in the same process. That's simpler than changing settings while everything is running. Phones reconnect on their own.

## Security

| Who | How they get in | What they can do |
|---|---|---|
| Apple Home | The setup code once, then keys. Everything is encrypted | See and control accessories |
| A browser | A sign-in link that works once, then a cookie | Everything except controlling devices and reading saved secrets |
| The command line | A token in the state file, so whoever may read that file | The same |
| Anyone else on the network | They can't | See the bridge's name, and the sign-in page |

- **Plugins are confined by the compiler.** A plugin lists what it needs, usually `Http` and `Clock`. If it touches files, sockets or another plugin, Hearth does not compile. This catches mistakes, but still read any plugin you didn't write. It can see its own settings and send them anywhere over HTTPS.
- **The service is confined by systemd.** It runs as a temporary user and can write only to its own folder.
- **Browsers and phones are counted apart,** and strangers are dropped before paired phones, so a flood of connections cannot push a phone out.
- **The dashboard uses plain HTTP.** Someone who can watch your network's traffic could copy a browser's cookie and use the dashboard. Keep it off the internet and off networks you don't trust.
- **The C code is small.** `native/hearth_native.c` calls AWS-LC for cryptography and TLS, and makes a few system calls Blood does not offer. Blood checks everything else for memory errors.
- **None of this has been audited,** including the pairing code.

### Why a link and not a password

Without any sign-in, everyone on the Wi-Fi could change settings, unpair Apple Home or run the heat. A password stops that, but it's one more thing to choose, remember and guess. Hearth already has a better proof: only someone in charge of the machine can run `sudo hearth link`. The link works once, for 15 minutes. After that the browser holds a random key, and Hearth keeps only its hash. The secret part of the link follows a `#`, so it's never sent in a web address or written to a log.

## Trade-offs

| Choice | Why | Downside |
|---|---|---|
| Blood | Memory safety, and plugins whose needs the compiler checks | It's new and changing, and few people know it |
| Plugins built in | One file to install, checked as a whole | Adding a plugin means building Hearth |
| Reading only when asked | Leaves other people's services alone when nobody is looking | Outside changes, and automations based on them, wait until someone looks |
| One loop | No locks, and an order of events that is easy to follow | Nothing in it may block |
| A plain page with no framework | Nothing to build or keep up to date | More code by hand |

## Where things are

See the table in the [README](README.md#how-it-is-built). To write a plugin, start with `src/ui/guide.blood` or `hearth docs`.
