import { Workbench } from "./components/workbench";
import { runDeploymentSmokeTest } from "./lib/deployment-smoke";

export default async function Home() {
  if (process.env.DEPLOYMENT_SMOKE_TEST === "1") {
    await runDeploymentSmokeTest();
  }
  return <Workbench />;
}
