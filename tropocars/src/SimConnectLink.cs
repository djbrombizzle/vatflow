// Microsoft Flight Simulator 2020 / 2024 through SimConnect.
// This speaks SimConnect's own wire protocol over the simulator's named pipe, so TropoCARS needs no
// SimConnect.dll next to it. Packet layout (little endian):
//   to the sim:   int32 size, int32 protocol (5 = MSFS), int32 0xF0000000 | function, int32 send id, then the fields
//   from the sim: int32 size, int32 protocol, int32 message id, then the fields
using System;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace TropoCars
{
    public class SimConnectLink : ISimLink
    {
        const string PipePath = @"\\.\pipe\Microsoft Flight Simulator\SimConnect";
        const int Protocol = 5;                       // "KittyHawk": MSFS 2020, also accepted by MSFS 2024
        const int FnOpen = 0x01, FnAddToDataDefinition = 0x0c, FnRequestDataOnSimObject = 0x0e, FnSubscribeToSystemEvent = 0x17;
        const int RecvException = 1, RecvOpen = 2, RecvQuit = 3, RecvEvent = 4, RecvSimObjectData = 8;
        const int DataTypeFloat64 = 4, PeriodSimFrame = 3, DefineId = 1, RequestId = 1, PauseEventId = 1;
        const uint Unused = 0xffffffff;
        public const int Engines = 4;                 // engines 1 to 4 are read; an aircraft without one reports it as off

        public string Name { get { return "MSFS"; } }
        public bool Connected { get { return connected; } }
        public event Action<SimSample> Sample;

        volatile bool connected;
        bool paused;
        int sendId;
        /// <summary>For tests: connect to this TCP port on localhost instead of the simulator's pipe.</summary>
        public int TestPort;

        public void Start()
        {
            Thread t = new Thread(Run);
            t.IsBackground = true;
            t.Name = "SimConnect";
            t.Start();
        }

        void Run()
        {
            while (true)
            {
                try
                {
                    using (Stream s = Open())
                    {
                        if (s != null) Session(s);
                    }
                }
                catch (Exception) { /* sim closed or not there: try again */ }
                connected = false;
                Thread.Sleep(3000);
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

        Stream Open()
        {
            if (TestPort == 0)
            {
                SafeFileHandle h = CreateFile(PipePath, 0xC0000000 /* read + write */, 0, IntPtr.Zero, 3 /* open existing */, 0, IntPtr.Zero);
                if (!h.IsInvalid) return new FileStream(h, FileAccess.ReadWrite, 4096, false);
            }
            // No pipe: the simulator may have SimConnect on a TCP port (SimConnect.xml); its number is in the registry.
            int port = TestPort;
            if (port == 0)
            {
                try
                {
                    object v = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Microsoft Games\Flight Simulator", "SimConnect_Port_IPv4", null);
                    if (v != null) int.TryParse(v.ToString(), out port);
                }
                catch (Exception) { }
            }
            if (port <= 0) return null;
            TcpClient c = new TcpClient();
            c.Connect("127.0.0.1", port);
            return c.GetStream();
        }

        void Session(Stream s)
        {
            sendId = 0;
            paused = false;
            // Open: application name, then the SimConnect version this client speaks (11.0.62651.3, "KittyHawk").
            MemoryStream open = new MemoryStream();
            PutString(open, "TropoCARS", 256);
            PutInt(open, 0);
            open.WriteByte(0);
            PutString(open, "HK", 3);
            PutInt(open, 11); PutInt(open, 0); PutInt(open, 62651); PutInt(open, 3);
            Send(s, FnOpen, open);

            AddDatum(s, "SIM ON GROUND", "Bool");
            AddDatum(s, "VERTICAL SPEED", "feet per minute");
            AddDatum(s, "GROUND VELOCITY", "knots");
            AddDatum(s, "PLANE LATITUDE", "degrees");
            AddDatum(s, "PLANE LONGITUDE", "degrees");
            AddDatum(s, "PLANE ALTITUDE", "feet");
            AddDatum(s, "PLANE HEADING DEGREES TRUE", "degrees");
            AddDatum(s, "BRAKE PARKING POSITION", "Bool");
            for (int e = 1; e <= Engines; e++) AddDatum(s, "GENERAL ENG COMBUSTION:" + e, "Bool");

            MemoryStream req = new MemoryStream();
            PutInt(req, RequestId); PutInt(req, DefineId);
            PutInt(req, 0);               // the user's aircraft
            PutInt(req, PeriodSimFrame);
            PutInt(req, 0); PutInt(req, 0); PutInt(req, 0); PutInt(req, 0);   // flags, origin, interval, limit
            Send(s, FnRequestDataOnSimObject, req);

            MemoryStream sub = new MemoryStream();
            PutInt(sub, PauseEventId);
            PutString(sub, "Pause", 256);
            Send(s, FnSubscribeToSystemEvent, sub);

            byte[] head = new byte[12];
            while (true)
            {
                ReadFully(s, head, 12);
                int size = BitConverter.ToInt32(head, 0), id = BitConverter.ToInt32(head, 8);
                if (size < 12 || size > 1 << 20) throw new IOException("bad packet");
                byte[] body = new byte[size - 12];
                ReadFully(s, body, body.Length);
                if (id == RecvOpen) connected = true;
                else if (id == RecvQuit) return;
                else if (id == RecvEvent && body.Length >= 12)
                {
                    // group id, event id, data
                    if (BitConverter.ToInt32(body, 4) == PauseEventId) paused = BitConverter.ToInt32(body, 8) != 0;
                }
                else if (id == RecvSimObjectData && body.Length >= 28 + 8 * (8 + Engines))
                {
                    // request id, object id, define id, flags, entry number, out of, define count, then the data
                    if (BitConverter.ToInt32(body, 0) != RequestId) continue;
                    connected = true;
                    SimSample m = new SimSample();
                    m.OnGround = BitConverter.ToDouble(body, 28) != 0;
                    m.VerticalSpeedFpm = BitConverter.ToDouble(body, 36);
                    m.GroundSpeedKt = BitConverter.ToDouble(body, 44);
                    m.Lat = BitConverter.ToDouble(body, 52);
                    m.Lon = BitConverter.ToDouble(body, 60);
                    m.AltFt = BitConverter.ToDouble(body, 68);
                    m.HeadingDeg = BitConverter.ToDouble(body, 76);
                    m.ParkingBrake = BitConverter.ToDouble(body, 84) != 0;
                    for (int e = 0; e < Engines; e++) if (BitConverter.ToDouble(body, 92 + 8 * e) != 0) m.EnginesRunning = true;
                    m.Paused = paused;
                    Action<SimSample> on = Sample;
                    if (on != null) on(m);
                }
            }
        }

        void AddDatum(Stream s, string name, string units)
        {
            MemoryStream m = new MemoryStream();
            PutInt(m, DefineId);
            PutString(m, name, 256);
            PutString(m, units, 256);
            PutInt(m, DataTypeFloat64);
            m.Write(BitConverter.GetBytes(0f), 0, 4);   // epsilon
            m.Write(BitConverter.GetBytes(Unused), 0, 4);   // datum id
            Send(s, FnAddToDataDefinition, m);
        }

        void Send(Stream s, int function, MemoryStream fields)
        {
            byte[] body = fields.ToArray(), packet = new byte[16 + body.Length];
            BitConverter.GetBytes(packet.Length).CopyTo(packet, 0);
            BitConverter.GetBytes(Protocol).CopyTo(packet, 4);
            BitConverter.GetBytes(0xF0000000u | (uint)function).CopyTo(packet, 8);
            BitConverter.GetBytes(sendId++).CopyTo(packet, 12);
            body.CopyTo(packet, 16);
            s.Write(packet, 0, packet.Length);
            s.Flush();
        }

        static void PutInt(Stream s, int v) { s.Write(BitConverter.GetBytes(v), 0, 4); }
        static void PutString(Stream s, string v, int length)
        {
            byte[] b = new byte[length];
            Encoding.ASCII.GetBytes(v, 0, Math.Min(v.Length, length - 1), b, 0);
            s.Write(b, 0, length);
        }
        static void ReadFully(Stream s, byte[] buf, int count)
        {
            int got = 0;
            while (got < count)
            {
                int n = s.Read(buf, got, count - got);
                if (n <= 0) throw new EndOfStreamException();
                got += n;
            }
        }
    }
}
