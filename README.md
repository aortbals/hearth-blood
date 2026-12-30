<img src="docs/logo.png" width="112" height="112" alt="">

# hearth-blood

Hearth is a small HomeKit bridge for devices that don't support Apple Home. It's a single 4 MB binary that uses around 10 MB of memory. You add devices with plugins and control them from Apple Home. A web dashboard and a command line cover setup and show how everything is doing.

> [!WARNING]
> This is an experiment, written in [Blood](https://blood-lang.org), a very new language that's still changing. Expect rough edges. The security code hasn't been audited, so keep Hearth on your home network and off the internet.

The first [plugin](#plugins) is for Mitsubishi mini splits.

## Install

### Linux (systemd)

```bash
curl -fsSL https://raw.githubusercontent.com/aortbals/hearth-blood/main/install.sh | sh
```

If you already have the binary:

```bash
sudo ./hearth install
```

This starts Hearth, sets it to start at boot, and prints a link to the dashboard. To upgrade, run it again. Your settings and pairing are kept.

If you use a firewall, open TCP ports 51827 and 51828 and UDP port 5353 to your local network.

To uninstall, run `sudo hearth uninstall`. Your settings stay in `/var/lib/hearth` until you delete them.

### Mac

Run `./hearth install` without `sudo`. Hearth starts now and whenever you log in. macOS may ask for permission to use your local network.

## Set it up

Open the link from the installer, add a plugin, then scan the QR code in Settings with the Home app.

The link works once and keeps that browser signed in, so there's no password. For another phone or computer, run `sudo hearth link`.

Or use the terminal, here with the `comfort` plugin:

```bash
sudo hearth plugins add comfort
sudo hearth pair
```

The first command asks for the plugin's settings. The second shows a QR code. In the Home app, tap **Add Accessory** and scan it. If you can't scan it, tap **More options**, pick Hearth and type the setup code instead. Apple will warn you that it's uncertified, which is normal for a homemade bridge.

You can control things from the terminal too:

```bash
sudo hearth set Office mode=heat heat-to=70F
```

Run `hearth help` for everything else. Every command takes `--json`, which is handy for scripts and agents.

Back up `/var/lib/hearth`. If you lose it, you'll have to pair again and redo your rooms and automations. It contains your passwords, so keep the backup somewhere private.

## Plugins

| Plugin | Controls |
|---|---|
| [`comfort`](src/plugins/comfort/README.md) | Mitsubishi mini splits that use the Mitsubishi Comfort app |

## Write a plugin

A plugin has two functions. `refresh` reads your devices and `apply` changes them:

```blood
pub service Plugin {
    fn refresh() -> Vec<Accessory> fails { Unavailable }
    fn apply(writes: Vec<Write>) -> Vec<Accessory> fails { Unavailable }
}
```

Hearth handles pairing, encryption, retries, the settings form and the CLI. Each plugin runs on its own thread and has to declare what it uses, so one that only asks for HTTPS can't read your files.

The easiest way to write one is with a coding agent. There's a prompt to copy in the dashboard under Docs, and `hearth docs` prints the full guide with an example.

## How it is built

[ARCHITECTURE.md](ARCHITECTURE.md) covers the design in detail.

| File | Does |
|---|---|
| `src/plugin.blood` | The plugin API |
| `src/host.blood` | Runs a plugin: reading when asked, retries, merging writes |
| `src/database.blood` | Accessories, identifiers and values |
| `src/hub.blood` | HomeKit's requests and events |
| `src/journal.blood` | The activity log on disk: compressing it and keeping it under 100 MB |
| `src/pairing.blood`, `srp.blood`, `session.blood`, `tlv.blood` | Pairing and encryption |
| `src/server.blood`, `mdns.blood` | The event loop and Bonjour |
| `src/qr.blood` | The QR code for pairing |
| `src/dashboard.blood` | Every operation, for the dashboard and the command line |
| `src/ui/` | The dashboard's page, and the docs |
| `src/cli.blood`, `service.blood` | The command line, and installing as a service |
| `src/native.blood`, `native/hearth_native.c` | The only C: [AWS-LC](https://github.com/aws/aws-lc) for cryptography and TLS, and a few system calls |

## Build and test

With [Blood](https://blood-lang.org) 0.0.28 and Clang 16 or later:

```bash
blood test
blood build -o hearth
(cd test && npm ci && npm test)
```

The last line needs Node and takes about two minutes. It tests the real binary against a fake cloud service and a separate HomeKit client. To try the dashboard with fake devices, use `npm run demo`.

To build for Linux on any machine with Docker: `docker build --platform linux/amd64 --output dist .`

This project isn't affiliated with Apple.

## License

[MIT](LICENSE)
