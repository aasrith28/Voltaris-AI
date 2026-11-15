"""API and engineering checks for saved-network AC load-flow studies."""

import pytest

from app.services import contingency as contingency_service


def _line_network():
    return {
        "name": "Two-bus line reference",
        "environment": "Transmission Network",
        "equipment": [
            {"id": "grid", "type": "grid_source", "label": "Grid", "properties": {"connected_to": "bus-1"}},
            {"id": "bus-1", "type": "busbar", "label": "Slack bus", "properties": {"rated_voltage_kv": 10.0}},
            {
                "id": "line-1",
                "type": "transmission_line",
                "label": "Reference line",
                "properties": {
                    "line_length_km": 1.0,
                    "rated_current_a": 500.0,
                    "resistance_ohm_per_km": 0.1,
                    "reactance_ohm_per_km": 0.2,
                    "capacitance_nf_per_km": 0.0,
                },
            },
            {"id": "bus-2", "type": "busbar", "label": "Load bus", "properties": {"rated_voltage_kv": 10.0}},
            {
                "id": "load-1",
                "type": "load",
                "label": "Reference load",
                "properties": {"active_power_kw": 1000.0, "reactive_power_kvar": 500.0},
            },
        ],
        "connections": [
            {"source": "grid", "target": "bus-1"},
            {"source": "bus-1", "target": "line-1"},
            {"source": "line-1", "target": "bus-2"},
            {"source": "bus-2", "target": "load-1"},
        ],
        "assumptions": [],
    }


def _run_payload(network_id, **solver):
    return {
        "network_id": network_id,
        "solver": {
            "calculation_method": "nr",
            "slack_bus_id": "bus-1",
            "tolerance_mva": 1e-6,
            "max_iterations": 50,
            "slack_voltage_pu": 1.0,
            "generator_voltage_pu": 1.0,
            "load_multiplier": 1.0,
            **solver,
        },
        "input_overrides": {},
    }


def _save_network(client, network=None):
    response = client.post("/api/v1/digital-twin/networks", json=network or _line_network())
    assert response.status_code == 201, response.text
    return response.json()


