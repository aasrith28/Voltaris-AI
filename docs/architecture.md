# Voltaris AI Architecture

## 1. Overview

Voltaris AI is organized as a layered system with a clear separation between the frontend experience and the backend analysis engine.

- Frontend: React + TypeScript + Vite
- Backend: FastAPI + SQLAlchemy + Pydantic
- ML: scikit-learn Random Forest trained on phase fault data
- Storage: SQLite for local development; production-ready migration path to managed Postgres

## 2. Runtime layers

### Presentation layer

- `frontend/src/` contains the UI pages and component structure.
- Vite serves the React app and proxies API calls to the backend.
- Routing is handled in `App.tsx` and the page tree follows a simple educational product layout.

### API layer

- `backend/app/api/router.py` aggregates the API under `/api/v1`.
- Feature-specific route modules live under `backend/app/api/routes/`.
- Each route exposes a stable contract and validates input through Pydantic models.

### Application services

- `backend/app/services/` contains user and session logic, including authentication, 2FA, and recovery flows.
- `backend/app/core/` holds operational concerns such as configuration, security, and shared utilities.
- Business logic is kept separate from HTTP concerns to reduce route complexity.

### Data and persistence layer

- `backend/app/database.py` creates the async database engine and session factory.
- ORM models under `backend/app/models/` persist users, sessions, verification tokens, and analysis history.
- SQLite is used by default for local development; a managed database is recommended for production.

### ML inference layer

- `backend/app/ml/model_loader.py` loads the serialized model once at startup.
- `backend/app/ml/feature_validation.py` validates the six required feature inputs.
- `backend/app/ml/predictor.py` runs the fault classification and returns structured output.

## 3. Request flow

A typical user interaction follows this path:

1. The frontend sends a request to `/api/v1/...`.
2. FastAPI validates the request schema.
3. The route checks auth state or model readiness as needed.
4. The service or predictor executes the business logic.
5. The database is updated for authenticated analysis history when required.
6. A structured JSON response is returned to the frontend.

## 4. Design principles

- Versioned API surface: `/api/v1`
- Separation of concerns between UI, routes, services, and ML
- Feature validation before inference
- Local demo config by default, not production defaults
- Educational clarity over industrial protection claims

## 5. Deployment model

The project is designed for local development with the launcher script and a Vercel-hosted frontend. For production, the recommended progression is:

- move runtime secrets to environment-managed storage
- use a managed Postgres database instead of SQLite
- add telemetry and structured logs
- treat the model as a simulation engine rather than a live protection relay

## 6. Recommended future expansion

The current architecture is already close to a scalable enterprise layout. Future modules could be added under the same conventions as:

- `backend/app/api/routes/protection.py`
- `backend/app/electrical/*.py`
- `backend/app/reports/*.py`
- `backend/app/ml/explainability.py`

This preserves the current architecture while making the platform easier to extend without architectural duplication.
