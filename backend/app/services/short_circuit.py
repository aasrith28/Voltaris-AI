"""IEC 60909 short-circuit analysis using the saved-network conversion."""

from __future__ import annotations

import logging
import math
import uuid
from datetime import datetime
from typing import Any, Dict, List

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utcnow
from app.models.digital_twin import (
    DigitalTwinNetwork,
    ShortCircuitSimulation,
)
from app.schemas.digital_twin import LoadFlowRequest
from app.schemas.short_circuit import ShortCircuitRequest
from app.services import load_flow

logger = logging.getLogger(__name__)


def _record_result(record: ShortCircuitSimulation) -> Dict[str, Any]:
    result = record.result or {}
    errors = result.get("errors", [])
    if not errors and record.error_details:
        errors = [record.error_details]
    return {
        "simulation_id": record.id,
        "network_id": record.network_id,
        "fault_bus_id": record.fault_bus_id,
        "fault_type": record.fault_type,
        "status": record.status,
        "engine_version": result.get("engine_version", "unknown"),
        "input_configuration": record.configuration,
        "fault_result": result.get("fault_result"),
        "bus_results": result.get("bus_results", []),
        "assumptions": result.get("assumptions", []),
        "warnings": result.get("warnings", []),
        "errors": errors,
        "created_at": (
            record.created_at.isoformat()
            if isinstance(record.created_at, datetime)
            else str(record.created_at)
        ),
    }


