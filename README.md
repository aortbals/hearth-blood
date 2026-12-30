# Hearth

A small HomeKit bridge with a typed plugin API, written in [Blood](https://blood-lang.org). It is one binary of about 4 MB that uses 5 to 13 MB of memory and needs no Node, Python or container.

It comes with one plugin, `comfort`, for Mitsubishi mini splits controlled by the Mitsubishi Comfort app.

**Status:** new. It passes its tests against an independent HomeKit controller and a simulated Mitsubishi cloud. The pairing code has not been audited, and Blood itself is pre-1.0. Run it on a network you trust and don't expose its port to the internet.

## Run it

Copy `config.example.json` to `config.json`, fill in your Comfort login, then:

```bash
chmod 600 config.json
./hearth config.json
```

It prints a setup code. In the Home app choose **Add Accessory**, then **More options**, pick the bridge and type the code. The Home app warns that the accessory is uncertified, as it does for every bridge like this.

On macOS set `"ca_file": "/etc/ssl/cert.pem"`. To run it as a Linux service, see `hearth.service`, and set `"state": "/var/lib/hearth/state.json"`.

The state file holds the pairing. Back it up: without it you have to pair again and set up rooms and automations again.

## What you get for each mini split

- A **heater-cooler**: on/off, heat, cool or auto, both temperatures, the room's temperature and, if the unit has it, swing.
- A **fan** for the speed. Off means automatic.

Limits worth knowing:

- Everything goes through Mitsubishi's cloud, because the adapters no longer allow local control. If the internet or their service is down, the accessories show "No Response" after a few minutes.
- Changes made with the remote or the Comfort app show up within about 30 seconds.
- Dry and fan-only modes can't be chosen from HomeKit. A unit already in one is shown as cooling or idle.
- Mitsubishi refuses correct passwords for up to half an hour after several logins in a row. Hearth waits 30 minutes after a refusal, so check the password before starting it.

## Write a plugin

A plugin answers two questions: what is there, and how do I change it?

```blood
pub service Plugin {
    fn refresh() -> Vec<Accessory> fails { Unavailable }
    fn apply(writes: Vec<Write>) -> Vec<Accessory> fails { Unavailable }
}
```

Hearth does the rest: identifiers, pairing, encryption, events, polling, back-off, and merging rapid changes such as a dragged slider. Here is a whole plugin for a switch behind a web API:

```blood
namespace hearth.plugins.lamp

pub layer Lamp(move url: str): hearth.plugin.Plugin needs { hearth.http.Http } {
    fn refresh() -> Vec<hearth.plugin.Accessory> fails { hearth.plugin.Unavailable } {
        [show(ask(url, "GET", "")? == "on")]
    }
    fn apply(writes: Vec<hearth.plugin.Write>) -> Vec<hearth.plugin.Accessory> fails { hearth.plugin.Unavailable } {
        let on = writes[0].value.number() != 0.0
        let _ = ask(url, "PUT", if on { "on" } else { "off" })?
        [show(on)]
    }
}

priv fn ask(url: str, method: str, body: str) -> str needs { hearth.http.Http } fails { hearth.plugin.Unavailable } {
    let r = hearth.http.Request { method: method.clone(), url: url.clone(), headers: [], body: body.clone() }
    let answer = hearth.http.Http.send(r) catch { hearth.http.HttpError { why } => fail hearth.plugin.Unavailable { why: why.clone() } }
    answer.body
}

priv fn show(on: bool) -> hearth.plugin.Accessory {
    hearth.plugin.Accessory {
        id: "lamp", name: "Lamp", manufacturer: "Me", model: "Lamp", serial: "1"
        services: [hearth.plugin.Service { slot: 1, kind: .Switch, characteristics: [hearth.plugin.Characteristic.bool(.On, on)] }]
    }
}
```

Then name it in `src/plugins.blood`. Each plugin runs on its own thread, so a slow one delays only itself. Its `needs` line is a promise the compiler enforces: this one can make HTTPS calls and nothing else. In tests, replace `Http` with a fake; see `src/plugins/comfort_tests.blood`.

## How it is built

| File | Does |
|---|---|
| `src/plugin.blood` | The plugin API |
| `src/host.blood` | Runs a plugin: polling, back-off, merging writes |
| `src/database.blood` | Accessories, identifiers and values |
| `src/hub.blood` | HomeKit's requests and events |
| `src/pairing.blood`, `srp.blood`, `session.blood`, `tlv.blood` | Pairing and encryption |
| `src/server.blood`, `mdns.blood` | The event loop and Bonjour |
| `src/native.blood`, `native/hearth_native.c` | The only C: calls into [AWS-LC](https://github.com/aws/aws-lc) for cryptography and TLS 1.2, which Mitsubishi's servers require |

## Build and test

With [Blood](https://blood-lang.org) 0.0.28 and Clang 16 or later:

```bash
blood test
blood build -o hearth
(cd test && npm ci && npm test)
```

The last line needs Node and takes about 30 seconds. To build for Linux from any machine with Docker: `docker build --platform linux/amd64 --output dist .`

## Thanks

What is known about Mitsubishi's undocumented service comes from [homebridge-mitsubishi-heatpump](https://github.com/ukaratay/homebridge-mitsubishi-heatpump), [ha-comfort](https://github.com/dkmcgowan/ha-comfort) and [pykumo](https://github.com/dlarrick/pykumo). This project is not affiliated with Mitsubishi Electric or Apple.

## License

[MIT](LICENSE)
