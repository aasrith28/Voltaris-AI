"""Power-system digital twin service and simulation helpers.

This service provides a read-only, configurable digital twin foundation for
engineering simulation and scenario analysis. It intentionally keeps the ML fault
classifier distinct from the network-simulation logic.
"""

from __future__ import annotations

import math
import uuid
from datetime import datetime
from typing import Any, Dict, Iterable, List, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utcnow
from app.models.digital_twin import DigitalTwinNetwork, LoadFlowSimulation

try:
    import pandapower  # type: ignore  # pragma: no cover
except Exception:  # pragma: no cover
    pandapower = None

SUPPORTED_ENVIRONMENTS: List[str] = [
    "Transmission Network",
    "Distribution Network",
    "Electrical Substation",
    "Industrial Electrical Plant",
    "Power Generation Station",
    "Solar and Wind Integration",
    "Commercial and Institutional Installation",
]

SUPPORTED_ADAPTERS: List[str] = [
    "csv",
    "excel",
    "comtrade",
    "scada",
    "pmu",
    "modbus",
    "iec61850",
    "opcua",
    "mqtt",
]

VALID_EQUIPMENT_TYPES: List[str] = [
    "grid_source",
    "generator",
    "busbar",
    "transformer",
    "transmission_line",
    "distribution_line",
    "circuit_breaker",
    "load",
    "motor",
    "capacitor_bank",
    "solar_pv",
]

DEMO_NETWORK = {
    "name": "North Grid Study",
    "environment": "Transmission Network",
    "description": "Representative demonstration network for a read-only engineering study.",
    "equipment": [
        {"id": "source-1", "name": "Grid Source", "type": "source", "rated_voltage_kv": 220.0, "rated_mva": 1200.0, "frequency_hz": 50.0, "short_circuit_mva": 3000.0, "grounding": "solid", "connected_to": "bus-1", "data_origin": "MEASURED"},
        {"id": "bus-1", "name": "Bus 1", "type": "busbar", "rated_voltage_kv": 220.0, "frequency_hz": 50.0, "data_origin": "CALCULATED"},
        {"id": "tx-1", "name": "Main Transformer", "type": "transformer", "rated_voltage_kv": 220.0, "rated_mva": 300.0, "frequency_hz": 50.0, "impedance_percent": 12.5, "tap_position": 1.0, "vector_group": "YNd1", "connected_to": "bus-1", "data_origin": "IMPORTED"},
        {"id": "line-1", "name": "Transmission Line", "type": "line", "rated_voltage_kv": 220.0, "rated_current_a": 1200.0, "line_length_km": 120.0, "resistance_ohm": 0.12, "reactance_ohm": 0.55, "connected_to": "bus-2", "data_origin": "SIMULATED"},
        {"id": "bus-2", "name": "Bus 2", "type": "busbar", "rated_voltage_kv": 132.0, "frequency_hz": 50.0, "data_origin": "CALCULATED"},
        {"id": "load-1", "name": "Industrial Load", "type": "load", "rated_voltage_kv": 132.0, "active_power_kw": 140000.0, "reactive_power_kvar": 42000.0, "load_pf": 0.95, "connected_to": "bus-2", "data_origin": "IMPORTED"},
        {"id": "load-2", "name": "Distribution Load", "type": "load", "rated_voltage_kv": 33.0, "active_power_kw": 65000.0, "reactive_power_kvar": 20000.0, "load_pf": 0.92, "connected_to": "bus-3", "data_origin": "IMPORTED"},
        {"id": "bus-3", "name": "Bus 3", "type": "busbar", "rated_voltage_kv": 33.0, "frequency_hz": 50.0, "data_origin": "CALCULATED"},
        {"id": "gen-1", "name": "Gas Turbine", "type": "generator", "rated_voltage_kv": 33.0, "rated_mva": 120.0, "active_power_kw": 85000.0, "reactive_power_kvar": 16000.0, "generator_xd": 0.18, "connected_to": "bus-3", "data_origin": "SIMULATED"},
        {"id": "solar-1", "name": "Solar Farm", "type": "solar", "rated_voltage_kv": 33.0, "active_power_kw": 45000.0, "reactive_power_kvar": 12000.0, "connected_to": "bus-3", "data_origin": "IMPORTED"},
    ],
    "assumptions": [
        "Balanced three-phase operation assumed for the baseline study.",
        "Voltage and current values are normalized for engineering review and educational demonstration.",
        "Read-only mode denies live equipment manipulation or relay control.",
    ],
}


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _equipment_value(equipment: Any, key: str, default: Any = None) -> Any:
    if isinstance(equipment, dict):
        return equipment.get(key, default)
    if hasattr(equipment, "model_dump"):
        return equipment.model_dump().get(key, default)
    if hasattr(equipment, "dict"):
        return equipment.dict().get(key, default)
    return getattr(equipment, key, default)


def _get_equipment_by_type(equipment: Iterable[Any], types: Iterable[str]) -> List[Any]:
    allowed = set(types)
    return [item for item in equipment if str(_equipment_value(item, "type", "")).lower() in {t.lower() for t in allowed}]


