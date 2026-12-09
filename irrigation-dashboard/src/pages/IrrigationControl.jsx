import { useState, useEffect, useRef, useCallback } from "react";
import {
  Droplets, Play, Info, MoreVertical, ChevronRight, Calendar, Clock, Loader2,
} from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, ResponsiveContainer } from "recharts";
import ProgressBar from "../components/dashboard/ProgressBar";
import { bedTargets } from "../lib/cropTargets";
import { apiFetch } from "../lib/apiClient";

// API calls go through the shared client (base URL + bearer token).

// Must match ESP32_HARDWARE_BED_ID in backend/main.py — Bed 1 is the only bed
// with a real ESP32 behind it right now.
const HARDWARE_BED_ID = 1;

// Client-side moisture ramp for the SIMULATED beds (2 and 3), which have no
// probe: it gives their cards smooth feedback while a cycle runs. Bed 1 is
// excluded — it has a real probe, so its number is measured by the node and
// arrives via the backend poll. Painting a made-up ramp over a real reading
// would be worse than showing nothing.
//
// Starting and stopping always goes through the backend first. For Bed 1 that
// fires the physical pump; for the other beds the backend just flips its own
// mock state, the same way the mobile app's manual controls do.
//
// The ramp runs at a fixed cosmetic pace (a few seconds) unrelated to the real
// requested duration, which is why Bed 1 never used it to decide when to stop:
// its backend "stop" is scheduled against the real duration instead. That
// stop only syncs bookkeeping — the ESP32 has already halted the pump on its
// own timer by then.
const SIM_TICK_MS = 450;          // how often the moisture reading updates
const SIM_STEP_PCT = 1.4;         // average % gained per tick
const SIM_TARGET_GAIN = 24;       // total % the bed climbs once triggered

// Roughly how long that cosmetic ramp takes end to end. The simulated beds
// finish in seconds rather than running the requested duration, so their cycle
// bar is scaled to the ramp — otherwise it would crawl to 0.4% of a 30 minute
// cycle and then freeze, which reads as broken rather than as finished.
const SIM_CYCLE_SEC = (SIM_TARGET_GAIN / SIM_STEP_PCT) * (SIM_TICK_MS / 1000);

const STATE_LABEL = { optimal: "Optimal", "needs-water": "Needs Water", critical: "Critical" };

const stateStyles = {
  critical: { badgeText: "text-[var(--color-danger)]", bar: "bg-red-500" },
  "needs-water": { badgeText: "text-[var(--color-warn)]", bar: "bg-amber-500" },
  optimal: { badgeText: "text-brand", bar: "bg-brand" },
};

