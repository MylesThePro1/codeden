import { Project } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { AzureDevOpsService } from "../src/services/forges/azure/service";
import { MemorySecretStore } from "../src/services/secrets";
import { AzureDevOpsIssueTracker } from "../src/services/tracker/azure-issue-tracker";
import { TrackerRegistry } from "../src/services/tracker/tracker-registry";
import { AZURE_ORIGIN, AZURE_PAT, AZURE_VIEWER, azureExec, fakeAzure } from "./support/fake-azure";
import { describeTrackerContract } from "./support/tracker-contract";

const ts = "2026-12-16T09:00:00.000Z";

function project(id: string, path: string): Project {
  return Project.parse({
    kind: "local",
    id,
    name: id,
    slug: id,
    path,
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    timezone: null,
    createdAt: ts,
    updatedAt: ts,
    archivedAt: null,
  });
}

async function azureEnv(origin: string | null | ((cwd: string) => string | null) = AZURE_ORIGIN) {
  const fake = fakeAzure();
  const secrets = new MemorySecretStore();
  await secrets.set("azure.token", AZURE_PAT);
  const azure = new AzureDevOpsService({
    secrets,
    exec: azureExec(origin),
    fetch: fake.fetch,
  });
  const widgets = project("p-az", "C:/work/widgets");
  return { fake, azure, widgets };
}

describeTrackerContract("Azure DevOps adapter", async () => {
  const { azure, widgets } = await azureEnv();
  const tracker = new AzureDevOpsIssueTracker(azure, widgets);
  const registry = new TrackerRegistry({ projects: () => [widgets], azure });
  return {
    env: {
      registry,
      tracker,
      projectId: widgets.id,
      // Not a project the registry knows: it resolves to no tracker.
      untrackedProjectId: "p-plain",
      viewer: AZURE_VIEWER,
    },
    close: async () => {},
  };
});

describe("Azure tracker registry and credentials", () => {
  it("resolves Azure projects, caches the adapter, and leaves other folders alone", async () => {
    const { azure, widgets } = await azureEnv((cwd) =>
      cwd.includes("widgets") ? AZURE_ORIGIN : null,
    );
    const plain = project("p-plain", "C:/work/plain");
    const registry = new TrackerRegistry({
      projects: () => [widgets, plain],
      azure,
    });
    const tracker = await registry.forProjectId(widgets.id);
    expect(tracker).toBeInstanceOf(AzureDevOpsIssueTracker);
    expect(await registry.forProjectId(widgets.id)).toBe(tracker);
    expect(await registry.forProjectId(plain.id)).toBeNull();
    expect(await registry.forProjectId("missing")).toBeNull();
  });

  it("sends the PAT only in the Authorization header, never the URL", async () => {
    const { fake, azure, widgets } = await azureEnv();
    const tracker = new AzureDevOpsIssueTracker(azure, widgets);
    await tracker.listIssues();
    await tracker.createIssue({ title: "A work item", body: "Body", labels: ["bug"] });
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.url).not.toContain(AZURE_PAT);
      const decoded = Buffer.from(
        (call.authorization ?? "").replace("Basic ", ""),
        "base64",
      ).toString();
      expect(decoded).toBe(`:${AZURE_PAT}`);
    }
    // Work item creation is an Azure JSON Patch request.
    const created = fake.calls.find((c) => /workitems\/\$task/i.test(c.url));
    expect(created?.method).toBe("POST");
    expect(created?.contentType).toBe("application/json-patch+json");
  });
});
