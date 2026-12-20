import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EncounterManifest } from "./EncounterManifest";
import { ForgeMonitoring } from "./ForgeMonitoring";
import { PIPELINE_SEQUENCE } from "../../types";
import { sanitizeHtml } from "../../utils/sanitizeHtml";

vi.mock("../../utils/sanitizeHtml", async importOriginal => {
  const actual = await importOriginal<typeof import("../../utils/sanitizeHtml")>();
  return { sanitizeHtml: vi.fn(actual.sanitizeHtml) };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

const telemetry = { partyEHP: null, partyDPR: null, novaPotential: null, killClock: null, lethality: null, novaRisk: "unknown" as const };
const pipeline = PIPELINE_SEQUENCE.map(step => ({ ...step, status: "completed" as const }));
const onBack = vi.fn();

describe.each(["manifest", "monitor"] as const)("%s preview sanitization", kind => {
  const preview = (html: string, changed = false) => kind === "manifest"
    ? <EncounterManifest result={{ htmlContent: html, mathExplanation: "" }} onExportHtml={vi.fn()} onExportVtt={vi.fn()} onExportObsidian={vi.fn()} onNewEncounter={onBack} isExportingHtml={changed} />
    : <ForgeMonitoring pipeline={pipeline} logs={[]} telemetry={{ ...telemetry, partyEHP: changed ? 100 : null }} streamingResult={html} error={null} onBack={onBack} />;

  it("reuses sanitized HTML across unrelated updates and sanitizes every changed input", () => {
    const dirty = '<h1 onclick="alert(1)">Moon Gate</h1><script>alert(1)</script><a href="javascript:alert(1)">Link</a>';
    const view = render(preview(dirty));
    expect(screen.getByRole("heading", { name: "Moon Gate" })).not.toHaveAttribute("onclick");
    expect(view.container.querySelector("script")).toBeNull();
    expect(screen.getByText("Link")).not.toHaveAttribute("href");
    expect(sanitizeHtml).toHaveBeenCalledTimes(1);

    view.rerender(preview(dirty, true));
    if (kind === "manifest") fireEvent.click(screen.getByRole("button", { name: "tactical" }));
    expect(sanitizeHtml).toHaveBeenCalledTimes(1);

    view.rerender(preview('<h1 onmouseover="alert(2)">New Gate</h1><script>alert(2)</script>'));
    expect(sanitizeHtml).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { name: "New Gate" })).not.toHaveAttribute("onmouseover");
    expect(screen.queryByRole("heading", { name: "Moon Gate" })).not.toBeInTheDocument();
    expect(view.container.querySelector("script")).toBeNull();

    view.rerender(preview(""));
    expect(sanitizeHtml).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("heading", { name: "New Gate" })).not.toBeInTheDocument();
    if (kind === "monitor") expect(screen.getByText("Initializing_Semantic_Structure...")).toBeInTheDocument();
  });
});
