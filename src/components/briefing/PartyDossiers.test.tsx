import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PCProfile } from "../../types";
import { PartyDossiers } from "./PartyDossiers";

const hero: PCProfile = {
  id: "hero-1",
  name: "Mira Vale",
  className: "Fighter",
  level: 5,
  weaponMasteries: "Push",
  burstPotential: "standard",
  reactionDensity: "low",
};

describe("PartyDossiers hero controls", () => {
  it("keeps every compact combat option available and updates the correct field", () => {
    const updatePC = vi.fn();

    render(
      <PartyDossiers
        pcs={[hero]}
        addPC={vi.fn()}
        removePC={vi.fn()}
        updatePC={updatePC}
      />,
    );

    const lowOptions = screen.getAllByRole("button", { name: "Low" });
    const highOptions = screen.getAllByRole("button", { name: "High" });
    const standardOption = screen.getByRole("button", { name: "Standard" });

    expect(lowOptions).toHaveLength(2);
    expect(highOptions).toHaveLength(2);
    expect(standardOption).toHaveClass("min-w-0", "flex-auto", "whitespace-nowrap", "px-1", "tracking-normal");

    fireEvent.click(lowOptions[0]);
    fireEvent.click(standardOption);
    fireEvent.click(highOptions[0]);
    fireEvent.click(lowOptions[1]);
    fireEvent.click(highOptions[1]);

    expect(updatePC).toHaveBeenNthCalledWith(1, hero.id, { burstPotential: "low" });
    expect(updatePC).toHaveBeenNthCalledWith(2, hero.id, { burstPotential: "standard" });
    expect(updatePC).toHaveBeenNthCalledWith(3, hero.id, { burstPotential: "high" });
    expect(updatePC).toHaveBeenNthCalledWith(4, hero.id, { reactionDensity: "low" });
    expect(updatePC).toHaveBeenNthCalledWith(5, hero.id, { reactionDensity: "high" });
  });
});
