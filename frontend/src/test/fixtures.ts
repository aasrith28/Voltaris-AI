import type {
  LoadFlowResult,
  NetworkDefinition,
} from "../services/api";

export const network: NetworkDefinition = {
  id: "network-1",
  name: "Test Transmission Network",
  environment: "Transmission Network",
  description: "Test network for frontend validation",
  equipment: [
    {
      id: "bus-1",
      type: "busbar",
      label: "Bus 1",
      x: 100,
      y: 100,
      properties: { rated_voltage_kv: 132 },
    },
    {
      id: "bus-2",
      type: "busbar",
      label: "Bus 2",
      x: 300,
      y: 100,
      properties: { rated_voltage_kv: 132 },
    },
    {
      id: "load-1",
      type: "load",
      label: "Load 1",
      x: 500,
      y: 100,
      properties: { active_power_kw: 5000, reactive_power_kvar: 1800 },
    },
    {
      id: "generator-1",
      type: "generator",
      label: "Generator 1",
      x: 100,
      y: 300,
      properties: { active_power_kw: 10000 },
    },
    {
      id: "transformer-1",
      type: "transformer",
      label: "Transformer 1",
      x: 300,
      y: 300,
      properties: { tap_position: 0 },
    },
    {
      id: "line-1",
      type: "transmission_line",
      label: "Line 1",
      x: 500,
      y: 300,
      properties: { rated_current_a: 1200 },
    },
  ],
  connections: [
    { source: "bus-1", target: "bus-2" },
    { source: "bus-2", target: "load-1" },
  ],
  assumptions: [],
};

export const secondNetwork: NetworkDefinition = {
  ...network,
  id: "network-2",
  name: "Second Network",
  equipment: [
    {
      id: "bus-3",
      type: "busbar",
      label: "Bus 3",
      x: 100,
      y: 100,
      properties: { rated_voltage_kv: 33 },
    },
  ],
  connections: [],
};

export const loadFlowResult: LoadFlowResult = {
  simulation_id: "simulation-1",
  network_id: network.id ?? "",
  calculation_method: "nr",
  convergence_status: "converged",
  status: "completed",
  engine_version: "3.2.1",
  input_configuration: {},
  input_overrides: {},
  bus_results: [
    {
      bus_id: "bus-1",
      voltage_kv: 132,
      voltage_pu: 1,
      angle_deg: 0,
      active_generation_mw: 5.002,
      reactive_generation_mvar: 1.801,
      active_demand_mw: 0,
      reactive_demand_mvar: 0,
    },
    {
      bus_id: "bus-2",
      voltage_kv: 130.68,
      voltage_pu: 0.99,
      angle_deg: -1.25,
      active_generation_mw: 0,
      reactive_generation_mvar: 0,
      active_demand_mw: 5,
      reactive_demand_mvar: 1.8,
    },
  ],
  branch_results: [
    {
      branch_id: "line-1",
      from_bus: "bus-1",
      to_bus: "bus-2",
      branch_type: "line",
      active_power_mw: 5.002,
      reactive_power_mvar: 1.801,
      loading_percent: 42.6,
      active_losses_mw: 0.002,
      reactive_losses_mvar: 0.001,
    },
  ],
  generation_summary: {
    active_load_mw: 5,
    reactive_load_mvar: 1.8,
    active_generation_mw: 5.002,
    reactive_generation_mvar: 1.801,
  },
  losses: {
    active_losses_mw: 0.002,
    reactive_losses_mvar: 0.001,
  },
  warnings: [],
  errors: [],
  created_at: "2025-01-01T00:00:00Z",
};
