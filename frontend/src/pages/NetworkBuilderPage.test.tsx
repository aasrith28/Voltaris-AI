import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkBuilderPage } from "./NetworkBuilderPage";
import { api } from "../services/api";
import { network } from "../test/fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("NetworkBuilderPage", () => {
  it("loads a saved network, edits equipment parameters, and saves the change", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    const updateSpy = vi.spyOn(api, "updateNetwork").mockResolvedValue(network);

    render(<NetworkBuilderPage />);

    expect(await screen.findByRole("heading", { name: network.name })).toBeInTheDocument();
    const canvas = within(screen.getByLabelText("Single-line diagram editor"));
    await user.click(canvas.getAllByText("Bus 1")[0]);
    const voltageInput = screen.getByDisplayValue("132");
    await user.clear(voltageInput);
    await user.type(voltageInput, "138");
    await user.click(screen.getByRole("button", { name: "Save network" }));

    expect(await screen.findByText("Network saved")).toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledWith(
      "network-1",
      expect.objectContaining({
        equipment: expect.arrayContaining([
          expect.objectContaining({
            id: "bus-1",
            properties: { rated_voltage_kv: 138 },
          }),
        ]),
      }),
    );
  });
});
