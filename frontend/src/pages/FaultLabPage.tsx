import { useRef, useState } from "react";
import { api, type PredictionResponse } from "../services/api";
import "./FaultLabPage.css";

const FIELD_ORDER = ["Ia", "Ib", "Ic", "Va", "Vb", "Vc"] as const;
type FieldKey = (typeof FIELD_ORDER)[number];
type InputValues = Record<FieldKey, string>;
type WaveformView = "current" | "voltage";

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
  { phase: string; type: WaveformView; unit: string; min: number; max: number; step: number }
> = {
  Ia: { phase: "A", type: "current", unit: "A", min: -2000, max: 2000, step: 0.1 },
  Ib: { phase: "B", type: "current", unit: "A", min: -2000, max: 2000, step: 0.1 },
  Ic: { phase: "C", type: "current", unit: "A", min: -2000, max: 2000, step: 0.1 },
  Va: { phase: "A", type: "voltage", unit: "pu", min: -2, max: 2, step: 0.01 },
  Vb: { phase: "B", type: "voltage", unit: "pu", min: -2, max: 2, step: 0.01 },
  Vc: { phase: "C", type: "voltage", unit: "pu", min: -2, max: 2, step: 0.01 },
};

const TRAINING_RANGE: Record<FieldKey, { min: number; max: number }> = {
  Ia: { min: -900, max: 900 },
  Ib: { min: -900, max: 900 },
  Ic: { min: -900, max: 900 },
  Va: { min: -0.65, max: 0.65 },
  Vb: { min: -0.65, max: 0.65 },
  Vc: { min: -0.65, max: 0.65 },
};

const CLASSIFICATIONS: Record<string, string> = {
  AG: "Single line-to-ground fault",
  ABG: "Double line-to-ground fault",
  ABC: "Three-phase fault",
  ABCG: "Three-phase-to-ground fault",
  BC: "Line-to-line fault",
  "No Fault": "No fault detected",
};

const PHASES = [
  { key: "A", color: "#37d6b0" },
  { key: "B", color: "#53a8ff" },
  { key: "C", color: "#b28aff" },
] as const;

const WAVEFORM_FREQUENCY_HZ = 50;
const WAVEFORM_CYCLES = 2;
const WAVEFORM_SAMPLES = 121;
const WAVEFORM_DURATION_SECONDS = WAVEFORM_CYCLES / WAVEFORM_FREQUENCY_HZ;
const SVG_WIDTH = 720;
const SVG_HEIGHT = 310;
const PLOT = { left: 76, right: 702, top: 20, bottom: 246 };

