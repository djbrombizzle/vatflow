# VATFLOW — Access, Permissions & Admin Guide

Personal reference for how sign-in, permissions, and admin tools work after VATSIM Connect OAuth.

**Live site:** [https://vatflow.io](https://vatflow.io)  
**Admin page:** [https://vatflow.io/admin-access.html](https://vatflow.io/admin-access.html)  
**Auth backend:** Railway hub (`vatflow-hub-production.up.railway.app`)

---

## The big picture

```mermaid
flowchart LR
    visitor[Not signed in]
    basic[Signed in — Basic]
    contributor[ERIDS Contributor]
    tmu[ARTCC TMU]
    staff[ARTCC Staff]
    admin[Global Admin]

    visitor -->|browse only| tools[All VATFLOW tools]
    basic -->|runway + RDY| limited[Limited writes]
    contributor -->|own ARTCC only| erids[ERIDS links]
    tmu -->|own ARTCC only| scoped[FCA + Airport TMU + ERIDS]
    staff -->|whitelist TMU + contributors| scoped
    admin -->|any ARTCC + appoint staff| all[Full + Admin Access]
```

1. User clicks **Sign in with VATSIM** → VATSIM Connect verifies identity.
2. Railway hub exchanges the OAuth code and issues a **short-lived JWT** (~8 hours).
3. JWT is stored in the browser. Every tool reads it to decide what the user can do.
4. **Full access** is granted only via the **whitelist**, now scoped by **ARTCC** (and optional role).
5. **Global admin** is separate: CIDs in Railway `VATFLOW_ADMIN_CIDS`.
6. **ARTCC staff** (appointed by admin) can whitelist TMU and contributors for their facility without you.

There are **no passwords**. Legacy page passwords are gone.

---

## Access levels

| Level | How you get it | Nav shows |
|---|---|---|
| **Visitor** | Don't sign in | **Sign in with VATSIM** |
| **Basic** | Any VATSIM sign-in | CID · rating, **Signed in** |
| **Contributor** | Whitelist `role: contributor` + ARTCC(s) | CID · rating, **ERIDS contributor** |
| **TMU** | Whitelist `role: tmu` + ARTCC(s) | CID · rating, **Controller** or ARTCC codes |
| **Staff** | Whitelist `role: staff` + ARTCC(s) | Same + **Admin Access** link |
| **Global admin** | `VATFLOW_ADMIN_CIDS` | Admin Access + can appoint staff |

### Full access rule

```
fullAccess = (CID is on whitelist) && role != "contributor"
artccs     = entry.artccs   // e.g. ["ZDC"] or ["*"]
accessRole = entry.role     // "tmu" | "staff" | "contributor"
```

Legacy whitelist rows without `role` / `artccs` are treated as **global TMU** (`artccs: ["*"]`) until you re-scope them.

`/auth/session` **recomputes** access from the live whitelist on each check, so revokes apply on the next page load / refresh (without waiting for JWT expiry for capability flags).

---

## What each person can do

### Visitor

- View live VATSIM feed and all tool UIs in **read-only** mode.

### Basic (signed in, not whitelisted)

| Tool | Can do | Cannot do |
|---|---|---|
| **Runway Balancer** | Full edit | — |
| **FCA Builder** | **RDY** / cancel releases | Create/edit/delete FCAs |
| **IDST** | **RDY** if online on VATSIM ATC | — |
| **FCA Overview** | View map + strips; **RDY** if signed in | Reorder/exclude without ARTCC TMU access |
| **Airport TMU** | View | Set rates, restrictions |

### Contributor (ERIDS only)

Signed-in **Basic** everywhere, **plus** only for their ARTCC(s):

- **ERIDS**: open **Admin** and edit home buttons, approach plates, SOP and chart links; **Save to hub**.
- No FCA, Airport TMU or live sync writes (`fullAccess` stays false).

ERIDS saves (by anyone who can edit the ARTCC):

- Admin shows the live version, who saved it and when.
- A save built on an older version is refused, so two people can't silently overwrite each other; the message names who saved first.
- **Reset to bundled** asks for confirmation. Every save, reset and restore keeps the version it replaced (last 20) under **Version history**, where any editor of that ARTCC can **Restore** one.

### TMU (whitelisted for ARTCC)

Formerly **Editor**. Stored `role: "editor"` rows read as `tmu`, so nobody needs re-adding.

Everything Basic can do, **plus** only for their ARTCC(s):

| Tool | Extra |
|---|---|
| **FCA Builder** | Create/edit/delete FCAs whose owning `artcc` matches; drag-reorder sequence |
| **FCA Overview** | Drag-reorder / exclude strips for owned FCAs (same sync as Builder) |
| **Airport TMU** | Programs / restrictions / ground stops for airports in that ARTCC; Live sync merges scoped pushes |
| **ERIDS** | Edit and save that ARTCC's links (same as Contributor) |

### Staff

Everything a TMU for those ARTCC(s) can do, **plus**:

- Open **Admin Access** and add/remove **TMU** and **contributors** for their ARTCC only (cannot appoint other staff or grant `*`).

### Global admin

- Appoint **staff**, **TMU** and **contributors** for any ARTCC (or `*` = all ARTCCs).
- Override any facility.
- Appoint **dispatchers** (below), and dispatch any operator code themselves.

### Dispatcher (Dispatch Center)

- A separate list, not a whitelist role: it grants telex, notes and alert acknowledgements on the
  **Airline Ops** page (`aoc.html`) for the codes listed (`AAL`, `DAL`, a virtual airline's
  own code; an airport board's ICAO code, `KDFW`; an ARTCC board's id, `ZDC`; or `*`), and nothing else. A dispatcher who is not also whitelisted stays **Basic** everywhere else.
- Only global admins grant or remove it (Admin Access → **Dispatch Center dispatchers**).
- Session claims and `/auth/session` carry `dispatchOps`. vUSAlink-hub (`/hub/aoc/*`) checks
  `/auth/session` live (60 s cache), so a grant or revoke applies without signing in again.

### Access bans

- Global admins only: Admin Access → **Access bans** (CID + optional reason; **Lift** removes it).
- A banned CID:
  - cannot sign in to VATFLOW (the sign-in page says access is suspended), and every sign-in it
    already has stops working at once: the hub refuses its token on every route and on Live sync;
  - cannot use vUSAlink as a controller: vUSAlink-hub refuses every signed-in call from it;
  - cannot log on to KUSA CPDLC as a pilot: `REQUEST LOGON` gets `LOGON REJECTED. CPDLC SERVICE NOT
    AVAILABLE`, nothing else it sends reaches controllers, and a session it already has is ended.
- The ban overrides the whitelist and dispatcher lists without deleting from them, so lifting it
  restores what the CID had. A CID in `VATFLOW_ADMIN_CIDS` cannot be banned.
- vUSAlink-hub reads the list from the auth hub once a minute (`GET /auth/bans/cids`, signed with the
  JWT key the two hubs share) and keeps the last copy on disk, so KUSA follows a change within about a
  minute and keeps enforcing if the auth hub is down. It matches a pilot by the CID the VATSIM feed
  shows for the callsign.
- Limits: VATFLOW pages are public, so a banned person can still browse read-only like any visitor
  who has not signed in, and can open the view-only CPDLC monitor. The ban is per CID; it does not
  follow a person to another VATSIM account.

---

## Product map (one job per tool)

| Tool | Purpose |
|---|---|
| **Airport TMU** | Destination capacity tools — AAR, MIT, restrictions, GS, recommended delay (info only) |
| **FCA Builder** | Draw/meter flow constrained areas |
| **IDST** | Position-facing CFR / RDY for active FCAs |
| **FCA Overview** | ARTCC map + multi-program strip management |
| **Runway Balancer** | Arrival runway demand |
| **vUSAlink** | US CPDLC / datalink |

---

## Ownership rules

### FCAs

- Owning field: `fca.artcc` (required to save for scoped TMU).
- `scope` may list other ARTCCs for metering geography; **ACL uses owner only**.

### Airport TMU programs

- Airport → primary ARTCC via a shared map (e.g. KDCA → ZDC).
- Unknown airports: scoped TMU cannot edit; global (`*`) can.

---

## Admin Access workflows

### Appoint ZDC staff (you)

1. Open Admin Access as global admin.
2. CID + role **Staff** + check **ZDC** → Add.
3. They sign in again (or refresh) and see Admin Access.

### Staff whitelists a ZDC TMU or contributor

1. Staff opens Admin Access.
2. Add CID as **TMU** (or **Contributor** for ERIDS only) with ZDC checked.
3. That CID can edit ZDC FCAs and ZDC airports only.

### Revoke

Remove on Admin Access. Capabilities update on next `/auth/session` refresh; JWT identity still expires ~8h.

---

## Whitelist storage shape

```json
{
  "whitelist": {
    "9876543": {
      "role": "staff",
      "artccs": ["ZDC"],
      "addedAt": "2026-07-16T12:00:00.000Z",
      "addedBy": "1234567",
      "note": "ZDC TMU"
    },
    "1112223": {
      "role": "tmu",
      "artccs": ["ZDC", "ZNY"],
      "addedAt": "...",
      "addedBy": "9876543",
      "note": "Event weekend"
    }
  }
}
```

Dispatchers sit beside the whitelist in the same file:

```json
{
  "dispatchers": {
    "4000004": { "operators": ["AAL", "DAL"], "addedAt": "...", "addedBy": "1234567", "note": "AA VA ops" }
  }
}
```

Bans too:

```json
{
  "bans": {
    "5000005": { "reason": "Abusive telex", "addedAt": "...", "addedBy": "1234567" }
  }
}
```

File: Railway volume `/data/vatflow-access.json` (`ACCESS_FILE`).

---

## Live sync (Airport TMU) enforcement

- Clients connect to `wss://vatflow-hub-production.up.railway.app`
- Auth: `{ "type": "auth", "token": "<JWT>" }` — push requires `fullAccess`
- **Scoped push merge:** rates / restrictions / ground stops for airports outside the caller’s ARTCC are preserved; only owned airports are updated or removed

FCA Supabase writes remain primarily **client-gated** by `canEditFca` (Supabase RLS is a future hardening step).

---

## Railway variables

| Variable | Purpose |
|---|---|
| `VATSIM_CLIENT_ID` / `SECRET` | VATSIM Connect |
| `VATSIM_REDIRECT_URI` | `https://vatflow.io/auth-callback.html` |
| `JWT_SIGNING_KEY` | Session signing |
| `VATFLOW_ADMIN_CIDS` | Global admin CIDs |
| `ACCESS_FILE` | `/data/vatflow-access.json` |
| `JWT_TTL_SEC` | Default 8h |

---

## Related files

| File | Role |
|---|---|
| `shared/vatflow-auth.js` | Session + `canEditFca` / `canEditAirport` |
| `shared/artcc-access.js` | Airport → ARTCC map (browser) |
| `admin-access.html` | Staff / admin whitelist UI |
| `shared/vatflow-help.js` | Quick-reference overlays |
| `vatflow-hub/auth.js` | OAuth, JWT, whitelist API |
| `vatflow-hub/ban-access.js` | Access bans (list + admin mutation) |
| `vUSAlink-hub/ban_list.py` | KUSA CPDLC side of the bans |
| `vatflow-hub/artcc-access.js` | Server ACL helpers |
| `vatflow-hub/server.js` | Live sync WS + scoped merge |

---

*Last updated for ARTCC-scoped staff/TMU/contributor roles and product clarity renames.*
