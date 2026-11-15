from __future__ import annotations

from typing import Dict, List, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class PerformanceAnalysisRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    load_flow_simulation_id: str = Field(..., min_length=1)
    minimum_voltage_pu: float = Field(0.95, ge=0.5, le=1.5)
    maximum_voltage_pu: float = Field(1.05, ge=0.5, le=1.5)
    warning_loading_percent: float = Field(80.0, gt=0.0, le=300.0)
    overloaded_loading_percent: float = Field(100.0, gt=0.0, le=300.0)

    @model_validator(mode="after")
    def validate_limits(self) -> "PerformanceAnalysisRequest":
        if self.minimum_voltage_pu >= self.maximum_voltage_pu:
            raise ValueError("Minimum voltage limit must be below maximum voltage limit.")
        if self.warning_loading_percent >= self.overloaded_loading_percent:
            raise ValueError("Warning loading threshold must be below overload threshold.")
        return self


class VoltageBusResult(BaseModel):
    bus_id: str
    name: str
    nominal_voltage_kv: float
    calculated_voltage_kv: float
    voltage_pu: float
    angle_deg: float
    deviation_percent: float
    status: Literal["normal", "undervoltage", "overvoltage"]


class VoltageProfileResponse(BaseModel):
    load_flow_simulation_id: str
    network_id: str
    limits_pu: Dict[str, float]
    buses: List[VoltageBusResult]
    counts: Dict[str, int]
    warnings: List[str]


class BranchUtilizationResult(BaseModel):
    branch_id: str
    name: str
    branch_type: str
    from_bus: str
    to_bus: str
    rated_capacity_mva: float
    actual_power_mva: float
    current_ka: float | None = None
    loading_percent: float
    status: Literal["normal", "warning", "overloaded"]
    active_losses_mw: float
    reactive_losses_mvar: float


class BranchAnalysisResponse(BaseModel):
    load_flow_simulation_id: str
    network_id: str
    thresholds_percent: Dict[str, float]
    branches: List[BranchUtilizationResult]
    counts: Dict[str, int]
    power_balance: Dict[str, float]
    warnings: List[str]
