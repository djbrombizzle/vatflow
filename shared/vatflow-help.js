/**
 * Shared help page overlay for VATFLOW tools.
 */

export const FCA_HELP = {
  title: "FCA Builder — Help",
  intro: "Draw flow constrained areas, meter traffic crossing a line, and issue ground releases. FCAs sync live via Supabase. Each FCA is owned by an ARTCC — scoped editors can only change programs for their facility.",
  quickstart: [
    { step: "1", text: "＋ New FCA — draw the line on the map" },
    { step: "2", text: "Set owning ARTCC, rate/MIT, and filters" },
    { step: "3", text: "Enable the FCA — controllers issue times in IDST" },
    { step: "→", text: 'Full staff flow + how to issue releases: <a href="FCA-howto.html">FCA How-To</a>' },
    { step: "→", text: 'DEL/GND/TWR guide: <a href="tower-rdy-guide.html">Tower RDY guide</a>' },
  ],
  nav: [
    { id: "fca-start", label: "Getting started" },
    { id: "fca-settings", label: "Settings" },
    { id: "fca-sequence", label: "Sequence" },
    { id: "fca-rdy", label: "RDY / Release" },
    { id: "fca-access", label: "Access" },
    { id: "fca-suite", label: "Suite" },
    { id: "fca-map", label: "Map" },
    { id: "fca-sync", label: "Sync" },
    { id: "fca-terms", label: "Terms" },
  ],
  sections: [
    {
      id: "fca-start",
      title: "Getting started",
      open: true,
      items: [
        "<b>View only</b> — browse FCAs, traffic, and sequences without signing in.",
        "<b>Sign in with VATSIM</b> — basic users can press <b>RDY</b>; whitelisted editors can create and edit FCAs for their ARTCC.",
        "<b>＋ New FCA</b> — click the map to place points (min 2). Double-click or press Enter to finish. Esc cancels.",
        "Set the owning <b>ARTCC</b> before saving (required for scoped editors).",
        "Select an FCA in the sidebar to open the <b>sequence panel</b> on the right.",
        "Toggle <b>Ground flights</b> in map layers to include connected taxiing aircraft (not prefiles).",
      ],
    },
    {
      id: "fca-settings",
      title: "FCA settings",
      items: [
        "<b>ARTCC</b> — owning facility for access control and list filters (e.g. ZDC).",
        "<b>Scope</b> — optional geographic metering filter (aircraft must be inside listed ARTCC(s)). Ownership ACL still uses the owning ARTCC field only.",
        "<b>Rate</b> — aircraft per hour across the line (e.g. 30/hr ≈ 2 min spacing).",
        "<b>MIT</b> — minimum miles in trail between crossings (converted to time from speed).",
        "Set destination / origin / fix filters and FL band to match the traffic you want.",
        "Aircraft are included only when their <b>filed route</b> crosses the FCA line.",
        "<b>Enable</b> the FCA when ready — disabled FCAs do not meter.",
      ],
    },
    {
      id: "fca-sequence",
      title: "Sequence panel",
      items: [
        "Airborne aircraft are ordered by <b>nm to the crossing</b> (closest first).",
        "Ground departures in an FCA show <b>no time</b> until a CFR release is issued (RDY): before that the strip says NOT ISSUED, with an estimated hold. A CFR comes from when the pilot is ready, not from the filed departure time, so it is never an EDCT (EDCTs belong to a ground delay program).",
        "Ground strips show <b>gap in minutes</b> behind the previous aircraft at the FCA crossing.",
        "<b>⠿ Drag</b> a strip to reorder when you can edit this FCA — times recompute for everyone.",
        "Reorder syncs via the shared FCA order (editors only — controllers issue times in <b>IDST</b>).",
        "<b>⧉ Copy</b> sends the sequence as plain text for coordination (Discord, etc.).",
        "Use the AIR / CFR / ALL chips to filter the display without changing the schedule.",
      ],
    },
    {
      id: "fca-rdy",
      title: "RDY / Release",
      items: [
        "<b>RDY</b> issues a frozen CFR release for a ground departure (wheels-up time).",
        "Optional <b>HHMMz</b> ready-time floor — release is at or after that time.",
        "Press RDY again (<b>RLSD ✕</b>) to cancel and return the aircraft to advisory sequencing.",
        "Signed-in users can RDY; creating/editing the FCA still requires ARTCC editor access.",
        "Controllers should issue releases from <b>IDST</b> (tower / APP / center filters).",
        'Tower-facing walkthrough: <a href="tower-rdy-guide.html">Tower RDY / Ready Time guide</a>.',
      ],
    },
    {
      id: "fca-access",
      title: "Access by ARTCC",
      items: [
        "Whitelisted <b>editors</b> may create/edit/delete only FCAs whose owning ARTCC matches their grant (e.g. ZDC-only).",
        "<b>Staff</b> for an ARTCC can whitelist editors for that facility on Admin Access — no global admin needed.",
        "Global editors (<code>*</code>) and global admins can edit any FCA.",
        "There are <b>no control passwords</b> — use Sign in with VATSIM.",
      ],
    },
    {
      id: "fca-suite",
      title: "Which tool do I use?",
      items: [
        "<b>FCA Builder</b> (this page) — draw/meter line FCAs and manage programs.",
        "<b>IDST</b> — controller Flights to Work desk for issuing CFR releases.",
        "<b>FCA Overview</b> — ARTCC map + multi-program strips (RDY / sequence).",
        "<b>Airport TMU</b> — destination capacity tools (AAR, MIT, restrictions, ground stops, recommended delay). Does not issue times.",
        "<b>Runway Balancer</b> — arrival runway demand / STAR mapping (under Airport TMU).",
        "When Airport TMU shows <b>FCA PRGM</b>, that FCA owns the flight — issue RDY in IDST, not Airport TMU.",
      ],
    },
    {
      id: "fca-map",
      title: "Map tips",
      items: [
        "<b>Click an aircraft</b> to plot its filed route through FAA NASR fixes, airways, and SID/STAR when known. Press Esc to clear.",
        "<b>Ctrl/⌘ + click</b> two points to measure distance in NM.",
        "<b>CDR ROUTES</b> (sidebar) — type an FAA coded departure route (e.g. <b>IAHMCO1L</b>) to draw it, or an origin + destination to draw every CDR for that pair. Click a route on the map or in the list to hide the others and see its name; Esc shows all again.",
        "Click a sector label or polygon (when sectors layer is on) to list aircraft inside.",
        "Use layer toggles for ARTCC boundaries, traffic, demo mode, and sector load colors.",
      ],
    },
    {
      id: "fca-sync",
      title: "Sync",
      items: [
        "FCAs save locally and sync to <b>Supabase</b> when configured.",
        "Everyone on the live site sees the same FCA list, order, and releases in realtime.",
        "<b>⤓ / ⤒</b> export or import FCA JSON for backup or offline events.",
      ],
    },
    {
      id: "fca-terms",
      title: "Key terms",
      items: [
        "<b>FCA</b> — Flow Constrained Area: a line that meters crossing traffic.",
        "<b>Release / RDY</b> — issued wheels-up time for a ground departure in an FCA sequence.",
        "<b>CFR</b> — Call For Release: issued wheels-up from an active FCA (same idea as RDY).",
        "<b>MIT</b> — Miles in Trail between successive crossings.",
        "<b>Rate</b> — aircraft per hour across the FCA line.",
        "<b>Owning ARTCC</b> — facility tag that controls who may edit the FCA.",
      ],
    },
  ],
  footer: "For VATSIM simulation only — not for real-world ATC.",
};

