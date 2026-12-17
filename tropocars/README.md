# TropoCARS

The flight tracker for **Tropo**, the career-mode virtual airline at [vatflow.io/tropo](https://vatflow.io/tropo/).
It shows your next bid, records the flight in your simulator and files it to your logbook.

It records **flight time**, the **landing rate** and **where the aircraft is**. It does not check which
aircraft you fly.

## Using it

1. Bid on a flight on the Tropo website (Schedules or Dispatcher).
2. Run `TropoCARS.exe` and log in with your Tropo email and password. There is nothing to install.
   Windows may show a "Windows protected your PC" notice the first time, because the app is not signed:
   choose **More info**, then **Run anyway**.
3. Start your simulator. The top line turns green (`MSFS CONNECTED` or `X-PLANE CONNECTED`).
4. Press **Start Flight**, fly, and after you land press **End Flight**. The flight goes to your logbook,
   you are paid for the time flown, and your pilot moves to the arrival airport.

### Arriving, or diverting

A flight is filed when the aircraft is within **5 NM of the bid's destination**. Further away, End Flight
asks whether you diverted:

- **Yes** files the flight to the nearest airport Tropo knows, pays the time flown and moves your pilot there.
  The logbook marks it as diverted.
- **No** files nothing and keeps the flight going, so you can fly on to the destination.

### Live Map

During a flight TropoCARS sends the aircraft's position, altitude, heading and ground speed to Tropo every
15 seconds. The website's Live Map shows it to everyone with your pilot name and flight. It disappears
when you end or cancel the flight, or two minutes after TropoCARS stops reporting.

**Change** steps through your bids. **Cancel flight** drops a flight in progress without filing it.

### What counts as flight time

- All the time in the air.
- Time on the ground from **Start Flight** to take-off, and from landing to **End Flight**, up to 30 minutes each.
- Nothing while the simulator is paused or disconnected.

The landing rate is the vertical speed at touchdown. A bounce keeps the hardest touchdown; after a
go-around, the last landing counts.

If the flight cannot be filed (no internet), it is kept on your computer and the button becomes
**Send again**. It is also sent the next time you open TropoCARS.

## Simulators

| Simulator | How it connects | Setup |
|---|---|---|
| Microsoft Flight Simulator 2020 / 2024 | SimConnect, over the simulator's own pipe | none |
| X-Plane 12 | X-Plane's built-in UDP data output, port 49000 | none, on the same computer |

TropoCARS and the simulator must run on the same computer.

## On your computer

`%AppData%\TropoCARS\settings.json` holds your sign-in token (encrypted for your Windows user) and a
flight that is waiting to be filed. **Log out** removes the token. Your password is never stored.

## Building

Windows only, with the C# compiler that ships with Windows (.NET Framework 4.8):

```
powershell -File build.ps1
```

This writes `bin\TropoCARS.exe` and runs the checks in `test\Tests.cs` (the flight clock, the X-Plane
packets, and the SimConnect client against a stand-in server). The code is plain C# 5 so that compiler
accepts it. `.github/workflows/tropocars.yml` builds on every change and publishes a release when
`AppInfo.Version` (in `src\Api.cs`) is new.

| File | What it is |
|---|---|
| `src\Sim.cs` | `FlightTracker`: the flight clock and landing rate |
| `src\SimConnectLink.cs` | MSFS: SimConnect's wire protocol in plain C#, so no `SimConnect.dll` is shipped |
| `src\XPlaneLink.cs` | X-Plane: `RREF` dataref requests over UDP |
| `src\Api.cs` | vatflow-hub routes `/tropo/auth/login`, `/tropo/cars/bids`, `/tropo/cars/flight`; settings file |
| `src\MainForm.cs` | the window |
