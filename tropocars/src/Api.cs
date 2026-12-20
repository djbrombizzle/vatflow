// Talks to vatflow-hub (the same server the Tropo website uses) and keeps the sign-in on this computer.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace TropoCars
{
    public static class AppInfo
    {
        public const string Version = "1.2.1";
        public const string DefaultHub = "https://vatflow-hub-production.up.railway.app";
        public const string Site = "https://vatflow.io/tropo/";
    }

    public class Bid
    {
        public string Uid, Flight, Airline, AirlineName, Dep, Arr, Type, TypeName;
        public bool HasArrPos;             // the hub knows where the destination is
        public double ArrLat, ArrLon;
    }

    public class ApiResult
    {
        public bool Ok;
        public int Status;                 // 0 when the hub could not be reached
        public string Error;
        public Dictionary<string, object> Body = new Dictionary<string, object>();

        public string Str(string key) { object v; return Body.TryGetValue(key, out v) && v != null ? v.ToString() : ""; }
        public double Num(string key) { object v; return Body.TryGetValue(key, out v) && v != null ? Convert.ToDouble(v) : 0; }
        public Dictionary<string, object> Obj(string key) { object v; Body.TryGetValue(key, out v); return v as Dictionary<string, object>; }
    }

    /// <summary>A recorded flight that still has to reach the hub (kept on disk until it does).</summary>
    public class PendingFlight
    {
        public string Uid, Flight, Sim;
        public int Minutes, LandingRate;
        public double Lat, Lon;            // where the aircraft was when the flight ended
        public bool Divert;                // the pilot said the flight ended away from its destination
    }

    public class Hub
    {
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        public string Base = AppInfo.DefaultHub;
        public string Token = "";

        public ApiResult Call(string method, string route, object body)
        {
            ApiResult r = new ApiResult();
            string text = "";
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(Base.TrimEnd('/') + "/tropo/" + route);
                req.Method = method;
                req.Timeout = 20000;
                req.UserAgent = "TropoCARS/" + AppInfo.Version;
                if (Token.Length > 0) req.Headers["Authorization"] = "Bearer " + Token;
                if (body != null)
                {
                    byte[] data = Encoding.UTF8.GetBytes(Json.Serialize(body));
                    req.ContentType = "application/json";
                    using (Stream s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                }
                HttpWebResponse res;
                try { res = (HttpWebResponse)req.GetResponse(); }
                catch (WebException e) { res = e.Response as HttpWebResponse; if (res == null) throw; }
                using (res)
                using (StreamReader rd = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    r.Status = (int)res.StatusCode;
                    text = rd.ReadToEnd();
                }
            }
            catch (Exception)
            {
                r.Error = "Could not reach Tropo. Check your internet connection.";
                return r;
            }
            try { r.Body = Json.Deserialize<Dictionary<string, object>>(text) ?? r.Body; } catch (Exception) { }
            object ok;
            r.Ok = r.Status >= 200 && r.Status < 300 && !(r.Body.TryGetValue("ok", out ok) && ok is bool && !(bool)ok);
            if (!r.Ok) r.Error = r.Str("error").Length > 0 ? r.Str("error") : "Tropo answered with an error (" + r.Status + ").";
            return r;
        }

        public ApiResult Login(string email, string password)
        {
            Dictionary<string, object> body = new Dictionary<string, object>();
            body["email"] = email; body["password"] = password;
            ApiResult r = Call("POST", "auth/login", body);
            if (r.Ok) Token = r.Str("token");
            return r;
        }

        public ApiResult Bids() { return Call("GET", "cars/bids", null); }

        public ApiResult File(PendingFlight f)
        {
            Dictionary<string, object> body = new Dictionary<string, object>();
            body["uid"] = f.Uid; body["minutes"] = f.Minutes; body["landingRate"] = f.LandingRate; body["sim"] = f.Sim;
            body["lat"] = f.Lat; body["lon"] = f.Lon; body["divert"] = f.Divert;
            return Call("POST", "cars/flight", body);
        }

        /// <summary>Reports where the flight is, for the Live Map.</summary>
        public ApiResult Position(string uid, SimSample s, Phase phase)
        {
            Dictionary<string, object> body = new Dictionary<string, object>();
            body["uid"] = uid; body["lat"] = Math.Round(s.Lat, 5); body["lon"] = Math.Round(s.Lon, 5);
            body["alt"] = Math.Round(s.AltFt); body["hdg"] = Math.Round(s.HeadingDeg); body["gs"] = Math.Round(s.GroundSpeedKt);
            body["phase"] = (phase == Phase.Gate ? Phase.Preflight : phase).ToString();   // the hub knows Preflight, Airborne, Landed
            return Call("POST", "cars/position", body);
        }

        /// <summary>Takes the flight off the Live Map (it was cancelled).</summary>
        public ApiResult PositionOff()
        {
            Dictionary<string, object> body = new Dictionary<string, object>();
            body["off"] = true;
            return Call("POST", "cars/position", body);
        }

        public static List<Bid> ReadBids(ApiResult r)
        {
            List<Bid> list = new List<Bid>();
            object v;
            if (!r.Body.TryGetValue("bids", out v) || !(v is System.Collections.IEnumerable)) return list;
            foreach (object o in (System.Collections.IEnumerable)v)
            {
                Dictionary<string, object> d = o as Dictionary<string, object>;
                if (d == null) continue;
                Bid b = new Bid();
                b.Uid = S(d, "uid"); b.Flight = S(d, "flight"); b.Airline = S(d, "airline"); b.AirlineName = S(d, "airlineName");
                b.Dep = S(d, "dep"); b.Arr = S(d, "arr"); b.Type = S(d, "type"); b.TypeName = S(d, "typeName");
                object pos;
                System.Collections.IList at = d.TryGetValue("arrPos", out pos) ? pos as System.Collections.IList : null;
                if (at != null && at.Count == 2)
                {
                    try { b.ArrLat = Convert.ToDouble(at[0]); b.ArrLon = Convert.ToDouble(at[1]); b.HasArrPos = true; } catch (Exception) { }
                }
                if (b.Uid.Length > 0) list.Add(b);
            }
            return list;
        }
        /// <summary>The bids that leave from where the pilot is. With no known location, all of them.</summary>
        public static List<Bid> BidsAt(List<Bid> all, string location)
        {
            string here = (location ?? "").Trim();
            if (here.Length == 0) return all;
            List<Bid> list = new List<Bid>();
            foreach (Bid b in all) if (string.Equals(b.Dep, here, StringComparison.OrdinalIgnoreCase)) list.Add(b);
            return list;
        }
        static string S(Dictionary<string, object> d, string key) { object v; return d.TryGetValue(key, out v) && v != null ? v.ToString() : ""; }
    }

    /// <summary>%AppData%\TropoCARS\settings.json: the sign-in token (encrypted for this Windows user) and a flight not yet filed.</summary>
    public class Settings
    {
        public string Token = "";
        public string Hub = "";            // only for testing against another hub
        public PendingFlight Pending;

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static string FilePath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "TropoCARS", "settings.json"); }
        }

        public static Settings Load()
        {
            Settings s = new Settings();
            try
            {
                Dictionary<string, object> d = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(FilePath));
                object v;
                if (d.TryGetValue("token", out v) && v != null && v.ToString().Length > 0)
                    s.Token = Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(v.ToString()), null, DataProtectionScope.CurrentUser));
                if (d.TryGetValue("hub", out v) && v != null) s.Hub = v.ToString();
                if (d.TryGetValue("pending", out v) && v != null) s.Pending = Json.ConvertToType<PendingFlight>(v);
                if (s.Pending != null && string.IsNullOrEmpty(s.Pending.Uid)) s.Pending = null;
            }
            catch (Exception) { /* no settings yet, or unreadable: start signed out */ }
            return s;
        }

        public void Save()
        {
            try
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["token"] = Token.Length > 0 ? Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(Token), null, DataProtectionScope.CurrentUser)) : "";
                if (Hub.Length > 0) d["hub"] = Hub;
                if (Pending != null) d["pending"] = Pending;
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath));
                File.WriteAllText(FilePath, Json.Serialize(d));
            }
            catch (Exception) { }
        }
    }
}
