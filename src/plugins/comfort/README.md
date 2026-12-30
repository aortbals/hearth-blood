# Mitsubishi Comfort

Controls Mitsubishi mini splits that use the Mitsubishi Comfort app, with a built-in or add-on Wi-Fi adapter.

It isn't an official integration. Mitsubishi doesn't document its API, so an update on their side could break it.

## Set it up

1. Sign in to the Comfort app and check that it can control your unit.
2. Add the plugin in the dashboard under **Plugins**, or from a terminal:

   ```bash
   sudo hearth plugins add comfort
   ```

3. Enter the email and password you use in the Comfort app.

Get the password right the first time. After several logins in a row, Mitsubishi rejects even the right password for up to half an hour. If a login fails, Hearth waits 30 minutes before trying again.

Your login is saved in Hearth's `config.json` (`/var/lib/hearth/config.json` on Linux). It's plain text, because Hearth has to send it to Mitsubishi, but only Hearth and root can read the file. The dashboard and the command line never show the password again.

## What you get

Each mini split shows up as two accessories:

- A **heater-cooler** with on/off, heat, cool, auto, target temperatures, room temperature, and swing if your unit has it.
- A **fan** for the speed. Turn it off to let the unit pick its own speed.

They're separate because Apple Home saves every setting of a combined accessory into scenes without showing you.

From a terminal:

```bash
sudo hearth set Office mode=heat heat-to=70F
sudo hearth set Office mode=auto heat-to=68F cool-to=75F swing=on
sudo hearth set "Office Fan" speed=60
sudo hearth set "Office Fan" speed=auto
```

## Good to know

- It needs the internet. Mitsubishi's adapters no longer allow local control, so everything goes through their cloud. If that's down, you'll see "No Response" within a minute of opening the Home app.
- Hearth only contacts Mitsubishi when you open the Home app or the dashboard, run `hearth status`, or change something. Changes from the remote or the Comfort app show up then.
- For the same reason, Home automations that start when the room reaches a temperature won't work reliably. Automations that run at a set time are fine.
- Mitsubishi has its own chart for turning Celsius into Fahrenheit, so 70°F in the Comfort app is really 70.7°F. Hearth follows it, so both apps show the same temperature.
- You can't pick dry or fan-only mode from Apple Home. If the unit is already in one, it shows as cooling or idle.
- Changing the temperature or fan while the unit is off does nothing. Turn it on first, or in the same command.

## Problems

| What you see | What to do |
|---|---|
| "Mitsubishi refused the login" | Check the password in the Comfort app and fix it in Hearth if it's wrong. If it's right, wait: Hearth tries again after 30 minutes |
| "No Response" | See if the Comfort app can control the unit. If not, it's the unit's Wi-Fi or Mitsubishi's cloud |
| "the account has no units" | Check that you can see the unit in the Comfort app with the same login |

## Thanks

I learned how the API works from [homebridge-mitsubishi-heatpump](https://github.com/ukaratay/homebridge-mitsubishi-heatpump), [ha-comfort](https://github.com/dkmcgowan/ha-comfort) and [pykumo](https://github.com/dlarrick/pykumo). Not affiliated with Mitsubishi Electric.