def test_saved_network_crud_preserves_equipment_parameters(client):
    created = _save_network(client)
    network_id = created["id"]

    listed = client.get("/api/v1/digital-twin/networks")
    assert listed.status_code == 200
    assert any(item["id"] == network_id for item in listed.json())

    retrieved = client.get(f"/api/v1/digital-twin/networks/{network_id}")
    assert retrieved.status_code == 200
    retrieved_parameters = {
        item["id"]: item["properties"] for item in retrieved.json()["equipment"]
    }
    expected_parameters = {
        item["id"]: item["properties"] for item in _line_network()["equipment"]
    }
    assert retrieved_parameters == expected_parameters

    updated_payload = _line_network()
    updated_payload["name"] = "Updated reference network"
    updated = client.put(f"/api/v1/digital-twin/networks/{network_id}", json=updated_payload)
    assert updated.status_code == 200
    assert updated.json()["name"] == "Updated reference network"
    assert {
        item["id"]: item["properties"] for item in updated.json()["equipment"]
    } == expected_parameters

    deleted = client.delete(f"/api/v1/digital-twin/networks/{network_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"id": network_id, "deleted": True}
    assert client.get(f"/api/v1/digital-twin/networks/{network_id}").status_code == 404


def test_two_bus_line_load_flow_matches_independent_reference_and_history(client):
    network = _save_network(client)
    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"]),
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed"
    assert result["convergence_status"] == "converged"
    assert result["engine_version"] == "3.2.1"

    buses = {item["bus_id"]: item for item in result["bus_results"]}
    branch = result["branch_results"][0]
    generation = result["generation_summary"]
    losses = result["losses"]

    # Independently derived from the two-bus AC equations for Zpu=0.01+j0.02
    # and Sload=0.1+j0.05 pu on a 10 MVA, 10 kV base.
    assert buses["bus-1"]["voltage_pu"] == pytest.approx(1.0, abs=1e-8)
    assert buses["bus-1"]["voltage_kv"] == pytest.approx(10.0, abs=1e-8)
    assert buses["bus-1"]["angle_deg"] == pytest.approx(0.0, abs=1e-8)
    assert buses["bus-2"]["voltage_pu"] == pytest.approx(0.9979948521, abs=1e-7)
    assert buses["bus-2"]["voltage_kv"] == pytest.approx(9.9799485212, abs=1e-6)
    assert buses["bus-2"]["angle_deg"] == pytest.approx(-0.0861163777, abs=1e-6)

    assert generation["active_generation_mw"] == pytest.approx(1.001255028, abs=1e-6)
    assert generation["reactive_generation_mvar"] == pytest.approx(0.502510056, abs=1e-6)
    assert generation["active_load_mw"] == pytest.approx(1.0, abs=1e-8)
    assert generation["reactive_load_mvar"] == pytest.approx(0.5, abs=1e-8)
    assert branch["branch_id"] == "line-1"
    assert branch["active_power_mw"] == pytest.approx(1.001255028, abs=1e-6)
    assert branch["reactive_power_mvar"] == pytest.approx(0.502510056, abs=1e-6)
    assert branch["loading_percent"] == pytest.approx(12.93588285, abs=1e-5)
    assert branch["active_losses_mw"] == pytest.approx(0.001255028, abs=1e-6)
    assert branch["reactive_losses_mvar"] == pytest.approx(0.002510056, abs=1e-6)
    assert losses["active_losses_mw"] == pytest.approx(0.001255028, abs=1e-6)
    assert losses["reactive_losses_mvar"] == pytest.approx(0.002510056, abs=1e-6)
    assert generation["active_generation_mw"] == pytest.approx(
        generation["active_load_mw"] + losses["active_losses_mw"], abs=1e-6
    )
    assert generation["reactive_generation_mvar"] == pytest.approx(
        generation["reactive_load_mvar"] + losses["reactive_losses_mvar"], abs=1e-6
    )

    history = client.get(f"/api/v1/simulation/load-flow?network_id={network['id']}")
    assert history.status_code == 200
    assert [item["simulation_id"] for item in history.json()] == [result["simulation_id"]]
    retrieved = client.get(f"/api/v1/simulation/load-flow/{result['simulation_id']}")
    assert retrieved.status_code == 200
    assert retrieved.json() == result


def test_transformer_loading_matches_independent_two_bus_reference(client):
    network_data = {
        "name": "Two-bus transformer reference",
        "environment": "Distribution Network",
        "equipment": [
            {"id": "grid", "type": "grid_source", "label": "Grid", "properties": {"connected_to": "hv-bus"}},
            {"id": "hv-bus", "type": "busbar", "label": "HV bus", "properties": {"rated_voltage_kv": 10.0}},
            {
                "id": "tx-1",
                "type": "transformer",
                "label": "Reference transformer",
                "properties": {
                    "rated_voltage_kv": 10.0,
                    "rated_voltage_lv_kv": 0.4,
                    "rated_mva": 1.0,
                    "impedance_percent": 1.0,
                    "vkr_percent": 0.0,
                    "pfe_kw": 0.0,
                    "i0_percent": 0.0,
                },
            },
            {"id": "lv-bus", "type": "busbar", "label": "LV bus", "properties": {"rated_voltage_kv": 0.4}},
            {
                "id": "load-1",
                "type": "load",
                "label": "Reference load",
                "properties": {"active_power_kw": 100.0, "reactive_power_kvar": 50.0},
            },
        ],
        "connections": [
            {"source": "grid", "target": "hv-bus"},
            {"source": "hv-bus", "target": "tx-1"},
            {"source": "tx-1", "target": "lv-bus"},
            {"source": "lv-bus", "target": "load-1"},
        ],
        "assumptions": [],
    }
    network = _save_network(client, network_data)
    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"], slack_bus_id="hv-bus"),
    )
    assert response.status_code == 200, response.text
    result = response.json()
    buses = {item["bus_id"]: item for item in result["bus_results"]}
    transformer = result["branch_results"][0]

    # Independent two-bus calculation with Xpu=0.01 and Sload=0.1+j0.05 pu.
    assert buses["lv-bus"]["voltage_pu"] == pytest.approx(0.9994992490, abs=1e-7)
    assert buses["lv-bus"]["voltage_kv"] == pytest.approx(0.3997996996, abs=1e-7)
    assert buses["lv-bus"]["angle_deg"] == pytest.approx(-0.0573244944, abs=1e-6)
    assert transformer["branch_type"] == "transformer"
    assert transformer["active_power_mw"] == pytest.approx(0.1, abs=1e-7)
    assert transformer["reactive_power_mvar"] == pytest.approx(0.0501251253, abs=1e-7)
    assert transformer["loading_percent"] == pytest.approx(11.18594126, abs=1e-5)
    assert transformer["active_losses_mw"] == pytest.approx(0.0, abs=1e-7)
    assert transformer["reactive_losses_mvar"] == pytest.approx(0.0001251253, abs=1e-7)


