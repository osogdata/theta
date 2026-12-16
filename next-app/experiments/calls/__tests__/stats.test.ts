import { describe, it, expect } from "vitest";
import { StatsSampler, type StatsSource } from "../stats";

type Entry = Record<string, unknown> & { id: string; type: string };

function report(entries: Entry[]): RTCStatsReport {
  return new Map(entries.map((e) => [e.id, e])) as unknown as RTCStatsReport;
}

/** One track whose report is whatever `next()` returns at sample time. */
function source(next: () => Entry[]): StatsSource {
  return { getRTCStatsReport: async () => report(next()) };
}

function pair(rttSeconds: number, localCandidateId = "lc1"): Entry[] {
  return [
    { id: "t1", type: "transport", selectedCandidatePairId: "cp1" },
    { id: "cp1", type: "candidate-pair", currentRoundTripTime: rttSeconds, localCandidateId },
    { id: "lc1", type: "local-candidate", candidateType: "host", protocol: "udp" },
    { id: "lc2", type: "local-candidate", candidateType: "relay", protocol: "udp" },
    { id: "lc3", type: "local-candidate", candidateType: "srflx", protocol: "tcp" },
  ];
}

describe("StatsSampler", () => {
  it("summary computes p50/p95 rtt from samples", async () => {
    let rtt = 0;
    const sampler = new StatsSampler(() => [
      source(() => [
        ...pair(rtt),
        { id: "ri1", type: "remote-inbound-rtp", jitter: rtt / 10, packetsLost: 5 },
        { id: "o1", type: "outbound-rtp", packetsSent: 100 },
        { id: "i1", type: "inbound-rtp", packetsLost: 1, packetsReceived: 99 },
      ]),
    ]);
    for (let ms = 10; ms <= 100; ms += 10) {
      rtt = ms / 1000;
      await sampler.sample();
    }
    const s = sampler.summary();
    expect(s.rttMsP50).toBe(50);
    expect(s.rttMsP95).toBe(100);
    expect(s.jitterMsP95).toBe(10);
    expect(s.lossOutPct).toBe(5);
    expect(s.lossInPct).toBe(1);
    expect(s.candidate).toBe("udp");
    expect(s.platform).toBe("web");
    expect(s.appVersion).toBeNull();
  });

  it("relay candidate reports relay-tls", async () => {
    const relay = new StatsSampler(() => [source(() => pair(0.02, "lc2"))]);
    await relay.sample();
    expect(relay.summary().candidate).toBe("relay-tls");

    const tcp = new StatsSampler(() => [source(() => pair(0.02, "lc3"))]);
    await tcp.sample();
    expect(tcp.summary().candidate).toBe("tcp");
  });

  it("merges sender and receiver reports from several sources", async () => {
    const sampler = new StatsSampler(() => [
      source(() => [
        ...pair(0.03),
        { id: "o1", type: "outbound-rtp", packetsSent: 400 },
        { id: "ri1", type: "remote-inbound-rtp", jitter: 0.002, packetsLost: 4 },
      ]),
      source(() => [{ id: "i1", type: "inbound-rtp", packetsLost: 10, packetsReceived: 190 }]),
      source(() => [{ id: "i2", type: "inbound-rtp", packetsLost: 0, packetsReceived: 200 }]),
    ]);
    await sampler.sample();
    expect(sampler.summary()).toMatchObject({ rttMsP50: 30, lossOutPct: 1, lossInPct: 2.5, jitterMsP95: 2 });
  });

  it("no samples gives nulls", async () => {
    const sampler = new StatsSampler(() => []);
    await sampler.sample();
    expect(sampler.summary()).toEqual({
      rttMsP50: null,
      rttMsP95: null,
      jitterMsP95: null,
      lossInPct: null,
      lossOutPct: null,
      candidate: null,
      platform: "web",
      appVersion: null,
    });
  });
});