function parseNumericValue(raw: string): number | null {
  if (raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function validateField(key: FieldKey, raw: string): string | null {
  const field = FIELD_META[key];
  if (raw.trim() === "") return `Phase ${field.phase} ${field.type} is required.`;

  const value = parseNumericValue(raw);
  if (value === null) return `Enter a valid number for phase ${field.phase} ${field.type}.`;
  if (value < field.min || value > field.max) {
    return `Must be between ${field.min} and ${field.max} ${field.unit}.`;
  }
  return null;
}

function validateAll(values: InputValues): Partial<Record<FieldKey, string>> {
  const errors: Partial<Record<FieldKey, string>> = {};
  for (const key of FIELD_ORDER) {
    const error = validateField(key, values[key]);
    if (error) errors[key] = error;
  }
  return errors;
}

function getPayload(values: InputValues): Record<FieldKey, number> | null {
  const payload: Partial<Record<FieldKey, number>> = {};
  for (const key of FIELD_ORDER) {
    const value = parseNumericValue(values[key]);
    if (value === null) return null;
    payload[key] = value;
  }
  return payload as Record<FieldKey, number>;
}

function formatValue(value: number, unit: WaveformView): string {
  return `${value.toFixed(unit === "current" ? 1 : 3)} ${unit === "current" ? "A" : "pu"}`;
}

function getWaveformData(values: InputValues, view: WaveformView) {
  const fields = view === "current" ? (["Ia", "Ib", "Ic"] as const) : (["Va", "Vb", "Vc"] as const);
  const amplitudes = fields.map((field) => Math.abs(parseNumericValue(values[field]) ?? 0));
  const fallbackScale = view === "current" ? 1 : 0.1;
  const maxAmplitude = Math.max(...amplitudes, fallbackScale) * 1.1;
  const phases = PHASES.map((phase, index) => {
    const amplitude = amplitudes[index];
    const angleRadians = (index === 0 ? 0 : index === 1 ? -120 : 120) * (Math.PI / 180);
    const points = Array.from({ length: WAVEFORM_SAMPLES }, (_, sampleIndex) => {
      const progress = sampleIndex / (WAVEFORM_SAMPLES - 1);
      const time = progress * WAVEFORM_DURATION_SECONDS;
      const value =
        amplitude * Math.sin(2 * Math.PI * WAVEFORM_FREQUENCY_HZ * time + angleRadians);
      const x = PLOT.left + progress * (PLOT.right - PLOT.left);
      const y = PLOT.bottom - ((value + maxAmplitude) / (2 * maxAmplitude)) * (PLOT.bottom - PLOT.top);
      return { x, y };
    });
    const path = points
      .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
      .join(" ");
    return { ...phase, path, amplitude };
  });
  return { phases, maxAmplitude };
}

function WaveformChart({
  values,
  view,
  result,
}: {
  values: InputValues;
  view: WaveformView;
  result: PredictionResponse | null;
}) {
  const { phases, maxAmplitude } = getWaveformData(values, view);
  const amplitudeTicks = [-1, -0.5, 0, 0.5, 1];
  const timeTicks = [0, 10, 20, 30, 40];
  const unit = view === "current" ? "A" : "pu";
  const classifierLabel = result ? `Classifier label: ${result.fault_type}` : "No classification yet";

  return (
    <div className="fault-waveform">
      <div className="fault-waveform-toolbar">
        <span className="fault-waveform-class">{classifierLabel}</span>
      </div>
      <div className="fault-chart-scroll">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          role="img"
          aria-label={`${view === "current" ? "Current" : "Voltage"} illustrative three-phase waveform, ${unit} versus time in milliseconds`}
        >
          <text className="fault-axis-title" transform="translate(18 144) rotate(-90)" textAnchor="middle">
            Amplitude ({unit})
          </text>
          {amplitudeTicks.map((fraction) => {
            const y = PLOT.bottom - ((fraction + 1) / 2) * (PLOT.bottom - PLOT.top);
            const value = fraction * maxAmplitude;
            return (
              <g key={fraction}>
                <line
                  className={fraction === 0 ? "fault-zero-line" : "fault-grid-line"}
                  x1={PLOT.left}
                  x2={PLOT.right}
                  y1={y}
                  y2={y}
                />
                <text className="fault-tick-label" x={PLOT.left - 10} y={y + 4} textAnchor="end">
                  {value.toFixed(view === "current" ? 1 : 2)}
                </text>
              </g>
            );
          })}
          {timeTicks.map((tick) => {
            const x = PLOT.left + (tick / 40) * (PLOT.right - PLOT.left);
            return (
              <g key={tick}>
                <line className="fault-grid-line vertical" x1={x} x2={x} y1={PLOT.top} y2={PLOT.bottom} />
                <text className="fault-tick-label" x={x} y={PLOT.bottom + 19} textAnchor="middle">
                  {tick}
                </text>
              </g>
            );
          })}
          <line className="fault-axis-line" x1={PLOT.left} x2={PLOT.left} y1={PLOT.top} y2={PLOT.bottom} />
          <line className="fault-axis-line" x1={PLOT.left} x2={PLOT.right} y1={PLOT.bottom} y2={PLOT.bottom} />
          <text className="fault-axis-title" x={(PLOT.left + PLOT.right) / 2} y={SVG_HEIGHT - 12} textAnchor="middle">
            Time (ms)
          </text>
          {phases.map((phase) => (
            <path
              key={phase.key}
              d={phase.path}
              fill="none"
              stroke={phase.color}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </svg>
      </div>
      <div className="fault-phase-legend" aria-label="Phase legend">
        {phases.map((phase) => (
          <span key={phase.key}>
            <i style={{ backgroundColor: phase.color }} />
            Phase {phase.key}
            <small>{formatValue(phase.amplitude, view)} peak scale</small>
          </span>
        ))}
      </div>
      <div className="fault-simulation-note">
        <strong>SIMULATED · illustrative only</strong>
        <p>
          {WAVEFORM_FREQUENCY_HZ} Hz, {WAVEFORM_CYCLES} cycles; assumed phase angles 0°, −120°, +120°.
          Each trace amplitude is scaled from the absolute value of its corresponding input scalar.
          Scalar samples cannot determine actual amplitudes, angles, or transients. The prediction
          does not reconstruct these traces, and no fault interval is available to highlight.
        </p>
      </div>
      {result && (
        <p className="fault-classification-note">
          The returned class ({result.fault_type}) is a classification only; it does not change or
          imply a simulated fault transient.
        </p>
      )}
    </div>
  );
}

function getDiagnosis(result: PredictionResponse) {
  const faultedPhases = (["A", "B", "C"] as const).filter((phase) => result.phase_status[phase]);
  return {
    classification: CLASSIFICATIONS[result.fault_type] ?? "Unmapped classifier output",
    faultedPhases,
  };
}

export function FaultLabPage() {
  const [values, setValues] = useState<InputValues>({ ...DEFAULT_VALUES });
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [result, setResult] = useState<PredictionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [view, setView] = useState<WaveformView>("current");
  const requestSequence = useRef(0);

  const handleFieldChange = (key: FieldKey, inputValue: string) => {
    requestSequence.current += 1;
    setValues((current) => ({ ...current, [key]: inputValue }));
    setErrors((current) => {
      const next = { ...current };
      const error = validateField(key, inputValue);
      if (error) next[key] = error;
      else delete next[key];
      return next;
    });
    setResult(null);
    setLoading(false);
    setErrorMessage(null);
  };

  const handleReset = () => {
    requestSequence.current += 1;
    setValues({ ...DEFAULT_VALUES });
    setErrors({});
    setResult(null);
    setLoading(false);
    setErrorMessage(null);
  };

  const handleClearResult = () => {
    requestSequence.current += 1;
    setResult(null);
    setLoading(false);
    setErrorMessage(null);
  };

  const handlePredict = async () => {
    const nextErrors = validateAll(values);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setResult(null);
      setErrorMessage("Correct the highlighted measurements before analysis.");
      return;
    }

    const payload = getPayload(values);
    if (!payload) {
      setResult(null);
      setErrorMessage("The measurements are incomplete or invalid.");
      return;
    }

    const requestId = ++requestSequence.current;
    setLoading(true);
    setResult(null);
    setErrorMessage(null);

    try {
      const prediction = await api.predict(payload);
      if (requestSequence.current === requestId) setResult(prediction);
    } catch (error) {
      if (requestSequence.current === requestId) {
        setResult(null);
        setErrorMessage(error instanceof Error ? error.message : "The analysis request failed.");
      }
    } finally {
      if (requestSequence.current === requestId) setLoading(false);
    }
  };

  const diagnosis = result ? getDiagnosis(result) : null;
  const readyToAnalyze =
    Object.keys(validateAll(values)).length === 0 && FIELD_ORDER.every((key) => values[key].trim() !== "");
  const outOfTrainingRange = FIELD_ORDER.filter((key) => {
    const value = parseNumericValue(values[key]);
    return value !== null && (value < TRAINING_RANGE[key].min || value > TRAINING_RANGE[key].max);
  });

  return (
    <div className="fault-lab">
      <header className="fault-lab-header">
        <div>
          <p className="fault-eyebrow">POWER SYSTEMS · PROTECTION STUDY</p>
          <h1>Fault Analysis Lab</h1>
          <p className="fault-lab-intro">
            Classify a three-phase condition from six scalar measurements. The waveforms below are
            illustrative, not reconstructed measurements.
          </p>
        </div>
        <div className="fault-header-tag"><span /> RANDOM FOREST CLASSIFIER</div>
      </header>

      <div className="fault-workspace">
        <section className="fault-panel fault-input-panel" aria-labelledby="fault-input-heading">
          <div className="fault-panel-heading">
            <div>
              <p className="fault-step">01 / INPUT</p>
              <h2 id="fault-input-heading">Input parameters</h2>
            </div>
            <span className="fault-order">Ia · Ib · Ic · Va · Vb · Vc</span>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handlePredict();
            }}
          >
            {(["current", "voltage"] as const).map((group) => (
              <fieldset className="fault-fieldset" key={group}>
                <legend>{group === "current" ? "Phase currents" : "Phase voltages"}</legend>
                <div className="fault-field-grid">
                  {FIELD_ORDER.filter((key) => FIELD_META[key].type === group).map((key) => {
                    const meta = FIELD_META[key];
                    return (
                      <div className="fault-field" key={key}>
                        <label htmlFor={`fault-${key}`}>
                          <span>{meta.phase}</span> {key}
                          <small>{meta.unit}</small>
                        </label>
                        <input
                          id={`fault-${key}`}
                          type="number"
                          inputMode="decimal"
                          step={meta.step}
                          min={meta.min}
                          max={meta.max}
                          value={values[key]}
                          onChange={(event) => handleFieldChange(key, event.target.value)}
                          aria-invalid={Boolean(errors[key])}
                          aria-describedby={errors[key] ? `fault-${key}-error` : `fault-${key}-hint`}
                        />
                        {errors[key] ? (
                          <small id={`fault-${key}-error`} className="fault-field-error" role="alert">
                            {errors[key]}
                          </small>
                        ) : (
                          <small id={`fault-${key}-hint`} className="fault-field-hint">
                            Allowed: {meta.min} to {meta.max} {meta.unit}
                          </small>
                        )}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ))}

            {outOfTrainingRange.length > 0 && (
              <p className="fault-range-note" role="note">
                Outside estimated training range:{" "}
                {outOfTrainingRange.map((key) => `${key} (${TRAINING_RANGE[key].min} to ${TRAINING_RANGE[key].max})`).join(", ")}.
                Results may be less reliable.
              </p>
            )}

            {errorMessage && (
              <div className="fault-error" role="alert">
                {errorMessage}
              </div>
            )}

            <div className="fault-input-actions">
              <button type="button" className="fault-button secondary" onClick={handleReset}>
                Reset inputs
              </button>
              <button type="submit" className="fault-button primary" disabled={loading || !readyToAnalyze}>
                {loading ? "Analysing…" : "Analyse fault"}
              </button>
            </div>
          </form>
          <p className="fault-feature-note">
            Inputs are submitted in the existing model order: Ia, Ib, Ic, Va, Vb, Vc. Currents are
            in amperes; voltages are normalized per-unit values.
          </p>
        </section>

        <section className="fault-panel fault-wave-panel" aria-labelledby="fault-wave-heading">
          <div className="fault-panel-heading">
            <div>
              <p className="fault-step">02 / SIGNALS</p>
              <h2 id="fault-wave-heading">Waveform analysis</h2>
            </div>
            <span className="fault-sim-tag">ILLUSTRATIVE SIMULATION</span>
          </div>
          <div className="fault-signal-tabs" role="group" aria-label="Select signal to plot">
            <button
              type="button"
              className={view === "current" ? "active" : ""}
              aria-pressed={view === "current"}
              onClick={() => setView("current")}
            >
              Current <span>A</span>
            </button>
            <button
              type="button"
              className={view === "voltage" ? "active" : ""}
              aria-pressed={view === "voltage"}
              onClick={() => setView("voltage")}
            >
              Voltage <span>pu</span>
            </button>
          </div>
          <WaveformChart values={values} view={view} result={result} />
        </section>

        <section className="fault-panel fault-diagnosis-panel" aria-labelledby="fault-diagnosis-heading">
          <div className="fault-panel-heading">
            <div>
              <p className="fault-step">03 / RESULT</p>
              <h2 id="fault-diagnosis-heading">Fault diagnosis</h2>
            </div>
            {result && <span className="fault-result-source">BACKEND CLASSIFICATION</span>}
          </div>

          {result && diagnosis ? (
            <>
              <div className="fault-diagnosis-main">
                <div>
                  <p className="fault-result-label">FAULT TYPE</p>
                  <p className="fault-type-code">{result.fault_type}</p>
                </div>
                <div className="fault-classification">
                  <p className="fault-result-label">Classification</p>
                  <p>{diagnosis.classification}</p>
                </div>
              </div>
              <p className="fault-description">{result.description}</p>

              <div className="fault-phase-status" aria-label="Phase status">
                {(["A", "B", "C"] as const).map((phase) => {
                  const faulted = result.phase_status[phase];
                  return (
                    <div className={`fault-status-row ${faulted ? "faulted" : "healthy"}`} key={phase}>
                      <span className="fault-status-phase">Phase {phase}</span>
                      <strong>{faulted ? "FAULTED" : "HEALTHY"}</strong>
                    </div>
                  );
                })}
                <div className={`fault-status-row ${result.phase_status.ground ? "faulted" : "healthy"}`}>
                  <span className="fault-status-phase">Ground</span>
                  <strong>{result.phase_status.ground ? "INVOLVED" : "NOT INVOLVED"}</strong>
                </div>
              </div>
              <p className="faulted-phases">
                <span>Faulted phases</span>
                <strong>{diagnosis.faultedPhases.length ? diagnosis.faultedPhases.join(" · ") : "None"}</strong>
              </p>

              <div className="fault-measurements">
                <p className="fault-result-label">Measurements sent to model</p>
                <div>
                  {FIELD_ORDER.map((key, index) => (
                    <span key={key}>
                      <b>{key}</b>
                      {formatValue(result.features_used[index], FIELD_META[key].type)}
                    </span>
                  ))}
                </div>
              </div>
              <p className="fault-disclaimer">{result.disclaimer}</p>
            </>
          ) : (
            <div className="fault-empty-result">
              <span className="fault-empty-mark" aria-hidden="true">—</span>
              <p>Awaiting analysis</p>
              <small>Enter valid measurements and analyse to see the returned electrical diagnosis.</small>
            </div>
          )}

          <div className="fault-analysis-controls">
            <button type="button" className="fault-button secondary" onClick={() => void handlePredict()} disabled={loading || !readyToAnalyze}>
              Analyse again
            </button>
            <button type="button" className="fault-button quiet" onClick={handleClearResult} disabled={!result && !errorMessage}>
              Clear result
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
