"""Shared pytest fixtures — ensure a clean database and model are ready."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from app.database import Base, engine
from app.main import app
from app.ml.model_loader import load_model


@pytest.fixture(scope="session", autouse=True)
def setup_app():
    load_model()

    async def _create():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.get_event_loop().run_until_complete(_create())
    yield


@pytest.fixture(autouse=True)
def reset_database():
    async def _reset():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)

    asyncio.get_event_loop().run_until_complete(_reset())
    yield


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c
