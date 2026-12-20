import { useState, useCallback, useRef, useEffect } from "react";
import { PIPELINE_SEQUENCE } from "../types";
import type { PipelineStep, GMSetup, ForgeLog, ForgeTelemetry } from "../types";
import type { FullPipelineState } from "../../server/types";
import { getOperatorJsonHeaders, operatorFetch } from "../utils/operatorAuth";
import { LEGACY_STEP_IDS } from '../../server/pipelineDefinition';

const emptyTelemetry: ForgeTelemetry = {
  partyEHP: null, partyDPR: null, novaPotential: null, killClock: null, lethality: null, novaRisk: "unknown"
};

type ResolvedEventStep = { id: string; name: string; position: number; balancePosition: number; publisherPosition: number };

/**
 * Version-2 jobs carry a stepId; legacy jobs only have an index into the historical v1 server order.
 * Positions are within the job's own sequence, so index-based rules work for both versions.
 */
function resolveEventStep(event: { index: number; stepId?: string }, pipelineVersion: number | undefined): ResolvedEventStep | null {
  const ids: readonly string[] = pipelineVersion === 2 ? PIPELINE_SEQUENCE.map(step => step.id) : LEGACY_STEP_IDS;
  const id = event.stepId ?? ids[event.index];
  const position = id === undefined ? -1 : ids.indexOf(id);
  const definition = PIPELINE_SEQUENCE.find(step => step.id === id);
  if (position < 0 || !definition) return null;
  return {
    id, name: definition.name, position,
    balancePosition: ids.indexOf("BOT_4_BALANCE"),
    publisherPosition: ids.indexOf("BOT_8_PUBLISHER"),
  };
}

type StartPipelineOptions = {
  existingJobId?: string;
  sessionId?: string;
};

/**
 * usePipelinePolling
 * 
 * Orchestrates the long-polling lifecycle for the Multi-Bot Encounter Factory pipeline.
 */
