import type {
  IosProjectProbe,
  IosReason,
  IosReasonCode,
  IosStageReport,
  IosToolchainState,
  IosToolsProbe,
} from "@codeden/contracts";

function reason(code: IosReasonCode, detail: string): IosReason {
  return { code, detail };
}

function external(detail: string): IosReason[] {
  return [reason("external-tool", detail)];
}

/** The combined verdict: Xcode, else xtool, else Swift alone, else nothing. */
export function verdict(tools: IosToolsProbe): IosToolchainState {
  if (tools.xcode.state === "xcode") return "xcode";
  if (tools.xtool.found) return "xtool";
  if (tools.swift.found) return "swift-only";
  return "unavailable";
}

/** The verdict's blocking gaps. Stage reports carry their own reasons. */
export function summaryReasons(platform: string, tools: IosToolsProbe): IosReason[] {
  const reasons: IosReason[] = [];
  if (platform !== "darwin") {
    reasons.push(
      reason(
        "not-macos",
        `xcodebuild and the Simulator run only on macOS; this host is ${platform}`,
      ),
    );
  }
  if (tools.xcode.state === "command-line-tools") {
    reasons.push(
      reason(
        "xcode-command-line-tools",
        tools.xcode.detail ?? "only the Command Line Tools are selected; no iOS SDK",
      ),
    );
  } else if (tools.xcode.state === "broken") {
    reasons.push(reason("xcode-broken", tools.xcode.detail ?? "xcodebuild fails"));
  } else if (tools.xcode.state === "not-found" && platform === "darwin") {
    reasons.push(reason("xcode-missing", "no xcodebuild on PATH; install Xcode"));
  }
  if (!tools.swift.found) {
    reasons.push(
      reason("swift-missing", "no swift on PATH; swift.org has the Windows and Linux toolchains"),
    );
  }
  if (tools.xcode.state !== "xcode" && !tools.xtool.found) {
    reasons.push(
      reason("xtool-missing", "no xtool on PATH or in WSL; it builds and signs iOS apps"),
    );
  } else if (tools.xtool.found && !tools.sdk.found) {
    reasons.push(
      reason("sdk-missing", "xtool has no darwin SDK yet; run `xtool setup` with your Xcode.xip"),
    );
  }
  if (platform === "win32") {
    if (!tools.wsl.found) {
      reasons.push(reason("wsl-missing", "no wsl.exe; on Windows, xtool and Swift run inside WSL"));
    } else if (tools.wsl.distros.length === 0) {
      reasons.push(
        reason("wsl-no-distro", tools.wsl.detail ?? "WSL has no installed distribution"),
      );
    }
  }
  if (tools.swift.source === "wsl" || tools.xtool.source === "wsl") {
    reasons.push(
      reason(
        "tools-only-in-wsl",
        `found in WSL (${tools.wsl.distros.join(", ")}), not natively on Windows`,
      ),
    );
  }
  return reasons;
}

