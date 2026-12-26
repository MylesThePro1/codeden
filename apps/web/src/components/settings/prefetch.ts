import type { QueryClient } from "@tanstack/react-query";
import type { CodeDenClient } from "@/lib/api";
import {
  androidToolchainKey,
  gameToolchainKey,
  gpuKey,
  iosToolchainKey,
  linuxToolchainKey,
  minecraftToolchainKey,
} from "@/lib/queries";
import { CHAT_BRIDGE_KEY } from "./chat-bridge";
import { NETWORK_KEY } from "./network-password";
import { routersKey } from "./routers";
import { secretsKey } from "./secret-field";

interface SectionQuery {
  queryKey: readonly unknown[];
  queryFn: () => Promise<unknown>;
  staleTime?: number;
}

/** What a section asks the server for. Storage is absent: asking for it starts a disk scan. */
function sectionQueries(client: CodeDenClient, section: string): SectionQuery[] {
  const secrets = { queryKey: secretsKey, queryFn: () => client.secrets.status() };
  const probe = (queryKey: readonly unknown[], queryFn: () => Promise<unknown>) => [
    { queryKey, queryFn, staleTime: 60_000 },
  ];
  switch (section) {
    case "notifications":
      return [{ queryKey: CHAT_BRIDGE_KEY, queryFn: () => client.chatBridge.status() }];
    case "voice":
    case "images":
      return [secrets];
    case "providers":
      return [{ queryKey: routersKey, queryFn: () => client.routers.list() }];
    case "github":
      return [
        { queryKey: ["github", "connection"], queryFn: () => client.github.connection() },
        secrets,
      ];
    case "network":
      return [{ queryKey: NETWORK_KEY, queryFn: () => client.network.status() }];
    case "hardware":
      return probe(gpuKey, () => client.getGpu());
    case "minecraft":
      return probe(minecraftToolchainKey, () => client.getMinecraftToolchain());
    case "linux":
      return probe(linuxToolchainKey, () => client.getLinuxToolchain());
    case "ios":
      return probe(iosToolchainKey, () => client.getIosToolchain());
    case "android":
      return probe(androidToolchainKey, () => client.getAndroidToolchain());
    case "game":
      return probe(gameToolchainKey, () => client.getGameToolchain());
    default:
      return [];
  }
}

/** Starts a section's requests before it opens; its data then stays for an hour after it closes. */
export function prefetchSection(
  queryClient: QueryClient,
  client: CodeDenClient,
  section: string,
): void {
  for (const query of sectionQueries(client, section))
    void queryClient.prefetchQuery({ ...query, gcTime: 3_600_000 });
}
