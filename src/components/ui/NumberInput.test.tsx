import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NumberInput } from "./NumberInput";

function ControlledNumber({ min = 1, max = 20 }: { min?: number; max?: number }) {
  const [value, setValue] = useState(5);
  return <NumberInput value={value} onChange={setValue} min={min} max={max} />;
}

describe("NumberInput typed bounds", () => {
  it("clamps typed levels and exposes the allowed native range", () => {
    render(<ControlledNumber />);
    const input = screen.getByRole("spinbutton");
    expect(input).toHaveAttribute("min", "1");
    expect(input).toHaveAttribute("max", "20");
    fireEvent.change(input, { target: { value: "25" } });
    expect(input).toHaveValue(20);
    fireEvent.change(input, { target: { value: "0" } });
    expect(input).toHaveValue(1);
    fireEvent.change(input, { target: { value: "12" } });
    expect(input).toHaveValue(12);
  });

  it("respects zero and caller-specific maxima", () => {
    render(<ControlledNumber min={0} max={5} />);
    const input = screen.getByRole("spinbutton");
    fireEvent.change(input, { target: { value: "-1" } });
    expect(input).toHaveValue(0);
    fireEvent.change(input, { target: { value: "9" } });
    expect(input).toHaveValue(5);
  });
});
