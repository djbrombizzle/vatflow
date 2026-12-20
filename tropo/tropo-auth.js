/**
 * Tropo pilot accounts (browser): email + password against vatflow-hub's
 * /tropo/auth routes. Separate from the VATSIM sign-in the rest of vatflow.io
 * uses; the token is kept in localStorage "tropo.sessionToken.v1".
 */
import { getAccessApiBase } from "../shared/vatflow-access-api.js";

const LS_TOKEN = "tropo.sessionToken.v1";
let pilot = null;

const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ""; } catch { return ""; } };
function setToken(token) {
  try { token ? localStorage.setItem(LS_TOKEN, token) : localStorage.removeItem(LS_TOKEN); } catch { /* private mode */ }
}
function setPilot(p) {
  pilot = p || null;
  window.dispatchEvent(new CustomEvent("tropo-auth-changed", { detail: { pilot } }));
}

/** Calls a hub route under /tropo/ (e.g. "schedule/imports") with the pilot's token. Resolves {ok, status, ...body}; never throws. */
export async function api(method, route, body) {
  try {
    const token = getToken();
    const res = await fetch(`${getAccessApiBase()}/tropo/${route}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ...data, ok: res.ok && data.ok !== false, status: res.status };
  } catch {
    return { ok: false, status: 0, error: "Can't reach the Tropo server. Check your connection and try again." };
  }
}

const call = (method, route, body) => api(method, `auth/${route}`, body);

function signedIn(r) {
  if (r.ok) { setToken(r.token); setPilot(r.pilot); }
  return r;
}

export const getPilot = () => pilot;
/** A sign-in is saved in this browser (it may still be on its way to being restored). */
export const hasToken = () => !!getToken();
export const register = (email, password, name) => call("POST", "register", { email, password, name }).then(signedIn);
export const login = (email, password) => call("POST", "login", { email, password }).then(signedIn);

/** Sets a new password with the token from a reset link, and signs in. */
export const resetPassword = (token, password) => call("POST", "reset", { token, password }).then(signedIn);

/** Restores the sign-in on page load. A server that can't be reached leaves the token alone. */
export async function restore() {
  if (!getToken()) return null;
  const r = await call("GET", "session");
  if (r.ok) {
    if (r.token) setToken(r.token);
    setPilot(r.pilot);
  } else if (r.status === 401) {
    setToken("");
    setPilot(null);
  }
  return pilot;
}

export async function logout() {
  await call("POST", "logout", {});
  setToken("");
  setPilot(null);
}

export async function rename(name) {
  const r = await call("POST", "profile", { name });
  if (r.ok) setPilot(r.pilot);
  return r;
}

export async function changePassword(current, next) {
  const r = await call("POST", "password", { current, next });
  if (r.ok) setToken(r.token);
  return r;
}

export async function deleteAccount(password) {
  const r = await call("DELETE", "account", { password });
  if (r.ok) { setToken(""); setPilot(null); }
  return r;
}
