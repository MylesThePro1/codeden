import { CODEDEN_VERSION } from "@codeden/contracts";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AppWindow,
  Bell,
  Blocks,
  Bot,
  Cpu,
  Gamepad2,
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
  Smartphone,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { SectionLabel } from "@/components/common/bits";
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
import { isMockMode } from "@/lib/api";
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

<<<<<<< HEAD
const SECTIONS: {
  id: string;
  labelKey: MessageKey;
  icon: LucideIcon;
  render: () => ReactNode;
}[] = [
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
    id: "hardware",
    labelKey: "settings.section.hardware",
    icon: Zap,
    render: () => <HardwareSettings />,
  },
  {
    id: "game",
    labelKey: "settings.section.game",
    icon: Gamepad2,
    render: () => <GameToolchainSettings />,
  },
  {
    id: "storage",
    labelKey: "settings.section.storage",
    icon: HardDrive,
    render: () => <StorageSettings />,
  },
  {
    id: "providers",
    labelKey: "settings.section.providers",
    icon: Bot,
    render: () => <ProviderSettings />,
  },
  {
    id: "autonomy",
    labelKey: "settings.section.autonomy",
    icon: ShieldCheck,
    render: () => <AutonomySettings />,
  },
  {
    id: "github",
    labelKey: "settings.section.github",
    icon: GitPullRequest,
    render: () => <GithubSettings />,
  },
  { id: "voice", labelKey: "settings.section.voice", icon: Mic, render: () => <VoiceSettings /> },
  {
    id: "images",
    labelKey: "settings.section.images",
    icon: ImageIcon,
    render: () => <ImageSettings />,
  },
  {
    id: "utility",
    labelKey: "settings.section.utility",
    icon: Cpu,
    render: () => <UtilitySettings />,
  },
||||||| edf40d528
const SECTIONS: { id: string; label: string; icon: LucideIcon; render: () => ReactNode }[] = [
  { id: "general", label: "General", icon: Settings2, render: () => <GeneralSettings /> },
  { id: "storage", label: "Storage & runners", icon: HardDrive, render: () => <StorageSettings /> },
  { id: "providers", label: "Providers", icon: Bot, render: () => <ProviderSettings /> },
  { id: "autonomy", label: "Autonomy", icon: ShieldCheck, render: () => <AutonomySettings /> },
  { id: "github", label: "GitHub", icon: GitPullRequest, render: () => <GithubSettings /> },
  { id: "voice", label: "Voice", icon: Mic, render: () => <VoiceSettings /> },
  { id: "images", label: "Image generation", icon: ImageIcon, render: () => <ImageSettings /> },
  { id: "utility", label: "Utility model", icon: Cpu, render: () => <UtilitySettings /> },
=======
interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  render: () => ReactNode;
}

/** Grouped by what you came to change; phones show the same groups in the picker. */
const GROUPS: { label: string; sections: Section[] }[] = [
>>>>>>> upstream/main
  {
<<<<<<< HEAD
    id: "notifications",
    labelKey: "settings.section.notifications",
    icon: Bell,
    render: () => <NotificationSettings />,
||||||| edf40d528
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    render: () => <NotificationSettings />,
=======
    label: "CodeDen",
    sections: [
      { id: "general", label: "General", icon: Settings2, render: () => <GeneralSettings /> },
      {
        id: "notifications",
        label: "Notifications",
        icon: Bell,
        render: () => <NotificationSettings />,
      },
      { id: "voice", label: "Voice", icon: Mic, render: () => <VoiceSettings /> },
      {
        id: "shortcuts",
        label: "Keyboard shortcuts",
        icon: Keyboard,
        render: () => <ShortcutList />,
      },
      ...(platform.capabilities.osIntegration
        ? [
            {
              id: "desktop",
              label: "Desktop app",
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
      { id: "providers", label: "Providers", icon: Bot, render: () => <ProviderSettings /> },
      {
        id: "autonomy",
        label: "Permissions",
        icon: ShieldCheck,
        render: () => <AutonomySettings />,
      },
      { id: "utility", label: "Utility model", icon: Cpu, render: () => <UtilitySettings /> },
      { id: "images", label: "Image generation", icon: ImageIcon, render: () => <ImageSettings /> },
    ],
  },
  {
    label: "Connections",
    sections: [
      { id: "github", label: "GitHub", icon: GitPullRequest, render: () => <GithubSettings /> },
      {
        id: "network",
        label: "Network access",
        icon: Smartphone,
        render: () => <NetworkSettings />,
      },
      {
        id: "storage",
        label: "Storage & runners",
        icon: HardDrive,
        render: () => <StorageSettings />,
      },
    ],
  },
  {
    label: "Help",
    sections: [{ id: "about", label: "About", icon: Info, render: () => <About /> }],
>>>>>>> upstream/main
  },
<<<<<<< HEAD
  {
    id: "network",
    labelKey: "settings.section.network",
    icon: Smartphone,
    render: () => <NetworkSettings />,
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
  {
    id: "shortcuts",
    labelKey: "settings.section.shortcuts",
    icon: Keyboard,
    render: () => <ShortcutList />,
  },
  { id: "about", labelKey: "settings.section.about", icon: Info, render: () => <About /> },
||||||| edf40d528
  { id: "network", label: "Network access", icon: Smartphone, render: () => <NetworkSettings /> },
  ...(platform.capabilities.osIntegration
    ? [{ id: "desktop", label: "App", icon: AppWindow, render: () => <DesktopSettings /> }]
    : []),
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard, render: () => <ShortcutList /> },
  { id: "about", label: "About", icon: Info, render: () => <About /> },
=======
>>>>>>> upstream/main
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
<<<<<<< HEAD
      <PageHeader
        icon={<Settings2 />}
        title={t("settings.title")}
        meta={active ? t(active.labelKey) : undefined}
        onBack={back}
      />
||||||| edf40d528
      <PageHeader icon={<Settings2 />} title="Settings" meta={active?.label} onBack={back} />
=======
      <PageHeader title="Settings" onBack={back} />
>>>>>>> upstream/main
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
<<<<<<< HEAD
          {SECTIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {t(s.labelKey)}
              {s.id === "providers" ? updates(count) : ""}
            </option>
||||||| edf40d528
          {SECTIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
              {s.id === "providers" && count > 0
                ? ` (${count} update${count === 1 ? "" : "s"})`
                : ""}
            </option>
=======
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                  {s.id === "providers" && count > 0
                    ? ` (${count} update${count === 1 ? "" : "s"})`
                    : ""}
                </option>
              ))}
            </optgroup>
>>>>>>> upstream/main
          ))}
        </select>
      </div>
      <div className="flex min-h-0 flex-1">