export const FCA_OVERVIEW_HELP = {
  title: "FCA Overview — Help",
  intro: "ARTCC map of active FCA programs with a strip column to manage sequences and issue CFR / RDY for every program in scope.",
  quickstart: [
    { step: "1", text: "Select your ARTCC from the dropdown" },
    { step: "2", text: "Use STRIPS to show or hide the right-hand sequence column" },
    { step: "3", text: "Sign in and issue RDY / SET on ground strips (reorder needs ARTCC editor access)" },
    { step: "→", text: 'Controller guide: <a href="tower-rdy-guide.html">Tower RDY / Ready Time</a>' },
  ],
  nav: [
    { id: "ov-start", label: "Getting started" },
    { id: "ov-strips", label: "Strips" },
    { id: "ov-map", label: "Map" },
    { id: "ov-suite", label: "Suite" },
  ],
  sections: [
    {
      id: "ov-start",
      title: "Getting started",
      open: true,
      items: [
        "Select your <b>ARTCC</b> — the map zooms to that center and lists scoped / owned FCA programs.",
        "FCAs load from Supabase realtime (same as FCA Builder) with local cache fallback.",
        "Build or edit program geometry in <b>FCA Builder</b>. Issue desk also available in <b>IDST</b>.",
      ],
    },
    {
      id: "ov-strips",
      title: "Strip management",
      items: [
        "Toggle <b>STRIPS</b> in the top bar to show or hide the right-hand column.",
        "Each active FCA for the selected ARTCC gets its own strip stack (air + CFR).",
        "<b>CFR strips</b> only include departures inside the selected ARTCC airspace (ZDC hides ZMA/ZJX ground traffic).",
        "A CFR strip shows a time only once its release is issued; until then it shows — and NOT ISSUED (with an estimated hold). CFR times are not EDCTs.",
        "<b>RDY</b> / <b>SET</b> (HHMMz) issue CFR releases when signed in — same engine as IDST / Builder.",
        "Drag strips to reorder when you have ARTCC editor access for that program’s owning ARTCC.",
        "Use SHOW ALL / AIR ONLY / CFR ONLY to filter the lists without changing the schedule.",
      ],
    },
    {
      id: "ov-map",
      title: "Map",
      items: [
        "Active FCA lines for the selected ARTCC are drawn on the map.",
        "Traffic in those sequences appears for situational awareness.",
        "Click a strip to pan the map to that aircraft (or its departure field).",
      ],
    },
    {
      id: "ov-suite",
      title: "Which tool do I use?",
      items: [
        "<b>FCA Overview</b> (this page) — ARTCC map + multi-program strip management.",
        "<b>IDST</b> — Flights to Work desk for CFR / RDY.",
        "<b>FCA Builder</b> — draw lines, set rates/MIT, manage programs.",
        "<b>Airport TMU</b> — destination capacity tools and recommended delay (info only; not line FCAs).",
      ],
    },
  ],
  footer: "For VATSIM simulation only — coordinate flow programs in FCA Builder.",
};

