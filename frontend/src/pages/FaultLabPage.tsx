import { useCallback, useEffect, useRef, useState } from "react";
import { api, PredictionResponse, ModelInfo } from "../services/api";

const FIELD_ORDER = ["Ia", "Ib", "Ic", "Va", "Vb", "Vc"] as const;
type FieldKey = (typeof FIELD_ORDER)[number];
type InputValues = Record<FieldKey, string>;

type Status = "waiting" | "processing" | "success" | "error";

const DEFAULT_VALUES: InputValues = {
  Ia: "55.5",
  Ib: "-1.2",
  Ic: "-54.3",
  Va: "0.40",
  Vb: "-0.20",
  Vc: "-0.20",
};

const FIELD_META: Record<
  FieldKey,
  { label: string; unit: string; min: number; max: number; step: number; placeholder: string }
> = {
  Ia: { label: "Phase A Current (Ia)", unit: "A", min: -2000, max: 2000, step: 0.1, placeholder: "e.g. 55.5" },
  Ib: { label: "Phase B Current (Ib)", unit: "A", min: -2000, max: 2000, step: 0.1, placeholder: "e.g. -1.2" },
  Ic: { label: "Phase C Current (Ic)", unit: "A", min: -2000, max: 2000, step: 0.1, placeholder: "e.g. -54.3" },
  Va: { label: "Phase A Voltage (Va)", unit: "pu", min: -2, max: 2, step: 0.01, placeholder: "e.g. 0.40" },
  Vb: { label: "Phase B Voltage (Vb)", unit: "pu", min: -2, max: 2, step: 0.01, placeholder: "e.g. -0.20" },
  Vc: { label: "Phase C Voltage (Vc)", unit: "pu", min: -2, max: 2, step: 0.01, placeholder: "e.g. -0.20" },
};

/* ---------- Training-range boundaries for OOD warnings ---------- */
const TRAINING_RANGE: Record<FieldKey, { min: number; max: number }> = {
  Ia: { min: -900, max: 900 },
  Ib: { min: -900, max: 900 },
  Ic: { min: -900, max: 900 },
  Va: { min: -0.65, max: 0.65 },
  Vb: { min: -0.65, max: 0.65 },
  Vc: { min: -0.65, max: 0.65 },
};

/* ---------- Engineering fault name mapping ---------- */
const FAULT_DISPLAY_NAMES: Record<string, string> = {
  "No Fault": "Healthy Operation – No Fault",
  "AG": "Single Line-to-Ground Fault (A-G)",
  "ABG": "Double Line-to-Ground Fault (A-B-G)",
  "BC": "Line-to-Line Fault (B-C)",
  "ABC": "Three-Phase Fault (Without Ground)",
  "ABCG": "Three-Phase-to-Ground Fault",
};

const FAULT_EXPLANATIONS: Record<string, string> = {
  "No Fault": "No fault condition is indicated by the classifier. The entered current and voltage values are consistent with normal balanced three-phase operation as seen by the model.",
  "AG": "A single line-to-ground fault involves one phase (Phase A) making contact with ground. This typically causes elevated current in the faulted phase and a ground return path. It is the most common fault type in power systems.",
  "ABG": "A double line-to-ground fault involves two phases (A and B) faulting simultaneously with ground involvement. Both faulted phases show abnormal current magnitudes and a ground return path is active.",
  "BC": "A line-to-line fault involves two phases (B and C) making contact with each other without ground involvement. Both phases show abnormal current magnitudes while the unfaulted phase may remain relatively normal.",
  "ABC": "A three-phase fault involves all three phases without ground involvement. This is a symmetrical fault type. Note: the model may have difficulty distinguishing ABC from ABCG due to similar instantaneous signatures in the feature set.",
  "ABCG": "A three-phase-to-ground fault involves all three phases and ground. This is the most severe fault type. Distinguishing ABCG from ABC is known to be challenging for this feature set as both produce similar instantaneous current and voltage patterns.",
};

