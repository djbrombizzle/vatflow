# VATFLOW

**Call For Release (CFR) / Time-Based Flow Management for VATSIM.**

VATFLOW is a single-file web app that helps virtual air traffic controllers monitor arrival demand during VATSIM events. It pulls live traffic from the VATSIM data feed and meters arrivals against an airport rate so you can see recommended delay. **Issue a frozen release time only from an active FCA** (IDST, FCA Builder, or FCA Overview) — Airport TMU is tools and monitoring only.

Everything runs in one HTML file. No build step, no server, no install. 

Download or test via this link here https://vatflow.io/vatflow-tbfm%20v2.html (also https://djbrombizzle.github.io/vatflow/vatflow-tbfm%20v2.html)

**Operator guide:** [ACCESS-AND-ADMIN.md](ACCESS-AND-ADMIN.md) — permissions, whitelist, and admin setup after VATSIM OAuth.

---



---

## What It Does

- Reads **live VATSIM traffic** every 30 seconds.
- Meters arrivals to a field against its **Airport Arrival Rate (AAR)**.
- Shows **recommended delay** and suggested wheels-up from AAR / MIT (informational only).
- Applies **miles-in-trail (MIT)** and **minutes-in-trail** restrictions, including per-gate.
- Adjusts enroute estimates using **winds aloft** from the Aviation Weather Center.
- Syncs programs and restrictions across **multiple controllers**.
- **Call For Release (CFR) / RDY** is issued from an **active FCA** in IDST (or FCA Builder / Overview), not from Airport TMU. FCA pages show a CFR time only once it is issued: until then a departure shows NOT ISSUED (with an estimated hold), never a projected time. A CFR is based on when the pilot is ready; an **EDCT** belongs to a ground delay program and is based on proposed departure times. The two are kept apart. In IDST two released aircraft in the same FCA can **swap slots** (pick the partner in the detail panel or drag one released row onto the other): each takes the other's crossing slot and gets a new CFR time from its own transit time (`swapReleases` in `shared/fca-metering.js`), refused if either release would be past or before its ready time.

---

## Pages

