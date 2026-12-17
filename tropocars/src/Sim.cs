// What TropoCARS reads from a simulator, and the flight clock that turns it into a flight time and a landing rate.
using System;

namespace TropoCars
{
    /// <summary>One sample of the aircraft from a simulator.</summary>
    public struct SimSample
    {
        public bool OnGround;
        public bool Paused;
        public double VerticalSpeedFpm;   // negative going down
        public double GroundSpeedKt;
    }

    /// <summary>A connection to one simulator. It runs on its own thread and calls Sample for every reading.</summary>
    public interface ISimLink
    {
        string Name { get; }              // "MSFS" or "X-Plane"
        bool Connected { get; }
        event Action<SimSample> Sample;
        void Start();
    }

    public enum Phase { Idle, Preflight, Airborne, Landed }

    /// <summary>
    /// Records one flight: time on the ground before take-off, time in the air, time on the ground after
    /// landing, and the vertical speed at touchdown. Nothing about the aircraft or the route is checked.
    /// Time only counts while samples arrive and the simulator is not paused; ground time before take-off
    /// and after landing counts up to 30 minutes each.
    /// </summary>
    public class FlightTracker
    {
        public const double GroundCapSec = 30 * 60;
        const double LiftoffSec = 1.5;     // off the ground this long = airborne (ignores bumps)
        const double BounceSec = 30;       // back on the ground within this long = same landing
        const double MaxGapSec = 5;        // a longer gap between samples is not counted (sim closed, link lost)

        readonly object gate = new object();
        Phase phase = Phase.Idle;
        double preSec, airSec, postSec, offGroundSec, sinceTouchdownAirSec;
        double landingFpm;
        bool hasLanding, havePrev, prevOnGround;
        double prevVs;
        DateTime prevAt;

        public Phase Phase { get { lock (gate) return phase; } }
        public bool HasLanding { get { lock (gate) return hasLanding; } }
        /// <summary>Vertical speed at touchdown in feet per minute (negative), 0 before the first landing.</summary>
        public int LandingRate { get { lock (gate) return (int)Math.Round(landingFpm); } }
        public double AirSeconds { get { lock (gate) return airSec; } }
        /// <summary>The time that is filed, in seconds.</summary>
        public double FlightSeconds { get { lock (gate) return Math.Min(preSec, GroundCapSec) + airSec + Math.Min(postSec, GroundCapSec); } }
        public int Minutes { get { return Math.Max(1, (int)Math.Round(FlightSeconds / 60.0)); } }

        public void Begin()
        {
            lock (gate)
            {
                phase = Phase.Preflight;
                preSec = airSec = postSec = offGroundSec = sinceTouchdownAirSec = landingFpm = 0;
                hasLanding = havePrev = false;
            }
        }

        public void Reset() { lock (gate) { phase = Phase.Idle; havePrev = false; } }

        public void Update(SimSample s, DateTime now)
        {
            lock (gate)
            {
                if (phase == Phase.Idle) return;
                double dt = havePrev ? (now - prevAt).TotalSeconds : 0;
                bool wasOnGround = havePrev ? prevOnGround : s.OnGround;
                double wasVs = havePrev ? prevVs : s.VerticalSpeedFpm;
                havePrev = true; prevAt = now; prevOnGround = s.OnGround; prevVs = s.VerticalSpeedFpm;
                if (dt < 0 || dt > MaxGapSec) dt = 0;
                if (s.Paused) return;

                offGroundSec = s.OnGround ? 0 : offGroundSec + dt;
                switch (phase)
                {
                    case Phase.Preflight:
                        if (offGroundSec >= LiftoffSec) { phase = Phase.Airborne; airSec += offGroundSec; sinceTouchdownAirSec = BounceSec; }
                        else if (s.OnGround) preSec += dt;
                        break;
                    case Phase.Airborne:
                        airSec += dt;
                        sinceTouchdownAirSec += dt;
                        if (s.OnGround)
                        {
                            // The reading just before the wheels touched, or this one if it is harder.
                            double vs = Math.Min(wasOnGround ? s.VerticalSpeedFpm : wasVs, s.VerticalSpeedFpm);
                            if (vs > 0) vs = 0;
                            bool bounce = hasLanding && sinceTouchdownAirSec < BounceSec;
                            landingFpm = bounce ? Math.Min(landingFpm, vs) : vs;
                            hasLanding = true;
                            if (!bounce) postSec = 0;
                            phase = Phase.Landed;
                        }
                        break;
                    case Phase.Landed:
                        if (offGroundSec >= LiftoffSec) { phase = Phase.Airborne; airSec += offGroundSec; sinceTouchdownAirSec = offGroundSec; }
                        else if (s.OnGround) postSec += dt;
                        break;
                }
            }
        }
    }
}
