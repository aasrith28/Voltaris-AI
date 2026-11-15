import { useEffect, useRef, useState } from "react";
import { api, type NetworkConnection, type NetworkDefinition, type NetworkEquipmentNode } from "../services/api";

const EQUIPMENT_LIBRARY = [
  { type: "grid_source", label: "Grid source", defaultProps: { rated_voltage_kv: 220, short_circuit_mva: 3000 } },
  { type: "generator", label: "Generator", defaultProps: { rated_voltage_kv: 33, rated_mva: 120, active_power_kw: 85000 } },
  { type: "busbar", label: "Busbar", defaultProps: { rated_voltage_kv: 132 } },
  { type: "transformer", label: "Transformer", defaultProps: { rated_voltage_kv: 220, rated_mva: 300, impedance_percent: 12.5 } },
  { type: "transmission_line", label: "Transmission line", defaultProps: { rated_voltage_kv: 220, line_length_km: 120, rated_current_a: 1200 } },
  { type: "distribution_line", label: "Distribution line", defaultProps: { rated_voltage_kv: 33, line_length_km: 18, rated_current_a: 500 } },
  { type: "circuit_breaker", label: "Circuit breaker", defaultProps: { rated_voltage_kv: 132, rated_current_a: 600 } },
  { type: "load", label: "Load", defaultProps: { rated_voltage_kv: 11, active_power_kw: 5000, reactive_power_kvar: 1800, load_pf: 0.92 } },
  { type: "motor", label: "Motor", defaultProps: { rated_voltage_kv: 11, active_power_kw: 1500, reactive_power_kvar: 700 } },
  { type: "capacitor_bank", label: "Capacitor bank", defaultProps: { rated_voltage_kv: 11, reactive_power_kvar: 1200 } },
  { type: "solar_pv", label: "Solar PV", defaultProps: { rated_voltage_kv: 33, rated_mva: 50, active_power_kw: 40000, reactive_power_kvar: 12000 } },
] as const;

const PROPERTY_OPTIONS: Record<string, Array<[string, string]>> = {
  grid_source: [["short_circuit_mva", "Short-circuit capacity (MVA)"], ["rx_max", "Source R/X ratio (maximum case)"], ["connected_to", "Connected bus ID"]],
  generator: [["rated_mva", "Rated power (MVA)"], ["active_power_kw", "Active power (kW)"], ["min_q_mvar", "Minimum reactive power (Mvar)"], ["max_q_mvar", "Maximum reactive power (Mvar)"], ["connected_to", "Connected bus ID"]],
  busbar: [["rated_voltage_kv", "Rated voltage (kV)"]],
  transformer: [["rated_voltage_lv_kv", "Rated low-side voltage (kV)"], ["vkr_percent", "Resistive impedance (percent)"], ["copper_loss_kw", "Copper loss (kW)"], ["pfe_kw", "Core loss (kW)"], ["i0_percent", "No-load current (percent)"], ["tap_position", "Tap position"], ["tap_neutral", "Neutral tap position"], ["tap_step_percent", "Tap step (percent)"], ["tap_side", "Tap side (hv/lv)"], ["tap_min", "Minimum tap position"], ["tap_max", "Maximum tap position"], ["shift_degree", "Phase shift (degrees)"], ["vector_group", "Vector group"]],
  transmission_line: [["line_length_km", "Line length (km)"], ["rated_current_a", "Rated current (A)"], ["resistance_ohm_per_km", "Resistance (ohm/km)"], ["reactance_ohm_per_km", "Reactance (ohm/km)"], ["capacitance_nf_per_km", "Capacitance (nF/km)"]],
  distribution_line: [["line_length_km", "Line length (km)"], ["rated_current_a", "Rated current (A)"], ["resistance_ohm_per_km", "Resistance (ohm/km)"], ["reactance_ohm_per_km", "Reactance (ohm/km)"], ["capacitance_nf_per_km", "Capacitance (nF/km)"]],
  load: [["active_power_kw", "Active power (kW)"], ["reactive_power_kvar", "Reactive power (kvar)"], ["connected_to", "Connected bus ID"]],
  solar_pv: [["rated_mva", "Rated power (MVA)"], ["active_power_kw", "Active power (kW)"], ["reactive_power_kvar", "Reactive power (kvar)"], ["connected_to", "Connected bus ID"]],
};

