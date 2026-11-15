from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas.digital_twin import LoadFlowRequest, LoadFlowSimulationResponse
from app.schemas.short_circuit import ShortCircuitRequest, ShortCircuitResponse
from app.schemas.performance import (
    BranchAnalysisResponse,
    PerformanceAnalysisRequest,
    VoltageProfileResponse,
)
from app.services.performance import (
    analyze_branch_utilization,
    analyze_voltage_profile,
)
from app.schemas.contingency import (
    ContingencyRequest,
    ContingencyResponse,
    N1Request,
    N1Response,
)
from app.services.contingency import get_contingency_history, run_contingency
from app.services.load_flow import get_load_flow_history, get_load_flow_result, run_load_flow
from app.services.short_circuit import (
    get_short_circuit_history,
    get_short_circuit_result,
    run_short_circuit,
)

router = APIRouter(prefix="/simulation", tags=["simulation"])


@router.post("/load-flow", response_model=LoadFlowSimulationResponse, status_code=status.HTTP_200_OK)
async def submit_load_flow(payload: LoadFlowRequest, db: AsyncSession = Depends(get_db)) -> LoadFlowSimulationResponse:
    try:
        return await run_load_flow(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/load-flow", response_model=List[LoadFlowSimulationResponse])
async def list_load_flow_history(
    network_id: Optional[str] = Query(None, description="Optional network filter"),
    db: AsyncSession = Depends(get_db),
) -> List[LoadFlowSimulationResponse]:
    return await get_load_flow_history(db, network_id)


@router.get("/load-flow/{simulation_id}", response_model=LoadFlowSimulationResponse)
async def get_load_flow_by_id(simulation_id: str, db: AsyncSession = Depends(get_db)) -> LoadFlowSimulationResponse:
    try:
        return await get_load_flow_result(db, simulation_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/short-circuit", response_model=ShortCircuitResponse)
async def submit_short_circuit(
    payload: ShortCircuitRequest,
    db: AsyncSession = Depends(get_db),
) -> ShortCircuitResponse:
    try:
        return ShortCircuitResponse(**await run_short_circuit(db, payload))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/short-circuit", response_model=List[ShortCircuitResponse])
async def list_short_circuit_history(
    network_id: Optional[str] = Query(None, description="Optional network filter"),
    db: AsyncSession = Depends(get_db),
) -> List[ShortCircuitResponse]:
    records = await get_short_circuit_history(db, network_id)
    return [ShortCircuitResponse(**record) for record in records]


@router.get("/short-circuit/{simulation_id}", response_model=ShortCircuitResponse)
async def get_short_circuit_by_id(
    simulation_id: str,
    db: AsyncSession = Depends(get_db),
) -> ShortCircuitResponse:
    try:
        return ShortCircuitResponse(
            **await get_short_circuit_result(db, simulation_id)
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/voltage-profile", response_model=VoltageProfileResponse)
async def voltage_profile(
    payload: PerformanceAnalysisRequest,
    db: AsyncSession = Depends(get_db),
) -> VoltageProfileResponse:
    try:
        return VoltageProfileResponse(
            **await analyze_voltage_profile(db, payload)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/branch-analysis", response_model=BranchAnalysisResponse)
async def branch_analysis(
    payload: PerformanceAnalysisRequest,
    db: AsyncSession = Depends(get_db),
) -> BranchAnalysisResponse:
    try:
        return BranchAnalysisResponse(
            **await analyze_branch_utilization(db, payload)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/contingency", response_model=ContingencyResponse)
async def submit_contingency(
    payload: ContingencyRequest,
    db: AsyncSession = Depends(get_db),
) -> ContingencyResponse:
    try:
        return ContingencyResponse(**await run_contingency(db, payload))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/n-1")
async def submit_n1(
    payload: N1Request,
    db: AsyncSession = Depends(get_db),
) -> N1Response:
    try:
        request = ContingencyRequest(
            network_id=payload.network_id,
            outage_equipment_id="n-1",
            solver=payload.solver,
            warning_loading_percent=payload.warning_loading_percent,
            overloaded_loading_percent=payload.overloaded_loading_percent,
        )
        return N1Response(**await run_contingency(db, request, n1=True))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/contingency/history")
async def list_contingency_history(
    network_id: Optional[str] = Query(None, description="Optional network filter"),
    db: AsyncSession = Depends(get_db),
) -> List[Dict[str, Any]]:
    return await get_contingency_history(db, network_id)
