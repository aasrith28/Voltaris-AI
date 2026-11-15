"""Tests for the digital twin baseline, simulation and measurement adapters."""

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_digital_twin_health():
    response = client.get("/api/v1/digital-twin/health")
    assert response.status_code == 200
    body = response.json()
    assert body["read_only_mode"] is True
    assert "Transmission Network" in body["supported_environments"]


def test_digital_twin_simulation():
    payload = {
        "network": {
            "name": "Campus Study",
            "environment": "Commercial and Institutional Installation",
            "description": "Small campus demonstration network",
            "equipment": [
                {"id": "source-1", "name": "Grid", "type": "source", "rated_voltage_kv": 11.0, "short_circuit_mva": 200.0, "connected_to": "bus-1", "data_origin": "MEASURED"},
                {"id": "bus-1", "name": "Main Bus", "type": "busbar", "rated_voltage_kv": 11.0, "data_origin": "CALCULATED"},
                {"id": "trans-1", "name": "Main transformer", "type": "transformer", "rated_voltage_kv": 11.0, "rated_mva": 10.0, "impedance_percent": 6.0, "vector_group": "Dyn11", "connected_to": "bus-1", "data_origin": "IMPORTED"},
                {"id": "load-1", "name": "Campus load", "type": "load", "rated_voltage_kv": 11.0, "active_power_kw": 4000.0, "reactive_power_kvar": 1800.0, "load_pf": 0.91, "connected_to": "bus-1", "data_origin": "IMPORTED"},
            ],
            "assumptions": ["baseline study"],
        },
        "scenario": {
            "name": "Normal operation",
            "load_multiplier": 1.0,
            "generation_multiplier": 1.0,
            "fault_type": "AG",
            "fault_location": "bus-1",
            "outages": [],
            "tap_adjustments": {},
        },
    }
    response = client.post("/api/v1/digital-twin/simulate", json=payload)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["engine"] in {"pandapower", "reference-domain-kernel"}
    assert body["total_active_power_kw"] >= 0
    assert "disclaimer" in body


def test_measurement_ingest_supports_adapter():
    response = client.post(
        "/api/v1/digital-twin/ingest",
        json={
            "adapter": "csv",
            "source": "scada_export.csv",
            "records": [
                {"timestamp": "2026-01-01T00:00:00Z", "phase_a_voltage_kv": 11.0, "phase_b_voltage_kv": 10.9},
                {"timestamp": "2026-01-01T00:01:00Z", "phase_a_voltage_kv": 11.1, "phase_b_voltage_kv": 11.0},
            ],
            "data_origin": "IMPORTED",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["records_processed"] == 2
    assert body["quality_status"] in {"valid", "warning"}
