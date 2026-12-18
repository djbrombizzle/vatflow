// Keeps TropoCARS up to date: on start it asks GitHub for the newest "tropocars-vX.Y.Z" release of the
// vatflow repository and, if that is newer than this copy, downloads TropoCARS.zip, swaps the .exe and restarts.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Web.Script.Serialization;

namespace TropoCars
{
    public class UpdateInfo
    {
        public string Version = "";        // "1.2.0"
        public string Url = "";            // TropoCARS.zip of that release
    }

    public static class Updater
    {
        public const string ReleasesApi = "https://api.github.com/repos/djbrombizzle/vatflow/releases?per_page=30";
        /// <summary>Only files from the project's own releases are ever downloaded.</summary>
        public const string DownloadPrefix = "https://github.com/djbrombizzle/vatflow/releases/download/";
        const string TagPrefix = "tropocars-v", Asset = "TropoCARS.zip", ExeName = "TropoCARS.exe";
        public const string RestartArg = "--updated";

        /// <summary>True when version a is newer than version b ("1.10.0" is newer than "1.9.3").</summary>
        public static bool IsNewer(string a, string b)
        {
            Version va, vb;
            if (!Version.TryParse(a ?? "", out va) || !Version.TryParse(b ?? "", out vb)) return false;
            return va > vb;
        }

        /// <summary>The newest TropoCARS release in GitHub's release list (JSON), or null when there is none.</summary>
        public static UpdateInfo Pick(string releasesJson)
        {
            UpdateInfo best = null;
            object list;
            try { list = new JavaScriptSerializer().DeserializeObject(releasesJson); } catch (Exception) { return null; }
            if (!(list is IEnumerable) || list is string) return null;
            foreach (object o in (IEnumerable)list)
            {
                Dictionary<string, object> rel = o as Dictionary<string, object>;
                if (rel == null || Flag(rel, "draft") || Flag(rel, "prerelease")) continue;
                string tag = Text(rel, "tag_name");
                if (!tag.StartsWith(TagPrefix, StringComparison.Ordinal)) continue;
                string v = tag.Substring(TagPrefix.Length), url = "";
                Version parsed;
                if (!Version.TryParse(v, out parsed)) continue;
                object assets;
                if (rel.TryGetValue("assets", out assets) && assets is IEnumerable && !(assets is string))
                {
                    foreach (object a in (IEnumerable)assets)
                    {
                        Dictionary<string, object> asset = a as Dictionary<string, object>;
                        if (asset != null && Text(asset, "name") == Asset) url = Text(asset, "browser_download_url");
                    }
                }
                if (!url.StartsWith(DownloadPrefix, StringComparison.Ordinal)) continue;
                if (best == null || IsNewer(v, best.Version)) { best = new UpdateInfo(); best.Version = v; best.Url = url; }
            }
            return best;
        }
        static string Text(Dictionary<string, object> d, string key) { object v; return d.TryGetValue(key, out v) && v != null ? v.ToString() : ""; }
        static bool Flag(Dictionary<string, object> d, string key) { object v; return d.TryGetValue(key, out v) && v is bool && (bool)v; }

        /// <summary>The release to update to, or null when this copy is current (or GitHub could not be reached).</summary>
        public static UpdateInfo Check(string currentVersion)
        {
            try
            {
                using (WebClient web = Client())
                {
                    UpdateInfo u = Pick(web.DownloadString(ReleasesApi));
                    return u != null && IsNewer(u.Version, currentVersion) ? u : null;
                }
            }
            catch (Exception) { return null; }
        }

        static WebClient Client()
        {
            WebClient web = new WebClient();
            web.Headers[HttpRequestHeader.UserAgent] = "TropoCARS-updater";
            web.Headers[HttpRequestHeader.Accept] = "application/vnd.github+json, application/octet-stream";
            return web;
        }

        /// <summary>TropoCARS.exe out of a downloaded TropoCARS.zip, or null when it is not in there.</summary>
        public static byte[] ExeFromZip(byte[] zip)
        {
            using (ZipArchive z = new ZipArchive(new MemoryStream(zip), ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry e in z.Entries)
                {
                    if (!string.Equals(e.Name, ExeName, StringComparison.OrdinalIgnoreCase)) continue;
                    using (Stream s = e.Open())
                    using (MemoryStream m = new MemoryStream())
                    {
                        s.CopyTo(m);
                        byte[] exe = m.ToArray();
                        // A Windows program starts with "MZ".
                        return exe.Length > 4096 && exe[0] == 'M' && exe[1] == 'Z' ? exe : null;
                    }
                }
            }
            return null;
        }

        /// <summary>
        /// Downloads the release and puts its TropoCARS.exe in place of the one at exePath. The running copy is
        /// renamed to "TropoCARS.exe.old" (Windows allows that while it runs); the next start removes it.
        /// Returns "" when done, or why it could not be done.
        /// </summary>
        public static string Install(UpdateInfo u, string exePath)
        {
            if (u == null || !u.Url.StartsWith(DownloadPrefix, StringComparison.Ordinal)) return "The update has no download.";
            byte[] exe;
            try
            {
                using (WebClient web = Client()) exe = ExeFromZip(web.DownloadData(u.Url));
            }
            catch (Exception) { return "The update could not be downloaded."; }
            if (exe == null) return "The update download was not a TropoCARS program.";
            return Swap(exe, exePath);
        }

        /// <summary>Writes the new program over the one at exePath, keeping the old one as ".old".</summary>
        public static string Swap(byte[] exe, string exePath)
        {
            string fresh = exePath + ".new", old = exePath + ".old";
            try
            {
                File.WriteAllBytes(fresh, exe);
                if (File.Exists(old)) File.Delete(old);
                File.Move(exePath, old);
                try { File.Move(fresh, exePath); }
                catch (Exception) { File.Move(old, exePath); throw; }
                return "";
            }
            catch (Exception)
            {
                try { if (File.Exists(fresh)) File.Delete(fresh); } catch (Exception) { }
                return "The update could not be written next to TropoCARS.exe. Move TropoCARS to a folder you can write to.";
            }
        }

        /// <summary>Removes what an earlier update left behind.</summary>
        public static void CleanUp(string exePath)
        {
            foreach (string f in new[] { exePath + ".old", exePath + ".new" })
            {
                try { if (File.Exists(f)) File.Delete(f); } catch (Exception) { }
            }
        }
    }
}
