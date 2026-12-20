import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EncounterFactoryShell from "./EncounterFactoryShell";

describe("unlocked operator intake", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    sessionStorage.setItem("encounter_factory_operator_token", "operator-token");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
  });
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("preserves a rejected briefing and refreshes the dashboard after a successful retry", async () => {
    render(<EncounterFactoryShell />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh briefings" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Create Briefing" }));
    for (const [placeholder, value] of [
      ["Enter Client Name...", "Mira Vale"], ["Enter Session Name...", "Moon Gate"],
      ["Where does this take place?", "A ruined observatory"]
    ]) fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
    fetchMock.mockResolvedValueOnce({ ok: false });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to submit briefing");
    expect(screen.getByPlaceholderText("Enter Session Name...")).toHaveValue("Moon Gate");
    expect(screen.getByPlaceholderText("Enter Client Name...")).toHaveValue("Mira Vale");
    const before = fetchMock.mock.calls.filter(([url]) => url === "/api/sessions?status=new,reviewed,processing").length;
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ sessionId: "new-session" }) });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByRole("button", { name: "Create Briefing" })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sessions?status=new,reviewed,processing")).toHaveLength(before + 1));
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/generate")).toBe(false);
    expect(sessionStorage.getItem("encounter_factory_operator_token")).toBe("operator-token");
  });

  it("returns from intake without submitting and keeps the entry behind unlock", async () => {
    const view = render(<EncounterFactoryShell />);
    fireEvent.click(screen.getByRole("button", { name: "Create Briefing" }));
    fireEvent.click(screen.getByRole("button", { name: "Return to Dashboard" }));
    expect(screen.getByRole("button", { name: "Create Briefing" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    view.unmount();
    sessionStorage.clear();
    render(<EncounterFactoryShell />);
    expect(screen.queryByRole("button", { name: "Create Briefing" })).not.toBeInTheDocument();
  });
});
