import type { CallStatsInput } from "./api";

/** Anything with WebRTC stats: livekit-client's local (and remote) tracks. */
export interface StatsSource {
  getRTCStatsReport(): Promise<RTCStatsReport | undefined>;
}

type Stat = Record<string, unknown> & { id: string; type: string };

const SAMPLE_MS = 5000;

/** Nearest-rank percentile of `xs`, or null with no samples. */
function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (lost: number, total: number) =>
  total > 0 ? Math.min(100, Math.round((lost / total) * 1000) / 10) : null;

/**
 * Samples the call's WebRTC stats every 5 s while the call runs, and sums them
 * up for `POST /calls/{id}/stats` when we leave (spec §10). Loss counters are
 * cumulative, so the last sample's totals are the call's.
 */
export class StatsSampler {
  private rtts: number[] = [];
  private jitters: number[] = [];
  private loss = { inLost: 0, inReceived: 0, outLost: 0, outSent: 0 };
  private candidate: CallStatsInput["candidate"] = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly sources: () => StatsSource[];

  constructor(sources: () => StatsSource[]) {
    this.sources = sources;
  }

  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.sample(), SAMPLE_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sample(): Promise<void> {
    const reports = await Promise.all(
      this.sources().map((s) => s.getRTCStatsReport().catch(() => undefined)),
    );
    const stats = new Map<string, Stat>();
    for (const report of reports) report?.forEach((s: Stat) => stats.set(s.id, s));
    if (stats.size === 0) return;

    const all = [...stats.values()];
    const selectedId = all.find((s) => s.type === "transport")?.selectedCandidatePairId;
    const pair =
      (typeof selectedId === "string" ? stats.get(selectedId) : undefined) ??
      all.find((s) => s.type === "candidate-pair" && (s.selected === true || s.nominated === true));
    const rtt = num(pair?.currentRoundTripTime);
    if (rtt !== null) this.rtts.push(rtt * 1000);
    const local = typeof pair?.localCandidateId === "string" ? stats.get(pair.localCandidateId) : undefined;
    if (local) {
      this.candidate =
        local.candidateType === "relay" ? "relay-tls" : local.protocol === "tcp" ? "tcp" : "udp";
    }

    const loss = { inLost: 0, inReceived: 0, outLost: 0, outSent: 0 };
    for (const s of all) {
      if (s.type === "remote-inbound-rtp") {
        const jitter = num(s.jitter);
        if (jitter !== null) this.jitters.push(jitter * 1000);
        loss.outLost += num(s.packetsLost) ?? 0;
      } else if (s.type === "outbound-rtp") {
        loss.outSent += num(s.packetsSent) ?? 0;
      } else if (s.type === "inbound-rtp") {
        loss.inLost += num(s.packetsLost) ?? 0;
        loss.inReceived += num(s.packetsReceived) ?? 0;
      }
    }
    this.loss = loss;
  }

  summary(): CallStatsInput {
    const { inLost, inReceived, outLost, outSent } = this.loss;
    // The route takes 0..60 000 ms.
    const round = (v: number | null) => (v === null ? null : Math.min(60_000, Math.round(v)));
    return {
      rttMsP50: round(percentile(this.rtts, 0.5)),
      rttMsP95: round(percentile(this.rtts, 0.95)),
      jitterMsP95: round(percentile(this.jitters, 0.95)),
      lossInPct: pct(inLost, inLost + inReceived),
      // packetsLost / (packetsLost + packetsReceived), where the remote received sent - lost.
      lossOutPct: pct(outLost, outSent),
      candidate: this.candidate,
      platform: "web",
      appVersion: null,
    };
  }
}