| Page | Purpose |
| --- | --- |
| **Home** | vNAS overview — flow program delays and departure taxi time averages from the Taxi Monitor. |
| **Apt Dashboard** | Full arrival picture for one airport: flight table, demand vs. AAR, and a live arrival ladder. |
| **My Dashboard** | Your personal set of up to 20 departure fields, shown as one combined list of pending departures (monitoring / recommended delay). |
| **VATSMART** | One page for an event field, inspired by the FAA's SMART: live arrivals charted by landing time in 15-minute slots (gate-fix ETAs from the FCA Builder engine: route, climb profile, winds aloft), STAR balancing that moves arrivals into a neighbouring 15-minute slot with room against capacity (cut for the NWS forecast) for the next 3 hours, the MIT plan per gate, in-trail spacing, EDCT compliance, ground stops, METAR and TAF, departure taxi-out times and the next VATSIM event, ranked into recommended actions. Read only: programs are still set on TMU and ground delays still come from an FCA. Logic in `shared/vatsmart.js`, tests `node scripts/test-vatsmart.mjs` and `node scripts/test-gate-eta.mjs`. A PREFILES button counts prefiled flights in or out (remembered). Open `vatsmart.html?apt=KMCO` to bookmark a field. Also: **actual landings** per 15 minutes against the rate and **holding** (a turn through 330°+ 25–200 nm out), counted from the live feed while the page is open (`shared/arrival-track.js`), and **merge points**: where arrival streams join upstream of a gate, each stream's flow and owning center, and the MIT to ask for when the merged flow is over the gate's share or bunched (`shared/merge-points.js`). Tests `node scripts/test-event-tools.mjs`. A **MAP** tab (`vatsmart.html?apt=KMCO#map`) gives a full-window map with a list of the aircraft that need fixing (closed gate, reroute, slot move, holding, spacing, EDCT, no gate), highlighted on the map with data blocks; suggested reroutes are drawn dashed along the CDR or new STAR, the filed route solid when an aircraft is selected. **FIELD CONFIG** sets the runways in use by hand or reads them from the field's VATSIM ATIS (draws them with their finals and warns about tailwind or strong crosswind from the METAR), and opens or closes arrival gates: everyone filed over a closed gate gets a reroute to an open one. Field config stays in the browser and only changes VATSMART's own advice. A **PLAN** tab (`vatsmart.html?apt=KMCO#plan`) simulates an event on a map: set an AAR, the peak demand, start and length (or copy a VATSIM event's times, or the shape of a past event at the field, or today's live inbounds), pick the entry fix and STAR each gate stream flies and its share, add routes by hand or the event's published routes, then play it: arrivals fly the routes from 250 nm out, land one every 60/AAR minutes on the arrival runways from FIELD CONFIG, and the excess holds at the gate fix (or takes an EDCT on the ground). It shows the holding stacks, delays per route, landings per 15 minutes against the AAR and the AAR that keeps every delay to 10 minutes. Each route takes an optional **MIT** at its gate fix (type it in the row, or add `HVQ GIBBZ6 = 20 MIT`): the stream lands no closer than that in trail, the delay it causes is taken before the gate (slowed, then upstream) and the row shows the most per hour that MIT lets through. The AAR shows **real-time** (landings in the last 60 sim minutes), **planned** and **max** (best 60 minutes in the run). What-if only, kept per field in the browser. Logic in `shared/vatsmart-sim.js`, tests `node scripts/test-vatsmart-sim.mjs`. A **WATCH DESK** tab (`vatsmart.html?apt=KMCO&watch=ZTL`) is for a TMU sitting on one ARTCC that feeds the field: type the center or pick a Tier 1 neighbour of the field's home center (chips show how many arrivals each carries). It lists that center's arrivals (inside it now, departing its fields, still to enter), where and when each leaves it for the next center, crossings per 15 minutes by gate, the MIT the center should give per gate (its proportion of the gate's share; past 60 nm it says ground delay), merge points it streams into, restrictions naming it, and slot moves and reroutes for its flights, on a map of the center. Type the MIT the center is giving now (`ZJAYX 20`, kept per field and center in the browser) and the desk shows each flight over that fix in order with its projected gap, flags airborne pairs inside the MIT, and says whether it is enough or what to ask for. Logic in `shared/watch-desk.js`, tests `node scripts/test-watch-desk.mjs`. A **FINALS** tab (`vatsmart.html?apt=KMCO#finals`) watches the final approach controllers: one card per controller (runways landing the same way split by side, KMCO's named G and M) whose load is the aircraft joining (in the box, not yet established on final), BUSY at 3 and SATURATED at 5, plus how many are established per runway; a north-up scope of the finals boxes with data blocks; each runway's aircraft in order with distance, gap to the one ahead (highlighted under 2.5 nm in trail), speed and time to land; and the load over the last hour. Runways come from FIELD CONFIG or the ATIS, else from the traffic lined up. Logic in `shared/finals-monitor.js`, tests `node scripts/test-finals-monitor.mjs`. |
| **Command Center** (`command-center.html`, Flow) | A national flow view modelled on the FAA ATCSCC tools. **TSD**: every VATSIM flight on a line map (TSD light blue, ETMS grey or CCSD black), with ARTCC, sector (low, high, UTA), TRACON, SUA and OEP 35 overlays, NEXRAD, convective SIGMETs, the CCSD zoom panel, saved maps and views (CONUS, regions, North Atlantic, Pacific, Caribbean, polar, world). **Flight Count** filters (`PHL`, `ARR EWR`, `DEP ZNY`, `FROM A TO B`, `MIL`) colour the aircraft. **Monitor/Alert** projects filed routes 2 hours ahead in 15-minute bins and marks sectors and airports red (active over the MAP) or yellow (active + proposed over it), with the Alert Graph and Cap timeline. **FSM** follows the FAA layout (File, Color, Graph, Reports, Util, Alert, To ETMS menus; arrivals and departures; colour by fix, center, carrier, type or status; Track Time; taxi time; CNX for flights that left the network or diverted; flight information with delay and cancel codes; reports) and models a GDP by ration-by-schedule. Monitor/Alert colours sectors green under the MAP as well as red and yellow. Also **OIS** tables (EDCTs, ground stops, restrictions and FCAs from vatflow-hub), **Airport Status** in the fly.faa.gov colours, **ATCSCC advisories** (GDP, ground stop, reroute, ops plan, free text), the **National Playbook** (`data/playbook/plays.json`, refresh with `node scripts/build-playbook-data.mjs`), the **CDR** tool and **FEA** lines and polygons that count crossing flights. An **EDCT list** shows every aircraft with a GDP EDCT and its compliance; FCA call-for-release (CFR) times are listed separately, since they are not EDCTs. Read only: CFR times are issued in IDST (FCAs are on the map for situational awareness), ground stops and rates on Airport TMU, and advisories, FEAs, filters and maps stay in the browser. Logic in `shared/command-center.js`, tests `node scripts/test-command-center.mjs`. |
| **TMU** | Set rate programs (AAR, trail/MIT, per-gate restrictions) for any airport — informational / monitoring. |
| **Restrictions** | Shared free-form restriction entries (requesting, providing, restriction, start/stop). |
| **Departures** | Single tower field view with recommended delay (info only). |
| **Digital ATIS** | Live FAA D-ATIS for any D-ATIS airport (dropdown or ICAO), with each NOTAM / field advisory split out and highlighted in its own color (or colored by type: closure, wind shear, obstruction, wildlife, …) so it can't be missed. Parser in `shared/datis-parse.js`. |
| **Taxi Monitor** | Monitor up to 5 departure fields at once; taxi times sync live via Firebase for all visitors. View-only — adding/removing fields is TMU (controller password) access only. |
| **Taxi Sequencer** (`taxi-sequencer.html`) | Orders each departure runway's taxi queue so successive departures split onto different departure fixes. Each departure's fix is its SID + next fix (the filed enroute transition, else the next fix in the route, else the SID's exit fix, from the FAA CIFP), and its colour is that fix's bearing from the field, so opposite courses are opposite colours and a run of one colour is a run of in-trail departures. On the airport map each departure runway gets a **fan** off its lift-off end with one spoke per fix pointing at it; a spoke goes dashed with a countdown while that fix is closed behind the last departure to it (3 NM in trail, held across every runway). Taxiing aircraft carry their sequence number. Each pair is spaced by the FAA JO 7110.65 interval it needs, as time between takeoff rolls: green diverging, 1 NM when courses split 15° or more immediately after departure, or 10° when both fly an RNAV SID off the same runway (5-8-3a/b), which off the same runway is already there once runway separation (3-9-6a, ~45 s for a jet) is met; red 3 NM radar in trail (5-5-4, ~64 s); violet wake, 2 min behind a heavy and 3 behind a super (3-9-6f). Miles turn into seconds at an initial climb groundspeed (170 kt). Parallels under 2,500 ft apart take the miles and wake rules; runways farther apart release together when courses diverge (5-8-3a2) and only need in-trail spacing when they don't. RNAV SIDs come from the CIFP route type (`data/nav/sid-rnav.json`, `node scripts/build-sid-rnav.mjs`); aircraft still at the gate are rings in their colour. The side panel lists each runway's queue in release order, one row per departure (sequence number, callsign and type, SID + next fix, whether it is split from the one ahead, in trail or behind a heavy, and who it moves ahead of), under two colour bars comparing first-come with sequenced order (red or violet dividers mark in-trail or wake pairs) and how many in-trail pairs the sequence removes; no times are shown. **KATL** sequences by departure gate instead of fix: each SID belongs to a gate (PENCL/VARNM N1, PADGT/SMKEY N2, CUTTN/NASSA W2, KAJIN/POUNC W1, HAALO/BANNG S2, SMLTZ/VRSTY S1, GAIRY/PHIIL E2, JACCC/PLMMR E1, in `DEPARTURE_GATES`), the list and map show the gate code, each gate has its own colour, and the sequence keeps a gate from going out behind itself (worth up to 10 minutes of total wait). The order is the least total wait among orders that jump nobody more than 2 places. Departure runways come from the VATSIM ATIS or the runway chips; runway separation, the miles, the climb groundspeed and the wake times are adjustable. Read-only advice. DEMO runs simulated traffic. Logic in `shared/taxi-sequencer.js`, tests `node scripts/test-taxi-sequencer.mjs`. |
| **Ramp Management** | Stand assignment, a call-order push queue with holds, and stand telex to pilots through Hoppie, per airport (pick it from the dropdown): KCVG, KIAD, KDCA, KRDU, KMCO, KIAH, KAUS, KDFW, KMIA, KFLL, KIND, KATL, KJAX, KDEN, KSDF, KDTW, KMEM and KJFK, with positions from the charts or OpenStreetMap. Airports are layout files in `data/ramp/` listed in `data/ramp/index.json`. Airline arrivals whose callsign is a real flight on today's real city pair get that flight's real-world gate from FlightStats (looked up by vUSAlink-hub, marked REAL); others get a proposed gate from their airline's gates (moved if someone spawns there, flashing red when the airline is full), and departures show their filed proposed time with a countdown. Demo mode runs simulated traffic; live mode shares state through vUSAlink-hub. |
| **Pilot** (`pilot.html`, Ops Center) | For pilots, not ATC: sign in with VATSIM and save your SimBrief username. While you fly a DAL callsign with your ACARS client on Hoppie, DALOPS sends your flight an EFSR (fuel slip) 5 min after you are seen on VATSIM and Hoppie, a planned push update moving the departure 5 min earlier if you connected 30 to 15 min before it (sent 10 min after connecting), a pre-pushback message 8 min before the filed departure time, and a WDR (final weights and SimBrief takeoff performance) at a random time in the last 5 min before it. Sent by vUSAlink-hub (`pilot_acars.py`, `PILOT.md` there); each message also lands in the Airline Dispatch telex log. |
| **Tropo Virtual Airline** (`tropo/`) | A career-mode virtual airline for pilots: dashboard, logbook with a route map, schedules and bids, leaderboard, live map, challenges, achievements, and a career mode (buy airlines and type ratings, dispatcher, airfare, stock market, wagers, pilot shop). **Pay is one global scale** (`PAY_GROUPS` in `tropo/tropo-data.js`, rules in `tropo/tropo-core.js`): 6 aircraft groups, each with a starting hourly rate ($100 regional jets and turboprops, $150 A220/717, $175 A320/737, $200 757/767/A300/A310, $250 widebody, $350 A380) that rises $5 for every 10 hours flown on that group, with no Captain scale. **Type ratings** (`RATINGS`) are taken one aircraft family at a time and cost the pilot no money: an airline they own that flies the type trains them, and they owe it a **training bond** of the pay group's rating price (`st.bond`, `bondAfter` in `tropo-core.js`). Flight pay earned at that airline on that rating's aircraft counts the bond down without reducing the pay; one bond can be open at a time, across all airlines, and it can be paid off in cash. The A320 and the 737 are separate ratings on the same pay scale; the free first rating has no bond. **Flow-up** (`FLOW_UPS`, `FLOW_HOURS` in `tropo/tropo-data.js`): 150 hours on regional aircraft for a regional airline with real ties to a mainline one (Envoy to American, Endeavor to Delta, KLM Cityhopper to KLM and so on) gives that mainline airline free. A regional that flies for several airlines (SkyWest, Republic, Air Wisconsin) gives no free airline: one of its partners, the pilot's pick, sells to them at half price instead, once per regional (`FLOW_DISCOUNT`, `airlineCost` in `tropo-app.js`). hours count per pay group, and a rating belongs to the pilot at every airline they own. A **sector bonus** is paid when each UTC day ends (0000Z): more than 3 flights in a day earn 5% of that day's flight pay for every flight over 3 (`dueBonuses`, `settleDays`). **Income tax** (`TAX_BRACKETS`, `incomeTax`) is charged at the same time on that day's flight pay, each rate on the part of the pay inside its bracket (10% under $1,000 up to 40% from $6,000; a $10,000 day pays $2,950); the bonus and money from friends are not taxed. **Prices** follow size: ratings run from $1,000 (regional) to $6,000 (A380), an airline is priced in a band set by the biggest aircraft it flies (regional $500-2,000, narrowbody $400-6,000, widebody $10,000-22,000; the smallest narrowbody airlines cost about what a regional does, so a regional pilot is a few hours from a bigger aircraft) and moves up inside it with its routes and number of aircraft groups, so a narrowbody airline never costs more than a widebody one. **Crew base**: each owned airline has one, picked from its hubs when bought and free to move (`set-hub`); hubs are no longer sold, and a career that bought extra ones is refunded when it loads. **Airfare is free for now** (`AIRFARE_FREE` in `tropo/tropo-app.js`). **Stock Market** (`#/stocks`, hub `/tropo/stocks`): a share is 1/100 of its airline's price (`tropo/data/stocks.json`, written by the data build; the test fails if it is stale) times a multiplier the hub moves once a day, by up to 5%, on how many hours all pilots flew that airline with TropoCARS in the last 7 days against the 7 before; trading never moves a price. At most 100 shares of an airline, 2% fee per trade, 20% tax on a sale's profit, and a 0.1% dividend for each day the airline is flown. **Wagers** (Friends page, hub `/tropo/wagers`): two friends stake up to $1,000 each on whose next TropoCARS landing is softer; the hub holds both stakes and pays the winner. **Pilot Shop** (`#/shop`, `PROFILE_ITEMS`): titles, banners and badges for the profile card friends see. **Friends** (`#/friends`, hub `/tropo/friends`): pilots add each other by exact pilot name, see a friend's logbook and bids, and send money (at most $5,000 per rolling 7 days). **TropoCARS** (`tropocars/`, its own README) is the Windows flight tracker for MSFS and X-Plane 12: it files a bid's flight time and landing rate to the hub (`/tropo/cars`) when the aircraft is within 5 NM of the destination, or as a diversion to the nearest airport after asking the pilot, and reports its position every 15 seconds for the **Live Map** (`#/map`, hub `GET /tropo/cars/live`, real flights only). The hub, which pays it from `tropo/data/pay.json` (written by the data build from `PAY_GROUPS`; `scripts/test-tropo.mjs` fails if it is stale); `.github/workflows/tropocars.yml` builds it and publishes `TropoCARS.zip` as a release when `AppInfo.Version` is new. The hub changes a career itself for filed flights and money received, so an open page reloads its career every minute and when it regains focus. **Careers** are saved to the pilot's Tropo account on vatflow-hub (`/tropo/career`) while signed in, and kept in the browser only when signed out; a career started signed out moves to the account at first sign-in. **Importing a flight**: on Schedules a signed-in pilot pastes a FlightAware flight link; vatflow-hub checks it against FlightStats (`/tropo/schedule/…`), and a real flight of an airline they own, on an aircraft they are rated on, within 7 days and not already listed, joins that airline's schedule for everyone until the next data build (`builtAt` in `airlines.json`). `tropo/data/codes.json` gives the hub the ticket codes; `EQUIP` in `tropo/tropo-data.js` maps FlightStats equipment codes to aircraft types. A career starts with $0, one free airline (a regional, or an airline under 400 routes with the A320 or 737 and nothing bigger) and one free rating from its fleet. **Schedules are real and worldwide**: `tropo/data/` holds about 920 airlines and 650,000 flights, each listed under the airline that operates it (a SkyWest flight is SKW), built by `node scripts/build-tropo-data.mjs` from the Virtual Radar Server standing data (github.com/vradarserver/standing-data, CC0) and refreshed weekly by `.github/workflows/tropo-data.yml`. The source has no departure times and no aircraft per flight: a pilot sees only the airlines they own, picks an aircraft they are rated on, and gets the flights it can reach; a FlightAware button opens today's real flights for the city pair (a link, nothing is scraped). Fleets come from the source's partial aircraft list plus the hand-kept `tropo/data-src/fleets.json`; an airline with neither gets one stand-in type (`fleetGuess`). The source still carries airlines that have closed; `tropo/data-src/exclude.json` lists the ones left out. Hubs are an airline's busiest departure airports; its price comes from its number of routes (`airlineValue`). **Not real yet**: challenges and achievements pay nothing (the leaderboard and community pages list real pilots, from the hub's `GET /tropo/pilots`). Flights are filed by TropoCARS only (there is no button on the site that files one). Signed out, the site is a landing page (`view.landing`: what Tropo is and how it works) and the sign-in page; a career needs an account. **Sign-in** is Tropo's own (email + password, not VATSIM): `tropo/tropo-auth.js` against vatflow-hub's `/tropo/auth` routes, with an Account page. Views in `tropo/tropo-app.js`, logic in `tropo/tropo-core.js`, career rules in `tropo/tropo-data.js`, tests `node scripts/test-tropo.mjs`. |
| **Gate list** (`gates.html`) | View-only inbound / outbound gate list for a controller, sized for a small browser window next to CRC (`?icao=KDCA`, `?size=lg` for bigger text). Inbound gate is the ramp board's assignment, else today's real flight's gate from FlightStats (REAL), else the airline's proposed gate; outbound gate is where the aircraft is parked. Same live data as Ramp Management. |
| **Preferred Routes** (`prd-check.html`, Center) | Pick an ARTCC or one or more airports (`?artcc=ZDC`, `?apt=KIAD KDCA`): every IFR departure on the ground (under 40 kt within 6 nm of its departure field) and every prefile, with its filed route checked against the FAA National Preferred Routes from its airport to its destination (`data/prd/`, the EDST Route Menu's data). **FLAG** when the route follows none of the preferred routes that apply to the flight, **CHECK** when it is close (every preferred fix in order plus extras, or one item different), **OK** when it matches. No preferred route for the city pair, or none that applies (altitude, aircraft class, RNAV equipment, hours from the EDST's `shared/edst-apr.js`): no flag. SID/STAR chart numbers are ignored and a SID or STAR is accepted where the preferred route leaves it open. Click a row for every preferred route with the differences marked and a copy button. Public, read-only. Logic in `shared/prd-check.js`, tests `node scripts/test-prd-check.mjs`. |
| **First to Land** (`first-to-land.html`, `first-to-land-firsts.html`, `first-to-land-leaderboard.html`) | A challenge for pilots: open US airports and seaplane bases (the FAA's airport data, US and territories) with no VATSIM landing on StatSim since January 2020, on a zoomable map with state lines, filters (state, runway length, paved, lit, public use, in X-Plane, seaplane bases) and a random-field picker. Codes are the FAA's: the ICAO code where there is one, else the FAA identifier (F31, never KF31). vatflow-hub reads the VATSIM feed every 15 s and records the first aircraft to fly in and stop at each one (CID, callsign, aircraft, origin, time; `first-landing.js` there). **Firsts** lists every claim, **Leaderboard** ranks CIDs by how many fields they were first at. The list is `data/first-landing/fields.json`, refreshed daily by `.github/workflows/first-landing.yml` (`scripts/build-first-landing.mjs`: drops fields the FAA closes, refreshes X-Plane coverage and StatSim; `--full` rebuilds from nothing). Tests `node scripts/test-first-landing.mjs`. |

---

## How to Use It

### 1. Set a program (TMU page)

On the **TMU** page, enter an airport and set its **AAR** (arrivals per hour). Optionally add:

- **Route Trail** — minutes-in-trail spacing.
- **MIT** — miles-in-trail (overrides minutes when set).
- **Gate restrictions** — up to 10 per program, each with its own spacing (e.g. `JJEDI4` at 20 MIT, `OZZZI2` at 10 MIT).
- **Expected demand** — your prediction of arrivals per hour over each gate for an event (e.g. `GRNCH` 30/hr, `SNFLD` 20/hr). MIT per gate, the FCA Builder's MIT Monitor and the Apt Dashboard gate timeline use whichever is higher, the prediction or the live count. Remove it when the push is over.

Gates match on the STAR without its revision number, so a rule on `OZZZI2` also covers pilots who filed `OZZZI1` from older navdata.

Programs apply everywhere as **monitoring**: the dashboards, recommended delay, and the departures view. They do not issue a release time.

### Plan an event (TMU → Event planner)

Enter the field, the event date and start/end times (Zulu), the AAR and the event type, and VATFLOW forecasts arrival demand hour by hour and recommends TMIs: none, MIT per gate, MIT plus FCA ground delays, or a ground delay program, with the hours to run them. It also shows the gate split at the peak with MIT for each gate, the biggest feeder origins, and the weather. Staffing is assumed full.

- **Demand:** this field's normal traffic for that weekday and hour (precomputed StatSim history), plus an event peak. The peak comes from this field's most recent [StatSim past event](https://statsim.net/events/past) of a similar length (busiest hour of landings, +15%), or from a reference event you pick from the field's past events (the planner flags the ones most like the event you're planning: same series name, length, weekday and time, time of year, field count), otherwise from its busiest past hours or a default for the event type, or from your own number. `data/event-history.json` is refreshed weekly by the **Event history** workflow (`scripts/build-event-history.mjs`); StatSim lists the last 12 months, and events that drop off it stay in the file, so the history keeps growing (up to 40 per field); with the `STATSIM_API_KEY` secret it also records where each event's arrivals came from, which then sets the gate split. It's adjusted for the time of year, US holiday periods, the incentives you tick, and competing North American events on the VATSIM calendar.
- **Gates:** origins (past arrivals in busy hours, or an estimate from airports' departures and distance) are mapped to the STAR whose entry is closest in bearing.
- **Weather:** NWS gridpoint forecasts (api.weather.gov, US only, about 7 days ahead) at the field cut capacity for IFR, thunderstorms and gusts. A ring 350 nm out flags thunderstorms on each gate's side.
- **Apply** writes the peak-hour gate numbers into the program's expected demand.

### 2. Watch the arrivals (Apt Dashboard)

Enter the airport code to view its arrival flow. The table is sortable and filterable, and the arrival ladder on the right shows the sequence on a timeline (adjustable in 30-minute steps).

**Demand vs AAR** also shows demand by arrival gate in 15-minute bins for the next two hours. Each bin splits the AAR across gates like MIT per gate does: red cells have more arrivals than that gate's slice, amber cells need MIT.

> Rates are set only on the TMU page. The Apt Dashboard is for viewing.

### 3. Issue releases (IDST — active FCA only)

Airport TMU does **not** issue a time. For any pending ground departure in an **active FCA**, open **IDST**, set the same tower / approach / center filters as My Dashboard, and press **RDY** to lock a speakable wheels-up.

The ART **HHMMz** field is the earliest floor, and IDST **prefills it with an estimated taxi time** — how long from the aircraft's present position to its departure runway, plus the departures queued ahead of it for that runway. The estimate is a suggestion: overwrite it whenever the pilot tells you different. Set which runways are departing (and pin any SID to a runway) in the IDST settings drawer — **⚙ → Departure runways**. Leave it unconfigured and the estimate still works, using the nearest runway.

Use **FCA Builder** or **FCA Overview** for the same RDY engine. Destination AAR / MIT on Airport TMU remains recommended delay for informational purposes only.

See the [Tower RDY guide](tower-rdy-guide.html) and [FCA How-To](FCA-howto.html).

### 4. Monitor taxi times (Taxi Monitor)

Add up to **5 departure airports** on the **Taxi Monitor** tab. The app watches ground departures at each field and times the roll from 7 kt groundspeed until 60 kt or altitude climb. Completed samples sync live via **Firebase** (`taximon/samples`) so every visitor sees the same data. Averages appear on **Home** with increasing/decreasing trend and volume context.

Adding or removing monitored airports is **TMU access only** — visitors see the monitor as read-only, and only an unlocked controller (control password) can change the fields. The monitored field list is shared globally via **Firebase** (`taximon/airports`), so every visitor sees the same airports and completed taxi samples.

---

## Multi-Controller Sync

VATFLOW can share state live across positions using Firebase Realtime Database.

1. Enter the same **room name** (e.g. the event name) on each controller's app.
2. Click **Connect**.

Shared across the room: rate programs and restriction entries. Your personal **My Dashboard** airport list stays local to this device.

Status indicator:

- `● LIVE` — connected and syncing.
- `LOCAL ONLY` — working solo (no sync).
- `SYNC ERROR` — check your connection or Firebase setup.

> To run sync, you need your own Firebase project (free tier is fine). Paste your Firebase config into the file, enable **Anonymous Authentication**, and deploy `database.rules.json` (`firebase deploy --only database`). Those rules require auth and only allow `/rooms/$room` and `/taximon/*` — never open root read/write.

---

## Winds Aloft

Enroute time estimates for not-yet-airborne flights are refined using winds-aloft forecasts from the **Aviation Weather Center**. The header shows a `WINDS` indicator with the number of stations loaded.

**Limitations:**

- **US / CONUS only.** Routes outside the coverage area use still-air estimates.
- **Forecast data**, not real-time. Refreshed hourly.
- **Applied only to ground and proposed flights.** Airborne aircraft already report true groundspeed.
- **Requires a CORS proxy.** The AWC API does not allow direct browser requests, so VATFLOW routes the request through a public proxy. If the proxy is unavailable, winds simply don't load and the app falls back to still-air estimates.

---

## Key Terms

| Term | Meaning |
| --- | --- |
| **CFR** | Call For Release — a controller-assigned wheels-up time issued from an **active FCA**. |
| **AAR** | Airport Arrival Rate — how many arrivals per hour a field can accept. |
| **MIT** | Miles in Trail — required distance between successive aircraft. |
| **TMU** | Traffic Management Unit — sets the rates and restrictions. |
| **Gate** | The arrival fix or STAR an aircraft uses to enter the terminal area. |
| **EDCT** | Expect Departure Clearance Time — the assigned wheels-up time. |

---

## Technical Notes

- **Single file.** All HTML, CSS, and JavaScript live in `vatflow-tbfm.html`. No dependencies to install.
- **Data sources:** the VATSIM data feed (live traffic), a global airport database (coordinates), and the Aviation Weather Center (winds aloft).
- **Sync (optional):** Firebase Realtime Database — room sync for programs/CFRs; global taxi sample sync for all visitors.
- **Browser-based.** Nothing is installed and no traffic data is stored.

---

## Disclaimer

VATFLOW is a tool for use on the **VATSIM network for simulation purposes only**. It is not for real-world air traffic control or flight planning.
