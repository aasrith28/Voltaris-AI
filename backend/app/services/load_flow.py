"""Pandapower-backed AC load-flow conversion, execution, and history."""

from __future__ import annotations

import math
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import utcnow
from app.models.digital_twin import DigitalTwinNetwork, LoadFlowSimulation
from app.schemas.digital_twin import LoadFlowRequest

try:
    import pandapower as pp
except ImportError:  # pragma: no cover - dependency availability is environment-specific
    pp = None


SUPPORTED_TYPES = {
    "grid_source",
    "source",
    "busbar",
    "bus",
    "transformer",
    "line",
    "transmission_line",
    "distribution_line",
    "load",
    "generator",
    "solar_pv",
    "solar",
    "wind",
}


def _properties(item: Dict[str, Any]) -> Dict[str, Any]:
    properties = item.get("properties")
    merged = dict(item)
    if isinstance(properties, dict):
        merged.update(properties)
    return merged


def _is_in_service(item: Dict[str, Any]) -> bool:
    value = item["properties"].get("in_service", True)
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    raise ValueError(
        f"Equipment '{item['id']}' parameter 'in_service' must be a boolean; "
        f"received {type(value).__name__}."
    )


def _number(
    properties: Dict[str, Any],
    names: Tuple[str, ...],
    label: str,
    *,
    minimum: Optional[float] = None,
    required: bool = True,
) -> Optional[float]:
    value = next((properties[name] for name in names if properties.get(name) is not None and properties.get(name) != ""), None)
    if value is None:
        if required:
            raise ValueError(f"Missing required electrical parameter '{label}'.")
        return None
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Electrical parameter '{label}' must be numeric.") from exc
    if not math.isfinite(result):
        raise ValueError(f"Electrical parameter '{label}' must be finite.")
    if minimum is not None and result < minimum:
        raise ValueError(f"Electrical parameter '{label}' must be at least {minimum}.")
    return result


def _normalize_network(network: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]], Dict[str, Set[str]]]:
    equipment_raw = network.get("equipment")
    if not isinstance(equipment_raw, list) or not equipment_raw:
        raise ValueError("The saved network has no equipment to simulate.")

    equipment: List[Dict[str, Any]] = []
    equipment_by_id: Dict[str, Dict[str, Any]] = {}
    adjacency: Dict[str, Set[str]] = {}
    for raw_item in equipment_raw:
        if not isinstance(raw_item, dict):
            raise ValueError("Every saved equipment item must be an object.")
        item = dict(raw_item)
        item_id = str(item.get("id") or "").strip()
        item_type = str(item.get("type") or "").strip().lower()
        if not item_id:
            raise ValueError("Every equipment item must have a non-empty id.")
        if item_id in equipment_by_id:
            raise ValueError(f"Duplicate equipment id '{item_id}'.")
        if item_type not in SUPPORTED_TYPES:
            raise ValueError(
                f"Unsupported load-flow equipment '{item.get('type') or '(missing type)'}' "
                f"on '{item_id}'. Supported equipment types: {', '.join(sorted(SUPPORTED_TYPES))}."
            )
        item["type"] = item_type
        item["properties"] = _properties(item)
        equipment.append(item)
        equipment_by_id[item_id] = item
        adjacency[item_id] = set()

    connections = network.get("connections") or []
    if not isinstance(connections, list):
        raise ValueError("Network connections must be a list.")
    for connection in connections:
        if not isinstance(connection, dict):
            raise ValueError("Every network connection must be an object.")
        source = str(connection.get("source") or "").strip()
        target = str(connection.get("target") or "").strip()
        if source not in equipment_by_id or target not in equipment_by_id:
            raise ValueError(f"Connection '{source}' to '{target}' references unknown equipment.")
        if source == target:
            raise ValueError(f"Equipment '{source}' cannot be connected to itself.")
        adjacency[source].add(target)
        adjacency[target].add(source)
    return equipment, equipment_by_id, adjacency


