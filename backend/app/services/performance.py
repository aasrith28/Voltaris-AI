"""Post-process persisted converged load-flow results for network performance."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Tuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.digital_twin import DigitalTwinNetwork, LoadFlowSimulation
from app.schemas.performance import PerformanceAnalysisRequest


def _equipment_data(network: DigitalTwinNetwork) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, float]]:
    equipment_by_id: Dict[str, Dict[str, Any]] = {}
    nominal_voltage_by_bus: Dict[str, float] = {}
    for item in network.equipment or []:
        properties = {key: value for key, value in item.items() if key != "properties"}
        properties.update(item.get("properties") or {})
        item_id = str(item.get("id") or "")
        equipment_by_id[item_id] = {"item": item, "properties": properties}
        if str(item.get("type") or "").lower() in {"bus", "busbar"}:
            raw_voltage = properties.get("rated_voltage_kv")
            try:
                voltage = float(raw_voltage)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Bus '{item_id}' has no valid rated_voltage_kv.") from exc
            if not math.isfinite(voltage) or voltage <= 0:
                raise ValueError(f"Bus '{item_id}' has no valid rated_voltage_kv.")
            nominal_voltage_by_bus[item_id] = voltage
    return equipment_by_id, nominal_voltage_by_bus


async def _get_successful_results(
    db: AsyncSession,
    simulation_id: str,
) -> Tuple[LoadFlowSimulation, DigitalTwinNetwork, Dict[str, Any]]:
    simulation = await db.get(LoadFlowSimulation, simulation_id)
    if simulation is None:
        raise ValueError(f"Load-flow simulation '{simulation_id}' was not found.")
    if simulation.status != "completed" or not simulation.result:
        raise ValueError(
            "A successful load-flow result is required. Run load flow for this network first."
        )
    network = await db.get(DigitalTwinNetwork, simulation.network_id)
    if network is None:
        raise ValueError(f"Saved network '{simulation.network_id}' was not found.")
    return simulation, network, simulation.result


async def analyze_voltage_profile(
    db: AsyncSession,
    request: PerformanceAnalysisRequest,
) -> Dict[str, Any]:
    simulation, network, result = await _get_successful_results(
        db, request.load_flow_simulation_id
    )
    equipment, nominal_by_bus = _equipment_data(network)
    buses: List[Dict[str, Any]] = []
    counts = {"normal": 0, "undervoltage": 0, "overvoltage": 0}
    for bus in result.get("bus_results", []):
        bus_id = str(bus["bus_id"])
        if bus_id not in nominal_by_bus:
            raise ValueError(f"Load-flow result references unknown bus '{bus_id}'.")
        voltage_pu = float(bus["voltage_pu"])
        voltage_kv = float(bus["voltage_kv"])
        angle_deg = float(bus["angle_deg"])
        if not all(math.isfinite(value) for value in (voltage_pu, voltage_kv, angle_deg)):
            raise ValueError(f"Load-flow result contains invalid values for bus '{bus_id}'.")
        if voltage_pu < request.minimum_voltage_pu:
            status = "undervoltage"
        elif voltage_pu > request.maximum_voltage_pu:
            status = "overvoltage"
        else:
            status = "normal"
        counts[status] += 1
        item = equipment[bus_id]["item"]
        buses.append(
            {
                "bus_id": bus_id,
                "name": str(item.get("label") or bus_id),
                "nominal_voltage_kv": nominal_by_bus[bus_id],
                "calculated_voltage_kv": voltage_kv,
                "voltage_pu": voltage_pu,
                "angle_deg": angle_deg,
                "deviation_percent": (voltage_pu - 1.0) * 100.0,
                "status": status,
            }
        )
    if not buses:
        raise ValueError("The successful load-flow result contains no bus voltage results.")
    return {
        "load_flow_simulation_id": simulation.id,
        "network_id": simulation.network_id,
        "limits_pu": {
            "minimum": request.minimum_voltage_pu,
            "maximum": request.maximum_voltage_pu,
        },
        "buses": buses,
        "counts": counts,
        "warnings": [
            "Voltage limits are configurable study thresholds, not protection settings."
        ],
    }


async def analyze_branch_utilization(
    db: AsyncSession,
    request: PerformanceAnalysisRequest,
) -> Dict[str, Any]:
    simulation, network, result = await _get_successful_results(
        db, request.load_flow_simulation_id
    )
    equipment, nominal_by_bus = _equipment_data(network)
    buses_by_id = {
        str(bus["bus_id"]): bus for bus in result.get("bus_results", [])
    }
    branches: List[Dict[str, Any]] = []
    counts = {"normal": 0, "warning": 0, "overloaded": 0}
    warnings: List[str] = []
    for branch in result.get("branch_results", []):
        branch_id = str(branch["branch_id"])
        metadata = equipment.get(branch_id)
        if metadata is None:
            raise ValueError(f"Load-flow result references unknown branch '{branch_id}'.")
        properties = metadata["properties"]
        branch_type = str(branch["branch_type"])
        if branch_type == "line":
            raw_current = properties.get("rated_current_a")
            try:
                rated_current_a = float(raw_current)
            except (TypeError, ValueError) as exc:
                raise ValueError(
                    f"Line '{branch_id}' has no valid rated_current_a."
                ) from exc
            from_bus_id = str(branch["from_bus"])
            nominal_kv = nominal_by_bus.get(from_bus_id)
            if nominal_kv is None or rated_current_a <= 0 or not math.isfinite(rated_current_a):
                raise ValueError(f"Line '{branch_id}' has invalid rating data.")
            rated_capacity_mva = math.sqrt(3.0) * nominal_kv * rated_current_a / 1000.0
        elif branch_type == "transformer":
            raw_capacity = properties.get("rated_mva")
            try:
                rated_capacity_mva = float(raw_capacity)
            except (TypeError, ValueError) as exc:
                raise ValueError(
                    f"Transformer '{branch_id}' has no valid rated_mva."
                ) from exc
            if rated_capacity_mva <= 0 or not math.isfinite(rated_capacity_mva):
                raise ValueError(f"Transformer '{branch_id}' has invalid rated_mva.")
            from_bus_id = str(branch["from_bus"])
        else:
            warnings.append(
                f"Branch '{branch_id}' has unsupported result type '{branch_type}' and was not classified."
            )
            continue

        active_mw = float(branch["active_power_mw"])
        reactive_mvar = float(branch["reactive_power_mvar"])
        loading_percent = float(branch["loading_percent"])
        if not all(math.isfinite(value) for value in (active_mw, reactive_mvar, loading_percent)):
            raise ValueError(f"Load-flow result contains invalid values for branch '{branch_id}'.")
        actual_power_mva = math.hypot(active_mw, reactive_mvar)
        if loading_percent >= request.overloaded_loading_percent:
            operating_status = "overloaded"
        elif loading_percent >= request.warning_loading_percent:
            operating_status = "warning"
        else:
            operating_status = "normal"
        counts[operating_status] += 1
        from_bus = buses_by_id.get(from_bus_id)
        current_ka = None
        if from_bus and float(from_bus["voltage_kv"]) > 0:
            current_ka = actual_power_mva / (
                math.sqrt(3.0) * float(from_bus["voltage_kv"])
            )
        item = metadata["item"]
        branches.append(
            {
                "branch_id": branch_id,
                "name": str(item.get("label") or branch_id),
                "branch_type": branch_type,
                "from_bus": str(branch["from_bus"]),
                "to_bus": str(branch["to_bus"]),
                "rated_capacity_mva": rated_capacity_mva,
                "actual_power_mva": actual_power_mva,
                "current_ka": current_ka,
                "loading_percent": loading_percent,
                "status": operating_status,
                "active_losses_mw": float(branch.get("active_losses_mw", 0.0)),
                "reactive_losses_mvar": float(branch.get("reactive_losses_mvar", 0.0)),
            }
        )

    summary = result.get("generation_summary", {})
    losses = result.get("losses", {})
    generation_mw = float(summary.get("active_generation_mw", 0.0))
    demand_mw = float(summary.get("active_load_mw", 0.0))
    loss_mw = float(losses.get("active_losses_mw", 0.0))
    generation_mvar = float(summary.get("reactive_generation_mvar", 0.0))
    demand_mvar = float(summary.get("reactive_load_mvar", 0.0))
    loss_mvar = float(losses.get("reactive_losses_mvar", 0.0))
    if not all(
        math.isfinite(value)
        for value in (generation_mw, demand_mw, loss_mw, generation_mvar, demand_mvar, loss_mvar)
    ):
        raise ValueError("Load-flow result contains invalid power summary values.")
    loss_percent = loss_mw / generation_mw * 100.0 if generation_mw else 0.0
    return {
        "load_flow_simulation_id": simulation.id,
        "network_id": simulation.network_id,
        "thresholds_percent": {
            "warning": request.warning_loading_percent,
            "overloaded": request.overloaded_loading_percent,
        },
        "branches": branches,
        "counts": counts,
        "power_balance": {
            "active_generation_mw": generation_mw,
            "active_demand_mw": demand_mw,
            "active_losses_mw": loss_mw,
            "active_balance_residual_mw": generation_mw - demand_mw - loss_mw,
            "reactive_generation_mvar": generation_mvar,
            "reactive_demand_mvar": demand_mvar,
            "reactive_losses_mvar": loss_mvar,
            "reactive_balance_residual_mvar": generation_mvar - demand_mvar - loss_mvar,
            "active_loss_percent_of_generation": loss_percent,
        },
        "warnings": warnings
        + [
            "Loss percentage is total active losses divided by total active generation.",
            "Branch loading percentages are taken from the saved pandapower results; line ratings use nominal kV and rated current, transformer ratings use rated MVA.",
        ],
    }