/** @deprecated alias — Release Board became FCA Overview */
export const ARTCC_DASHBOARD_HELP = FCA_OVERVIEW_HELP;
export const TOWER_HELP = FCA_OVERVIEW_HELP;

export const IDST_HELP = {
  title: "IDST — Help",
  intro: "Integrated Departure Scheduling Tool — Call For Release desk for FCA-metered ground departures. Set tower / approach / center filters (same as Airport TMU My Dashboard), then issue speakable wheels-up CFR times.",
  quickstart: [
    { step: "1", text: "Add airport, approach, and/or ARTCC filters for what you are working" },
    { step: "2", text: "Select a flight in Unscheduled" },
    { step: "3", text: "Sign in on position and press RDY (optional ART HHMMz)" },
    { step: "→", text: 'Guide: <a href="tower-rdy-guide.html">Tower RDY / Ready Time</a>' },
    { step: "▶", text: 'Video (1 min): <a href="videos/idst-issue-release-times.mp4" target="_blank" rel="noopener">How to issue a release time</a>' },
    { step: "▶", text: 'Video (1 min): <a href="videos/idst-sequencing-departures.mp4" target="_blank" rel="noopener">Sequencing departures with taxi and release times</a>' },
  ],
  nav: [
    { id: "idst-start", label: "Getting started" },
    { id: "idst-scope", label: "Filters" },
    { id: "idst-work", label: "Flights to Work" },
    { id: "idst-rdy", label: "RDY" },
    { id: "idst-suite", label: "Suite" },
  ],
  sections: [
    {
      id: "idst-start",
      title: "Getting started",
      open: true,
      items: [
        "IDST is the controller issuance desk for FCA programs — not the program builder.",
        "Only <b>FCA-metered</b> ground departures in your filter scope appear.",
        "APREQ mode on this tool is <b>Call For Release</b> (manual RDY).",
      ],
    },
    {
      id: "idst-scope",
      title: "Position filters",
      items: [
        "<b>Airport</b> — tower fields (e.g. KDCA).",
        "<b>Approach</b> — TRACON sector (e.g. A80, N90).",
        "<b>ARTCC</b> — center-wide airports inside the FIR (e.g. ZDC).",
        "Filters use the same device storage as Airport TMU <b>My Dashboard</b>.",
      ],
    },
    {
      id: "idst-work",
      title: "Flights to Work",
      items: [
        "<b>Unscheduled</b> — needs RDY; advisory hold only (not a clearance).",
        "<b>Released</b> — frozen CFR after RDY (green time is speakable). Before RDY no CFR time or crossing time is shown, only the estimated hold.",
        "<b>Swap slots</b>: two released aircraft in the same FCA can trade slots. Select one and pick the other under <b>Swap slot</b>, or drag one released row onto the other. Each takes the other's crossing slot at the line and gets a new CFR time from its own taxi and flight time, so the FCA spacing doesn't change. A swap that would put either release in the past or before its ready time (ART) is greyed out. Swapped times show ⇄; give both pilots their new times.",
        "Select a row to open flight detail and issue/cancel.",
      ],
    },
    {
      id: "idst-rdy",
      title: "RDY",
      items: [
        "Sign in with VATSIM while online on a controller position to unlock RDY.",
        "Optional <b>ART HHMMz</b> sets the earliest wheels-up floor.",
        "Cancel with RLSD ✕ to return the flight to Unscheduled.",
      ],
    },
    {
      id: "idst-suite",
      title: "Which tool do I use?",
      items: [
        "<b>IDST</b> (this page) — issue CFR releases.",
        "<b>FCA Overview</b> — ARTCC map + strips.",
        "<b>FCA Builder</b> — create/enable programs.",
        "<b>Airport TMU</b> — destination AAR/MIT monitoring and recommended delay (does not issue times).",
      ],
    },
  ],
  footer: "For VATSIM simulation only — not for real-world ATC.",
};