export function usePipelinePolling(onComplete?: (finalState: any) => void) {
  const [pipeline, setPipeline] = useState<PipelineStep[]>([]);
  const [logs, setLogs] = useState<ForgeLog[]>([]);
  const [telemetry, setTelemetry] = useState<ForgeTelemetry>(emptyTelemetry);
  const [streamingResult, setStreamingResult] = useState<string>("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  
  const abortControllerRef = useRef<AbortController | null>(null);
  const pollIntervalRef = useRef<number | null>(null);
  const cursorRef = useRef<number>(0);
  const inFlightRef = useRef<AbortSignal | null>(null);

  const stopPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    inFlightRef.current = null;
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const pollStatus = useCallback(async (id: string) => {
    const signal = abortControllerRef.current?.signal;
    if (!signal || signal.aborted || inFlightRef.current === signal) return;
    inFlightRef.current = signal;

    try {
      const response = await operatorFetch(`/api/status/${id}?cursor=${cursorRef.current}`, {
        signal
      });
      if (signal.aborted) return;
      if (response.status === 404 || response.status === 410) {
        stopPolling();
        setError("This job was not found or has expired. Return to the dashboard to review the session.");
        return;
      }
      if (!response.ok) throw new Error("Polling failed");
      
      const data = await response.json();
      
      if (!signal.aborted) {
        setError(null);
        cursorRef.current = data.nextCursor;

        const newEvents = data.events || [];
        if (newEvents.length > 0) {
          const resolved = newEvents.map((event: any) => ({ event, step: resolveEventStep(event, data.pipelineVersion) }));
          setPipeline(prev => {
            const next = prev.map(step => ({ ...step }));
            for (const { event, step: resolvedStep } of resolved) {
              if (!resolvedStep) continue;
              const position = next.findIndex(step => step.id === resolvedStep.id);
              if (position < 0) continue;
              // Re-entering a stage invalidates its own and all downstream display state.
              if (event.status === "running") {
                next.slice(position).forEach(step => { step.status = "pending"; });
              }
              next[position].status = event.status === "completed" ? "completed" :
                                      event.status === "failed" ? "error" : "processing";
            }
            return next;
          });
          const newLogs: ForgeLog[] = [];
          for (const { event, step } of resolved) {
            if (!step) continue;
            if (event.status === "running") {
              if (step.position <= step.balancePosition) setTelemetry(previous => ({
                ...previous,
                partyEHP: step.id === "BOT_0_BRIEFING" ? null : previous.partyEHP,
                partyDPR: null, novaPotential: null, novaRisk: "unknown"
              }));
              if (step.position <= step.publisherPosition) setStreamingResult("");
            }
            // Completed events carry the authoritative accumulated state, not a telemetry envelope.
            if (event.status === "completed" && event.data && typeof event.data === "object") {
              const state = event.data as FullPipelineState;
              setTelemetry(previous => ({
                ...previous,
                partyEHP: state.mcd?.party.avg_hp_pool ?? previous.partyEHP,
                partyDPR: state.math_engine_targets?.sustained_dpr ?? previous.partyDPR,
                novaPotential: state.math_engine_targets?.nova_dpr ?? previous.novaPotential,
                novaRisk: state.mechanics ? (state.mechanics.mechanics.nova_risk_flag ? "flagged" : "clear") : previous.novaRisk
              }));
              const preview = state.section_9_10_stylist?.styled_output || state.styled_output || state.publisher_output;
              if (preview) setStreamingResult(preview);
            }
            newLogs.push({
              timestamp: new Date().toLocaleTimeString(), botId: step.id, botName: step.name,
              level: event.log?.level || (event.status === "failed" ? "error" : "info"),
              message: event.log?.message || `${step.name} changed status to ${event.status}`,
              reasoning: event.log?.reasoning
            });
          }
          setLogs(prevLogs => [...prevLogs, ...newLogs]);
        }

        if (data.status === "done") {
          stopPolling();
          if (onComplete) onComplete(data.finalState);
        } else if (data.status === "error") {
          stopPolling();
          setError(data.error || "Generation failed.");
        }
      }
    } catch (err: any) {
      if (signal.aborted || err.name === 'AbortError') return;
      console.error("Polling error:", err);
      stopPolling();
      setError("Connection to this job failed. Return to the dashboard and reconnect to the existing job.");
    } finally {
      if (inFlightRef.current === signal) inFlightRef.current = null;
    }
  }, [onComplete, stopPolling]);

  const startPipeline = useCallback(async (
    setup: GMSetup,
    options?: StartPipelineOptions | string
  ): Promise<string | undefined> => {
    stopPolling();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const startOptions: StartPipelineOptions = typeof options === "string"
      ? { existingJobId: options }
      : options ?? {};

    setError(null);
    setJobId(null);
    setStreamingResult("");
    setTelemetry(emptyTelemetry);
    setLogs([{
      timestamp: new Date().toLocaleTimeString(),
      botId: "SYSTEM",
      botName: "System",
      level: "system",
      message: "Initializing connection to the Forge..."
    }]);
    cursorRef.current = 0;
    
    // Use authoritative PIPELINE_SEQUENCE
    const initialSteps: PipelineStep[] = PIPELINE_SEQUENCE.map(step => ({
      ...step,
      status: "pending" as const
    }));
    setPipeline(initialSteps);

    try {
      const { clientId: _clientId, ...setupPayload } = setup as GMSetup & { clientId?: string };
      const response = await operatorFetch("/api/generate", {
        method: "POST",
        headers: getOperatorJsonHeaders(),
        body: JSON.stringify({
          setup: setupPayload,
          ...(startOptions.existingJobId ? { jobId: startOptions.existingJobId } : {}),
          ...(startOptions.sessionId ? { sessionId: startOptions.sessionId } : {})
        }),
        signal: controller.signal
      });

      if (!response.ok) throw new Error("Failed to start pipeline");
      
      const data = await response.json();
      if (controller.signal.aborted) return undefined;
      setJobId(data.jobId);
      pollIntervalRef.current = window.setInterval(() => pollStatus(data.jobId), 1500);
      return data.jobId;
    } catch (err: any) {
      if (controller.signal.aborted || err.name === 'AbortError') return undefined;
      setError(err.message);
      return undefined;
    }
  }, [pollStatus, stopPolling]);

  const loadExistingJob = useCallback(async (id: string) => {
    stopPolling(); 
    setError(null);
    setTelemetry(emptyTelemetry);
    setJobId(id);
    cursorRef.current = 0;
    setStreamingResult("");
    setTelemetry(emptyTelemetry);
    
    const initialSteps: PipelineStep[] = PIPELINE_SEQUENCE.map(step => ({
      ...step,
      status: "pending" as const
    }));
    setPipeline(initialSteps);

    setLogs([{
      timestamp: new Date().toLocaleTimeString(),
      botId: "SYSTEM",
      botName: "System",
      level: "system",
      message: "Reconnecting to existing Forge session..."
    }]);

    abortControllerRef.current = new AbortController();
    pollIntervalRef.current = window.setInterval(() => pollStatus(id), 1500);
    void pollStatus(id);
  }, [pollStatus, stopPolling]);

  const resetError = useCallback(() => setError(null), []);

  return {
    pipeline,
    logs,
    telemetry,
    streamingResult,
    jobId,
    error,
    startPipeline,
    loadExistingJob,
    stopPolling,
    resetError
  };
}