def _component_bus(
    item: Dict[str, Any],
    bus_ids: Set[str],
    adjacency: Dict[str, Set[str]],
    label: str,
) -> str:
    properties = item["properties"]
    item_id = str(item["id"])
    declared_bus = str(properties.get("connected_to") or "").strip()
    connected_buses = adjacency[item_id].intersection(bus_ids)
    if declared_bus:
        if declared_bus not in bus_ids:
            raise ValueError(f"Equipment '{item_id}' references unknown bus '{declared_bus}'.")
        if connected_buses and declared_bus not in connected_buses:
            raise ValueError(f"Equipment '{item_id}' has conflicting saved and diagram bus connections.")
        connected_buses.add(declared_bus)
    if len(connected_buses) != 1:
        raise ValueError(
            f"Equipment '{item_id}' ({label}) must connect to exactly one busbar; "
            f"found {len(connected_buses)}."
        )
    return next(iter(connected_buses))


def _branch_buses(
    item: Dict[str, Any],
    bus_ids: Set[str],
    adjacency: Dict[str, Set[str]],
) -> Tuple[str, str]:
    properties = item["properties"]
    item_id = str(item["id"])
    from_bus = str(properties.get("from_bus_id") or properties.get("from_bus") or "").strip()
    to_bus = str(properties.get("to_bus_id") or properties.get("to_bus") or "").strip()
    connected_buses = adjacency[item_id].intersection(bus_ids)
    if from_bus or to_bus:
        if not from_bus or not to_bus:
            raise ValueError(f"Branch '{item_id}' must specify both from_bus_id and to_bus_id.")
        if connected_buses and not {from_bus, to_bus}.issubset(connected_buses):
            raise ValueError(f"Branch '{item_id}' has conflicting saved and diagram bus connections.")
        connected_buses.update((from_bus, to_bus))
    if len(connected_buses) != 2:
        raise ValueError(f"Branch '{item_id}' must connect two distinct busbars; found {len(connected_buses)}.")
    first, second = sorted(connected_buses)
    return first, second


def _validate_override_ids(
    overrides: Dict[str, Any],
    equipment_by_id: Dict[str, Dict[str, Any]],
    field: str,
    allowed_types: Set[str],
) -> None:
    values = overrides.get(field) or {}
    for equipment_id in values:
        item = equipment_by_id.get(equipment_id)
        if item is None:
            raise ValueError(f"Operating override '{field}' references unknown equipment '{equipment_id}'.")
        if item["type"] not in allowed_types:
            raise ValueError(f"Operating override '{field}' is not valid for equipment '{equipment_id}'.")


