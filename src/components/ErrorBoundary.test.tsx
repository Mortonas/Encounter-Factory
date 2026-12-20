import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

it("describes an unexpected rendering failure and offers page reload", () => {
  const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  function BrokenPage(): never { throw new Error("Rendering failed"); }
  try {
    render(<ErrorBoundary><BrokenPage /></ErrorBoundary>);
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(screen.getByText("The app could not display this page. Reload the page to try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  } finally {
    consoleSpy.mockRestore();
  }
});