/** Each stage's state on this host, from the probes and the project markers. */
export function buildStages(
  platform: string,
  tools: IosToolsProbe,
  projects: IosProjectProbe[],
): IosStageReport[] {
  const stages: IosStageReport[] = [];
  const push = (
    id: IosStageReport["id"],
    state: IosStageReport["state"],
    ...reasons: IosReason[]
  ) => stages.push({ id, state, reasons });
  const mac = tools.xcode.state === "xcode";

  const toolchain: IosReason[] = [];
  if (tools.xcode.state === "command-line-tools") {
    toolchain.push(
      reason("xcode-command-line-tools", "only the Command Line Tools: no iOS SDK or Simulator"),
    );
  } else if (tools.xcode.state === "broken") {
    toolchain.push(reason("xcode-broken", tools.xcode.detail ?? "xcodebuild fails"));
  } else if (tools.xcode.state === "not-found" && platform === "darwin") {
    toolchain.push(reason("xcode-missing", "no xcodebuild on PATH"));
  }
  if (!tools.swift.found) toolchain.push(reason("swift-missing", "no swift on PATH"));
  if (!tools.xtool.found) toolchain.push(reason("xtool-missing", "no xtool on PATH or in WSL"));
  else if (!tools.sdk.found) {
    toolchain.push(reason("sdk-missing", "`swift sdk list` has no darwin SDK; run `xtool setup`"));
  }
  push(
    "toolchain",
    mac || (tools.swift.found && tools.xtool.found && tools.sdk.found)
      ? "ready"
      : tools.swift.found || tools.xtool.found
        ? "partial"
        : "missing",
    ...toolchain,
  );

  const found = projects.filter(
    (p) => p.packageSwift || p.xcodeproj.length > 0 || p.xcworkspace.length > 0,
  );
  push(
    "project",
    found.length > 0 ? "ready" : "missing",
    ...(found.length > 0
      ? [
          reason(
            "external-tool",
            `${found.length} of ${projects.length} project folder(s) look like Apple projects; building them is the next stages`,
          ),
        ]
      : [
          reason(
            "project-markers-missing",
            "no Package.swift, .xcodeproj or .xcworkspace in any project folder",
          ),
        ]),
  );

  push(
    "diagnostics",
    tools.sourcekitLsp.found ? "planned" : "missing",
    tools.sourcekitLsp.found
      ? reason(
          "planned-surface",
          "SourceKit-LSP is installed; CodeDen's editor rail for it is planned",
        )
      : reason("sourcekit-lsp-missing", "no sourcekit-lsp on PATH"),
  );

  if (mac) {
    push("build", "external", ...external("xcodebuild builds on a Mac; run it or a project check"));
  } else if (tools.xtool.found && tools.sdk.found) {
    push(
      "build",
      "external",
      ...external("xtool builds with the darwin SDK; run it or a project check"),
    );
  } else {
    push(
      "build",
      "missing",
      tools.xtool.found
        ? reason("sdk-missing", "xtool is installed but has no darwin SDK")
        : reason("xtool-missing", "no xtool; install it or use a Mac with Xcode"),
    );
  }

  if (mac) {
    push("test", "external", ...external("xcodebuild test runs in the Simulator"));
  } else if (tools.swift.found) {
    push(
      "test",
      "partial",
      ...external("swift test runs host logic tests"),
      reason("unverified", "XCTest through xtool is unverified; Simulator tests need a Simulator"),
    );
  } else {
    push("test", "missing", reason("swift-missing", "no swift on PATH"));
  }

  if (mac) {
    push("simulator", "external", ...external("the Simulator ships with Xcode"));
  } else if (tools.simulator.found) {
    push(
      "simulator",
      "external",
      ...external(
        `a Simulator orchestrator is installed (${tools.simulator.version ?? "x86Sim/Simbox"}); it is external and never bundled`,
      ),
    );
  } else {
    push(
      "simulator",
      "missing",
      reason(
        "simulator-missing",
        "install x86Sim or Simbox yourself; Apple's Simulator is macOS-only",
      ),
    );
  }

  const deviceLink = tools.usbmuxd.found || tools.usbipd.found;
  if (tools.xtool.found && deviceLink) {
    push("device", "external", ...external("xtool installs to a device; the USB link is present"));
  } else {
    push(
      "device",
      tools.xtool.found || deviceLink ? "partial" : "missing",
      ...(tools.xtool.found ? [] : [reason("xtool-missing", "no xtool to install with")]),
      ...(deviceLink
        ? []
        : [
            reason(
              platform === "win32" ? "usbipd-missing" : "usbmuxd-missing",
              platform === "win32"
                ? "no usbipd on PATH; USB passthrough to WSL needs usbipd-win (or Apple Devices)"
                : "no usbmuxd on PATH; the device link needs it",
            ),
          ]),
    );
  }

  if (tools.signing.source === "keychain") {
    push(
      "signing",
      "external",
      ...external(`${tools.signing.identities.length} codesigning identity(ies) in the keychain`),
    );
  } else if (tools.signing.source === "xtool") {
    push(
      "signing",
      "external",
      ...external(
        "xtool signs and keeps its own identity store; CodeDen never reads its credentials",
      ),
    );
  } else {
    push(
      "signing",
      "missing",
      reason(
        "signing-identity-missing",
        "no signing identity and no xtool; an Apple ID or developer key is yours to set up",
      ),
    );
  }

  push(
    "debugging",
    tools.lldb.found ? "planned" : "missing",
    tools.lldb.found
      ? reason("planned-surface", "lldb is installed; CodeDen's debugger surface is planned")
      : reason("lldb-missing", "no lldb on PATH; it ships with the Swift toolchain"),
  );

  if (tools.resources.ibtool && tools.resources.actool) {
    push("resources", "external", ...external("Apple's ibtool/actool ship with Xcode"));
  } else if (tools.xtool.found) {
    push(
      "resources",
      "planned",
      reason(
        "unverified",
        "xtool's asset-catalog and storyboard support is in flux; external stand-ins exist",
      ),
    );
  } else {
    push(
      "resources",
      "missing",
      reason("xcode-resource-tools-missing", "no ibtool/actool; they ship with Xcode (macOS only)"),
    );
  }

  if (mac) {
    push("archive", "external", ...external("xcodebuild archive/-exportArchive produces the IPA"));
  } else if (platform === "darwin") {
    push("archive", "missing", reason("xcode-missing", "no Xcode for xcodebuild archive"));
  } else {
    push(
      "archive",
      "unavailable",
      reason(
        "not-macos",
        "archiving and IPA export need xcodebuild, which is macOS-only; xtool has no verified equivalent",
      ),
    );
  }

  push(
    "distribute",
    "external",
    ...external(
      "App Store Connect upload and TestFlight processing are release steps you run; CodeDen never automates Apple ID login",
    ),
    reason(
      "planned-surface",
      "CodeDen has no upload surface; credentials would use its secret store",
    ),
  );

  push(
    "ci",
    "external",
    ...external(
      "run the same commands on GitHub Actions: macOS runners for xcodebuild, Ubuntu runners for xtool",
    ),
  );

  if (mac && tools.instruments.found) {
    push("profiling", "external", ...external("Instruments' xctrace ships with Xcode"));
  } else if (platform === "darwin") {
    push("profiling", "missing", reason("instruments-missing", "xcrun could not find xctrace"));
  } else {
    push(
      "profiling",
      "unavailable",
      reason("not-macos", "Instruments is macOS-only; nothing equivalent runs on this host"),
    );
  }

  return stages;
}