<<<<<<< HEAD
        <nav className="hidden min-h-0 w-56 shrink-0 space-y-0.5 overflow-y-auto scroll-thin border-r border-border p-3 md:block">
          {SECTIONS.map((s) => (
            <Link
              key={s.id}
              to="/settings/$section"
              params={{ section: s.id }}
              replace
              className={cn(
                "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground pointer-coarse:h-10",
                s.id === active?.id && "bg-accent text-foreground",
||||||| edf40d528
        <nav className="hidden w-56 shrink-0 space-y-0.5 border-r border-border p-3 md:block">
          {SECTIONS.map((s) => (
            <Link
              key={s.id}
              to="/settings/$section"
              params={{ section: s.id }}
              replace
              className={cn(
                "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground pointer-coarse:h-10",
                s.id === active?.id && "bg-accent text-foreground",
=======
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
                  aria-current={s.id === active?.id ? "page" : undefined}
                  className={cn(
                    navItem,
                    s.id === active?.id && "bg-accent font-medium text-foreground hover:bg-accent",
                  )}
                >
                  <s.icon className={cn("size-4", s.id === active?.id && "text-primary")} />
                  {s.label}
                  {s.id === "providers" && count > 0 && (
                    <span className="ml-auto text-xs text-status-waiting">
                      {count} update{count === 1 ? "" : "s"}
                    </span>
                  )}
                </Link>
              ))}
              {g.label === "Help" && (
                <Link to="/setup" className={navItem}>
                  <Sparkles className="size-4" /> First-run setup
                </Link>
>>>>>>> upstream/main
              )}
<<<<<<< HEAD
            >
              <s.icon className={cn("size-4", s.id === active?.id && "text-primary")} />
              {t(s.labelKey)}
              {s.id === "providers" && count > 0 && (
                <span className="ml-auto rounded-full bg-primary/10 px-1.5 text-2xs font-medium text-primary">
                  {count}
                </span>
              )}
            </Link>
||||||| edf40d528
            >
              <s.icon className={cn("size-4", s.id === active?.id && "text-primary")} />
              {s.label}
              {s.id === "providers" && count > 0 && (
                <span className="ml-auto rounded-full bg-primary/10 px-1.5 text-2xs font-medium text-primary">
                  {count}
                </span>
              )}
            </Link>
=======
            </div>
>>>>>>> upstream/main
          ))}
<<<<<<< HEAD
          <div className="my-2 h-px bg-border" />
          <Link
            to="/agents"
            className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <SlidersHorizontal className="size-4" /> {t("settings.agentConfig")}
          </Link>
          <Link
            to="/setup"
            className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <Sparkles className="size-4" /> {t("settings.firstRun")}
          </Link>
||||||| edf40d528
          <div className="my-2 h-px bg-border" />
          <Link
            to="/agents"
            className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <SlidersHorizontal className="size-4" /> Agent configuration
          </Link>
          <Link
            to="/setup"
            className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <Sparkles className="size-4" /> First-run setup
          </Link>
=======
>>>>>>> upstream/main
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
