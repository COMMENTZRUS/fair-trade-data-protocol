import React, { useMemo, useState } from "react";

interface AntiReconstructionPageProps {
  onOpenCleanRooms: () => void;
  onOpenLivingHistory: () => void;
  onOpenDevelopers: () => void;
  onOpenOnboard: () => void;
  githubUrl: string;
}

interface AttackScenario {
  id: string;
  shortLabel: string;
  badge: string;
  title: string;
  plainSummary: string;
  naiveTitle: string;
  naiveSteps: string[];
  naiveOutcome: string;
  ftdpTitle: string;
  ftdpSteps: string[];
  ftdpOutcome: string;
  enforcement: string;
  sourceFiles: string;
}

const ATTACK_SCENARIOS: AttackScenario[] = [
  {
    id: "averaging",
    shortLabel: "1. Query Averaging",
    badge: "ATTACK VECTOR #1 · NOISE CANCELLATION",
    title: "Repeated-Query Averaging Attack",
    plainSummary:
      "If a server adds brand-new random noise every time someone asks the same question, an attacker just asks 500 times and averages the answers. Random noise cancels out, revealing the exact hidden number.",
    naiveTitle: "Naive System (Fresh Random Noise)",
    naiveSteps: [
      "Attacker hits GET /stats?topic=running-shoes 50 times in 5 seconds.",
      "Each response draws fresh noise around the true count of 100.",
      "Averaging all 50 responses shrinks the error by √50 (over 85%).",
    ],
    naiveOutcome: "True underlying count reconstructed within ±1 person.",
    ftdpTitle: "FTDP Defense (Frozen Hourly Epoch + Cross-Epoch Cap)",
    ftdpSteps: [
      "Each UTC hour creates one cached snapshot keyed by (unionId, epochId, exactTopic).",
      "Noise is seeded deterministically via HMAC-SHA256(epochNoiseSecret, context), so repeat hits inside the hour return the exact same integer.",
      "Cross-epoch rolling 7-day budget per (unionId, topic, buyerKey) stops patient hour-over-hour averaging (HTTP 429; optional 24h coarse snapshots for slow-moving topics).",
    ],
    ftdpOutcome: "0% variance reduction within an hour and capped noise-averaging across days.",
    enforcement: "Frozen 3600s epoch cache + 7-day rolling cross-epoch ρ cap (HTTP 429)",
    sourceFiles: "x402.ts · privacyMath.ts",
  },
  {
    id: "differencing",
    shortLabel: "2. 1-Row Differencing",
    badge: "ATTACK VECTOR #2 · PERTURBATION PROBE",
    title: "1-Row Differencing & Cross-Room Re-Upload",
    plainSummary:
      "An attacker runs a report on 100 customers, then removes just 1 person (or creates a second room) and runs it again. Subtracting the two totals isolates that single individual's behavior.",
    naiveTitle: "Naive System (Per-Room Counters Only)",
    naiveSteps: [
      "Partner uploads 100 hashed emails and runs an overlap report.",
      "Partner deletes 1 row (99 identical keys) and uploads again as a 'new' dataset.",
      "Because the file hash changed, per-file budgets reset to zero.",
    ],
    naiveOutcome: "Individual's conversion/topic isolated by subtracting 100 − 99.",
    ftdpTitle: "FTDP Defense (Per-Key Odometer + Delta/Padding Filter)",
    ftdpSteps: [
      "Primary lock: a server-salted per-key privacy odometer runs before every Clean Room job and tracks cumulative ε across EVERY room — even if rows are padded with dummy entries.",
      "Re-uploading overlapping keys under DP=false or past max ε is hard-blocked before execution.",
      "Secondary upload speed bump: same-partner uploads with 0.90 < Jaccard < 1.0 (when |Δ| ≤ max(5, ⌊minCohortSize / 2⌋)) or padded re-uploads (existing cohort ≥ max(20, minCohortSize), >1.5× size inflation, ≥85% and <100% retained) are rejected immediately.",
    ],
    ftdpOutcome: "Padded re-uploads, near-duplicate probes, and cross-room budget resets all fail closed.",
    enforcement: "429 individual_privacy_budget_exhausted · 403 dp_downgrade_forbidden · 409 delta_probe_rejected / padded_reupload_rejected",
    sourceFiles: "enterpriseRooms.ts · agenticStore.ts",
  },
  {
    id: "float-side-channel",
    shortLabel: "3. Float Side-Channel",
    badge: "ATTACK VECTOR #3 · MIRONOV (2012)",
    title: "Floating-Point Noise Side-Channel",
    plainSummary:
      "Textbook differential privacy formulas use standard decimals (IEEE-754 floats) and Math.log(). On real computers, tiny rounding gaps make certain decimal outputs impossible — leaking exact private values to cryptographers.",
    naiveTitle: "Naive System (IEEE-754 Math.log Laplace)",
    naiveSteps: [
      "Server draws a 53-bit float u and computes -b · sign(u) · Math.log(1 - 2|u|).",
      "Finite floating-point spacing skips specific real numbers unevenly.",
      "Inspecting the least-significant bits exposes the un-noised value (Mironov 2012).",
    ],
    naiveOutcome: "Mathematical DP guarantee broken by hardware rounding artifacts.",
    ftdpTitle: "FTDP Defense (Exact BigInt Discrete Gaussian)",
    ftdpSteps: [
      "Implements Canonne–Kamath–Steinke (2020) Algorithm 3 over pure integers.",
      "Uses exact rational BigInt Bernoulli(exp(-num/den)) + Discrete Laplace proposals.",
      "Zero IEEE-754 Math.log() calls in the sampling loop; variance scaled for zCDP (δ = 1e-6).",
    ],
    ftdpOutcome: "Bit-exact integer noise immune to floating-point reconstruction attacks.",
    enforcement: "zCDP Discrete Gaussian · zero-float sampling loop",
    sourceFiles: "privacyMath.ts · enterpriseRooms.ts",
  },
  {
    id: "small-buckets",
    shortLabel: "4. Tiny Buckets & Slugs",
    badge: "ATTACK VECTOR #4 · COMPLEMENTARY LEAK",
    title: "Small-Bucket Subtraction & Substring Probing",
    plainSummary:
      "Hiding a single rare group isn't enough if the total is still exact: total minus the visible groups equals the hidden group. And loose text filters let attackers probe rare prefixes one character at a time.",
    naiveTitle: "Naive System (Substring Filters + Raw Totals)",
    naiveSteps: [
      "Attacker passes ?topic=onco or regex metacharacters to match rare cohorts.",
      "System hides 1 group with < 20 people, yet prints the exact global total.",
      "Subtracting the visible rows from the total reveals the hidden group's exact count.",
    ],
    naiveOutcome: "Rare cohort exposed via arithmetic subtraction or prefix fishing.",
    ftdpTitle: "FTDP Defense (Canonical Slugs + Complementary Suppression)",
    ftdpSteps: [
      "Topic filters must match ^[a-z0-9][a-z0-9_-]{0,63}$ exactly — zero substring matching.",
      "Buckets with < 20 distinct users on public pools (up to k ≥ 100 HIPAA-DeID) are suppressed.",
      "If exactly 1 bucket is hidden, the next-smallest bucket is also hidden; totals sum post-noise outputs.",
    ],
    ftdpOutcome: "Neither rare buckets nor prefix probes can be subtracted out.",
    enforcement: "HTTP 400 invalid_topic_filter · k ≥ 20 + complementary suppression",
    sourceFiles: "x402.ts · server.ts · enterpriseRooms.ts",
  },
  {
    id: "flooding",
    shortLabel: "5. Outlier Flooding",
    badge: "ATTACK VECTOR #5 · SENSITIVITY SPIKE",
    title: "Single-User Flooding & Outlier Amplification",
    plainSummary:
      "If one enthusiastic reader triggers 500 events on a niche topic, that single person dominates the chart and creates a massive statistical spike — revealing both their presence and overwhelming the privacy noise calibrated for 1 person.",
    naiveTitle: "Naive System (Uncapped Event Counts)",
    naiveSteps: [
      "One visitor generates 100+ page views or high-value ratings in one epoch.",
      "DP noise was calibrated assuming sensitivity = 1, not 100.",
      "The resulting spike visibly betrays the outlier's activity.",
    ],
    naiveOutcome: "Outlier record overwhelms DP noise calibration.",
    ftdpTitle: "FTDP Defense (Strict Contribution Clamping)",
    ftdpSteps: [
      "Public Unions (x402) clamp each uidHash to ≤ 3 events per epoch (sensitivity matched).",
      "Private Unions clamp ≤ 3 events per (uidHash, topic); /v1/compute/jobs clamps ≤ 1.",
      "Living History clamps ≤ 3 per topic and ≤ 12 total signals per 15-minute batch.",
    ],
    ftdpOutcome: "Bounded sensitivity guarantees noise mathematically masks every user.",
    enforcement: "Per-user event caps + clipped sums (revenue/dwell/scores)",
    sourceFiles: "x402.ts · server.ts · enterpriseRooms.ts · edgePrivacy.js",
  },
  {
    id: "linkage",
    shortLabel: "6. Browser Linkage",
    badge: "ATTACK VECTOR #6 · LONG-TERM TRACKING",
    title: "Cross-Batch Browser Linkage Over Time",
    plainSummary:
      "Even when a browser sends zero emails, URLs, or IPs, attaching one permanent random ID across months lets a server stitch together a timeline of topic habits and narrow down who owns that browser.",
    naiveTitle: "Naive System (Static Anonymous ID + Raw Topics)",
    naiveSteps: [
      "Extension attaches the same node_abc123... ID to every batch forever.",
      "Every exact topic visit is reported unmodified to the ingestion API.",
      "Over 30 days, rare topic combinations form a unique behavioral fingerprint.",
    ],
    naiveOutcome: "Cross-session behavioral profile linked to one persistent ID.",
    ftdpTitle: "FTDP Defense (Edge LDP k-RR + 6h Rotating ID)",
    ftdpSteps: [
      "Exact k-ary Randomized Response (k-RR, default ε = 3.0) flips topics locally before upload.",
      "Outbound nodeId rotates every 6 hours via SHA-256(localSeed + epochBucket).",
      "Local seed never leaves your device; toggleable in Settings (on by default in v3.13.0).",
    ],
    ftdpOutcome: "Plausible deniability on every topic and unlinkable 6-hour windows.",
    enforcement: "privacyMode: \"edge-ldp-krr\" · 6h ephemeral node_<24 hex>",
    sourceFiles: "edgePrivacy.js · background.js · passport.ts",
  },
];

