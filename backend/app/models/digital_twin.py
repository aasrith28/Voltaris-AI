"""Persisted network configurations for the digital twin network builder."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import DateTime, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.core.security import utcnow


def _uuid() -> str:
    return str(uuid.uuid4())


class DigitalTwinNetwork(Base):
    __tablename__ = "digital_twin_networks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    environment: Mapped[str] = mapped_column(String(160), nullable=False, default="Transmission Network")
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    equipment: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    connections: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    assumptions: Mapped[List[str]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class LoadFlowSimulation(Base):
    __tablename__ = "load_flow_simulations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    network_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    calculation_method: Mapped[str] = mapped_column(String(40), nullable=False, default="nr")
    configuration: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    input_overrides: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default="pending")
    result: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    error_details: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class ShortCircuitSimulation(Base):
    __tablename__ = "short_circuit_simulations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    network_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    fault_bus_id: Mapped[str] = mapped_column(String(200), nullable=False)
    fault_type: Mapped[str] = mapped_column(String(20), nullable=False)
    configuration: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default="pending")
    result: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    error_details: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class ContingencySimulation(Base):
    __tablename__ = "contingency_simulations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    network_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    outage_equipment_id: Mapped[str] = mapped_column(String(200), nullable=False)
    analysis_type: Mapped[str] = mapped_column(String(20), nullable=False, default="single")
    configuration: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default="pending")
    result: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    error_details: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class DigitalTwinScenario(Base):
    __tablename__ = "digital_twin_scenarios"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    network_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    analysis_type: Mapped[str] = mapped_column(String(30), nullable=False)
    configuration: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class ScenarioExecution(Base):
    __tablename__ = "scenario_executions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    scenario_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    network_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    analysis_type: Mapped[str] = mapped_column(String(30), nullable=False)
    status: Mapped[str] = mapped_column(String(40), nullable=False)
    result: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
