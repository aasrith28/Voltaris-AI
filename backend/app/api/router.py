"""Aggregate API router under /api/v1."""

from fastapi import APIRouter

from app.api.routes import analyses, auth, digital_twin, health, predictions, scenarios, simulation

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(predictions.router)
api_router.include_router(analyses.router)
api_router.include_router(digital_twin.router)
api_router.include_router(simulation.router)
api_router.include_router(scenarios.router)