def test_three_phase_short_circuit_uses_saved_source_data_and_records_history(client):
    network_data = {
        "name": "Short-circuit source reference",
        "environment": "Transmission Network",
        "equipment": [
            {
                "id": "grid",
                "type": "grid_source",
                "label": "Reference grid",
                "properties": {
                    "connected_to": "bus-1",
                    "short_circuit_mva": 100.0,
                    "rx_max": 0.1,
                },
            },
            {
                "id": "bus-1",
                "type": "busbar",
                "label": "Fault bus",
                "properties": {"rated_voltage_kv": 10.0},
            },
        ],
        "connections": [{"source": "grid", "target": "bus-1"}],
        "assumptions": [],
    }
    network = _save_network(client, network_data)

    response = client.post(
        "/api/v1/simulation/short-circuit",
        json={"network_id": network["id"], "fault_bus_id": "bus-1", "fault_type": "3ph"},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed"
    assert result["fault_type"] == "3ph"
    assert result["fault_result"]["bus_id"] == "bus-1"
    # 100 MVA / (sqrt(3) * 10 kV) gives the IEC equivalent-source current.
    assert result["fault_result"]["initial_current_ka"] == pytest.approx(
        100.0 / (3**0.5 * 10.0), rel=0.002
    )
    assert result["fault_result"]["short_circuit_power_mva"] == pytest.approx(
        3**0.5 * 10.0 * result["fault_result"]["initial_current_ka"]
    )
    history = client.get(
        f"/api/v1/simulation/short-circuit?network_id={network['id']}"
    )
    assert history.status_code == 200
    assert history.json()[0]["simulation_id"] == result["simulation_id"]


def test_short_circuit_rejects_missing_source_data_and_unsymmetrical_faults(client):
    network_data = {
        "name": "Incomplete short-circuit source",
        "environment": "Transmission Network",
        "equipment": [
            {
                "id": "grid",
                "type": "grid_source",
                "label": "Grid",
                "properties": {"connected_to": "bus-1"},
            },
            {
                "id": "bus-1",
                "type": "busbar",
                "label": "Bus",
                "properties": {"rated_voltage_kv": 10.0},
            },
        ],
        "connections": [{"source": "grid", "target": "bus-1"}],
        "assumptions": [],
    }
    network = _save_network(client, network_data)
    missing_data = client.post(
        "/api/v1/simulation/short-circuit",
        json={"network_id": network["id"], "fault_bus_id": "bus-1"},
    )
    assert missing_data.status_code == 400
    assert "short_circuit_mva" in missing_data.json()["detail"]
    failed_history = client.get(
        f"/api/v1/simulation/short-circuit?network_id={network['id']}"
    )
    assert failed_history.status_code == 200
    assert failed_history.json()[0]["status"] == "failed"
    assert "short_circuit_mva" in failed_history.json()[0]["errors"][0]

    unsupported_fault = client.post(
        "/api/v1/simulation/short-circuit",
        json={
            "network_id": network["id"],
            "fault_bus_id": "bus-1",
            "fault_type": "1ph",
        },
    )
    assert unsupported_fault.status_code == 422


def test_performance_endpoints_use_only_successful_load_flow_results(client):
    network = _save_network(client)
    missing = client.post(
        "/api/v1/simulation/voltage-profile",
        json={"load_flow_simulation_id": "missing"},
    )
    assert missing.status_code == 400
    assert "was not found" in missing.json()["detail"]

    load_flow_response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"]),
    )
    assert load_flow_response.status_code == 200
    simulation_id = load_flow_response.json()["simulation_id"]
    voltage_response = client.post(
        "/api/v1/simulation/voltage-profile",
        json={
            "load_flow_simulation_id": simulation_id,
            "minimum_voltage_pu": 0.998,
            "maximum_voltage_pu": 1.01,
        },
    )
    assert voltage_response.status_code == 200, voltage_response.text
    voltage = {item["bus_id"]: item for item in voltage_response.json()["buses"]}
    assert voltage["bus-1"]["name"] == "Slack bus"
    assert voltage["bus-1"]["nominal_voltage_kv"] == pytest.approx(10.0)
    assert voltage["bus-1"]["status"] == "normal"
    assert voltage["bus-2"]["status"] == "undervoltage"
    assert voltage["bus-2"]["deviation_percent"] == pytest.approx(
        (voltage["bus-2"]["voltage_pu"] - 1.0) * 100.0
    )

    branch_response = client.post(
        "/api/v1/simulation/branch-analysis",
        json={
            "load_flow_simulation_id": simulation_id,
            "warning_loading_percent": 10.0,
            "overloaded_loading_percent": 100.0,
        },
    )
    assert branch_response.status_code == 200, branch_response.text
    branch_result = branch_response.json()
    line = branch_result["branches"][0]
    assert line["branch_id"] == "line-1"
    assert line["rated_capacity_mva"] == pytest.approx(8.660254, rel=1e-6)
    assert line["status"] == "warning"
    assert line["current_ka"] > 0
    assert branch_result["power_balance"]["active_balance_residual_mw"] == pytest.approx(
        0.0, abs=1e-6
    )
    assert branch_result["power_balance"]["active_loss_percent_of_generation"] == pytest.approx(
        branch_result["power_balance"]["active_losses_mw"]
        / branch_result["power_balance"]["active_generation_mw"]
        * 100.0
    )


