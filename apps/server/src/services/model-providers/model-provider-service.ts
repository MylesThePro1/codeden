import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  CredentialChainStatus,
  LocalProviderProbe,
  ModelCatalogProvider,
  ModelCatalogStatus,
  ModelProviderTemplate,
} from "@codeden/contracts";
import type { SettingsStore } from "../../settings-store";
import { ModelCatalog } from "./catalog";
import { probeLocalTemplate } from "./probe";
import { localTemplates, MODEL_PROVIDER_TEMPLATES } from "./templates";

export interface ModelProviderServiceDeps {
  settings: SettingsStore;
  /** CodeDen's data directory (the catalog cache lives under `cache/`). */
  home: string;
  /** The user's home, for detecting credential folders by name only. */
  userHome?: string;
  fetch?: typeof fetch;
  /** The environment an `env` credential or a chain signal is read from, for tests. */
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * The model-provider metadata around `Settings.providers.routers` (§7.2): the known provider
 * families and their honest state, the bounded Models.dev catalog, localhost probes and
 * credential-chain detection. The saved providers themselves (and their keys) belong to the
 * router rail (`RouterService`); this service adds no second settings model and runs no chat.
 */
export class ModelProviderService {
  private readonly catalog: ModelCatalog;

  constructor(private readonly deps: ModelProviderServiceDeps) {
    this.catalog = new ModelCatalog({
      home: deps.home,
      settings: () => {
        const { url, ttlHours } = deps.settings.get().providers.catalog;
        return { url, ttlHours };
      },
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.log ? { log: deps.log } : {}),
    });
  }

  /** The known provider families, for the add-provider form. */
  templates(): ModelProviderTemplate[] {
    return MODEL_PROVIDER_TEMPLATES;
  }

  catalogStatus(): ModelCatalogStatus {
    return this.catalog.status();
  }

  refreshCatalog(): Promise<ModelCatalogStatus> {
    return this.catalog.refresh();
  }

  searchCatalog(query: string, limit = 20): ModelCatalogProvider[] {
    return this.catalog.search(query, limit);
  }

  /** Probe every local server's default address, bounded and in parallel. Nothing is installed. */
  async probeLocal(ids?: readonly string[]): Promise<LocalProviderProbe[]> {
    const templates = localTemplates().filter((t) => !ids || ids.includes(t.id));
    const probes = await Promise.all(
      templates.map((template) =>
        probeLocalTemplate(template, this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ),
    );
    return probes.map((probe) => {
      const template = templates.find((t) => t.id === probe.templateId);
      return {
        templateId: probe.templateId,
        name: template?.name ?? probe.templateId,
        baseUrl: template?.baseUrl ?? "http://127.0.0.1",
        state: probe.state,
        message: probe.message,
        models: probe.models,
      };
    });
  }

  /** Which credential chains look configured here, by signal name only (never a value). */
  credentialChains(): CredentialChainStatus[] {
    const env = this.env();
    const userHome = this.deps.userHome ?? homedir();
    const has = (name: string) => !!env[name];
    const dir = (path: string) => existsSync(path);
    const out: CredentialChainStatus[] = [];
    const add = (templateId: string, chain: CredentialChainStatus["chain"], signals: string[]) => {
      const found = signals.filter((s) =>
        s.startsWith("~/") ? dir(join(userHome, s.slice(2))) : has(s),
      );
      out.push({ templateId, chain, detected: found.length > 0, signals: found });
    };
    add("bedrock", "aws-sigv4", [
      "AWS_ACCESS_KEY_ID",
      "AWS_PROFILE",
      "AWS_ROLE_ARN",
      "AWS_WEB_IDENTITY_TOKEN_FILE",
      "~/.aws",
    ]);
    add("vertex", "gcp-oauth", [
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GOOGLE_CLOUD_PROJECT",
      "CLOUDSDK_CONFIG",
      "~/.config/gcloud",
    ]);
    add("azure-foundry", "azure-entra", [
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_ID",
      "AZURE_CLIENT_SECRET",
      "AZURE_FEDERATED_TOKEN_FILE",
    ]);
    add("sap", "sap-oauth", [
      "SAP_AICORE_CLIENT_ID",
      "SAP_AICORE_CLIENT_SECRET",
      "SAP_AICORE_BASE_URL",
    ]);
    add("snowflake", "snowflake-keypair", [
      "SNOWFLAKE_ACCOUNT",
      "SNOWFLAKE_USER",
      "SNOWFLAKE_PRIVATE_KEY_PATH",
    ]);
    return out;
  }

  private env(): NodeJS.ProcessEnv {
    return this.deps.env ? this.deps.env() : process.env;
  }
}
