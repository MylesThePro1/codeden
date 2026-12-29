import { CODEDEN_VERSION } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AppWindow,
  Bell,
  Blocks,
  Bot,
  Cpu,
  Gamepad2,
  Gift,
  GitPullRequest,
  Hammer,
  HardDrive,
  ImageIcon,
  Info,
  Keyboard,
  type LucideIcon,
  Mic,
  Palette,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { SectionLabel } from "@/components/common/bits";
import { FreeAgentsSettings } from "@/components/settings/free-agents";
import { prefetchSection } from "@/components/settings/prefetch";
import { RemoteAgentsSettings } from "@/components/settings/remote-agents";
import { AndroidToolchainSettings } from "@/components/settings/sections-android";
import { AppearanceSettings } from "@/components/settings/sections-appearance";
import {
  AutonomySettings,
  GeneralSettings,
  ProviderSettings,
  UtilitySettings,
} from "@/components/settings/sections-core";
import { DesktopSettings } from "@/components/settings/sections-desktop";
import { GameToolchainSettings } from "@/components/settings/sections-game";
import { GithubSettings } from "@/components/settings/sections-github";
import { HardwareSettings } from "@/components/settings/sections-hardware";
import { ImageSettings } from "@/components/settings/sections-images";
import { IosToolchainSettings } from "@/components/settings/sections-ios";
import { LinuxToolchainSettings } from "@/components/settings/sections-linux";
import { NotificationSettings } from "@/components/settings/sections-media";
import { MinecraftToolchainSettings } from "@/components/settings/sections-minecraft";
import { NetworkSettings } from "@/components/settings/sections-network";
import { VoiceSettings } from "@/components/settings/sections-voice";
import { SettingsSection } from "@/components/settings/settings-ui";
import { StorageSettings } from "@/components/settings/storage";
import { UpdateCheck } from "@/components/settings/update-check";
import { Logo } from "@/components/shell/logo";
import { ShortcutList } from "@/components/shell/shortcuts";
import { isMockMode, useClient } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { type MessageKey, useT } from "@/lib/i18n";
import { platform } from "@/lib/platform";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

