// Checks for the parts of TropoCARS that need no simulator and no window: the flight clock, the X-Plane
// packets, and the SimConnect client against a stand-in server that speaks the same packet layout.
// Built and run by build.ps1 (and in CI): TropoCARS.Tests.exe exits with 1 if a check fails.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace TropoCars
{
    static class Tests
    {
        static int failed, passed;
        static void Check(bool ok, string what) { if (ok) passed++; else { failed++; Console.WriteLine("FAILED: " + what); } }

        static DateTime t0 = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        static SimSample S(bool ground, double vs) { SimSample s = new SimSample(); s.OnGround = ground; s.VerticalSpeedFpm = vs; return s; }
        /// <summary>Feeds `seconds` of samples, 10 a second, starting at clock `at` (seconds); returns the new clock.</summary>
        static double Feed(FlightTracker f, double at, double seconds, bool ground, double vs, bool paused)
        {
            int n = (int)Math.Round(seconds * 10);
            for (int i = 1; i <= n; i++) { SimSample s = S(ground, vs); s.Paused = paused; f.Update(s, t0.AddSeconds(at + i / 10.0)); }
            return at + seconds;
        }

        static void Tracker()
        {
            FlightTracker f = new FlightTracker();
            f.Update(S(true, 0), t0);
            Check(f.Phase == Phase.Idle, "nothing is recorded before Start Flight");

            f.Begin();
            double at = Feed(f, 0, 600, true, 0, false);            // 10 minutes at the gate and taxiing
            Check(f.Phase == Phase.Preflight && Math.Abs(f.FlightSeconds - 600) < 1, "ground time before take-off counts");
            at = Feed(f, at, 1, false, 300, false);                  // a bump: 1 second off the ground
            at = Feed(f, at, 5, true, 0, false);
            Check(f.Phase == Phase.Preflight, "a one second hop is not a take-off");
            at = Feed(f, at, 3600, false, 0, false);                 // one hour in the air
            Check(f.Phase == Phase.Airborne && !f.HasLanding, "airborne");
            at = Feed(f, at, 0.5, false, -212, false);               // the last readings before the wheels touch
            at = Feed(f, at, 0.1, true, -40, false);
            Check(f.Phase == Phase.Landed && f.LandingRate == -212, "landing rate is the vertical speed just before touchdown, got " + f.LandingRate);
            at = Feed(f, at, 1, false, 150, false);                  // a bounce
            at = Feed(f, at, 2, false, -350, false);
            at = Feed(f, at, 0.1, true, -20, false);
            Check(f.Phase == Phase.Landed && f.LandingRate == -350, "a bounce keeps the hardest touchdown, got " + f.LandingRate);
            at = Feed(f, at, 300, true, 0, false);                   // 5 minutes to the gate
            Check(Math.Abs(f.FlightSeconds - (600 + 6 + 3600 + 0.6 + 3.1 + 300)) < 3, "block time adds up: " + f.FlightSeconds);
            Check(f.Minutes == 75, "75 minutes filed, got " + f.Minutes);

            // Ground time is capped at 30 minutes each side, pauses and gaps do not count.
            f.Begin();
            at = Feed(f, 0, 3 * 3600, true, 0, false);
            Check(Math.Abs(f.FlightSeconds - 1800) < 1, "waiting at the gate counts up to 30 minutes");
            at = Feed(f, at, 600, false, 0, false);
            at = Feed(f, at, 3600, false, 0, true);
            Check(Math.Abs(f.AirSeconds - 600) < 1, "a paused simulator does not count");
            f.Update(S(false, 0), t0.AddSeconds(at + 7200));         // nothing heard for two hours (sim closed)
            at += 7200;
            Check(Math.Abs(f.AirSeconds - 600) < 1, "a gap in the readings does not count");
            at = Feed(f, at, 0.2, true, -100, false);
            at = Feed(f, at, 2 * 3600, true, 0, false);
            Check(Math.Abs(f.FlightSeconds - (1800 + 600 + 1800)) < 2 && f.Minutes == 70, "parked after landing counts up to 30 minutes");

            // A go-around long after a touchdown replaces the landing rate.
            f.Begin();
            at = Feed(f, 0, 10, true, 0, false);
            at = Feed(f, at, 100, false, -600, false);
            at = Feed(f, at, 0.2, true, 0, false);
            Check(f.LandingRate == -600, "first touchdown");
            at = Feed(f, at, 120, false, -90, false);
            at = Feed(f, at, 0.2, true, 0, false);
            Check(f.LandingRate == -90, "a second landing replaces the first, got " + f.LandingRate);
            f.Reset();
            Check(f.Phase == Phase.Idle, "cancelled");
        }

        static void XPlane()
        {
            byte[] q = XPlaneLink.Request(30, 2, "sim/flightmodel/position/groundspeed");
            Check(q.Length == 413 && Encoding.ASCII.GetString(q, 0, 4) == "RREF" && q[4] == 0 && BitConverter.ToInt32(q, 5) == 30 && BitConverter.ToInt32(q, 9) == 2
                && Encoding.ASCII.GetString(q, 13, 36) == "sim/flightmodel/position/groundspeed" && q[49] == 0, "RREF request layout");

            XPlaneLink x = new XPlaneLink();
            List<SimSample> got = new List<SimSample>();
            x.Sample += delegate(SimSample s) { got.Add(s); };
            MemoryStream m = new MemoryStream();
            m.Write(Encoding.ASCII.GetBytes("RREF,"), 0, 5);
            float[] v = { 0f, -187.5f, 70f, 1f, 39.8617f, -104.6731f, 1655f, 172.5f };
            for (int i = 0; i < v.Length; i++) { m.Write(BitConverter.GetBytes(i), 0, 4); m.Write(BitConverter.GetBytes(v[i]), 0, 4); }
            Check(x.Read(m.ToArray()) && got.Count == 1, "an RREF answer is read");
            Check(!got[0].OnGround && got[0].VerticalSpeedFpm == -187.5 && Math.Abs(got[0].GroundSpeedKt - 136.07) < 0.01 && got[0].Paused, "values land in the right fields");
            Check(got[0].HasPosition && Math.Abs(got[0].Lat - 39.8617) < 0.0001 && Math.Abs(got[0].Lon + 104.6731) < 0.0001 && Math.Abs(got[0].AltFt - 5429.8) < 0.5 && got[0].HeadingDeg == 172.5, "position, altitude in feet and heading");
            Check(!x.Read(Encoding.ASCII.GetBytes("DATA*xxxxxxxxxxxx")) && got.Count == 1, "other packets are ignored");

            // End to end over UDP: a stand-in X-Plane answers the requests.
            UdpClient fake = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
            XPlaneLink live = new XPlaneLink();
            live.Port = ((IPEndPoint)fake.Client.LocalEndPoint).Port;
            int samples = 0;
            live.Sample += delegate(SimSample s) { if (s.VerticalSpeedFpm == -187.5) Interlocked.Increment(ref samples); };
            live.Start();
            fake.Client.ReceiveTimeout = 5000;
            IPEndPoint from = null;
            byte[] first = fake.Receive(ref from);
            Check(first.Length == 413 && BitConverter.ToInt32(first, 9) == 0, "the link asks the simulator for its datarefs");
            byte[] answer = m.ToArray();
            for (int i = 0; i < 5; i++) { fake.Send(answer, answer.Length, from); Thread.Sleep(50); }
            Thread.Sleep(200);
            Check(samples >= 1 && live.Connected, "X-Plane shows as connected once data arrives");
        }

        static byte[] ReadPacket(Stream s)
        {
            byte[] head = new byte[4];
            for (int got = 0; got < 4; ) got += s.Read(head, got, 4 - got);
            byte[] p = new byte[BitConverter.ToInt32(head, 0)];
            head.CopyTo(p, 0);
            for (int got = 4; got < p.Length; ) got += s.Read(p, got, p.Length - got);
            return p;
        }
        static string Str(byte[] p, int at, int len) { return Encoding.ASCII.GetString(p, at, len).TrimEnd('\0'); }
        static byte[] Recv(int id, params byte[][] parts)
        {
            MemoryStream m = new MemoryStream();
            m.Write(new byte[4], 0, 4); m.Write(BitConverter.GetBytes(5), 0, 4); m.Write(BitConverter.GetBytes(id), 0, 4);
            foreach (byte[] b in parts) m.Write(b, 0, b.Length);
            byte[] p = m.ToArray();
            BitConverter.GetBytes(p.Length).CopyTo(p, 0);
            return p;
        }
        static byte[] I(int v) { return BitConverter.GetBytes(v); }
        static byte[] D(double v) { return BitConverter.GetBytes(v); }

        static void SimConnect()
        {
            TcpListener server = new TcpListener(IPAddress.Loopback, 0);
            server.Start();
            SimConnectLink link = new SimConnectLink();
            link.TestPort = ((IPEndPoint)server.LocalEndpoint).Port;
            List<SimSample> got = new List<SimSample>();
            link.Sample += delegate(SimSample s) { lock (got) got.Add(s); };
            link.Start();
            using (TcpClient c = server.AcceptTcpClient())
            {
                NetworkStream s = c.GetStream();
                s.ReadTimeout = 5000;
                // What the simulator expects, field by field.
                byte[] open = ReadPacket(s);
                Check(open.Length == 16 + 256 + 4 + 1 + 3 + 16 && BitConverter.ToInt32(open, 4) == 5 && BitConverter.ToUInt32(open, 8) == 0xF0000001u && BitConverter.ToInt32(open, 12) == 0, "open: header");
                Check(Str(open, 16, 256) == "TropoCARS" && open[276] == 0 && Str(open, 277, 3) == "HK"
                    && BitConverter.ToInt32(open, 280) == 11 && BitConverter.ToInt32(open, 284) == 0 && BitConverter.ToInt32(open, 288) == 62651 && BitConverter.ToInt32(open, 292) == 3, "open: name and version");
                string[] names = { "SIM ON GROUND", "VERTICAL SPEED", "GROUND VELOCITY", "PLANE LATITUDE", "PLANE LONGITUDE", "PLANE ALTITUDE", "PLANE HEADING DEGREES TRUE" },
                    units = { "Bool", "feet per minute", "knots", "degrees", "degrees", "feet", "degrees" };
                for (int i = 0; i < names.Length; i++)
                {
                    byte[] d = ReadPacket(s);
                    Check(d.Length == 16 + 4 + 256 + 256 + 12 && BitConverter.ToUInt32(d, 8) == 0xF000000Cu && BitConverter.ToInt32(d, 12) == i + 1 && BitConverter.ToInt32(d, 16) == 1
                        && Str(d, 20, 256) == names[i] && Str(d, 276, 256) == units[i] && BitConverter.ToInt32(d, 532) == 4 && BitConverter.ToUInt32(d, 540) == 0xffffffffu, "data definition " + names[i]);
                }
                byte[] req = ReadPacket(s);
                Check(req.Length == 48 && BitConverter.ToUInt32(req, 8) == 0xF000000Eu && BitConverter.ToInt32(req, 16) == 1 && BitConverter.ToInt32(req, 20) == 1
                    && BitConverter.ToInt32(req, 24) == 0 && BitConverter.ToInt32(req, 28) == 3, "request: the user's aircraft, every sim frame");
                byte[] sub = ReadPacket(s);
                Check(sub.Length == 16 + 4 + 256 && BitConverter.ToUInt32(sub, 8) == 0xF0000017u && BitConverter.ToInt32(sub, 16) == 1 && Str(sub, 20, 256) == "Pause", "pause subscription");

                Check(!link.Connected, "not connected until the simulator answers");
                byte[] hello = Recv(2, new byte[292]);
                s.Write(hello, 0, hello.Length);
                // One reading split across two writes, then a pause event and a second reading in one write.
                byte[] data = Recv(8, I(1), I(0), I(1), I(0), I(1), I(1), I(7), D(0), D(-231.5), D(141.0), D(39.8617), D(-104.6731), D(5600.0), D(172.0));
                s.Write(data, 0, 20); s.Flush(); Thread.Sleep(100); s.Write(data, 20, data.Length - 20);
                byte[] pause = Recv(4, I(0), I(1), I(1)), data2 = Recv(8, I(1), I(0), I(1), I(0), I(1), I(1), I(7), D(1), D(0), D(12.0), D(0), D(0), D(0), D(0));
                byte[] both = new byte[pause.Length + data2.Length];
                pause.CopyTo(both, 0); data2.CopyTo(both, pause.Length);
                s.Write(both, 0, both.Length);
                Thread.Sleep(300);
                lock (got)
                {
                    Check(got.Count == 2 && link.Connected, "two readings arrive, got " + got.Count);
                    if (got.Count == 2)
                    {
                        Check(!got[0].OnGround && got[0].VerticalSpeedFpm == -231.5 && got[0].GroundSpeedKt == 141.0 && !got[0].Paused, "reading in the air");
                        Check(got[0].HasPosition && got[0].Lat == 39.8617 && got[0].Lon == -104.6731 && got[0].AltFt == 5600.0 && got[0].HeadingDeg == 172.0, "position of the reading");
                        Check(!got[1].HasPosition, "0, 0 is not a position");
                        Check(got[1].OnGround && got[1].GroundSpeedKt == 12.0 && got[1].Paused, "reading on the ground, paused");
                    }
                }
                byte[] quit = Recv(3);
                s.Write(quit, 0, quit.Length);
                Thread.Sleep(300);
                Check(!link.Connected, "disconnected when the simulator quits");
            }
            server.Stop();
        }

        static void Position()
        {
            Check(Math.Abs(Geo.DistNm(40.7884, -111.9778, 39.8617, -104.6731) - 340) < 3, "KSLC to KDEN is about 340 NM");
            Check(Geo.DistNm(39.8617, -104.6731, 39.90, -104.60) < Geo.ArrivalNm && Geo.DistNm(39.8617, -104.6731, 38.8058, -104.7008) > 60, "inside and outside 5 NM");
            FlightTracker f = new FlightTracker();
            DateTime t = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            SimSample s = new SimSample(); s.OnGround = true; s.Lat = 40.78; s.Lon = -111.97;
            f.Update(s, t);
            Check(!f.Last.HasPosition, "no position is kept before a flight starts");
            f.Begin();
            f.Update(s, t.AddSeconds(1));
            Check(f.Last.HasPosition && f.Last.Lat == 40.78, "the tracker keeps the latest position");
            SimSample none = new SimSample(); none.OnGround = true;
            f.Update(none, t.AddSeconds(2));
            Check(f.Last.Lat == 40.78, "a reading without a position does not replace it");
            s.Lat = 39.86; s.Lon = -104.67;
            f.Update(s, t.AddSeconds(3));
            Check(f.Last.Lat == 39.86 && f.Last.Lon == -104.67, "and it follows the aircraft");
            f.Begin();
            Check(!f.Last.HasPosition, "a new flight starts without a position");
        }

        static int Main()
        {
            Tracker();
            Position();
            XPlane();
            SimConnect();
            Console.WriteLine(failed == 0 ? "tropocars: " + passed + " checks passed" : "tropocars: " + failed + " FAILED, " + passed + " passed");
            return failed == 0 ? 0 : 1;
        }
    }
}
