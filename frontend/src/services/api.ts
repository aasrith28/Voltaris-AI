
const API_BASE =
  import.meta.env.VITE_API_URL?.trim() ||
  "https://voltaris-ai-qcwj.onrender.com";

export interface PredictionRequest {
  Ia: number;
  Ib: number;
  Ic: number;
  Va: number;
  Vb: number;
  Vc: number;
}

export interface PredictionResponse {
  fault_type: string;
  fault_label: string;
  description: string;
  confidence: number;
  class_scores: Record<string, number>;
  phase_status: {
    A: boolean;
    B: boolean;
    C: boolean;
    ground: boolean;
  };
  model_version: string;
  features_used: number[];
  disclaimer: string;
}

export interface ModelInfo {
  ready: boolean;
  version: string;
  expected_features: string[];
  expected_classes: string[];
  error?: string | null;
  n_features?: number;
  classes?: string[];
  estimator?: string;
}

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });

  if (!res.ok) {
    let detail: unknown = res.statusText;

    try {
      const body = await res.json();
      detail = body.detail ?? JSON.stringify(body);
    } catch {
      // The response may not contain JSON.
    }

    throw new Error(
      typeof detail === "string"
        ? detail
        : JSON.stringify(detail)
    );
  }

  return res.json() as Promise<T>;
}

export interface DigitalTwinStatus {
  status: string;
  engine: string;
  read_only_mode: boolean;
  supported_environments: string[];
  supported_adapters: string[];
  educational_disclaimer: string;
}

export interface DigitalTwinSimulationRequest {
  network: {
    name: string;
    environment: string;
    description?: string;
    equipment: Array<Record<string, unknown>>;
    assumptions?: string[];
  };
  scenario: {
    name: string;
    load_multiplier: number;
    generation_multiplier: number;
    fault_type?: string;
    fault_location?: string;
    outages?: string[];
    tap_adjustments?: Record<string, number>;
    notes?: string;
  };
}

export interface DigitalTwinSimulationResult {
  name: string;
  environment: string;
  engine: string;
  convergence_status: string;
  scenario_name: string;
  bus_voltages_pu: Record<string, number>;
  branch_loading_percent: Record<string, number>;
  fault_current_ka: Record<string, number>;
  total_active_power_kw: number;
  total_reactive_power_kvar: number;
  total_generation_kw: number;
  total_losses_kw: number;
  n_minus_one_summary: string[];
  assumptions: string[];
  warnings: string[];
  data_origin: string;
  disclaimer: string;
}

export interface NetworkEquipmentNode {
  id: string;
  type: string;
  label: string;
  x: number;
  y: number;
  properties: Record<string, unknown>;
}

export interface NetworkConnection {
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  label?: string;
}

export interface NetworkDefinition {
  id?: string;
  name: string;
  environment: string;
  description?: string;
  equipment: NetworkEquipmentNode[];
  connections: NetworkConnection[];
  assumptions: string[];
  created_at?: string;
  updated_at?: string;
}

export interface LoadFlowRequest {
  network_id: string;
  solver: {
    calculation_method: "nr";
    slack_bus_id: string;
    tolerance_mva: number;
    max_iterations: number;
    slack_voltage_pu: number;
    generator_voltage_pu: number;
    load_multiplier: number;
  };
  input_overrides: {
    load_active_power_kw: Record<string, number>;
    generator_active_power_kw: Record<string, number>;
    generator_voltage_pu: Record<string, number>;
    transformer_tap_positions: Record<string, number>;
  };
}

export interface LoadFlowBusResult {
  bus_id: string;
  voltage_kv: number;
  voltage_pu: number;
  angle_deg: number;
  active_generation_mw: number;
  reactive_generation_mvar: number;
  active_demand_mw: number;
  reactive_demand_mvar: number;
}

export interface LoadFlowBranchResult {
  branch_id: string;
  from_bus: string;
  to_bus: string;
  branch_type: string;
  active_power_mw: number;
  reactive_power_mvar: number;
  loading_percent: number;
  active_losses_mw: number;
  reactive_losses_mvar: number;
}

export interface LoadFlowResult {
  simulation_id: string;
  network_id: string;
  calculation_method: string;
  convergence_status: string;
  status: string;
  engine_version: string;
  input_configuration: Record<string, unknown>;
  input_overrides: Record<string, unknown>;
  bus_results: LoadFlowBusResult[];
  branch_results: LoadFlowBranchResult[];
  generation_summary: Record<string, number>;
  losses: Record<string, number>;
  warnings: string[];
  errors: string[];
  created_at: string;
}

export interface ShortCircuitRequest {
  network_id: string;
  fault_bus_id: string;
  fault_type: "3ph";
  fault_resistance_ohm: number;
  fault_reactance_ohm: number;
  lv_tolerance_percent: 6 | 10;
}

export interface ShortCircuitBusResult {
  bus_id: string;
  nominal_voltage_kv: number;
  initial_current_ka: number;
  short_circuit_power_mva: number;
}

