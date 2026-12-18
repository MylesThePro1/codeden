/**
 * Address policy for another CodeDen server (§15, §15.1, §17): where the desktop app may
 * connect and what it must warn about. It never widens the server's own rules: the install
 * token still works only from loopback, and a server on another machine must already allow
 * network access (or sit behind the user's own proxy or tunnel). CodeDen adds no relay.
 */

/** A checked, normalized server address. */
export interface ServerEndpoint {
  /** Normalized origin, e.g. `https://box.tailnet.ts.net:8445`. */
  url: string;
  /** Lowercase host, without brackets for IPv6. */
  host: string;
  /** The server is on this computer, so its install token is accepted there. */
  loopback: boolean;
  /** Plain http: what travels can be read on the network. */
  cleartext: boolean;
  /** Shown in the UI for cleartext traffic to another machine, else null. */
  warning: string | null;
}

export type EndpointResult =
  | { ok: true; endpoint: ServerEndpoint }
  | { ok: false; problem: string };

/** Names that only resolve on a local network (mDNS and the usual private suffixes). */
const LOCAL_SUFFIXES = [".local", ".lan", ".internal", ".home.arpa"];

/**
 * Check a server address: an http(s) origin only (no path, query, credentials), https for
 * anything on another network, and plain http only for this computer or a private/LAN/VPN
 * address, with a warning. The returned origin is normalized.
 */
export function parseServerEndpoint(input: string): EndpointResult {
  const text = input.trim();
  if (!text) return { ok: false, problem: "Enter the server's address." };
  if (text.length > 2000) return { ok: false, problem: "That address is too long." };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return {
      ok: false,
      problem:
        "Enter a full address with http:// or https://, like https://my-box.tailnet.ts.net:8445.",
    };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, problem: "Use an http:// or https:// address." };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      problem: "Take the user name and password out of the address; sign in in the window.",
    };
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    return { ok: false, problem: "Use the server's address only, without a path, query or #." };
  }
  if (!url.hostname) return { ok: false, problem: "That address has no host." };
  if (url.port === "0") return { ok: false, problem: "That port is not valid." };
  const host = unbracket(url.hostname).toLowerCase();
  if (host === "0.0.0.0" || host === "::") {
    return { ok: false, problem: "That is not an address to connect to." };
  }
  const loopback = isLoopbackHost(host);
  if (url.protocol === "http:" && !loopback && !isLocalNetworkHost(host)) {
    return {
      ok: false,
      problem:
        "Use https:// for a server on another network. Plain http is only for this computer and your own local network.",
    };
  }
  const cleartext = url.protocol === "http:";
  return {
    ok: true,
    endpoint: {
      url: url.origin,
      host,
      loopback,
      cleartext,
      warning:
        cleartext && !loopback
          ? "Plain http: anyone on this network can read what travels, including your sign-in. Use https:// (your VPN's or a reverse proxy's address) when you can."
          : null,
    },
  };
}

function unbracket(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** This computer: localhost, 127.0.0.0/8 and ::1. */
export function isLoopbackHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1") return true;
  const v4 = parseIPv4(host);
  return v4 !== null && v4[0] === 127;
}

/**
 * A private address or a local name: RFC 1918, link-local, Tailscale's 100.64.0.0/10, IPv6
 * unique-local and link-local, and `.local`-style names.
 */
export function isLocalNetworkHost(host: string): boolean {
  const v4 = parseIPv4(host);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (/^f[cd]/.test(host)) return true; // fc00::/7, unique local
  if (/^fe[89ab]/.test(host)) return true; // fe80::/10, link local
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function parseIPv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (numbers.some((n) => Number.isNaN(n) || n > 255)) return null;
  return numbers as [number, number, number, number];
}