function DeltaTag({ value, goodDirection = "down" }) {
  const isDown = value < 0;
  const isGood = goodDirection === "down" ? isDown : !isDown;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[10px] font-semibold ${isGood ? "text-brand" : "text-[var(--color-danger)]"}`}>
      {value < 0 ? "−" : "+"}{Math.abs(value)}% vs yesterday
    </span>
  );
}

function formatCountdown(sec) {
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

// How often the manual cycle bar redraws. Fine enough to look continuous
// without re-rendering the card constantly.
const CYCLE_TICK_MS = 500;

/**
 * Progress of a MANUAL watering cycle, as a fraction of its requested duration.
 *
 * It deliberately does NOT read bed.remainingSec straight through. The backend
 * writes that field exactly twice — the full duration when a cycle starts, and
 * zero when it stops — and relies on Bed 1's ESP32 to count it down in between.
 * So whenever no node is reachable (and always, for the simulated beds) the
 * value is frozen at its starting number and a bar driven off it sits at 0%
 * for the whole cycle.
 *
 * Instead the bar runs on a local clock anchored at the moment the cycle began,
 * and re-anchors itself whenever the reported countdown actually *moves* — which
 * only happens when a real node is reporting. That gives a smooth bar between
 * the 3s polls, and keeps it honest against the hardware when hardware is there.
 *
 * When the cycle ends the clock is pinned at the instant it stopped, so the bar
 * freezes where it got to instead of resetting or drifting on to 100%.
 */
function useCycleProgress(bed, running, totalSecOverride) {
  const totalSec = Math.max(1, totalSecOverride ?? (bed.durationMin || 1) * 60);
  const reported = bed.remainingSec;

  // The anchor is only ever written inside effects; render reads `progress`
  // state alone, so the component stays pure.
  const anchorRef = useRef(null); // { start: epoch ms, seen, stopped }
  const [progress, setProgress] = useState(null);

  const sample = useCallback((done) => {
    const a = anchorRef.current;
    if (!a) return;
    const elapsed = (Date.now() - a.start) / 1000;
    const remaining = Math.max(0, Math.min(totalSec, totalSec - elapsed));
    setProgress({
      pct: ((totalSec - remaining) / totalSec) * 100,
      remainingSec: Math.round(remaining),
      done,
    });
  }, [totalSec]);

  useEffect(() => {
    if (running) {
      const a = anchorRef.current;
      if (a == null || a.stopped) {
        // New cycle. If the backend already reports a partial countdown, start
        // from there so a refresh mid-cycle picks up where it should.
        const elapsed = reported > 0 && reported < totalSec ? totalSec - reported : 0;
        anchorRef.current = { start: Date.now() - elapsed * 1000, seen: reported, stopped: false };
      } else if (reported !== a.seen && reported > 0) {
        // The countdown moved, so a real node is driving it — re-anchor to it.
        anchorRef.current = {
          start: Date.now() - (totalSec - reported) * 1000,
          seen: reported,
          stopped: false,
        };
      }
      sample(false);
    } else if (anchorRef.current && !anchorRef.current.stopped) {
      anchorRef.current.stopped = true;
      sample(true); // pin the bar at the instant irrigation stopped
    }
  }, [running, reported, totalSec, sample]);

  // Tick only while running: when irrigation stops, so does the bar.
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => sample(false), CYCLE_TICK_MS);
    return () => clearInterval(id);
  }, [running, sample]);

  return progress;
}

function useAutomaticCycleProgress(bed, running, vwc, optimalMin) {
  const [cycle, setCycle] = useState({
    started: false,
    active: false,
    pct: 0,
    startVwc: null,
    lastVwc: null,
  });

  if (bed.cycleType === "auto" && running) {
    const startVwc = cycle.active
      ? cycle.startVwc
      : Math.min(vwc, bed.vwcTrigger ?? vwc);
    const range = optimalMin - startVwc;
    const pct = range <= 0
      ? (vwc >= optimalMin ? 100 : 0)
      : Math.max(0, Math.min(100, ((vwc - startVwc) / range) * 100));
    if (!cycle.active || cycle.lastVwc !== vwc || cycle.pct !== pct) {
      setCycle({ started: true, active: true, startVwc, lastVwc: vwc, pct });
    }
  } else if (cycle.active) {
    setCycle({
      ...cycle,
      active: false,
      pct: vwc >= optimalMin ? 100 : cycle.pct,
    });
  }

  return cycle;
}

function CycleProgress({ bed, running, totalSecOverride }) {
  const cycle = useCycleProgress(bed, running, totalSecOverride);
  const automaticCycle = useAutomaticCycleProgress(
    bed,
    running,
    bed.vwc,
    bed.vwcOptimalMin,
  );

  if (bed.cycleType === "auto" || automaticCycle.started) {
    return (
      <div className="mt-3">
        <div className="mb-1 flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--color-ink)]">
            {automaticCycle.active
              ? "Automatic irrigation"
              : bed.vwc >= bed.vwcOptimalMin
                ? "Optimal moisture reached"
                : "Automatic cycle stopped"}
          </span>
          <span className="tabular-nums text-[var(--color-muted)]">
            {Math.round(automaticCycle.pct)}% · {Math.round(bed.vwc)}% / {bed.vwcOptimalMin}% moisture
          </span>
        </div>
        <ProgressBar
          percent={automaticCycle.pct}
          color={automaticCycle.active ? "bg-sky-500" : "bg-brand"}
        />
        {bed.remainingSec > 0 && automaticCycle.active && (
          <p className="mt-1 text-[10px] text-[var(--color-muted)]">
            Safety stop in {formatCountdown(bed.remainingSec)}
          </p>
        )}
      </div>
    );
  }
  if (!cycle) return null;

  return (
    <div className="mt-3">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-[var(--color-ink)]">Watering cycle</span>
        <span className="tabular-nums text-[var(--color-muted)]">
          {cycle.done
            ? `stopped at ${Math.round(cycle.pct)}%`
            : `${Math.round(cycle.pct)}% · ${formatCountdown(cycle.remainingSec)} left`}
        </span>
      </div>
      <ProgressBar percent={cycle.pct} color={cycle.done ? "bg-slate-400" : "bg-sky-500"} />
    </div>
  );
}

function stateForVwc(vwc, t) {
  if (vwc < t.vwcTrigger) return "critical";
  if (vwc < t.vwcOptimalMin) return "needs-water";
  return "optimal";
}

export default function IrrigationControl({ beds = [], systemInfo, irrigationOverview, onChanged }) {
  const [mode, setMode] = useState("automatic");
  // Per-bed live simulation: { [bedId]: { vwc, state, running } }
  const [sim, setSim] = useState({});
  // bedIds with an in-flight start request — disables the button so a slow
  // network/hardware round trip can't be double-tapped.
  const [pending, setPending] = useState({});
  const [triggerError, setTriggerError] = useState(null);
  const timersRef = useRef({});
  const hardwareStopTimerRef = useRef(null);

  // Clear any running intervals/timeouts when the page unmounts.
  useEffect(() => () => {
    Object.values(timersRef.current).forEach(clearInterval);
    clearTimeout(hardwareStopTimerRef.current);
  }, []);

  async function handleTrigger(bedId) {
    const bed = beds.find((b) => b.id === bedId);
    if (!bed) return;

    const durationMin = bed.durationMin || 30;

    setTriggerError(null);
    setPending((prev) => ({ ...prev, [bedId]: true }));
    try {
      await apiFetch(`/api/irrigation/start/${bedId}`, {
        method: "POST",
        body: JSON.stringify({ durationMin }),
      });
    } catch (err) {
      setTriggerError(`${bed.name}: ${err.message}`);
      setPending((prev) => ({ ...prev, [bedId]: false }));
      return;
    }
    setPending((prev) => ({ ...prev, [bedId]: false }));
    // Pull the new state straight away instead of waiting for the next poll,
    // so the card flips to "irrigating" and the countdown starts immediately.
    onChanged?.();

    if (bedId === HARDWARE_BED_ID) {
      // Real hardware runs its own full timed cycle and stops itself — only
      // sync the backend's bookkeeping once that's actually done, not when
      // the fast cosmetic ramp below finishes.
      clearTimeout(hardwareStopTimerRef.current);
      hardwareStopTimerRef.current = setTimeout(() => {
        apiFetch(`/api/irrigation/stop/${bedId}`, { method: "POST" }).catch(() => {});
      }, durationMin * 60 * 1000);

      // Nothing to simulate: this bed's moisture is measured, not invented.
      // The card picks up the real reading on the next dashboard poll.
      return;
    }

    const t = bedTargets(bed, systemInfo);
    const start = sim[bedId]?.vwc ?? bed.vwc;
    // Aim for the middle of this crop's optimal band, but always at least a
    // meaningful bump above where the bed started.
    const bandMid = (t.vwcOptimalMin + t.vwcOptimalMax) / 2;
    const target = Math.min(100, Math.max(start + SIM_TARGET_GAIN, bandMid));

    clearInterval(timersRef.current[bedId]);
    setSim((prev) => ({
      ...prev,
      [bedId]: { vwc: start, state: stateForVwc(start, t), running: true },
    }));

    timersRef.current[bedId] = setInterval(() => {
      setSim((prev) => {
        const cur = prev[bedId]?.vwc ?? start;
        const step = SIM_STEP_PCT * (0.6 + Math.random() * 0.8); // slight jitter
        const next = Math.min(target, cur + step);
        const done = next >= target - 0.05;
        if (done) {
          clearInterval(timersRef.current[bedId]);
          delete timersRef.current[bedId];
          // For simulated beds, this ramp finishing IS the cycle ending —
          // tell the backend now so it applies its moisture bump. Bed 1's
          // stop is handled separately above, timed to the real duration.
          if (bedId !== HARDWARE_BED_ID) {
            apiFetch(`/api/irrigation/stop/${bedId}`, { method: "POST" }).catch(() => {});
          }
        }
        return {
          ...prev,
          [bedId]: { vwc: next, state: stateForVwc(next, t), running: !done },
        };
      });
    }, SIM_TICK_MS);
  }

  const overviewTiles = irrigationOverview && [
    { label: "Today's Water Use", value: `${irrigationOverview.todayWaterUseL.toLocaleString()} L`, delta: irrigationOverview.todayWaterUseDeltaPct, goodDirection: "down" },
    { label: "Irrigation Events", value: irrigationOverview.irrigationEventsCount, delta: irrigationOverview.irrigationEventsDeltaPct, goodDirection: "up" },
    { label: "Total Irrigation Time", value: irrigationOverview.totalIrrigationTimeLabel, delta: irrigationOverview.totalIrrigationTimeDeltaPct, goodDirection: "down" },
    { label: "Efficiency Score", value: `${irrigationOverview.efficiencyScorePct}%`, delta: irrigationOverview.efficiencyScoreDeltaPct, goodDirection: "up" },
  ];

  const chartData = irrigationOverview?.waterUseSeries.hours.map((h, i) => ({
    hour: h,
    today: irrigationOverview.waterUseSeries.today[i],
    yesterday: irrigationOverview.waterUseSeries.yesterday[i],
  }));

  return (
    <div className="space-y-3">
      <div className="bg-surface rounded-2xl border border-[var(--color-border)] shadow-sm p-4 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-bold text-[var(--color-ink)]">SYSTEM MODE</h2>
          <Info size={13} className="text-[var(--color-muted)]" />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setMode("automatic")}
            className={`px-5 py-2.5 rounded-full text-sm font-bold transition-colors ${
              mode === "automatic" ? "bg-brand text-[var(--color-brand-ink)]" : "bg-[var(--color-surface-2)] text-[var(--color-muted)]"
            }`}
          >
            Automatic
          </button>
          <button
            onClick={() => setMode("manual")}
            className={`px-5 py-2.5 rounded-full text-sm font-bold border transition-colors ${
              mode === "manual" ? "bg-ink text-white border-ink" : "bg-[var(--color-surface)] text-[var(--color-muted)] border-[var(--color-border)]"
            }`}
          >
            Manual
          </button>
        </div>
      </div>

      {triggerError && (
        <div className="bg-[var(--color-danger-bg)] border border-red-200 text-[var(--color-danger)] text-xs font-medium rounded-xl px-4 py-3">
          Could not start irrigation — {triggerError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {beds.map((bed) => {
          // Bed 1 has a real probe now, so its moisture comes from the backend
          // (which polls the node) and must never be overpainted by the
          // cosmetic ramp — that ramp exists only for the simulated beds.
          const live = bed.id === HARDWARE_BED_ID ? null : sim[bed.id];
          const vwc = live?.vwc ?? bed.vwc;
          const state = live?.state ?? bed.state;
          const running = live ? !!live.running : !!bed.irrigating;
          const t = bedTargets(bed, systemInfo);
          const s = stateStyles[state] || stateStyles.optimal;
          return (
            <div key={bed.id} className="bg-surface rounded-2xl border border-[var(--color-border)] shadow-sm p-4 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-lg font-bold text-[var(--color-ink)] whitespace-nowrap">
                  {bed.name}{t.crop ? `: ${t.crop}` : ""}
                </h3>
                <div className="flex items-center gap-1">
                  <span className={`text-sm font-bold whitespace-nowrap ${s.badgeText}`}>
                    {STATE_LABEL[state] || STATE_LABEL.optimal}
                  </span>
                  <button className="w-7 h-7 flex items-center justify-center rounded-lg text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] transition-colors">
                    <MoreVertical size={15} />
                  </button>
                </div>
              </div>

              <p className="text-3xl font-bold text-[var(--color-ink)] tabular-nums mb-1">{Math.round(vwc)}%</p>
              <p className="text-xs text-[var(--color-muted)] mb-2">
                Soil Moisture{running && <span className="text-brand font-semibold"> · irrigating…</span>}
              </p>

              <ProgressBar percent={vwc} color={s.bar} />
              {/* Stays mounted after the cycle ends so the bar freezes where it
                  stopped, rather than vanishing. It renders nothing until a
                  cycle has actually been started on this bed. */}
              <CycleProgress
                bed={bed}
                running={running}
                totalSecOverride={bed.id === HARDWARE_BED_ID ? undefined : SIM_CYCLE_SEC}
              />

              <div className="flex items-center gap-1 text-xs text-[var(--color-muted)] mt-2 mb-4">
                <ChevronRight size={12} />
                <span>
                  {t.crop ? `${t.crop} target: ` : "Target range: "}
                  {t.vwcOptimalMin}% - {t.vwcOptimalMax}%
                  <span className="text-[var(--color-muted)]"> · trigger &lt; {t.vwcTrigger}%</span>
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 mb-4 pt-3 border-t border-[var(--color-border)]">
                <div>
                  <div className="flex items-center gap-1 text-[10px] text-[var(--color-muted)] mb-1"><Calendar size={11} /> Last Irrigation</div>
                  <p className="text-xs font-semibold text-[var(--color-ink)] min-h-[2rem] leading-4">{bed.lastIrrigation}</p>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[10px] text-[var(--color-muted)] mb-1"><Clock size={11} /> Duration</div>
                  <p className="text-xs font-semibold text-[var(--color-ink)] min-h-[2rem] leading-4">{bed.durationMin} min</p>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[10px] text-[var(--color-muted)] mb-1"><Droplets size={11} /> Water Used</div>
                  <p className="text-xs font-semibold text-[var(--color-ink)] min-h-[2rem] leading-4">{bed.waterUsedL.toLocaleString()} L</p>
                </div>
              </div>

              <button
                onClick={() => handleTrigger(bed.id)}
                disabled={mode === "automatic" || running || !!pending[bed.id]}
                className={`mt-auto w-full flex items-center justify-center gap-2 text-sm font-bold rounded-xl py-3 transition-colors ${
                  mode === "automatic" || running || pending[bed.id]
                    ? "bg-[var(--color-surface-2)] text-[var(--color-muted)] cursor-not-allowed"
                    : "bg-brand text-[var(--color-brand-ink)] hover:bg-brand-strong"
                }`}
              >
                {pending[bed.id] ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    Starting…
                  </>
                ) : running ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    {/* The live countdown is on the cycle bar below, which runs
                        on its own clock. bed.remainingSec is only ticked down by
                        a reachable ESP32, so repeating it here would show a
                        frozen "29:59 left" beside a bar that is clearly moving. */}
                    {bed.id === HARDWARE_BED_ID
                      ? "Irrigating…"
                      : `Irrigating… ${Math.round(vwc)}%`}
                  </>
                ) : (
                  <>
                    <Play size={15} />
                    Trigger Irrigation Now
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>

      <div className="bg-surface rounded-2xl border border-[var(--color-border)] shadow-sm p-4 flex flex-col">
        <h3 className="text-xs font-bold text-[var(--color-ink)] mb-3 shrink-0">IRRIGATION OVERVIEW</h3>

        {overviewTiles && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 shrink-0">
            {overviewTiles.map((t) => (
              <div key={t.label} className="bg-[var(--color-surface-2)] rounded-xl p-3">
                <p className="text-lg font-bold text-[var(--color-ink)] leading-none">{t.value}</p>
                <p className="text-[11px] text-[var(--color-muted)] mt-1">{t.label}</p>
                <div className="mt-1"><DeltaTag value={t.delta} goodDirection={t.goodDirection} /></div>
              </div>
            ))}
          </div>
        )}

        {chartData && (
          <div className="relative flex-1 min-h-[220px]">
            <div className="absolute inset-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(0,0,0,0.06)" />
                  <XAxis dataKey="hour" tickLine={false} axisLine={false} tick={{ fill: "#6b7280", fontSize: 10 }} />
                  <YAxis tickLine={false} axisLine={false} tick={{ fill: "#6b7280", fontSize: 10 }} tickFormatter={(v) => `${v / 1000}K`} />
                  <Line type="monotone" dataKey="today" stroke="#3b82f6" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="yesterday" stroke="#93c5fd" strokeWidth={2} strokeDasharray="5 4" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
