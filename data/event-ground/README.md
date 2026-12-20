# Event ground rebuilds

Past VATSIM events rebuilt from [StatSim](https://statsim.net) flight position logs by
`node scripts/build-event-ground.mjs <event id>` (events listed in the script's `EVENTS`).
`--report <file>` prints the report again without fetching. Tests: `node scripts/test-event-ground.mjs`.

Each file: `flights` = every arrival at the event's fields from t0-2h to t0+6h, times in minutes from `t0`:
`conn` (first position StatSim logged, about when the pilot connected), `seen` (`gnd` = connected on the ground at
its origin, `air`, `other`), `move` (first movement at 3 kt or more: pushback or taxi), `off` (first 50 kt or more),
`land` (StatSim's arrival time, whole minutes). `origins` = origins that sent 4 or more arrivals, with every
departure they made in the window (to anywhere).

Not in StatSim, so not here: the P-time, clearance (squawk), the tuned frequency, prefiles, and pilots who
connected and never departed. Those need the live recorder.

`node scripts/replay-event-demand.mjs` replays every file here and scores departure-time models against the
landings that happened (hourly and 15-minute bins), each event calibrated on the others (`scripts/lib/demand-replay.mjs`).
