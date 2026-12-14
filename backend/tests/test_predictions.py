"""Prediction endpoint and model contract tests."""

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.ml import predictor
from app.ml.feature_validation import FaultFeatures
from app.ml.model_loader import load_model


@pytest.fixture(scope="module", autouse=True)
def _ensure_model():
    load_model()


client = TestClient(app)


def test_health():
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["model_ready"] is True


def test_model_info():
    r = client.get("/api/v1/predictions/model")
    assert r.status_code == 200
    body = r.json()
    assert body["ready"] is True
    assert body["n_features"] == 6
    assert set(body["classes"]) == {
        "ABC",
        "ABCG",
        "ABG",
        "AG",
        "BC",
        "No Fault",
    }


def test_valid_prediction():
    payload = {
        "Ia": 55.5,
        "Ib": -1.2,
        "Ic": -54.3,
        "Va": 0.4,
        "Vb": -0.2,
        "Vc": -0.2,
    }
    r = client.post("/api/v1/predictions", json=payload)
    assert r.status_code == 200
    body = r.json()
    assert body["fault_type"] in {
        "ABC",
        "ABCG",
        "ABG",
        "AG",
        "BC",
        "No Fault",
    }
    assert "confidence" in body
    assert "class_scores" in body
    assert "phase_status" in body
    assert body["model_version"]
    assert body["features_used"] == [55.5, -1.2, -54.3, 0.4, -0.2, -0.2]


def test_missing_feature():
    r = client.post("/api/v1/predictions", json={"Ia": 1, "Ib": 1})
    assert r.status_code == 422


def test_out_of_range_current():
    payload = {
        "Ia": 5000,
        "Ib": 0,
        "Ic": 0,
        "Va": 0,
        "Vb": 0,
        "Vc": 0,
    }
    r = client.post("/api/v1/predictions", json=payload)
    # Pydantic validation on FaultFeatures inside route may return 422
    assert r.status_code in (422, 400)


@pytest.mark.parametrize(
    ("fault_type", "phase_status"),
    [
        ("AG", {"A": True, "B": False, "C": False, "ground": True}),
        ("ABG", {"A": True, "B": True, "C": False, "ground": True}),
        ("ABC", {"A": True, "B": True, "C": True, "ground": False}),
        ("ABCG", {"A": True, "B": True, "C": True, "ground": True}),
        ("BC", {"A": False, "B": True, "C": True, "ground": False}),
        ("No Fault", {"A": False, "B": False, "C": False, "ground": False}),
    ],
)
def test_prediction_phase_status_mapping(monkeypatch, fault_type, phase_status):
    class FixedModel:
        classes_ = [fault_type]

        def predict(self, _features):
            return [fault_type]

        def predict_proba(self, _features):
            return [[1.0]]

    monkeypatch.setattr(predictor, "is_model_ready", lambda: True)
    monkeypatch.setattr(predictor, "get_model", lambda: FixedModel())
    monkeypatch.setattr(
        predictor,
        "get_settings",
        lambda: SimpleNamespace(model_version="test-model"),
    )

    result = predictor.predict(FaultFeatures(Ia=1, Ib=2, Ic=3, Va=0.1, Vb=0.2, Vc=0.3))

    assert result["fault_type"] == fault_type
    assert result["phase_status"] == phase_status
