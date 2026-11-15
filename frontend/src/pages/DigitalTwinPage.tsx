import { useEffect, useState } from "react";
import {
  api,
  type DigitalTwinStatus,
  type DigitalTwinSimulationResult,
} from "../services/api";

const demoNetwork = {
  name: "North Grid Study",
  environment: "Transmission Network",
  description: "Read-only engineering review case for a representative grid system.",
  equipment: [
    { id: "source-1", name: "Grid Source", type: "source", rated_voltage_kv: 220, short_circuit_mva: 3000, connected_to: "bus-1", data_origin: "MEASURED" },
    { id: "bus-1", name: "Bus 1", type: "busbar", rated_voltage_kv: 220, data_origin: "CALCULATED" },
    { id: "transformer-1", name: "Main Transformer", type: "transformer", rated_voltage_kv: 220, rated_mva: 300, impedance_percent: 12.5, vector_group: "YNd1", connected_to: "bus-1", data_origin: "IMPORTED" },
    { id: "line-1", name: "Transmission Line", type: "line", rated_voltage_kv: 220, rated_current_a: 1200, line_length_km: 120, connected_to: "bus-2", data_origin: "SIMULATED" },
    { id: "bus-2", name: "Bus 2", type: "busbar", rated_voltage_kv: 132, data_origin: "CALCULATED" },
    { id: "load-1", name: "Industrial Load", type: "load", rated_voltage_kv: 132, active_power_kw: 140000, reactive_power_kvar: 42000, load_pf: 0.95, connected_to: "bus-2", data_origin: "IMPORTED" },
    { id: "solar-1", name: "Solar Farm", type: "solar", rated_voltage_kv: 33, active_power_kw: 45000, reactive_power_kvar: 12000, connected_to: "bus-2", data_origin: "IMPORTED" },
  ],
  assumptions: [
    "Balanced three-phase operation",
    "Read-only engineering study",
    "No live control actions allowed",
  ],
};

const demoScenario = {
  name: "Baseline operating case",
  load_multiplier: 1.0,
  generation_multiplier: 1.0,
  fault_type: "AG",
  fault_location: "bus-2",
  outages: [],
  tap_adjustments: {},
  notes: "Pre-event operating condition for engineering review.",
};