function getEngineeringFaultName(modelLabel: string): string {
  return FAULT_DISPLAY_NAMES[modelLabel] ?? `Unknown Fault Type (${modelLabel})`;
}

function getFaultExplanation(modelLabel: string): string {
  return FAULT_EXPLANATIONS[modelLabel] ?? "The classifier returned a fault class not present in the known mapping. The original model label is shown for reference.";
}

/* ---------- Utility functions ---------- */

function parseNumericValue(raw: string): number | null {
  if (raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function validateField(key: FieldKey, raw: string): string | null {
  if (raw.trim() === "") return `${FIELD_META[key].label} is required.`;

  const value = parseNumericValue(raw);
  if (value === null) return `Enter a valid numeric value for ${FIELD_META[key].label}.`;

  const { min, max } = FIELD_META[key];
  if (value < min || value > max) {
    return `${FIELD_META[key].label} must be between ${min} and ${max} ${FIELD_META[key].unit}.`;
  }

  return null;
}

function validateAll(values: InputValues): Partial<Record<FieldKey, string>> {
  const nextErrors: Partial<Record<FieldKey, string>> = {};

  for (const key of FIELD_ORDER) {
    const error = validateField(key, values[key]);
    if (error) {
      nextErrors[key] = error;
    }
  }

  return nextErrors;
}

function getPayload(values: InputValues): Record<FieldKey, number> | null {
  const payload: Partial<Record<FieldKey, number>> = {};

  for (const key of FIELD_ORDER) {
    const numberValue = parseNumericValue(values[key]);
    if (numberValue === null) return null;
    payload[key] = numberValue;
  }

  return payload as Record<FieldKey, number>;
}

function getOodWarnings(values: InputValues): string[] {
  const warnings: string[] = [];
  for (const key of FIELD_ORDER) {
    const value = parseNumericValue(values[key]);
    if (value === null) continue;
    const range = TRAINING_RANGE[key];
    if (value < range.min || value > range.max) {
      warnings.push(
        `${FIELD_META[key].label}: ${value} ${FIELD_META[key].unit} is outside the estimated training range (${range.min} to ${range.max} ${FIELD_META[key].unit}). Prediction reliability may be reduced.`
      );
    }
  }
  return warnings;
}

export function FaultLabPage() {
  const [values, setValues] = useState<InputValues>({ ...DEFAULT_VALUES });
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [result, setResult] = useState<PredictionResponse | null>(null);
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(null);
  const [status, setStatus] = useState<Status>("waiting");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showModelDetails, setShowModelDetails] = useState(false);
  const [showSliders, setShowSliders] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /* Fetch model info on mount */
  useEffect(() => {
    api.modelInfo().then(setModelInfo).catch(() => {});
  }, []);

  const drawWaveform = useCallback((currentA: number, currentB: number, currentC: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const mid = h / 2;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#fafbf9";
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "#e5e8e3";
    ctx.lineWidth = 1;
    for (let y = 0; y <= h; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Zero-line
    ctx.strokeStyle = "#cdd3cb";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(w, mid);
    ctx.stroke();
    ctx.setLineDash([]);

    const scale = (value: number) => {
      const amplitude = (h / 2 - 16) * (value / 450);
      return Math.max(-(h / 2 - 8), Math.min(h / 2 - 8, amplitude));
    };

    const phases = [
      { value: scale(currentA), phase: 0, color: "#bd6656" },
      { value: scale(currentB), phase: (2 * Math.PI) / 3, color: "#54866c" },
      { value: scale(currentC), phase: (4 * Math.PI) / 3, color: "#587d9a" },
    ];

    const freq = 0.04;
    for (const phase of phases) {
      ctx.beginPath();
      ctx.strokeStyle = phase.color;
      ctx.lineWidth = 2;
      for (let x = 0; x < w; x++) {
        const y = mid - phase.value * Math.sin(x * freq + phase.phase);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }, []);

  /* Draw initial waveform */
  useEffect(() => {
    drawWaveform(55.5, -1.2, -54.3);
  }, [drawWaveform]);

  const handleFieldChange = (key: FieldKey, inputValue: string) => {
    const nextValues = { ...values, [key]: inputValue };
    setValues(nextValues);

    const nextErrors = { ...errors };
    const fieldError = validateField(key, inputValue);
    if (fieldError) {
      nextErrors[key] = fieldError;
    } else {
      delete nextErrors[key];
    }
    setErrors(nextErrors);

    const currentA = parseNumericValue(nextValues.Ia) ?? 0;
    const currentB = parseNumericValue(nextValues.Ib) ?? 0;
    const currentC = parseNumericValue(nextValues.Ic) ?? 0;
    drawWaveform(currentA, currentB, currentC);

    setStatus("waiting");
    setErrorMessage(null);
    setResult(null);
  };

  const handleSliderChange = (key: FieldKey, sliderValue: string) => {
    handleFieldChange(key, sliderValue);
  };

  const handleReset = () => {
    setValues({ ...DEFAULT_VALUES });
    setErrors({});
    setResult(null);
    setStatus("waiting");
    setErrorMessage(null);
    drawWaveform(55.5, -1.2, -54.3);
  };

  const handleClear = () => {
    const emptyValues = { Ia: "", Ib: "", Ic: "", Va: "", Vb: "", Vc: "" };
    setValues(emptyValues);
    setErrors({});
    setResult(null);
    setStatus("waiting");
    setErrorMessage(null);
    drawWaveform(0, 0, 0);
  };

  const handlePredict = async () => {
    const nextErrors = validateAll(values);
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      setStatus("error");
      setErrorMessage("Resolve the highlighted fields before submitting a prediction.");
      setResult(null);
      return;
    }

    const payload = getPayload(values);
    if (!payload) {
      setStatus("error");
      setErrorMessage("Input values are incomplete or invalid.");
      setResult(null);
      return;
    }

    setLoading(true);
    setStatus("processing");
    setErrorMessage(null);

    try {
      const prediction = await api.predict(payload);
      setResult(prediction);
      setStatus("success");
      setErrorMessage(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Prediction request failed.";
      setResult(null);
      setStatus("error");
      setErrorMessage(message);
    } finally {
      setLoading(false);
    }
  };

  const isReadyToSubmit =
    FIELD_ORDER.every((key) => values[key].trim() !== "") &&
    Object.keys(validateAll(values)).length === 0;

  const statusText =
    status === "processing"
      ? "Processing prediction"
      : status === "success"
        ? "Prediction successful"
        : status === "error"
          ? "Invalid input or API error"
          : "Waiting for input";

  const oodWarnings = getOodWarnings(values);

  return (
    <>
      <h1 className="section-title">Fault Lab</h1>
      <p className="muted" style={{ marginBottom: "1.25rem" }}>
        Enter the six electrical measurements in the exact order Ia, Ib, Ic, Va, Vb, Vc. Values are sent to the existing FastAPI Random Forest model and the returned class scores are shown as uncalibrated model scores, not calibrated probabilities.
      </p>

      <div className="grid-2">
        {/* ─── Input Card ─── */}
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
            <h2 style={{ fontSize: "1.1rem", marginBottom: 0 }}>Electrical Inputs</h2>
            <div className="status-chip">{statusText}</div>
          </div>

          {/* OOD Warnings */}
          {oodWarnings.length > 0 && (
            <div className="alert alert-warning" style={{ marginTop: "0.85rem" }}>
              <strong style={{ display: "block", marginBottom: "0.3rem" }}>⚠ Out-of-distribution warning</strong>
              <span style={{ fontSize: "0.82rem" }}>
                One or more input values exceed the estimated training range. The UI accepts values in the wider range shown below, but the model was trained on a narrower range. Predictions outside the training distribution may be unreliable.
              </span>
              <ul style={{ marginTop: "0.4rem", paddingLeft: "1.15rem", fontSize: "0.8rem" }}>
                {oodWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          {/* Currents */}
          <div style={{ marginTop: "1rem" }}>
            <div className="field-section-label">Currents</div>
            <div className="field-grid">
              {(["Ia", "Ib", "Ic"] as const).map((key) => (
                <div className="field-row" key={key}>
                  <label htmlFor={key}>
                    {FIELD_META[key].label} <span>({FIELD_META[key].unit})</span>
                  </label>
                  <input
                    id={key}
                    type="number"
                    inputMode="decimal"
                    step={FIELD_META[key].step}
                    min={FIELD_META[key].min}
                    max={FIELD_META[key].max}
                    placeholder={FIELD_META[key].placeholder}
                    value={values[key]}
                    onChange={(event) => handleFieldChange(key, event.target.value)}
                    aria-invalid={Boolean(errors[key])}
                  />
                  {showSliders && (
                    <input
                      type="range"
                      min={FIELD_META[key].min}
                      max={FIELD_META[key].max}
                      step={FIELD_META[key].step}
                      value={parseNumericValue(values[key]) ?? 0}
                      onChange={(e) => handleSliderChange(key, e.target.value)}
                      style={{ width: "100%", accentColor: "var(--accent)" }}
                    />
                  )}
                  {errors[key] ? <small className="field-error">{errors[key]}</small> : <small className="field-hint">Range: {FIELD_META[key].min} to {FIELD_META[key].max} | Training: ~{TRAINING_RANGE[key].min} to {TRAINING_RANGE[key].max}</small>}
                </div>
              ))}
            </div>
          </div>

          {/* Voltages */}
          <div style={{ marginTop: "1.25rem" }}>
            <div className="field-section-label">Voltages</div>
            <div className="field-grid">
              {(["Va", "Vb", "Vc"] as const).map((key) => (
                <div className="field-row" key={key}>
                  <label htmlFor={key}>
                    {FIELD_META[key].label} <span>({FIELD_META[key].unit})</span>
                  </label>
                  <input
                    id={key}
                    type="number"
                    inputMode="decimal"
                    step={FIELD_META[key].step}
                    min={FIELD_META[key].min}
                    max={FIELD_META[key].max}
                    placeholder={FIELD_META[key].placeholder}
                    value={values[key]}
                    onChange={(event) => handleFieldChange(key, event.target.value)}
                    aria-invalid={Boolean(errors[key])}
                  />
                  {showSliders && (
                    <input
                      type="range"
                      min={FIELD_META[key].min}
                      max={FIELD_META[key].max}
                      step={FIELD_META[key].step}
                      value={parseNumericValue(values[key]) ?? 0}
                      onChange={(e) => handleSliderChange(key, e.target.value)}
                      style={{ width: "100%", accentColor: "var(--accent)" }}
                    />
                  )}
                  {errors[key] ? <small className="field-error">{errors[key]}</small> : <small className="field-hint">Range: {FIELD_META[key].min} to {FIELD_META[key].max} | Training: ~{TRAINING_RANGE[key].min} to {TRAINING_RANGE[key].max}</small>}
                </div>
              ))}
            </div>
          </div>

          {/* Buttons */}
          <div className="action-row" style={{ marginTop: "1.5rem" }}>
            <button type="button" className="btn btn-ghost" onClick={handleReset}>
              Reset Inputs
            </button>
            <button type="button" className="btn btn-ghost" onClick={handleClear}>
              Clear Inputs
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowSliders(!showSliders)}
              style={{ marginLeft: "auto" }}
            >
              {showSliders ? "Hide Sliders" : "Show Sliders"}
            </button>
            <button type="button" className="btn btn-primary" onClick={handlePredict} disabled={loading || !isReadyToSubmit}>
              {loading ? "Predicting…" : "Predict Fault"}
            </button>
          </div>
        </div>

        {/* ─── Waveform Card ─── */}
        <div className="card">
          <h2 style={{ fontSize: "1.1rem" }}>Three-Phase Waveform</h2>
          <p className="muted" style={{ fontSize: "0.8rem", marginBottom: "0.6rem" }}>
            <strong>Illustrative</strong> three-phase current waveforms generated from the entered phase-current amplitudes. This is not measured grid data. Frequency and phase offsets are assumed (120° separation) for visual context only.
          </p>
          <div className="waveform-wrap">
            <canvas ref={canvasRef} width={620} height={260} aria-label="Three-phase current waveform (illustrative)" />
          </div>
          <div className="legend">
            <span className="a">Phase A</span>
            <span className="b">Phase B</span>
            <span className="c">Phase C</span>
          </div>
        </div>
      </div>

      {/* ─── Prediction Summary Card ─── */}
      <div className="card" style={{ marginTop: "1.25rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "1.1rem", marginBottom: 0 }}>Prediction Summary</h2>
          {result && <span className="status-chip success">{getEngineeringFaultName(result.fault_type)}</span>}
        </div>

        {errorMessage && <div className="alert alert-error" style={{ marginTop: "1rem" }}>{errorMessage}</div>}
        {!result && !errorMessage && status === "waiting" && (
          <div className="alert alert-info" style={{ marginTop: "1rem" }}>Waiting for valid six-feature input. Enter values and click Predict Fault.</div>
        )}

        {result && (
          <>
            {/* Main fault name and explanation */}
            <div className="fault-result-hero" style={{ marginTop: "1rem" }}>
              <div className="result-item" style={{ marginBottom: "0.5rem" }}>
                <div className="label">PREDICTED FAULT</div>
                <div className="value" style={{ fontSize: "1.3rem", color: "var(--accent)" }}>
                  {getEngineeringFaultName(result.fault_type)}
                </div>
              </div>
              <p className="fault-explanation" style={{ color: "var(--text-muted)", fontSize: "0.9rem", lineHeight: "1.6", marginTop: "0.5rem" }}>
                {getFaultExplanation(result.fault_type)}
              </p>
            </div>

            {/* Result grid */}
            <div className="result-grid" style={{ marginTop: "1rem" }}>
              <div className="result-item">
                <div className="label">Fault classification</div>
                <div className="value" style={{ fontSize: "0.95rem" }}>{getEngineeringFaultName(result.fault_type)}</div>
              </div>
              <div className="result-item">
                <div className="label">Peak model score</div>
                <div className="value" style={{ fontSize: "0.95rem" }}>{(result.confidence * 100).toFixed(1)}%</div>
              </div>
              <div className="result-item">
                <div className="label">Model version</div>
                <div className="value" style={{ fontSize: "0.95rem" }}>{result.model_version}</div>
              </div>
              <div className="result-item">
                <div className="label">Prediction status</div>
                <div className="value" style={{ fontSize: "0.95rem" }}>{statusText}</div>
              </div>
            </div>

            {/* Input values used */}
            <div className="input-values-panel" style={{ marginTop: "0.75rem" }}>
              <div className="label">Input values sent to model</div>
              <div className="inline-values">
                {FIELD_ORDER.map((key) => (
                  <span key={key} className="feature-pill">
                    {key}: {result.features_used[FIELD_ORDER.indexOf(key)]}
                  </span>
                ))}
              </div>
            </div>

            {/* Phase status pills */}
            <div className="pills" aria-label="Phase status" style={{ marginTop: "1rem" }}>
              <span className={`pill ${result.phase_status.A ? "faulted" : "healthy"}`}>
                Phase A: {result.phase_status.A ? "Faulted" : "Healthy"}
              </span>
              <span className={`pill ${result.phase_status.B ? "faulted" : "healthy"}`}>
                Phase B: {result.phase_status.B ? "Faulted" : "Healthy"}
              </span>
              <span className={`pill ${result.phase_status.C ? "faulted" : "healthy"}`}>
                Phase C: {result.phase_status.C ? "Faulted" : "Healthy"}
              </span>
              <span className={`pill ${result.phase_status.ground ? "faulted" : "healthy"}`}>
                Ground: {result.phase_status.ground ? "Involved" : "Not involved"}
              </span>
            </div>

            {/* Class score table with engineering names */}
            <h3 style={{ fontSize: "0.95rem", marginTop: "1.25rem", marginBottom: "0.25rem" }}>Class Scores (Uncalibrated Model Scores)</h3>
            <table className="scores-table">
              <thead>
                <tr>
                  <th>Fault Type</th>
                  <th>Model Score</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(result.class_scores)
                  .sort((a, b) => b[1] - a[1])
                  .map(([className, score]) => (
                    <tr key={className} style={className === result.fault_type ? { fontWeight: 600, background: "#f4f8f5" } : undefined}>
                      <td>{getEngineeringFaultName(className)}</td>
                      <td>{(score * 100).toFixed(1)}%</td>
                    </tr>
                  ))}
              </tbody>
            </table>

            {/* Disclaimers */}
            <p className="disclaimer" style={{ marginTop: "1rem" }}>
              Model scores shown are the uncalibrated outputs of the Random Forest classifier's predict_proba method. They should be treated as relative model scores, not calibrated probabilities. The peak score is the maximum class score returned.
            </p>
            <p className="disclaimer" style={{ marginTop: "0.5rem" }}>
              The classifier does not independently determine fault location, fault impedance, sequence components, protection relay operation, or fault-clearing time.
            </p>
            <p className="disclaimer">{result.disclaimer}</p>

            {/* Expandable model details */}
            <div style={{ marginTop: "1.25rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowModelDetails(!showModelDetails)}
                style={{ fontSize: "0.82rem" }}
              >
                {showModelDetails ? "▾ Hide Model Details" : "▸ Show Model Details"}
              </button>

              {showModelDetails && (
                <div className="model-details-panel" style={{ marginTop: "0.65rem" }}>
                  <table className="scores-table" style={{ fontSize: "0.82rem" }}>
                    <tbody>
                      <tr>
                        <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Original model label</td>
                        <td><code style={{ fontFamily: "var(--mono)" }}>{result.fault_type}</code></td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Model version</td>
                        <td>{result.model_version}</td>
                      </tr>
                      {modelInfo?.estimator && (
                        <tr>
                          <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Estimator type</td>
                          <td>{modelInfo.estimator}</td>
                        </tr>
                      )}
                      {modelInfo?.n_features !== undefined && (
                        <tr>
                          <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Number of features</td>
                          <td>{modelInfo.n_features}</td>
                        </tr>
                      )}
                      <tr>
                        <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Input features (ordered)</td>
                        <td><code style={{ fontFamily: "var(--mono)" }}>{FIELD_ORDER.join(", ")}</code></td>
                      </tr>
                      {modelInfo?.classes && (
                        <tr>
                          <td style={{ fontWeight: 600, color: "var(--text-muted)" }}>Model classes</td>
                          <td><code style={{ fontFamily: "var(--mono)" }}>{modelInfo.classes.join(", ")}</code></td>
                        </tr>
                      )}
                    </tbody>
                  </table>

                  <h4 style={{ fontSize: "0.82rem", marginTop: "0.75rem", color: "var(--text-muted)" }}>Raw model scores</h4>
                  <table className="scores-table" style={{ fontSize: "0.82rem" }}>
                    <thead>
                      <tr>
                        <th>Original Label</th>
                        <th>Engineering Name</th>
                        <th>Raw Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(result.class_scores)
                        .sort((a, b) => b[1] - a[1])
                        .map(([className, score]) => (
                          <tr key={className}>
                            <td><code style={{ fontFamily: "var(--mono)" }}>{className}</code></td>
                            <td>{getEngineeringFaultName(className)}</td>
                            <td>{score.toFixed(4)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
