import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FaultLabPage } from "./FaultLabPage";
import { api, type PredictionResponse } from "../services/api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const phaseMappings = [
  { type: "AG", classification: "Single line-to-ground fault", phases: [true, false, false], ground: true },
  { type: "ABG", classification: "Double line-to-ground fault", phases: [true, true, false], ground: true },
  { type: "ABC", classification: "Three-phase fault", phases: [true, true, true], ground: false },
  { type: "ABCG", classification: "Three-phase-to-ground fault", phases: [true, true, true], ground: true },
  { type: "BC", classification: "Line-to-line fault", phases: [false, true, true], ground: false },
  { type: "No Fault", classification: "No fault detected", phases: [false, false, false], ground: false },
] as const;

function prediction(
  type: string,
  phases: readonly [boolean, boolean, boolean],
  ground: boolean,
): PredictionResponse {
  return {
    fault_type: type,
    fault_label: type,
    description: `Backend description for ${type}`,
    confidence: 0.91,
    class_scores: { [type]: 0.91 },
    phase_status: { A: phases[0], B: phases[1], C: phases[2], ground },
    model_version: "internal-test-version",
    features_used: [55.5, -1.2, -54.3, 0.4, -0.2, -0.2],
    disclaimer: "Educational use only.",
  };
}

describe("FaultLabPage", () => {
  it.each(phaseMappings)(
    "displays the $type backend diagnosis and phase/ground mapping",
    async ({ type, classification, phases, ground }) => {
      const user = userEvent.setup();
      const predictSpy = vi.spyOn(api, "predict").mockResolvedValue(
        prediction(type, phases, ground),
      );

      render(<FaultLabPage />);
      await user.click(screen.getByRole("button", { name: "Analyse fault" }));

      expect(await screen.findByText(type, { selector: ".fault-type-code" })).toBeInTheDocument();
      expect(screen.getByText(classification)).toBeInTheDocument();
      expect(screen.getByText(`Backend description for ${type}`)).toBeInTheDocument();
      expect(screen.getByText(`Classifier label: ${type}`)).toBeInTheDocument();
      expect(predictSpy).toHaveBeenCalledWith({
        Ia: 55.5,
        Ib: -1.2,
        Ic: -54.3,
        Va: 0.4,
        Vb: -0.2,
        Vc: -0.2,
      });

      const status = screen.getByLabelText("Phase status");
      for (const [index, phase] of ["A", "B", "C"].entries()) {
        const row = within(status).getByText(`Phase ${phase}`).closest(".fault-status-row");
        expect(row).not.toBeNull();
        expect(within(row as HTMLElement).getByText(phases[index] ? "FAULTED" : "HEALTHY")).toBeInTheDocument();
      }
      const groundRow = within(status).getByText("Ground").closest(".fault-status-row");
      expect(groundRow).not.toBeNull();
      expect(within(groundRow as HTMLElement).getByText(ground ? "INVOLVED" : "NOT INVOLVED")).toBeInTheDocument();
      expect(screen.getByText("Faulted phases").parentElement).toHaveTextContent(
        phases.map((faulted, index) => (faulted ? ["A", "B", "C"][index] : null)).filter(Boolean).join(" · ") || "None",
      );
    },
  );

  it("labels the waveform as simulated and switches between current and voltage with appropriate units", async () => {
    const user = userEvent.setup();
    render(<FaultLabPage />);

    expect(screen.getByText(/SIMULATED · illustrative only/)).toBeInTheDocument();
    expect(screen.getByText(/50 Hz, 2 cycles/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Current illustrative.*A versus time in milliseconds/ })).toBeInTheDocument();
    expect(screen.getByText(/no fault interval is available to highlight/i)).toBeInTheDocument();
    expect(screen.getByText("1.2 A peak scale")).toBeInTheDocument();

    const traces = screen.getByRole("img", { name: /Current illustrative/ }).querySelectorAll("path");
    const peakIndex = (path: SVGPathElement) => {
      const coordinates = path.getAttribute("d")!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
      const yValues = coordinates.filter((_, index) => index % 2 === 1);
      return yValues.indexOf(Math.min(...yValues));
    };
    expect([...traces].map(peakIndex)).toEqual([15, 35, 55]);

    await user.click(screen.getByRole("button", { name: /Voltage/ }));
    expect(screen.getByRole("img", { name: /Voltage illustrative.*pu versus time in milliseconds/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Voltage/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("0.400 pu peak scale")).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/Ia/));
    await user.type(screen.getByLabelText(/Ia/), "100");
    await user.click(screen.getByRole("button", { name: /Current/ }));
    expect(screen.getByText("100.0 A peak scale")).toBeInTheDocument();
  });

  it("shows field range errors and prevents submitting invalid input", async () => {
    const user = userEvent.setup();
    const predictSpy = vi.spyOn(api, "predict");
    render(<FaultLabPage />);

    const currentA = screen.getByLabelText(/Ia/);
    await user.clear(currentA);
    await user.type(currentA, "2001");

    expect(currentA).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Must be between -2000 and 2000 A.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Analyse fault" })).toBeDisabled();
    expect(predictSpy).not.toHaveBeenCalled();
  });

  it("clears an earlier result and shows backend errors when a retry fails", async () => {
    const user = userEvent.setup();
    const predictSpy = vi.spyOn(api, "predict")
      .mockResolvedValueOnce(prediction("AG", [true, false, false], true))
      .mockRejectedValueOnce(new Error("Service unavailable"));
    render(<FaultLabPage />);

    await user.click(screen.getByRole("button", { name: "Analyse fault" }));
    expect(await screen.findByText("AG", { selector: ".fault-type-code" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Analyse again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
    expect(screen.queryByText("AG", { selector: ".fault-type-code" })).not.toBeInTheDocument();
    expect(predictSpy).toHaveBeenCalledTimes(2);
  });

  it("does not display confidence, model scores, model version, or prediction status", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "predict").mockResolvedValue(
      prediction("ABC", [true, true, true], false),
    );
    render(<FaultLabPage />);

    await user.click(screen.getByRole("button", { name: "Analyse fault" }));
    await screen.findByText("ABC", { selector: ".fault-type-code" });

    expect(screen.queryByText(/confidence|peak model score|model version|prediction status|class scores|prediction successful/i)).not.toBeInTheDocument();
    expect(screen.queryByText("internal-test-version")).not.toBeInTheDocument();
  });
});