export function DigitalTwinPage() {
  const [status, setStatus] = useState<DigitalTwinStatus | null>(null);
  const [simulation, setSimulation] = useState<DigitalTwinSimulationResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadTwin() {
      try {
        const health = await api.digitalTwinHealth();
        setStatus(health);

        const result = await api.simulateDigitalTwin({
          network: demoNetwork,
          scenario: demoScenario,
        });
        setSimulation(result);
      } catch (error) {
        console.error("Unable to load digital twin data", error);
      } finally {
        setLoading(false);
      }
    }

    loadTwin();
  }, []);

  const busVoltages = (simulation?.bus_voltages_pu as Record<string, number>) ?? {};
  const branchLoading = (simulation?.branch_loading_percent as Record<string, number>) ?? {};
  const faultCurrent = (simulation?.fault_current_ka as Record<string, number>) ?? {};

  return (
    <div className="digital-twin-page">
      <section className="digital-twin-hero">
        <div>
          <p className="eyebrow"><span /> POWER SYSTEM DIGITAL TWIN</p>
          <h1>Electrical network modelling with a read-only engineering simulation layer.</h1>
          <p className="lead">
            Designed to represent transmission, distribution, substation, industrial,
            generation and renewable energy cases with structured assumptions and
            clearly labeled measurement provenance.
          </p>
        </div>
        <div className="status-badge card">
          <span className="status-label">Runtime status</span>
          <strong>{loading ? "Loading" : status?.status ?? "Ready"}</strong>
          <small>{status?.engine ?? "reference-domain-kernel"}</small>
          <p className="status-disclaimer">
            Read-only mode. No live control commands are issued.
          </p>
        </div>
      </section>

      <section className="digital-grid top-grid">
        <div className="card topology-card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> NETWORK TOPOLOGY</p>
              <h2>Single-line diagram</h2>
            </div>
          </div>
          <div className="single-line-diagram" aria-label="Single-line diagram mockup">
            <div className="diagram-bus source">Grid Source</div>
            <div className="diagram-line" />
            <div className="diagram-bus">Bus 1</div>
            <div className="diagram-line" />
            <div className="diagram-transformer">Transformer</div>
            <div className="diagram-line" />
            <div className="diagram-bus">Bus 2</div>
            <div className="diagram-line" />
            <div className="diagram-load">Industrial Load</div>
            <div className="diagram-line" />
            <div className="diagram-renewable">Solar Farm</div>
          </div>
          <div className="legend-row">
            <span><i className="legend-dot source-dot" />Source</span>
            <span><i className="legend-dot bus-dot" />Busbar</span>
            <span><i className="legend-dot load-dot" />Load</span>
            <span><i className="legend-dot renewable-dot" />Renewable</span>
          </div>
        </div>

        <div className="card operational-card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> PLATFORM CAPABILITIES</p>
              <h2>Operational coverage</h2>
            </div>
          </div>
          <ul className="feature-list">
            <li>Transmission and distribution network modelling</li>
            <li>Substation, generation and renewable energy studies</li>
            <li>Short-circuit, contingency and N-1 evaluation paths</li>
            <li>Measurement ingestion from CSV, Excel, SCADA, PMU and industrial protocols</li>
            <li>Scenario comparison with load and generation variation</li>
            <li>Clear provenance labels: MEASURED, IMPORTED, SIMULATED, CALCULATED</li>
          </ul>
        </div>
      </section>

      <section className="digital-grid analytics-grid">
        <div className="card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> SCENARIO SUMMARY</p>
              <h2>{simulation?.scenario_name ?? demoScenario.name}</h2>
            </div>
          </div>
          <div className="metric-grid">
            <div className="metric-box">
              <span>Total active power</span>
              <strong>{(simulation?.total_active_power_kw ?? 0).toLocaleString()} kW</strong>
            </div>
            <div className="metric-box">
              <span>Total reactive power</span>
              <strong>{(simulation?.total_reactive_power_kvar ?? 0).toLocaleString()} kvar</strong>
            </div>
            <div className="metric-box">
              <span>Total generation</span>
              <strong>{(simulation?.total_generation_kw ?? 0).toLocaleString()} kW</strong>
            </div>
            <div className="metric-box">
              <span>Losses</span>
              <strong>{(simulation?.total_losses_kw ?? 0).toLocaleString()} kW</strong>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> DATA PROVENANCE</p>
              <h2>Measured vs simulated</h2>
            </div>
          </div>
          <div className="provenance-list">
            {Object.entries({
              source: "MEASURED",
              transformer: "IMPORTED",
              line: "SIMULATED",
              bus_1: "CALCULATED",
            }).map(([key, value]) => (
              <div key={key} className="provenance-row">
                <span>{key}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="digital-grid">
        <div className="card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> BUS VOLTAGE</p>
              <h2>Voltage profile</h2>
            </div>
          </div>
          <div className="data-list">
            {Object.entries(busVoltages).map(([bus, voltage]) => (
              <div key={bus} className="data-row">
                <span>{bus}</span>
                <strong>{voltage.toFixed(3)} pu</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> FAULT CURRENT</p>
              <h2>Short-circuit view</h2>
            </div>
          </div>
          <div className="data-list">
            {Object.entries(faultCurrent).map(([node, current]) => (
              <div key={node} className="data-row">
                <span>{node}</span>
                <strong>{current.toFixed(3)} kA</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="section-header compact-header">
            <div>
              <p className="eyebrow"><span /> LINE LOADING</p>
              <h2>Branch utilisation</h2>
            </div>
          </div>
          <div className="data-list">
            {Object.entries(branchLoading).map(([branch, loading]) => (
              <div key={branch} className="data-row">
                <span>{branch}</span>
                <strong>{loading.toFixed(1)}%</strong>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="card note-card">
        <p className="eyebrow"><span /> SAFETY AND RELIABILITY</p>
        <h2>Engineering-use only.</h2>
        <p>
          This platform is intentionally configured as a read-only engineering simulation and
          decision-support system. It does not issue commands to live switchgear, relays, or
          protection devices, and it is not a substitute for a certified operating environment.
        </p>
      </section>
    </div>
  );
}
