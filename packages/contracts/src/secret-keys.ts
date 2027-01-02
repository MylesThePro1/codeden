import { z } from "zod";
import type { AcpSecretKey } from "./acp-agents";
import type { ChatBridgeSecretKey } from "./chat-bridge";

/**
 * Secrets CodeDen may keep in the OS keychain (§6). Values are never returned, written to
 * settings, transcripts or logs.
 */
export const SecretKey = z.enum([
  "elevenlabs.apiKey",
  "openai.apiKey",
  "gemini.apiKey",
  "anthropic.apiKey",
  /** Fallback GitHub token when `gh auth token` is unavailable (§9). */
  "github.token",
  /** Azure DevOps personal access token (Code, Build and Work Items, read and write), for the forge and tracker paths. */
  "azure.token",
  /** Bitbucket Cloud token for `bitbucket` projects (sent as a bearer token, never logged). */
  "bitbucket.token",
  /** Gitea/Forgejo API token, when no Gitea CLI login supplies one (never logged). */
  "gitea.token",
  /** Capy API token (capy_...), created in Capy settings; sent as a bearer token, never logged. */
  "capy.apiKey",
  /** ntfy access token for phone notifications (§11.1), optional, for a protected topic. */
  "ntfy.token",
  /** Gotify application token for phone notifications (§11.1), sent only to the configured server. */
  "gotify.token",
]);
export type SecretKey = z.infer<typeof SecretKey>;

/** Keychain entry of one router's API key: `router.<router id>.apiKey`. */
export type RouterSecretKey = `router.${string}.apiKey`;

/** The keychain entry of a router's API key. The value itself is never put anywhere else. */
export function routerSecretKey(routerId: string): RouterSecretKey {
  return `router.${routerId}.apiKey`;
}

/** Every keychain entry CodeDen reads or writes: the fixed keys, one per router, one per ACP agent env var, and one per chat bridge provider. */
export type AnySecretKey = SecretKey | RouterSecretKey | AcpSecretKey | ChatBridgeSecretKey;