def test_contingency_and_n1_use_network_copies_and_report_islanding(client):
    parallel = _line_network()
    parallel["equipment"].append(
        {
            "id": "line-2",
            "type": "transmission_line",
            "label": "Parallel line",
            "properties": {
                "line_length_km": 1.0,
                "rated_current_a": 500.0,
                "resistance_ohm_per_km": 0.1,
                "reactance_ohm_per_km": 0.2,
                "capacitance_nf_per_km": 0.0,
            },
        }
    )
    parallel["connections"].extend(
        [
            {"source": "bus-1", "target": "line-2"},
            {"source": "line-2", "target": "bus-2"},
        ]
    )
    network = _save_network(client, parallel)
    contingency = client.post(
        "/api/v1/simulation/contingency",
        json={
            "network_id": network["id"],
            "outage_equipment_id": "line-1",
            "solver": {"slack_bus_id": "bus-1"},
        },
    )
    assert contingency.status_code == 200, contingency.text
    result = contingency.json()
    assert result["convergence_status"] == "converged"
    assert result["severity"] in {"normal", "warning", "critical"}
    assert result["contingency"]["branch_results"]

    n1 = client.post(
        "/api/v1/simulation/n-1",
        json={"network_id": network["id"], "solver": {"slack_bus_id": "bus-1"}},
    )
    assert n1.status_code == 200, n1.text
    assert {item["outage_equipment_id"] for item in n1.json()["results"]} == {
        "line-1",
        "line-2",
    }
    saved = client.get(f"/api/v1/digital-twin/networks/{network['id']}")
    assert saved.json()["equipment"] == network["equipment"]
    history = client.get(
        f"/api/v1/simulation/contingency/history?network_id={network['id']}"
    )
    assert history.status_code == 200
    assert len(history.json()) == 2

    radial = _save_network(client)
    islanded = client.post(
        "/api/v1/simulation/contingency",
        json={
            "network_id": radial["id"],
            "outage_equipment_id": "line-1",
            "solver": {"slack_bus_id": "bus-1"},
        },
    )
    assert islanded.status_code == 200
    assert islanded.json()["severity"] == "unsolved"
    assert islanded.json()["convergence_status"] == "islanded"
    assert islanded.json()["violations"]


