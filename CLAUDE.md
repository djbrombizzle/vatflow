# Notes for Claude

## vusalink/edst/index.html: declare row state before start-up rendering

The page draws the board during start-up (`renderBoard` runs from top-level code and `onOAuthReady`), so
anything `renderRowEdst` and its helpers read must be declared with the board state near the top of the main
script, not in a later section. A `const`/`let` declared further down throws "Cannot access … before
initialization" on the first render and stops the whole script: no clock, dead buttons, no host API. This
broke the live EDST for signed-in controllers with traffic (Nov 2026). Test new row features with a row
present at load, for example a saved manual strip in `localStorage.vedst_manual`, not only in TEST MODE.

## vUSAlink EDST: host API used by vUSALink App

`vusalink/edst/index.html` is also loaded by **vUSALink App**
(github.com/djbrombizzle/vUSALink-App), a Windows desktop app that runs next to CRC. The web
EDST is the standard; the app is a thin shell that passes commands typed in CRC to the page.
It relies on the parts below and nothing else. Everything else in the page is internal and
free to change.

**Keep stable**, or the app's CRC mirroring silently stops working:

- `window.vUSALinkEDST`, defined in the "Host API" section near the end of the page script:
  - `version`: currently `4`. Bump it if `command()` or `status()` change shape or meaning.
    The app only sends ERAM handoff lines to pages that report version 2 or higher, and only turns on
    CRC echo for version 3 or higher.
  - `setHost({crcEcho, results})`, `echoResult({id, ok, why, off})` (v4): with `results: true` each `crcEcho` post has
    a string `id` and the app answers it through `echoResult`. The `.AM` entry and the MCA show "SENT TO CRC" only
    after `ok` (typed, not accepted: CRC's answer isn't read), and say what to type by hand otherwise. No answer in
    30 s counts as failed. An older app (no `results`) shows as "PASSED TO vUSALink App (NOT CONFIRMED)".
  - `setHost({crcEcho})` (v3): vUSALink App calls it after load. With `crcEcho: true`, `sendUplinkEntry` posts
    `{t:'crcEcho', text}` via `window.chrome.webview.postMessage` after a successful uplink whose entry has a
    `crc` field (the ERAM equivalent without the FLID, e.g. `QU LUNNI`; the page appends the callsign). The app
    types it into CRC's MCA (its "CRC ECHO" toggle). Builders that set `crc` (formats from CRC's ERAM command
    reference, docs.virtualnas.net/crc/eram): `buildAltMessage` (`QZ`; with the menu's TEMP toggle `QQ`; a block
    altitude has no `crc`: block altitudes aren't echoed, and the MCA rejects `QZ lo B hi` with ILL ALT), `buildSquawkMessage` (`QB code`), `buildHdgMessage` (`QS hhh`, not PH),
    `buildSpdMessage` (`QS /kt`, not Mach or a toggle: CRC has no typed form for those),
    `buildRouteDirectMessage` (`QU fix`, NOW/ABLE only), `buildRouteUplinkMessage` (`AM {FLID} RTE <route>`,
    route converted by `eramRoute` to ERAM dots), and `buildMcaUplinkEntry` in `shared/edst-mca-commands.js`
    (QZ/QQ/QU/QS, not Mach, not UC). `crc` has no FLID unless it contains a `{FLID}` placeholder (`crcLine`).
    Commands from `command()` (`source` crc/host) pass `{noEcho:true}` so CRC's own commands are never typed back
    into it. Only set `crc` where CRC has the same command: the app types it for real, and CRC amends the flight
    plan on vNAS. Not posted in a CRC browser tab (no `setHost` call).
  - Plans Display (PLANS; `shared/edst-plans.js`, tests `node scripts/test-edst-plans.mjs`): its amendments post
    `{t:'crcEcho', text, amend:true}` once per line from `crcAmendLines`: `QZ`/`QQ`, `QU` (direct-to), and
    `AM {FLID} RTE|SPD|TYP|BCN|RMK` (CRC's AM takes one field per command). The app types only A-Z, 0-9, space and
    `. / + -` (`CrcType.VkFor`, `+` since v0.3.6); `planSendAmend` doesn't post lines with other characters.
  - GPD (ERAM Graphic Plan Display): `shared/edst-gpd.js` (data block text, range, future time, block placement;
    tests `node scripts/test-edst-gpd.mjs`) and `shared/edst-gpd-map.js` (Leaflet map + HTML/SVG aircraft overlay).
    Its menus reuse the Plans Display popup (`#plansub`, `openPlanSub`); amendments go through `planSendAmend`, so
    they echo to CRC the same way. GPD state is declared with the board state near the top (refreshGpdMap runs from
    renderBoard during start-up). The GPD is a window: it is not in `menusOpen()` and doesn't close on outside clicks.
  - Approach boundaries: `data/approach-boundaries.geojson`, built by `node scripts/build-approach-boundaries.mjs <TRACONBoundaries.geojson>` from a
    SimAware TRACON Project release. CC BY-SA 4.0: keep the credit in the file and in the GPD's Map Features menu.
  - `menusOpen()` stops the list from being redrawn. Only list menus tied to an aircraft row there, never a window
    that can stay up (SIG, NOT, GI, WX REPORT, ...): traffic and alerts would freeze behind it.
  - Windows that stay up are in `WIN_IDS` (z-index 60-69 by `raiseWin`, dragged position in `vedst_winpos`); menus
    close on an outside click and are z 90+. A new window goes in `WIN_IDS` and `WIN_BTN`, not in the outside-click list.
  - Acknowledged conflicts: change them only through `setProbAck` (both aircraft of a pair); `pruneProbAcks` drops
    them when the conflict is gone.
  - Altitudes: `assigned[cs]` is the assigned altitude and `interimAlt[cs]` a separate interim (QQ / TEMP / INT).
    Set them through `applyAltEffect`; `clearedAlt(cs)` is what the aircraft is cleared to now.
  - ACL coding (`shared/edst-acl-coding.js`, tests `node scripts/test-edst-acl-coding.mjs`): wrong altitude for direction,
    non-RVSM, boundary crossing, sort orders, hold data. The page's `altCoding`, `boundaryOf` and `sortAclList` use it.
  - Rows: never use `displayList()[idx]` for a click; a conflict sort can reorder the list after it was drawn. Use
    `rowAc(idx)` / `rowIdx(cs)`. Note lines are extra `<tr class="note-row">` without `data-cs`.
  - Holds: `holdData[cs]`, changed only through `setHold` / `clearHold`. `holdActiveCs` = at the fix now (not probed);
    `trackFixes` moves a hold there and warns before the EFC. CRC has no hold command, so holds are never echoed.
  - Anything kept per callsign goes in `pruneOldFlights`' `stores`, so it's dropped 2 hours after the flight is gone.
  - Keep and New: `keepCs` (changed only through `setKeep`) keeps an aircraft listed under every filter; once it has left
    the traffic `keptRow` draws its last snapshot (`keepSnap`, class `gone`, not probed) until Clean Up. `rowSeen` /
    `rowNew` drive the N; aircraft present when the list or filter is first drawn aren't marked.
  - Preferred routes (`shared/edst-pref.js`, tests `node scripts/test-edst-pref.mjs`): `prefFlag` flags departures from our
    own center only, and not after an amendment here. `togglePrefAck` accepts one. EDCTs and ground stops (`depProg`) are
    read from `ids/vatflow-hub.js`, listen only: the EDST never writes to that hub.
  - Departure List marks: `depMarks` (check-off with the plan it was checked against), `depPaths` (filed path for the
    wrong-altitude check). A changed module the page imports with `?v=N` needs N raised, `edst-dep-list.js` too.
  - Departure List N / K: `depNew` (first seen since the list was loaded, `noteDepRows`) and `depKeep` (last row, class
    `gone` once it has left the feed). Both lists share `splitPosted` for manual posting (`settings.postingMode`,
    `settings.depPosting`): waiting rows are drawn last, after a `tr.post-sep` that has no `data-cs`. In manual mode only a
    click on the N files a row (`markRowSeen` does nothing).
  - Restrictions window (`shared/edst-restrictions.js`, tests `node scripts/test-edst-restrictions.mjs`): reads the same
    ZJX / ZDC SOP and LOA tables and matchers as the crossings pages; add a center's data there, not in the EDST. Yellow =
    our center gives, white = it receives. `parseCrossing` fills in X RES (`openXresMenu`'s `pre`) and must return no
    altitude when the text leaves any doubt. vNAS rows come in through `setVnas` (`restLoadVnas`, centers in `VNAS_CENTERS` only; rules read
    by `dside-vnas.js`); what it can't check is `partial` (`?`). LOA rules count only where the route enters `from` before `to`.
  - Local commands (`shared/edst-local-commands.js`, tests `node scripts/test-edst-uu.mjs`): `UU`, `QF`, `AM` and `QP` typed
    in the EDST MCA only (`mcaLocal`), ignored from `command()`. `UU` and `QF` never send anything. `AM` goes through
    `planSendAmend` (`mergeRoute` = CRC's partial-route rules); `QP` is posted as `crcEcho` with `amend: true`. No CPDLC. The global keydown sends
    typing to the MCA unless a field has the focus or a menu is open; a new menu must be known to `closeMenus`.
  - Outages (`shared/edst-outage.js`, tests `node scripts/test-edst-outage.mjs`): every fetch reports through
    `svc(name, ok, {why})`, also in its failure path; two failures in a row = DOWN. Sign-in errors aren't outages.
    `syncOld` marks title bars OLD after 90 s without traffic.
  - NOTAMS window (`shared/edst-notams.js?v=N`, tests `node scripts/test-edst-notams.mjs`; hub `notam_feeds.py`): TFRs, FAA airport status and VATSIM
    ATIS notices, none needing a key. Real-world delays and ATIS notices are `quiet`: they never alert. A failed poll keeps the last list
    (`okAt`, OLD). New = an id not in `notSeenIds`; it stays in `notNewIds` (the count) until acknowledged (`ackNot`). The FAA's NOTAM Search
    refuses programs: link to it (`notFaa`), never scrape it.
  - GI: the hub numbers messages from 1 again after a restart. Keep read / deleted by `giKey` (id@time), and let `giPollReset` start over when
    the hub's `giId` goes back or the center changes.
  - UA (Update Area; `shared/edst-ntml.js?v=N`, tests `node scripts/test-edst-ntml.mjs`): NTML from `/hub/ntml`. Providing flashes until acknowledged
    (`uaSeen`, `vedst_ua_seen`, keyed by text and start, not by Discord id: reposts mustn't alert again); requesting is only listed. MSG WAIT stays
    CPDLC only, and NTML stays out of GI. Text comes from Discord: always `esc` it.
  - `planFp` overlays `fpAmends[cs]` (TYP, BCN, SPD, RMK sent to CRC) until the VATSIM plan's value changes. `plansTickFn` runs while there are
    plans, window open or not: trial plans are on the GPD too.
  - `flashStatus` for messages; `comingSoon(label, true)` only for buttons that aren't built.
  - Suppressed SIGMETs and NOTAMs: `setSigSuppressed` / `setNotSuppressed`, kept 24 h. The list must always say how many are hidden (`supCount`).
  - Row marks: `rowMark[cs]` `{spa, hl}` (Special Posting Area, highlight; both lists), `pointOuts[cs]` (after an accepted `QP`),
    `freqForce` (hand-set on-frequency mark, display only). Extra rows (`spa-sep`, `note-row`) have no `data-cs`.
  - `aclHidden[cs]`: live aircraft deleted from the list. Only `displayList` filters them, they are still probed, and they must come back for
    a red alert or CPDLC (`hiddenNow`, `redAlert`). The title bar always says how many. Not applied in the CRC and LIST layouts.
  - Procedure altitude: `interimProc[cs]` beside `interimAlt[cs]` (`110P350`; CRC `QQ P110`). The SID is the first route element, the STAR the
    last (`viaMessage`); leave the name out when unsure. Relative headings / speeds have no CRC command: never echo them.
  - `[XXX]` (`unknownElements` in `edst-trial-path.js`) only when both airports are in the navigation data's coverage, or every overseas flight gets it.
  - Window sizes are in `winSize` (`vedst_winsize`), text settings in `winText`; `resetWindows` (`UU R`) clears both. New windows: `.maxb` / `.mbtn`.
  - SIG also lists CWAs from the hub (`/hub/cwa`); `cwaOk` false must not hide the SIGMETs. GI `to` needs the hub that filters addressed messages.
  - Interim cleared: `QQ <FLID>` with no altitude (`delInt` in `crcAmendLines`, `delInterim` in `applyAltEffect`).
  - Conflict probe (`shared/edst-conflict-probe.js`, tests `node scripts/test-edst-conflict-probe.mjs`): bright = on
    the cleared path (to the interim if there is one, else the assigned altitude); muted = only past an interim. The
    hub sends the whole filed route, so fixes already passed are trimmed, unless `ac.routeFromHere` (a trial route).
    Those routes leave the airports out: `ctx.airport` (page: `probeAirport`) gives them, or there is no descent to the destination and no approach control area.
    `createTrackLog` (page: `probeTracks`) measures each aircraft's climb rate and track. With nothing assigned an aircraft is flown the
    way traffic really flies (`altitudeProfile`), never climbed back to its filed altitude. Closest approach is worked out exactly between
    samples: don't go back to time steps. `segments[].with` names the partners, for Show on one problem. The GPD imports it with
    the same `?v=N` as the page, so the SAA data loads once.
  - Trial and amended routes get their fixes from `shared/edst-trial-path.js` (tests
    `node scripts/test-edst-trial-path.mjs`). Without data, say the aircraft isn't probed; never probe the old route.
  - ACL Route field: `shared/edst-acl-route.js` (ERAM dotted route `aclRouteText`, `remarksOf`, `fifrCheck`; tests
    `node scripts/test-edst-acl-route.mjs`), drawn by `aclRouteCoding` in the page. Remarks and the equipment suffix
    come from the VATSIM feed (`plansFps`, refreshed with traffic). Page font: `ERAM` (ERAMv110, base64 @font-face),
    falling back to `EDST` for missing glyphs.
  - Route Menu (ACL route click; ERAM 3.2.1.2): modes Trial Plan / Amend / Amend + Uplink (`rtMode`, `rtGo`); Trial
    and Amend go through `planRouteGo` (Plans Display), Amend + Uplink sends the CPDLC entry with `{noEcho:true}` and
    then `planSendAmend`, so CRC gets the change once. APRs: `shared/edst-apr.js` (tests `node scripts/test-edst-apr.mjs`)
    over `data/prd/to-<DEST>.json`, built by `node scripts/build-prd-data.mjs` from the FAA prefroutes_db.csv
    (data/source; refresh every 56 days). `tfmReroutes` (cs -> reroute) is filled
    by `matchReroutes` from VATFLOW reroute advisories (`VatflowHub.onAdvisories`, listen only; `shared/edst-tfm.js`, tests
    `node scripts/test-edst-tfm.mjs`). Nothing is ever sent to the pilot or CRC without a click.
  - AMEND buttons (ALT, CODE, HDG, SPD, route menus): `amendEntry` applies the selection to the EDST's own state
    (assigned alt / heading / speed) with no CPDLC uplink, and posts `{t:'crcEcho', text, amend:true}`, which the
    app types even with CRC ECHO off. Works for aircraft not on CPDLC. Nothing selected: AMEND keeps its old job
    (remove the last queued uplink).
  - `command(text, {source})`: returns a Promise of
    `{ok, action: 'uplink' | 'amend' | 'handoff' | 'ignored', flid, error}`
    (`handoff` also carries `sector`, `facility`, `freq`).
  - `setCids({CALLSIGN: {cid, sector}})` (v2): replaces the table of CRC CIDs that the app learns from CRC
    QF readouts (`crcCidByCs`). The ACL shows the CID left of the callsign. It shows `(sector)` after the
    callsign only when another sector owns the track: never when the aircraft is on our voice frequency
    (`tunedToOurFreq`), and never for our own sector(s) (`mySectors`, from the vNAS feed or our `_NN_CTR`
    callsign). See `otherOwnerSector`.
  - `status()`: returns `{signedIn, canControl, testMode, listMode, refreshMs, mySectors}`.
- Behaviour behind `command()` (implemented in `mcaExecute(text, opts)`):
  - `source: 'crc'` or `'host'`: the FLID must be typed. Never fall back to the selected row
    (that could uplink to the wrong aircraft). Verbs other than QZ/QQ/QU/QS, or a missing
    FLID, return `{action: 'ignored'}` without touching the MCA feedback.
  - With `/U`: CPDLC uplink, same checks as the EDST MCA (NOT AUTH, NO TRACK, NO CPDLC).
  - Plain `QZ <alt> <FLID>` (no `/U`): local amendment only. It sets `assigned[cs]`, records
    `altAmended[cs]`, sends nothing, and returns `action: 'amend'`. The altitude menu
    (`openAltMenu`) opens with that altitude pre-selected (one-shot).
  - QQ/QU/QS without `/U`: reject with `REQUIRE /U`.
  - `QS /<kt>` uplinks `MAINTAIN <kt>KT`; `QS /M.<nn>`, `QS /M<nn>` or `QS M.<nn>` uplinks `MAINTAIN M.<nn>`
    (coded under the speed as `M.<nn>`, like a UC Mach crossing). A bare `M80` is not accepted: it would parse
    as a callsign.
  - `UC <position> A<alt>|S<kt>|M.<nn> [/reason] <FLID>[/<FLID>…]` (ERAM crossing restriction; the command
    itself is the uplink, no `/U`): parsed positionally by `parseUcCommand` in `shared/edst-mca-commands.js`.
    An altitude crossing is coded under the ACL altitude (effects `alt`), and below FL180 the destination
    altimeter is appended. A speed or Mach crossing is coded under the speed (effects `spd`). Several FLIDs
    send one uplink each. vUSALink App clears UC lines from CRC's MCA (CRC has no UC) and only does that
    for v2 pages.
  - ERAM handoff `<sector> <FLID>` (e.g. `11 AAL004`; sector is 1-2 digits, a letter, or a
    letter + 1-2 digits; parsed by `crcHandoffParse`): if the aircraft is on CPDLC, the row
    shows `▶|` + `(sector)` (`crcHandoffs`, `crcHandoffHtml`). Clicking it sends CPDLC
    `CONTACT` via `sendHandoff` to the receiving sector, resolved from the vNAS public feed
    (`live.env.vnas.vatsim.net/data-feed/controllers.json`, `positions[].eramData.sectorId`)
    and falling back to an online `<prefix>_<sector>_CTR`. If it's unresolved, the click
    opens the HANDOFF menu. Right-click dismisses. Not a CPDLC aircraft or unknown, with
    source `crc`: `ignored`. `240 AAL004` (implied altitude) and `11 413` (a CID) are not
    handoffs.
- `shared/edst-mca-commands.js`: `parseMcaCommand(raw, {requireU: false})` must report
  `uplink` as whether `/U` was actually typed. Tests: `node scripts/test-edst-mca.mjs`.
  A typed FLID that isn't a callsign goes through `resolveFlid` (CRC CID, then discrete beacon); one that isn't
  found is rejected, never replaced by the selected row. CRC/host commands pass no resolver and get `NO FLID`.
  The page imports this file and `edst-plans.js` with `?v=N`: raise it when the page and the file change together.
- Traffic refresh is `vatsimRefreshMs()` (15 s; LIST windows 4 s). The app no longer
  overrides it, so the page owns the rate.

**vUSALink-Lite link** (`liteLink()` near the host API): vUSALink-Lite is a tray program (same repo as
the app) for controllers who keep the EDST in a CRC browser tab. The page connects to
`ws://localhost:47613/link`: it keeps retrying in a WebView2 host (CRC tab) or with `?link` / `vedst_link`,
and tries once in a plain browser. It sends `{t:'hello', page:'edst', api, list}` and handles
`{t:'cmd', id, text}` → `vUSALinkEDST.command(text, {source:'crc'})` → `{t:'result', id, ok, action, error,
flid, sector, facility, freq}`, plus `{t:'cids', map}` → `setCids(map)`. The `LINK` chips (`statLink`,
`crcStatLink`) show the connection. Keep these message shapes stable with the host API.

If one of these has to change, change it here and in the app together (the app checks
`version` on every page load). Since v0.3.2 the app has no fallback for a page without the API: it passes
nothing on and leaves CRC's line alone.

The other user of `mcaExecute` is the EDST MCA itself. The CRC `.openurl` aliases and the `?cmd=` / `?acid=` URL
intent they used were removed in Nov 2026 (vUSALink App and Lite replace them); don't bring back a URL that sends
CPDLC.

## vUSAlink EDST: Virtual D-Side

The `D-SIDE` window (`#dsidemenu`, section "Virtual D-Side" in the EDST page). On for everyone since 19 Dec 2026 (not in the LIST
windows). Opening the page once with `?dside=0` turns it off in that browser (`vedst_dside_on`), and none of its modules load; `?dside` turns it on.

- Advisory only: it never uplinks, amends or types into CRC. A click on an LOA alert opens the normal altitude menu. Keep it that way.
- `shared/dside-core.js` (pure): altitude rules from SOP / LOA text, sector ownership, LOA / DV / MIT / CFR alerts, acknowledge.
  `shared/dside-ntml.js`: NTML text as data; a form it doesn't know is `raw` and is shown as "NOT CHECKED", never guessed.
  `shared/dside-live.js`: feeds and tables. A center gets LOA checks by an entry in `PACKS` (ZJX and ZDC now); every center gets MIT and CFR.
- MIT: a pair projected under 75% of the restriction (`MIT_REMIND`; under 15 for a 20 MIT) is listed, measured at the fix or the edge of the center,
  whichever comes first. The NTML line always says the smallest gap found, so no alert can't be read as "spacing is fine".
- NTML forms: `via ZJX78COMBINED` = the flow handed to whoever works ZJX sector 78 (`receiver`: first sector past our line with a known
  controller; combined sectors from vNAS), spacing at our line; `via X STOP RRTE Y/Z` = `reroute` (RTE alerts; `/` = either, words in a row
  = all); `CLT DEPS TO MCO ...` limits it to those departures. Only restrictions the watched center itself provides are checked.
- Helpers (`shared/dside-helpers.js`, pure): how to fix a MIT gap, frequency check, not descending (CONF, in dside-core), load forecast, neighbor
  changes, relief briefing, emergency codes / disconnects, off route, what to say, urgent first. Each has a switch in OPTIONS (`DS_OPTS` in the
  page; `dsCfg.cats` or `dsCfg.tools`): a new helper goes there too, and must do nothing when off. Not saved yet = on, except `DS_OFF`.
  The frequency check needs a position (hub `pilotFreqs`) and says nothing about an aircraft whose frequency isn't known.
- LOAD: one hour, airborne plus departures (`DEPARTURES` button = `DS_OPTS` `deps`). A departure is an aircraft on the ground at its filed origin: taxiing = off in
  `TAXI_MIN`, parked = its P-time or `PARKED_MIN` from now, whichever is later; without a P-time, or 30 min past it while parked, it's listed but not counted.
  `PREFILES` button (`prefiles`, off by default): pilots not connected yet, off 10 min after the P-time or `PREFILE_MIN` from now; old ones are dropped.
  `sectorPlan` = the sectors it goes through. EDCTs and ground stops aren't used. The "over the limit" notice looks 30 minutes ahead only (`soon`).
- LOAD counts by sector use the altitude bands of the REGION features when the file has them (`bandedAreas`; ZDC): outlines alone overlap. A band owned by
  another center (`ZNY`, `ZTL`) isn't counted. ZDC split (`SPLITS`, `splitPlan`, OPTIONS `split`): the standard 2-way / 3-way depictions, ZDC only. It picks the
  fewest positions that keep each under `splitAt` (the controller's own number, typed on the LOAD view, default 30; not `loadAt`) over the hour; the 3-way only relieves ZDC12 (ZDC32 is the same in both).
- Steady alerts: climb / descent comes from real feed updates only (`last_updated`; the same feed is often served twice); an alert on screen
  gets `KEEP_MIN` past the horizon, a MIT alert stays until the whole restriction is back, and `steady` in dside-live holds one for a minute.
  Changing a setting calls `forget()`. Whole center with CENTER typed also shows rows between its own sectors (`inner`); working it alone doesn't.
- CENTER (`dsCfg.center`, or `?dside=ZJX`): watches a whole center with no position or sign-in. ALL A/C lists every aircraft checked, alert or not.
- vNAS restrictions (`shared/dside-vnas.js`, OPTIONS `vnas`): every center in `VNAS_CENTERS` (all but ZJX and ZDC, which are in `PACKS`), from the hub's
  `/hub/vnas-restrictions?artcc=` (vNAS allows only its own sites to read its API in a browser). The Restrictions window uses the same list and reader
  (`vnasRule`, `routeHas`, `condHolds`): run both test files after a change. A rule that can't be checked gets `skip` and is listed as NOT CHECKED; one with a
  condition we can't read is `unsure` (the `?`). A route is taken as coded only when every part looks like a fix, navaid, airway or procedure (`coded`, `WORDS`).
  An approach control's boundary with no fix is an estimate (`APPROACH_NM`), also unsure. Sector outlines have no altitudes: `strata` only tells low from high.
- The number left of an alert (`act`, heading ACT IN) is the minutes until something has to be said; `at` is when it reaches the restriction.
- Tests `node scripts/test-dside.mjs`. Tuning: `node scripts/replay-dside.mjs [--sectors 78,15] [--at 180] [--list]` replays the recorded
  KMCO event of 9 Oct 2026. Run it after changing a threshold and compare the average number of alerts on screen.
- It reads the raw VATSIM feed the page already has (`lastFeed()` in `edst-plans.js`), not the hub's list, which stops 20 NM outside the center.
- Alerts say "verify" when the EDST doesn't know the assigned altitude (`clearedAlt`), "due" only when it does.
- `dsideByCs` and `dsideAck` are declared with the board state (rows read them during start-up); `dsideAck` is in `pruneOldFlights`' `stores`.

## Web Cab (cab.html) and webcab/

The Tower Cab's console screens in a browser. `webcab/` is generated by `node scripts/sync-web-cab.mjs [msfs-tower-cabs checkout]`: the
cab's screen code copied as is, and its `common/vatflow-*.js` bundles rebuilt from this repo's `shared/` (so they run current VATFLOW
code). Never edit `webcab/`: change the cab and sync again. The page is `cab.html` + `shared/web-cab-app.js` (plain script: the cab's code
is globals). Tests `node scripts/test-web-cab.mjs`; it fails when a file the page loads is missing.
- One `ScreenHost` per tile (screen ids `WEB1`..`WEB9`, the app picked in MENU kept as VatflowStore `SCREEN_WEB<n>`), drawn at 1024x768 and
  scaled by CSS transform (the cab's click math uses getBoundingClientRect, so taps still land). POP OUT opens `cab.html?pop=<app>&n=<id>`.
- `compat.js` swaps `fetch` for XMLHttpRequest for the sim: the page saves the browser's own first and puts it back.
- The strip reader (`vatflowStripFeed`) and STRIP SYNC run in the main window only, strips shown or not (DEP SEQ, DEP TIMER and the IDS
  intervals need it); pop-outs read the same localStorage, and two readers would print strips twice.
- Video maps: `cfg.facilitiesBase` = the hub's `/hub/vnas-maps/<ARTCC>.json` (vatflow-hub `vnas-restrictions.js`; vNAS refuses other sites
  the ARTCC file). The map drawings are read from vNAS directly.
- No sim: TWR INFO gets the METAR's wind as its wind sensor and no sim altimeter; the runway / windshear alarms have no sound.

## Cab View (cab-view.html) and cab/

`cab/` holds copies of the VATFLOW Tower Cab's airport code (github.com/djbrombizzle/msfs-tower-cabs,
`towers/vatflow-cab/package/html_ui/Pages/VCockpit/Instruments/VatflowTower/common/`): change them in the cab and copy
them again (cab/README.md). The 3D view is `shared/cab-view-3d.js` (three.js from jsDelivr, pinned in the page's import map) over
`shared/cab-view-core.js` (pure; tests `node scripts/test-cab-view.mjs`). Ground layers are drawn flat with no depth, in `ORDER`,
and every ground triangle is turned to face up in `groundMesh`: a new ground layer goes through `groundMat` / `groundMesh`.
The picked aircraft is the cab's `VATFLOW_SELECT` localStorage key (twr-ops.js), shared with ids.html. Display only: it sends nothing.
Aircraft models: `data/models/aircraft-<class>.glb`, one per class of `CLASSES` in cab-view-core.js, built by
`blender --background --factory-startup --python scripts/blender/build-aircraft-models.py` (Blender 4.2+; it reads CLASSES, so re-run it
after changing a class). Never edit the GLBs by hand. The page swaps in its own materials by material name (body, tail = airline colour,
engine, gear, window, rotor) and takes the lights from the `light_*` empties; a class whose file doesn't load keeps the simple shapes
(`classGeometry`). Traffic waits for the models at most 8 s. test-cab-view checks each file's parts, lights, size and axes.
Detailed models by type: `data/models/types/<TYPE>.glb` (Draco) + `index.json` (types, `alias` for codes drawn by another type's model),
built by `blender --background --factory-startup --python scripts/blender/build-type-models.py` from `scripts/blender/aircraft-types.json`
(overall sizes, gear, engine and door stations from the makers' airport planning documents; shapes partly estimated, per-type `sources`).
Change a type in the JSON and rebuild; never edit the GLBs. Materials by part (body, tail, engine, metal, dark, window, seam, gear, prop).
The page loads a type only when it is in the traffic (`typeModelCode`) and draws it while it is big enough on screen (`nearDetail`, so the
binoculars bring it in); otherwise, or until it has loaded, the class model. The Draco decoder comes from jsDelivr at the import map's
three.js version (`DRACO_PATH`): change both together. test-cab-view checks every type's file against the JSON (length, span, height).
Airline logos: `data/logos/<ICAO>.png` + `index.json` (`airlines: {DAL: {file, w, h, tail, source}}`), projected on both sides of the fin
(the `tail` part) with DecalGeometry (`finLogos`, placement `finLogoPlace`). A callsign with no airline code, or an airline that isn't in
the index (made up, or no logo found), gets the plain `DEFAULT_TAIL` blue and no logo. Logos come from Wikimedia (Commons or English
Wikipedia); keep each file's `source` in the index. Build the index with `node scripts/build-logo-index.mjs` after adding a file.

## Approach page (approach.html)

Tools for TRACON controllers, `?tracon=<id>` (boundary from `data/approach-boundaries.geojson`). Advisory only: it sends nothing to pilots,
CRC or the hub. Pure modules with tests: `shared/approach-core.js` and `shared/approach-center.js` (`node scripts/test-approach.mjs`),
`shared/approach-mva.js` (`test-approach-mva.mjs`), `shared/approach-minima.js` (`test-approach-minima.mjs`); the page is `shared/approach-app.js`.
- What center wants reads the parent center's vNAS rules (`/hub/vnas-restrictions?artcc=`) through `traconRules`: owning = TRACON gives,
  requesting = TRACON receives. It reuses `vnasRule` from `dside-vnas.js` with the owner as `artcc`; run `test-dside.mjs` too after changing that file.
  A rule it can't check is listed as NOT CHECKED; an unknown flow or condition marks the alert `(?)`, never drops it in silence.
- Runways in use come from VATFLOW's shared reader `shared/taxi-atis.js` (VATSIM ATIS first, then FAA D-ATIS, asked only for fields on
  atis.info's station list), then the METAR wind, then the flow the traffic lines up on. The map, the sequence and the vNAS flow rules all use
  `S.arrRwys`; always show where the runways came from (`S.rwySrc`).
- NTML panel: hub `/hub/ntml` rows where this TRACON or its center gives or gets, or the destination is one of its airports. With none it says so.
  The map's altitude ceiling (`vatflow_approach_ceiling`) never hides an alerting or picked aircraft.
- Workload threshold (`vatflow_approach_workload`, top bar): `workloadForecast` counts each aircraft the TRACON works in the next 30 minutes once
  (inside now, arrivals reaching 40 NM of their field, low traffic entering, connected departures, IFR prefiles from our fields as D-Side's
  `wheelsUp`). `workloadLevel`: red when connected aircraft go over the threshold, yellow when prefiles take it over. ACK hides the popup until it gets worse.
- Minimums are TYPICAL (the CIFP has none): every place that shows them must say so. The MVA panel is a heads-up, not an MSAW: IFR only.
- `data/mva` is built from the FAA's AIXM MVA charts and `data/nav/approaches.json` from the CIFP; refresh both with the nav data (every 56 days).

## FSM tab (fsm.html) and the Command Center

The Command Center's FSM links (`openFsm` in `shared/command-center-app.js`) open `fsm.html?apt=…[&gdt=1]` in a tab named
`vatflow-fsm`; a tab already open is reused (`window.open("", "vatflow-fsm")`, then `{t:'open', apt, gdt}` on the
`vatflow-fsm` BroadcastChannel; the FSM answers `open-ack`). Keep these message shapes in step on both sides:
`ping`/`pong`, `fsm-up`, `advs?` → `{t:'advs', list}` (the CC's browser-only advisories, only while the hub is offline),
`adv-local {advisory}` and `adv-end {id}` (FSM → CC while the hub is offline), `program {apt, id, proposed}`.

Programs issued in GDT mode (`shared/fsm-gdt.js`) are hub `cc-add` advisories: `kind` gdp/gs/free, `gdp {aar, start, end,
max, avg, scope, reason}`, `gdt {type, start, end, rates, popups, reserve, delayLimit, dasMult, earliestRslotMin, minEdctMin, schedArr, scope,
include, ctl, causal, stats, cumStart, op}` and, for an actual GDP, `edcts`/`dla`/`revised`. The hub keeps `gdt` through
`cleanJson` (16 KB, 120 keys per object, 400 per array), so per-flight control types are arrays: `gdt.ctl = {DAS: [cs…],
RSLOT: […], COMP: […]}` (read by `fsm-data.js` `record`). Purge = `cc-end` + a `free` advisory. ECR = hub `cc-edct
{id, cs, t, dla}` (t = 0 releases the flight). The old in-page FSM window is kept as "FSM quick view".

`fsm-guide.html` (Help > Event Guide, tab `vatflow-fsm-guide`) is the plain-language event guide. It names real menus and buttons
(View > GDT Mode, Program Type, Model, Run Proposed / Run Actual, Coversheet, ECR, the colour key): rename them there too.

The models in `shared/fsm-core.js` follow the FSM v8.4 algorithms (Appendix C): RBS++ queue order (exempt by ETA, then flights
holding a slot by that slot, then the rest by `wheelArrival` = IGTA - taxi), Delay Ceiling (`delayLimit` past BETA, every GDP type),
Remove Small CTD Change (`MIN_CTD_CHANGE_MIN`), compression open slots with an owner carrier and floor, sequential airborne holding.
Exemption by departure time uses the flight's CTD when it has one. The Schedule-Arrival exemption (`schedArr`) stays off by default.
No exemption by departure time by default (`exemptActiveOnly: true`, `exemptWithinMin: 0`, and `?? 0` in fsm-core): on VATSIM most ground
flights are expected to leave within 45 minutes, so the old default exempted nearly all of them. The user sets one in Scope if wanted.

## TBFM pages (tbfm-tgui.html, tbfm-pgui.html, awd.html)

Opened from the Command Center's TBFM menu (`openTbfm` in `shared/command-center-app.js`, named tabs `vatflow-tgui-<APT>`,
`vatflow-pgui-<APT>`, `vatflow-awd`). Labelled as a simulation aid: no FAA logos, seals or data claims.

- `shared/tbfm-core.js` is pure and deterministic: every browser must get the same schedule from the same feed and shared
  state, or frozen STAs disagree. Tests `node scripts/test-tbfm.mjs`. Spacing is rounded up to whole seconds.
- Shared state lives on the hub (`tbfm-sync.js` in vatflow-hub, tests `node test-tbfm-sync.js`): keep the op names and shapes
  (`metering`, `config`, `rate`, `mit`, `block-add/del`, `slot-add/del`, `seq-add/del`, `manual`, `freeze`, `resched`,
  `resched-all`) the same in `applyLocal` (practice mode) and on the hub. Freezes: the first client publishes, everyone adopts.
- `shared/tbfm-live.js` schedules nothing until airports, nav data and winds are loaded and a feed was read after that:
  straight-line ETAs frozen at start-up would stick. Pop-ups exist only once something was scheduled (`firstRun`).
- The PGUI follows the TGUI's `{t:'sched', apt, at, view}` on BroadcastChannel `vatflow-tbfm` (20 s), and runs its own engine
  otherwise. `{t:'sel', apt, id, center}` links the selection.
- Airports: `data/tbfm/<APT>.json`, listed in `data/tbfm/index.json`. KATL is hand-made (`"hand": true`); the others are generated
  by `node scripts/build-tbfm-adaptations.mjs` from the nav data (re-run it after a nav data refresh; test-tbfm checks the files are
  up to date). A meter fix's `gates` names, per STAR, the fix where that STAR's ETA is taken when it joins the meter fix without
  passing it; `gateFixFor` takes `{name, ll}` and falls back to the route point nearest the meter fix (15 nm).
- `tbfm-guide.html` (GUIDE ? on the TGUI and PGUI, tab `vatflow-tbfm-guide`) is the plain-language guide. It names the real buttons, menu
  items, colours, marks and access levels: change it with them.
- Not built yet (brief phases 6–9): EDST meter list, departure scheduling, MRMS route weather flags, extended metering,
  the terminal access level.

## Arrival demand forecast (shared/demand-forecast.js)

The AAR graphs (Command Center FSM quick view, FSM bar graph, TBFM v2 Demand vs AAR and peak line, VATSMART KPIs) share one
forecast, calibrated on past events rebuilt from StatSim (`data/event-ground`, `scripts/build-event-ground.mjs`) and scored by
`node scripts/replay-event-demand.mjs`. Tests: `node scripts/test-demand-forecast.mjs`.
- A pilot connected on the ground is timed by `connectedWheelsUp` (parked 24 min, taxiing 8 min), never by its P-time;
  `CC.departureTime` uses it. Prefiles keep their P-time. Recalibrate the constants from new event files, not by hand.
- `expectedUnseen` = pilots not connected yet, drawn as a separate outlined part of each bar, never mixed into the
  flight lists, GDP models or MIT plans. Past 2 hours it is a floor (dotted, "at least"): don't scale it further.
- TBFM v2 metering keeps "ready now" for ground flights (a CFR is only the delay); only its demand chart uses
  `demandSpread`. Its classic script reaches the module through `window.VF_DemandForecast`.
- `CC.climbAdjusted` fixes climbing groundspeeds before `etaAlong` (Command Center and FSM).
