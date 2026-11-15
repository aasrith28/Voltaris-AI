"""Digital twin and measurement ingestion endpoints."""

from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas.digital_twin import (
    DigitalTwinHealthResponse,
    DigitalTwinNetworkRecord,
    MeasurementIngestionRequest,
    MeasurementIngestionResponse,
    NetworkDefinitionRequest,
    SimulationRequest,
    SimulationResult,
)
from app.services.digital_twin import (
    create_network,
    delete_network,
    get_digital_twin_health,
    get_network,
    ingest_measurements,
    list_networks,
    simulate_network,
    update_network,
)

router = APIRouter(prefix="/digital-twin", tags=["digital-twin"])


@router.get("/health", response_model=DigitalTwinHealthResponse)
async def digital_twin_health() -> DigitalTwinHealthResponse:
    return DigitalTwinHealthResponse(**get_digital_twin_health())


@router.get("/catalog")
async def digital_twin_catalog():
    return {
        "environments": [
            "Transmission Network",
            "Distribution Network",
            "Electrical Substation",
            "Industrial Electrical Plant",
            "Power Generation Station",
            "Solar and Wind Integration",
            "Commercial and Institutional Installation",
        ],
        "supported_adapters": [
            "csv",
            "excel",
            "comtrade",
            "scada",
            "pmu",
            "modbus",
            "iec61850",
            "opcua",
            "mqtt",
        ],
        "read_only_mode": True,
        "disclaimer": "This platform is a decision-support simulator only and must never be used to issue live control commands.",
    }


@router.post("/simulate", response_model=SimulationResult)
async def simulate(body: SimulationRequest):
    try:
        result = simulate_network(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return SimulationResult(**result)


@router.post("/ingest", response_model=MeasurementIngestionResponse)
async def ingest(body: MeasurementIngestionRequest):
    try:
        result = ingest_measurements(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return MeasurementIngestionResponse(**result)


@router.get("/networks", response_model=List[DigitalTwinNetworkRecord])
async def list_saved_networks(db: AsyncSession = Depends(get_db)) -> List[DigitalTwinNetworkRecord]:
    rows = await list_networks(db)
    return [DigitalTwinNetworkRecord(**row) for row in rows]


@router.post("/networks", response_model=DigitalTwinNetworkRecord, status_code=status.HTTP_201_CREATED)
async def create_saved_network(
    payload: NetworkDefinitionRequest,
    db: AsyncSession = Depends(get_db),
) -> DigitalTwinNetworkRecord:
    try:
        row = await create_network(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return DigitalTwinNetworkRecord(**row)


@router.get("/networks/{network_id}", response_model=DigitalTwinNetworkRecord)
async def get_saved_network(network_id: str, db: AsyncSession = Depends(get_db)) -> DigitalTwinNetworkRecord:
    try:
        row = await get_network(db, network_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return DigitalTwinNetworkRecord(**row)


@router.put("/networks/{network_id}", response_model=DigitalTwinNetworkRecord)
async def update_saved_network(
    network_id: str,
    payload: NetworkDefinitionRequest,
    db: AsyncSession = Depends(get_db),
) -> DigitalTwinNetworkRecord:
    try:
        row = await update_network(db, network_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return DigitalTwinNetworkRecord(**row)


@router.delete("/networks/{network_id}")
async def delete_saved_network(network_id: str, db: AsyncSession = Depends(get_db)) -> dict:
    try:
        await delete_network(db, network_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"id": network_id, "deleted": True}
