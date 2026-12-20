import { renderHook, act, waitFor } from "@testing-library/react";
import { createElement, StrictMode, type PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePipelinePolling } from "./usePipelinePolling";
import type { GMSetup } from "../types";

const jobId = "12345678-1234-4234-8234-1234567890ab";

const validSetup: GMSetup = {
  sessionName: "Moon Gate",
  setting: "A ruined observatory",
  tone: "Heroic",
  targetExperience: "Heroic",
  partyArchetype: "Balanced Group",
  difficulty: "Hard",
  encounterStructure: "Wave",
  objective: "Seal the gate",
  oneFightDay: false,
  pcs: [
    {
      id: "pc-1",
      name: "Thane",
      className: "Fighter",
      level: 5,
      weaponMasteries: "Push"
    }
  ],
  allies: [],
  enemies: [],
  socialOut: false,
  targetRounds: 4,
  encounterCount: 1,
  entryCondition: "fresh",
  targetOutcome: "heavy_tax",
  letDiceFall: false,
  allowExtraMinions: true,
  combatStyle: "Standard Brawl",
  failureConsequence: "narrative_setback",
  inspirationVelocity: "low",
  toyList: [],
  primaryMaterial: "Stone",
  licensingMode: "None",
  exportPriority: "Standard"
};

describe("usePipelinePolling operator auth", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    sessionStorage.setItem("encounter_factory_operator_token", "front-token");
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("starts generation with the operator token and without clientId identity payloads", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ jobId })
    });

    const { result, unmount } = renderHook(() => usePipelinePolling());

    await act(async () => {
      await result.current.startPipeline({ ...validSetup, clientId: "legacy-client" } as any, "legacy-job");
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/generate", expect.objectContaining({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer front-token"
      }
    }));

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body).toEqual({ setup: validSetup, jobId: "legacy-job" });
    expect(body).not.toHaveProperty("clientId");
    expect(body.setup).not.toHaveProperty("clientId");

    unmount();
  });

  it("starts generation with a sessionId link and returns the created job id", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ jobId })
    });

    const { result, unmount } = renderHook(() => usePipelinePolling());

    let createdJobId: string | undefined;
    await act(async () => {
      createdJobId = await result.current.startPipeline(validSetup, { sessionId: "12345678-1234-4234-8234-1234567890ac" });
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      setup: validSetup,
      sessionId: "12345678-1234-4234-8234-1234567890ac"
    });
    expect(createdJobId).toBe(jobId);

    unmount();
  });

  it("polls status with the operator token", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "running", events: [], nextCursor: 0 })
    });

    const { result, unmount } = renderHook(() => usePipelinePolling());

    act(() => {
      result.current.loadExistingJob(jobId);
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(`/api/status/${jobId}?cursor=0`, expect.objectContaining({
        headers: { Authorization: "Bearer front-token" }
      }));
    });

    unmount();
  });
  it("projects completed authoritative state and keeps unavailable vitals unknown", async () => {
    const state = {
      mcd: { party: { avg_hp_pool: 160 } },
      math_engine_targets: { sustained_dpr: 42, nova_dpr: 90 },
      mechanics: { mechanics: { nova_risk_flag: true } },
      publisher_output: "<h1>Encounter</h1>"
    };
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({
      pipelineVersion: 2, status: "running", nextCursor: 2,
      events: [
        { index: 2, stepId: "BOT_4_BALANCE", status: "completed", data: state },
        { index: 10, stepId: "BOT_8_PUBLISHER", status: "completed", data: state }
      ]
    }) });
    const { result, unmount } = renderHook(() => usePipelinePolling());
    act(() => { result.current.loadExistingJob(jobId); });
    await waitFor(() => expect(result.current.telemetry.partyDPR).toBe(42));
    expect(result.current.telemetry).toEqual({
      partyEHP: 160, partyDPR: 42, novaPotential: 90,
      killClock: null, lethality: null, novaRisk: "flagged"
    });
    expect(result.current.streamingResult).toBe("<h1>Encounter</h1>");
    unmount();
  });

  it.each([
    { pipelineVersion: 2, index: 3, stepId: 'BOT_8_PUBLISHER', expected: 'BOT_8_PUBLISHER', streaming: true },
    { pipelineVersion: undefined, index: 3, stepId: undefined, expected: 'BOT_3_MECHANIST', streaming: false },
    { pipelineVersion: 2, index: 3, stepId: undefined, expected: 'COMBAT_FLOW_DRAFT', streaming: false },
  ])('maps status events by identity/version: $expected', async ({ pipelineVersion, index, stepId, expected, streaming }) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ pipelineVersion, status: 'running', nextCursor: 1, events: [{ index, stepId, status: streaming ? 'streaming' : 'completed', data: 'Preview' }] }) });
    const { result, unmount } = renderHook(() => usePipelinePolling());
    act(() => { result.current.loadExistingJob(jobId); });
    await waitFor(() => expect(result.current.pipeline.find(s => s.id === expected)?.status).toBe(streaming ? 'processing' : 'completed'));
    if (streaming) expect(result.current.streamingResult).toBe('');
    unmount();
  });
});

