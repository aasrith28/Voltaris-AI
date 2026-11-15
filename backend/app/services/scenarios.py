"""Persisted engineering scenarios and isolated execution history."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Dict, List

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utcnow
from app.models.digital_twin import (
    DigitalTwinNetwork,
    DigitalTwinScenario,
    ScenarioExecution,
)
from app.schemas.contingency import ContingencyRequest
from app.schemas.digital_twin import LoadFlowRequest
from app.schemas.scenarios import ScenarioRequest
from app.schemas.short_circuit import ShortCircuitRequest
from app.services.contingency import run_contingency
from app.services.load_flow import run_load_flow
from app.services.short_circuit import run_short_circuit


def _scenario_data(record: DigitalTwinScenario) -> Dict[str, Any]:
    return {
        **(record.configuration or {}),
        "id": record.id,
        "network_id": record.network_id,
        "name": record.name,
        "analysis_type": record.analysis_type,
        "created_at": record.created_at.isoformat(),
        "updated_at": record.updated_at.isoformat(),
    }


def _execution_data(record: ScenarioExecution) -> Dict[str, Any]:
    return {
        "execution_id": record.id,
        "scenario_id": record.scenario_id,
        "network_id": record.network_id,
        "analysis_type": record.analysis_type,
        "status": record.status,
        "result": record.result,
        "created_at": record.created_at.isoformat(),
    }


async def create_scenario(
    db: AsyncSession,
    request: ScenarioRequest,
) -> Dict[str, Any]:
    network = await db.get(DigitalTwinNetwork, request.network_id)
    if network is None:
        raise ValueError(f"Saved network '{request.network_id}' was not found.")
    now = utcnow()
    record = DigitalTwinScenario(
        id=str(uuid.uuid4()),
        network_id=request.network_id,
        name=request.name,
        analysis_type=request.analysis_type,
        configuration=request.model_dump(),
        created_at=now,
        updated_at=now,
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    return _scenario_data(record)


async def list_scenarios(
    db: AsyncSession,
    network_id: str | None = None,
) -> List[Dict[str, Any]]:
    query = select(DigitalTwinScenario).order_by(DigitalTwinScenario.created_at.desc())
    if network_id:
        query = query.where(DigitalTwinScenario.network_id == network_id)
    rows = await db.execute(query)
    return [_scenario_data(record) for record in rows.scalars().all()]


async def get_scenario(db: AsyncSession, scenario_id: str) -> DigitalTwinScenario:
    record = await db.get(DigitalTwinScenario, scenario_id)
    if record is None:
        raise ValueError(f"Scenario '{scenario_id}' was not found.")
    return record


async def update_scenario(
    db: AsyncSession,
    scenario_id: str,
    request: ScenarioRequest,
) -> Dict[str, Any]:
    record = await get_scenario(db, scenario_id)
    network = await db.get(DigitalTwinNetwork, request.network_id)
    if network is None:
        raise ValueError(f"Saved network '{request.network_id}' was not found.")
    record.network_id = request.network_id
    record.name = request.name
    record.analysis_type = request.analysis_type
    record.configuration = request.model_dump()
    record.updated_at = utcnow()
    await db.commit()
    await db.refresh(record)
    return _scenario_data(record)


async def delete_scenario(db: AsyncSession, scenario_id: str) -> None:
    record = await get_scenario(db, scenario_id)
    await db.delete(record)
    await db.commit()


def _scenario_result_status(analysis_type: str, result: Dict[str, Any]) -> str:
    if analysis_type == "load_flow":
        return "completed" if result.get("status") == "completed" else "failed"
    if analysis_type == "short_circuit":
        return "completed" if result.get("status") == "completed" else "failed"
    return (
        "completed"
        if result.get("convergence_status") == "converged"
        else "unsolved"
    )


async def execute_scenario(
    db: AsyncSession,
    scenario_id: str,
) -> Dict[str, Any]:
    scenario = await get_scenario(db, scenario_id)
    configuration = ScenarioRequest.model_validate(scenario.configuration)
    network_record = await db.get(DigitalTwinNetwork, scenario.network_id)
    if network_record is None:
        raise ValueError(f"Saved network '{scenario.network_id}' was not found.")
    result: Dict[str, Any]
    try:
        if configuration.analysis_type == "load_flow":
            generator_overrides: Dict[str, float] = {}
            for item in network_record.equipment or []:
                if str(item.get("type") or "").lower() not in {
                    "generator", "solar_pv", "solar", "wind"
                }:
                    continue
                properties = dict(item.get("properties") or {})
                active_kw = properties.get("active_power_kw")
                if active_kw is not None and configuration.generator_multiplier != 1.0:
                    generator_overrides[str(item["id"])] = (
                        float(active_kw) * configuration.generator_multiplier
                    )
            load_overrides = {
                str(item["id"]): float((item.get("properties") or {})["active_power_kw"])
                for item in network_record.equipment or []
                if str(item.get("type") or "").lower() == "load"
                and (item.get("properties") or {}).get("active_power_kw") is not None
            }
            request = LoadFlowRequest(
                network_id=scenario.network_id,
                solver={
                    **configuration.solver.model_dump(),
                    "load_multiplier": configuration.load_multiplier,
                },
                input_overrides={
                    "load_active_power_kw": load_overrides,
                    "generator_active_power_kw": generator_overrides
                },
            )
            result = await run_load_flow(db, request)
        elif configuration.analysis_type == "contingency":
            request = ContingencyRequest(
                network_id=scenario.network_id,
                outage_equipment_id=configuration.outage_equipment_id,
                solver=configuration.solver,
            )
            result = await run_contingency(db, request)
        else:
            request = ShortCircuitRequest(
                network_id=scenario.network_id,
                fault_bus_id=configuration.fault_bus_id,
                fault_resistance_ohm=configuration.fault_resistance_ohm,
                fault_reactance_ohm=configuration.fault_reactance_ohm,
            )
            result = await run_short_circuit(db, request)
        execution_status = _scenario_result_status(
            configuration.analysis_type, result
        )
    except ValueError as exc:
        result = {"errors": [str(exc)]}
        execution_status = "failed"

    record = ScenarioExecution(
        id=str(uuid.uuid4()),
        scenario_id=scenario.id,
        network_id=scenario.network_id,
        analysis_type=scenario.analysis_type,
        status=execution_status,
        result=result,
        created_at=utcnow(),
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    return _execution_data(record)


async def list_scenario_executions(
    db: AsyncSession,
    scenario_id: str,
) -> List[Dict[str, Any]]:
    await get_scenario(db, scenario_id)
    rows = await db.execute(
        select(ScenarioExecution)
        .where(ScenarioExecution.scenario_id == scenario_id)
        .order_by(ScenarioExecution.created_at.desc())
    )
    return [_execution_data(record) for record in rows.scalars().all()]


def _metrics(execution: ScenarioExecution) -> Dict[str, Any]:
    result = execution.result
    if execution.analysis_type == "load_flow":
        summary = result.get("generation_summary", {})
        losses = result.get("losses", {})
        voltages = [bus["voltage_pu"] for bus in result.get("bus_results", [])]
        loadings = [branch["loading_percent"] for branch in result.get("branch_results", [])]
        return {
            "status": execution.status,
            "convergence_status": result.get("convergence_status"),
            "minimum_voltage_pu": min(voltages) if voltages else None,
            "maximum_loading_percent": max(loadings) if loadings else None,
            "active_generation_mw": summary.get("active_generation_mw"),
            "active_demand_mw": summary.get("active_load_mw"),
            "active_losses_mw": losses.get("active_losses_mw"),
            "reactive_losses_mvar": losses.get("reactive_losses_mvar"),
        }
    if execution.analysis_type == "short_circuit":
        fault = result.get("fault_result") or {}
        return {
            "status": execution.status,
            "fault_bus_id": fault.get("bus_id"),
            "initial_current_ka": fault.get("initial_current_ka"),
            "short_circuit_power_mva": fault.get("short_circuit_power_mva"),
        }
    return {
        "status": execution.status,
        "convergence_status": result.get("convergence_status"),
        "severity": result.get("severity"),
        "violation_count": len(result.get("violations", [])),
    }


async def compare_scenarios(
    db: AsyncSession,
    execution_ids: List[str],
) -> Dict[str, Any]:
    if len(set(execution_ids)) != len(execution_ids):
        raise ValueError("Scenario comparison requires distinct execution ids.")
    executions = []
    for execution_id in execution_ids:
        record = await db.get(ScenarioExecution, execution_id)
        if record is None:
            raise ValueError(f"Scenario execution '{execution_id}' was not found.")
        executions.append(record)
    analysis_types = {record.analysis_type for record in executions}
    if len(analysis_types) != 1:
        raise ValueError("Only scenarios using the same analysis type can be compared.")
    rows = [
        {
            **_execution_data(record),
            "scenario_name": (await get_scenario(db, record.scenario_id)).name,
            "metrics": _metrics(record),
        }
        for record in executions
    ]
    return {
        "analysis_type": executions[0].analysis_type,
        "executions": rows,
        "comparison": {
            "metrics_by_execution": {
                row["execution_id"]: row["metrics"] for row in rows
            }
        },
    }
