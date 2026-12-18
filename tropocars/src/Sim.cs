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
        public double Lat, Lon;           // degrees; 0, 0 until the simulator has a flight loaded
        public double AltFt;              // above sea level
        public double HeadingDeg;         // true
        public bool ParkingBrake;         // set
        public bool EnginesRunning;       // at least one engine is running
        public bool HasPosition { get { return (Lat != 0 || Lon != 0) && Math.Abs(Lat) <= 90 && Math.Abs(Lon) <= 180; } }
    }

    public static class Geo
    {
        /// <summary>A flight is filed within this many nautical miles of its destination, or as a diversion.</summary>
        public const double ArrivalNm = 5;

        /// <summary>Great-circle distance in nautical miles.</summary>
        public static double DistNm(double lat1, double lon1, double lat2, double lon2)
        {
            double r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
            double h = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) + Math.Cos(lat1 * r) * Math.Cos(lat2 * r) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
            return 2 * 3440.065 * Math.Asin(Math.Min(1, Math.Sqrt(h)));
        }
    }

    /// <summary>A connection to one simulator. It runs on its own thread and calls Sample for every reading.</summary>
    public interface ISimLink
    {
        string Name { get; }              // "MSFS" or "X-Plane"
        bool Connected { get; }
        event Action<SimSample> Sample;
        void Start();
    }

    /// <summary>Gate: Start Flight was pressed, the clock has not started. Preflight: from pushback to take-off.</summary>
    public enum Phase { Idle, Gate, Preflight, Airborne, Landed }

    /// <summary>
    /// Records one flight: the block time, the vertical speed at touchdown, and where the aircraft is now.
    /// Nothing about the aircraft is checked.
    /// The clock starts when the parking brake is released (pushback) and stops when every engine is shut
    /// down after landing. Time only counts while samples arrive and the simulator is not paused.
    /// Standing still (under 10 kt) for 45 minutes before take-off stops the clock until the pilot answers
    /// (ConfirmPresence) or the aircraft moves. Ground time after landing counts up to 30 minutes.
    /// </summary>
    public class FlightTracker
    {
        public const double GroundCapSec = 30 * 60;
        public const double IdleAskSec = 45 * 60;   // this long without moving before take-off: ask "still there?"
        public const double MovingKt = 10;          // at or above this ground speed the aircraft is moving
        const double RollKt = 3;           // moving without the brake ever being seen set: the clock starts
        const double EnginesOffSec = 2;    // all engines off this long = shut down (ignores a single odd reading)
        const double LiftoffSec = 1.5;     // off the ground this long = airborne (ignores bumps)
        const double BounceSec = 30;       // back on the ground within this long = same landing
        const double MaxGapSec = 5;        // a longer gap between samples is not counted (sim closed, link lost)

        readonly object gate = new object();
        Phase phase = Phase.Idle;
        double preSec, airSec, postSec, offGroundSec, sinceTouchdownAirSec, idleSec, enginesOffSec;
        double landingFpm;
        bool hasLanding, havePrev, prevOnGround, brakeSeenSet, enginesSeen, stopped, asking;
        double prevVs;
        DateTime prevAt;
        SimSample last;

        public Phase Phase { get { lock (gate) return phase; } }
        public bool HasLanding { get { lock (gate) return hasLanding; } }
        /// <summary>Vertical speed at touchdown in feet per minute (negative), 0 before the first landing.</summary>
        public int LandingRate { get { lock (gate) return (int)Math.Round(landingFpm); } }
        public double AirSeconds { get { lock (gate) return airSec; } }
        /// <summary>The latest reading that had a position (HasPosition is false until there is one).</summary>
        public SimSample Last { get { lock (gate) return last; } }
        /// <summary>After landing: every engine is shut down and the clock has stopped.</summary>
        public bool Stopped { get { lock (gate) return stopped; } }
        /// <summary>An engine was seen running during this flight. If none ever is, the clock runs until End Flight.</summary>
        public bool EnginesSeen { get { lock (gate) return enginesSeen; } }
        /// <summary>Before take-off: the aircraft has not moved for 45 minutes; the clock waits for ConfirmPresence.</summary>
        public bool AwaitingPresence { get { lock (gate) return asking; } }
        /// <summary>The time that is filed, in seconds.</summary>
        public double FlightSeconds { get { lock (gate) return preSec + airSec + Math.Min(postSec, GroundCapSec); } }
        public int Minutes { get { return Math.Max(1, (int)Math.Round(FlightSeconds / 60.0)); } }

        public void Begin()
        {
            lock (gate)
            {
                phase = Phase.Gate;
                preSec = airSec = postSec = offGroundSec = sinceTouchdownAirSec = idleSec = enginesOffSec = landingFpm = 0;
                hasLanding = havePrev = brakeSeenSet = enginesSeen = stopped = asking = false;
                last = new SimSample();
            }
        }

        public void Reset() { lock (gate) { phase = Phase.Idle; havePrev = false; asking = false; } }

        /// <summary>The pilot answered "still there": the clock goes on and the 45 minutes start again.</summary>
        public void ConfirmPresence() { lock (gate) { asking = false; idleSec = 0; } }

        public void Update(SimSample s, DateTime now)
        {
            lock (gate)
            {
                if (phase == Phase.Idle) return;
                if (s.HasPosition) last = s;
                double dt = havePrev ? (now - prevAt).TotalSeconds : 0;
                bool wasOnGround = havePrev ? prevOnGround : s.OnGround;
                double wasVs = havePrev ? prevVs : s.VerticalSpeedFpm;
                havePrev = true; prevAt = now; prevOnGround = s.OnGround; prevVs = s.VerticalSpeedFpm;
                if (dt < 0 || dt > MaxGapSec) dt = 0;
                if (s.Paused) return;

                if (s.EnginesRunning) enginesSeen = true;
                offGroundSec = s.OnGround ? 0 : offGroundSec + dt;
                switch (phase)
                {
                    case Phase.Gate:
                        // The clock starts when the parking brake comes off. If it was never set, when the aircraft rolls.
                        if (offGroundSec >= LiftoffSec) { phase = Phase.Airborne; airSec += offGroundSec; sinceTouchdownAirSec = BounceSec; }
                        else if (s.ParkingBrake) brakeSeenSet = true;
                        else if (brakeSeenSet || s.GroundSpeedKt >= RollKt) { phase = Phase.Preflight; idleSec = 0; }
                        break;
                    case Phase.Preflight:
                        if (offGroundSec >= LiftoffSec) { phase = Phase.Airborne; airSec += offGroundSec; sinceTouchdownAirSec = BounceSec; asking = false; }
                        else if (s.OnGround)
                        {
                            if (s.GroundSpeedKt >= MovingKt) { idleSec = 0; asking = false; }
                            else if (!asking)
                            {
                                idleSec += dt;
                                if (idleSec >= IdleAskSec) asking = true;
                            }
                            if (!asking) preSec += dt;
                        }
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
                            stopped = false; enginesOffSec = 0;
                            phase = Phase.Landed;
                        }
                        break;
                    case Phase.Landed:
                        if (offGroundSec >= LiftoffSec) { phase = Phase.Airborne; airSec += offGroundSec; sinceTouchdownAirSec = offGroundSec; stopped = false; }
                        else if (s.OnGround && !stopped)
                        {
                            postSec += dt;
                            enginesOffSec = s.EnginesRunning ? 0 : enginesOffSec + dt;
                            if (enginesSeen && enginesOffSec >= EnginesOffSec) { stopped = true; postSec -= enginesOffSec; }
                        }
                        break;
                }
            }
        }
    }
}
