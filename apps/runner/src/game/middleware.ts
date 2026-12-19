import type { GameMiddlewareDetection, GameMiddlewareKind } from "@codeden/contracts";

/** One presence rule: what proves the middleware, and what CodeDen does about it (nothing). */
interface Rule {
  id: string;
  label: string;
  kind: GameMiddlewareKind;
  /** What CodeDen gives as guidance; never bundled, integrated or called. */
  note: string;
  /** Relative paths (lowercase, forward slashes) that prove it, in their original case. */
  match: (paths: string[]) => string[];
}

const has = (paths: string[], pattern: RegExp) =>
  paths.filter((p) => pattern.test(p.toLowerCase()));
const segment = (paths: string[], name: string) => has(paths, new RegExp(`(^|/)${name}(/|[._-])`));

/**
 * Middleware, service and SDK settings CodeDen recognizes by presence in a project's files.
 * Each entry is guidance only: CodeDen bundles no SDK, runs no anti-cheat, calls no backend and
 * keeps no credentials. The docs tell the agent what is safe to write and what needs a human.
 */
const RULES: Rule[] = [
  {
    id: "jolt",
    label: "Jolt Physics",
    kind: "physics",
    note: "MIT. A normal project dependency: build it with the project, never expect CodeDen to bundle it.",
    match: (p) => [...segment(p, "joltphysics"), ...segment(p, "jolt")],
  },
  {
    id: "havok",
    label: "Havok",
    kind: "physics",
    note: "Commercial middleware (free inside Unreal Engine). CodeDen never bundles it: use the licensed copy the project already ships.",
    match: (p) => segment(p, "havok"),
  },
  {
    id: "physx",
    label: "NVIDIA PhysX",
    kind: "physics",
    note: "Open source (BSD-3-Clause). Build it with the project; CodeDen bundles nothing.",
    match: (p) => segment(p, "physx"),
  },
  {
    id: "recast",
    label: "Recast & Detour",
    kind: "navigation",
    note: "zlib. Navigation meshes are built by the project's own pipeline; CodeDen only points at it.",
    match: (p) => [
      ...segment(p, "recastnavigation"),
      ...(has(p, /(^|\/)recast\//).length > 0 ? has(p, /(^|\/)detour\//) : []),
    ],
  },
  {
    id: "wwise",
    label: "Wwise",
    kind: "audio",
    note: "Commercial audio middleware. Soundbank generation runs in Wwise Authoring (external); CodeDen never calls it or bundles its SDK.",
    match: (p) => [...segment(p, "wwise"), ...has(p, /\.(wwu|wproj)$/)],
  },
  {
    id: "fmod",
    label: "FMOD",
    kind: "audio",
    note: "Commercial audio middleware. Build events and banks in FMOD Studio (external); CodeDen never calls it or bundles its SDK.",
    match: (p) => [...segment(p, "fmodstudio"), ...segment(p, "fmod"), ...has(p, /\.fspro$/)],
  },
  {
    id: "steamworks",
    label: "Steamworks",
    kind: "networking",
    note: "Free SDK from Valve. The project owns its app id and credentials; CodeDen never ships them or uploads a build.",
    match: (p) => [
      ...has(p, /(^|\/)steam_appid\.txt$/),
      ...segment(p, "steamworks"),
      ...has(p, /(^|\/)(steam_api(64)?\.(dll|so|dylib)|libsteam_api\.(so|dylib))$/),
    ],
  },
  {
    id: "eos",
    label: "Epic Online Services",
    kind: "networking",
    note: "Free EOS SDK (it also hosts Easy Anti-Cheat). Credentials are the project's; CodeDen never creates an EOS account or calls EOS.",
    match: (p) => [
      ...segment(p, "eossdk"),
      ...segment(p, "epiconlineservices"),
      ...has(p, /onlinesubsystemeos/),
    ],
  },
  {
    id: "playfab",
    label: "PlayFab",
    kind: "backend",
    note: "Azure-hosted game backend. Agents may scaffold config and code; deploying or spending money is the owner's step.",
    match: (p) => segment(p, "playfab"),
  },
  {
    id: "photon",
    label: "Photon",
    kind: "networking",
    note: "Commercial multiplayer service. Credentials and dashboards are external; CodeDen never creates them.",
    match: (p) => segment(p, "photon"),
  },
  {
    id: "nakama",
    label: "Nakama",
    kind: "backend",
    note: "Apache-2.0 game backend (Heroic Cloud or self-hosted). Server deployment is external to CodeDen.",
    match: (p) => segment(p, "nakama"),
  },
  {
    id: "firebase",
    label: "Firebase",
    kind: "backend",
    note: "Google backend services. Project config only: CodeDen never writes credentials or deploys rules.",
    match: (p) => [
      ...has(p, /(^|\/)(firebase\.json|google-services\.json|googleservice-info\.plist)$/),
      ...segment(p, "firebase"),
    ],
  },
  {
    id: "ugs",
    label: "Unity Gaming Services",
    kind: "backend",
    note: "Unity's backend. Dashboard setup and billing are external; CodeDen only detects its config.",
    match: (p) => [...segment(p, "unity.services"), ...has(p, /com\.unity\.services\./)],
  },
  {
    id: "eac",
    label: "Easy Anti-Cheat",
    kind: "anti-cheat",
    note: "Presence only. CodeDen never bundles, configures or bypasses anti-cheat; server-side validation in the game's own code is the security boundary.",
    match: (p) => [...segment(p, "easyanticheat"), ...segment(p, "eac")],
  },
  {
    id: "battleye",
    label: "BattlEye",
    kind: "anti-cheat",
    note: "Presence only. Licensed and integrated by the game's owner; CodeDen never ships its drivers or services.",
    match: (p) => [...segment(p, "battleye"), ...segment(p, "beservice")],
  },
  {
    id: "denuvo",
    label: "Denuvo",
    kind: "anti-cheat",
    note: "Presence only. Commercial protection with an NDA; CodeDen never integrates or configures it.",
    match: (p) => segment(p, "denuvo"),
  },
  {
    id: "vanguard",
    label: "Riot Vanguard",
    kind: "anti-cheat",
    note: "Presence only: a kernel-level Windows service. CodeDen never installs, bundles or configures it.",
    match: (p) => [...segment(p, "vanguard"), ...segment(p, "vgk")],
  },
  {
    id: "shieldguard",
    label: "ShieldGuard",
    kind: "anti-cheat",
    note: "Presence only. Commercial anti-cheat under NDA; CodeDen never integrates it.",
    match: (p) => segment(p, "shieldguard"),
  },
  {
    id: "javelin",
    label: "Javelin",
    kind: "anti-cheat",
    note: "Presence only. Commercial anti-cheat; CodeDen never bundles or configures it.",
    match: (p) => segment(p, "javelin"),
  },
  {
    id: "unity-ui-toolkit",
    label: "Unity UI Toolkit",
    kind: "ui",
    note: "UXML/USS found: UI Toolkit is a Unity package. The UI guidance applies (anchors, scaling, safe areas, focus).",
    match: (p) => has(p, /\.(uxml|uss)$/),
  },
  {
    id: "steam-workshop",
    label: "Steam Workshop",
    kind: "modding",
    note: "Workshop uploads need the project's Steam app id, credentials and SteamPipe config: a manual release step, never run by CodeDen.",
    match: (p) => [...segment(p, "workshop"), ...has(p, /\.workshop\.json$/)],
  },
  {
    id: "sentry",
    label: "Sentry",
    kind: "live-ops",
    note: "Crash and error reporting. The DSN is a project secret; CodeDen never creates an account or uploads symbols.",
    match: (p) => [...segment(p, "sentry"), ...has(p, /(^|\/)sentry\.(properties|json)$/)],
  },
  {
    id: "crashlytics",
    label: "Crashlytics",
    kind: "live-ops",
    note: "Crash reporting through Firebase. Credentials and console setup are external.",
    match: (p) => segment(p, "crashlytics"),
  },
];

/** Every middleware rule that matches, one entry per id, evidence capped. */
export function detectMiddleware(paths: string[]): GameMiddlewareDetection[] {
  const out: GameMiddlewareDetection[] = [];
  for (const rule of RULES) {
    const evidence = [...new Set(rule.match(paths))].sort().slice(0, 5);
    if (evidence.length === 0) continue;
    out.push({
      id: rule.id,
      label: rule.label,
      kind: rule.kind,
      evidence,
      note: rule.note,
    });
  }
  return out;
}