export interface ShortCircuitResult {
  simulation_id: string;
  network_id: string;
  fault_bus_id: string;
  fault_type: string;
  status: string;
  engine_version: string;
  input_configuration: Record<string, unknown>;
  fault_result: ShortCircuitBusResult | null;
  bus_results: ShortCircuitBusResult[];
  assumptions: string[];
  warnings: string[];
  errors: string[];
  created_at: string;
}

export interface PerformanceAnalysisRequest {
  load_flow_simulation_id: string;
  minimum_voltage_pu: number;
  maximum_voltage_pu: number;
  warning_loading_percent: number;
  overloaded_loading_percent: number;
}

export interface VoltageProfileResult {
  load_flow_simulation_id: string;
  network_id: string;
  limits_pu: { minimum: number; maximum: number };
  buses: Array<{
    bus_id: string;
    name: string;
    nominal_voltage_kv: number;
    calculated_voltage_kv: number;
    voltage_pu: number;
    angle_deg: number;
    deviation_percent: number;
    status: "normal" | "undervoltage" | "overvoltage";
  }>;
  counts: Record<string, number>;
  warnings: string[];
}

export interface BranchAnalysisResult {
  load_flow_simulation_id: string;
  network_id: string;
  thresholds_percent: { warning: number; overloaded: number };
  branches: Array<{
    branch_id: string;
    name: string;
    branch_type: string;
    from_bus: string;
    to_bus: string;
    rated_capacity_mva: number;
    actual_power_mva: number;
    current_ka: number | null;
    loading_percent: number;
    status: "normal" | "warning" | "overloaded";
    active_losses_mw: number;
    reactive_losses_mvar: number;
  }>;
  counts: Record<string, number>;
  power_balance: Record<string, number>;
  warnings: string[];
}

export interface ScenarioRequest {
  network_id: string;
  name: string;
  analysis_type: "load_flow" | "short_circuit" | "contingency";
  load_multiplier: number;
  generator_multiplier: number;
  solver: {
    calculation_method: "nr";
    slack_bus_id: string;
    tolerance_mva: number;
    max_iterations: number;
    slack_voltage_pu: number;
    generator_voltage_pu: number;
    load_multiplier: number;
  };
  outage_equipment_id: string | null;
  fault_bus_id: string | null;
  fault_resistance_ohm: number;
  fault_reactance_ohm: number;
}

export interface ScenarioRecord extends ScenarioRequest {
  id: string;
  created_at: string;
  updated_at: string;
}

export interface ScenarioExecution {
  execution_id: string;
  scenario_id: string;
  network_id: string;
  analysis_type: string;
  status: string;
  result: Record<string, unknown>;
  created_at: string;
}

export interface ContingencyCaseResult {
  outage_equipment_id: string;
  convergence_status: string;
  severity: string;
  baseline: {
    bus_results?: LoadFlowResult["bus_results"];
    branch_results?: LoadFlowResult["branch_results"];
    losses?: LoadFlowResult["losses"];
  };
  contingency: {
    bus_results?: LoadFlowResult["bus_results"];
    branch_results?: LoadFlowResult["branch_results"];
    losses?: LoadFlowResult["losses"];
  };
  violations: string[];
  warnings: string[];
  errors: string[];
}

export interface ContingencyResult {
  simulation_id: string;
  network_id: string;
  analysis_type: string;
  outage_equipment_id: string;
  status: string;
  convergence_status: string;
  severity: string;
  configuration: Record<string, unknown>;
  baseline: ContingencyCaseResult["baseline"];
  contingency: ContingencyCaseResult["contingency"];
  violations: string[];
  warnings: string[];
  errors: string[];
  results: ContingencyCaseResult[];
  created_at: string;
}