def build_pandapower_network(
    network: Dict[str, Any],
    request: LoadFlowRequest,
) -> Tuple[Any, Dict[str, Any], List[str]]:
    """Convert the saved diagram and scenario inputs into a pandapower network."""
    if pp is None:
        raise ValueError("pandapower is not installed; AC load-flow cannot run.")

    equipment, equipment_by_id, adjacency = _normalize_network(network)
    overrides = request.input_overrides.model_dump()
    solver = request.solver
    warnings: List[str] = []
    bus_items = [item for item in equipment if item["type"] in {"busbar", "bus"}]
    if not bus_items:
        raise ValueError("The network must contain at least one busbar.")

    bus_ids = {str(item["id"]) for item in bus_items}
    voltage_by_bus: Dict[str, float] = {}
    net = pp.create_empty_network()
    bus_map: Dict[str, int] = {}
    for item in bus_items:
        bus_id = str(item["id"])
        voltage_kv = _number(item["properties"], ("rated_voltage_kv",), f"{bus_id}.rated_voltage_kv", minimum=0.001)
        assert voltage_kv is not None
        voltage_by_bus[bus_id] = voltage_kv
        bus_map[bus_id] = pp.create_bus(net, vn_kv=voltage_kv, name=bus_id, type="b")

    source_items = [item for item in equipment if item["type"] in {"grid_source", "source"}]
    if not source_items:
        raise ValueError("A grid source is required; no implicit slack source will be created.")
    if len(source_items) != 1:
        raise ValueError("Exactly one external grid is supported for a load-flow study.")
    slack_bus_id = str(solver.slack_bus_id or "").strip()
    if not slack_bus_id:
        raise ValueError("Select a slack bus before running load-flow analysis.")
    if slack_bus_id not in bus_ids:
        raise ValueError(f"Slack bus '{slack_bus_id}' is not a busbar in this network.")
    source_bus_id = _component_bus(source_items[0], bus_ids, adjacency, "grid source")
    if source_bus_id != slack_bus_id:
        raise ValueError(
            f"The selected slack bus '{slack_bus_id}' does not match the external-grid connection '{source_bus_id}'."
        )
    if not _is_in_service(source_items[0]):
        raise ValueError(f"External-grid source '{source_items[0]['id']}' is out of service.")
    pp.create_ext_grid(
        net,
        bus=bus_map[source_bus_id],
        vm_pu=solver.slack_voltage_pu,
        va_degree=0.0,
        name=str(source_items[0]["id"]),
        in_service=_is_in_service(source_items[0]),
    )

    load_items = [item for item in equipment if item["type"] == "load"]
    generator_items = [item for item in equipment if item["type"] == "generator"]
    static_generator_items = [item for item in equipment if item["type"] in {"solar_pv", "solar", "wind"}]
    transformer_items = [item for item in equipment if item["type"] == "transformer"]
    line_items = [item for item in equipment if item["type"] in {"line", "transmission_line", "distribution_line"}]
    supported_ids = {
        str(item["id"])
        for item in source_items + bus_items + load_items + generator_items + static_generator_items + transformer_items + line_items
    }
    if len(supported_ids) != len(equipment):
        raise ValueError("The network contains equipment that cannot be represented in the AC load-flow model.")

    _validate_override_ids(overrides, equipment_by_id, "load_active_power_kw", {"load"})
    _validate_override_ids(overrides, equipment_by_id, "generator_active_power_kw", {"generator", "solar_pv", "solar", "wind"})
    _validate_override_ids(overrides, equipment_by_id, "generator_voltage_pu", {"generator"})
    _validate_override_ids(overrides, equipment_by_id, "transformer_tap_positions", {"transformer"})

    load_indices: Dict[str, int] = {}
    gen_indices: Dict[str, int] = {}
    sgen_indices: Dict[str, int] = {}
    for item in load_items:
        item_id = str(item["id"])
        properties = item["properties"]
        bus_id = _component_bus(item, bus_ids, adjacency, "load")
        active_kw = _number(properties, ("active_power_kw",), f"{item_id}.active_power_kw", minimum=0.0)
        reactive_kvar = _number(properties, ("reactive_power_kvar",), f"{item_id}.reactive_power_kvar", minimum=0.0)
        assert active_kw is not None and reactive_kvar is not None
        active_kw = overrides["load_active_power_kw"].get(item_id, active_kw) * solver.load_multiplier
        reactive_kvar *= solver.load_multiplier
        if active_kw < 0:
            raise ValueError(f"Load override for '{item_id}' cannot be negative.")
        load_indices[item_id] = pp.create_load(
            net,
            bus=bus_map[bus_id],
            p_mw=active_kw / 1000.0,
            q_mvar=reactive_kvar / 1000.0,
            name=item_id,
            in_service=_is_in_service(item),
        )

    q_limit_enabled = False
    for item in generator_items:
        item_id = str(item["id"])
        properties = item["properties"]
        bus_id = _component_bus(item, bus_ids, adjacency, "generator")
        active_kw = _number(properties, ("active_power_kw",), f"{item_id}.active_power_kw", minimum=0.0)
        rated_mva = _number(properties, ("rated_mva",), f"{item_id}.rated_mva", minimum=0.001)
        assert active_kw is not None and rated_mva is not None
        active_kw = overrides["generator_active_power_kw"].get(item_id, active_kw)
        if active_kw < 0 or active_kw / 1000.0 > rated_mva:
            raise ValueError(f"Generator active power for '{item_id}' must be between 0 and its rated MVA.")
        voltage_pu = overrides["generator_voltage_pu"].get(item_id, solver.generator_voltage_pu)
        if not 0 < voltage_pu <= 2:
            raise ValueError(f"Generator voltage setpoint for '{item_id}' must be in the range (0, 2] pu.")
        gen_kwargs: Dict[str, Any] = {
            "bus": bus_map[bus_id],
            "p_mw": active_kw / 1000.0,
            "vm_pu": voltage_pu,
            "name": item_id,
            "in_service": _is_in_service(item),
        }
        min_q_mvar = _number(properties, ("min_q_mvar",), f"{item_id}.min_q_mvar", required=False)
        max_q_mvar = _number(properties, ("max_q_mvar",), f"{item_id}.max_q_mvar", required=False)
        if (min_q_mvar is None) != (max_q_mvar is None):
            raise ValueError(f"Generator '{item_id}' must define both min_q_mvar and max_q_mvar, or neither.")
        if min_q_mvar is not None and max_q_mvar is not None:
            if min_q_mvar > max_q_mvar:
                raise ValueError(f"Generator '{item_id}' has min_q_mvar greater than max_q_mvar.")
            gen_kwargs["min_q_mvar"] = min_q_mvar
            gen_kwargs["max_q_mvar"] = max_q_mvar
            q_limit_enabled = True
        else:
            warnings.append(f"Generator '{item_id}' has no reactive power limits; no Q-limit enforcement is applied.")
        gen_indices[item_id] = pp.create_gen(net, **gen_kwargs)

    for item in static_generator_items:
        item_id = str(item["id"])
        properties = item["properties"]
        bus_id = _component_bus(item, bus_ids, adjacency, "static generator")
        active_kw = _number(properties, ("active_power_kw",), f"{item_id}.active_power_kw", minimum=0.0)
        reactive_kvar = _number(properties, ("reactive_power_kvar",), f"{item_id}.reactive_power_kvar")
        rated_mva = _number(properties, ("rated_mva",), f"{item_id}.rated_mva", minimum=0.001)
        assert active_kw is not None and reactive_kvar is not None and rated_mva is not None
        active_kw = overrides["generator_active_power_kw"].get(item_id, active_kw)
        if active_kw < 0 or active_kw / 1000.0 > rated_mva:
            raise ValueError(f"Static-generator active power for '{item_id}' must be between 0 and its rated MVA.")
        sgen_indices[item_id] = pp.create_sgen(
            net,
            bus=bus_map[bus_id],
            p_mw=active_kw / 1000.0,
            q_mvar=reactive_kvar / 1000.0,
            sn_mva=rated_mva,
            name=item_id,
            in_service=_is_in_service(item),
        )

    branch_bus_pairs: Dict[str, Tuple[str, str]] = {}
    branch_in_service_by_id: Dict[str, bool] = {}
    for item in line_items:
        item_id = str(item["id"])
        properties = item["properties"]
        from_bus_id, to_bus_id = _branch_buses(item, bus_ids, adjacency)
        if not math.isclose(voltage_by_bus[from_bus_id], voltage_by_bus[to_bus_id], rel_tol=1e-6, abs_tol=1e-6):
            raise ValueError(f"Line '{item_id}' connects buses with different nominal voltages; use a transformer model.")
        length_km = _number(properties, ("line_length_km",), f"{item_id}.line_length_km", minimum=0.000001)
        rated_current_a = _number(properties, ("rated_current_a",), f"{item_id}.rated_current_a", minimum=0.000001)
        assert length_km is not None and rated_current_a is not None
        resistance = _number(
            properties,
            ("resistance_ohm_per_km",),
            f"{item_id}.resistance_ohm_per_km",
            minimum=0.0,
            required=False,
        )
        if resistance is None:
            total_resistance = _number(properties, ("resistance_ohm",), f"{item_id}.resistance_ohm", minimum=0.0)
            assert total_resistance is not None
            resistance = total_resistance / length_km
        reactance = _number(
            properties,
            ("reactance_ohm_per_km",),
            f"{item_id}.reactance_ohm_per_km",
            minimum=0.0,
            required=False,
        )
        if reactance is None:
            total_reactance = _number(properties, ("reactance_ohm",), f"{item_id}.reactance_ohm", minimum=0.0)
            assert total_reactance is not None
            reactance = total_reactance / length_km
        capacitance = _number(
            properties,
            ("capacitance_nf_per_km", "c_nf_per_km"),
            f"{item_id}.capacitance_nf_per_km",
            minimum=0.0,
            required=False,
        )
        if capacitance is None:
            capacitance = 0.0
            warnings.append(f"Line '{item_id}' has no shunt capacitance; it is modeled as zero.")
        pp.create_line_from_parameters(
            net,
            from_bus=bus_map[from_bus_id],
            to_bus=bus_map[to_bus_id],
            length_km=length_km,
            r_ohm_per_km=resistance,
            x_ohm_per_km=reactance,
            c_nf_per_km=capacitance,
            max_i_ka=rated_current_a / 1000.0,
            name=item_id,
            in_service=_is_in_service(item),
        )
        branch_bus_pairs[item_id] = (from_bus_id, to_bus_id)
        branch_in_service_by_id[item_id] = _is_in_service(item)

    for item in transformer_items:
        item_id = str(item["id"])
        properties = item["properties"]
        bus_a, bus_b = _branch_buses(item, bus_ids, adjacency)
        if voltage_by_bus[bus_a] == voltage_by_bus[bus_b]:
            raise ValueError(f"Transformer '{item_id}' requires different nominal voltages on its two buses.")
        hv_bus_id, lv_bus_id = sorted(
            (bus_a, bus_b),
            key=lambda bus_id: voltage_by_bus[bus_id],
            reverse=True,
        )
        rated_mva = _number(properties, ("rated_mva",), f"{item_id}.rated_mva", minimum=0.001)
        vk_percent = _number(properties, ("impedance_percent", "vk_percent"), f"{item_id}.impedance_percent", minimum=0.000001)
        vkr_percent = _number(properties, ("vkr_percent", "resistance_percent"), f"{item_id}.vkr_percent", minimum=0.0, required=False)
        if vkr_percent is None:
            copper_loss_kw = _number(properties, ("copper_loss_kw",), f"{item_id}.copper_loss_kw", minimum=0.0)
            assert rated_mva is not None and copper_loss_kw is not None
            vkr_percent = copper_loss_kw / (rated_mva * 1000.0) * 100.0
        assert rated_mva is not None and vk_percent is not None
        if vkr_percent > vk_percent:
            raise ValueError(f"Transformer '{item_id}' vkr_percent cannot exceed its impedance_percent.")
        pfe_kw = _number(properties, ("pfe_kw", "no_load_loss_kw"), f"{item_id}.pfe_kw", minimum=0.0, required=False)
        i0_percent = _number(properties, ("i0_percent", "no_load_current_percent"), f"{item_id}.i0_percent", minimum=0.0, required=False)
        if pfe_kw is None:
            pfe_kw = 0.0
            warnings.append(f"Transformer '{item_id}' has no core-loss data; pfe_kw is assumed to be zero.")
        if i0_percent is None:
            i0_percent = 0.0
            warnings.append(f"Transformer '{item_id}' has no no-load current data; i0_percent is assumed to be zero.")
        tap_position = overrides["transformer_tap_positions"].get(
            item_id,
            _number(properties, ("tap_position",), f"{item_id}.tap_position", required=False),
        )
        tap_neutral = _number(properties, ("tap_neutral",), f"{item_id}.tap_neutral", required=False)
        tap_step_percent = _number(properties, ("tap_step_percent",), f"{item_id}.tap_step_percent", minimum=0.0, required=False)
        tap_side = str(properties.get("tap_side") or "").strip().lower() or None
        tap_config: Dict[str, Any] = {}
        if tap_position is not None:
            if tap_neutral is None:
                tap_neutral = 0.0
            if tap_position != tap_neutral and tap_step_percent is None:
                raise ValueError(f"Transformer '{item_id}' needs tap_step_percent to apply a non-neutral tap position.")
            if tap_position != tap_neutral and tap_side not in {"hv", "lv"}:
                raise ValueError(f"Transformer '{item_id}' needs tap_side ('hv' or 'lv') for a non-neutral tap.")
            if tap_step_percent is not None:
                tap_config = {
                    "tap_side": tap_side or "hv",
                    "tap_neutral": tap_neutral,
                    "tap_pos": tap_position,
                    "tap_step_percent": tap_step_percent,
                    "tap_min": _number(properties, ("tap_min",), f"{item_id}.tap_min", required=False),
                    "tap_max": _number(properties, ("tap_max",), f"{item_id}.tap_max", required=False),
                }
                if tap_config["tap_min"] is None:
                    tap_config.pop("tap_min")
                if tap_config["tap_max"] is None:
                    tap_config.pop("tap_max")
        elif item_id in overrides["transformer_tap_positions"]:
            raise ValueError(f"Transformer '{item_id}' does not define tap data required for an override.")

        rated_hv_kv = _number(properties, ("rated_voltage_kv", "rated_voltage_hv_kv"), f"{item_id}.rated_voltage_kv", minimum=0.001, required=False)
        rated_lv_kv = _number(properties, ("rated_voltage_lv_kv",), f"{item_id}.rated_voltage_lv_kv", minimum=0.001, required=False)
        if rated_hv_kv is not None and not math.isclose(rated_hv_kv, voltage_by_bus[hv_bus_id], rel_tol=0.02):
            raise ValueError(f"Transformer '{item_id}' rated high-side voltage does not match bus '{hv_bus_id}'.")
        if rated_lv_kv is not None and not math.isclose(rated_lv_kv, voltage_by_bus[lv_bus_id], rel_tol=0.02):
            raise ValueError(f"Transformer '{item_id}' rated low-side voltage does not match bus '{lv_bus_id}'.")

        pp.create_transformer_from_parameters(
            net,
            hv_bus=bus_map[hv_bus_id],
            lv_bus=bus_map[lv_bus_id],
            sn_mva=rated_mva,
            vn_hv_kv=voltage_by_bus[hv_bus_id],
            vn_lv_kv=voltage_by_bus[lv_bus_id],
            vk_percent=vk_percent,
            vkr_percent=vkr_percent,
            pfe_kw=pfe_kw,
            i0_percent=i0_percent,
            shift_degree=_number(properties, ("shift_degree",), f"{item_id}.shift_degree", required=False) or 0.0,
            vector_group=properties.get("vector_group"),
            name=item_id,
            in_service=_is_in_service(item),
            **tap_config,
        )
        branch_bus_pairs[item_id] = (hv_bus_id, lv_bus_id)
        branch_in_service_by_id[item_id] = _is_in_service(item)

    modeled_bus_graph: Dict[str, Set[str]] = {bus_id: set() for bus_id in bus_ids}
    for branch_id, (from_bus, to_bus) in branch_bus_pairs.items():
        if not branch_in_service_by_id[branch_id]:
            continue
        modeled_bus_graph[from_bus].add(to_bus)
        modeled_bus_graph[to_bus].add(from_bus)
    if len(bus_ids) > 1:
        reachable = set()
        stack = [slack_bus_id]
        while stack:
            current = stack.pop()
            if current in reachable:
                continue
            reachable.add(current)
            stack.extend(modeled_bus_graph[current] - reachable)
        if reachable != bus_ids:
            disconnected = ", ".join(sorted(bus_ids - reachable))
            raise ValueError(f"The network is disconnected from slack bus '{slack_bus_id}'; unreachable buses: {disconnected}.")

    return net, {
        "bus_map": bus_map,
        "bus_ids": bus_ids,
        "source_bus_id": source_bus_id,
        "voltage_by_bus": voltage_by_bus,
        "branch_bus_pairs": branch_bus_pairs,
        "branch_in_service_by_id": branch_in_service_by_id,
        "load_indices": load_indices,
        "gen_indices": gen_indices,
        "sgen_indices": sgen_indices,
        "q_limit_enabled": q_limit_enabled,
        "equipment_by_id": equipment_by_id,
        "overrides": overrides,
    }, warnings