async def run_short_circuit(
    db: AsyncSession,
    payload: ShortCircuitRequest,
) -> Dict[str, Any]:
    request = (
        payload
        if isinstance(payload, ShortCircuitRequest)
        else ShortCircuitRequest.model_validate(payload)
    )
    simulation_id = str(uuid.uuid4())
    network_id = request.network_id.strip()
    configuration = request.model_dump()
    record = ShortCircuitSimulation(
        id=simulation_id,
        network_id=network_id,
        fault_bus_id=request.fault_bus_id,
        fault_type=request.fault_type,
        configuration=configuration,
        status="pending",
        result=None,
        error_details=None,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)

    try:
        if load_flow.pp is None:
            raise ValueError("pandapower is not installed; short-circuit analysis cannot run.")
        network_record = await db.get(DigitalTwinNetwork, network_id)
        if network_record is None:
            raise ValueError(f"Saved network '{network_id}' was not found.")
        network = {
            "id": network_record.id,
            "name": network_record.name,
            "equipment": list(network_record.equipment or []),
            "connections": list(network_record.connections or []),
        }

        equipment, _, adjacency = load_flow._normalize_network(network)
        sources = [item for item in equipment if item["type"] in {"grid_source", "source"}]
        if len(sources) != 1:
            raise ValueError(
                "Short-circuit analysis requires exactly one external grid source."
            )
        bus_ids = {
            str(item["id"])
            for item in equipment
            if item["type"] in {"busbar", "bus"}
        }
        source_bus_id = load_flow._component_bus(
            sources[0], bus_ids, adjacency, "grid source"
        )
        if request.fault_bus_id not in bus_ids:
            raise ValueError(
                f"Faulted bus '{request.fault_bus_id}' is not a busbar in this network."
            )

        unsupported_sources = [
            item
            for item in equipment
            if item["type"] in {"generator", "solar_pv", "solar", "wind"}
        ]
        if unsupported_sources:
            ids = ", ".join(str(item["id"]) for item in unsupported_sources)
            raise ValueError(
                "Short-circuit contributions from synchronous and inverter-based "
                f"generators are not modeled yet; unsupported sources: {ids}."
            )

        source_properties = sources[0]["properties"]
        s_sc_max_mva = load_flow._number(
            source_properties,
            ("short_circuit_mva", "s_sc_max_mva"),
            f"{sources[0]['id']}.short_circuit_mva",
            minimum=0.001,
        )
        rx_max = load_flow._number(
            source_properties,
            ("rx_max", "source_rx_ratio"),
            f"{sources[0]['id']}.rx_max",
            minimum=0.0,
        )
        assert s_sc_max_mva is not None and rx_max is not None
        if rx_max > 10:
            raise ValueError(
                f"External grid '{sources[0]['id']}' rx_max must not exceed 10."
            )

        load_request = LoadFlowRequest(
            network_id=network_id,
            solver={"slack_bus_id": source_bus_id},
        )
        net, maps, conversion_warnings = load_flow.build_pandapower_network(
            network, load_request
        )
        ext_grid_index = net.ext_grid.index[0]
        net.ext_grid.at[ext_grid_index, "s_sc_max_mva"] = s_sc_max_mva
        net.ext_grid.at[ext_grid_index, "rx_max"] = rx_max

        load_flow.pp.shortcircuit.calc_sc(
            net,
            bus=maps["bus_map"][request.fault_bus_id],
            fault="3ph",
            case="max",
            lv_tol_percent=request.lv_tolerance_percent,
            r_fault_ohm=request.fault_resistance_ohm,
            x_fault_ohm=request.fault_reactance_ohm,
            check_connectivity=True,
        )
        faulted = net.res_bus_sc.loc[maps["bus_map"][request.fault_bus_id]]
        result_by_bus: List[Dict[str, Any]] = []
        for bus_id, index in maps["bus_map"].items():
            row = net.res_bus_sc.loc[index]
            nominal_kv = maps["voltage_by_bus"][bus_id]
            current_ka = float(row["ikss_ka"])
            if not math.isfinite(current_ka):
                raise ValueError(
                    f"Pandapower returned a non-finite fault current for bus '{bus_id}'."
                )
            result_by_bus.append(
                {
                    "bus_id": bus_id,
                    "nominal_voltage_kv": nominal_kv,
                    "initial_current_ka": current_ka,
                    "short_circuit_power_mva": math.sqrt(3.0)
                    * nominal_kv
                    * current_ka,
                }
            )
        fault_result = next(
            item for item in result_by_bus if item["bus_id"] == request.fault_bus_id
        )
        assumptions = [
            "IEC 60909 equivalent-voltage-source calculation using pandapower calc_sc.",
            "Maximum three-phase short-circuit current case; unsymmetrical faults are not enabled.",
            "External-grid short-circuit MVA and R/X ratio are taken from the saved source equipment.",
            "Generator and inverter-based fault-current contributions are unsupported and cause validation failure.",
            "No prefault load-flow state is used; voltage factor follows pandapower's IEC 60909 assumptions.",
        ]
        warnings = conversion_warnings + [
            "Read-only engineering simulation. Validate equipment data and study assumptions before use."
        ]
        result = {
            "engine_version": str(load_flow.pp.__version__),
            "fault_result": fault_result,
            "bus_results": result_by_bus,
            "assumptions": assumptions,
            "warnings": warnings,
            "errors": [],
        }
        record.status = "completed"
        record.result = result
        record.error_details = None
    except ValueError as exc:
        record.status = "failed"
        record.error_details = str(exc)
        record.result = {"errors": [str(exc)]}
        raise
    except Exception as exc:
        logger.exception("Short-circuit calculation failed for simulation %s", simulation_id)
        detail = "Pandapower could not calculate short-circuit current for this network and configuration."
        record.status = "failed"
        record.error_details = detail
        record.result = {"errors": [detail]}
        raise ValueError(detail) from exc
    finally:
        record.updated_at = utcnow()
        await db.commit()
        await db.refresh(record)
    return _record_result(record)


async def get_short_circuit_history(
    db: AsyncSession,
    network_id: str | None = None,
) -> List[Dict[str, Any]]:
    query = select(ShortCircuitSimulation).order_by(
        ShortCircuitSimulation.created_at.desc()
    )
    if network_id:
        query = query.where(ShortCircuitSimulation.network_id == network_id)
    rows = await db.execute(query)
    return [_record_result(record) for record in rows.scalars().all()]


async def get_short_circuit_result(
    db: AsyncSession,
    simulation_id: str,
) -> Dict[str, Any]:
    record = await db.get(ShortCircuitSimulation, simulation_id)
    if record is None:
        raise ValueError(f"Short-circuit simulation '{simulation_id}' was not found.")
    return _record_result(record)