export const api = {
  health: () =>
    request<{ status: string; model_ready: boolean }>(
      "/api/v1/health"
    ),

  modelInfo: () =>
    request<ModelInfo>("/api/v1/predictions/model"),

  digitalTwinHealth: () =>
    request<DigitalTwinStatus>("/api/v1/digital-twin/health"),

  digitalTwinCatalog: () =>
    request<{ environments: string[]; supported_adapters: string[]; read_only_mode: boolean; disclaimer: string }>("/api/v1/digital-twin/catalog"),

  simulateDigitalTwin: (body: DigitalTwinSimulationRequest) =>
    request<DigitalTwinSimulationResult>("/api/v1/digital-twin/simulate", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  ingestMeasurements: (body: Record<string, unknown>) =>
    request<Record<string, unknown>>("/api/v1/digital-twin/ingest", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listNetworks: () =>
    request<NetworkDefinition[]>("/api/v1/digital-twin/networks"),

  createNetwork: (body: Omit<NetworkDefinition, "id" | "created_at" | "updated_at">) =>
    request<NetworkDefinition>("/api/v1/digital-twin/networks", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getNetwork: (networkId: string) =>
    request<NetworkDefinition>(`/api/v1/digital-twin/networks/${networkId}`),

  updateNetwork: (networkId: string, body: Omit<NetworkDefinition, "id" | "created_at" | "updated_at">) =>
    request<NetworkDefinition>(`/api/v1/digital-twin/networks/${networkId}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  deleteNetwork: (networkId: string) =>
    request<{ id: string; deleted: boolean }>(`/api/v1/digital-twin/networks/${networkId}`, {
      method: "DELETE",
    }),

  runLoadFlow: (body: LoadFlowRequest) =>
    request<LoadFlowResult>("/api/v1/simulation/load-flow", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  loadFlowHistory: (networkId?: string) =>
    request<LoadFlowResult[]>(
      `/api/v1/simulation/load-flow${networkId ? `?network_id=${encodeURIComponent(networkId)}` : ""}`
    ),

  loadFlowResult: (simulationId: string) =>
    request<LoadFlowResult>(`/api/v1/simulation/load-flow/${encodeURIComponent(simulationId)}`),

  runShortCircuit: (body: ShortCircuitRequest) =>
    request<ShortCircuitResult>("/api/v1/simulation/short-circuit", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  shortCircuitHistory: (networkId?: string) =>
    request<ShortCircuitResult[]>(
      `/api/v1/simulation/short-circuit${networkId ? `?network_id=${encodeURIComponent(networkId)}` : ""}`,
    ),

  analyzeVoltageProfile: (body: PerformanceAnalysisRequest) =>
    request<VoltageProfileResult>("/api/v1/simulation/voltage-profile", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  analyzeBranches: (body: PerformanceAnalysisRequest) =>
    request<BranchAnalysisResult>("/api/v1/simulation/branch-analysis", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listScenarios: (networkId?: string) =>
    request<ScenarioRecord[]>(
      `/api/v1/scenarios${networkId ? `?network_id=${encodeURIComponent(networkId)}` : ""}`,
    ),

  createScenario: (body: ScenarioRequest) =>
    request<ScenarioRecord>("/api/v1/scenarios", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateScenario: (scenarioId: string, body: ScenarioRequest) =>
    request<ScenarioRecord>(`/api/v1/scenarios/${encodeURIComponent(scenarioId)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  deleteScenario: (scenarioId: string) =>
    request<void>(`/api/v1/scenarios/${encodeURIComponent(scenarioId)}`, {
      method: "DELETE",
    }),

  executeScenario: (scenarioId: string) =>
    request<ScenarioExecution>(`/api/v1/scenarios/${encodeURIComponent(scenarioId)}/execute`, {
      method: "POST",
    }),

  scenarioHistory: (scenarioId: string) =>
    request<ScenarioExecution[]>(`/api/v1/scenarios/${encodeURIComponent(scenarioId)}/history`),

  compareScenarios: (executionIds: string[]) =>
    request<{ analysis_type: string; executions: ScenarioExecution[]; comparison: Record<string, unknown> }>(
      "/api/v1/scenarios/compare",
      { method: "POST", body: JSON.stringify({ execution_ids: executionIds }) },
    ),

  runContingency: (body: {
    network_id: string;
    outage_equipment_id: string;
    solver: LoadFlowRequest["solver"];
    warning_loading_percent: number;
    overloaded_loading_percent: number;
  }) =>
    request<ContingencyResult>("/api/v1/simulation/contingency", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  runN1: (body: {
    network_id: string;
    solver: LoadFlowRequest["solver"];
    warning_loading_percent: number;
    overloaded_loading_percent: number;
  }) =>
    request<ContingencyResult>("/api/v1/simulation/n-1", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  contingencyHistory: (networkId?: string) =>
    request<ContingencyResult[]>(
      `/api/v1/simulation/contingency/history${networkId ? `?network_id=${encodeURIComponent(networkId)}` : ""}`,
    ),

  predict: (body: PredictionRequest) =>
    request<PredictionResponse>("/api/v1/predictions", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  register: (
    email: string,
    password: string,
    full_name?: string
  ) =>
    request<{
      message: string;
      dev_verification_token?: string;
    }>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, full_name }),
    }),

  verifyEmail: (token: string) =>
    request<{ message: string }>("/api/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),

  login: (email: string, password: string) =>
    request<Record<string, unknown>>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  logout: () =>
    request<{ message: string }>("/api/v1/auth/logout", {
      method: "POST",
    }),

  me: () =>
    request<{
      id: string;
      email: string;
      two_factor_enabled: boolean;
    }>("/api/v1/auth/me"),

  setup2fa: () =>
    request<{
      secret: string;
      provisioning_uri: string;
      qr_code_base64: string;
      message: string;
    }>("/api/v1/auth/2fa/setup", {
      method: "POST",
    }),

  activate2fa: (code: string) =>
    request<{ codes: string[]; message: string }>(
      "/api/v1/auth/2fa/activate",
      {
        method: "POST",
        body: JSON.stringify({ code }),
      }
    ),

  verify2fa: (code: string) =>
    request<{ message: string; user?: unknown }>(
      "/api/v1/auth/2fa/verify",
      {
        method: "POST",
        body: JSON.stringify({ code }),
      }
    ),

  recover2fa: (code: string) =>
    request<{ message: string }>("/api/v1/auth/2fa/recover", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
};