async def _get_network(db: AsyncSession, network_id: str) -> Dict[str, Any]:
    record = await db.get(DigitalTwinNetwork, network_id)
    if record is None:
        raise ValueError(f"Saved network '{network_id}' was not found.")
    return {
        "id": record.id,
        "name": record.name,
        "equipment": list(record.equipment or []),
        "connections": list(record.connections or []),
    }


def _sum_column(frame: Any, column: str) -> float:
    if frame is None or frame.empty or column not in frame:
        return 0.0
    return float(frame[column].sum())


def _serialize_results(net: Any, maps: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, float], Dict[str, float]]:
    bus_results: List[Dict[str, Any]] = []
    for bus_id, index in maps["bus_map"].items():
        result = net.res_bus.loc[index]
        nominal_kv = maps["voltage_by_bus"][bus_id]
        bus_results.append({
            "bus_id": bus_id,
            "voltage_kv": float(result["vm_pu"]) * nominal_kv,
            "voltage_pu": float(result["vm_pu"]),
            "angle_deg": float(result["va_degree"]),
            "active_generation_mw": 0.0,
            "reactive_generation_mvar": 0.0,
            "active_demand_mw": 0.0,
            "reactive_demand_mvar": 0.0,
        })

    bus_results_by_id = {item["bus_id"]: item for item in bus_results}
    for frame_name, result_name in (("res_ext_grid", "ext_grid"), ("res_gen", "gen"), ("res_sgen", "sgen")):
        result_frame = getattr(net, frame_name)
        element_frame = getattr(net, result_name)
        for index, result in result_frame.iterrows():
            bus_id = str(net.bus.at[int(element_frame.at[index, "bus"]), "name"])
            bus_result = bus_results_by_id[bus_id]
            bus_result["active_generation_mw"] += float(result["p_mw"])
            bus_result["reactive_generation_mvar"] += float(result["q_mvar"])
    for index, result in net.res_load.iterrows():
        bus_id = str(net.bus.at[int(net.load.at[index, "bus"]), "name"])
        bus_result = bus_results_by_id[bus_id]
        bus_result["active_demand_mw"] += float(result["p_mw"])
        bus_result["reactive_demand_mvar"] += float(result["q_mvar"])

    branch_results: List[Dict[str, Any]] = []
    for index, result in net.res_line.iterrows():
        line = net.line.loc[index]
        if not bool(line["in_service"]):
            continue
        branch_results.append({
            "branch_id": str(line["name"]),
            "from_bus": str(net.bus.at[int(line["from_bus"]), "name"]),
            "to_bus": str(net.bus.at[int(line["to_bus"]), "name"]),
            "branch_type": "line",
            "active_power_mw": float(result["p_from_mw"]),
            "reactive_power_mvar": float(result["q_from_mvar"]),
            "loading_percent": float(result["loading_percent"]),
            "active_losses_mw": float(result["pl_mw"]),
            "reactive_losses_mvar": float(result["ql_mvar"]),
        })
    for index, result in net.res_trafo.iterrows():
        transformer = net.trafo.loc[index]
        if not bool(transformer["in_service"]):
            continue
        branch_results.append({
            "branch_id": str(transformer["name"]),
            "from_bus": str(net.bus.at[int(transformer["hv_bus"]), "name"]),
            "to_bus": str(net.bus.at[int(transformer["lv_bus"]), "name"]),
            "branch_type": "transformer",
            "active_power_mw": float(result["p_hv_mw"]),
            "reactive_power_mvar": float(result["q_hv_mvar"]),
            "loading_percent": float(result["loading_percent"]),
            "active_losses_mw": float(result["pl_mw"]),
            "reactive_losses_mvar": float(result["ql_mvar"]),
        })

    generation_summary = {
        "active_generation_mw": _sum_column(net.res_ext_grid, "p_mw") + _sum_column(net.res_gen, "p_mw") + _sum_column(net.res_sgen, "p_mw"),
        "reactive_generation_mvar": _sum_column(net.res_ext_grid, "q_mvar") + _sum_column(net.res_gen, "q_mvar") + _sum_column(net.res_sgen, "q_mvar"),
        "active_load_mw": _sum_column(net.res_load, "p_mw"),
        "reactive_load_mvar": _sum_column(net.res_load, "q_mvar"),
    }
    losses = {
        "active_losses_mw": _sum_column(net.res_line, "pl_mw") + _sum_column(net.res_trafo, "pl_mw"),
        "reactive_losses_mvar": _sum_column(net.res_line, "ql_mvar") + _sum_column(net.res_trafo, "ql_mvar"),
    }
    for result in bus_results + branch_results:
        for key, value in result.items():
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError(f"Pandapower returned a non-finite value for '{key}'.")
    return bus_results, branch_results, generation_summary, losses