// Fake time makes subscription ownership observable without waiting for real polls.
describe("usePipelinePolling connection lifecycle", () => {
  const fetchMock = vi.fn();
  const reply = (data: unknown, ok = true) => ({ ok, json: async () => data });
  const running = { status: "running", events: [], nextCursor: 0 };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    sessionStorage.setItem("encounter_factory_operator_token", "front-token");
    fetchMock.mockReset().mockResolvedValue(reply(running));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it.each([404, 410])("reports an unavailable job on HTTP %s without retrying or generating", async (status) => {
    fetchMock.mockResolvedValueOnce({ ...reply({}, false), status });
    const complete = vi.fn();
    const { result, unmount } = renderHook(() => usePipelinePolling(complete));
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.error).toBe("This job was not found or has expired. Return to the dashboard to review the session.");
    expect(result.current.jobId).toBe(jobId);
    expect(sessionStorage.getItem("encounter_factory_operator_token")).toBe("front-token");
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/status/${jobId}?cursor=0`, expect.anything());
    expect(complete).not.toHaveBeenCalled();
    unmount();
  });

  it.each(["network", 500, 503])("keeps %s failures recoverable by reconnecting to the same job", async (failure) => {
    if (failure === "network") fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    else fetchMock.mockResolvedValueOnce({ ...reply({}, false), status: failure });
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.error).toBe("Connection to this job failed. Return to the dashboard and reconnect to the existing job.");
    expect(vi.getTimerCount()).toBe(0);
    expect(sessionStorage.getItem("encounter_factory_operator_token")).toBe("front-token");
    await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.error).toBeNull();
    expect(result.current.jobId).toBe(jobId);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([url]) => url === `/api/status/${jobId}?cursor=0`)).toBe(true);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves authentication clearing on 401 without claiming the job expired", async () => {
    fetchMock.mockResolvedValueOnce({ ...reply({}, false), status: 401 });
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(sessionStorage.getItem("encounter_factory_operator_token")).toBeNull();
    expect(result.current.error).not.toMatch(/not found|expired/);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it.each([404, 410])("ignores an old job's delayed HTTP %s after reconnect", async (status) => {
    let resolveOld!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    await act(async () => { await result.current.loadExistingJob("second-job"); });
    await act(async () => resolveOld({ ...reply({}, false), status }));
    expect(result.current.error).toBeNull();
    expect(result.current.jobId).toBe("second-job");
    expect(vi.getTimerCount()).toBe(1);
    fetchMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/status/second-job?cursor=0", expect.anything());
    unmount();
  });

  it("reconnects after an error, resets old vitals, and owns just one interval", async () => {
    fetchMock.mockResolvedValueOnce(reply({}, false));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.error).toContain("reconnect");
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.error).toBeNull();
    await act(async () => { await result.current.loadExistingJob("second-job"); });
    expect(vi.getTimerCount()).toBe(1);
    fetchMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every(([url]) => url.includes("second-job"))).toBe(true);
    act(() => result.current.stopPolling());
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("does not overlap requests and ignores an old job's delayed rejection", async () => {
    let rejectOld!: (reason: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    const oldSignal = fetchMock.mock.calls[0][1].signal;
    await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async () => { await result.current.loadExistingJob("second-job"); });
    expect(oldSignal.aborted).toBe(true);
    await act(async () => rejectOld(new Error("Old connection failed late")));
    expect(result.current.error).toBeNull();
    expect(result.current.jobId).toBe("second-job");
    expect(vi.getTimerCount()).toBe(1);
    fetchMock.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(fetchMock).toHaveBeenCalledOnce();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not publish a delayed completion after Return", async () => {
    let resolveOld!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    const complete = vi.fn();
    const { result, unmount } = renderHook(() => usePipelinePolling(complete));
    await act(async () => { await result.current.loadExistingJob(jobId); });
    act(() => result.current.stopPolling());
    await act(async () => resolveOld(reply({ status: "done", events: [], nextCursor: 0, finalState: {} })));
    expect(complete).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("does not start polling when generation resolves after Return", async () => {
    let resolveStart!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveStart = resolve; }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    let pending!: Promise<string | undefined>;
    act(() => { pending = result.current.startPipeline(validSetup); });
    act(() => result.current.stopPolling());
    await act(async () => { resolveStart(reply({ jobId })); await pending; });
    expect(result.current.jobId).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("projects completed pipeline state into vitals and preview, leaving unsupported values unknown", async () => {
    const state = {
      mcd: { party: { avg_hp_pool: 160 } },
      math_engine_targets: { sustained_dpr: 42, nova_dpr: 90 },
      mechanics: { mechanics: { nova_risk_flag: true } },
      publisher_output: "<h1>Encounter</h1>"
    };
    fetchMock.mockResolvedValue(reply({ status: "running", nextCursor: 2, events: [
      { index: 2, status: "completed", data: state },
      { index: 8, status: "completed", data: state }
    ] }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.telemetry).toEqual({ partyEHP: 160, partyDPR: 42, novaPotential: 90,
      killClock: null, lethality: null, novaRisk: "flagged" });
    expect(result.current.streamingResult).toBe("<h1>Encounter</h1>");
    unmount();
  });

  it("uses the Stylist handler's nested output after its completion", async () => {
    fetchMock.mockResolvedValue(reply({ status: "running", nextCursor: 1, events: [
      { index: 9, status: "completed", data: {
        publisher_output: "<h1>Publisher</h1>",
        section_9_10_stylist: { styled_output: "<h1>Styled</h1>" }
      } }
    ] }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.streamingResult).toBe("<h1>Styled</h1>");
    unmount();
  });

  it("clears invalidated stages and preview when balance reruns", async () => {
    const state = { mcd: { party: { avg_hp_pool: 160 } }, math_engine_targets: { sustained_dpr: 42, nova_dpr: 90 },
      mechanics: { mechanics: { nova_risk_flag: true } }, publisher_output: "<h1>Old output</h1>" };
    fetchMock.mockResolvedValue(reply({ status: "running", nextCursor: 3, events: [
      { index: 6, status: "completed", data: state },
      { index: 8, status: "completed", data: state },
      { index: 2, status: "running" }
    ] }));
    const { result, unmount } = renderHook(() => usePipelinePolling());
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.pipeline[2].status).toBe("processing");
    expect(result.current.pipeline[6].status).toBe("pending");
    expect(result.current.pipeline[8].status).toBe("pending");
    expect(result.current.telemetry.partyEHP).toBe(160);
    expect(result.current.telemetry.novaPotential).toBeNull();
    expect(result.current.telemetry.novaRisk).toBe("unknown");
    expect(result.current.streamingResult).toBe("");
    unmount();
  });

  it("applies each event once under StrictMode", async () => {
    fetchMock.mockResolvedValue(reply({ ...running, events: [{ index: 0, status: "completed" }], nextCursor: 1 }));
    const wrapper = ({ children }: PropsWithChildren) => createElement(StrictMode, null, children);
    const { result, unmount } = renderHook(() => usePipelinePolling(), { wrapper });
    await act(async () => { await result.current.loadExistingJob(jobId); });
    expect(result.current.logs.filter(log => log.botId !== "SYSTEM")).toHaveLength(1);
    expect(result.current.pipeline[0].status).toBe("completed");
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