function About() {
  const t = useT();
  // The server's version (the web bundle's constant may be older after a relabelled build).
  const version = useSnapshot().data?.serverVersion ?? CODEDEN_VERSION;
  return (
    <SettingsSection title={t("settings.section.about")}>
      {/* A narrow card (a phone, a squeezed column): the logo above the text, which keeps the width. */}
      <div className="@container">
        <div className="flex flex-col items-start gap-3 p-5 @[30rem]:flex-row @[30rem]:items-center @[30rem]:gap-4">
          <Logo className="size-10 @[30rem]:size-12" />
          <div className="min-w-0">
            <div className="text-[15px] font-semibold">
              CodeDen{" "}
              <span className="font-mono text-xs font-normal text-muted-foreground">
                v{version}
              </span>
            </div>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{t("settings.about.text")}</p>
            <UpdateCheck />
            {isMockMode && (
              <p className="mt-1 text-2xs text-status-waiting">{t("settings.about.mock")}</p>
            )}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

interface Section {
  id: string;
  labelKey: MessageKey;
  icon: LucideIcon;
  render: () => ReactNode;
}

/** Grouped by what you came to change; phones show the same groups in the picker. */
const GROUPS: { label: string; sections: Section[] }[] = [
  {
    label: "CodeDen",
    sections: [
      {
        id: "general",
        labelKey: "settings.section.general",
        icon: Settings2,
        render: () => <GeneralSettings />,
      },
      {
        id: "appearance",
        labelKey: "settings.appearance.title",
        icon: Palette,
        render: () => <AppearanceSettings />,
      },
      {
        id: "notifications",
        labelKey: "settings.section.notifications",
        icon: Bell,
        render: () => <NotificationSettings />,
      },
      {
        id: "voice",
        labelKey: "settings.section.voice",
        icon: Mic,
        render: () => <VoiceSettings />,
      },
      {
        id: "shortcuts",
        labelKey: "settings.section.shortcuts",
        icon: Keyboard,
        render: () => <ShortcutList />,
      },
      ...(platform.capabilities.osIntegration
        ? [
            {
              id: "desktop",
              labelKey: "settings.section.desktop" as const,
              icon: AppWindow,
              render: () => <DesktopSettings />,
            },
          ]
        : []),
    ],
  },
  {
    label: "Agents",
    sections: [
      {
        id: "providers",
        labelKey: "settings.section.providers",
        icon: Bot,
        render: () => <ProviderSettings />,
      },
      {
        id: "free-agents",
        labelKey: "settings.section.freeAgents",
        icon: Gift,
        render: () => <FreeAgentsSettings />,
      },
      {
        id: "autonomy",
        labelKey: "settings.section.autonomy",
        icon: ShieldCheck,
        render: () => <AutonomySettings />,
      },
      {
        id: "utility",
        labelKey: "settings.section.utility",
        icon: Cpu,
        render: () => <UtilitySettings />,
      },
      {
        id: "images",
        labelKey: "settings.section.images",
        icon: ImageIcon,
        render: () => <ImageSettings />,
      },
    ],
  },
  {
    label: "Connections",
    sections: [
      {
        id: "github",
        labelKey: "settings.section.github",
        icon: GitPullRequest,
        render: () => <GithubSettings />,
      },
      {
        id: "network",
        labelKey: "settings.section.network",
        icon: Smartphone,
        render: () => <NetworkSettings />,
      },
      {
        id: "remote-agents",
        labelKey: "settings.section.remoteAgents",
        icon: Bot,
        render: () => <RemoteAgentsSettings />,
      },
    ],
  },
  {
    label: "This machine",
    sections: [
      {
        id: "storage",
        labelKey: "settings.section.storage",
        icon: HardDrive,
        render: () => <StorageSettings />,
      },
      {
        id: "hardware",
        labelKey: "settings.section.hardware",
        icon: Zap,
        render: () => <HardwareSettings />,
      },
    ],
  },
  {
    label: "Build tools",
    sections: [
      {
        id: "minecraft",
        labelKey: "settings.section.minecraft",
        icon: Blocks,
        render: () => <MinecraftToolchainSettings />,
      },
      {
        id: "linux",
        labelKey: "settings.section.linux",
        icon: Terminal,
        render: () => <LinuxToolchainSettings />,
      },
      {
        id: "ios",
        labelKey: "settings.section.ios",
        icon: Hammer,
        render: () => <IosToolchainSettings />,
      },
      {
        id: "android",
        labelKey: "settings.section.android",
        icon: Smartphone,
        render: () => <AndroidToolchainSettings />,
      },
      {
        id: "game",
        labelKey: "settings.section.game",
        icon: Gamepad2,
        render: () => <GameToolchainSettings />,
      },
    ],
  },
  {
    label: "Help",
    sections: [
      {
        id: "about",
        labelKey: "settings.section.about",
        icon: Info,
        render: () => <About />,
      },
    ],
  },
];
const SECTIONS = GROUPS.flatMap((g) => g.sections);

const navItem =
  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10";

/**
 * Settings with a left section nav. Switching sections replaces the history entry, so Settings
 * stays one step in the history and ← (or the browser's Back) returns to the page it was opened
 * from, or to the start page when it was opened directly (#694).
 */
export function SettingsPage({ section }: { section: string }) {
  const t = useT();
  const { count } = useCliUpdates();
  const active = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const client = useClient();
  const queryClient = useQueryClient();
  const prefetch = (id: string) => prefetchSection(queryClient, client, id);
  // The sections whose answers the server has at hand; those that start a program wait for a hover.
  useEffect(() => {
    for (const id of ["providers", "network", "voice"]) prefetchSection(queryClient, client, id);
  }, [queryClient, client]);
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const back = () => (canGoBack ? router.history.back() : void navigate({ to: "/" }));
  const updates = (n: number) =>
    n > 0
      ? t(n === 1 ? "settings.providersUpdate" : "settings.providersUpdates", { count: n })
      : "";
  return (
    <>
      <PageHeader
        icon={<Settings2 />}
        title={t("settings.title")}
        meta={active ? t(active.labelKey) : undefined}
        onBack={back}
      />
      {/* Phones: a section picker instead of the side nav. */}
      <div className="shrink-0 border-b border-border px-4 py-2 md:hidden">
        <select
          aria-label={t("settings.section")}
          className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[13px]"
          value={active?.id}
          onChange={(e) =>
            void navigate({
              to: "/settings/$section",
              params: { section: e.target.value },
              replace: true,
            })
          }
          data-testid="settings-section-picker"
        >
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {t(s.labelKey)}
                  {s.id === "providers" ? updates(count) : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings sections"
          className="hidden w-60 shrink-0 space-y-5 overflow-y-auto px-3 py-4 scroll-thin md:block"
        >
          {GROUPS.map((g) => (
            <div key={g.label} className="space-y-0.5">
              <SectionLabel className="px-2.5 pb-1">{g.label}</SectionLabel>
              {g.sections.map((s) => (
                <Link
                  key={s.id}
                  to="/settings/$section"
                  params={{ section: s.id }}
                  replace
                  onPointerEnter={() => prefetch(s.id)}
                  onFocus={() => prefetch(s.id)}
                  aria-current={s.id === active?.id ? "page" : undefined}
                  className={cn(
                    navItem,
                    s.id === active?.id && "bg-accent font-medium text-foreground hover:bg-accent",
                  )}
                >
                  <s.icon className={cn("size-4", s.id === active?.id && "text-primary")} />
                  {t(s.labelKey)}
                  {s.id === "providers" && count > 0 && (
                    <span className="ml-auto text-xs text-status-waiting">{updates(count)}</span>
                  )}
                </Link>
              ))}
              {g.label === "Agents" && (
                <Link to="/agents" className={navItem}>
                  <SlidersHorizontal className="size-4" /> {t("settings.agentConfig")}
                </Link>
              )}
              {g.label === "Help" && (
                <Link to="/setup" className={navItem}>
                  <Sparkles className="size-4" /> {t("settings.firstRun")}
                </Link>
              )}
            </div>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 sm:py-8">
            {active?.render()}
          </div>
        </div>
      </div>
    </>
  );
}
