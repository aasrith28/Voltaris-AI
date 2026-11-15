import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { LoadFlowPage } from "./LoadFlowPage";
import { api } from "../services/api";
import { loadFlowResult, network, secondNetwork } from "../test/fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <LoadFlowPage />
    </MemoryRouter>,
  );
}

describe("LoadFlowPage", () => {
  it("shows loading and empty states when no networks are saved", async () => {
    let resolveNetworks!: (networks: typeof network[]) => void;
    vi.spyOn(api, "listNetworks").mockReturnValue(
      new Promise((resolve) => {
        resolveNetworks = resolve;
      }),
    );

    renderPage();

    expect(screen.getByRole("combobox", { name: /saved network/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run Simulation" })).toBeDisabled();

    resolveNetworks([]);

    expect(
      await screen.findByText("No saved networks. Create one in Network Builder."),
    ).toBeInTheDocument();
  });

  it("loads saved networks and updates history when the selection changes", async () => {
    const user = userEvent.setup();
    const historySpy = vi.spyOn(api, "loadFlowHistory").mockResolvedValue([]);
    vi.spyOn(api, "listNetworks").mockResolvedValue([network, secondNetwork]);

    renderPage();

    expect(await screen.findByText("No saved studies for this network.")).toBeInTheDocument();
    await waitFor(() => expect(historySpy).toHaveBeenCalledWith("network-1"));

    await user.selectOptions(
      screen.getByRole("combobox", { name: /saved network/i }),
      "network-2",
    );

    expect(await screen.findByText("Bus 3 (bus-3)")).toBeInTheDocument();
    await waitFor(() => expect(historySpy).toHaveBeenCalledWith("network-2"));
  });

  it("sends the selected network and configured inputs, then renders tables and charts", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "loadFlowHistory").mockResolvedValue([]);
    const runSpy = vi.spyOn(api, "runLoadFlow").mockResolvedValue(loadFlowResult);

    renderPage();
    await screen.findByText("No saved studies for this network.");

    await user.clear(screen.getByLabelText("Load 1 active power override in kW"));
    await user.type(screen.getByLabelText("Load 1 active power override in kW"), "4200");
    await user.type(
      screen.getByLabelText("Generator 1 active power override in kW"),
      "9000",
    );
    await user.type(
      screen.getByLabelText("Generator 1 voltage setpoint override in pu"),
      "1.02",
    );
    await user.type(
      screen.getByLabelText("Transformer 1 tap position override"),
      "2",
    );

    await user.click(screen.getByRole("button", { name: "Run Simulation" }));

    await screen.findByRole("heading", { name: "Calculated bus quantities" });
    expect(runSpy).toHaveBeenCalledWith({
      network_id: "network-1",
      solver: {
        calculation_method: "nr",
        slack_bus_id: "bus-1",
        tolerance_mva: 0.000001,
        max_iterations: 50,
        slack_voltage_pu: 1,
        generator_voltage_pu: 1,
        load_multiplier: 1,
      },
      input_overrides: {
        load_active_power_kw: { "load-1": 4200 },
        generator_active_power_kw: { "generator-1": 9000 },
        generator_voltage_pu: { "generator-1": 1.02 },
        transformer_tap_positions: { "transformer-1": 2 },
      },
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Converged using pandapower 3.2.1.",
    );
    const busTable = within(
      screen.getByRole("heading", { name: "Calculated bus quantities" }).closest("section")!,
    ).getByRole("table");
    expect(within(busTable).getByText("130.6800")).toBeInTheDocument();
    expect(within(busTable).getByText("-1.2500")).toBeInTheDocument();

    const branchTable = within(
      screen.getByRole("heading", { name: "Calculated power flow and loading" }).closest("section")!,
    ).getByRole("table");
    expect(within(branchTable).getByText("42.60%")).toBeInTheDocument();
    expect(within(branchTable).getByText("0.002000 / 0.001000")).toBeInTheDocument();
    expect(screen.getByText("0.9900 pu")).toBeInTheDocument();
    expect(screen.getByText("42.6%")).toBeInTheDocument();
  });

  it("shows API validation errors instead of displaying a result", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "loadFlowHistory").mockResolvedValue([]);
    vi.spyOn(api, "runLoadFlow").mockRejectedValue(
      new Error("Missing slack bus for this network."),
    );

    renderPage();
    await screen.findByText("No saved studies for this network.");
    await user.click(screen.getByRole("button", { name: "Run Simulation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Missing slack bus for this network.",
    );
    expect(screen.queryByRole("heading", { name: "Calculated bus quantities" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Simulation failed.");
  });

  it("rejects malformed or non-converged API responses", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "loadFlowHistory").mockResolvedValue([]);
    vi.spyOn(api, "runLoadFlow").mockResolvedValue({
      ...loadFlowResult,
      status: "failed",
    });

    renderPage();
    await screen.findByText("No saved studies for this network.");
    await user.click(screen.getByRole("button", { name: "Run Simulation" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The API returned an incomplete or non-converged load-flow result.",
    );
    expect(screen.queryByRole("heading", { name: "Calculated bus quantities" })).not.toBeInTheDocument();
  });

});
