import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FaultLabPage } from "./FaultLabPage";
import { api } from "../services/api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FaultLabPage", () => {
  it("retains the six-feature prediction order and displays the returned classification", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "modelInfo").mockResolvedValue({
      ready: true,
      version: "test-model",
      expected_features: ["Ia", "Ib", "Ic", "Va", "Vb", "Vc"],
      expected_classes: ["AG"],
    });
    const predictSpy = vi.spyOn(api, "predict").mockResolvedValue({
      fault_type: "AG",
      fault_label: "AG",
      description: "Single line-to-ground fault",
      confidence: 0.91,
      class_scores: { AG: 0.91 },
      phase_status: { A: true, B: false, C: false, ground: true },
      model_version: "test-model",
      features_used: [55.5, -1.2, -54.3, 0.4, -0.2, -0.2],
      disclaimer: "Test response",
    });

    render(<FaultLabPage />);
    await user.click(screen.getByRole("button", { name: "Predict Fault" }));

    expect(await screen.findAllByText("Prediction successful")).toHaveLength(2);
    expect(predictSpy).toHaveBeenCalledWith({
      Ia: 55.5,
      Ib: -1.2,
      Ic: -54.3,
      Va: 0.4,
      Vb: -0.2,
      Vc: -0.2,
    });
    expect(screen.getAllByText(/Single Line-to-Ground Fault/).length).toBeGreaterThan(0);
  });
});
