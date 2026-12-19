// EDST Outage View (ERAM TI 6110.101 ch. 14): which data services are down. Tests: node scripts/test-edst-outage.mjs
// A service is DOWN after two failures in a row. Once it answers again it is UP until acknowledged.

export const FAILS = 2;

export function createOutages() {
  const S = new Map();               // name -> {name, fails, ok (last good), down, since, ack, up, why, red}
  const get = (n) => { let s = S.get(n); if (!s) S.set(n, s = { name: n, fails: 0, ok: 0, down: false, since: 0, ack: true, up: false, why: "" }); return s; };
  return {
    /** Result of one fetch. red: losing it is safety critical. Returns "down" / "up" when the state changed, else "". */
    report(name, ok, { why = "", red, now = Date.now() } = {}) {
      const s = get(name);
      if (red != null) s.red = !!red;
      if (ok) {
        s.fails = 0; s.ok = now; s.why = "";
        if (!s.down) return "";
        s.down = false; s.up = true; s.ack = false; s.since = now;
        return "up";
      }
      s.fails++; s.why = why;
      if (s.down || s.fails < FAILS) return "";
      s.down = true; s.up = false; s.ack = false; s.since = now;
      return "down";
    },
    /** No longer used (signed out, TEST MODE, other ARTCC). */
    forget(name) { S.delete(name); },
    clear() { S.clear(); },
    ack(name) { const s = S.get(name); if (s) { s.ack = true; s.up = false; } },
    isDown(name) { const s = S.get(name); return !!(s && s.down); },
    lastOk(name) { const s = S.get(name); return s ? s.ok : 0; },
    /** Outages, newest first: DOWN ones, and UP ones not acknowledged yet. */
    list() { return [...S.values()].filter((s) => s.down || s.up).sort((a, b) => b.since - a.since); },
    all() { return [...S.values()].sort((a, b) => a.name.localeCompare(b.name)); },
    /** Button: "" none, "red" new safety-critical outage, "yellow" other unacknowledged change, "on" acknowledged. */
    level() {
      const L = this.list();
      if (L.some((s) => !s.ack && s.down && s.red)) return "red";
      if (L.some((s) => !s.ack)) return "yellow";
      return L.length ? "on" : "";
    },
  };
}