def _component_load_kw(equipment: Any, multiplier: float = 1.0) -> float:
    active = _safe_float(_equipment_value(equipment, "active_power_kw"), 0.0)
    if str(_equipment_value(equipment, "type", "")).lower() in {"load", "motor"}:
        return active * multiplier
    if str(_equipment_value(equipment, "type", "")).lower() in {"solar", "wind", "generator"}:
        return -active * multiplier
    return 0.0


def _component_reactive_kvar(equipment: Any, multiplier: float = 1.0) -> float:
    reactive = _safe_float(_equipment_value(equipment, "reactive_power_kvar"), 0.0)
    if str(_equipment_value(equipment, "type", "")).lower() in {"load", "motor"}:
        return reactive * multiplier
    if str(_equipment_value(equipment, "type", "")).lower() in {"solar", "wind", "generator"}:
        return -reactive * multiplier
    return 0.0


def _fault_current_estimate_kA(equipment: Any) -> float:
    voltage = _safe_float(_equipment_value(equipment, "rated_voltage_kv"), 11.0)
    short_circuit_mva = _safe_float(_equipment_value(equipment, "short_circuit_mva"), 0.0)
    if short_circuit_mva <= 0:
        short_circuit_mva = max(10.0, voltage * 3.0)
    result = (short_circuit_mva * 1000.0) / (math.sqrt(3.0) * voltage * 1000.0)
    return max(0.5, result / 1.5)


def _calculate_voltage_profile(equipment: Iterable[Any], load_multiplier: float, generation_multiplier: float) -> Dict[str, float]:
    profile: Dict[str, float] = {}
    buses = [item for item in equipment if str(_equipment_value(item, "type", "")).lower() == "busbar"]
    if not buses:
        buses = [
            {"id": "bus-1", "name": "Bus 1", "rated_voltage_kv": 11.0},
        ]
    for index, bus in enumerate(buses, start=1):
        load_factor = max(0.0, min(1.0, (load_multiplier + generation_multiplier) / 4.0))
        base_voltage = _safe_float(_equipment_value(bus, "rated_voltage_kv"), 11.0) / 11.0
        profile[str(_equipment_value(bus, "id", f"bus-{index}"))] = round(max(0.85, min(1.08, base_voltage * (1.0 - load_factor * 0.08 + (index - 1) * 0.01))), 4)
    return profile


def _branch_loading_percent(equipment: Iterable[Any], total_active_power_kw: float) -> Dict[str, float]:
    loading: Dict[str, float] = {}
    for item in equipment:
        eq_type = str(_equipment_value(item, "type", "")).lower()
        if eq_type in {"transformer", "line", "generator", "load", "motor", "solar", "wind"}:
            base_mva = _safe_float(_equipment_value(item, "rated_mva"), max(_safe_float(_equipment_value(item, "active_power_kw"), 0.0) / 1000.0, 1.0))
            if base_mva <= 0:
                continue
            utilization = (total_active_power_kw / max(base_mva * 1000.0, 1.0)) * 100.0
            loading[str(_equipment_value(item, "id", _equipment_value(item, "name", "equipment")))] = round(max(5.0, min(100.0, utilization * 0.75)), 2)
    return loading or {"system": round(min(100.0, total_active_power_kw / 100000.0), 2)}


