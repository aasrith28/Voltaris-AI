import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type LoadFlowResult,
  type NetworkDefinition,
  type NetworkEquipmentNode,
} from "../services/api";

type OverrideFields = Record<string, string>;

function properties(node: NetworkEquipmentNode): Record<string, unknown> {
  return node.properties ?? {};
}

function isLoadFlowResult(value: LoadFlowResult): boolean {
  return (
    value.status === "completed" &&
    value.convergence_status === "converged" &&
    Array.isArray(value.bus_results) &&
    Array.isArray(value.branch_results) &&
    value.bus_results.every(
      (bus) =>
        Number.isFinite(bus.voltage_kv) &&
        Number.isFinite(bus.voltage_pu) &&
        Number.isFinite(bus.angle_deg),
    ) &&
    value.branch_results.every(
      (branch) =>
        Number.isFinite(branch.active_power_mw) &&
        Number.isFinite(branch.reactive_power_mvar) &&
        Number.isFinite(branch.loading_percent),
    )
  );
}

function parseOverrides(
  input: OverrideFields,
  description: string,
): Record<string, number> {
  const parsed: Record<string, number> = {};
  for (const [equipmentId, rawValue] of Object.entries(input)) {
    if (rawValue.trim() === "") continue;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) {
      throw new Error(`${description} override for ${equipmentId} must be a finite number.`);
    }
    parsed[equipmentId] = value;
  }
  return parsed;
}

function equipmentOfType(network: NetworkDefinition | undefined, types: string[]) {
  return (network?.equipment ?? []).filter((item) => types.includes(item.type.toLowerCase()));
}