def test_out_of_service_equipment_is_not_simulated_or_selected_for_n1(client):
    network_data = _line_network()
    network_data["equipment"][2]["properties"]["in_service"] = False
    network_data["equipment"].append(
        {
            "id": "line-2",
            "type": "transmission_line",
            "label": "In-service parallel line",
            "properties": {
                "line_length_km": 1.0,
                "rated_current_a": 500.0,
                "resistance_ohm_per_km": 0.1,
                "reactance_ohm_per_km": 0.2,
                "capacitance_nf_per_km": 0.0,
                "in_service": True,
            },
        }
    )
    network_data["connections"].extend(
        [
            {"source": "bus-1", "target": "line-2"},
            {"source": "line-2", "target": "bus-2"},
        ]
    )
    network = _save_network(client, network_data)

    load_flow = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"]),
    )
    assert load_flow.status_code == 200, load_flow.text
    assert [branch["branch_id"] for branch in load_flow.json()["branch_results"]] == [
        "line-2"
    ]

    n1 = client.post(
        "/api/v1/simulation/n-1",
        json={"network_id": network["id"]},
    )
    assert n1.status_code == 200, n1.text
    assert [case["outage_equipment_id"] for case in n1.json()["results"]] == [
        "line-2"
    ]

    offline_outage = client.post(
        "/api/v1/simulation/contingency",
        json={"network_id": network["id"], "outage_equipment_id": "line-1"},
    )
    assert offline_outage.status_code == 400
    assert "not an eligible in-service" in offline_outage.json()["detail"]


def test_invalid_in_service_parameter_returns_validation_error(client):
    network_data = _line_network()
    network_data["equipment"][2]["properties"]["in_service"] = "false"
    network = _save_network(client, network_data)

    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"]),
    )

    assert response.status_code == 400
    assert "in_service" in response.json()["detail"]


def test_generator_outage_is_applied_to_an_isolated_case(client):
    network_data = _line_network()
    network_data["equipment"].append(
        {
            "id": "generator-1",
            "type": "generator",
            "label": "Dispatchable generator",
            "properties": {
                "connected_to": "bus-2",
                "active_power_kw": 250.0,
                "rated_mva": 1.0,
            },
        }
    )
    network_data["connections"].append(
        {"source": "bus-2", "target": "generator-1"}
    )
    network = _save_network(client, network_data)

    contingency = client.post(
        "/api/v1/simulation/contingency",
        json={
            "network_id": network["id"],
            "outage_equipment_id": "generator-1",
            "solver": {"slack_bus_id": "bus-1"},
        },
    )

    assert contingency.status_code == 200, contingency.text
    result = contingency.json()
    assert result["convergence_status"] == "converged"
    assert result["contingency"]["generation_summary"]["active_generation_mw"] == pytest.approx(
        1.001255028, abs=1e-6
    )
    saved = client.get(f"/api/v1/digital-twin/networks/{network['id']}")
    generator = next(
        item for item in saved.json()["equipment"] if item["id"] == "generator-1"
    )
    assert generator["properties"]["active_power_kw"] == 250.0
    assert generator["properties"].get("in_service", True) is True


def test_nonconvergent_contingency_baseline_is_recorded_as_unsolved(
    client, monkeypatch
):
    network = _save_network(client)

    def fail_baseline(*_args, **_kwargs):
        raise RuntimeError("forced solver failure")

    monkeypatch.setattr(contingency_service, "_run_loadflow", fail_baseline)
    response = client.post(
        "/api/v1/simulation/contingency",
        json={
            "network_id": network["id"],
            "outage_equipment_id": "line-1",
            "solver": {"slack_bus_id": "bus-1"},
        },
    )

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["severity"] == "unsolved"
    assert result["convergence_status"] == "not_converged"
    assert "not classified as safe" in result["errors"][0]
    history = client.get(
        f"/api/v1/simulation/contingency/history?network_id={network['id']}"
    )
    assert history.status_code == 200
    assert history.json()[0]["simulation_id"] == result["simulation_id"]