export const COMMAND_CENTER_HELP = {
  title: "Command Center — Help",
  intro: "A national view of VATSIM traffic in the style of the FAA Air Traffic Control System Command Center (ATCSCC): the Traffic Situation Display (TSD), Monitor/Alert, the Flight Schedule Monitor, OIS, advisories, the National Playbook, CDRs and FEA/FCA. It reads the VATSIM feed, VATFLOW programs and FCAs. It never changes them. Keep the two release systems apart: an <b>EDCT</b> (Expect Departure Clearance Time) comes from a ground delay program (GDP); an FCA <b>CFR</b> (Call For Release) time is issued in IDST. FCAs are drawn on the map for situational awareness only. Ground stops and rates come from Airport TMU. Advisories, FEAs, filters and window positions stay in this browser.",
  sections: [
    {
      title: "Traffic Situation Display",
      open: true,
      items: [
        "Every airborne VATSIM flight, drawn with the TSD aircraft symbol along its heading. Hover for a data block, click for <b>Flight Information</b> and its route.",
        "<b>Flights</b> menu or the <b>Flight Count</b> window: type <b>PHL</b> (arrivals and departures), <b>ARR EWR</b>, <b>DEP ZNY</b>, <b>FROM DFW TO PHL</b> or <b>MIL</b>. Each filter gets a colour; Actv counts its airborne flights and Visib the ones on screen.",
        "<b>Display</b>: TSD (light blue), ETMS (grey) or CCSD (black) colours, and preset views (CONUS, Northeast, North Atlantic, Pacific, Caribbean, Polar). The zoom panel on the right sets the width of the display in miles.",
        "<b>Maps</b>: ARTCC boundaries, high/low/ultra-high sectors, TRACONs (partial), military and special use airspace, the 35 primary airports and airport status dots.",
        "<b>Weather</b>: the NEXRAD radar mosaic (Iowa Environmental Mesonet) and convective SIGMETs drawn like CCFP boxes (tops, movement).",
      ],
    },
    {
      title: "Monitor/Alert",
      items: [
        "Each flight is flown forward along its filed route for 2 hours (climb and descent included). Sectors are counted per 15 minutes; airports count arrivals against AAR/4.",
        "<b>Red</b>: active (airborne) flights alone exceed the MAP. <b>Yellow</b>: active plus proposed (not yet departed) flights do. <b>Green</b>: traffic, but under the MAP. Red and yellow sectors are hatched on the map; green ones show for the strata ticked under Alerts (high sectors by default); sectors of those strata with no traffic in the alert window show as a plain outline, so none look missing. A legend sits in the lower right while alerts are on.",
        "The Monitor/Alert list shows alerts only; tick <b>All elements</b> to list the green ones too. With a default MAP of 10 aircraft per 15 minutes most VATSIM sectors stay green: lower it under Alerts → Set default MAP, or per element in its Alert Graph.",
        "Click an element for its Alert Graph (red active, yellow proposed, MAP line) and timeline. Click a time box for its flights. Each element's MAP can be changed; the sector default is under Alerts.",
        "Map cluttered? Tick <b>Hide Sectors</b> under the zoom buttons (also under Maps and Alerts) to hide every sector outline and the Monitor/Alert shading at once. Alerts keep counting and the list still works; untick it to get your sector layers back as they were.",
      ],
    },
    {
      title: "Flight Schedule Monitor (FSM)",
      items: [
        "Pick an airport (or click it on the map). The time line shows four hours (from the hour before now while <b>Track Time</b> is on, with an orange arrow at the current time; ◀ ▶ page through hours). Each flight sits at its ETA: ◆ active, ■ proposed, ● controlled, ▲ departure, ◇ arrived. The header shows arrivals/AAR per hour.",
        "Menus as in the FAA FSM: <b>File</b> (airport, refresh), <b>Color</b> (arrival/departure fix, departure center, carrier, aircraft type, flight status), <b>Graph</b> (arrivals, departures, stacked or side by side, CNX, 60 or 15-minute bars, scale to demand or AAR), <b>Reports</b> (flight list, counts by key and carrier, CNX, GDP delays), <b>Util</b> (taxi time, time line), <b>Alert</b> (Monitor/Alert for the airport) and <b>To ETMS</b> (filter or center the TSD on the airport). Untick a colour key to hide those flights.",
        "<b>Proposed flights</b> (■) are VATSIM prefiles and pilots still on the ground, from anywhere in the world into a North American field, so overseas prefiles for an evening event show before they depart. A prefile's ETD is its filed time plus 10 minutes (now, if that has passed); its ETA flies the filed route at the filed speed. Page the time line forward with ▶ to see later hours. Type 3-letter codes as K or C fields: ATL is KATL, YYZ is CYYZ.",
        "<b>Taxi (min)</b> is added between gate departure and wheels-up for flights still on the ground. <b>CNX</b> lists flights that left the network or had their prefile removed (TO) or changed destination (DV) while the page was open; with a GDP model, <b>Open Slots</b> shows the slots they left in their colour. Slot substitution is not modelled (Subs: OFF). Delay and cancel codes that VATSIM can't supply stay grey.",
        "<b>GDP modelling</b> (ration by schedule): set a rate, start, end and scope (all, 1st tier centers, or distance). Each proposed flight gets the first free arrival slot at or after its ETA and its departure moves by the same delay. Airborne and out-of-scope flights are exempt.",
        "Turn the model into a <b>proposed</b> or <b>actual</b> CDM GDP advisory (it is modelled again from the current feed first). Modelling sends nothing. A proposed GDP is an advisory only. Slots are ration-by-schedule at the program rate, and a flight whose own slot is free keeps its ETA, so an airport under its rate delays nobody. An <b>actual</b> GDP publishes an EDCT for every controlled flight not yet airborne that the program delays, to all of VATFLOW (Command Center, Airport TMU and the pilot pages); EDCTs never assume taxi time: the delay runs from the P-time (or from now, once the P-time has passed), so a pilot can be given it at clearance. Delays under 5 minutes aren't issued. A new GDP for the same airport replaces the running one, and <b>issued EDCTs are locked</b>: the revision keeps them and fills the other flights around them. Only a flight still on the ground after its EDCT window closed is re-rationed, or everyone if you untick <b>Keep issued EDCTs</b>. Every EDCT that changes shows <b style="color:#c00000">red</b> in the EDCT list with its old time. Cancelling it, deleting it or its end time passing takes the EDCTs off again. FCA call-for-release (CFR) times are a different system, issued in IDST.",
      ],
    },
    {
      title: "OIS, Airport Status and advisories",
      items: [
        "<b>OIS</b>: ground delay programs (airports with GDP EDCTs on the VATFLOW hub and GDP advisories), ground stops, delay info, restrictions (NTML) and FCAs with their CFR release counts.",
        "<b>EDCT list</b> (Tools or OIS): every aircraft with a GDP EDCT, with its delay and compliance (5 minutes either side). The <b>CFR</b> tab lists FCA call-for-release times separately (read only, issued in IDST; window 2 minutes early to 1 minute late). Data blocks show EDCT or CFR, never one as the other.",
        "<b>Airport Status</b> uses the fly.faa.gov legend: green 15 minutes or less, yellow 16 to 45, red over 45, orange when traffic is held at its departure point (ground stop or GDP), blue closed.",
        "<b>Advisories</b>: ATCSCC-format operations plan (built from what is going on, next planning telcon every 2 hours), CDM ground stop, GDP, reroute (Playbook or CDR) and free text. Numbered per UTC day. Copy one to post it.",
        "<b>Advisories are shared</b>: everyone who opens the Command Center sees the same list, live. Anyone can read them; issuing, cancelling or deleting one needs you signed in with VATSIM on a whitelisted VATFLOW account (the same TMU access as Airport TMU), and a GDP or ground stop must be for an airport in your ARTCC scope. An actual ground stop also shows across VATFLOW until it is cancelled or ends.",
      ],
    },
    {
      title: "Playbook, CDRs and FEA/FCA",
      items: [
        "<b>National Playbook</b>: the FAA severe weather plays (refreshed with <code>node scripts/build-playbook-data.mjs</code>). Draw a play on the TSD, filter its flights or issue a reroute advisory.",
        "<b>CDR tool</b>: query the FAA coded departure routes by code, origin, destination, departure fix, route or remarks; send rows to the map.",
        "<b>FEA</b>: draw a line or an area (FEA/FCA menu, double-click or Enter to finish), set an altitude band and a rate, and see the flights predicted to cross it per 15 minutes. <b>Model AFP</b> meters them like an airspace flow program. VATFLOW FCAs are listed too.",
      ],
    },
  ],
};

