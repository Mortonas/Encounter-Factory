import { renderHook, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useJobRecovery } from "./useJobRecovery";

const jobId = "12345678-1234-4234-8234-1234567890ab";

describe("useJobRecovery auth headers", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    sessionStorage.setItem("encounter_factory_operator_token", "front-token");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => []
    });
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("fetches jobs with the operator bearer token and no clientId query", async () => {
    const { unmount } = renderHook(() => useJobRecovery());

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/jobs", {
        headers: { Authorization: "Bearer front-token" },
        signal: expect.any(AbortSignal)
      });
    });

    unmount();
  });

  it("resumes and deletes jobs with the operator bearer token", async () => {
    const { result, unmount } = renderHook(() => useJobRecovery());

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockClear();
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "resumed", jobId, resumeIndex: 1 })
    });

    await act(async () => {
      await result.current.resumeJob(jobId);
    });

    expect(fetchMock).toHaveBeenCalledWith(`/api/jobs/${jobId}/resume`, {
      method: "POST",
      headers: { Authorization: "Bearer front-token" }
    });

    fetchMock.mockClear();
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({})
    });

    await act(async () => {
      await result.current.deleteJob(jobId);
    });

    expect(fetchMock).toHaveBeenCalledWith(`/api/jobs/${jobId}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer front-token" }
    });

    unmount();
  });
});

describe("useJobRecovery dashboard lifecycle", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refreshes immediately on Return and never duplicates history subscriptions", async () => {
    const { rerender, unmount } = renderHook(({ enabled }) => useJobRecovery(enabled), { initialProps: { enabled: true } });
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    rerender({ enabled: false });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(fetchMock).toHaveBeenCalledOnce();
    rerender({ enabled: true });
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    rerender({ enabled: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a history fetch on departure and ignores its delayed result", async () => {
    let resolveOld!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    const { result, rerender, unmount } = renderHook(({ enabled }) => useJobRecovery(enabled), { initialProps: { enabled: true } });
    const signal = fetchMock.mock.calls[0][1].signal;
    rerender({ enabled: false });
    expect(signal.aborted).toBe(true);
    rerender({ enabled: true });
    await act(async () => {});
    await act(async () => resolveOld({ ok: true, json: async () => [{ id: "stale" }] }));
    expect(result.current.jobs).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
  });
});
