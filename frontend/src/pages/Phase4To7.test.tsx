import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PerformanceAnalysisPage } from "./PerformanceAnalysisPage";
import { ScenarioManagerPage } from "./ScenarioManagerPage";
import { ShortCircuitPage } from "./ShortCircuitPage";
import { ContingencyPage } from "./ContingencyPage";
import { api, type ContingencyResult, type ScenarioRecord } from "../services/api";
import { loadFlowResult, network } from "../test/fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Phase 4-7 analysis pages", () => {
  it("submits a three-phase short-circuit request and displays actual API results", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "shortCircuitHistory").mockResolvedValue([]);
    const runSpy = vi.spyOn(api, "runShortCircuit").mockResolvedValue({
      simulation_id: "sc-1",
      network_id: "network-1",
      fault_bus_id: "bus-1",
      fault_type: "3ph",
      status: "completed",
      engine_version: "3.2.1",
      input_configuration: {},
      fault_result: {
        bus_id: "bus-1",
        nominal_voltage_kv: 132,
        initial_current_ka: 6.35,
        short_circuit_power_mva: 1452,
      },
      bus_results: [{
        bus_id: "bus-1",
        nominal_voltage_kv: 132,
        initial_current_ka: 6.35,
        short_circuit_power_mva: 1452,
      }],
      assumptions: [],
      warnings: [],
      errors: [],
      created_at: "2025-01-01T00:00:00Z",
    });

    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><ShortCircuitPage /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: "Run Short-Circuit Study" }));

    expect(await screen.findByText("6.3500 kA")).toBeInTheDocument();
    expect(runSpy).toHaveBeenCalledWith({
      network_id: "network-1",
      fault_bus_id: "bus-1",
      fault_type: "3ph",
      fault_resistance_ohm: 0,
      fault_reactance_ohm: 0,
      lv_tolerance_percent: 10,
    });
  });

  it("requests a voltage profile from a selected converged load-flow result", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "loadFlowHistory").mockResolvedValue([loadFlowResult]);
    const profileSpy = vi.spyOn(api, "analyzeVoltageProfile").mockResolvedValue({
      load_flow_simulation_id: "simulation-1",
      network_id: "network-1",
      limits_pu: { minimum: 0.95, maximum: 1.05 },
      buses: [{
        bus_id: "bus-2",
        name: "Bus 2",
        nominal_voltage_kv: 132,
        calculated_voltage_kv: 130.68,
        voltage_pu: 0.99,
        angle_deg: -1.25,
        deviation_percent: -1,
        status: "normal",
      }],
      counts: { normal: 1, undervoltage: 0, overvoltage: 0 },
      warnings: [],
    });

    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><PerformanceAnalysisPage mode="voltage" /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: "Analyze Results" }));

    expect(await screen.findByRole("heading", { name: "Network voltage profile" })).toBeInTheDocument();
    expect(screen.getByText("130.6800")).toBeInTheDocument();
    expect(profileSpy).toHaveBeenCalledWith({
      load_flow_simulation_id: "simulation-1",
      minimum_voltage_pu: 0.95,
      maximum_voltage_pu: 1.05,
      warning_loading_percent: 80,
      overloaded_loading_percent: 100,
    });
  });

  it("derives the slack bus from diagram connections and excludes offline outage equipment", async () => {
    const user = userEvent.setup();
    const contingencyNetwork = {
      ...network,
      equipment: [
        ...network.equipment,
        {
          id: "grid-1",
          type: "grid_source",
          label: "External grid",
          x: 0,
          y: 0,
          properties: {},
        },
        {
          id: "transformer-offline",
          type: "transformer",
          label: "Offline transformer",
          x: 0,
          y: 0,
          properties: { in_service: false },
        },
      ],
      connections: [
        ...network.connections,
        { source: "grid-1", target: "bus-1" },
      ],
    };
    vi.spyOn(api, "listNetworks").mockResolvedValue([contingencyNetwork]);
    vi.spyOn(api, "contingencyHistory").mockResolvedValue([]);
    const result: ContingencyResult = {
      simulation_id: "contingency-1",
      network_id: "network-1",
      analysis_type: "single",
      outage_equipment_id: "line-1",
      status: "completed",
      convergence_status: "converged",
      severity: "normal",
      configuration: {},
      baseline: {},
      contingency: {},
      violations: [],
      warnings: [],
      errors: [],
      results: [],
      created_at: "2025-01-01T00:00:00Z",
    };
    const runSpy = vi.spyOn(api, "runContingency").mockResolvedValue(result);

    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><ContingencyPage /></MemoryRouter>);
    expect(await screen.findByRole("option", { name: /Line 1/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Offline transformer/ })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Outage component"), "line-1");
    await user.click(screen.getByRole("button", { name: "Run Contingency" }));

    expect(await screen.findByText(/Post-contingency assessment/)).toBeInTheDocument();
    expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
      network_id: "network-1",
      outage_equipment_id: "line-1",
      solver: expect.objectContaining({ slack_bus_id: "bus-1" }),
    }));
  });

  it("creates and executes a saved load-flow scenario", async () => {
    const user = userEvent.setup();
    const scenario: ScenarioRecord = {
      id: "scenario-1",
      network_id: "network-1",
      name: "Evening peak",
      analysis_type: "load_flow",
      load_multiplier: 1.2,
      generator_multiplier: 1,
      solver: {
        calculation_method: "nr",
        slack_bus_id: "bus-1",
        tolerance_mva: 0.000001,
        max_iterations: 50,
        slack_voltage_pu: 1,
        generator_voltage_pu: 1,
        load_multiplier: 1,
      },
      outage_equipment_id: null,
      fault_bus_id: null,
      fault_resistance_ohm: 0,
      fault_reactance_ohm: 0,
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-01T00:00:00Z",
    };
    vi.spyOn(api, "listNetworks").mockResolvedValue([network]);
    vi.spyOn(api, "listScenarios")
      .mockResolvedValueOnce([])
      .mockResolvedValue([scenario]);
    const createSpy = vi.spyOn(api, "createScenario").mockResolvedValue(scenario);
    vi.spyOn(api, "executeScenario").mockResolvedValue({
      execution_id: "execution-1",
      scenario_id: scenario.id,
      network_id: "network-1",
      analysis_type: "load_flow",
      status: "completed",
      result: {},
      created_at: "2025-01-01T00:00:00Z",
    });
    vi.spyOn(api, "scenarioHistory").mockResolvedValue([]);

    render(<ScenarioManagerPage />);
    await user.type(await screen.findByLabelText("Scenario name"), "Evening peak");
    await user.clear(screen.getByLabelText("Load multiplier"));
    await user.type(screen.getByLabelText("Load multiplier"), "1.2");
    await user.click(screen.getByRole("button", { name: "Save scenario" }));

    expect(await screen.findByText("Scenario saved.")).toBeInTheDocument();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      network_id: "network-1",
      name: "Evening peak",
      load_multiplier: 1.2,
      solver: expect.objectContaining({ slack_bus_id: "bus-1" }),
    }));

    await user.click(screen.getByRole("button", { name: "Execute" }));
    expect(await screen.findByText("Execution completed.")).toBeInTheDocument();
    expect(api.executeScenario).toHaveBeenCalledWith("scenario-1");
  });
});
