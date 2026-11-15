from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.digital_twin import LoadFlowSolverConfig


class ScenarioRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    network_id: str = Field(..., min_length=1)
    name: str = Field(..., min_length=2, max_length=200)
    analysis_type: Literal["load_flow", "short_circuit", "contingency"]
    load_multiplier: float = Field(1.0, ge=0.0, le=10.0)
    generator_multiplier: float = Field(1.0, ge=0.0, le=3.0)
    solver: LoadFlowSolverConfig = Field(default_factory=LoadFlowSolverConfig)
    outage_equipment_id: Optional[str] = None
    fault_bus_id: Optional[str] = None
    fault_resistance_ohm: float = Field(0.0, ge=0.0, le=1000.0)
    fault_reactance_ohm: float = Field(0.0, ge=0.0, le=1000.0)

    @model_validator(mode="after")
    def validate_analysis_inputs(self) -> "ScenarioRequest":
        if self.analysis_type == "contingency" and not self.outage_equipment_id:
            raise ValueError("An outage equipment id is required for contingency scenarios.")
        if self.analysis_type == "short_circuit" and not self.fault_bus_id:
            raise ValueError("A faulted bus id is required for short-circuit scenarios.")
        return self


class ScenarioRecord(ScenarioRequest):
    id: str
    created_at: str
    updated_at: str


class ScenarioExecutionRecord(BaseModel):
    execution_id: str
    scenario_id: str
    network_id: str
    analysis_type: str
    status: str
    result: Dict[str, Any]
    created_at: str


class ScenarioComparisonRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    execution_ids: List[str] = Field(..., min_length=2, max_length=10)


class ScenarioComparisonResponse(BaseModel):
    analysis_type: str
    executions: List[ScenarioExecutionRecord]
    comparison: Dict[str, Any]