def _history_record(record: LoadFlowSimulation) -> Dict[str, Any]:
    result = record.result or {}
    errors = result.get("errors", [])
    if not errors and record.error_details:
        errors = [record.error_details]
    return {
        "simulation_id": record.id,
        "network_id": record.network_id,
        "calculation_method": record.calculation_method,
        "convergence_status": result.get("convergence_status", "failed" if record.status == "failed" else "unknown"),
        "status": record.status,
        "engine_version": result.get("engine_version", "unknown"),
        "input_configuration": record.configuration,
        "input_overrides": record.input_overrides or {},
        "bus_results": result.get("bus_results", []),
        "branch_results": result.get("branch_results", []),
        "generation_summary": result.get("generation_summary", {}),
        "losses": result.get("losses", {}),
        "warnings": result.get("warnings", []),
        "errors": errors,
        "created_at": record.created_at.isoformat() if isinstance(record.created_at, datetime) else str(record.created_at),
    }


async def run_load_flow(db: AsyncSession, payload: LoadFlowRequest) -> Dict[str, Any]:
    request = payload if isinstance(payload, LoadFlowRequest) else LoadFlowRequest.model_validate(payload)
    simulation_id = str(uuid.uuid4())
    network_id = request.network_id.strip()
    solver = request.solver.model_dump()
    overrides = request.input_overrides.model_dump()
    record = LoadFlowSimulation(
        id=simulation_id,
        network_id=network_id,
        calculation_method=request.solver.calculation_method,
        configuration=solver,
        input_overrides=overrides,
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
        if pp is None:
            raise ValueError("pandapower is not installed; AC load-flow cannot run.")
        network = await _get_network(db, network_id)
        net, maps, warnings = build_pandapower_network(network, request)
        pp.runpp(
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
            raise ValueError("Newton-Raphson load-flow did not converge within the configured iteration limit.")
        bus_results, branch_results, generation_summary, losses = _serialize_results(net, maps)
        engine_version = str(pp.__version__)
        warnings.append("Results are read-only engineering simulations; verify the model and inputs before engineering use.")
        result = {
            "convergence_status": "converged",
            "engine_version": engine_version,
            "bus_results": bus_results,
            "branch_results": branch_results,
            "generation_summary": generation_summary,
            "losses": losses,
            "warnings": warnings,
            "errors": [],
        }
        record.status = "completed"
        record.result = result
        record.error_details = None
        record.updated_at = utcnow()
        await db.commit()
        await db.refresh(record)
        return _history_record(record)
    except ValueError as exc:
        record.status = "failed"
        record.error_details = str(exc)
        record.result = {"convergence_status": "failed", "errors": [str(exc)]}
        record.updated_at = utcnow()
        await db.commit()
        raise
    except Exception as exc:
        detail = f"Pandapower load-flow failed: {exc}"
        record.status = "failed"
        record.error_details = detail
        record.result = {"convergence_status": "failed", "errors": [detail]}
        record.updated_at = utcnow()
        await db.commit()
        raise ValueError(detail) from exc


async def get_load_flow_history(db: AsyncSession, network_id: Optional[str] = None) -> List[Dict[str, Any]]:
    query = select(LoadFlowSimulation).order_by(LoadFlowSimulation.created_at.desc())
    if network_id:
        query = query.where(LoadFlowSimulation.network_id == network_id)
    result = await db.execute(query)
    return [_history_record(record) for record in result.scalars().all()]


async def get_load_flow_result(db: AsyncSession, simulation_id: str) -> Dict[str, Any]:
    record = await db.get(LoadFlowSimulation, simulation_id)
    if record is None:
        raise ValueError(f"Load-flow simulation '{simulation_id}' was not found.")
    return _history_record(record)