const DEFENSE_MATRIX = [
  {
    vector: "Repeated-query averaging",
    naive: "Fresh random noise cancels out as N grows",
    control: "Frozen 1-hour epoch cache + HMAC-SHA256 DRBG + 7-day rolling cross-epoch ρ cap per (unionId, topic, buyerKey)",
    enforcement: "x402.ts · privacyMath.ts · 429 cross_epoch_privacy_budget_exhausted",
  },
  {
    vector: "1-row differencing & re-upload",
    naive: "Deleting 1 row (or padding dummy rows) resets per-file privacy budget",
    control: "Primary: Cross-room salted per-key privacy odometer (catches padded re-uploads). Secondary: Same-partner Jaccard delta blocker (0.90 < J < 1.0, |Δ| ≤ max(5, ⌊minCohortSize/2⌋)) & padded-reupload filter (existing ≥ max(20, minCohortSize), >1.5× size, 85%–<100% retained).",
    enforcement: "429 individual_privacy_budget_exhausted · 409 delta_probe_rejected / padded_reupload_rejected",
  },
  {
    vector: "DP → non-DP downgrade",
    naive: "Re-querying same users without noise in a new room",
    control: "Sticky dpRequired flag on every salted keyHash & dataset root",
    enforcement: "403 dp_downgrade_forbidden",
  },
  {
    vector: "Floating-point rounding leaks",
    naive: "IEEE-754 Math.log() skips bit patterns (Mironov 2012)",
    control: "CKS20 exact BigInt Discrete Gaussian (zero Math.log in sampling loop)",
    enforcement: "privacyMath.ts (mechanism: discrete-gaussian-zcdp)",
  },
  {
    vector: "Rare bucket subtraction",
    naive: "Exact global total minus visible buckets reveals hidden row",
    control: "k ≥ 20 public pools (up to 100 HIPAA-DeID) + complementary suppression + noisy totals",
    enforcement: "x402.ts · server.ts · enterpriseRooms.ts",
  },
  {
    vector: "Substring / regex prefix fishing",
    naive: "?topic=a matches rare prefixes silently",
    control: "Exact canonical slug match only (^[a-z0-9][a-z0-9_-]{0,63}$)",
    enforcement: "400 invalid_topic_filter",
  },
  {
    vector: "Compute-to-Data budget drain",
    naive: "Unlimited aggregate jobs against same deployment",
    control: "Hourly per-deployment zCDP ρ ledger (max equivalent ε = 3.0/hr)",
    enforcement: "429 compute_privacy_budget_exhausted",
  },
  {
    vector: "Subregion cohort isolation",
    naive: "Filtering ?region=US-CA exposes a tiny state or city bucket",
    control: "Coarse country/state/timezone regex (no ZIPs/GPS/IPs) + k ≥ 20 auto-rollup (subregion → parent country → GLOBAL)",
    enforcement: "privacyMath.ts · x402.ts · retargeting.ts · 400 invalid_region_filter",
  },
  {
    vector: "Cross-batch browser linkage",
    naive: "Permanent node ID + exact topics form long-term profile",
    control: "Edge LDP k-RR randomized response + 6h rotating SHA-256 node ID",
    enforcement: "edgePrivacy.js · Living History v3.13.0",
  },
];

