"""Isolated load-flow outage and N-1 analysis."""

from __future__ import annotations

import copy
import logging
import math
import uuid
from datetime import datetime
from typing import Any, Dict, List, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utcnow
from app.models.digital_twin import (
    ContingencySimulation,
    DigitalTwinNetwork,
)
from app.schemas.contingency import ContingencyRequest, N1Request
from app.schemas.digital_twin import LoadFlowRequest
from app.services import load_flow

logger = logging.getLogger(__name__)
OUTAGE_TYPES = {
    "line",
    "transmission_line",
    "distribution_line",
    "transformer",
    "generator",
}


def _record_result(record: ContingencySimulation) -> Dict[str, Any]:
    result = record.result or {}
    errors = result.get("errors", [])
    if not errors and record.error_details:
        errors = [record.error_details]
    return {
        "simulation_id": record.id,
        "network_id": record.network_id,
        "analysis_type": record.analysis_type,
        "outage_equipment_id": record.outage_equipment_id,
        "status": record.status,
        "convergence_status": result.get("convergence_status", "unsolved"),
        "severity": result.get("severity", "unsolved"),
        "configuration": record.configuration,
        "baseline": result.get("baseline", {}),
        "contingency": result.get("contingency", {}),
        "violations": result.get("violations", []),
        "warnings": result.get("warnings", []),
        "errors": errors,
        "results": result.get("results", []),
        "created_at": (
            record.created_at.isoformat()
            if isinstance(record.created_at, datetime)
            else str(record.created_at)
        ),
    }


def _branch_bus_connectivity(
    maps: Dict[str, Any],
    outage_id: str,
) -> bool:
    graph: Dict[str, set[str]] = {bus_id: set() for bus_id in maps["bus_ids"]}
    for branch_id, (from_bus, to_bus) in maps["branch_bus_pairs"].items():
        if (
            branch_id == outage_id
            or not maps["branch_in_service_by_id"].get(branch_id, False)
        ):
            continue
        graph[from_bus].add(to_bus)
        graph[to_bus].add(from_bus)
    reachable: set[str] = set()
    stack = [maps["source_bus_id"]]
    while stack:
        current = stack.pop()
        if current in reachable:
            continue
        reachable.add(current)
        stack.extend(graph[current] - reachable)
    return reachable == maps["bus_ids"]


def _set_outage(net: Any, item: Dict[str, Any], equipment_id: str) -> None:
    item_type = item["type"]
    table = (
        "line"
        if item_type in {"line", "transmission_line", "distribution_line"}
        else "trafo"
        if item_type == "transformer"
        else "gen"
    )
    frame = net[table]
    matches = frame.index[frame["name"].astype(str) == equipment_id]
    if len(matches) != 1:
        raise ValueError(f"Could not uniquely locate outage equipment '{equipment_id}'.")
    net[table].at[matches[0], "in_service"] = False


def _snapshot(net: Any, maps: Dict[str, Any]) -> Dict[str, Any]:
    buses, branches, generation, losses = load_flow._serialize_results(net, maps)
    return {
        "bus_results": buses,
        "branch_results": branches,
        "generation_summary": generation,
        "losses": losses,
    }


def _violations(
    snapshot: Dict[str, Any],
    warning_loading_percent: float,
    overloaded_loading_percent: float,
) -> List[str]:
    violations = []
    for bus in snapshot["bus_results"]:
        if bus["voltage_pu"] < 0.95:
            violations.append(
                f"Bus '{bus['bus_id']}' undervoltage: {bus['voltage_pu']:.4f} pu."
            )
        elif bus["voltage_pu"] > 1.05:
            violations.append(
                f"Bus '{bus['bus_id']}' overvoltage: {bus['voltage_pu']:.4f} pu."
            )
    for branch in snapshot["branch_results"]:
        if branch["loading_percent"] >= overloaded_loading_percent:
            violations.append(
                f"Branch '{branch['branch_id']}' overloaded at {branch['loading_percent']:.1f}%."
            )
        elif branch["loading_percent"] >= warning_loading_percent:
            violations.append(
                f"Branch '{branch['branch_id']}' above warning threshold at {branch['loading_percent']:.1f}%."
            )
    return violations


def _run_loadflow(net: Any, request: LoadFlowRequest, maps: Dict[str, Any]) -> Dict[str, Any]:
    load_flow.pp.runpp(
        net,
        algorithm="nr",
        init="flat",
        calculate_voltage_angles=True,
        tolerance_mva=request.solver.tolerance_mva,
        max_iteration=request.solver.max_iterations,
        enforce_q_lims=maps["q_limit_enabled"],
        check_connectivity=True,
    )
    if not net.converged:
        raise ValueError("Newton-Raphson load-flow did not converge.")
    return _snapshot(net, maps)


