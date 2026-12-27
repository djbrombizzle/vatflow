// The TropoCARS window: sign in, see your next bid, Start Flight, End Flight.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace TropoCars
{
    public class MainForm : Form
    {
        static readonly Color Bg = Color.FromArgb(10, 13, 16), Card = Color.FromArgb(22, 26, 31), Line = Color.FromArgb(46, 52, 60),
            Text1 = Color.FromArgb(232, 236, 240), Muted = Color.FromArgb(132, 142, 152), Blue = Color.FromArgb(14, 99, 156),
            Red = Color.FromArgb(240, 80, 70), Green = Color.FromArgb(62, 207, 142);
        static readonly Font Mono = new Font("Consolas", 9f), MonoBig = new Font("Consolas", 13f, FontStyle.Bold), Ui = new Font("Segoe UI", 9.5f),
            UiBold = new Font("Segoe UI", 10f, FontStyle.Bold), Small = new Font("Consolas", 7.5f);

        readonly Hub hub = new Hub();
        readonly Settings settings = Settings.Load();
        readonly ISimLink[] sims = { new SimConnectLink(), new XPlaneLink() };
        readonly FlightTracker tracker = new FlightTracker();
        readonly Timer tick = new Timer();

        List<Bid> bids = new List<Bid>();
        int bidIndex;
        int elsewhere;   // bids that leave from another airport: not offered here
        string elsewhereDep = "";
        Bid flying;                 // the bid being flown, null when not flying
        string flyingSim = "";
        string pilotName = "", location = "", notice = "";
        bool busy, canStart, reporting, updating;
        Form presence;              // the "are you still there?" window, null when not asking
        NotifyIcon tray;
        DateTime reportedAt = DateTime.MinValue;
        const double ReportEverySec = 15;

        Label status, version, pilot, career, flightNo, airline, route, aircraft, info, bidsCount, loginMsg;
        Button logout, refresh, change, start, cancel;
        Panel main, login, card;
        TextBox email, password;

        public MainForm(bool checkForUpdate)
        {
            Text = "TropoCARS";
            ClientSize = new Size(480, 560);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            BackColor = Bg;
            ForeColor = Text1;
            Font = Ui;
            StartPosition = FormStartPosition.CenterScreen;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }

            status = Add(this, new Label(), 12, 10, 330, 18); status.Font = Mono;
            version = Add(this, new Label(), 380, 10, 88, 18); version.Font = Mono; version.ForeColor = Muted; version.TextAlign = ContentAlignment.TopRight;
            version.Text = "V" + AppInfo.Version;
            Add(this, new Panel(), 0, 34, 480, 1).BackColor = Line;

            BuildMain();
            BuildLogin();

            if (settings.Hub.Length > 0) hub.Base = settings.Hub;
            hub.Token = settings.Token;
            foreach (ISimLink s in sims)
            {
                ISimLink link = s;
                link.Sample += delegate(SimSample m) { if (ActiveSim() == link) tracker.Update(m, DateTime.UtcNow); };
                link.Start();
            }
            tick.Interval = 500;
            tick.Tick += delegate { Redraw(); ReportPosition(); CheckPresence(); };
            tick.Start();
            ShowSignedIn(hub.Token.Length > 0);
            if (hub.Token.Length > 0) LoadBids();
            if (checkForUpdate) CheckForUpdate();
        }

        /* ---------- updates ---------- */

        /// <summary>On start: if a newer TropoCARS is released, download it, swap the program and restart.</summary>
        void CheckForUpdate()
        {
            string exe = Application.ExecutablePath;
            UpdateInfo found = null;
            Task.Factory.StartNew(delegate { found = Updater.Check(AppInfo.Version); return ""; })
            .ContinueWith(delegate(Task<string> t)
            {
                // Never in the middle of a flight: the next start updates instead.
                if (found == null || flying != null) return;
                updating = true;
                notice = "Updating TropoCARS to version " + found.Version + "...";
                Redraw();
                Task.Factory.StartNew(delegate { return Updater.Install(found, exe); })
                .ContinueWith(delegate(Task<string> done)
                {
                    string problem = done.IsFaulted ? "The update failed." : done.Result;
                    if (problem.Length == 0)
                    {
                        try { Process.Start(exe, Updater.RestartArg); Application.Exit(); return; }
                        catch (Exception) { problem = "The update is installed. Close TropoCARS and open it again."; }
                    }
                    updating = false;
                    version.Text = "V" + AppInfo.Version;
                    notice = "Version " + found.Version + " is out. " + problem + " You can also download it at vatflow.io/tropo.";
                    Redraw();
                }, TaskScheduler.FromCurrentSynchronizationContext());
            }, TaskScheduler.FromCurrentSynchronizationContext());
        }

        /* ---------- still there? ---------- */

        [StructLayout(LayoutKind.Sequential)]
        struct FlashInfo { public uint Size; public IntPtr Window; public uint Flags; public uint Count; public uint Timeout; }
        [DllImport("user32.dll")]
        static extern bool FlashWindowEx(ref FlashInfo info);
        const uint FlashStop = 0, FlashAll = 3, FlashTimer = 4;

        void Flash(bool on)
        {
            try
            {
                FlashInfo f = new FlashInfo();
                f.Size = (uint)Marshal.SizeOf(typeof(FlashInfo)); f.Window = Handle;
                f.Flags = on ? FlashAll | FlashTimer : FlashStop; f.Count = on ? uint.MaxValue : 0;
                FlashWindowEx(ref f);
            }
            catch (Exception) { }
        }

        /// <summary>
        /// The aircraft has stood still for 45 minutes between pushback and take-off: flash the taskbar button,
        /// show a notification and ask. The clock waits until the pilot answers or the aircraft moves.
        /// </summary>
        void CheckPresence()
        {
            bool ask = flying != null && tracker.AwaitingPresence;
            if (ask && presence == null)
            {
                Flash(true);
                System.Media.SystemSounds.Exclamation.Play();
                try
                {
                    if (tray == null) { tray = new NotifyIcon(); tray.Icon = Icon; tray.Text = "TropoCARS"; tray.BalloonTipClicked += delegate { Activate(); if (presence != null) presence.Activate(); }; }
                    tray.Visible = true;
                    tray.ShowBalloonTip(30000, "TropoCARS: are you still there?", flying.Flight + " has not moved for 45 minutes. The flight clock is stopped until you answer.", ToolTipIcon.Warning);
                }
                catch (Exception) { }

                Form f = new Form();
                f.Text = "TropoCARS"; f.ClientSize = new Size(360, 150); f.FormBorderStyle = FormBorderStyle.FixedDialog;
                f.MaximizeBox = false; f.MinimizeBox = false; f.TopMost = true; f.ShowInTaskbar = false; f.StartPosition = FormStartPosition.CenterScreen;
                f.BackColor = Bg; f.ForeColor = Text1; f.Font = Ui; f.Icon = Icon;
                Label q = Add(f, new Label(), 20, 16, 320, 24); q.Text = "Are you still there?"; q.Font = MonoBig;
                Label why = Add(f, new Label(), 20, 46, 320, 40); why.ForeColor = Muted;
                why.Text = flying.Flight + " has not moved for 45 minutes. The flight clock is stopped until you answer.";
                Button here = Btn(f, "I'm here", 20, 98, 320, 34, true);
                here.Click += delegate { f.Close(); };
                // Closing the window any way is an answer.
                f.FormClosed += delegate { if (presence == f) { presence = null; tracker.ConfirmPresence(); StopAsking(); Redraw(); } };
                presence = f;
                f.Show(this);
            }
            else if (!ask && presence != null)
            {
                // The aircraft moved, took off, or the flight ended: no answer needed any more.
                Form f = presence;
                presence = null;
                f.Close();
                StopAsking();
            }
        }

        void StopAsking()
        {
            Flash(false);
            if (tray != null) tray.Visible = false;
        }

        /* ---------- layout ---------- */

        static T Add<T>(Control parent, T c, int x, int y, int w, int h) where T : Control
        {
            c.SetBounds(x, y, w, h);
            parent.Controls.Add(c);
            return c;
        }
        static Label Caption(Control parent, string text, int x, int y)
        {
            Label l = Add(parent, new Label(), x, y, 60, 14);
            l.Text = text; l.Font = Small; l.ForeColor = Muted;
            return l;
        }
        static Button Btn(Control parent, string text, int x, int y, int w, int h, bool primary)
        {
            Button b = Add(parent, new Button(), x, y, w, h);
            b.Text = text; b.FlatStyle = FlatStyle.Flat; b.Font = UiBold; b.ForeColor = Text1;
            b.BackColor = primary ? Blue : Bg;
            b.FlatAppearance.BorderColor = primary ? Blue : Line;
            b.Cursor = Cursors.Hand;
            return b;
        }

        void BuildMain()
        {
            main = Add(this, new Panel(), 0, 35, 480, 525);
            Caption(main, "PILOT", 12, 14);
            pilot = Add(main, new Label(), 12, 30, 330, 22); pilot.Font = MonoBig;
            Caption(main, "NOW AT", 12, 58);
            career = Add(main, new Label(), 12, 74, 330, 18); career.Font = Mono; career.ForeColor = Muted;
            logout = Btn(main, "Log out", 384, 34, 84, 32, false);
            logout.Click += delegate { SignOut(""); };
            Add(main, new Panel(), 12, 102, 456, 1).BackColor = Blue;

            Caption(main, "BIDS", 28, 132);
            bidsCount = Add(main, new Label(), 92, 132, 150, 14); bidsCount.Font = Small; bidsCount.ForeColor = Muted;
            refresh = Btn(main, "Refresh", 384, 122, 84, 32, false);
            refresh.Click += delegate { if (flying == null) LoadBids(); };
            Add(main, new Panel(), 28, 164, 440, 1).BackColor = Line;

            card = Add(main, new Panel(), 28, 176, 440, 208); card.BackColor = Card;
            Add(card, new Panel(), 0, 0, 4, 208).BackColor = Line;
            flightNo = Add(card, new Label(), 16, 14, 300, 24); flightNo.Font = MonoBig;
            airline = Add(card, new Label(), 16, 42, 400, 18); airline.ForeColor = Muted;
            route = Add(card, new Label(), 16, 64, 400, 20); route.Font = new Font("Consolas", 10.5f, FontStyle.Bold);
            aircraft = Add(card, new Label(), 16, 92, 300, 18); aircraft.ForeColor = Muted;
            change = Btn(card, "Change", 356, 86, 72, 30, false);
            change.Click += delegate { if (bids.Count > 1 && flying == null) { bidIndex = (bidIndex + 1) % bids.Count; Redraw(); } };
            start = Btn(card, "Start Flight", 16, 124, 412, 32, true);
            start.Click += delegate { if (canStart) StartOrEnd(); };
            info = Add(card, new Label(), 16, 160, 340, 40); info.ForeColor = Muted; info.TextAlign = ContentAlignment.TopCenter;
            info.SetBounds(16, 160, 412, 40);
            cancel = Btn(main, "Cancel flight", 28, 392, 120, 30, false);
            cancel.Click += delegate
            {
                if (flying != null && MessageBox.Show("Cancel this flight? Nothing is filed and the bid stays on your schedule.", "TropoCARS", MessageBoxButtons.YesNo) == DialogResult.Yes)
                { flying = null; tracker.Reset(); notice = ""; LeaveLiveMap(); Redraw(); }
                // A finished flight the hub will not take (a sim crash leaves a landing rate it refuses): let the pilot drop it.
                else if (flying == null && settings.Pending != null && !busy
                    && MessageBox.Show("Discard " + settings.Pending.Flight + "? It is not filed and pays nothing. The bid stays on your schedule, so you can fly it again.",
                        "TropoCARS", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                { settings.Pending = null; settings.Save(); notice = ""; LoadBids(); Redraw(); }
            };
        }

        void BuildLogin()
        {
            login = Add(this, new Panel(), 0, 35, 480, 525);
            Label h = Add(login, new Label(), 40, 60, 400, 30); h.Text = "Sign in to Tropo"; h.Font = MonoBig;
            Caption(login, "EMAIL", 40, 110);
            email = Add(login, new TextBox(), 40, 128, 400, 26);
            Caption(login, "PASSWORD", 40, 168);
            password = Add(login, new TextBox(), 40, 186, 400, 26); password.UseSystemPasswordChar = true;
            foreach (TextBox t in new[] { email, password }) { t.BackColor = Card; t.ForeColor = Text1; t.BorderStyle = BorderStyle.FixedSingle; t.Font = new Font("Segoe UI", 10.5f); }
            Button go = Btn(login, "Log in", 40, 232, 400, 34, true);
            go.Click += delegate { DoLogin(); };
            AcceptButton = go;
            loginMsg = Add(login, new Label(), 40, 276, 400, 40); loginMsg.ForeColor = Red;
            LinkLabel site = Add(login, new LinkLabel(), 40, 330, 400, 20);
            site.Text = "No account yet? Create one at vatflow.io/tropo"; site.LinkColor = Muted; site.ActiveLinkColor = Text1;
            site.LinkClicked += delegate { try { Process.Start(AppInfo.Site + "#/signin"); } catch (Exception) { } };
        }

        void ShowSignedIn(bool yes)
        {
            main.Visible = yes;
            login.Visible = !yes;
            if (!yes) email.Focus();
            Redraw();
        }

        /* ---------- hub ---------- */

        /// <summary>Runs a hub call off the window's thread, then `then` back on it.</summary>
        void Call(Func<ApiResult> work, Action<ApiResult> then)
        {
            busy = true;
            Redraw();
            Task.Factory.StartNew(work).ContinueWith(delegate(Task<ApiResult> t)
            {
                busy = false;
                ApiResult r = t.IsFaulted ? new ApiResult() : t.Result;
                if (t.IsFaulted) r.Error = "Something went wrong. Try again.";
                if (r.Status == 401 && hub.Token.Length > 0 && login.Visible == false) { SignOut("Your sign-in has ended. Log in again."); return; }
                then(r);
                Redraw();
            }, TaskScheduler.FromCurrentSynchronizationContext());
        }

        void DoLogin()
        {
            string e = email.Text.Trim(), p = password.Text;
            if (e.Length == 0 || p.Length == 0) { loginMsg.Text = "Enter your email and password."; return; }
            loginMsg.Text = "Signing in...";
            Call(delegate { return hub.Login(e, p); }, delegate(ApiResult r)
            {
                if (!r.Ok) { loginMsg.Text = r.Error; return; }
                password.Text = "";
                loginMsg.Text = "";
                settings.Token = hub.Token;
                settings.Save();
                ShowSignedIn(true);
                LoadBids();
            });
        }

        void SignOut(string why)
        {
            if (flying != null && why.Length == 0 && MessageBox.Show("Log out and drop the flight in progress?", "TropoCARS", MessageBoxButtons.YesNo) != DialogResult.Yes) return;
            string token = hub.Token;
            if (why.Length == 0 && token.Length > 0) Task.Factory.StartNew(delegate { Hub h = new Hub(); h.Base = hub.Base; h.Token = token; h.Call("POST", "auth/logout", null); });
            hub.Token = ""; settings.Token = ""; settings.Save();
            if (flying != null && why.Length == 0) LeaveLiveMap(token);
            flying = null; tracker.Reset(); bids = new List<Bid>(); pilotName = ""; notice = "";
            loginMsg.Text = why;
            ShowSignedIn(false);
        }

        void LoadBids()
        {
            if (busy) return;
            Call(delegate { return hub.Bids(); }, delegate(ApiResult r)
            {
                if (!r.Ok) { notice = r.Error; return; }
                Dictionary<string, object> p = r.Obj("pilot");
                pilotName = p != null && p.ContainsKey("name") ? p["name"].ToString() : "";
                location = r.Str("location");
                List<Bid> all = Hub.ReadBids(r);
                bids = Hub.BidsAt(all, location);   // only the flights that leave from where the pilot is on the website
                elsewhere = all.Count - bids.Count;
                elsewhereDep = "";
                foreach (Bid x in all) if (!bids.Contains(x)) { elsewhereDep = x.Dep; break; }
                if (bidIndex >= bids.Count) bidIndex = 0;
                if (notice.StartsWith("Could not")) notice = "";
                if (settings.Pending != null) FilePending();
            });
        }

        /* ---------- the flight ---------- */

        ISimLink ActiveSim()
        {
            foreach (ISimLink s in sims) if (s.Connected) return s;
            return null;
        }

        void StartOrEnd()
        {
            if (busy) return;
            if (settings.Pending != null) { FilePending(); return; }
            if (flying == null)
            {
                ISimLink sim = ActiveSim();
                if (sim == null || bids.Count == 0) return;
                flying = bids[bidIndex];
                flyingSim = sim.Name;
                notice = "";
                tracker.Begin();
            }
            else if (tracker.HasLanding && tracker.Phase == Phase.Landed)
            {
                SimSample at = tracker.Last;
                if (!at.HasPosition) { notice = "The simulator has not given the aircraft's position yet. Try again in a moment."; Redraw(); return; }
                // Away from the destination the flight is only filed as a diversion; "No" keeps it going.
                double away = DistanceToArrival();
                bool divert = away > Geo.ArrivalNm;
                if (divert && !AskDivert(Math.Round(away) + " NM from " + flying.Arr, "No keeps the flight going, so you can fly on to " + flying.Arr + ".")) return;
                PendingFlight f = new PendingFlight();
                f.Uid = flying.Uid; f.Flight = flying.Flight; f.Sim = flyingSim; f.Minutes = tracker.Minutes; f.LandingRate = tracker.LandingRate;
                f.Lat = at.Lat; f.Lon = at.Lon; f.Divert = divert;
                settings.Pending = f;      // on disk until the hub has it
                settings.Save();
                flying = null;
                tracker.Reset();
                FilePending();
            }
            Redraw();
        }

        /// <summary>Nautical miles from the aircraft to the bid's destination, or -1 when either is not known.</summary>
        double DistanceToArrival()
        {
            SimSample at = tracker.Last;
            if (flying == null || !flying.HasArrPos || !at.HasPosition) return -1;
            return Geo.DistNm(at.Lat, at.Lon, flying.ArrLat, flying.ArrLon);
        }

        bool AskDivert(string where, string ifNo)
        {
            return MessageBox.Show("You are " + where + ". A flight is filed within " + Geo.ArrivalNm + " NM of its destination.\n\n"
                + "Is this a diversion?\n\nYes files the flight to the nearest airport and moves you there. " + ifNo,
                "TropoCARS", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes;
        }

        /// <summary>Every 15 seconds of a flight, tells the hub where the aircraft is (for the Live Map).</summary>
        void ReportPosition()
        {
            if (flying == null || reporting || hub.Token.Length == 0 || (DateTime.UtcNow - reportedAt).TotalSeconds < ReportEverySec) return;
            SimSample at = tracker.Last;
            if (!at.HasPosition || ActiveSim() == null) return;
            string uid = flying.Uid;
            Phase phase = tracker.Phase;
            reporting = true;
            reportedAt = DateTime.UtcNow;
            Task.Factory.StartNew(delegate { try { hub.Position(uid, at, phase); } catch (Exception) { } reporting = false; });
        }

        void LeaveLiveMap(string token = null)
        {
            Hub h = new Hub(); h.Base = hub.Base; h.Token = token ?? hub.Token;
            if (h.Token.Length > 0) Task.Factory.StartNew(delegate { try { h.PositionOff(); } catch (Exception) { } });
        }

        void FilePending()
        {
            PendingFlight f = settings.Pending;
            if (f == null || busy) return;
            notice = "Filing " + f.Flight + "...";
            Call(delegate { return hub.File(f); }, delegate(ApiResult r)
            {
                if (r.Ok)
                {
                    Dictionary<string, object> filed = r.Obj("flight");
                    bool diverted = filed != null && filed.ContainsKey("divert") && filed["divert"] is bool && (bool)filed["divert"];
                    notice = f.Flight + (diverted ? " filed as a diversion to " + r.Str("location") + ": " : " filed: ")
                        + Duration(f.Minutes * 60) + ", " + f.LandingRate + " fpm, paid $" + r.Num("pay").ToString("N2") + ".";
                    settings.Pending = null; settings.Save();
                    LoadBidsSoon();
                }
                else if (r.Status == 404)
                {
                    // The bid is gone (flown or removed on the website): nothing left to file.
                    notice = f.Flight + " could not be filed: " + r.Error;
                    settings.Pending = null; settings.Save();
                    LoadBidsSoon();
                }
                else if (r.Status == 409 && r.Body.ContainsKey("needDivert") && !f.Divert)
                {
                    // The hub measured it further than 5 NM from the destination.
                    if (AskDivert(r.Num("distNm") + " NM from " + r.Str("arr"), "No leaves the flight unfiled."))
                    {
                        f.Divert = true; settings.Save();
                        BeginInvoke(new Action(FilePending));
                    }
                    else notice = f.Flight + " is not filed: it ended " + r.Num("distNm") + " NM from " + r.Str("arr") + ".";
                }
                else if (r.Status == 400) notice = f.Flight + " is not filed: " + r.Error + " Discard flight drops it.";
                else notice = f.Flight + " is not filed yet: " + r.Error;
            });
        }
        void LoadBidsSoon() { BeginInvoke(new Action(LoadBids)); }

        static string Duration(double seconds)
        {
            int m = (int)Math.Round(seconds / 60.0);
            return (m / 60) + "h " + (m % 60).ToString("00") + "m";
        }
        static string Clock(double seconds)
        {
            int s = (int)seconds;
            return (s / 3600) + ":" + ((s / 60) % 60).ToString("00") + ":" + (s % 60).ToString("00");
        }

        /* ---------- drawing ---------- */

        void Redraw()
        {
            ISimLink sim = ActiveSim();
            status.Text = sim == null ? "\u25CF SIMULATOR DISCONNECTED" : "\u25CF " + sim.Name.ToUpperInvariant() + " CONNECTED";
            status.ForeColor = sim == null ? Red : Green;
            if (!main.Visible) return;

            pilot.Text = pilotName.Length > 0 ? pilotName : "...";
            career.Text = location.Length > 0 ? location : "-";
            Bid b = flying ?? (bids.Count > 0 ? bids[bidIndex] : null);
            PendingFlight pending = settings.Pending;
            bidsCount.Text = flying != null || bids.Count < 2 ? "" : (bidIndex + 1) + " OF " + bids.Count;
            change.Visible = flying == null && bids.Count > 1 && pending == null;
            cancel.Visible = flying != null || pending != null;
            cancel.Text = flying != null ? "Cancel flight" : "Discard flight";
            refresh.ForeColor = flying == null && !busy ? Text1 : Muted;

            if (b == null)
            {
                flightNo.Text = elsewhere > 0 ? "No bid from " + location : "No bids";
                airline.Text = elsewhere > 0
                    ? (elsewhere == 1 ? "Your bid leaves from " + elsewhereDep + "." : "Your " + elsewhere + " bids leave from other airports.")
                    : "Bid on a flight at vatflow.io/tropo, then press Refresh.";
                route.Text = ""; aircraft.Text = "";
            }
            else
            {
                flightNo.Text = b.Flight;
                airline.Text = b.AirlineName.Length > 0 ? b.AirlineName : b.Airline;
                route.Text = b.Dep + " \u2192 " + b.Arr;
                aircraft.Text = b.TypeName.Length > 0 ? b.TypeName : b.Type;
            }

            string text = "Start Flight", line = notice;
            bool can = false;
            if (pending != null) { text = "Send " + pending.Flight + " again"; can = !busy; }
            else if (flying == null)
            {
                can = b != null && sim != null && !busy && !updating;
                if (b != null && sim == null) line = notice.Length > 0 ? notice + "\nWaiting for sim..." : "Waiting for sim...";
            }
            else
            {
                Phase ph = tracker.Phase;
                text = "End Flight";
                can = ph == Phase.Landed && tracker.HasLanding && !busy;
                string t = Clock(tracker.FlightSeconds);
                if (ph == Phase.Gate) line = "Ready  " + t + "\nThe clock starts when you release the parking brake.";
                else if (ph == Phase.Preflight && tracker.AwaitingPresence) line = "Are you still there?  " + t + "\nThe clock is stopped until you answer.";
                else if (ph == Phase.Preflight) line = "Recording  " + t + "\nTake off when ready.";
                else if (ph == Phase.Airborne) line = "In the air  " + t + (tracker.HasLanding ? "\nLast touchdown " + tracker.LandingRate + " fpm" : "");
                else
                {
                    double away = DistanceToArrival();
                    line = "Landed  " + t + "   " + tracker.LandingRate + " fpm\n"
                        + (away > Geo.ArrivalNm ? Math.Round(away) + " NM from " + b.Arr + ": End Flight files a diversion."
                            : tracker.Stopped ? "Engines off, clock stopped. Press End Flight to file it."
                            : tracker.EnginesSeen ? "The clock stops when all engines are shut down."
                            : "Press End Flight to file it.");
                }
                if (sim == null) line += "\nSimulator disconnected: time is not counting.";
            }
            start.Text = text;
            // The button stays enabled (a disabled one draws its text badly on the dark card) and ignores clicks instead.
            canStart = can;
            start.ForeColor = can ? Text1 : Muted;
            start.BackColor = can ? Blue : Color.FromArgb(9, 62, 98);
            start.FlatAppearance.BorderColor = start.BackColor;
            start.Cursor = can ? Cursors.Hand : Cursors.Default;
            info.Text = line;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (flying != null && MessageBox.Show("A flight is in progress. Close TropoCARS and drop it?", "TropoCARS", MessageBoxButtons.YesNo) != DialogResult.Yes) e.Cancel = true;
            base.OnFormClosing(e);
            if (!e.Cancel && tray != null) { tray.Visible = false; tray.Dispose(); tray = null; }
        }
    }
}