const DEFAULT_NETWORK = (): Omit<NetworkDefinition, "id" | "created_at" | "updated_at"> => ({
  name: "New study",
  environment: "Transmission Network",
  description: "Read-only engineering study network",
  equipment: [],
  connections: [],
  assumptions: ["Read-only engineering review", "No live switching commands"],
});

function buildEquipmentNode(type: string, index: number): NetworkEquipmentNode {
  const option = EQUIPMENT_LIBRARY.find((item) => item.type === type) ?? EQUIPMENT_LIBRARY[0];
  const id = `${type}-${Date.now()}-${index}`;
  return {
    id,
    type,
    label: option.label,
    x: 120 + (index % 4) * 180,
    y: 120 + Math.floor(index / 4) * 120,
    properties: { ...option.defaultProps },
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function NetworkBuilderPage() {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ nodeId: string; offsetX: number; offsetY: number } | null>(null);

  const [networks, setNetworks] = useState<NetworkDefinition[]>([]);
  const [selectedNetworkId, setSelectedNetworkId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<NetworkDefinition, "id" | "created_at" | "updated_at">>(DEFAULT_NETWORK());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedConnectionIndex, setSelectedConnectionIndex] = useState<number | null>(null);
  const [status, setStatus] = useState<string>("Ready");
  const [error, setError] = useState<string | null>(null);
  const [newConnectionTarget, setNewConnectionTarget] = useState<string>("");
  const [newProperty, setNewProperty] = useState<string>("");

  useEffect(() => {
    void loadNetworks();
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      if (!dragRef.current || !boardRef.current) {
        return;
      }

      const rect = boardRef.current.getBoundingClientRect();
      const nextX = clamp(event.clientX - rect.left - dragRef.current.offsetX, 20, rect.width - 170);
      const nextY = clamp(event.clientY - rect.top - dragRef.current.offsetY, 20, rect.height - 80);

      setDraft((current) => ({
        ...current,
        equipment: current.equipment.map((node) =>
          node.id === dragRef.current?.nodeId
            ? { ...node, x: nextX, y: nextY }
            : node
        ),
      }));
    };

    const handlePointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  async function loadNetworks() {
    try {
      setStatus("Loading saved networks");
      const saved = await api.listNetworks();
      setNetworks(saved);
      if (saved.length > 0) {
        const first = saved[0];
        setSelectedNetworkId(first.id ?? null);
        setDraft({
          name: first.name,
          environment: first.environment,
          description: first.description ?? "",
          equipment: first.equipment,
          connections: first.connections,
          assumptions: first.assumptions ?? [],
        });
      } else {
        setSelectedNetworkId(null);
        setDraft(DEFAULT_NETWORK());
      }
      setError(null);
      setStatus("Ready");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load saved networks.");
      setStatus("API error");
    }
  }

  function resetDraft() {
    setSelectedNetworkId(null);
    setSelectedNodeId(null);
    setSelectedConnectionIndex(null);
    setDraft(DEFAULT_NETWORK());
    setError(null);
    setStatus("New network draft");
  }

  function selectNetworkRecord(network: NetworkDefinition) {
    setSelectedNetworkId(network.id ?? null);
    setSelectedNodeId(null);
    setSelectedConnectionIndex(null);
    setDraft({
      name: network.name,
      environment: network.environment,
      description: network.description ?? "",
      equipment: network.equipment,
      connections: network.connections,
      assumptions: network.assumptions ?? [],
    });
    setError(null);
  }

  function addEquipment(type: string) {
    const nextNode = buildEquipmentNode(type, draft.equipment.length + 1);
    setDraft((current) => ({
      ...current,
      equipment: [...current.equipment, nextNode],
    }));
    setSelectedNodeId(nextNode.id);
    setStatus(`Added ${nextNode.label}`);
  }

  function updateSelectedNodeProperty(key: string, rawValue: string) {
    if (!selectedNodeId) {
      return;
    }

    const parsedValue = rawValue.trim();
    setDraft((current) => ({
      ...current,
      equipment: current.equipment.map((node) => {
        if (node.id !== selectedNodeId) {
          return node;
        }

        const numericValue = parsedValue === "" ? Number.NaN : Number(parsedValue);
        const nextProperties = {
          ...node.properties,
          [key]: parsedValue === "" ? "" : Number.isFinite(numericValue) ? numericValue : parsedValue,
        };

        return { ...node, properties: nextProperties };
      }),
    }));
  }

  function deleteSelectedNode() {
    if (!selectedNodeId) {
      return;
    }

    setDraft((current) => ({
      ...current,
      equipment: current.equipment.filter((node) => node.id !== selectedNodeId),
      connections: current.connections.filter(
        (connection) => connection.source !== selectedNodeId && connection.target !== selectedNodeId
      ),
    }));
    setSelectedNodeId(null);
    setSelectedConnectionIndex(null);
    setNewConnectionTarget("");
  }

  function addConnection() {
    if (!selectedNodeId) {
      setError("Select an equipment item before adding a connection.");
      return;
    }

    const targetId = newConnectionTarget || "";
    if (!targetId) {
      setError("Choose a valid target equipment item.");
      return;
    }

    if (targetId === selectedNodeId) {
      setError("A connection cannot connect an equipment item to itself.");
      return;
    }

    const alreadyExists = draft.connections.some(
      (connection) =>
        (connection.source === selectedNodeId && connection.target === targetId) ||
        (connection.target === selectedNodeId && connection.source === targetId)
    );

    if (alreadyExists) {
      setError("This connection already exists.");
      return;
    }

    const nextConnection: NetworkConnection = {
      source: selectedNodeId,
      target: targetId,
      sourceHandle: "out",
      targetHandle: "in",
      label: `${selectedNodeId} to ${targetId}`,
    };

    setDraft((current) => ({
      ...current,
      connections: [...current.connections, nextConnection],
    }));
    setNewConnectionTarget("");
    setError(null);
  }

  function deleteConnection(index: number) {
    setDraft((current) => ({
      ...current,
      connections: current.connections.filter((_, itemIndex) => itemIndex !== index),
    }));
    setSelectedConnectionIndex(null);
  }

  async function saveNetwork() {
    if (!draft.name.trim()) {
      setError("Network name is required.");
      return;
    }

    try {
      setStatus("Saving network");
      const payload = {
        name: draft.name,
        environment: draft.environment,
        description: draft.description,
        equipment: draft.equipment,
        connections: draft.connections,
        assumptions: draft.assumptions,
      };

      let saved: NetworkDefinition;
      if (selectedNetworkId) {
        saved = await api.updateNetwork(selectedNetworkId, payload);
      } else {
        saved = await api.createNetwork(payload);
      }

      await loadNetworks();
      setSelectedNetworkId(saved.id ?? null);
      setError(null);
      setStatus("Network saved");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Failed to save network.");
      setStatus("Save failed");
    }
  }

  async function deleteNetworkRecord() {
    if (!selectedNetworkId) {
      return;
    }

    try {
      setStatus("Deleting network");
      await api.deleteNetwork(selectedNetworkId);
      await loadNetworks();
      resetDraft();
      setStatus("Network deleted");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Failed to delete network.");
      setStatus("Delete failed");
    }
  }

  const selectedNode = draft.equipment.find((node) => node.id === selectedNodeId) ?? null;
  const connectionTargetOptions = draft.equipment.filter((node) => node.id !== selectedNodeId);
  const selectedConnection = selectedConnectionIndex !== null ? draft.connections[selectedConnectionIndex] : null;
  const propertyOptions = selectedNode
    ? (PROPERTY_OPTIONS[selectedNode.type] ?? []).filter(([key]) => !(key in selectedNode.properties))
    : [];

  return (
    <div className="network-builder-page">
      <section className="card builder-header">
        <div>
          <p className="eyebrow"><span /> NETWORK BUILDER</p>
          <h1>Interactive single-line diagram editor</h1>
        </div>
        <div className="builder-actions">
          <button className="btn btn-ghost" onClick={resetDraft}>New</button>
          <button className="btn btn-primary" onClick={saveNetwork}>Save network</button>
          {selectedNetworkId ? (
            <button className="btn btn-ghost danger" onClick={deleteNetworkRecord}>Delete</button>
          ) : null}
        </div>
      </section>

      <section className="network-builder-layout">
        <aside className="card builder-sidebar">
          <div className="panel-block">
            <h3>Saved networks</h3>
            <div className="saved-list">
              {networks.length === 0 ? (
                <p className="muted">No saved networks yet.</p>
              ) : (
                networks.map((network) => (
                  <button
                    key={network.id}
                    className={`saved-network ${selectedNetworkId === network.id ? "selected" : ""}`}
                    onClick={() => selectNetworkRecord(network)}
                  >
                    <strong>{network.name}</strong>
                    <span>{network.environment}</span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="panel-block">
            <h3>Equipment library</h3>
            <div className="equipment-library">
              {EQUIPMENT_LIBRARY.map((item) => (
                <button key={item.type} className="equipment-button" onClick={() => addEquipment(item.type)}>
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="panel-block">
            <label htmlFor="network-name" className="field-label">Network name</label>
            <input
              id="network-name"
              value={draft.name}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            />

            <label htmlFor="network-environment" className="field-label">Environment</label>
            <select
              id="network-environment"
              value={draft.environment}
              onChange={(event) => setDraft((current) => ({ ...current, environment: event.target.value }))}
            >
              {[
                "Transmission Network",
                "Distribution Network",
                "Electrical Substation",
                "Industrial Electrical Plant",
                "Power Generation Station",
                "Solar and Wind Integration",
                "Commercial and Institutional Installation",
              ].map((environment) => (
                <option key={environment} value={environment}>{environment}</option>
              ))}
            </select>

            <label htmlFor="network-description" className="field-label">Description</label>
            <textarea
              id="network-description"
              value={draft.description}
              rows={3}
              onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
            />
          </div>
        </aside>

        <main className="card builder-canvas-wrap">
          <div className="canvas-header">
            <div>
              <p className="eyebrow"><span /> DIAGRAM</p>
              <h2>{draft.name || "Untitled network"}</h2>
            </div>
            <span className="status-chip success">{status}</span>
          </div>

          <div ref={boardRef} className="builder-canvas" aria-label="Single-line diagram editor">
            <svg className="connection-layer" viewBox="0 0 900 540" preserveAspectRatio="none">
              {draft.connections.map((connection, index) => {
                const sourceNode = draft.equipment.find((node) => node.id === connection.source);
                const targetNode = draft.equipment.find((node) => node.id === connection.target);
                if (!sourceNode || !targetNode) {
                  return null;
                }

                const x1 = sourceNode.x + 90;
                const y1 = sourceNode.y + 32;
                const x2 = targetNode.x + 90;
                const y2 = targetNode.y + 32;

                return (
                  <g key={`${connection.source}-${connection.target}-${index}`}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#395a51"
                      strokeWidth={2.5}
                      strokeDasharray={selectedConnectionIndex === index ? "0" : "4 6"}
                    />
                    <circle cx={x1} cy={y1} r={4} fill="#246b52" />
                    <circle cx={x2} cy={y2} r={4} fill="#b87d3b" />
                  </g>
                );
              })}
            </svg>

            {draft.equipment.map((node) => (
              <button
                key={node.id}
                type="button"
                className={`network-node ${selectedNodeId === node.id ? "selected" : ""}`}
                style={{ left: `${node.x}px`, top: `${node.y}px` }}
                onMouseDown={(event) => {
                  event.preventDefault();
                  setSelectedNodeId(node.id);
                  setSelectedConnectionIndex(null);
                  const rect = boardRef.current?.getBoundingClientRect();
                  if (!rect) {
                    return;
                  }
                  dragRef.current = {
                    nodeId: node.id,
                    offsetX: event.clientX - rect.left - node.x,
                    offsetY: event.clientY - rect.top - node.y,
                  };
                }}
                onClick={() => setSelectedNodeId(node.id)}
              >
                <span className="node-type">{node.type.replace("_", " ")}</span>
                <strong>{node.label}</strong>
              </button>
            ))}
          </div>
        </main>

        <aside className="card builder-sidebar">
          {selectedNode ? (
            <div className="panel-block">
              <h3>Equipment properties</h3>
              <div className="properties-grid">
                <label>
                  <span>Label</span>
                  <input
                    value={selectedNode.label}
                    onChange={(event) => {
                      setDraft((current) => ({
                        ...current,
                        equipment: current.equipment.map((node) =>
                          node.id === selectedNode.id ? { ...node, label: event.target.value } : node
                        ),
                      }));
                    }}
                  />
                </label>
                {Object.entries(selectedNode.properties).map(([key, value]) => (
                  <label key={key}>
                    <span>{key.replace(/_/g, " ")}</span>
                    <input
                      value={typeof value === "number" ? value : String(value ?? "")}
                      onChange={(event) => updateSelectedNodeProperty(key, event.target.value)}
                    />
                  </label>
                ))}
              </div>
              {propertyOptions.length > 0 ? (
                <div className="add-property-controls">
                  <label>
                    <span>Add engineering parameter</span>
                    <select value={newProperty} onChange={(event) => setNewProperty(event.target.value)}>
                      <option value="">Select parameter</option>
                      {propertyOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                  </label>
                  <button
                    className="btn btn-ghost"
                    type="button"
                    disabled={!newProperty}
                    onClick={() => {
                      if (!newProperty) return;
                      setDraft((current) => ({
                        ...current,
                        equipment: current.equipment.map((node) =>
                          node.id === selectedNode.id
                            ? { ...node, properties: { ...node.properties, [newProperty]: "" } }
                            : node
                        ),
                      }));
                      setNewProperty("");
                    }}
                  >
                    Add parameter
                  </button>
                </div>
              ) : null}
              <button className="btn btn-ghost danger" onClick={deleteSelectedNode}>Delete equipment</button>
            </div>
          ) : (
            <div className="panel-block">
              <h3>Equipment details</h3>
              <p className="muted">Select an item to edit its engineering parameters.</p>
            </div>
          )}

          <div className="panel-block">
            <h3>Connections</h3>
            <div className="connection-controls">
              <label>
                <span>Target</span>
                <select value={newConnectionTarget} onChange={(event) => setNewConnectionTarget(event.target.value)}>
                  <option value="">Select target</option>
                  {connectionTargetOptions.map((node) => (
                    <option key={node.id} value={node.id}>{node.label}</option>
                  ))}
                </select>
              </label>
              <button className="btn btn-primary" disabled={!selectedNode} onClick={addConnection}>Add connection</button>
            </div>

            <div className="connection-list">
              {draft.connections.length === 0 ? (
                <p className="muted">No connections added.</p>
              ) : (
                draft.connections.map((connection, index) => (
                  <div key={`${connection.source}-${connection.target}-${index}`} className="connection-item">
                    <button type="button" className="connection-pill" onClick={() => setSelectedConnectionIndex(index)}>
                      {connection.source} → {connection.target}
                    </button>
                    <button type="button" className="icon-button" onClick={() => deleteConnection(index)} aria-label="Delete connection">
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {selectedConnection ? (
            <div className="panel-block">
              <h3>Selected connection</h3>
              <p className="muted">{selectedConnection.source} → {selectedConnection.target}</p>
            </div>
          ) : null}

          {error ? <div className="error-box">{error}</div> : null}
        </aside>
      </section>
    </div>
  );
}
