from __future__ import annotations

from typing import Any, Dict, List, Literal

from pydantic import BaseModel, ConfigDict, Field


class ShortCircuitRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    network_id: str = Field(..., min_length=1)
    fault_bus_id: str = Field(..., min_length=1)
    fault_type: Literal["3ph"] = Field(
        "3ph",
        description="Three-phase bolted or impedance fault; unsymmetrical faults are not enabled.",
    )
    fault_resistance_ohm: float = Field(0.0, ge=0.0, le=1000.0)
    fault_reactance_ohm: float = Field(0.0, ge=0.0, le=1000.0)
    lv_tolerance_percent: Literal[6, 10] = 10


class ShortCircuitBusResult(BaseModel):
    bus_id: str
    nominal_voltage_kv: float
    initial_current_ka: float
    short_circuit_power_mva: float


class ShortCircuitResponse(BaseModel):
    simulation_id: str
    network_id: str
    fault_bus_id: str
    fault_type: str
    status: str
    engine_version: str
    input_configuration: Dict[str, Any]
    fault_result: ShortCircuitBusResult | None = None
    bus_results: List[ShortCircuitBusResult] = Field(default_factory=list)
    assumptions: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
    created_at: str
