# Voltaris AI API Contract

## Base URL

For local development:

- Backend: `http://127.0.0.1:8000`
- API prefix: `/api/v1`

## Health and metadata

### `GET /api/v1/health`

Returns the backend health information and model readiness.

Example response:

```json
{
  "status": "ok",
  "app_name": "Voltaris AI",
  "model_ready": true,
  "version": "phaseguard-rf-1.0"
}
```

## Authentication

### `POST /api/v1/auth/register`

Creates a new user account.

Request body:

```json
{
  "email": "user@example.com",
  "password": "SecurePass1x",
  "full_name": "Test User"
}
```

Response (local/dev mode): includes a `dev_verification_token` for testing without email delivery.

### `POST /api/v1/auth/verify-email`

Verifies an emailed or dev token.

```json
{
  "token": "<verification-token>"
}
```

### `POST /api/v1/auth/login`

Signs a user in.

```json
{
  "email": "user@example.com",
  "password": "SecurePass1x"
}
```

In a two-factor-enabled account, the response will indicate that a TOTP challenge is required.

### `POST /api/v1/auth/2fa/setup`

Creates a TOTP secret and QR code for enrollment.

### `POST /api/v1/auth/2fa/activate`

Activates TOTP using the current user session.

### `POST /api/v1/auth/2fa/verify`

Completes a login with the authenticator code.

### `POST /api/v1/auth/2fa/recover`

Uses a recovery code to bypass the authenticator flow.

### `POST /api/v1/auth/logout`

Ends the active session.

## Fault prediction

### `POST /api/v1/predictions`

Generates a fault classification for six required features.

Request body:

```json
{
  "Ia": 55.5,
  "Ib": -1.2,
  "Ic": -54.3,
  "Va": 0.4,
  "Vb": -0.2,
  "Vc": -0.2
}
```

Example response:

```json
{
  "fault_type": "AG",
  "fault_label": "AG",
  "confidence": 0.92,
  "class_scores": {
    "ABC": 0.02,
    "ABCG": 0.01,
    "ABG": 0.03,
    "AG": 0.92,
    "BC": 0.01,
    "No Fault": 0.01
  },
  "phase_status": {
    "phase_a": "faulted",
    "phase_b": "healthy",
    "phase_c": "healthy"
  },
  "model_version": "phaseguard-rf-1.0"
}
```

### `GET /api/v1/predictions/model`

Returns current model metadata, including the expected six features and class names.

## Saved analysis history

### `POST /api/v1/analyses`

Persists a user-owned analysis record.

### `GET /api/v1/analyses`

Lists the current user’s saved analyses.

### `GET /api/v1/analyses/{analysis_id}`

Returns a single analysis by ID.

### `DELETE /api/v1/analyses/{analysis_id}`

Deletes a single user-owned analysis.

## Notes for frontend integration

- The frontend should call the API through a centralized service module rather than embedded fetch logic inside each page.
- Models and schemas should remain aligned with the backend contract to avoid frontend drift.
- Authenticated routes require the session cookie managed by the backend.
- All predictions are model-driven simulation outputs and should be labeled as educational analysis, not protection-device decisions.
