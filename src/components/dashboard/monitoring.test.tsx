import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ForgeMonitoring } from "./ForgeMonitoring";
import { jobProgress } from "./JobDashboard";
import { LEGACY_STEP_IDS, PIPELINE_DEFINITION } from "../../../server/pipelineDefinition";
import type { Job, PipelineStep } from "../../types";

const telemetry = { partyEHP: null, partyDPR: null, novaPotential: null, killClock: null, lethality: null, novaRisk: "unknown" as const };
const steps = PIPELINE_DEFINITION.map(step => ({ ...step, status: "pending" as PipelineStep["status"] }));

it("shows final assembly only after the auditor completes and publisher begins", () => {
  const renderMonitor = (pipeline: PipelineStep[]) => render(<ForgeMonitoring
    pipeline={pipeline} logs={[]} telemetry={telemetry} streamingResult="" error={null} onBack={vi.fn()}
  />);
  const premature = steps.map(step => ({ ...step, status: step.id === "BOT_5_AUDITOR" ? "completed" as const : step.id === "BOT_9_SUMMARIST" ? "processing" as const : step.status }));
  const view = renderMonitor(premature);
  expect(screen.queryByText("Auditor_Completed")).not.toBeInTheDocument();
  // Completing the flow stages that precede the auditor must not show final assembly either.
  const flowOnly = steps.map(step => ({ ...step, status: ["COMBAT_FLOW_RECONCILE", "BOT_1_NARRATIVE"].includes(step.id) ? "completed" as const : step.status }));
  view.rerender(<ForgeMonitoring pipeline={flowOnly} logs={[]} telemetry={telemetry} streamingResult="" error={null} onBack={vi.fn()} />);
  expect(screen.queryByText("Auditor_Completed")).not.toBeInTheDocument();
  view.rerender(<ForgeMonitoring pipeline={steps.map(step => ({ ...step, status: step.id === "BOT_8_PUBLISHER" ? "processing" : step.status }))} logs={[]} telemetry={telemetry} streamingResult="" error={null} onBack={vi.fn()} />);
  expect(screen.queryByText("Auditor_Completed")).not.toBeInTheDocument();
  view.rerender(<ForgeMonitoring pipeline={steps.map(step => ({ ...step, status: step.id === "BOT_5_AUDITOR" ? "completed" : step.id === "BOT_8_PUBLISHER" ? "processing" : step.status }))} logs={[]} telemetry={telemetry} streamingResult="" error={null} onBack={vi.fn()} />);
  // Completion is not approval: the server can continue after an exhausted failed audit.
  expect(screen.getByText("Auditor_Completed")).toBeInTheDocument();
  expect(screen.queryByText("Auditor_Approved")).not.toBeInTheDocument();
});

describe("job progress", () => {
  it("counts unique completed steps for legacy (index-only) jobs against the legacy sequence", () => {
    const job = { events: [
      { index: 0, status: "running" },
      { index: 0, status: "completed" },
      { index: 0, status: "completed" },
      { index: 1, status: "running" }
    ] } as unknown as Job;
    expect(jobProgress(job)).toBe(Math.round(100 / LEGACY_STEP_IDS.length));
    job.events.push({ index: 1, status: "completed" });
    expect(jobProgress(job)).toBe(Math.round(200 / LEGACY_STEP_IDS.length));
    job.events.push({ index: 0, status: "running" });
    expect(jobProgress(job)).toBe(0);
  });

  it("counts unique completed steps for version-2 jobs by step id", () => {
    const job = { pipelineVersion: 2, events: [
      { index: 0, stepId: "BOT_0_BRIEFING", status: "running" },
      { index: 0, stepId: "BOT_0_BRIEFING", status: "completed" },
      { index: 0, stepId: "BOT_0_BRIEFING", status: "completed" },
      { index: 1, stepId: "BOT_6_PROFILER", status: "running" }
    ] } as Job;
    expect(jobProgress(job)).toBe(Math.round(100 / PIPELINE_DEFINITION.length));
    job.events.push({ index: 1, stepId: "BOT_6_PROFILER", status: "completed" });
    expect(jobProgress(job)).toBe(Math.round(200 / PIPELINE_DEFINITION.length));
    job.events.push({ index: 0, stepId: "BOT_0_BRIEFING", status: "running" });
    expect(jobProgress(job)).toBe(0);
  });
});
