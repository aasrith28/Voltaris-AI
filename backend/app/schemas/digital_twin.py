"""Schemas for the digital twin and measurement ingest workflows."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

MeasurementOrigin = Literal["MEASURED", "IMPORTED", "SIMULATED", "CALCULATED"]


class LoadFlowSolverConfig(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    calculation_method: Literal["nr"] = Field("nr", description="Newton-Raphson load-flow solver")
    slack_bus_id: Optional[str] = Field(None, description="Slack bus identifier for the network")
    tolerance_mva: float = Field(1e-6, gt=0.0, le=1e-2, description="Power mismatch convergence tolerance in MVA")
    max_iterations: int = Field(50, gt=0, le=1000, description="Maximum solver iterations")
    slack_voltage_pu: float = Field(1.0, gt=0.0, le=2.0, description="External-grid voltage setpoint in pu")
    generator_voltage_pu: float = Field(1.0, gt=0.0, le=2.0, description="Generator voltage setpoint in pu")
    load_multiplier: float = Field(1.0, ge=0.0, le=10.0, description="Operating load multiplier")


class LoadFlowInputOverrides(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    load_active_power_kw: Dict[str, float] = Field(default_factory=dict, description="Absolute load overrides in kW")
    generator_active_power_kw: Dict[str, float] = Field(default_factory=dict, description="Absolute generator overrides in kW")
    generator_voltage_pu: Dict[str, float] = Field(default_factory=dict, description="Generator voltage setpoints keyed by equipment id")
    transformer_tap_positions: Dict[str, float] = Field(default_factory=dict, description="Transformer tap positions keyed by equipment id")


class LoadFlowRequest(BaseModel):
    network_id: str = Field(..., min_length=1, description="Persisted network identifier")
    solver: LoadFlowSolverConfig = Field(default_factory=LoadFlowSolverConfig, description="Solver configuration")
    input_overrides: LoadFlowInputOverrides = Field(
        default_factory=LoadFlowInputOverrides,
        description="Optional operating-condition overrides; saved network data is not modified",
    )


class LoadFlowBusResult(BaseModel):
    bus_id: str
    voltage_kv: float
    voltage_pu: float
    angle_deg: float
    active_generation_mw: float
    reactive_generation_mvar: float
    active_demand_mw: float
    reactive_demand_mvar: float


class LoadFlowBranchResult(BaseModel):
    branch_id: str
    from_bus: str
    to_bus: str
    branch_type: str
    active_power_mw: float
    reactive_power_mvar: float
    loading_percent: float
    active_losses_mw: float = 0.0
    reactive_losses_mvar: float = 0.0


class LoadFlowSimulationResponse(BaseModel):
    simulation_id: str
    network_id: str
    calculation_method: str
    convergence_status: str
    status: str
    engine_version: str = "unknown"
    input_configuration: Dict[str, Any]
    input_overrides: Dict[str, Any] = Field(default_factory=dict)
    bus_results: List[LoadFlowBusResult]
    branch_results: List[LoadFlowBranchResult]
    generation_summary: Dict[str, float]
    losses: Dict[str, float]
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
    created_at: str


class EquipmentDefinition(BaseModel):
    id: str = Field(..., description="Unique equipment identifier")
    name: str = Field(..., description="User-facing equipment name")
    type: str = Field(
        ...,
        description="Equipment type such as source, transformer, line, load, busbar, breaker, motor, capacitor, solar, wind",
    )
    rated_voltage_kv: float = Field(11.0, ge=0.1, description="Rated voltage in kV")
    rated_current_a: Optional[float] = Field(None, ge=0.0, description="Rated current in A")
    rated_mva: Optional[float] = Field(None, ge=0.0, description="Rated MVA capacity")
    frequency_hz: float = Field(50.0, gt=0.0, description="Frequency in Hz")
    resistance_ohm: Optional[float] = Field(None, ge=0.0, description="Resistance in ohms")
    reactance_ohm: Optional[float] = Field(None, ge=0.0, description="Reactance in ohms")
    impedance_ohm: Optional[float] = Field(None, ge=0.0, description="Impedance in ohms")
    vector_group: Optional[str] = Field(None, description="Transformer vector group")
    impedance_percent: Optional[float] = Field(None, ge=0.0, description="Transformer impedance percentage")
    line_length_km: Optional[float] = Field(None, ge=0.0, description="Line length in km")
    conductor: Optional[str] = Field(None, description="Conductor or line model")
    generator_xd: Optional[float] = Field(None, ge=0.0, description="Generator direct-axis reactance")
    load_pf: Optional[float] = Field(None, ge=0.0, le=1.0, description="Load power factor")
    active_power_kw: Optional[float] = Field(None, ge=0.0, description="Active power in kW")
    reactive_power_kvar: Optional[float] = Field(None, ge=0.0, description="Reactive power in kvar")
    grounding: Optional[str] = Field(None, description="Grounding configuration")
    short_circuit_mva: Optional[float] = Field(None, ge=0.0, description="Short-circuit level in MVA")
    tap_position: Optional[float] = Field(None, description="Transformer tap position")
    connected_to: Optional[str] = Field(None, description="Connected bus or node")
    status: str = Field("online", description="Equipment operational state")
    data_origin: MeasurementOrigin = Field("SIMULATED", description="Origin of the parameter set")


class NetworkRequest(BaseModel):
    name: str = Field(..., min_length=2, description="Digital-twin network name")
    environment: str = Field(
        "Transmission Network",
        description="Simulation environment such as transmission, distribution, substation, industrial plant, generation site, solar integration, or commercial installation",
    )
    description: Optional[str] = Field(None, description="Human readable description")
    equipment: List[EquipmentDefinition] = Field(default_factory=list, description="Network equipment list")
    assumptions: List[str] = Field(default_factory=list, description="Major assumptions and limits applied in the model")


class ScenarioRequest(BaseModel):
    name: str = Field(..., min_length=2, description="Scenario name")
    load_multiplier: float = Field(1.0, ge=0.0, le=3.0, description="Multiplier applied to load demand")
    generation_multiplier: float = Field(1.0, ge=0.0, le=3.0, description="Multiplier applied to generation output")
    fault_type: Optional[str] = Field(None, description="Electrical fault case such as AG, BC, ABG, ABC, ABCG")
    fault_location: Optional[str] = Field(None, description="Equipment or bus where a fault is introduced")
    outages: List[str] = Field(default_factory=list, description="Equipment IDs removed from service for N-1 or contingency evaluation")
    tap_adjustments: Dict[str, float] = Field(default_factory=dict, description="Transformer tap adjustments keyed by equipment ID")
    notes: Optional[str] = Field(None, description="Scenario notes")


class SimulationRequest(BaseModel):
    network: NetworkRequest = Field(..., description="Network to simulate")
    scenario: ScenarioRequest = Field(..., description="Operating scenario to run")


class MeasurementIngestionRequest(BaseModel):
    adapter: str = Field(..., description="Supported adapter such as csv, excel, comtrade, scada, pmu, modbus, iec61850, opcua, mqtt")
    source: str = Field(..., description="Source name or dataset identifier")
    records: List[Dict[str, Any]] = Field(default_factory=list, description="Measurement rows to validate and normalize")
    data_origin: MeasurementOrigin = Field("IMPORTED", description="Origin of the imported data")


class DigitalTwinHealthResponse(BaseModel):
    status: str
    engine: str
    read_only_mode: bool
    supported_environments: List[str]
    supported_adapters: List[str]
    educational_disclaimer: str


class SimulationResult(BaseModel):
    name: str
    environment: str
    engine: str
    convergence_status: str
    scenario_name: str
    bus_voltages_pu: Dict[str, float]
    branch_loading_percent: Dict[str, float]
    fault_current_ka: Dict[str, float]
    total_active_power_kw: float
    total_reactive_power_kvar: float
    total_generation_kw: float
    total_losses_kw: float
    n_minus_one_summary: List[str]
    assumptions: List[str]
    warnings: List[str]
    data_origin: str
    disclaimer: str


class MeasurementIngestionResponse(BaseModel):
    adapter: str
    source: str
    records_processed: int
    missing_measurements: int
    quality_status: str
    measurement_fields: List[str]
    data_origin: MeasurementOrigin
    warning: str


class NetworkEquipment(BaseModel):
    id: str = Field(..., description="Unique equipment identifier")
    type: str = Field(..., description="One of the supported network equipment types")
    label: str = Field(..., description="Human-readable equipment label")
    x: float = Field(100.0, description="X-coordinate in the diagram editor")
    y: float = Field(100.0, description="Y-coordinate in the diagram editor")
    properties: Dict[str, Any] = Field(default_factory=dict, description="Engineering parameters and metadata")


class NetworkConnection(BaseModel):
    source: str = Field(..., description="Source equipment node id")
    target: str = Field(..., description="Target equipment node id")
    sourceHandle: Optional[str] = Field(None, description="Source terminal")
    targetHandle: Optional[str] = Field(None, description="Target terminal")
    label: Optional[str] = Field(None, description="Optional connection label")


class NetworkDefinitionRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=200, description="Network name")
    environment: str = Field("Transmission Network", description="Network environment")
    description: Optional[str] = Field(None, description="Engineering description")
    equipment: List[NetworkEquipment] = Field(default_factory=list, description="Equipment nodes in the network")
    connections: List[NetworkConnection] = Field(default_factory=list, description="Connections between equipment nodes")
    assumptions: List[str] = Field(default_factory=list, description="Assumptions and notes for the network")


class DigitalTwinNetworkRecord(NetworkDefinitionRequest):
    id: str = Field(..., description="Persisted network identifier")
    created_at: str = Field(..., description="ISO timestamp for creation")
    updated_at: str = Field(..., description="ISO timestamp for last update")