async def _calculate_one(
    network: Dict[str, Any],
    request: LoadFlowRequest,
    outage_id: str,
    warning_loading_percent: float,
    overloaded_loading_percent: float,
) -> Dict[str, Any]:
    equipment, equipment_by_id, _ = load_flow._normalize_network(network)
    item = equipment_by_id.get(outage_id)
    if item is None:
        raise ValueError(f"Outage equipment '{outage_id}' was not found in the network.")
    if item["type"] not in OUTAGE_TYPES:
        raise ValueError(
            f"Outage type '{item['type']}' for '{outage_id}' is unsupported."
        )
    net, maps, conversion_warnings = load_flow.build_pandapower_network(
        network, request
    )
    baseline_net = copy.deepcopy(net)
    outage_net = copy.deepcopy(net)
    try:
        baseline = _run_loadflow(baseline_net, request, maps)
    except Exception as exc:
        logger.info("Baseline load-flow did not converge for outage %s: %s", outage_id, exc)
        return {
            "convergence_status": "not_converged",
            "severity": "unsolved",
            "baseline": {},
            "contingency": {},
            "violations": [],
            "warnings": conversion_warnings,
            "errors": [
                "Baseline load-flow did not converge; contingency is not classified as safe."
            ],
        }
    if item["type"] != "generator" and not _branch_bus_connectivity(
        maps, outage_id
    ):
        return {
            "convergence_status": "islanded",
            "severity": "unsolved",
            "baseline": baseline,
            "contingency": {},
            "violations": [
                f"Outage '{outage_id}' disconnects part of the network from the slack source."
            ],
            "warnings": conversion_warnings,
            "errors": [],
        }
    _set_outage(outage_net, item, outage_id)
    try:
        contingency = _run_loadflow(outage_net, request, maps)
    except Exception as exc:
        logger.info("Outage %s did not converge: %s", outage_id, exc)
        return {
            "convergence_status": "not_converged",
            "severity": "unsolved",
            "baseline": baseline,
            "contingency": {},
            "violations": [],
            "warnings": conversion_warnings,
            "errors": ["Contingency load-flow did not converge; it is not classified as safe."],
        }

    violations = _violations(
        contingency, warning_loading_percent, overloaded_loading_percent
    )
    critical = any(
        "overloaded" in violation or "undervoltage" in violation or "overvoltage" in violation
        for violation in violations
    )
    severity = "critical" if critical else "warning" if violations else "normal"
    return {
        "convergence_status": "converged",
        "severity": severity,
        "baseline": baseline,
        "contingency": contingency,
        "violations": violations,
        "warnings": conversion_warnings
        + ["Outage was applied to an isolated in-memory network copy only."],
        "errors": [],
    }


async def run_contingency(
    db: AsyncSession,
    payload: ContingencyRequest,
    *,
    n1: bool = False,
) -> Dict[str, Any]:
    network_id = payload.network_id.strip()
    network_record = await db.get(DigitalTwinNetwork, network_id)
    if network_record is None:
        raise ValueError(f"Saved network '{network_id}' was not found.")
    network = {
        "id": network_record.id,
        "name": network_record.name,
        "equipment": list(network_record.equipment or []),
        "connections": list(network_record.connections or []),
    }
    equipment, _, _ = load_flow._normalize_network(network)
    candidates = [
        item
        for item in equipment
        if item["type"] in OUTAGE_TYPES
        and load_flow._is_in_service(item)
    ]
    if n1:
        if not candidates:
            raise ValueError("This network has no eligible N-1 outage components.")
        cases = [(str(item["id"]), item) for item in candidates]
        analysis_type = "n1"
    else:
        match = next(
            (
                item
                for item in candidates
                if str(item["id"]) == payload.outage_equipment_id
            ),
            None,
        )
        if match is None:
            raise ValueError(
                f"Equipment '{payload.outage_equipment_id}' is not an eligible in-service outage component."
            )
        cases = [(str(match["id"]), match)]
        analysis_type = "single"

    request = LoadFlowRequest(
        network_id=network_id,
        solver=payload.solver.model_dump(),
    )
    results = []
    for equipment_id, _ in cases:
        try:
            case_result = await _calculate_one(
                network,
                request,
                equipment_id,
                payload.warning_loading_percent,
                payload.overloaded_loading_percent,
            )
        except ValueError as exc:
            case_result = {
                "convergence_status": "not_converged",
                "severity": "unsolved",
                "baseline": {},
                "contingency": {},
                "violations": [],
                "warnings": [],
                "errors": [str(exc)],
            }
        results.append({"outage_equipment_id": equipment_id, **case_result})

    simulation_id = str(uuid.uuid4())
    combined = {
        "convergence_status": (
            "converged"
            if all(item["convergence_status"] == "converged" for item in results)
            else "partially_unsolved"
            if any(item["convergence_status"] == "converged" for item in results)
            else "not_converged"
        ),
        "severity": max(
            (item["severity"] for item in results),
            key={"normal": 0, "warning": 1, "critical": 2, "unsolved": 3}.get,
        ),
        "results": results,
    }
    first = results[0]
    record = ContingencySimulation(
        id=simulation_id,
        network_id=network_id,
        outage_equipment_id=first["outage_equipment_id"],
        analysis_type=analysis_type,
        configuration={
            **payload.model_dump(),
            "outage_equipment_ids": [item["outage_equipment_id"] for item in results],
        },
        status="completed",
        result=combined,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    if analysis_type == "single":
        return {
            **_record_result(record),
            "outage_equipment_id": first["outage_equipment_id"],
            "baseline": first["baseline"],
            "contingency": first["contingency"],
            "violations": first["violations"],
            "warnings": first["warnings"],
            "errors": first["errors"],
            "severity": first["severity"],
            "convergence_status": first["convergence_status"],
        }
    return {**_record_result(record), "results": results}


async def get_contingency_history(
    db: AsyncSession,
    network_id: str | None = None,
) -> List[Dict[str, Any]]:
    query = select(ContingencySimulation).order_by(
        ContingencySimulation.created_at.desc()
    )
    if network_id:
        query = query.where(ContingencySimulation.network_id == network_id)
    rows = await db.execute(query)
    return [_record_result(record) for record in rows.scalars().all()]