export const TMU_TOOLS_HELP = {
  title: "Airport TMU — Quick reference",
  intro: "Airport capacity tools and monitoring: destination AAR programs, ground stops, restrictions, and recommended delay. This page does not issue a release time. Issue CFR / RDY only from an active FCA in IDST (or FCA Builder / Overview).",
  sections: [
    {
      title: "Airport TMU vs FCA Builder",
      open: true,
      items: [
        "<b>Airport TMU</b> — destination capacity: AAR/trail/MIT, ground stops, and recommended delay (informational only).",
        "<b>FCA Builder</b> — line-based flow: draw FCAs, filters, line MIT/rate, crossing geometry.",
        "<b>IDST</b> — position-facing CFR / RDY for active FCA programs.",
        "<b>FCA Overview</b> — ARTCC map + strip management.",
        "When <b>FCA PRGM</b> is set on a departure, that FCA owns the release — issue it in IDST, not here.",
      ],
    },
    {
      title: "Access by ARTCC",
      items: [
        "Whitelisted editors can set rates, restrictions, and ground stops only for airports in their ARTCC (e.g. ZDC → KDCA, KIAD, KBWI).",
        "Live sync pushes are merged on the server so a ZDC editor cannot overwrite another ARTCC’s programs.",
        "Sign in with VATSIM — no control passwords.",
      ],
    },
    {
      title: "What this page does not do",
      items: [
        "Airport TMU does <b>not</b> issue a CFR, EDCT, or RDY time.",
        "AAR / MIT programs drive <b>recommended</b> delay and rec wheels-up for monitoring only.",
        "Issue a frozen release only from an <b>active FCA</b> in IDST, FCA Builder, or FCA Overview.",
        'DEL/GND/TWR walkthrough: <a href="tower-rdy-guide.html">Tower RDY / Ready Time guide</a>.',
      ],
    },
  ],
  footer: "For VATSIM simulation only — not for real-world ATC.",
};