export function LoadFlowPage() {
  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [history, setHistory] = useState<LoadFlowResult[]>([]);
  const [result, setResult] = useState<LoadFlowResult | null>(null);
  const [loadingNetworks, setLoadingNetworks] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("Choose a saved network to begin.");
  const [slackBusId, setSlackBusId] = useState("");
  const [toleranceMva, setToleranceMva] = useState("0.000001");
  const [maxIterations, setMaxIterations] = useState("50");
  const [slackVoltagePu, setSlackVoltagePu] = useState("1.0");
  const [generatorVoltagePu, setGeneratorVoltagePu] = useState("1.0");
  const [loadMultiplier, setLoadMultiplier] = useState("1.0");
  const [loadOverrides, setLoadOverrides] = useState<OverrideFields>({});
  const [generatorPowerOverrides, setGeneratorPowerOverrides] = useState<OverrideFields>({});
  const [generatorVoltageOverrides, setGeneratorVoltageOverrides] = useState<OverrideFields>({});
  const [transformerTapOverrides, setTransformerTapOverrides] = useState<OverrideFields>({});

  const selectedNetwork = useMemo(
    () => networks.find((network) => network.id === networkId),
    [networks, networkId],
  );
  const buses = equipmentOfType(selectedNetwork, ["busbar", "bus"]);
  const loads = equipmentOfType(selectedNetwork, ["load"]);
  const generators = equipmentOfType(selectedNetwork, ["generator"]);
  const transformers = equipmentOfType(selectedNetwork, ["transformer"]);

  useEffect(() => {
    let active = true;
    async function loadSavedNetworks() {
      setLoadingNetworks(true);
      try {
        const savedNetworks = await api.listNetworks();
        if (!active) return;
        setNetworks(savedNetworks);
        const firstId = savedNetworks[0]?.id ?? "";
        setNetworkId((current) =>
          current && savedNetworks.some((network) => network.id === current)
            ? current
            : firstId,
        );
        if (savedNetworks.length === 0) setStatus("No saved networks. Create one in Network Builder.");
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load saved networks.");
          setStatus("Network API unavailable.");
        }
      } finally {
        if (active) setLoadingNetworks(false);
      }
    }
    void loadSavedNetworks();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedNetwork) {
      setSlackBusId("");
      setResult(null);
      setHistory([]);
      return;
    }
    const busNodes = equipmentOfType(selectedNetwork, ["busbar", "bus"]);
    setSlackBusId((current) =>
      busNodes.some((bus) => bus.id === current) ? current : busNodes[0]?.id ?? "",
    );
    setLoadOverrides({});
    setGeneratorPowerOverrides({});
    setGeneratorVoltageOverrides({});
    setTransformerTapOverrides({});
    setResult(null);
    setError(null);
  }, [selectedNetwork]);

  useEffect(() => {
    if (!networkId) return;
    let active = true;
    async function loadHistory() {
      setLoadingHistory(true);
      try {
        const items = await api.loadFlowHistory(networkId);
        if (active) setHistory(items);
      } catch (historyError) {
        if (active) {
          setError(historyError instanceof Error ? historyError.message : "Unable to retrieve simulation history.");
        }
      } finally {
        if (active) setLoadingHistory(false);
      }
    }
    void loadHistory();
    return () => {
      active = false;
    };
  }, [networkId]);

  async function runSimulation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (!selectedNetwork?.id) {
      setError("Select a saved network before running load flow.");
      return;
    }
    if (!slackBusId) {
      setError("Select a slack bus.");
      return;
    }

    const tolerance = Number(toleranceMva);
    const iterations = Number(maxIterations);
    const slackVoltage = Number(slackVoltagePu);
    const generatorVoltage = Number(generatorVoltagePu);
    const demandMultiplier = Number(loadMultiplier);
    if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 0.01) {
      setError("Mismatch tolerance must be greater than 0 and no more than 0.01 MVA.");
      return;
    }
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000) {
      setError("Maximum iterations must be an integer from 1 to 1000.");
      return;
    }
    if (![slackVoltage, generatorVoltage].every((value) => Number.isFinite(value) && value > 0 && value <= 2)) {
      setError("Voltage setpoints must be greater than 0 and no more than 2 pu.");
      return;
    }
    if (!Number.isFinite(demandMultiplier) || demandMultiplier < 0 || demandMultiplier > 10) {
      setError("Load multiplier must be between 0 and 10.");
      return;
    }

    let overrides;
    try {
      overrides = {
        load_active_power_kw: parseOverrides(loadOverrides, "Load active power"),
        generator_active_power_kw: parseOverrides(generatorPowerOverrides, "Generator active power"),
        generator_voltage_pu: parseOverrides(generatorVoltageOverrides, "Generator voltage"),
        transformer_tap_positions: parseOverrides(transformerTapOverrides, "Transformer tap"),
      };
    } catch (overrideError) {
      setError(overrideError instanceof Error ? overrideError.message : "An override is invalid.");
      return;
    }

    setRunning(true);
    setStatus("Running Newton-Raphson AC load flow…");
    try {
      const response = await api.runLoadFlow({
        network_id: selectedNetwork.id,
        solver: {
          calculation_method: "nr",
          slack_bus_id: slackBusId,
          tolerance_mva: tolerance,
          max_iterations: iterations,
          slack_voltage_pu: slackVoltage,
          generator_voltage_pu: generatorVoltage,
          load_multiplier: demandMultiplier,
        },
        input_overrides: overrides,
      });
      if (response.network_id !== selectedNetwork.id || !isLoadFlowResult(response)) {
        throw new Error("The API returned an incomplete or non-converged load-flow result.");
      }
      setResult(response);
      setStatus(`Converged using pandapower ${response.engine_version}.`);
      setHistory((current) => [response, ...current.filter((item) => item.simulation_id !== response.simulation_id)]);
    } catch (runError) {
      setStatus("Simulation failed.");
      setError(runError instanceof Error ? runError.message : "Load-flow request failed.");
      try {
        setHistory(await api.loadFlowHistory(selectedNetwork.id));
      } catch {
        // Preserve the simulation error; the history refresh is secondary.
      }
    } finally {
      setRunning(false);
    }
  }

  function showHistoryItem(item: LoadFlowResult) {
    if (!isLoadFlowResult(item)) {
      setResult(null);
      setError(item.errors?.join(" ") || "This saved simulation did not converge.");
      setStatus("Saved simulation failed.");
      return;
    }
    setError(null);
    setResult(item);
    setStatus(`Loaded simulation ${item.simulation_id}.`);
  }

  return (
    <div className="load-flow-page">
      <section className="card load-flow-header">
        <div>
          <p className="eyebrow"><span /> DIGITAL TWIN / ANALYSIS</p>
          <h1>AC Load Flow Analysis</h1>
          <p className="muted">
            Newton-Raphson steady-state analysis of a saved network using pandapower.
            Results are simulations, not live measurements or control commands.
          </p>
        </div>
        <Link className="btn btn-ghost" to="/digital-twin/builder">Open Network Builder</Link>
      </section>

      <div className="load-flow-layout">
        <form className="card load-flow-config" onSubmit={runSimulation}>
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> CASE CONFIGURATION</p>
              <h2>Study inputs</h2>
            </div>
          </div>

          <label className="form-group">
            Saved network
            <select
              value={networkId}
              onChange={(event) => setNetworkId(event.target.value)}
              disabled={loadingNetworks || running}
            >
              <option value="">Select a saved network</option>
              {networks.map((network) => (
                <option key={network.id} value={network.id}>{network.name}</option>
              ))}
            </select>
          </label>
          {selectedNetwork ? (
            <p className="load-flow-network-id">Network ID <code>{selectedNetwork.id}</code></p>
          ) : null}

          <div className="load-flow-form-grid">
            <label className="form-group">
              Slack / reference bus
              <select value={slackBusId} onChange={(event) => setSlackBusId(event.target.value)} disabled={!buses.length}>
                <option value="">Select a bus</option>
                {buses.map((bus) => (
                  <option key={bus.id} value={bus.id}>{bus.label} ({bus.id})</option>
                ))}
              </select>
            </label>
            <label className="form-group">
              Calculation method
              <select value="nr" disabled aria-label="Calculation method">
                <option value="nr">Newton-Raphson</option>
              </select>
            </label>
            <label className="form-group">
              Mismatch tolerance (MVA)
              <input type="number" min="0.0000001" max="0.01" step="any" value={toleranceMva} onChange={(event) => setToleranceMva(event.target.value)} />
            </label>
            <label className="form-group">
              Maximum iterations
              <input type="number" min="1" max="1000" step="1" value={maxIterations} onChange={(event) => setMaxIterations(event.target.value)} />
            </label>
            <label className="form-group">
              Slack voltage (pu)
              <input type="number" min="0.01" max="2" step="any" value={slackVoltagePu} onChange={(event) => setSlackVoltagePu(event.target.value)} />
            </label>
            <label className="form-group">
              Generator voltage setpoint (pu)
              <input type="number" min="0.01" max="2" step="any" value={generatorVoltagePu} onChange={(event) => setGeneratorVoltagePu(event.target.value)} />
            </label>
            <label className="form-group">
              Load multiplier
              <input type="number" min="0" max="10" step="any" value={loadMultiplier} onChange={(event) => setLoadMultiplier(event.target.value)} />
            </label>
          </div>

          {loads.length > 0 ? (
            <section className="load-flow-overrides">
              <h3>Load active-power overrides <span>(kW, blank keeps saved value)</span></h3>
              {loads.map((load) => (
                <label key={load.id} className="override-row">
                  <span>{load.label} <small>{String(properties(load).active_power_kw ?? "not specified")} kW saved</small></span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    aria-label={`${load.label} active power override in kW`}
                    placeholder="Use saved value"
                    value={loadOverrides[load.id] ?? ""}
                    onChange={(event) => setLoadOverrides((current) => ({ ...current, [load.id]: event.target.value }))}
                  />
                </label>
              ))}
            </section>
          ) : null}

          {generators.length > 0 ? (
            <section className="load-flow-overrides">
              <h3>Generator setpoints <span>(blank uses saved P and global voltage setpoint)</span></h3>
              {generators.map((generator) => (
                <div key={generator.id} className="override-row generator-override-row">
                  <span>{generator.label}<small>{String(properties(generator).active_power_kw ?? "not specified")} kW saved</small></span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    aria-label={`${generator.label} active power override in kW`}
                    placeholder="Active kW"
                    value={generatorPowerOverrides[generator.id] ?? ""}
                    onChange={(event) => setGeneratorPowerOverrides((current) => ({ ...current, [generator.id]: event.target.value }))}
                  />
                  <input
                    type="number"
                    min="0.01"
                    max="2"
                    step="any"
                    aria-label={`${generator.label} voltage setpoint override in pu`}
                    placeholder="Voltage pu"
                    value={generatorVoltageOverrides[generator.id] ?? ""}
                    onChange={(event) => setGeneratorVoltageOverrides((current) => ({ ...current, [generator.id]: event.target.value }))}
                  />
                </div>
              ))}
            </section>
          ) : null}

          {transformers.length > 0 ? (
            <section className="load-flow-overrides">
              <h3>Transformer tap overrides <span>(blank keeps saved tap position)</span></h3>
              {transformers.map((transformer) => (
                <label key={transformer.id} className="override-row">
                  <span>{transformer.label}<small>Position {String(properties(transformer).tap_position ?? "not specified")}</small></span>
                  <input
                    type="number"
                    step="any"
                    aria-label={`${transformer.label} tap position override`}
                    placeholder="Use saved value"
                    value={transformerTapOverrides[transformer.id] ?? ""}
                    onChange={(event) => setTransformerTapOverrides((current) => ({ ...current, [transformer.id]: event.target.value }))}
                  />
                </label>
              ))}
            </section>
          ) : null}

          <button className="btn btn-primary load-flow-run" type="submit" disabled={running || loadingNetworks || !selectedNetwork}>
            {running ? "Calculating…" : "Run Simulation"}
          </button>
          <p className="load-flow-status" role="status" aria-live="polite">{status}</p>
          {error ? <div className="load-flow-error" role="alert">{error}</div> : null}
          <p className="load-flow-safety">
            Read-only analysis only. Unsupported equipment, missing ratings, and incomplete topology are reported rather than silently approximated.
          </p>
        </form>

        <aside className="card load-flow-history">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> REPRODUCIBILITY</p>
              <h2>Simulation history</h2>
            </div>
          </div>
          {loadingHistory ? <p className="muted">Loading history…</p> : null}
          {!loadingHistory && history.length === 0 ? <p className="muted">No saved studies for this network.</p> : null}
          <div className="load-flow-history-list">
            {history.map((item) => (
              <button
                type="button"
                key={item.simulation_id}
                className={`load-flow-history-item ${result?.simulation_id === item.simulation_id ? "selected" : ""}`}
                onClick={() => showHistoryItem(item)}
              >
                <strong>{item.status === "completed" ? "Converged" : "Failed"} · {item.calculation_method.toUpperCase()}</strong>
                <span>{new Date(item.created_at).toLocaleString()}</span>
                <small>{item.simulation_id}</small>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {result ? (
        <section className="load-flow-results">
          <div className="card load-flow-result-heading">
            <div>
              <p className="eyebrow"><span /> SIMULATION RESULTS</p>
              <h2>{selectedNetwork?.name ?? "Saved network"} · Converged</h2>
              <p className="muted">Simulation {result.simulation_id} · pandapower {result.engine_version} · {new Date(result.created_at).toLocaleString()}</p>
            </div>
            <span className="status-chip success">Calculated</span>
          </div>

          <div className="load-flow-summary">
            {[
              ["Buses", result.bus_results.length.toString()],
              ["Generators", String(generators.length + equipmentOfType(selectedNetwork, ["solar_pv", "solar", "wind"]).length)],
              ["Active load", `${result.generation_summary.active_load_mw.toFixed(4)} MW`],
              ["Reactive load", `${result.generation_summary.reactive_load_mvar.toFixed(4)} Mvar`],
              ["Active generation", `${result.generation_summary.active_generation_mw.toFixed(4)} MW`],
              ["Reactive generation", `${result.generation_summary.reactive_generation_mvar.toFixed(4)} Mvar`],
              ["Active losses", `${result.losses.active_losses_mw.toFixed(6)} MW`],
              ["Reactive losses", `${result.losses.reactive_losses_mvar.toFixed(6)} Mvar`],
            ].map(([label, value]) => (
              <div className="metric-box" key={label}><span>{label}</span><strong>{value}</strong></div>
            ))}
          </div>

          <div className="load-flow-result-grid">
            <section className="card">
              <div className="section-header compact-header"><div><p className="eyebrow"><span /> BUS VOLTAGES</p><h2>Voltage profile</h2></div></div>
              <div className="load-flow-chart">
                {result.bus_results.map((bus) => (
                  <div className="load-flow-chart-row" key={bus.bus_id}>
                    <span title={bus.bus_id}>{bus.bus_id}</span>
                    <div className="load-flow-bar-track"><i style={{ width: `${Math.min(100, Math.max(0, bus.voltage_pu / 1.1 * 100))}%` }} /></div>
                    <strong>{bus.voltage_pu.toFixed(4)} pu</strong>
                  </div>
                ))}
              </div>
            </section>
            <section className="card">
              <div className="section-header compact-header"><div><p className="eyebrow"><span /> BRANCH LOADING</p><h2>Lines and transformers</h2></div></div>
              <div className="load-flow-chart">
                {result.branch_results.map((branch) => (
                  <div className="load-flow-chart-row" key={branch.branch_id}>
                    <span title={branch.branch_id}>{branch.branch_id}</span>
                    <div className="load-flow-bar-track"><i className={branch.loading_percent > 100 ? "overloaded" : ""} style={{ width: `${Math.min(100, Math.max(0, branch.loading_percent))}%` }} /></div>
                    <strong>{branch.loading_percent.toFixed(1)}%</strong>
                  </div>
                ))}
                {result.branch_results.length === 0 ? <p className="muted">No line or transformer branches in this case.</p> : null}
              </div>
            </section>
          </div>

          <section className="card load-flow-table-card">
            <div className="section-header compact-header"><div><p className="eyebrow"><span /> BUS RESULTS</p><h2>Calculated bus quantities</h2></div></div>
            <div className="table-scroll">
              <table className="load-flow-table">
                <thead><tr><th>Bus</th><th>Voltage kV</th><th>Voltage pu</th><th>Angle °</th><th>Generation MW / Mvar</th><th>Demand MW / Mvar</th></tr></thead>
                <tbody>{result.bus_results.map((bus) => (
                  <tr key={bus.bus_id}>
                    <td>{bus.bus_id}</td><td>{bus.voltage_kv.toFixed(4)}</td><td>{bus.voltage_pu.toFixed(5)}</td><td>{bus.angle_deg.toFixed(4)}</td>
                    <td>{bus.active_generation_mw.toFixed(4)} / {bus.reactive_generation_mvar.toFixed(4)}</td>
                    <td>{bus.active_demand_mw.toFixed(4)} / {bus.reactive_demand_mvar.toFixed(4)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>

          <section className="card load-flow-table-card">
            <div className="section-header compact-header"><div><p className="eyebrow"><span /> BRANCH RESULTS</p><h2>Calculated power flow and loading</h2></div></div>
            <div className="table-scroll">
              <table className="load-flow-table">
                <thead><tr><th>Branch</th><th>Type</th><th>From → To</th><th>Active MW</th><th>Reactive Mvar</th><th>Loading</th><th>Loss MW / Mvar</th></tr></thead>
                <tbody>{result.branch_results.map((branch) => (
                  <tr key={branch.branch_id}>
                    <td>{branch.branch_id}</td><td>{branch.branch_type}</td><td>{branch.from_bus} → {branch.to_bus}</td>
                    <td>{branch.active_power_mw.toFixed(5)}</td><td>{branch.reactive_power_mvar.toFixed(5)}</td>
                    <td>{branch.loading_percent.toFixed(2)}%</td><td>{branch.active_losses_mw.toFixed(6)} / {branch.reactive_losses_mvar.toFixed(6)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>

          <section className="card load-flow-meta">
            <h2>Calculation record</h2>
            <p><strong>Network ID:</strong> <code>{result.network_id}</code></p>
            <p><strong>Configuration:</strong> <code>{JSON.stringify(result.input_configuration)}</code></p>
            <p><strong>Overrides:</strong> <code>{JSON.stringify(result.input_overrides)}</code></p>
            {result.warnings.map((warning) => <p className="load-flow-warning" key={warning}>{warning}</p>)}
          </section>
        </section>
      ) : null}
    </div>
  );
}
