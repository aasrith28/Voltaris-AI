from __future__ import annotations

from typing import Any, Dict, List, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.digital_twin import LoadFlowSolverConfig


class ContingencyRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    network_id: str = Field(..., min_length=1)
    outage_equipment_id: str = Field(..., min_length=1)
    solver: LoadFlowSolverConfig = Field(default_factory=LoadFlowSolverConfig)
    warning_loading_percent: float = Field(80.0, gt=0.0, le=300.0)
    overloaded_loading_percent: float = Field(100.0, gt=0.0, le=300.0)


class N1Request(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    network_id: str = Field(..., min_length=1)
    solver: LoadFlowSolverConfig = Field(default_factory=LoadFlowSolverConfig)
    warning_loading_percent: float = Field(80.0, gt=0.0, le=300.0)
    overloaded_loading_percent: float = Field(100.0, gt=0.0, le=300.0)


class ContingencyResponse(BaseModel):
    simulation_id: str
    network_id: str
    analysis_type: str
    outage_equipment_id: str
    status: str
    convergence_status: str
    severity: str
    configuration: Dict[str, Any]
    baseline: Dict[str, Any] = Field(default_factory=dict)
    contingency: Dict[str, Any] = Field(default_factory=dict)
    violations: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
    results: List[Dict[str, Any]] = Field(default_factory=list)
    created_at: str


class N1Response(BaseModel):
    simulation_id: str
    network_id: str
    analysis_type: str
    status: str
    convergence_status: str
    severity: str
    configuration: Dict[str, Any]
    results: List[Dict[str, Any]] = Field(default_factory=list)
    created_at: str
