import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BriefingForm } from "./BriefingForm";

function fillBriefing() {
  for (const [placeholder, value] of [
    ["Enter Client Name...", "Mira Vale"],
    ["Enter Session Name...", "Moon Gate"],
    ["Where does this take place?", "A ruined observatory"]
  ]) {
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
  }
}

describe("BriefingForm public intake payload", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("submits terrain preferences and retains notes when suggestions are toggled off", async () => {
    vi.stubEnv("DEV", true);
    const onComplete = vi.fn().mockResolvedValue(undefined);
    render(<BriefingForm onComplete={onComplete} />);
    fillBriefing();
    const toggle = screen.getByRole("switch", { name: "Generate terrain suggestions" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAccessibleDescription(
      "Suggest optional terrain features and how to use them. You choose the map and place them."
    );
    fireEvent.change(screen.getByLabelText("Existing battlefield / terrain notes"), {
      target: { value: "Existing bridge; keep the eastern exit clear.\nNo new hazards." }
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        generateTerrainSuggestions: false,
        existingBattlefieldNotes: "Existing bridge; keep the eastern exit clear.\nNo new hazards."
      })
    })));
  });

  it("shows terrain controls and submits default-off preferences in production", async () => {
    vi.stubEnv("DEV", false);
    const onComplete = vi.fn().mockResolvedValue(undefined);
    render(<BriefingForm onComplete={onComplete} />);
    expect(screen.getByRole("switch", { name: "Generate terrain suggestions" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByLabelText("Existing battlefield / terrain notes")).toHaveValue("");
    fillBriefing();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    const submitted = onComplete.mock.calls[0][0].data;
    expect(submitted).toMatchObject({ generateTerrainSuggestions: false, existingBattlefieldNotes: "" });
  });

  it("blocks duplicate submissions until the request completes", async () => {
    let finish!: () => void;
    const onComplete = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const { container } = render(<BriefingForm onComplete={onComplete} />);
    fillBriefing();
    const form = container.querySelector("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Submitting…" })).toBeDisabled();
    expect(screen.queryByText("Briefing Sent")).not.toBeInTheDocument();
    await act(async () => finish());
    expect(screen.getByText("Briefing Sent")).toBeInTheDocument();
  });

  it("keeps entered content and allows retry after a rejected submission", async () => {
    const onComplete = vi.fn().mockRejectedValueOnce(new Error("Submission unavailable"))
      .mockResolvedValueOnce(undefined);
    render(<BriefingForm onComplete={onComplete} />);
    fillBriefing();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Submission unavailable");
    expect(screen.getByPlaceholderText("Enter Session Name...")).toHaveValue("Moon Gate");
    expect(screen.queryByText("Briefing Sent")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Briefing Sent")).toBeInTheDocument();
    expect(onComplete).toHaveBeenCalledTimes(2);
  });

  it("collects clientName and submits the briefing for operator review", async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);

    render(<BriefingForm onComplete={onComplete} />);

    fireEvent.change(screen.getByPlaceholderText("Enter Client Name..."), {
      target: { value: "Mira Vale" }
    });
    fireEvent.change(screen.getByPlaceholderText("Enter Session Name..."), {
      target: { value: "Moon Gate" }
    });
    fireEvent.change(screen.getByPlaceholderText("Where does this take place?"), {
      target: { value: "A ruined observatory" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
        clientName: "Mira Vale",
        data: expect.objectContaining({
          sessionName: "Moon Gate",
          setting: "A ruined observatory"
        })
      }));
    });
    expect(screen.getByText(/pending operator review/i)).toBeInTheDocument();
  });
});
