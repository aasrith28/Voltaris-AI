import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type BranchAnalysisResult,
  type LoadFlowResult,
  type NetworkDefinition,
  type VoltageProfileResult,
} from "../services/api";

type AnalysisMode = "voltage" | "branches";

interface PerformanceAnalysisPageProps {
  mode: AnalysisMode;
}

export function PerformanceAnalysisPage({ mode }: PerformanceAnalysisPageProps) {
  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [loadFlows, setLoadFlows] = useState<LoadFlowResult[]>([]);
  const [simulationId, setSimulationId] = useState("");
  const [minimumVoltage, setMinimumVoltage] = useState("0.95");
  const [maximumVoltage, setMaximumVoltage] = useState("1.05");
  const [warningLoading, setWarningLoading] = useState("80");
  const [overloadedLoading, setOverloadedLoading] = useState("100");
  const [voltageResult, setVoltageResult] = useState<VoltageProfileResult | null>(null);
  const [branchResult, setBranchResult] = useState<BranchAnalysisResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedLoadFlow = useMemo(
    () => loadFlows.find((item) => item.simulation_id === simulationId),
    [loadFlows, simulationId],
  );
  const isVoltage = mode === "voltage";

  useEffect(() => {
    let active = true;
    api.listNetworks()
      .then((items) => {
        if (active) {
          setNetworks(items);
          setNetworkId(items[0]?.id ?? "");
        }
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load saved networks.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!networkId) {
      setLoadFlows([]);
      setSimulationId("");
      return;
    }
    let active = true;
    setLoading(true);
    setVoltageResult(null);
    setBranchResult(null);
    api.loadFlowHistory(networkId)
      .then((items) => {
        if (!active) return;
        const successful = items.filter(
          (item) => item.status === "completed" && item.convergence_status === "converged",
        );
        setLoadFlows(successful);
        setSimulationId(successful[0]?.simulation_id ?? "");
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to retrieve load-flow history.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [networkId]);

  async function analyze(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setVoltageResult(null);
    setBranchResult(null);
    if (!selectedLoadFlow) {
      setError("Run a successful load-flow simulation before analyzing network performance.");
      return;
    }
    const minVoltage = Number(minimumVoltage);
    const maxVoltage = Number(maximumVoltage);
    const warning = Number(warningLoading);
    const overload = Number(overloadedLoading);
    if (
      ![minVoltage, maxVoltage, warning, overload].every(Number.isFinite) ||
      minVoltage >= maxVoltage ||
      warning >= overload
    ) {
      setError("Limits must be finite; minimum voltage and warning loading must be below their maximum thresholds.");
      return;
    }
    setRunning(true);
    const payload = {
      load_flow_simulation_id: selectedLoadFlow.simulation_id,
      minimum_voltage_pu: minVoltage,
      maximum_voltage_pu: maxVoltage,
      warning_loading_percent: warning,
      overloaded_loading_percent: overload,
    };
    try {
      if (isVoltage) {
        setVoltageResult(await api.analyzeVoltageProfile(payload));
      } else {
        setBranchResult(await api.analyzeBranches(payload));
      }
    } catch (analysisError) {
      setError(analysisError instanceof Error ? analysisError.message : "Network performance analysis failed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="load-flow-page">
      <section className="card load-flow-header">
        <div>
          <p className="eyebrow"><span /> DIGITAL TWIN / PERFORMANCE</p>
          <h1>{isVoltage ? "Voltage Profile" : "Branch Utilisation"}</h1>
          <p className="muted">
            Results are derived only from a successfully converged, saved AC load-flow simulation.
          </p>
        </div>
        <Link className="btn btn-ghost" to="/digital-twin/load-flow">Run Load Flow</Link>
      </section>

      <form className="card load-flow-config" onSubmit={analyze}>
        <h2>Analysis inputs</h2>
        <label className="form-group">
          Saved network
          <select aria-label="Saved network" value={networkId} onChange={(event) => setNetworkId(event.target.value)} disabled={loading}>
            <option value="">Select a saved network</option>
            {networks.map((network) => <option key={network.id} value={network.id}>{network.name}</option>)}
          </select>
        </label>
        <label className="form-group">
          Successful load-flow result
          <select aria-label="Successful load-flow result" value={simulationId} onChange={(event) => setSimulationId(event.target.value)} disabled={!loadFlows.length}>
            <option value="">Select a converged simulation</option>
            {loadFlows.map((item) => <option key={item.simulation_id} value={item.simulation_id}>{item.simulation_id}</option>)}
          </select>
        </label>
        {!loading && networkId && loadFlows.length === 0 ? (
          <p className="muted">
            No successful load-flow simulation exists for this network. <Link to="/digital-twin/load-flow">Run load flow first.</Link>
          </p>
        ) : null}
        {isVoltage ? (
          <div className="load-flow-form-grid">
            <label className="form-group">Minimum voltage (pu)<input type="number" step="any" min="0.5" max="1.5" value={minimumVoltage} onChange={(event) => setMinimumVoltage(event.target.value)} /></label>
            <label className="form-group">Maximum voltage (pu)<input type="number" step="any" min="0.5" max="1.5" value={maximumVoltage} onChange={(event) => setMaximumVoltage(event.target.value)} /></label>
          </div>
        ) : (
          <div className="load-flow-form-grid">
            <label className="form-group">Warning threshold (%)<input type="number" step="any" min="0.1" max="300" value={warningLoading} onChange={(event) => setWarningLoading(event.target.value)} /></label>
            <label className="form-group">Overload threshold (%)<input type="number" step="any" min="0.1" max="300" value={overloadedLoading} onChange={(event) => setOverloadedLoading(event.target.value)} /></label>
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={loading || running || !selectedLoadFlow}>
          {running ? "Analyzing…" : "Analyze Results"}
        </button>
        {error ? <div className="load-flow-error" role="alert">{error}</div> : null}
      </form>

      {voltageResult ? (
        <section className="card load-flow-results">
          <h2>Network voltage profile</h2>
          <div className="load-flow-summary">
            {Object.entries(voltageResult.counts).map(([status, count]) => (
              <div className="metric-box" key={status}><span>{status}</span><strong>{count}</strong></div>
            ))}
          </div>
          <div className="load-flow-chart" aria-label="Bus voltage profile chart">
            {voltageResult.buses.map((bus) => (
              <div className="load-flow-chart-row" key={bus.bus_id}>
                <span title={bus.name}>{bus.name}</span>
                <div className="load-flow-bar-track"><i className={bus.status === "normal" ? "" : "overloaded"} style={{ width: `${Math.min(100, Math.max(0, bus.voltage_pu / voltageResult.limits_pu.maximum * 100))}%` }} /></div>
                <strong>{bus.voltage_pu.toFixed(4)} pu</strong>
              </div>
            ))}
          </div>
          <div className="table-scroll">
            <table className="load-flow-table"><thead><tr><th>Bus</th><th>Nominal kV</th><th>Calculated kV</th><th>Voltage pu</th><th>Angle °</th><th>Deviation %</th><th>Status</th></tr></thead>
              <tbody>{voltageResult.buses.map((bus) => <tr key={bus.bus_id}><td>{bus.name} ({bus.bus_id})</td><td>{bus.nominal_voltage_kv.toFixed(3)}</td><td>{bus.calculated_voltage_kv.toFixed(4)}</td><td>{bus.voltage_pu.toFixed(5)}</td><td>{bus.angle_deg.toFixed(4)}</td><td>{bus.deviation_percent.toFixed(3)}</td><td>{bus.status}</td></tr>)}</tbody>
            </table>
          </div>
          {voltageResult.warnings.map((warning) => <p className="muted" key={warning}>{warning}</p>)}
        </section>
      ) : null}

      {branchResult ? (
        <section className="card load-flow-results">
          <h2>Branch utilisation</h2>
          <div className="load-flow-summary">
            {Object.entries(branchResult.counts).map(([status, count]) => (
              <div className="metric-box" key={status}><span>{status}</span><strong>{count}</strong></div>
            ))}
            <div className="metric-box"><span>Active losses</span><strong>{branchResult.power_balance.active_losses_mw.toFixed(6)} MW</strong></div>
            <div className="metric-box"><span>Reactive losses</span><strong>{branchResult.power_balance.reactive_losses_mvar.toFixed(6)} Mvar</strong></div>
            <div className="metric-box"><span>Active loss / generation</span><strong>{branchResult.power_balance.active_loss_percent_of_generation.toFixed(4)}%</strong></div>
          </div>
          <div className="load-flow-chart" aria-label="Branch loading chart">
            {branchResult.branches.map((branch) => (
              <div className="load-flow-chart-row" key={branch.branch_id}>
                <span title={branch.name}>{branch.name}</span>
                <div className="load-flow-bar-track"><i className={branch.status === "overloaded" ? "overloaded" : ""} style={{ width: `${Math.min(100, Math.max(0, branch.loading_percent))}%` }} /></div>
                <strong>{branch.loading_percent.toFixed(1)}%</strong>
              </div>
            ))}
            {branchResult.branches.some((branch) => branch.branch_type === "transformer") ? (
              <section aria-label="Transformer loading">
                <h3>Transformer loading</h3>
                <div className="load-flow-chart">
                  {branchResult.branches.filter((branch) => branch.branch_type === "transformer").map((branch) => (
                    <div className="load-flow-chart-row" key={branch.branch_id}>
                      <span title={branch.name}>{branch.name}</span>
                      <div className="load-flow-bar-track"><i className={branch.status === "overloaded" ? "overloaded" : ""} style={{ width: `${Math.min(100, Math.max(0, branch.loading_percent))}%` }} /></div>
                      <strong>{branch.loading_percent.toFixed(1)}%</strong>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
          <div className="table-scroll">
            <table className="load-flow-table"><thead><tr><th>Equipment</th><th>Type</th><th>From → To</th><th>Rated MVA</th><th>Actual MVA</th><th>Current kA</th><th>Loading</th><th>Status</th><th>Loss MW / Mvar</th></tr></thead>
              <tbody>{branchResult.branches.map((branch) => <tr key={branch.branch_id}><td>{branch.name}</td><td>{branch.branch_type}</td><td>{branch.from_bus} → {branch.to_bus}</td><td>{branch.rated_capacity_mva.toFixed(3)}</td><td>{branch.actual_power_mva.toFixed(4)}</td><td>{branch.current_ka?.toFixed(4) ?? "—"}</td><td>{branch.loading_percent.toFixed(2)}%</td><td>{branch.status}</td><td>{branch.active_losses_mw.toFixed(6)} / {branch.reactive_losses_mvar.toFixed(6)}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="muted">Active power balance residual: {branchResult.power_balance.active_balance_residual_mw.toFixed(8)} MW. Reactive residual: {branchResult.power_balance.reactive_balance_residual_mvar.toFixed(8)} Mvar.</p>
          {branchResult.warnings.map((warning) => <p className="muted" key={warning}>{warning}</p>)}
        </section>
      ) : null}
    </div>
  );
}