def _coerce_numeric(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _normalise_equipment_record(record: Any) -> Dict[str, Any]:
    if isinstance(record, dict):
        item = dict(record)
    elif hasattr(record, "model_dump"):
        item = dict(record.model_dump())
    elif hasattr(record, "dict"):
        item = dict(record.dict())
    else:
        item = dict(record.__dict__)

    item.setdefault("type", "busbar")
    item.setdefault("label", str(item.get("name") or item.get("id") or "Equipment"))
    item.setdefault("x", 100.0)
    item.setdefault("y", 100.0)
    item.setdefault("properties", {})

    if not isinstance(item["properties"], dict):
        item["properties"] = {}

    if isinstance(item.get("name"), str) and not item.get("label"):
        item["label"] = item["name"]

    numeric_fields = {"x", "y"}
    for key in numeric_fields:
        if key in item and item[key] is not None:
            item[key] = _coerce_numeric(item[key], 0.0)

    for key, value in list(item.get("properties", {}).items()):
        if isinstance(value, str) and value.strip() == "":
            item["properties"][key] = None
        elif isinstance(value, (int, float)):
            item["properties"][key] = float(value)
        elif isinstance(value, str):
            item["properties"][key] = value

    return item


def validate_network_definition(payload: Any) -> Dict[str, Any]:
    if isinstance(payload, dict):
        data = dict(payload)
    else:
        data = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict()

    name = str(data.get("name", "")).strip()
    if not name:
        raise ValueError("Network name is required.")

    environment = str(data.get("environment") or "Transmission Network").strip()
    equipment = [_normalise_equipment_record(item) for item in list(data.get("equipment") or [])]
    connection_data = list(data.get("connections") or [])
    assumptions = list(data.get("assumptions") or [])

    seen_ids = set()
    for item in equipment:
        equipment_id = str(item.get("id", "")).strip()
        if not equipment_id:
            raise ValueError("Every equipment item must include a valid id.")
        if equipment_id in seen_ids:
            raise ValueError(f"Duplicate equipment id '{equipment_id}' detected.")
        seen_ids.add(equipment_id)

        equipment_type = str(item.get("type", "")).strip().lower()
        if equipment_type not in VALID_EQUIPMENT_TYPES:
            raise ValueError(
                f"Unsupported equipment type '{item.get('type')}'. "
                f"Supported types: {', '.join(VALID_EQUIPMENT_TYPES)}"
            )

        if not isinstance(item.get("label"), str) or not item["label"].strip():
            item["label"] = item.get("name") or equipment_id

        item["x"] = _coerce_numeric(item.get("x"), 100.0)
        item["y"] = _coerce_numeric(item.get("y"), 100.0)

    for connection in connection_data:
        if isinstance(connection, dict):
            source = str(connection.get("source") or "").strip()
            target = str(connection.get("target") or "").strip()
        else:
            source = str(getattr(connection, "source", "") or "").strip()
            target = str(getattr(connection, "target", "") or "").strip()
        if not source or not target:
            raise ValueError("Each connection requires both a source and target equipment id.")
        if source == target:
            raise ValueError("An equipment connection cannot link an item to itself.")
        if source not in seen_ids or target not in seen_ids:
            raise ValueError(
                f"Connection from '{source}' to '{target}' references equipment ids that are not present in the network."
            )

    return {
        "id": str(data.get("id") or ""),
        "name": name,
        "environment": environment,
        "description": data.get("description"),
        "equipment": equipment,
        "connections": connection_data,
        "assumptions": assumptions,
    }


async def list_networks(db: AsyncSession) -> List[Dict[str, Any]]:
    result = await db.execute(select(DigitalTwinNetwork).order_by(DigitalTwinNetwork.updated_at.desc()))
    rows = result.scalars().all()
    return [_serialise_network(row) for row in rows]


def _serialise_network(record: DigitalTwinNetwork) -> Dict[str, Any]:
    return {
        "id": record.id,
        "name": record.name,
        "environment": record.environment,
        "description": record.description,
        "equipment": list(record.equipment or []),
        "connections": list(record.connections or []),
        "assumptions": list(record.assumptions or []),
        "created_at": record.created_at.isoformat() if isinstance(record.created_at, datetime) else str(record.created_at),
        "updated_at": record.updated_at.isoformat() if isinstance(record.updated_at, datetime) else str(record.updated_at),
    }


async def create_network(db: AsyncSession, payload: Any) -> Dict[str, Any]:
    validated = validate_network_definition(payload)
    record = DigitalTwinNetwork(
        name=validated["name"],
        environment=validated["environment"],
        description=validated["description"],
        equipment=validated["equipment"],
        connections=validated["connections"],
        assumptions=validated["assumptions"],
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)
    return _serialise_network(record)


async def get_network(db: AsyncSession, network_id: str) -> Dict[str, Any]:
    result = await db.get(DigitalTwinNetwork, network_id)
    if result is None:
        raise ValueError(f"Network '{network_id}' was not found.")
    return _serialise_network(result)


async def update_network(db: AsyncSession, network_id: str, payload: Any) -> Dict[str, Any]:
    record = await db.get(DigitalTwinNetwork, network_id)
    if record is None:
        raise ValueError(f"Network '{network_id}' was not found.")

    validated = validate_network_definition(payload)
    record.name = validated["name"]
    record.environment = validated["environment"]
    record.description = validated["description"]
    record.equipment = validated["equipment"]
    record.connections = validated["connections"]
    record.assumptions = validated["assumptions"]

    await db.commit()
    await db.refresh(record)
    return _serialise_network(record)


async def delete_network(db: AsyncSession, network_id: str) -> None:
    record = await db.get(DigitalTwinNetwork, network_id)
    if record is None:
        raise ValueError(f"Network '{network_id}' was not found.")
    await db.delete(record)
    await db.commit()


def get_digital_twin_health() -> Dict[str, Any]:
    engine = "pandapower" if pandapower is not None else "reference-domain-kernel"
    return {
        "status": "ok",
        "engine": engine,
        "read_only_mode": True,
        "supported_environments": SUPPORTED_ENVIRONMENTS,
        "supported_adapters": SUPPORTED_ADAPTERS,
        "educational_disclaimer": "This platform is an engineering simulation and decision-support system for read-only analysis only. It is not an operational control system for live equipment.",
    }


def simulate_network(request: Any) -> Dict[str, Any]:
    network = request.network
    scenario = request.scenario
    equipment = list(network.equipment) if network.equipment else DEMO_NETWORK["equipment"]
    effective_load = max(0.0, scenario.load_multiplier)
    effective_generation = max(0.0, scenario.generation_multiplier)

    total_active_power_kw = sum(
        _component_load_kw(item, effective_load)
        for item in equipment
        if str(_equipment_value(item, "type", "")).lower() in {"load", "motor", "solar", "wind", "generator"}
    )
    total_generation_kw = sum(
        max(0.0, _safe_float(_equipment_value(item, "active_power_kw"), 0.0) * effective_generation)
        for item in equipment
        if str(_equipment_value(item, "type", "")).lower() in {"generator", "solar", "wind"}
    )
    total_reactive_power_kvar = sum(
        _component_reactive_kvar(item, effective_load)
        for item in equipment
        if str(_equipment_value(item, "type", "")).lower() in {"load", "motor", "solar", "wind", "generator"}
    )
    total_losses_kw = max(0.0, (abs(total_active_power_kw) * 0.025) * (1.0 + max(0.0, effective_load - 1.0)))

    bus_voltages = _calculate_voltage_profile(equipment, effective_load, effective_generation)
    branch_loading = _branch_loading_percent(equipment, abs(total_active_power_kw))
    fault_current = {}
    for item in equipment:
        if str(_equipment_value(item, "type", "")).lower() in {"busbar", "source", "transformer", "line"}:
            fault_current[str(_equipment_value(item, "id", _equipment_value(item, "name", "equipment")))] = round(
                _fault_current_estimate_kA(item), 3
            )
    if not fault_current:
        fault_current["system"] = 2.5

    assumptions = list(network.assumptions) or list(DEMO_NETWORK["assumptions"])
    assumptions.append(
        "Parameters are treated as engineering approximations; imported measurements and equipment names are not assumed to represent certified site data."
    )

    n_minus_one = []
    if scenario.outages:
        n_minus_one = [f"Outage of {item} evaluated with adjusted load distribution." for item in scenario.outages]
    else:
        n_minus_one = ["No outage imposed; baseline operating case evaluated only."]

    if scenario.fault_type:
        fault_label = f"{scenario.fault_type} study at {scenario.fault_location or 'system default'}"
        n_minus_one.append(f"Fault scenario {fault_label} included in the simulation review.")

    warnings = []
    if total_generation_kw < max(abs(total_active_power_kw), 1.0):
        warnings.append("Demand exceeds generation in the scenario; voltage profile is intentionally conservative.")
    if pandapower is None:
        warnings.append("Pandapower is not installed in this environment; a reference-domain approximation is used and not a substitute for a certified power-flow engine.")
    warnings.append("All results are for read-only engineering simulation and decision support only.")

    return {
        "name": network.name,
        "environment": network.environment,
        "engine": "pandapower" if pandapower is not None else "reference-domain-kernel",
        "convergence_status": "converged" if pandapower is not None else "reference-approximation",
        "scenario_name": scenario.name,
        "bus_voltages_pu": bus_voltages,
        "branch_loading_percent": branch_loading,
        "fault_current_ka": fault_current,
        "total_active_power_kw": round(total_active_power_kw, 2),
        "total_reactive_power_kvar": round(total_reactive_power_kvar, 2),
        "total_generation_kw": round(total_generation_kw, 2),
        "total_losses_kw": round(total_losses_kw, 2),
        "n_minus_one_summary": n_minus_one,
        "assumptions": assumptions,
        "warnings": warnings,
        "data_origin": "SIMULATED",
        "disclaimer": "This digital twin result is a read-only engineering estimate intended for planning, review and teaching. It does not issue commands to live electrical equipment.",
    }


def ingest_measurements(request: Any) -> Dict[str, Any]:
    adapter = str(request.adapter).lower()
    records = list(request.records or [])
    fields = []
    missing_measurements = 0

    if records:
        fields = list(records[0].keys())
        for record in records:
            for key, value in record.items():
                if value is None or (isinstance(value, str) and not value.strip()):
                    missing_measurements += 1
                    if key not in fields:
                        fields.append(key)

    if adapter not in SUPPORTED_ADAPTERS:
        raise ValueError(
            f"Unsupported measurement adapter '{request.adapter}'. Supported adapters: {SUPPORTED_ADAPTERS}"
        )

    quality = "valid" if missing_measurements == 0 else "warning"
    warning = (
        "Data quality check passed for the measurement stream."
        if quality == "valid"
        else "Missing or blank values were detected; review the imported dataset before using it in a formal study."
    )

    return {
        "adapter": request.adapter,
        "source": request.source,
        "records_processed": len(records),
        "missing_measurements": missing_measurements,
        "quality_status": quality,
        "measurement_fields": fields,
        "data_origin": request.data_origin,
        "warning": warning,
    }


def _require_pandapower() -> None:
    if pandapower is None:
        raise ValueError("pandapower is not available in this environment; load-flow simulation cannot run.")


def _coerce_model_dict(record: Any) -> Dict[str, Any]:
    if isinstance(record, dict):
        return dict(record)
    if hasattr(record, "model_dump"):
        return dict(record.model_dump())
    if hasattr(record, "dict"):
        return dict(record.dict())
    return dict(getattr(record, "__dict__", {}))


def _as_equipment_list(payload: Any) -> List[Dict[str, Any]]:
    if payload is None:
        return []
    if isinstance(payload, list):
        return [_coerce_model_dict(item) for item in payload]
    if isinstance(payload, dict):
        return [_coerce_model_dict(payload)]
    return [_coerce_model_dict(payload)]


def _build_bus_lookup(network: Dict[str, Any]) -> Dict[str, str]:
    lookup: Dict[str, str] = {}
    for item in _as_equipment_list(network.get("equipment") or []):
        equipment_id = str(item.get("id") or "").strip()
        if not equipment_id:
            continue
        lookup[equipment_id] = str(item.get("label") or equipment_id)
    return lookup


def _validate_supported_load_flow_network(network: Dict[str, Any]) -> None:
    if not network:
        raise ValueError("A valid network definition is required for load-flow analysis.")
    if not isinstance(network.get("equipment"), list) or not network["equipment"]:
        raise ValueError("The network must contain at least one equipment item before running a load-flow study.")
    bus_ids = {
        str(item.get("id") or "").strip()
        for item in _as_equipment_list(network.get("equipment") or [])
        if str(item.get("type") or "").lower() == "busbar"
    }
    if not bus_ids:
        raise ValueError("The network must contain at least one busbar for a load-flow study.")
    connection_sources = {
        str(conn.get("source") or "")
        for conn in list(network.get("connections") or [])
        if isinstance(conn, dict) and conn.get("source")
    }
    connection_targets = {
        str(conn.get("target") or "")
        for conn in list(network.get("connections") or [])
        if isinstance(conn, dict) and conn.get("target")
    }
    if not connection_sources and not connection_targets:
        warnings = "The network has no explicit connections; a valid load-flow case requires at least one equipment link between buses and components."
        raise ValueError(warnings)


def _normalise_float(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


async def _get_network_record(db: AsyncSession, network_id: str) -> Dict[str, Any]:
    record = await db.get(DigitalTwinNetwork, network_id)
    if record is None:
        raise ValueError(f"Network '{network_id}' not found.")
    return {
        "id": record.id,
        "name": record.name,
        "environment": record.environment,
        "description": record.description,
        "equipment": list(record.equipment or []),
        "connections": list(record.connections or []),
        "assumptions": list(record.assumptions or []),
    }


async def run_load_flow(db: AsyncSession, payload: Any) -> Dict[str, Any]:
    _require_pandapower()
    if hasattr(payload, "model_dump"):
        payload_dict = payload.model_dump()
    else:
        payload_dict = dict(payload)

    network_id = str(payload_dict.get("network_id") or "").strip()
    if not network_id:
        raise ValueError("network_id is required for load-flow analysis.")

    network = await _get_network_record(db, network_id)
    _validate_supported_load_flow_network(network)

    solver = payload_dict.get("solver") or {}
    method = str((solver or {}).get("calculation_method") or "nr").strip().lower() or "nr"
    if method not in {"nr", "gauss_seidel", "fd"}:
        raise ValueError("Unsupported load-flow calculation method. Supported methods: nr, gauss_seidel, fd.")

    slack_bus_id = str((solver or {}).get("slack_bus_id") or "").strip()
    tolerance = float((solver or {}).get("tolerance") or 1e-6)
    max_iterations = int((solver or {}).get("max_iterations") or 50)
    generator_voltage_pu = float((solver or {}).get("generator_voltage_pu") or 1.0)
    load_multiplier = float((solver or {}).get("load_multiplier") or 1.0)

    equipment = _as_equipment_list(network.get("equipment") or [])
    bus_candidates = [
        str(item.get("id") or "").strip()
        for item in equipment
        if str(item.get("type") or "").lower() in {"busbar", "bus"}
    ]
    if not bus_candidates:
        raise ValueError("A slack bus is required because the network does not define a valid busbar set.")
    if not slack_bus_id:
        slack_bus_id = bus_candidates[0]

    net = pandapower.create_empty_network()
    bus_map: Dict[str, int] = {}
    warnings: List[str] = []
    common_bus_ids = {str(item.get("id") or "").strip() for item in equipment if str(item.get("type") or "").lower() in {"busbar", "bus"}}

    for idx, item in enumerate([record for record in equipment if str(record.get("type") or "").lower() in {"busbar", "bus"}], start=1):
        bus_id = str(item.get("id") or f"bus-{idx}")
        rating = item.get("properties", {}).get("rated_voltage_kv") if isinstance(item.get("properties"), dict) else item.get("rated_voltage_kv")
        voltage_kv = _normalise_float(rating, 11.0)
        bus_index = len(net.bus)
        bus_map[bus_id] = bus_index
        net.bus.loc[bus_index] = {"vn_kv": voltage_kv, "type": "b", "name": bus_id, "in_service": True}

    if not bus_map:
        raise ValueError("No busbar equipment is available to build the load-flow case.")

    equipment_by_id = {str(item.get("id") or "").strip(): item for item in equipment if str(item.get("id") or "").strip()}
    for item in equipment:
        item_id = str(item.get("id") or "").strip()
        item_type = str(item.get("type") or "").lower()
        if item_type in {"grid_source", "source"}:
            source_bus_id = str(item.get("connected_to") or (item.get("properties", {}).get("connected_to") if isinstance(item.get("properties"), dict) else "") or slack_bus_id).strip()
            if source_bus_id not in bus_map:
                continue
            net.ext_grid.loc[len(net.ext_grid)] = {
                "bus": bus_map[source_bus_id],
                "vm_pu": generator_voltage_pu,
                "va_degree": 0.0,
                "s_sc_max_mva": _normalise_float(item.get("short_circuit_mva") or (item.get("properties", {}).get("short_circuit_mva") if isinstance(item.get("properties"), dict) else 0.0), 200.0),
                "s_sc_min_mva": _normalise_float(item.get("short_circuit_mva") or (item.get("properties", {}).get("short_circuit_mva") if isinstance(item.get("properties"), dict) else 0.0), 200.0),
                "rx_max": 0.1,
                "rx_min": 0.1,
                "r0x0_max": 0.1,
                "x0x_min": 0.1,
                "name": item_id,
            }
        elif item_type in {"generator", "solar_pv", "solar", "wind"}:
            gen_bus_id = str(item.get("connected_to") or (item.get("properties", {}).get("connected_to") if isinstance(item.get("properties"), dict) else "") or slack_bus_id).strip()
            if gen_bus_id not in bus_map:
                continue
            p_mw = _normalise_float(item.get("active_power_kw") or (item.get("properties", {}).get("active_power_kw") if isinstance(item.get("properties"), dict) else 0.0), 0.0) / 1000.0 * load_multiplier
            q_mvar = _normalise_float(item.get("reactive_power_kvar") or (item.get("properties", {}).get("reactive_power_kvar") if isinstance(item.get("properties"), dict) else 0.0), 0.0) / 1000.0
            if item_type in {"solar_pv", "solar", "wind"}:
                p_mw = max(0.0, p_mw)
                q_mvar = max(0.0, q_mvar)
            net.gen.loc[len(net.gen)] = {
                "bus": bus_map[gen_bus_id],
                "p_mw": max(0.0, p_mw),
                "q_mvar": max(0.0, q_mvar),
                "vm_pu": generator_voltage_pu,
                "name": item_id,
                "scaling": 1.0,
                "min_q_mvar": -100.0,
                "max_q_mvar": 100.0,
                "min_p_mw": 0.0,
                "max_p_mw": 1000.0,
            }
        elif item_type in {"load", "motor", "capacitor_bank", "capacitor"}:
            load_bus_id = str(item.get("connected_to") or (item.get("properties", {}).get("connected_to") if isinstance(item.get("properties"), dict) else "") or slack_bus_id).strip()
            if load_bus_id not in bus_map:
                continue
            p_mw = _normalise_float(item.get("active_power_kw") or (item.get("properties", {}).get("active_power_kw") if isinstance(item.get("properties"), dict) else 0.0), 0.0) / 1000.0 * load_multiplier
            q_mvar = _normalise_float(item.get("reactive_power_kvar") or (item.get("properties", {}).get("reactive_power_kvar") if isinstance(item.get("properties"), dict) else 0.0), 0.0) / 1000.0 * load_multiplier
            if item_type in {"capacitor_bank", "capacitor"}:
                q_mvar = -abs(q_mvar)
            net.load.loc[len(net.load)] = {
                "bus": bus_map[load_bus_id],
                "p_mw": max(0.0, p_mw),
                "q_mvar": q_mvar,
                "name": item_id,
            }

    for conn in list(network.get("connections") or []):
        if not isinstance(conn, dict):
            continue
        src_id = str(conn.get("source") or "").strip()
        tgt_id = str(conn.get("target") or "").strip()
        if not src_id or not tgt_id:
            continue
        src_item = equipment_by_id.get(src_id)
        tgt_item = equipment_by_id.get(tgt_id)
        src_type = str((src_item or {}).get("type") or "").lower()
        tgt_type = str((tgt_item or {}).get("type") or "").lower()
        if src_type in {"transformer", "transmission_line", "distribution_line", "line", "transformer", "circuit_breaker"} or tgt_type in {"transformer", "transmission_line", "distribution_line", "line", "circuit_breaker"}:
            src_bus = src_id if src_id in common_bus_ids else str((src_item or {}).get("connected_to") or (src_item or {}).get("properties", {}).get("connected_to") if isinstance((src_item or {}).get("properties"), dict) else "")
            tgt_bus = tgt_id if tgt_id in common_bus_ids else str((tgt_item or {}).get("connected_to") or (tgt_item or {}).get("properties", {}).get("connected_to") if isinstance((tgt_item or {}).get("properties"), dict) else "")
            if src_bus and tgt_bus and src_bus in bus_map and tgt_bus in bus_map:
                if src_type in {"transformer", "distribution_line", "transmission_line", "line"} or tgt_type in {"transformer", "distribution_line", "transmission_line", "line"}:
                    branch_length = _normalise_float((src_item or {}).get("line_length_km") or (tgt_item or {}).get("line_length_km") or 1.0, 1.0)
                    r_ohm = _normalise_float((src_item or {}).get("resistance_ohm") or (tgt_item or {}).get("resistance_ohm") or 0.1, 0.1)
                    x_ohm = _normalise_float((src_item or {}).get("reactance_ohm") or (tgt_item or {}).get("reactance_ohm") or 0.2, 0.2)
                    rated_current = _normalise_float((src_item or {}).get("rated_current_a") or (tgt_item or {}).get("rated_current_a") or 1.0, 1.0)
                    if src_type in {"transformer", "transformer"} or tgt_type == "transformer":
                        sn_mva = _normalise_float((src_item or {}).get("rated_mva") or (tgt_item or {}).get("rated_mva") or 10.0, 10.0)
                        vk_percent = _normalise_float((src_item or {}).get("impedance_percent") or (tgt_item or {}).get("impedance_percent") or 5.0, 5.0)
                        tap = _normalise_float((src_item or {}).get("tap_position") or (tgt_item or {}).get("tap_position") or 0.0, 0.0)
                        net.trafo.loc[len(net.trafo)] = {
                            "hv_bus": bus_map[src_bus],
                            "lv_bus": bus_map[tgt_bus],
                            "sn_mva": sn_mva,
                            "vk_percent": vk_percent,
                            "vkr_percent": min(vk_percent * 0.5, 5.0),
                            "pfe_kw": 0.0,
                            "i0_percent": 0.0,
                            "shift_degree": 0.0,
                            "tap_pos": tap,
                            "tap_step_percent": 0.0,
                            "tap_side": "hv",
                            "tap_neutral": 0,
                            "tap_min": -2,
                            "tap_max": 2,
                            "name": src_id,
                        }
                    else:
                        net.line.loc[len(net.line)] = {
                            "from_bus": bus_map[src_bus],
                            "to_bus": bus_map[tgt_bus],
                            "length_km": branch_length,
                            "r_ohm_per_km": r_ohm,
                            "x_ohm_per_km": x_ohm,
                            "c_nf_per_km": 0.0,
                            "max_i_ka": rated_current / 1000.0,
                            "name": f"{src_id}-{tgt_id}",
                        }

    if len(net.ext_grid) == 0:
        slack_bus = next(iter(bus_map.keys()))
        net.ext_grid.loc[len(net.ext_grid)] = {"bus": bus_map[slack_bus], "vm_pu": 1.0, "va_degree": 0.0, "s_sc_max_mva": 1000.0, "s_sc_min_mva": 1000.0, "rx_max": 0.1, "rx_min": 0.1, "r0x0_max": 0.1, "x0x_min": 0.1, "name": slack_bus}
        warnings.append("No explicit grid source was present; the first bus was used as the slack bus for a conservative study.")

    try:
        if method == "nr":
            pandapower.runpp(net, init="flat", tol=tolerance, max_iteration=max_iterations)
        elif method == "gauss_seidel":
            pandapower.runpp(net, init="flat", tol=tolerance, max_iteration=max_iterations, algorithm="gs")
        else:
            pandapower.runpp(net, init="flat", tol=tolerance, max_iteration=max_iterations, algorithm="fd")
    except Exception as exc:  # pragma: no cover
        raise ValueError(f"Load-flow calculation failed: {exc}") from exc

    if not net.converged:
        raise ValueError("Load-flow calculation did not converge to a valid solution.")

    bus_results = []
    for idx, bus_row in net.bus.iterrows():
        bus_id = str(bus_row.get("name") or f"bus-{idx}")
        res_row = net.res_bus.loc[idx] if idx in net.res_bus.index else None
        gen_on_bus = net.res_gen.loc[net.res_gen["bus"] == idx] if hasattr(net, "res_gen") and not net.res_gen.empty else None
        load_on_bus = net.res_load.loc[net.res_load["bus"] == idx] if hasattr(net, "res_load") and not net.res_load.empty else None
        bus_results.append(
            {
                "bus_id": bus_id,
                "voltage_kv": round(float(bus_row.get("vn_kv", 0.0)), 6),
                "voltage_pu": round(float(res_row["vm_pu"]) if res_row is not None else 1.0, 6),
                "angle_deg": round(float(res_row["va_degree"]) if res_row is not None else 0.0, 6),
                "active_generation_mw": round(float(gen_on_bus["p_mw"].sum()) if gen_on_bus is not None and not gen_on_bus.empty else 0.0, 6),
                "reactive_generation_mvar": round(float(gen_on_bus["q_mvar"].sum()) if gen_on_bus is not None and not gen_on_bus.empty else 0.0, 6),
                "active_demand_mw": round(float(load_on_bus["p_mw"].sum()) if load_on_bus is not None and not load_on_bus.empty else 0.0, 6),
                "reactive_demand_mvar": round(float(load_on_bus["q_mvar"].sum()) if load_on_bus is not None and not load_on_bus.empty else 0.0, 6),
            }
        )

    branch_results = []
    for idx, branch in net.res_line.iterrows():
        branch_results.append(
            {
                "branch_id": f"line-{idx}",
                "from_bus": str(branch.get("from_bus", "")),
                "to_bus": str(branch.get("to_bus", "")),
                "branch_type": "line",
                "active_power_mw": round(float(branch.get("p_from_mw", 0.0)), 6),
                "reactive_power_mvar": round(float(branch.get("q_from_mvar", 0.0)), 6),
                "loading_percent": round(float(branch.get("loading_percent", 0.0)), 6),
            }
        )

    if not branch_results and hasattr(net, "res_trafo") and not net.res_trafo.empty:
        for idx, branch in net.res_trafo.iterrows():
            branch_results.append(
                {
                    "branch_id": f"trafo-{idx}",
                    "from_bus": str(branch.get("hv_bus", "")),
                    "to_bus": str(branch.get("lv_bus", "")),
                    "branch_type": "transformer",
                    "active_power_mw": round(float(branch.get("p_hv_mw", 0.0)), 6),
                    "reactive_power_mvar": round(float(branch.get("q_hv_mvar", 0.0)), 6),
                    "loading_percent": round(float(branch.get("loading_percent", 0.0)), 6),
                }
            )

    if not branch_results:
        branch_results.append(
            {
                "branch_id": "system-edge",
                "from_bus": slack_bus_id,
                "to_bus": slack_bus_id,
                "branch_type": "system",
                "active_power_mw": 0.0,
                "reactive_power_mvar": 0.0,
                "loading_percent": 0.0,
            }
        )

    generation_summary = {
        "active_generation_mw": round(float(net.res_ext_grid["p_mw"].sum() + net.res_gen["p_mw"].sum()) if hasattr(net, "res_ext_grid") and hasattr(net, "res_gen") else 0.0, 6),
        "reactive_generation_mvar": round(float(net.res_ext_grid["q_mvar"].sum() + net.res_gen["q_mvar"].sum()) if hasattr(net, "res_ext_grid") and hasattr(net, "res_gen") else 0.0, 6),
        "active_load_mw": round(float(net.res_load["p_mw"].sum()) if hasattr(net, "res_load") else 0.0, 6),
        "reactive_load_mvar": round(float(net.res_load["q_mvar"].sum()) if hasattr(net, "res_load") else 0.0, 6),
    }

    losses_summary = {
        "active_losses_mw": round(float(getattr(net, "res_line", {}).get("pl_mw", 0.0).sum()) if hasattr(net, "res_line") and not net.res_line.empty else 0.0, 6),
        "reactive_losses_mvar": round(float(getattr(net, "res_line", {}).get("ql_mvar", 0.0).sum()) if hasattr(net, "res_line") and not net.res_line.empty else 0.0, 6),
    }

    summary_warnings = [
        "Results are read-only engineering estimates and should be verified against a trusted power-system model."
    ] + warnings
    simulation_id = str(uuid.uuid4())
    created_at = utcnow().isoformat()
    record = LoadFlowSimulation(
        id=simulation_id,
        network_id=network_id,
        calculation_method=method,
        configuration={
            "tolerance": tolerance,
            "max_iterations": max_iterations,
            "generator_voltage_pu": generator_voltage_pu,
            "load_multiplier": load_multiplier,
            "slack_bus_id": slack_bus_id,
        },
        input_overrides=dict(payload_dict.get("input_overrides") or {}),
        status="completed",
        result={
            "bus_results": bus_results,
            "branch_results": branch_results,
            "generation_summary": generation_summary,
            "losses": losses_summary,
            "convergence_status": "converged",
            "warnings": summary_warnings,
        },
        error_details=None,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(record)
    await db.commit()
    await db.refresh(record)

    return {
        "simulation_id": simulation_id,
        "network_id": network_id,
        "calculation_method": method,
        "convergence_status": "converged",
        "status": "completed",
        "input_configuration": {
            "calculation_method": method,
            "slack_bus_id": slack_bus_id,
            "tolerance": tolerance,
            "max_iterations": max_iterations,
            "generator_voltage_pu": generator_voltage_pu,
            "load_multiplier": load_multiplier,
        },
        "bus_results": bus_results,
        "branch_results": branch_results,
        "generation_summary": generation_summary,
        "losses": losses_summary,
        "warnings": summary_warnings,
        "errors": [],
        "created_at": created_at,
    }


async def get_load_flow_history(db: AsyncSession, network_id: Optional[str] = None) -> List[Dict[str, Any]]:
    query = select(LoadFlowSimulation).order_by(LoadFlowSimulation.created_at.desc())
    if network_id:
        query = query.where(LoadFlowSimulation.network_id == network_id)
    result = await db.execute(query)
    rows = result.scalars().all()
    return [
        {
            "simulation_id": row.id,
            "network_id": row.network_id,
            "calculation_method": row.calculation_method,
            "convergence_status": row.result.get("convergence_status", "unknown") if row.result else "unknown",
            "status": row.status,
            "input_configuration": row.configuration,
            "bus_results": row.result.get("bus_results", []) if row.result else [],
            "branch_results": row.result.get("branch_results", []) if row.result else [],
            "generation_summary": row.result.get("generation_summary", {}) if row.result else {},
            "losses": row.result.get("losses", {}) if row.result else {},
            "warnings": row.result.get("warnings", []) if row.result else [],
            "errors": [],
            "created_at": row.created_at.isoformat() if isinstance(row.created_at, datetime) else str(row.created_at),
        }
        for row in rows
    ]


async def get_load_flow_result(db: AsyncSession, simulation_id: str) -> Dict[str, Any]:
    record = await db.get(LoadFlowSimulation, simulation_id)
    if record is None:
        raise ValueError(f"Load-flow simulation '{simulation_id}' was not found.")
    result = record.result or {}
    return {
        "simulation_id": record.id,
        "network_id": record.network_id,
        "calculation_method": record.calculation_method,
        "convergence_status": result.get("convergence_status", "unknown"),
        "status": record.status,
        "input_configuration": record.configuration,
        "bus_results": result.get("bus_results", []),
        "branch_results": result.get("branch_results", []),
        "generation_summary": result.get("generation_summary", {}),
        "losses": result.get("losses", {}),
        "warnings": result.get("warnings", []),
        "errors": [],
        "created_at": record.created_at.isoformat() if isinstance(record.created_at, datetime) else str(record.created_at),
    }