def test_scenario_crud_execution_history_and_comparison(client):
    network = _save_network(client)
    base = {
        "network_id": network["id"],
        "analysis_type": "load_flow",
        "solver": {"slack_bus_id": "bus-1"},
    }
    first = client.post(
        "/api/v1/scenarios",
        json={**base, "name": "Base case", "load_multiplier": 1.0},
    )
    second = client.post(
        "/api/v1/scenarios",
        json={**base, "name": "High demand", "load_multiplier": 1.5},
    )
    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    scenario_id = first.json()["id"]
    assert client.get(f"/api/v1/scenarios/{scenario_id}").status_code == 200
    listed = client.get(f"/api/v1/scenarios?network_id={network['id']}")
    assert len(listed.json()) == 2

    updated = client.put(
        f"/api/v1/scenarios/{scenario_id}",
        json={**base, "name": "Updated base", "load_multiplier": 0.9},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Updated base"

    executions = []
    for scenario in (updated.json(), second.json()):
        response = client.post(f"/api/v1/scenarios/{scenario['id']}/execute")
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "completed"
        executions.append(response.json()["execution_id"])
    comparison = client.post(
        "/api/v1/scenarios/compare",
        json={"execution_ids": executions},
    )
    assert comparison.status_code == 200, comparison.text
    metrics = comparison.json()["comparison"]["metrics_by_execution"]
    assert metrics[executions[0]]["active_demand_mw"] == pytest.approx(0.9)
    assert metrics[executions[1]]["active_demand_mw"] == pytest.approx(1.5)
    history = client.get(f"/api/v1/scenarios/{scenario_id}/history")
    assert len(history.json()) == 1

    deleted = client.delete(f"/api/v1/scenarios/{scenario_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"id": scenario_id, "deleted": True}
    assert client.get(f"/api/v1/scenarios/{scenario_id}").status_code == 404


def test_generator_output_is_included_in_results_and_power_balance(client):
    network_data = _line_network()
    network_data["equipment"].append(
        {
            "id": "gen-1",
            "type": "generator",
            "label": "Local generator",
            "properties": {"active_power_kw": 200.0, "rated_mva": 1.0, "connected_to": "bus-2"},
        }
    )
    network_data["connections"].append({"source": "bus-2", "target": "gen-1"})
    network = _save_network(client, network_data)

    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"]),
    )
    assert response.status_code == 200, response.text
    result = response.json()
    load_bus = next(item for item in result["bus_results"] if item["bus_id"] == "bus-2")
    generation = result["generation_summary"]
    losses = result["losses"]
    assert load_bus["active_generation_mw"] == pytest.approx(0.2, abs=1e-8)
    assert generation["active_generation_mw"] - generation["active_load_mw"] == pytest.approx(
        losses["active_losses_mw"], abs=1e-6
    )
    assert generation["reactive_generation_mvar"] - generation["reactive_load_mvar"] == pytest.approx(
        losses["reactive_losses_mvar"], abs=1e-6
    )


def test_failed_nonconvergent_run_is_recorded_and_retrievable(client):
    network = _save_network(client)
    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(network["id"], max_iterations=1),
    )
    assert response.status_code == 400
    assert "did not converge" in response.json()["detail"].lower()

    history = client.get(f"/api/v1/simulation/load-flow?network_id={network['id']}")
    assert history.status_code == 200
    assert len(history.json()) == 1
    failed = history.json()[0]
    assert failed["status"] == "failed"
    assert failed["convergence_status"] == "failed"
    assert failed["errors"]
    retrieved = client.get(f"/api/v1/simulation/load-flow/{failed['simulation_id']}")
    assert retrieved.status_code == 200
    assert retrieved.json()["errors"] == failed["errors"]


@pytest.mark.parametrize(
    ("network", "solver", "expected_error"),
    [
        (_line_network(), {"slack_bus_id": ""}, "slack bus"),
        (
            {
                **_line_network(),
                "equipment": [
                    {
                        **item,
                        "properties": {**item["properties"], "resistance_ohm_per_km": -0.1},
                    }
                    if item["id"] == "line-1"
                    else item
                    for item in _line_network()["equipment"]
                ],
            },
            {},
            "resistance",
        ),
        (
            {
                **_line_network(),
                "equipment": [
                    item
                    for item in _line_network()["equipment"]
                    if item["id"] != "line-1"
                ],
                "connections": [
                    {"source": "grid", "target": "bus-1"},
                    {"source": "bus-2", "target": "load-1"},
                ],
            },
            {},
            "disconnected",
        ),
        (
            {
                **_line_network(),
                "equipment": _line_network()["equipment"]
                + [{"id": "motor", "type": "motor", "label": "Motor", "properties": {}}],
            },
            {},
            "unsupported",
        ),
    ],
)
def test_invalid_network_inputs_return_errors(client, network, solver, expected_error):
    saved = _save_network(client, network)
    response = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload(saved["id"], **solver),
    )
    assert response.status_code == 400
    assert expected_error in response.json()["detail"].lower()


def test_missing_network_and_malformed_request_return_meaningful_errors(client):
    missing = client.post(
        "/api/v1/simulation/load-flow",
        json=_run_payload("missing-network"),
    )
    assert missing.status_code == 400
    assert "not found" in missing.json()["detail"].lower()

    malformed = client.post(
        "/api/v1/simulation/load-flow",
        json={"network_id": "", "solver": {"max_iterations": "invalid"}},
    )
    assert malformed.status_code == 422