function renderHelpHtml(cfg) {
  const qs = (cfg.quickstart || []).length
    ? `<div class="vf-help-quick">` +
      cfg.quickstart.map(q => `<span><b>${q.step}.</b> ${q.text}</span>`).join("") +
      `</div>`
    : "";

  const nav = (cfg.nav || []).length
    ? `<nav class="vf-help-nav">` +
      cfg.nav.map(n => `<a href="#${n.id}">${n.label}</a>`).join("") +
      `</nav>`
    : "";

  const secs = (cfg.sections || []).map(s => {
    const items = (s.items || []).map(li => `<li>${li}</li>`).join("");
    const idAttr = s.id ? ` id="${s.id}"` : "";
    return `<details class="vf-help-sec"${s.open ? " open" : ""}><summary${idAttr}>${s.title}</summary><ul>${items}</ul></details>`;
  }).join("");

  return (
    `<div class="vf-help-head"><h2>${cfg.title}</h2><button type="button" class="vf-help-close" data-vf-help-close>Close</button></div>` +
    `<div class="vf-help-body">` +
    (cfg.intro ? `<p class="vf-help-intro">${cfg.intro}</p>` : "") +
    qs +
    `<div class="vf-help-layout">` + nav + `<div class="vf-help-main">` + secs + `</div></div>` +
    (cfg.footer ? `<p class="vf-help-foot">${cfg.footer}</p>` : "") +
    `</div>`
  );
}

