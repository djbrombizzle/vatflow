// X-Plane 12 through its built-in UDP data output: TropoCARS asks for a few datarefs ("RREF") on
// port 49000 and X-Plane sends them back several times a second. No plugin is needed.
//   request: "RREF\0", int32 times per second, int32 index, 400 bytes dataref name (zero padded)
//   answer:  "RREF,", then for each dataref: int32 index, float32 value
using System;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace TropoCars
{
    public class XPlaneLink : ISimLink
    {
        static readonly string[] Datarefs = {
            "sim/flightmodel/failures/onground_any",       // 1 on the ground
            "sim/flightmodel/position/vh_ind_fpm",         // vertical speed, feet per minute
            "sim/flightmodel/position/groundspeed",        // metres per second
            "sim/time/paused",
            "sim/flightmodel/position/latitude",           // degrees
            "sim/flightmodel/position/longitude",
            "sim/flightmodel/position/elevation",          // metres above sea level
            "sim/flightmodel/position/true_psi",           // true heading, degrees
            "sim/cockpit2/controls/parking_brake_ratio",   // 0 released to 1 set
            "sim/flightmodel/engine/ENGN_running[0]",      // 1 when the engine is running; engines 1 to 4
            "sim/flightmodel/engine/ENGN_running[1]",
            "sim/flightmodel/engine/ENGN_running[2]",
            "sim/flightmodel/engine/ENGN_running[3]",
        };
        const int PerSecond = 30;

        public string Name { get { return "X-Plane"; } }
        public bool Connected { get { return (DateTime.UtcNow - lastData).TotalSeconds < 3; } }
        public event Action<SimSample> Sample;
        /// <summary>X-Plane's UDP port (49000 unless changed in its network settings).</summary>
        public int Port = 49000;

        DateTime lastData = DateTime.MinValue;
        readonly float[] values = new float[Datarefs.Length];

        public void Start()
        {
            Thread t = new Thread(Run);
            t.IsBackground = true;
            t.Name = "X-Plane";
            t.Start();
        }

        void Run()
        {
            while (true)
            {
                try
                {
                    using (UdpClient udp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0)))
                    {
                        udp.Client.ReceiveTimeout = 2000;
                        IPEndPoint xp = new IPEndPoint(IPAddress.Loopback, Port);
                        while (true)
                        {
                            // Ask again whenever nothing arrives: X-Plane was not running yet, or was restarted.
                            if (!Connected)
                            {
                                for (int i = 0; i < Datarefs.Length; i++) { byte[] q = Request(PerSecond, i, Datarefs[i]); udp.Send(q, q.Length, xp); }
                            }
                            IPEndPoint from = null;
                            byte[] d;
                            try { d = udp.Receive(ref from); }
                            catch (SocketException) { continue; }   // nothing within 2 seconds
                            if (Read(d)) lastData = DateTime.UtcNow;
                        }
                    }
                }
                catch (Exception) { Thread.Sleep(3000); }
            }
        }

        public static byte[] Request(int perSecond, int index, string dataref)
        {
            byte[] q = new byte[413];
            Encoding.ASCII.GetBytes("RREF").CopyTo(q, 0);
            BitConverter.GetBytes(perSecond).CopyTo(q, 5);
            BitConverter.GetBytes(index).CopyTo(q, 9);
            Encoding.ASCII.GetBytes(dataref).CopyTo(q, 13);
            return q;
        }

        /// <summary>Takes one answer packet; true if it was one. Raises Sample with the latest values.</summary>
        public bool Read(byte[] d)
        {
            if (d == null || d.Length < 13 || d[0] != 'R' || d[1] != 'R' || d[2] != 'E' || d[3] != 'F') return false;
            for (int o = 5; o + 8 <= d.Length; o += 8)
            {
                int index = BitConverter.ToInt32(d, o);
                if (index >= 0 && index < values.Length) values[index] = BitConverter.ToSingle(d, o + 4);
            }
            SimSample m = new SimSample();
            m.OnGround = values[0] != 0;
            m.VerticalSpeedFpm = values[1];
            m.GroundSpeedKt = values[2] * 1.943844;
            m.Paused = values[3] != 0;
            m.Lat = values[4];
            m.Lon = values[5];
            m.AltFt = values[6] * 3.28084;
            m.HeadingDeg = values[7];
            m.ParkingBrake = values[8] >= 0.5f;
            m.EnginesRunning = values[9] != 0 || values[10] != 0 || values[11] != 0 || values[12] != 0;
            Action<SimSample> on = Sample;
            if (on != null) on(m);
            return true;
        }
    }
}
