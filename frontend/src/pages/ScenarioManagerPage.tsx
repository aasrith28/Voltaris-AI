import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  type NetworkDefinition,
  type ScenarioExecution,
  type ScenarioRecord,
  type ScenarioRequest,
} from "../services/api";

const defaultSolver = {
  calculation_method: "nr" as const,
  slack_bus_id: "",
  tolerance_mva: 0.000001,
  max_iterations: 50,
  slack_voltage_pu: 1,
  generator_voltage_pu: 1,
  load_multiplier: 1,
};

function isBus(node: NetworkDefinition["equipment"][number]) {
  return ["bus", "busbar"].includes(node.type.toLowerCase());
}

function scenarioPayload(
  networkId: string,
  name: string,
  analysisType: ScenarioRequest["analysis_type"],
  loadMultiplier: string,
  outageId: string,
  faultBusId: string,
  solver: ScenarioRequest["solver"],
  generatorMultiplier: string,
  faultResistance: string,
  faultReactance: string,
): ScenarioRequest {
  return {
    network_id: networkId,
    name,
    analysis_type: analysisType,
    load_multiplier: Number(loadMultiplier),
    generator_multiplier: Number(generatorMultiplier),
    solver,
    outage_equipment_id: analysisType === "contingency" ? outageId : null,
    fault_bus_id: analysisType === "short_circuit" ? faultBusId : null,
    fault_resistance_ohm: Number(faultResistance),
    fault_reactance_ohm: Number(faultReactance),
  };
}

