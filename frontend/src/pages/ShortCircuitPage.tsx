import { useEffect, useMemo, useState } from "react";
import {
  api,
  type NetworkDefinition,
  type ShortCircuitResult,
} from "../services/api";

function isBus(node: NetworkDefinition["equipment"][number]) {
  return ["bus", "busbar"].includes(node.type.toLowerCase());
}

export function ShortCircuitPage() {
  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [faultBusId, setFaultBusId] = useState("");
  const [faultResistance, setFaultResistance] = useState("0");
  const [faultReactance, setFaultReactance] = useState("0");
  const [lvTolerance, setLvTolerance] = useState<"6" | "10">("10");
  const [history, setHistory] = useState<ShortCircuitResult[]>([]);
  const [result, setResult] = useState<ShortCircuitResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const network = useMemo(
    () => networks.find((item) => item.id === networkId),
    [networks, networkId],
  );
  const buses = (network?.equipment ?? []).filter(isBus);

  useEffect(() => {
    let active = true;
    api.listNetworks()
      .then((items) => {
        if (!active) return;
        setNetworks(items);
        const firstNetworkId = items[0]?.id ?? "";
        setNetworkId(firstNetworkId);
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load saved networks.");
        }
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
      setHistory([]);
      setFaultBusId("");
      return;
    }
    let active = true;
    const selected = networks.find((item) => item.id === networkId);
    const firstBusId = selected?.equipment.filter(isBus)[0]?.id ?? "";
    setFaultBusId(firstBusId);
    setResult(null);
    api.shortCircuitHistory(networkId)
      .then((items) => {
        if (active) setHistory(items);
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load short-circuit history.");
        }
      });
    return () => {
      active = false;
    };
  }, [networkId, networks]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (!networkId || !faultBusId) {
      setError("Select a saved network and faulted bus.");
      return;
    }
    const faultResistanceOhm = Number(faultResistance);
    const faultReactanceOhm = Number(faultReactance);
    if (![faultResistanceOhm, faultReactanceOhm].every((value) => Number.isFinite(value) && value >= 0 && value <= 1000)) {
      setError("Fault resistance and reactance must be between 0 and 1000 ohms.");
      return;
    }
    setRunning(true);
    try {
      const simulation = await api.runShortCircuit({
        network_id: networkId,
        fault_bus_id: faultBusId,
        fault_type: "3ph",
        fault_resistance_ohm: faultResistanceOhm,
        fault_reactance_ohm: faultReactanceOhm,
        lv_tolerance_percent: Number(lvTolerance) as 6 | 10,
      });
      setResult(simulation);
      setHistory((previous) => [
        simulation,
        ...previous.filter((item) => item.simulation_id !== simulation.simulation_id),
      ]);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : "Short-circuit calculation failed.");
      try {
        setHistory(await api.shortCircuitHistory(networkId));
      } catch {
        // Keep the calculation error visible if history refresh also fails.
      }
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="load-flow-page">
      <section className="card load-flow-header">
        <div>
          <p className="eyebrow"><span /> DIGITAL TWIN / FAULT STUDY</p>
          <h1>Short-Circuit Analysis</h1>
          <p className="muted">
            IEC 60909 equivalent-voltage-source calculation using saved network and grid-source data.
            Read-only simulation; no field equipment is controlled.
          </p>
        </div>
      </section>

      <div className="load-flow-layout">
        <form className="card load-flow-config" onSubmit={submit}>
          <h2>Study inputs</h2>
          {loading ? <p className="muted" role="status">Loading saved networks…</p> : null}
          {!loading && networks.length === 0 ? <p className="muted">No saved networks. Create a network in Network Builder.</p> : null}
          <label className="form-group">
            Saved network
            <select
              aria-label="Saved network"
              value={networkId}
              onChange={(event) => setNetworkId(event.target.value)}
              disabled={loading || networks.length === 0 || running}
            >
              <option value="">Select a saved network</option>
              {networks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="form-group">
            Faulted bus
            <select
              aria-label="Faulted bus"
              value={faultBusId}
              onChange={(event) => setFaultBusId(event.target.value)}
              disabled={!buses.length || running}
            >
              <option value="">Select a bus</option>
              {buses.map((bus) => <option key={bus.id} value={bus.id}>{bus.label} ({bus.id})</option>)}
            </select>
          </label>
          <label className="form-group">
            Fault type
            <select aria-label="Fault type" value="3ph" disabled>
              <option value="3ph">Three-phase (3ph)</option>
            </select>
          </label>
          <p className="muted">
            Only three-phase faults are enabled. Single-phase and phase-to-phase cases require validated
            zero- and negative-sequence equipment data.
          </p>
          <label className="form-group">
            Fault resistance (ohm)
            <input aria-label="Fault resistance (ohm)" type="number" min="0" max="1000" step="any" value={faultResistance} onChange={(event) => setFaultResistance(event.target.value)} />
          </label>
          <label className="form-group">
            Fault reactance (ohm)
            <input aria-label="Fault reactance (ohm)" type="number" min="0" max="1000" step="any" value={faultReactance} onChange={(event) => setFaultReactance(event.target.value)} />
          </label>
          <label className="form-group">
            Low-voltage tolerance
            <select aria-label="Low-voltage tolerance" value={lvTolerance} onChange={(event) => setLvTolerance(event.target.value as "6" | "10")}>
              <option value="6">6%</option>
              <option value="10">10%</option>
            </select>
          </label>
          <button className="btn btn-primary" type="submit" disabled={loading || running || !networkId || !faultBusId}>
            {running ? "Calculating…" : "Run Short-Circuit Study"}
          </button>
          {error ? <div className="load-flow-error" role="alert">{error}</div> : null}
          <div className="load-flow-safety">
            A valid external grid requires saved short-circuit strength and maximum R/X ratio. Generator
            and inverter fault-current contributions are currently rejected rather than approximated.
          </div>
        </form>

        <aside className="card load-flow-history">
          <h2>Short-circuit history</h2>
          {!history.length ? <p className="muted">No saved short-circuit studies for this network.</p> : null}
          {history.map((item) => (
            <button
              type="button"
              key={item.simulation_id}
              className="load-flow-history-item"
              onClick={() => {
                setResult(item);
                setError(item.errors.length ? item.errors.join(" ") : null);
              }}
            >
              <strong>{item.status === "completed" ? "Completed" : "Failed"} · {item.fault_type}</strong>
              <span>{item.fault_bus_id}</span>
              <small>{item.simulation_id}</small>
            </button>
          ))}
        </aside>
      </div>

      {result?.fault_result ? (
        <section className="card load-flow-results">
          <h2>Calculated short-circuit results</h2>
          <div className="load-flow-summary">
            <div className="metric-box"><span>Fault type</span><strong>Three-phase</strong></div>
            <div className="metric-box"><span>Faulted bus</span><strong>{result.fault_result.bus_id}</strong></div>
            <div className="metric-box"><span>Initial current</span><strong>{result.fault_result.initial_current_ka.toFixed(4)} kA</strong></div>
            <div className="metric-box"><span>Short-circuit power</span><strong>{result.fault_result.short_circuit_power_mva.toFixed(3)} MVA</strong></div>
          </div>
          <div className="table-scroll">
            <table className="load-flow-table">
              <thead><tr><th>Bus</th><th>Nominal voltage (kV)</th><th>Ik″ (kA)</th><th>Sk″ (MVA)</th></tr></thead>
              <tbody>{result.bus_results.map((bus) => (
                <tr key={bus.bus_id}>
                  <td>{bus.bus_id}</td>
                  <td>{bus.nominal_voltage_kv.toFixed(3)}</td>
                  <td>{bus.initial_current_ka.toFixed(4)}</td>
                  <td>{bus.short_circuit_power_mva.toFixed(3)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {result.assumptions.map((assumption) => <p className="muted" key={assumption}>{assumption}</p>)}
          {result.warnings.map((warning) => <p className="load-flow-warning" key={warning}>{warning}</p>)}
        </section>
      ) : null}
    </div>
  );
}
