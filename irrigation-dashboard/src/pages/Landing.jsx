import { useEffect, useRef, useState } from "react";
import "./Landing.css";

// Public landing page: brand over photos. Renders outside LoginGate (see
// main.jsx), so it must not touch the API or Supabase.
//
// The hero is the sticky-stage scroll choreography from the earlier cinematic
// dashboard hero (commit 3e48aac): a slow crossfade between farm photos while
// the kicker/title/tagline lift and fade as you scroll. Here the page scrolls
// on the window, not on <main>.

const HERO_IMAGES = [
  "/images/hero-harvest.jpg",
  "/images/hero-sunset.jpg",
  "/images/hero-pivot.jpg",
  "/images/hero-solar.jpg",
];
const SLIDESHOW_INTERVAL_MS = 6500;

// Each claim is something the system actually does (docs/PROJECT-OBJECTIVES.md).
const FEATURES = [
  {
    eyebrow: "Automatic irrigation",
    title: "Waters only the bed that needs it.",
    body: "Each bed has its own soil-moisture probe and its own crop thresholds. When a bed drops below its trigger, the node opens that bed's valve, runs the pump until the bed is back in range, and stops. The decision is made on the node, so it survives a Wi-Fi outage.",
    image: "/images/hero-pivot.jpg",
  },
  {
    eyebrow: "Crop health",
    title: "Sees the crop, not just the soil.",
    body: "A bed camera photographs the crop and an AI check reads the frame: health status, likely condition and what to do about it. Photograph a plant yourself and get the same diagnosis.",
    image: "/images/plant-bg.jpg",
  },
  {
    eyebrow: "Solar power",
    title: "Runs on the sun.",
    body: "Solar first, battery behind it, with automatic source switching. The dashboard shows the active source, battery level and what it suggests next.",
    image: "/images/hero-solartracker.jpg",
  },
  {
    eyebrow: "Anywhere access",
    title: "Reachable from anywhere.",
    body: "Check the farm from the web dashboard or the Android app, trigger a cycle by hand, and ask Goho AI about the live state of your beds, irrigation and energy.",
    image: "/images/hero-harvest.jpg",
  },
];

// Attract-loop auto-scroll, for the exhibition screen: the page drifts down on
// its own, holds at the bottom, glides back to the top, holds, and repeats.
// Any real input (wheel, touch, key, click) hands control to the visitor; the
// loop resumes from wherever they left it once they've been idle a while.
const AUTOSCROLL_PX_PER_SEC = 70;
const AUTOSCROLL_START_DELAY_MS = 2500;
const AUTOSCROLL_HOLD_MS = 3500;
const AUTOSCROLL_RETURN_MS = 2200;
const AUTOSCROLL_IDLE_RESUME_MS = 8000;

const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const smoothstep = (e0, e1, v) => {
  const x = clamp((v - e0) / (e1 - e0));
  return x * x * (3 - 2 * x);
};

