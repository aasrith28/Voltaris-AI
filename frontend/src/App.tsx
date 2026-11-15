import { Routes, Route } from "react-router-dom";
import { AppLayout } from "./components/layout/AppLayout";
import { HomePage } from "./pages/HomePage";
import { FaultLabPage } from "./pages/FaultLabPage";
import { LoginPage } from "./pages/LoginPage";
import { RegisterPage } from "./pages/RegisterPage";
import { TwoFactorChallengePage } from "./pages/TwoFactorChallengePage";
import { TwoFactorSetupPage } from "./pages/TwoFactorSetupPage";
import { MethodologyPage } from "./pages/MethodologyPage";
import { ModelInsightsPage } from "./pages/ModelInsightsPage";
import { DigitalTwinPage } from "./pages/DigitalTwinPage";
import { NetworkBuilderPage } from "./pages/NetworkBuilderPage";
import { LoadFlowPage } from "./pages/LoadFlowPage";
import { ShortCircuitPage } from "./pages/ShortCircuitPage";
import { PerformanceAnalysisPage } from "./pages/PerformanceAnalysisPage";
import { ScenarioManagerPage } from "./pages/ScenarioManagerPage";
import { ContingencyPage } from "./pages/ContingencyPage";
import { NotFoundPage } from "./pages/NotFoundPage";

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<HomePage />} />
        <Route path="lab" element={<FaultLabPage />} />
        <Route path="digital-twin" element={<DigitalTwinPage />} />
        <Route path="digital-twin/builder" element={<NetworkBuilderPage />} />
        <Route path="digital-twin/load-flow" element={<LoadFlowPage />} />
        <Route path="digital-twin/short-circuit" element={<ShortCircuitPage />} />
        <Route path="digital-twin/voltage-profile" element={<PerformanceAnalysisPage mode="voltage" />} />
        <Route path="digital-twin/branch-analysis" element={<PerformanceAnalysisPage mode="branches" />} />
        <Route path="digital-twin/scenarios" element={<ScenarioManagerPage />} />
        <Route path="digital-twin/contingency" element={<ContingencyPage />} />
        <Route path="methodology" element={<MethodologyPage />} />
        <Route path="insights" element={<ModelInsightsPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="2fa" element={<TwoFactorChallengePage />} />
        <Route path="2fa/setup" element={<TwoFactorSetupPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
