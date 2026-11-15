from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.schemas.scenarios import (
    ScenarioComparisonRequest,
    ScenarioComparisonResponse,
    ScenarioExecutionRecord,
    ScenarioRecord,
    ScenarioRequest,
)
from app.services.scenarios import (
    compare_scenarios,
    create_scenario,
    delete_scenario,
    execute_scenario,
    get_scenario,
    list_scenario_executions,
    list_scenarios,
    update_scenario,
)

router = APIRouter(prefix="/scenarios", tags=["scenarios"])


@router.post("", response_model=ScenarioRecord, status_code=status.HTTP_201_CREATED)
async def create(
    payload: ScenarioRequest,
    db: AsyncSession = Depends(get_db),
) -> ScenarioRecord:
    try:
        return ScenarioRecord(**await create_scenario(db, payload))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("", response_model=List[ScenarioRecord])
async def list_all(
    network_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
) -> List[ScenarioRecord]:
    return [
        ScenarioRecord(**row)
        for row in await list_scenarios(db, network_id)
    ]


@router.get("/{scenario_id}", response_model=ScenarioRecord)
async def get_one(
    scenario_id: str,
    db: AsyncSession = Depends(get_db),
) -> ScenarioRecord:
    try:
        record = await get_scenario(db, scenario_id)
        return ScenarioRecord(
            **{
                **record.configuration,
                "id": record.id,
                "network_id": record.network_id,
                "name": record.name,
                "analysis_type": record.analysis_type,
                "created_at": record.created_at.isoformat(),
                "updated_at": record.updated_at.isoformat(),
            }
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/{scenario_id}", response_model=ScenarioRecord)
async def update(
    scenario_id: str,
    payload: ScenarioRequest,
    db: AsyncSession = Depends(get_db),
) -> ScenarioRecord:
    try:
        return ScenarioRecord(**await update_scenario(db, scenario_id, payload))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{scenario_id}")
async def delete(
    scenario_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        await delete_scenario(db, scenario_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"id": scenario_id, "deleted": True}


@router.post("/{scenario_id}/execute", response_model=ScenarioExecutionRecord)
async def execute(
    scenario_id: str,
    db: AsyncSession = Depends(get_db),
) -> ScenarioExecutionRecord:
    try:
        return ScenarioExecutionRecord(**await execute_scenario(db, scenario_id))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/{scenario_id}/history", response_model=List[ScenarioExecutionRecord])
async def history(
    scenario_id: str,
    db: AsyncSession = Depends(get_db),
) -> List[ScenarioExecutionRecord]:
    try:
        rows = await list_scenario_executions(db, scenario_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return [ScenarioExecutionRecord(**row) for row in rows]


@router.post("/compare", response_model=ScenarioComparisonResponse)
async def compare(
    payload: ScenarioComparisonRequest,
    db: AsyncSession = Depends(get_db),
) -> ScenarioComparisonResponse:
    try:
        return ScenarioComparisonResponse(
            **await compare_scenarios(db, payload.execution_ids)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
