import { useEffect, useMemo, useState } from "react";
import {
  api,
  type ContingencyCaseResult,
  type ContingencyResult,
  type NetworkDefinition,
} from "../services/api";

const OUTAGE_TYPES = new Set(["line", "transmission_line", "distribution_line", "transformer", "generator"]);

function getSlackBusId(network: NetworkDefinition | undefined): string {
  if (!network) return "";
  const source = network.equipment.find((item) =>
    ["grid_source", "source"].includes(item.type.toLowerCase()),
  );
  if (!source) return "";
  const configuredBus = source.properties.connected_to;
  if (typeof configuredBus === "string" && configuredBus) return configuredBus;
  const busIds = new Set(
    network.equipment
      .filter((item) => ["bus", "busbar"].includes(item.type.toLowerCase()))
      .map((item) => item.id),
  );
  const connectedBuses = network.connections
    .filter((connection) => connection.source === source.id || connection.target === source.id)
    .map((connection) => connection.source === source.id ? connection.target : connection.source)
    .filter((id) => busIds.has(id));
  return connectedBuses.length === 1 ? connectedBuses[0] : "";
}

export function ContingencyPage() {
  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [outageId, setOutageId] = useState("");
  const [n1, setN1] = useState(false);
  const [history, setHistory] = useState<ContingencyResult[]>([]);
  const [result, setResult] = useState<ContingencyResult | null>(null);
  const [selectedCase, setSelectedCase] = useState("");
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const network = useMemo(() => networks.find((item) => item.id === networkId), [networks, networkId]);
  const eligible = (network?.equipment ?? []).filter((item) =>
    OUTAGE_TYPES.has(item.type.toLowerCase())
    && item.properties.in_service !== false
    && item.properties.in_service !== 0,
  );
  const cases: ContingencyCaseResult[] = result?.analysis_type === "n1"
    ? result.results
    : result
      ? [{
          outage_equipment_id: result.outage_equipment_id,
          convergence_status: result.convergence_status,
          severity: result.severity,
          baseline: result.baseline,
          contingency: result.contingency,
          violations: result.violations,
          warnings: result.warnings,
          errors: result.errors,
        }]
      : [];
  const activeCase = cases.find((item) => item.outage_equipment_id === selectedCase) ?? cases[0];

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
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!networkId) {
      setHistory([]);
      return;
    }
    let active = true;
    setResult(null);
    api.contingencyHistory(networkId)
      .then((items) => { if (active) setHistory(items); })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load contingency history.");
      });
    return () => { active = false; };
  }, [networkId]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (!networkId || (!n1 && !outageId)) {
      setError("Select a saved network and an outage component.");
      return;
    }
    const slackBusId = getSlackBusId(network);
    if (!slackBusId) {
      setError("The saved external grid must identify its connected slack bus.");
      return;
    }
    setRunning(true);
    try {
      const request = {
        network_id: networkId,
        solver: {
          calculation_method: "nr" as const,
          slack_bus_id: slackBusId,
          tolerance_mva: 0.000001,
          max_iterations: 50,
          slack_voltage_pu: 1,
          generator_voltage_pu: 1,
          load_multiplier: 1,
        },
        warning_loading_percent: 80,
        overloaded_loading_percent: 100,
      };
      const response = n1
        ? await api.runN1(request)
        : await api.runContingency({ ...request, outage_equipment_id: outageId });
      setResult(response);
      setHistory((previous) => [response, ...previous.filter((item) => item.simulation_id !== response.simulation_id)]);
      setSelectedCase(response.analysis_type === "n1" ? response.results[0]?.outage_equipment_id ?? "" : response.outage_equipment_id);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : "Contingency analysis failed.");
      try {
        setHistory(await api.contingencyHistory(networkId));
      } catch (historyError) {
        const historyMessage = historyError instanceof Error
          ? historyError.message
          : "Unable to refresh contingency history.";
        setError((message) => `${message ?? "Contingency analysis failed."} History refresh failed: ${historyMessage}`);
      }
    } finally {
      setRunning(false);
    }
  }

  function showHistory(item: ContingencyResult) {
    setResult(item);
    setSelectedCase(item.analysis_type === "n1" ? item.results[0]?.outage_equipment_id ?? "" : item.outage_equipment_id);
    setError(item.errors.length ? item.errors.join(" ") : null);
  }

  return (
    <div className="load-flow-page">
      <section className="card load-flow-header">
        <div>
          <p className="eyebrow"><span /> DIGITAL TWIN / SECURITY ASSESSMENT</p>
          <h1>Contingency and N-1 Analysis</h1>
          <p className="muted">Each outage is run on an isolated in-memory network copy. The saved network is never modified.</p>
        </div>
      </section>
      <div className="load-flow-layout">
        <form className="card load-flow-config" onSubmit={submit}>
          <h2>Outage study</h2>
          <label className="form-group">Saved network
            <select aria-label="Saved network" value={networkId} onChange={(event) => setNetworkId(event.target.value)} disabled={loading || running}>
              <option value="">Select a saved network</option>{networks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="form-group">Outage component
            <select aria-label="Outage component" value={outageId} onChange={(event) => setOutageId(event.target.value)} disabled={n1 || !eligible.length || running}>
              <option value="">Select a component</option>{eligible.map((item) => <option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}
            </select>
          </label>
          <label><input type="checkbox" checked={n1} onChange={(event) => setN1(event.target.checked)} /> Run automated N-1 for all eligible components</label>
          {!eligible.length && networkId ? <p className="muted">No supported in-service line, transformer, or generator outages found.</p> : null}
          <button type="submit" className="btn btn-primary" disabled={loading || running || !networkId || (!n1 && !outageId)}>{running ? "Analyzing…" : n1 ? "Run N-1 Analysis" : "Run Contingency"}</button>
          {error ? <div className="load-flow-error" role="alert">{error}</div> : null}
        </form>
        <aside className="card load-flow-history">
          <h2>Contingency history</h2>
          {!history.length ? <p className="muted">No saved outage studies.</p> : null}
          {history.map((item) => (
            <button type="button" className="load-flow-history-item" key={item.simulation_id} onClick={() => showHistory(item)}>
              <strong>{item.analysis_type.toUpperCase()} · {item.severity}</strong>
              <span>{item.outage_equipment_id}</span><small>{item.created_at}</small>
            </button>
          ))}
        </aside>
      </div>
      {result ? (
        <section className="card load-flow-results">
          <h2>Post-contingency assessment · {result.severity}</h2>
          <p>Convergence: {result.convergence_status}. A failed or islanded case is not considered safe.</p>
          {cases.length > 1 ? <label className="form-group">N-1 case
            <select aria-label="N-1 case" value={selectedCase} onChange={(event) => setSelectedCase(event.target.value)}>
              {cases.map((item) => <option key={item.outage_equipment_id} value={item.outage_equipment_id}>{item.outage_equipment_id} · {item.severity} · {item.convergence_status}</option>)}
            </select>
          </label> : null}
          {activeCase ? <>
            <div className="load-flow-summary">
              <div className="metric-box"><span>Outage</span><strong>{activeCase.outage_equipment_id}</strong></div>
              <div className="metric-box"><span>Status</span><strong>{activeCase.severity} · {activeCase.convergence_status}</strong></div>
              <div className="metric-box"><span>Active loss change</span><strong>{(((activeCase.contingency.losses?.active_losses_mw ?? 0) - (activeCase.baseline.losses?.active_losses_mw ?? 0)) * 1000).toFixed(3)} kW</strong></div>
              <div className="metric-box"><span>Reactive loss change</span><strong>{(((activeCase.contingency.losses?.reactive_losses_mvar ?? 0) - (activeCase.baseline.losses?.reactive_losses_mvar ?? 0)) * 1000).toFixed(3)} kvar</strong></div>
            </div>
            {activeCase.violations.map((violation) => <p className="load-flow-warning" key={violation}>{violation}</p>)}
            {activeCase.errors.map((message) => <p className="load-flow-error" key={message}>{message}</p>)}
            {activeCase.baseline.bus_results && activeCase.contingency.bus_results ? (
              <div className="table-scroll">
                <table className="load-flow-table"><thead><tr><th>Bus</th><th>Baseline pu</th><th>Post-outage pu</th><th>Change pu</th></tr></thead>
                  <tbody>{activeCase.baseline.bus_results.map((bus) => {
                    const after = activeCase.contingency.bus_results?.find((item) => item.bus_id === bus.bus_id);
                    return <tr key={bus.bus_id}><td>{bus.bus_id}</td><td>{bus.voltage_pu.toFixed(5)}</td><td>{after?.voltage_pu.toFixed(5) ?? "—"}</td><td>{after ? (after.voltage_pu - bus.voltage_pu).toFixed(5) : "—"}</td></tr>;
                  })}</tbody>
                </table>
                <table className="load-flow-table"><thead><tr><th>Branch</th><th>Baseline loading</th><th>Post-outage loading</th></tr></thead>
                  <tbody>{activeCase.baseline.branch_results?.map((branch) => {
                    const after = activeCase.contingency.branch_results?.find((item) => item.branch_id === branch.branch_id);
                    return <tr key={branch.branch_id}><td>{branch.branch_id}</td><td>{branch.loading_percent.toFixed(2)}%</td><td>{after ? `${after.loading_percent.toFixed(2)}%` : "Out of service"}</td></tr>;
                  })}</tbody>
                </table>
              </div>
            ) : null}
            {[...activeCase.warnings, ...result.warnings].map((warning, index) => <p className="muted" key={`${index}-${warning}`}>{warning}</p>)}
          </> : null}
        </section>
      ) : null}
    </div>
  );
}