export default function Landing() {
  const heroRef = useRef(null);
  const worldRef = useRef(null);
  const [activeImage, setActiveImage] = useState(0);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduce.matches) return undefined;
    const id = setInterval(() => setActiveImage((i) => (i + 1) % HERO_IMAGES.length), SLIDESHOW_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;

    // phase: "wait" (hold, then go `next`) | "down" (drift) | "up" (glide to top)
    let phase = "wait";
    let next = "down";
    let phaseStart = performance.now() + AUTOSCROLL_START_DELAY_MS - AUTOSCROLL_HOLD_MS;
    let pos = window.scrollY; // float: scrollTo rounds, so keep sub-pixel progress here
    let upFrom = 0;
    let pausedUntil = 0;
    let last = performance.now();
    let raf = null;

    const maxScroll = () => document.documentElement.scrollHeight - window.innerHeight;
    const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

    function frame(now) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(now - last, 100) / 1000;
      last = now;

      if (now < pausedUntil) return;
      if (pausedUntil) {
        // Visitor went idle: pick up from where they left the page.
        pausedUntil = 0;
        pos = window.scrollY;
        phase = "wait";
        next = pos >= maxScroll() - 2 ? "up" : "down";
        phaseStart = now;
        return;
      }

      if (phase === "wait") {
        if (now - phaseStart >= AUTOSCROLL_HOLD_MS) {
          phase = next;
          phaseStart = now;
          upFrom = window.scrollY;
        }
      } else if (phase === "down") {
        pos = Math.min(pos + AUTOSCROLL_PX_PER_SEC * dt, maxScroll());
        window.scrollTo(0, pos);
        if (pos >= maxScroll() - 0.5) {
          phase = "wait";
          next = "up";
          phaseStart = now;
        }
      } else if (phase === "up") {
        const t = Math.min((now - phaseStart) / AUTOSCROLL_RETURN_MS, 1);
        pos = upFrom * (1 - easeInOut(t));
        window.scrollTo(0, pos);
        if (t >= 1) {
          phase = "wait";
          next = "down";
          phaseStart = now;
        }
      }
    }

    const takeOver = () => {
      pausedUntil = performance.now() + AUTOSCROLL_IDLE_RESUME_MS;
    };
    const inputs = ["wheel", "touchstart", "keydown", "mousedown"];
    inputs.forEach((e) => window.addEventListener(e, takeOver, { passive: true }));
    raf = requestAnimationFrame(frame);

    return () => {
      inputs.forEach((e) => window.removeEventListener(e, takeOver));
      cancelAnimationFrame(raf);
    };
  }, []);

  useEffect(() => {
    const hero = heroRef.current;
    const world = worldRef.current;
    if (!hero || !world) return undefined;
    let raf = null;

    function update() {
      raf = null;
      const rect = hero.getBoundingClientRect();
      const scrolled = clamp(-rect.top, 0, hero.offsetHeight - window.innerHeight);
      const exit = smoothstep(60, 620, scrolled);
      world.style.setProperty("--kicker-y", `${exit * -40}px`);
      world.style.setProperty("--kicker-opacity", 1 - exit * 1.4);
      world.style.setProperty("--title-y", `${exit * -140}px`);
      world.style.setProperty("--title-scale", 1 - exit * 0.08);
      world.style.setProperty("--title-opacity", 1 - exit);
      world.style.setProperty("--tagline-y", `${exit * -100}px`);
      world.style.setProperty("--tagline-opacity", 1 - exit * 1.2);
      world.style.setProperty("--shade-alpha", 0.12 + exit * 0.28);
    }
    const tick = () => {
      setScrolled(window.scrollY > 80);
      if (raf == null) raf = requestAnimationFrame(update);
    };

    window.addEventListener("scroll", tick, { passive: true });
    window.addEventListener("resize", tick);
    update();
    return () => {
      window.removeEventListener("scroll", tick);
      window.removeEventListener("resize", tick);
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className="landing">
      <header className={`landing-nav ${scrolled ? "scrolled" : ""}`}>
        <span className="landing-wordmark">Agri-Intelligence</span>
        <a className="landing-btn landing-btn-sm" href="#/">
          Open dashboard
        </a>
      </header>

      <section ref={heroRef} className="landing-hero" aria-label="Welcome to Agri-Intelligence">
        <div className="landing-stage">
          <div ref={worldRef} className="landing-world">
            <div className="landing-scene" aria-hidden="true" />
            <div className="landing-photos" aria-hidden="true">
              {HERO_IMAGES.map((src, i) => (
                <img key={src} src={src} alt="" className="landing-photo" style={{ opacity: i === activeImage ? 1 : 0 }} />
              ))}
            </div>
            <div className="landing-overlay" aria-hidden="true" />
            <div className="landing-shade" aria-hidden="true" />

            <div className="landing-copy">
              <span className="landing-kicker">Smart Irrigation · Norton, Zimbabwe · 2026</span>
              <h1 className="landing-title">Agri-Intelligence</h1>
              <p className="landing-tagline">Smart energy-driven irrigation for agricultural value chains.</p>
              <a className="landing-btn" href="#/">
                Open dashboard
              </a>
            </div>
            <span className="landing-scrollcue" aria-hidden="true">
              Scroll
            </span>
          </div>
        </div>
      </section>

      <main className="landing-body">
        {FEATURES.map((f, i) => (
          <section key={f.eyebrow} className={`landing-feature ${i % 2 ? "flip" : ""}`}>
            <div className="landing-feature-text">
              <span className="landing-eyebrow">{f.eyebrow}</span>
              <h2>{f.title}</h2>
              <p>{f.body}</p>
            </div>
            <img className="landing-feature-img" src={f.image} alt="" loading="lazy" />
          </section>
        ))}

        <section className="landing-cta">
          <h2>See your farm.</h2>
          <a className="landing-btn" href="#/">
            Open dashboard
          </a>
        </section>
      </main>

      <footer className="landing-foot">Agri-Intelligence 2026 · Norton, Zimbabwe</footer>
    </div>
  );
}