/**
 * @param {HTMLElement|null} anchor — insert Help button before this element, or use as the button if it has data-vf-help-btn
 * @param {object} cfg — help content
 */
export function mountHelp(anchor, cfg) {
  let btn = null;
  if (anchor && anchor.matches && anchor.matches("[data-vf-help-btn]")) {
    btn = anchor;
  } else {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vf-help-btn";
    btn.textContent = "HELP";
    btn.title = "Open help page";
  }
  if (!btn.classList.contains("vf-help-btn")) btn.classList.add("vf-help-btn");
  if (!btn.textContent.trim()) btn.textContent = "HELP";

  const overlay = document.createElement("div");
  overlay.className = "vf-help-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", cfg.title || "Help");

  const panel = document.createElement("div");
  panel.className = "vf-help-panel vf-help-panel--page";
  panel.innerHTML = renderHelpHtml(cfg);
  overlay.appendChild(panel);

  function open() {
    overlay.classList.add("show");
    btn.classList.add("on");
    if (document.body.classList.contains("tower-page") || document.body.classList.contains("artcc-page")) {
      document.body.style.overflow = "hidden";
    }
  }
  function close() {
    overlay.classList.remove("show");
    btn.classList.remove("on");
    if (document.body.classList.contains("tower-page") || document.body.classList.contains("artcc-page")) {
      document.body.style.overflow = "";
    }
  }

  btn.addEventListener("click", () => overlay.classList.contains("show") ? close() : open());
  overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
  panel.querySelector("[data-vf-help-close]")?.addEventListener("click", close);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && overlay.classList.contains("show")) close();
  });

  // In-panel nav: smooth scroll to section summaries
  panel.querySelectorAll(".vf-help-nav a").forEach(a => {
    a.addEventListener("click", e => {
      e.preventDefault();
      const id = a.getAttribute("href")?.slice(1);
      const target = id ? panel.querySelector("#" + id.replace(/[^a-zA-Z0-9_-]/g, "")) : null;
      if (!target) return;
      const details = target.closest("details");
      if (details) details.open = true;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  if (btn === anchor) {
    // already in DOM
  } else if (anchor && anchor.parentNode) {
    anchor.parentNode.insertBefore(btn, anchor);
  } else {
    document.body.appendChild(btn);
  }
  document.body.appendChild(overlay);
  return { btn, overlay, open, close };
}
