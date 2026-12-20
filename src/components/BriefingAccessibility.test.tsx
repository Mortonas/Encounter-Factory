import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BriefingForm } from "./BriefingForm";

describe("briefing accessibility", () => {
  it("names dynamic fields, associates visible labels, and preserves selected options", () => {
    const { container } = render(<BriefingForm onComplete={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Hero" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Ally" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Enemy" }));
    fireEvent.click(screen.getByRole("button", { name: /Series/ }));
    fireEvent.click(screen.getByRole("button", { name: "Social Resolution Intent" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Ability Scores" })[0]);

    for (const field of container.querySelectorAll("input, select, textarea")) {
      expect(field).toHaveAccessibleName();
    }
    for (const label of container.querySelectorAll("label")) {
      expect(label.control, label.textContent ?? "label").not.toBeNull();
    }
    const ids = [...container.querySelectorAll("[id]")].map(field => field.id);
    expect(new Set(ids).size).toBe(ids.length);

    const level = screen.getAllByRole("spinbutton", { name: "Level" })[0];
    expect(level).toHaveAttribute("min", "1");
    expect(level).toHaveAttribute("max", "20");
    fireEvent.click(screen.getAllByRole("button", { name: "Increase Level" })[0]);
    expect(level).toHaveValue(6);

    const frequency = screen.getByRole("group", { name: "Combat Frequency" });
    expect(within(frequency).getByRole("button", { name: /Series/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(frequency).getByRole("button", { name: /Single Major/ }));
    expect(within(frequency).getByRole("button", { name: /Single Major/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(frequency).getByRole("button", { name: /Series/ })).toHaveAttribute("aria-pressed", "false");
  }, 15000);
});