const TRUE_COHORT_COUNT = 100;
const KRR_TOPIC_UNIVERSE = 24;
const DEMO_SENSITIVITY = 3;

function epsilonToRho(eps: number, delta = 1e-6): number {
  const logInvD = Math.log(1 / delta);
  const s = Math.sqrt(logInvD + eps) - Math.sqrt(logInvD);
  return Math.max(1e-9, s * s);
}

function sampleStandardNormal(): number {
  // Demo visualization only (real server uses exact BigInt CKS20 Discrete Gaussian)
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

interface AveragingDemoResult {
  naiveSamples: number[];
  naiveRunningMean: number[];
  ftdpValue: number;
  naiveFinalAvg: number;
  sigma: number;
}

function runAveragingSimulation(epsilon: number): AveragingDemoResult {
  const rho = epsilonToRho(epsilon, 1e-6);
  const rhoPerStat = rho / 8;
  const sigma = Math.sqrt((DEMO_SENSITIVITY * DEMO_SENSITIVITY) / (2 * rhoPerStat));
  const naiveSamples: number[] = [];
  const naiveRunningMean: number[] = [];
  let sum = 0;
  for (let i = 0; i < 50; i++) {
    const sample = Math.max(0, Math.round(TRUE_COHORT_COUNT + sampleStandardNormal() * sigma));
    naiveSamples.push(sample);
    sum += sample;
    naiveRunningMean.push(sum / (i + 1));
  }
  const ftdpValue = Math.max(0, Math.round(TRUE_COHORT_COUNT + sampleStandardNormal() * sigma));
  return {
    naiveSamples,
    naiveRunningMean,
    ftdpValue,
    naiveFinalAvg: naiveRunningMean[naiveRunningMean.length - 1],
    sigma,
  };
}

export function AntiReconstructionPage({
  onOpenCleanRooms,
  onOpenLivingHistory,
  onOpenDevelopers,
  onOpenOnboard,
  githubUrl,
}: AntiReconstructionPageProps) {
  const [selectedAttackId, setSelectedAttackId] = useState<string>(ATTACK_SCENARIOS[0].id);
  const [demoEpsilon, setDemoEpsilon] = useState<number>(3.0);
  const [demoRun, setDemoRun] = useState<AveragingDemoResult>(() => runAveragingSimulation(3.0));
  const [runCount, setRunCount] = useState<number>(1);

  const activeScenario =
    ATTACK_SCENARIOS.find((s) => s.id === selectedAttackId) || ATTACK_SCENARIOS[0];

  const krrKeepProb = useMemo(() => {
    const eEps = Math.exp(demoEpsilon);
    return (eEps / (eEps + KRR_TOPIC_UNIVERSE - 1)) * 100;
  }, [demoEpsilon]);

  function handleRunDemo(nextEps = demoEpsilon) {
    setDemoEpsilon(nextEps);
    setDemoRun(runAveragingSimulation(nextEps));
    setRunCount((c) => c + 1);
  }

  function scrollToSimulator() {
    document.getElementById("attack-simulator")?.scrollIntoView({ behavior: "smooth" });
  }

  // SVG polyline geometry for 50-query running mean comparison
  const svgW = 540;
  const svgH = 180;
  const padX = 36;
  const padY = 20;
  const plotW = svgW - padX * 2;
  const plotH = svgH - padY * 2;
  const minVal = Math.min(
    TRUE_COHORT_COUNT - 20,
    demoRun.ftdpValue - 8,
    ...demoRun.naiveRunningMean
  );
  const maxVal = Math.max(
    TRUE_COHORT_COUNT + 20,
    demoRun.ftdpValue + 8,
    ...demoRun.naiveRunningMean
  );
  const span = Math.max(10, maxVal - minVal);
  const toX = (idx: number) => padX + (idx / 49) * plotW;
  const toY = (val: number) => padY + plotH - ((val - minVal) / span) * plotH;

  const naiveLinePoints = demoRun.naiveRunningMean
    .map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`)
    .join(" ");
  const ftdpY = toY(demoRun.ftdpValue).toFixed(1);
  const trueY = toY(TRUE_COHORT_COUNT).toFixed(1);
  const naiveError = Math.abs(demoRun.naiveFinalAvg - TRUE_COHORT_COUNT);
  const ftdpError = Math.abs(demoRun.ftdpValue - TRUE_COHORT_COUNT);

  return (
    <main>
      {/* ==================== 1. DARK HERO ==================== */}
      <section className="v2-band v2-band-dark" style={{ paddingTop: 56, paddingBottom: 56 }}>
        <div className="v2-container">
          <div style={{ maxWidth: 820, marginBottom: 28 }}>
            <span className="v2-eyebrow gold">
              DATA ATTACKS &amp; PRIVACY DEFENSE · FTDP v3.13.0
            </span>
            <h1
              style={{
                fontFamily: "var(--ftd-font-display)",
                fontSize: "clamp(2rem, 4.2vw, 3.1rem)",
                lineHeight: 1.12,
                color: "#ffffff",
                margin: "12px 0 16px",
              }}
            >
              Data Attacks — And How FTDP Stops Them
            </h1>
            <p style={{ fontSize: "1.06rem", lineHeight: 1.65, color: "rgba(235, 245, 250, 0.86)", marginBottom: 14 }}>
              Removing names, emails, and IP addresses is only half the job. Clever attackers can still
              piece together private facts by subtracting overlapping summaries, averaging repeated
              queries, or exploiting computer rounding quirks. FTDP stacks <strong>six layers of
              exact mathematical defense</strong> across the browser extension, Data Unions,
              Compute-to-Data, and Enterprise Data Clean Rooms.
            </p>
            <p style={{ fontSize: "0.86rem", lineHeight: 1.55, color: "rgba(186, 224, 232, 0.88)", marginBottom: 22, padding: "10px 14px", borderRadius: 10, background: "rgba(15, 23, 42, 0.5)", border: "1px solid rgba(142, 224, 214, 0.24)" }}>
              <strong style={{ color: "#8ee0d6" }}>Current Trust Model (Guarded Beta):</strong>{" "}
              Noise, suppression, <code>k ≥ 20</code> floors, and ρ-ledger caps are{" "}
              <strong>enforced today server-side in open-source MIT code</strong> (<code>ftdp-node</code>)
              alongside live BLS12-381 Groth16 epoch proofs. Proving those privacy guardrails directly
              inside the RISC Zero zkVM is scheduled on our next-milestone roadmap.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button type="button" className="v2-btn v2-btn-gold v2-btn-lg" onClick={scrollToSimulator}>
                Try the Attack Simulator ↓
              </button>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-lg" onClick={onOpenCleanRooms}>
                Open Data Clean Rooms →
              </button>
              <button type="button" className="v2-btn v2-btn-glass v2-btn-lg" onClick={onOpenLivingHistory}>
                Living History v3.13.0 →
              </button>
            </div>
          </div>

          <div className="v2-grid-4">
            {[
              {
                label: "Noise Mechanism",
                value: "Discrete Gaussian",
                sub: "Exact BigInt CKS20 (zCDP, δ = 1e-6) — zero Math.log rounding leaks",
                accent: "#6ee7b7",
              },
              {
                label: "Cross-Room Tracking",
                value: "Per-Key Odometer",
                sub: "Salted cumulative ε enforced across every Clean Room & re-upload",
                accent: "#fde68a",
              },
              {
                label: "Averaging Defense",
                value: "Frozen 1h Epochs",
                sub: "HMAC-SHA256 deterministic noise returns identical results inside each hour",
                accent: "#8ee0d6",
              },
              {
                label: "Browser Shield",
                value: "Edge LDP + 6h ID",
                sub: "Local k-RR randomized response & rotating ephemeral node IDs",
                accent: "#93c5fd",
              },
            ].map((kpi) => (
              <div key={kpi.label} className="v2-card-dark" style={{ padding: 18 }}>
                <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "rgba(226, 238, 245, 0.72)", marginBottom: 6 }}>
                  {kpi.label}
                </div>
                <div style={{ fontSize: "1.28rem", fontWeight: 800, color: kpi.accent, marginBottom: 6 }}>
                  {kpi.value}
                </div>
                <div style={{ fontSize: "0.8rem", color: "rgba(226, 238, 245, 0.8)", lineHeight: 1.45 }}>
                  {kpi.sub}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== 2. PLAIN-ENGLISH EXPLAINER ==================== */}
      <section className="v2-band">
        <div className="v2-container">
          <div style={{ maxWidth: 780, marginBottom: 24 }}>
            <span className="v2-eyebrow">Plain-English Primer</span>
            <h2 className="v2-section-h2">What Is a Reconstruction Attack?</h2>
            <p style={{ fontSize: "1rem", color: "var(--v2-slate)", lineHeight: 1.62 }}>
              Even when a dataset shares <strong>zero names and zero emails</strong>, basic arithmetic
              can unmask one person&apos;s secret if you let someone compare two slightly different
              summaries. Think of the classic classroom salary trick:
            </p>
          </div>

          <div className="v2-grid-3" style={{ marginBottom: 20 }}>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Summary A · Whole Room</span>
              <div style={{ fontSize: "1.9rem", fontWeight: 800, color: "var(--v2-navy)", margin: "6px 0" }}>
                10 × $100k = $1,000,000
              </div>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                A report shows the average salary of all 10 people in a room is <strong>$100,000</strong>.
                Looks completely anonymous.
              </p>
            </div>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>Summary B · 1 Person Steps Out</span>
              <div style={{ fontSize: "1.9rem", fontWeight: 800, color: "var(--v2-navy)", margin: "6px 0" }}>
                9 × $90k = $810,000
              </div>
              <p style={{ fontSize: "0.88rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                One person leaves (or a 1-row-smaller cohort is uploaded). The remaining 9 average{" "}
                <strong>$90,000</strong>. Still no names printed!
              </p>
            </div>
            <div className="v2-card" style={{ padding: 22, borderColor: "rgba(220, 38, 38, 0.35)", background: "#fff8f8" }}>
              <span className="v2-pill" style={{ background: "rgba(220, 38, 38, 0.1)", color: "#b91c1c", borderColor: "rgba(220, 38, 38, 0.3)", marginBottom: 10 }}>
                Subtraction Leak · Exposed
              </span>
              <div style={{ fontSize: "1.9rem", fontWeight: 800, color: "#b91c1c", margin: "6px 0" }}>
                $1,000k − $810k = $190k
              </div>
              <p style={{ fontSize: "0.88rem", color: "#7f1d1d", lineHeight: 1.55, margin: 0 }}>
                Without seeing a single row or name, simple subtraction proves the missing person
                earns <strong>$190,000</strong>. That is a reconstruction attack.
              </p>
            </div>
          </div>

          <div className="v2-card" style={{ padding: 18, background: "var(--v2-sand)" }}>
            <strong style={{ color: "var(--v2-navy)" }}>Why FTDP treats this seriously:</strong>{" "}
            <span style={{ color: "var(--v2-slate)", fontSize: "0.92rem", lineHeight: 1.55 }}>
              The same math can be applied to web audiences, Clean Room partner overlaps, and AI query
              APIs — unless the protocol enforces frozen snapshots, exact discrete noise, minimum
              cohort sizes, complementary suppression, and individual privacy budgets together.
            </span>
          </div>
        </div>
      </section>

      {/* ==================== 3. INTERACTIVE ATTACK SIMULATOR ==================== */}
      <section id="attack-simulator" className="v2-band v2-band-dark">
        <div className="v2-container">
          <div style={{ maxWidth: 820, marginBottom: 22 }}>
            <span className="v2-eyebrow gold">Interactive Lab · 6 Real-World Threats</span>
            <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 8 }}>
              Attack vs. FTDP Defense Simulator
            </h2>
            <p style={{ fontSize: "0.96rem", color: "rgba(226, 238, 245, 0.84)", lineHeight: 1.6, margin: 0 }}>
              Pick any known reconstruction attack to compare a naive &ldquo;anonymized&rdquo; API against
              FTDP&apos;s production guardrails — then run the live 50-query averaging experiment below.
            </p>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 }}>
            {ATTACK_SCENARIOS.map((s) => {
              const active = s.id === activeScenario.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedAttackId(s.id)}
                  className={`v2-btn v2-btn-sm ${active ? "v2-btn-gold" : "v2-btn-glass"}`}
                  style={{ fontWeight: active ? 700 : 500 }}
                >
                  {s.shortLabel}
                </button>
              );
            })}
          </div>

          <div className="v2-card-dark" style={{ padding: 24, marginBottom: 26 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
              <span className="v2-pill dark-live">{activeScenario.badge}</span>
              <code style={{ fontSize: "0.78rem", color: "#8ee0d6" }}>{activeScenario.sourceFiles}</code>
            </div>
            <h3 style={{ fontSize: "1.35rem", color: "#ffffff", margin: "4px 0 8px" }}>
              {activeScenario.title}
            </h3>
            <p style={{ fontSize: "0.94rem", color: "rgba(226, 238, 245, 0.85)", lineHeight: 1.6, marginBottom: 18 }}>
              {activeScenario.plainSummary}
            </p>

            <div className="v2-grid-2" style={{ gap: 16 }}>
              <div
                style={{
                  padding: 18,
                  borderRadius: 12,
                  border: "1px solid rgba(248, 113, 113, 0.4)",
                  background: "rgba(127, 29, 29, 0.25)",
                }}
              >
                <div style={{ fontWeight: 700, color: "#fca5a5", marginBottom: 10, fontSize: "0.95rem" }}>
                  ✗ {activeScenario.naiveTitle}
                </div>
                <ol style={{ margin: "0 0 12px 18px", padding: 0, color: "rgba(254, 226, 226, 0.9)", fontSize: "0.86rem", lineHeight: 1.6 }}>
                  {activeScenario.naiveSteps.map((step) => (
                    <li key={step} style={{ marginBottom: 6 }}>{step}</li>
                  ))}
                </ol>
                <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "#fecaca", paddingTop: 8, borderTop: "1px solid rgba(248, 113, 113, 0.25)" }}>
                  Result: {activeScenario.naiveOutcome}
                </div>
              </div>

              <div
                style={{
                  padding: 18,
                  borderRadius: 12,
                  border: "1px solid rgba(110, 231, 183, 0.4)",
                  background: "rgba(6, 78, 59, 0.28)",
                }}
              >
                <div style={{ fontWeight: 700, color: "#6ee7b7", marginBottom: 10, fontSize: "0.95rem" }}>
                  ✓ {activeScenario.ftdpTitle}
                </div>
                <ol style={{ margin: "0 0 12px 18px", padding: 0, color: "rgba(209, 250, 229, 0.92)", fontSize: "0.86rem", lineHeight: 1.6 }}>
                  {activeScenario.ftdpSteps.map((step) => (
                    <li key={step} style={{ marginBottom: 6 }}>{step}</li>
                  ))}
                </ol>
                <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "#a7f3d0", paddingTop: 8, borderTop: "1px solid rgba(110, 231, 183, 0.25)" }}>
                  Result: {activeScenario.ftdpOutcome}
                </div>
              </div>
            </div>

            <div style={{ marginTop: 14, fontSize: "0.8rem", color: "#fde68a" }}>
              <strong>Live Enforcement:</strong> {activeScenario.enforcement}
            </div>
          </div>

          {/* Live 50-Query Averaging Mini-Demo */}
          <div className="v2-card-dark" style={{ padding: 24 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 14, marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: "0 0 4px", fontSize: "1.18rem", color: "#ffffff" }}>
                  Live 50-Query Averaging Attack Demo
                </h3>
                <div style={{ fontSize: "0.84rem", color: "rgba(226, 238, 245, 0.78)" }}>
                  Simulates an attacker querying the same topic (true hidden count = <strong>{TRUE_COHORT_COUNT}</strong>)
                  50 times inside one hour. Adjust <strong>ε</strong> to compare fresh noise vs. FTDP&apos;s frozen epoch.
                </div>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
                <label style={{ fontSize: "0.82rem", color: "#fde68a", display: "flex", alignItems: "center", gap: 8 }}>
                  <span>Privacy ε = <strong>{demoEpsilon.toFixed(1)}</strong></span>
                  <input
                    type="range"
                    min={0.5}
                    max={3.0}
                    step={0.1}
                    value={demoEpsilon}
                    aria-label="Differential privacy epsilon"
                    onChange={(e) => handleRunDemo(Number(e.target.value))}
                    style={{ accentColor: "#e49c30" }}
                  />
                </label>
                <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => handleRunDemo(demoEpsilon)}>
                  Run 50 Repeated Queries (#{runCount})
                </button>
              </div>
            </div>

            <div className="v2-grid-2" style={{ gap: 18, alignItems: "center" }}>
              <div style={{ background: "rgba(15, 23, 42, 0.65)", borderRadius: 12, padding: 12, border: "1px solid rgba(148, 163, 184, 0.22)" }}>
                <svg
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  role="img"
                  aria-label="Running average of 50 repeated queries comparing naive fresh noise to FTDP frozen epoch"
                  style={{ width: "100%", height: "auto", display: "block" }}
                >
                  {/* True count dashed line */}
                  <line x1={padX} y1={trueY} x2={svgW - padX} y2={trueY} stroke="rgba(226, 232, 240, 0.45)" strokeDasharray="5 5" strokeWidth="1.4" />
                  <text x={svgW - padX} y={Number(trueY) - 6} textAnchor="end" fill="#cbd5e1" fontSize="10">
                    True count = {TRUE_COHORT_COUNT}
                  </text>

                  {/* FTDP frozen epoch flat line */}
                  <line x1={padX} y1={ftdpY} x2={svgW - padX} y2={ftdpY} stroke="#34d399" strokeWidth="3" />
                  <text x={padX + 4} y={Number(ftdpY) - 7} fill="#6ee7b7" fontSize="10" fontWeight="700">
                    FTDP frozen epoch = {demoRun.ftdpValue} (all 50 identical)
                  </text>

                  {/* Naive running average converging to true count */}
                  <polyline fill="none" stroke="#f87171" strokeWidth="2.5" points={naiveLinePoints} />

                  {/* Axes */}
                  <line x1={padX} y1={padY} x2={padX} y2={svgH - padY} stroke="rgba(148, 163, 184, 0.4)" strokeWidth="1" />
                  <line x1={padX} y1={svgH - padY} x2={svgW - padX} y2={svgH - padY} stroke="rgba(148, 163, 184, 0.4)" strokeWidth="1" />
                  <text x={padX} y={svgH - 4} fill="#94a3b8" fontSize="10">Query #1</text>
                  <text x={svgW - padX} y={svgH - 4} textAnchor="end" fill="#94a3b8" fontSize="10">Query #50</text>
                  <text x={padX - 6} y={padY + 4} textAnchor="end" fill="#94a3b8" fontSize="9">{Math.round(maxVal)}</text>
                  <text x={padX - 6} y={svgH - padY} textAnchor="end" fill="#94a3b8" fontSize="9">{Math.round(minVal)}</text>
                </svg>
                <div style={{ fontSize: "0.72rem", color: "#94a3b8", marginTop: 6 }}>
                  Browser simulation using Gaussian approximation (σ ≈ {demoRun.sigma.toFixed(1)}, sensitivity = {DEMO_SENSITIVITY}; demo splits budget as ρ / 8 for illustration).
                  Defaults to <strong>ε = 3.0</strong> to match Living History v3.13.0 Edge LDP (~46.6% true / ~53.4% randomized at K=24); slide lower to preview stronger server-side DP budgets.
                </div>
              </div>

              <div style={{ display: "grid", gap: 10 }}>
                <div style={{ padding: 14, borderRadius: 10, background: "rgba(127, 29, 29, 0.25)", border: "1px solid rgba(248, 113, 113, 0.35)" }}>
                  <div style={{ fontSize: "0.74rem", color: "#fca5a5", textTransform: "uppercase" }}>Naive Fresh-Noise Running Mean (#50)</div>
                  <div style={{ fontSize: "1.45rem", fontWeight: 800, color: "#fecaca" }}>
                    {demoRun.naiveFinalAvg.toFixed(1)} <span style={{ fontSize: "0.82rem", fontWeight: 500 }}>(error {naiveError.toFixed(1)})</span>
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "rgba(254, 226, 226, 0.8)" }}>
                    Noise shrank by <strong>85.9%</strong> (1 − 1/√50) after 50 repeats.
                  </div>
                </div>
                <div style={{ padding: 14, borderRadius: 10, background: "rgba(6, 78, 59, 0.28)", border: "1px solid rgba(110, 231, 183, 0.38)" }}>
                  <div style={{ fontSize: "0.74rem", color: "#6ee7b7", textTransform: "uppercase" }}>FTDP Frozen Hourly Epoch (All 50 Queries)</div>
                  <div style={{ fontSize: "1.45rem", fontWeight: 800, color: "#a7f3d0" }}>
                    {demoRun.ftdpValue}.0 <span style={{ fontSize: "0.82rem", fontWeight: 500 }}>(error {ftdpError.toFixed(1)})</span>
                  </div>
                  <div style={{ fontSize: "0.78rem", color: "rgba(209, 250, 229, 0.82)" }}>
                    <strong>0% variance reduction</strong> — every repeat returns the identical noisy integer.
                  </div>
                </div>
                <div style={{ padding: 14, borderRadius: 10, background: "rgba(30, 58, 138, 0.3)", border: "1px solid rgba(147, 197, 253, 0.35)" }}>
                  <div style={{ fontSize: "0.74rem", color: "#93c5fd", textTransform: "uppercase" }}>Edge LDP (k-RR) Plausible Deniability · K = {KRR_TOPIC_UNIVERSE}</div>
                  <div style={{ fontSize: "1.2rem", fontWeight: 800, color: "#dbeafe" }}>
                    {krrKeepProb.toFixed(1)}% kept · {(100 - krrKeepProb).toFixed(1)}% randomized
                  </div>
                  <div style={{ fontSize: "0.77rem", color: "rgba(219, 234, 254, 0.8)" }}>
                    <code>e^ε / (e^ε + K − 1)</code> at ε = {demoEpsilon.toFixed(1)} — even the server cannot prove a single topic visit was real.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 4. DEFENSE-IN-DEPTH ACROSS 4 SURFACES ==================== */}
      <section className="v2-band">
        <div className="v2-container">
          <div style={{ maxWidth: 760, marginBottom: 24 }}>
            <span className="v2-eyebrow">Defense-in-Depth Architecture</span>
            <h2 className="v2-section-h2">Protected at Every Layer of the Protocol</h2>
            <p style={{ fontSize: "0.96rem", color: "var(--v2-slate)", lineHeight: 1.6 }}>
              No single trick stops every attack. FTDP applies anti-reconstruction controls at the edge,
              at ingestion, inside public and private Data Unions, and inside multi-party Clean Rooms.
            </p>
          </div>

          <div className="v2-grid-2" style={{ gap: 18 }}>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 10 }}>Surface 1 · Browser Edge</span>
              <h3 style={{ margin: "4px 0 8px", color: "var(--v2-navy)" }}>Living History v3.13.0 Extension</h3>
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--v2-slate)", fontSize: "0.88rem", lineHeight: 1.65 }}>
                <li>Local-only Privacy Firewall strips URLs, queries, banking, medical, and login pages.</li>
                <li>Clamps outbound rollup batches to <strong>≤ 3 per topic</strong> and <strong>≤ 12 total</strong>.</li>
                <li>Applies exact <strong>k-RR randomized response</strong> (default ε = 3.0) before upload.</li>
                <li>Rotates outbound <code>node_&lt;24 hex&gt;</code> IDs every <strong>6 hours</strong> via local SHA-256 seed and keeps <code>regionCohorts</code> coarse (locale/timezone only, zero IP/GPS/ZIPs).</li>
              </ul>
            </div>

            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill live" style={{ marginBottom: 10 }}>Surface 2 · Public Pools</span>
              <h3 style={{ margin: "4px 0 8px", color: "var(--v2-navy)" }}>Public Data Unions (x402, MCP &amp; Chat)</h3>
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--v2-slate)", fontSize: "0.88rem", lineHeight: 1.65 }}>
                <li>Strict canonical slug filter rejects regex/substring probes (<code>400 invalid_topic_filter</code>).</li>
                <li>Contribution cap of <strong>≤ 3 events per uidHash per epoch</strong> limits outlier spikes.</li>
                <li>Hourly frozen snapshot cache with deterministic HMAC-seeded <strong>Discrete Gaussian (zCDP)</strong> noise.</li>
                <li><strong>k ≥ 20</strong> bucket suppression with complementary suppression &amp; quantized hourly timestamps.</li>
                <li>Rolling <strong>7-day cross-epoch ρ cap</strong> per (union, topic, buyer) returns <code>429</code> after 6 distinct hours.</li>
              </ul>
            </div>

            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill gold" style={{ marginBottom: 10 }}>Surface 3 · Controlled Compute</span>
              <h3 style={{ margin: "4px 0 8px", color: "var(--v2-navy)" }}>Private Unions &amp; Compute-to-Data</h3>
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--v2-slate)", fontSize: "0.88rem", lineHeight: 1.65 }}>
                <li>Private Unions clamp <strong>≤ 3 events per (uidHash, topic)</strong>, enforce topic floor <code>k ≥ 20</code> (<code>MIN_PRIVATE_UNION_TOPIC_K = 20</code> in <code>enterpriseRooms.ts</code>, or <code>k ≥ 100</code> for <code>HIPAA-DeID</code>), and apply deterministic zCDP noise.</li>
                <li><code>/v1/compute/jobs</code> enforces <strong>k ≥ 20</strong>, 1 record per (uidHash, topic), and clipped scores [0, 5].</li>
                <li>Hourly per-deployment <strong>ρ privacy budget</strong> returns <code>429 compute_privacy_budget_exhausted</code>.</li>
                <li>Strict anti-reconstruction is auto-enabled in production &amp; for external EIP-191 buyers.</li>
              </ul>
            </div>

            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill" style={{ marginBottom: 10 }}>Surface 4 · Enterprise PSI</span>
              <h3 style={{ margin: "4px 0 8px", color: "var(--v2-navy)" }}>Enterprise Data Clean Rooms</h3>
              <ul style={{ margin: 0, paddingLeft: 18, color: "var(--v2-slate)", fontSize: "0.88rem", lineHeight: 1.65 }}>
                <li>Auto-generates a shared <strong>256-bit room hashing salt</strong> (<code>ftdp_salt_...</code>) for partners.</li>
                <li><strong>Primary:</strong> Cross-room <strong>salted per-key privacy odometer</strong> blocks padded re-uploads, budget resets &amp; DP downgrades before any job runs.</li>
                <li><strong>Secondary:</strong> Same-partner upload filter rejects near-duplicates (<code>0.90 &lt; Jaccard &lt; 1.0</code> with <code>|Δ| ≤ max(5, ⌊minCohortSize/2⌋)</code>, <code>409 delta_probe_rejected</code>) and padded inflations (existing <code>≥ max(20, minCohortSize)</code>, <code>&gt;1.5×</code> size, <code>85%–&lt;100%</code> retained, <code>409 padded_reupload_rejected</code>).</li>
                <li>Audit logs record exact mechanism (<code>discrete-gaussian-zcdp</code>), <code>δ</code>, and <code>ρ</code> spent.</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 5. THREAT-TO-CONTROL MATRIX ==================== */}
      <section className="v2-band" style={{ background: "var(--v2-sand)" }}>
        <div className="v2-container">
          <div style={{ maxWidth: 760, marginBottom: 20 }}>
            <span className="v2-eyebrow">Audit Reference</span>
            <h2 className="v2-section-h2">Threat-to-Control Reference Matrix</h2>
          </div>
          <div className="v2-card" style={{ padding: 0, overflowX: "auto" }}>
            <table className="v2-table" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  <th>Attack Vector</th>
                  <th>Naive Failure Mode</th>
                  <th>FTDP Control</th>
                  <th>Enforcement / Source</th>
                </tr>
              </thead>
              <tbody>
                {DEFENSE_MATRIX.map((row) => (
                  <tr key={row.vector}>
                    <td style={{ fontWeight: 700, color: "var(--v2-navy)" }}>{row.vector}</td>
                    <td style={{ color: "var(--v2-slate)" }}>{row.naive}</td>
                    <td>{row.control}</td>
                    <td><code style={{ fontSize: "0.78rem" }}>{row.enforcement}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* ==================== 6. OPEN-SOURCE VERIFICATION CTA ==================== */}
      <section className="v2-band v2-band-dark" style={{ paddingTop: 50, paddingBottom: 56 }}>
        <div
          style={{
            maxWidth: 760,
            margin: "0 auto 24px",
            padding: "14px 18px",
            borderRadius: 12,
            background: "rgba(15, 23, 42, 0.72)",
            border: "1px solid rgba(142, 224, 214, 0.28)",
            fontSize: "0.86rem",
            lineHeight: 1.55,
            color: "rgba(226, 238, 245, 0.88)",
          }}
        >
          <strong style={{ color: "#8ee0d6" }}>Enforcement Model:</strong>{" "}
          Today, CKS20 noise, epoch caching, 7-day cross-epoch caps, <code>k ≥ 20</code> suppression,
          and salted per-key odometers are enforced server-side in open-source MIT code (
          <code>privacyMath.ts</code>, <code>x402.ts</code>, <code>enterpriseRooms.ts</code>) and
          tested on every commit. Cryptographic attestation of these privacy guardrails inside the
          RISC Zero zkVM (proving noise, suppression, and ρ ledger updates alongside payout splits)
          is on the next-milestone roadmap.
        </div>

        <div className="v2-container" style={{ textAlign: "center", maxWidth: 760 }}>
          <span className="v2-eyebrow gold">MIT Open Source · Independently Auditable</span>
          <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 10 }}>
            Don&apos;t Take Our Word for It — Verify the Math
          </h2>
          <p style={{ fontSize: "0.96rem", color: "rgba(226, 238, 245, 0.84)", lineHeight: 1.62, marginBottom: 24 }}>
            Every anti-reconstruction primitive, exact BigInt sampler, privacy odometer, and Edge LDP
            test lives openly in our MIT repository — verified on every push by{" "}
            <code>anti-reconstruction.test.ts</code> and <code>firewall.test.mjs</code>.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 10 }}>
            <button type="button" className="v2-btn v2-btn-gold" onClick={onOpenCleanRooms}>
              Open Data Clean Rooms
            </button>
            <button type="button" className="v2-btn v2-btn-primary" onClick={onOpenLivingHistory}>
              Living History v3.13.0
            </button>
            <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenDevelopers}>
              Developer Docs
            </button>
            <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenOnboard}>
              Connect Your Website
            </button>
            <a className="v2-btn v2-btn-outline" style={{ color: "#e2eef5", borderColor: "rgba(226, 238, 245, 0.35)" }} href={githubUrl} target="_blank" rel="noopener noreferrer">
              Inspect on GitHub ↗
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
