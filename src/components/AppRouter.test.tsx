import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppRouter } from "./AppRouter";

describe("AppRouter briefing submission", () => {
  it("propagates an operator submission failure instead of announcing success", async () => {
    const noop = vi.fn();
    const props: ComponentProps<typeof AppRouter> = {
      view: "form", setView: noop, setup: null, result: null, activeSession: null,
      recoveryJobs: [], pipeline: [], logs: [], streamingResult: "", pipelineError: null,
      telemetry: { partyEHP: 0, partyDPR: 0, novaPotential: 0, killClock: 0, lethality: 0, novaRisk: "unknown" },
      exportHandlers: {
        handleExportVtt: noop, handleExportHtml: noop, handleExportObsidian: noop,
        isExportingVtt: false, isExportingHtml: false, isExportingObsidian: false, exportError: false
      },
      actions: {
        handleResume: noop, handleViewResults: noop, triggerDelete: noop, handleEngage: noop,
        handleStartForge: noop, handleNewEncounter: noop, handleRetryEncounter: noop,
        setActiveSession: noop, handleGenerateAdvice: noop,
        handlePublicSubmission: vi.fn().mockRejectedValue(new Error("Operator submission failed"))
      }
    };
    render(<AppRouter {...props} />);
    for (const [placeholder, value] of [
      ["Enter Client Name...", "Mira Vale"],
      ["Enter Session Name...", "Moon Gate"],
      ["Where does this take place?", "A ruined observatory"]
    ]) {
      fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Operator submission failed");
    expect(screen.queryByText("Briefing Sent")).not.toBeInTheDocument();
  });
});