export function ScenarioManagerPage() {
  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioRecord[]>([]);
  const [networkId, setNetworkId] = useState("");
  const [scenarioId, setScenarioId] = useState("");
  const [name, setName] = useState("");
  const [analysisType, setAnalysisType] = useState<ScenarioRequest["analysis_type"]>("load_flow");
  const [loadMultiplier, setLoadMultiplier] = useState("1");
  const [generatorMultiplier, setGeneratorMultiplier] = useState("1");
  const [outageId, setOutageId] = useState("");
  const [faultBusId, setFaultBusId] = useState("");
  const [faultResistance, setFaultResistance] = useState("0");
  const [faultReactance, setFaultReactance] = useState("0");
  const [allExecutions, setAllExecutions] = useState<Array<ScenarioExecution & { scenario_name: string }>>([]);
  const [selectedExecutions, setSelectedExecutions] = useState<string[]>([]);
  const [comparison, setComparison] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const network = useMemo(() => networks.find((item) => item.id === networkId), [networks, networkId]);
  const buses = (network?.equipment ?? []).filter(isBus);
  const outageCandidates = (network?.equipment ?? []).filter((item) =>
    ["line", "transmission_line", "distribution_line", "transformer", "generator"].includes(item.type.toLowerCase()),
  );
  const selectedScenario = scenarios.find((item) => item.id === scenarioId);

  const refreshScenarios = useCallback(async (
    selectedNetworkId = networkId,
    preserveScenarioId = scenarioId,
  ) => {
    const records = await api.listScenarios(selectedNetworkId || undefined);
    setScenarios(records);
    if (!records.some((item) => item.id === preserveScenarioId)) {
      setScenarioId("");
    }
  }, [networkId, scenarioId]);

  useEffect(() => {
    let active = true;
    api.listNetworks()
      .then((networkRecords) => {
        if (!active) return;
        setNetworks(networkRecords);
        setNetworkId(networkRecords[0]?.id ?? "");
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load scenarios.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setScenarioId("");
    setComparison(null);
    setSelectedExecutions([]);
    if (!networkId) {
      setScenarios([]);
      return () => {
        active = false;
      };
    }
    api.listScenarios(networkId)
      .then((records) => {
        if (active) setScenarios(records);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load scenarios.");
      });
    return () => {
      active = false;
    };
  }, [networkId]);

  useEffect(() => {
    let active = true;
    Promise.all(scenarios.map(async (scenario) => {
      const executions = await api.scenarioHistory(scenario.id);
      return executions.map((execution) => ({ ...execution, scenario_name: scenario.name }));
    }))
      .then((groups) => {
        if (active) setAllExecutions(groups.flat());
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load scenario execution history.");
      });
    return () => {
      active = false;
    };
  }, [scenarios]);

  async function selectScenario(record: ScenarioRecord) {
    setScenarioId(record.id);
    setName(record.name);
    setAnalysisType(record.analysis_type);
    setLoadMultiplier(String(record.load_multiplier));
    setGeneratorMultiplier(String(record.generator_multiplier));
    setOutageId(record.outage_equipment_id ?? "");
    setFaultBusId(record.fault_bus_id ?? "");
    setFaultResistance(String(record.fault_resistance_ohm));
    setFaultReactance(String(record.fault_reactance_ohm));
    setError(null);
  }

  function resetEditor() {
    setScenarioId("");
    setName("");
    setAnalysisType("load_flow");
    setLoadMultiplier("1");
    setGeneratorMultiplier("1");
    setOutageId("");
    setFaultBusId("");
    setFaultResistance("0");
    setFaultReactance("0");
    setComparison(null);
    setError(null);
  }

  async function saveScenario(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!networkId || !name.trim()) {
      setError("Select a saved network and enter a scenario name.");
      return;
    }
    const selectedBus = buses[0]?.id ?? "";
    const solver = { ...defaultSolver, slack_bus_id: selectedBus };
    const payload = scenarioPayload(
      networkId,
      name.trim(),
      analysisType,
      loadMultiplier,
      outageId,
      faultBusId || selectedBus,
      solver,
      generatorMultiplier,
      faultResistance,
      faultReactance,
    );
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const saved = scenarioId
        ? await api.updateScenario(scenarioId, payload)
        : await api.createScenario(payload);
      setScenarioId(saved.id);
      await refreshScenarios(networkId, saved.id);
      setStatus("Scenario saved.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save scenario.");
    } finally {
      setBusy(false);
    }
  }

  async function duplicateScenario() {
    if (!selectedScenario) return;
    setBusy(true);
    setError(null);
    try {
      const duplicate = await api.createScenario({
        network_id: selectedScenario.network_id,
        name: `${selectedScenario.name} copy`,
        analysis_type: selectedScenario.analysis_type,
        load_multiplier: selectedScenario.load_multiplier,
        generator_multiplier: selectedScenario.generator_multiplier,
        solver: selectedScenario.solver,
        outage_equipment_id: selectedScenario.outage_equipment_id,
        fault_bus_id: selectedScenario.fault_bus_id,
        fault_resistance_ohm: selectedScenario.fault_resistance_ohm,
        fault_reactance_ohm: selectedScenario.fault_reactance_ohm,
      });
      await refreshScenarios(networkId, duplicate.id);
      await selectScenario(duplicate);
      setStatus("Scenario duplicated.");
    } catch (duplicateError) {
      setError(duplicateError instanceof Error ? duplicateError.message : "Unable to duplicate scenario.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteScenario() {
    if (!selectedScenario || !window.confirm(`Delete "${selectedScenario.name}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteScenario(selectedScenario.id);
      resetEditor();
      await refreshScenarios(networkId);
      setStatus("Scenario deleted.");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to delete scenario.");
    } finally {
      setBusy(false);
    }
  }

  async function executeScenario() {
    if (!selectedScenario) {
      setError("Save the scenario before executing it.");
      return;
    }
    setBusy(true);
    setError(null);
    setComparison(null);
    try {
      const execution = await api.executeScenario(selectedScenario.id);
      setAllExecutions((previous) => [
        { ...execution, scenario_name: selectedScenario.name },
        ...previous,
      ]);
      setStatus(`Execution ${execution.status}.`);
    } catch (executeError) {
      setError(executeError instanceof Error ? executeError.message : "Scenario execution failed.");
    } finally {
      setBusy(false);
    }
  }

  async function compareSelected() {
    if (selectedExecutions.length < 2) {
      setError("Select at least two scenario executions to compare.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await api.compareScenarios(selectedExecutions);
      setComparison(response.comparison);
    } catch (compareError) {
      setError(compareError instanceof Error ? compareError.message : "Scenario comparison failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="load-flow-page">
      <section className="card load-flow-header">
        <div>
          <p className="eyebrow"><span /> DIGITAL TWIN / SCENARIOS</p>
          <h1>Scenario Manager</h1>
          <p className="muted">Persist and compare isolated load-flow, short-circuit, and contingency studies.</p>
        </div>
      </section>
      <div className="load-flow-layout">
        <aside className="card load-flow-history">
          <label className="form-group">Network
            <select aria-label="Network" value={networkId} onChange={(event) => setNetworkId(event.target.value)} disabled={loading}>
              <option value="">Select a network</option>
              {networks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <h2>Saved scenarios</h2>
          {scenarios.length === 0 ? <p className="muted">No scenarios saved for this network.</p> : null}
          {scenarios.map((item) => (
            <button type="button" className={`load-flow-history-item ${scenarioId === item.id ? "selected" : ""}`} key={item.id} onClick={() => void selectScenario(item)}>
              <strong>{item.name}</strong><span>{item.analysis_type.replace("_", " ")}</span>
            </button>
          ))}
          <button type="button" className="btn btn-ghost" onClick={resetEditor}>New scenario</button>
        </aside>

        <form className="card load-flow-config" onSubmit={saveScenario}>
          <h2>{scenarioId ? "Edit scenario" : "Create scenario"}</h2>
          <label className="form-group">Scenario name<input aria-label="Scenario name" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label className="form-group">Analysis type
            <select aria-label="Analysis type" value={analysisType} onChange={(event) => setAnalysisType(event.target.value as ScenarioRequest["analysis_type"])}>
              <option value="load_flow">AC load flow</option><option value="short_circuit">Three-phase short circuit</option><option value="contingency">Single-component contingency</option>
            </select>
          </label>
          {analysisType === "load_flow" ? <label className="form-group">Load multiplier<input type="number" min="0" max="10" step="any" value={loadMultiplier} onChange={(event) => setLoadMultiplier(event.target.value)} /></label> : null}
          {analysisType === "load_flow" ? <label className="form-group">Generator multiplier<input type="number" min="0" max="3" step="any" value={generatorMultiplier} onChange={(event) => setGeneratorMultiplier(event.target.value)} /></label> : null}
          {analysisType === "short_circuit" ? <label className="form-group">Faulted bus
            <select aria-label="Faulted bus" value={faultBusId} onChange={(event) => setFaultBusId(event.target.value)}>
              <option value="">Select bus</option>{buses.map((bus) => <option key={bus.id} value={bus.id}>{bus.label} ({bus.id})</option>)}
            </select>
          </label> : null}
          {analysisType === "short_circuit" ? <>
            <label className="form-group">Fault resistance (ohm)<input type="number" min="0" max="1000" step="any" value={faultResistance} onChange={(event) => setFaultResistance(event.target.value)} /></label>
            <label className="form-group">Fault reactance (ohm)<input type="number" min="0" max="1000" step="any" value={faultReactance} onChange={(event) => setFaultReactance(event.target.value)} /></label>
          </> : null}
          {analysisType === "contingency" ? <label className="form-group">Outage component
            <select aria-label="Outage component" value={outageId} onChange={(event) => setOutageId(event.target.value)}>
              <option value="">Select component</option>{outageCandidates.map((item) => <option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}
            </select>
          </label> : null}
          <div className="builder-actions">
            <button className="btn btn-primary" type="submit" disabled={busy || loading || !networkId}>Save scenario</button>
            {selectedScenario ? <>
              <button type="button" className="btn btn-ghost" onClick={() => void duplicateScenario()} disabled={busy}>Duplicate</button>
              <button type="button" className="btn btn-ghost danger" onClick={() => void deleteScenario()} disabled={busy}>Delete</button>
              <button type="button" className="btn btn-ghost" onClick={() => void executeScenario()} disabled={busy}>Execute</button>
            </> : null}
          </div>
          {error ? <div role="alert" className="load-flow-error">{error}</div> : null}
          {status ? <p role="status">{status}</p> : null}
        </form>
      </div>

      {scenarios.length ? (
        <section className="card load-flow-results">
          <h2>Scenario execution history and comparison</h2>
          {allExecutions.length === 0 ? <p className="muted">No scenario executions yet.</p> : null}
          {allExecutions.map((item) => (
            <div key={item.execution_id} className="scenario-execution-row">
              <label className="override-row">
                <input
                  type="checkbox"
                  aria-label={`Compare execution ${item.execution_id}`}
                  checked={selectedExecutions.includes(item.execution_id)}
                  onChange={(event) => setSelectedExecutions((previous) => event.target.checked ? [...previous, item.execution_id] : previous.filter((id) => id !== item.execution_id))}
                />
                <span>{item.scenario_name} · {item.created_at} · {item.status} · {item.execution_id}</span>
              </label>
              <details><summary>Inspect execution result</summary><pre>{JSON.stringify(item.result, null, 2)}</pre></details>
            </div>
          ))}
          <button type="button" className="btn btn-ghost" onClick={() => void compareSelected()} disabled={busy || selectedExecutions.length < 2}>Compare selected executions</button>
          {comparison ? <pre>{JSON.stringify(comparison, null, 2)}</pre> : null}
        </section>
      ) : null}
    </div>
  );
}
