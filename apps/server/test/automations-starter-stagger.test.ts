import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Automation, FactoryLimits, type Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { AutomationService } from "../src/services/automations/automation-service";
import { starterId } from "../src/services/automations/definitions";
import { type CronSchedule, staggeredCron } from "../src/services/automations/starter-stagger";
import { InboxService } from "../src/services/inbox-service";
import { ProjectService } from "../src/services/projects/project-service";
import { SettingsStore } from "../src/settings-store";
import { removeTree } from "./support/remove-tree";

const at = (...expressions: string[]): CronSchedule[] =>
  expressions.map((expression) => ({ expression }));

describe("staggeredCron: the next free 10-minute slot for a new project's starter", () => {
  it("keeps the template's time for the first project and steps the next ones by 10 minutes", () => {
    expect(staggeredCron({ expression: "0 3 * * 1" }, [])).toBe("0 3 * * 1");
    expect(staggeredCron({ expression: "0 3 * * 1" }, at("0 3 * * 1"))).toBe("10 3 * * 1");
    expect(staggeredCron({ expression: "0 3 * * 1" }, at("0 3 * * 1", "10 3 * * 1"))).toBe(
      "20 3 * * 1",
    );
  });

  it("takes the lowest free slot around copies moved by hand", () => {
    expect(staggeredCron({ expression: "0 3 * * 1" }, at("0 3 * * 1", "20 3 * * 1"))).toBe(
      "10 3 * * 1",
    );
    // A copy moved to another day still occupies its time of day.
    expect(
      staggeredCron({ expression: "0 3 * * 1" }, at("0 3 * * 1", "10 3 * * 5", "7 9 * * 1")),
    ).toBe("20 3 * * 1");
  });

  it("carries the minute into the hour and leaves days and cadence alone", () => {
    const taken = at(
      ...[0, 10, 20, 30, 40, 50, 60].map((m) => `${m % 60} ${5 + (m >= 60 ? 1 : 0)} * * 2`),
    );
    expect(staggeredCron({ expression: "0 5 * * 2" }, taken)).toBe("10 6 * * 2");
    expect(staggeredCron({ expression: "55 4 1,15 */2 *" }, at("55 4 * * *"))).toBe(
      "5 5 1,15 */2 *",
    );
  });

  it("leaves expressions it can't move alone, and copies it can't read take no slot", () => {
    for (const expression of [
      "*/15 3 * * 1",
      "0 9-17 * * 1-5",
      "0 * * * *",
      "0 0 3 * * 1",
      "@daily",
      "0 3,x * * 1",
      "0 24 * * 1",
    ]) {
      expect(staggeredCron({ expression }, at(expression, "0 3 * * 1"))).toBe(expression);
    }
    expect(staggeredCron({ expression: "0 3 * * 1" }, at("*/10 3 * * 1", "@daily"))).toBe(
      "0 3 * * 1",
    );
  });

  it("never passes midnight and takes the least-used slot when the day is full", () => {
    expect(staggeredCron({ expression: "30 23 * * 1" }, at("30 23 * * 1", "40 23 * * 1"))).toBe(
      "50 23 * * 1",
    );
    const full = at("30 23 * * 1", "40 23 * * 1", "50 23 * * 1");
    expect(staggeredCron({ expression: "30 23 * * 1" }, full)).toBe("30 23 * * 1");
    expect(staggeredCron({ expression: "30 23 * * 1" }, [...full, ...at("30 23 * * 1")])).toBe(
      "40 23 * * 1",
    );
  });

  it("compares schedules within the same timezone only", () => {
    const taken: CronSchedule[] = [
      { expression: "0 3 * * 1", timezone: "America/New_York" },
      { expression: "10 3 * * 1", timezone: "Europe/Berlin" },
    ];
    expect(staggeredCron({ expression: "0 3 * * 1", timezone: "America/New_York" }, taken)).toBe(
      "10 3 * * 1",
    );
    expect(staggeredCron({ expression: "0 3 * * 1", timezone: "UTC" }, taken)).toBe("0 3 * * 1");
  });
});

describe("a new project's starter set gets staggered schedules", () => {
  let dir: string;
  let db: Database;
  let store: EventStore;
  let projects: ProjectService;
  let automations: AutomationService;

  const project = (id: string): Project => {
    const stamp = "2026-01-01T00:00:00.000Z";
    return {
      id,
      kind: "local",
      name: id,
      slug: id,
      path: join(dir, id),
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      autonomyMode: "assisted",
      visionPath: ".codeden/VISION.md",
      factoryLimits: FactoryLimits.parse({}),
      killSwitch: false,
      blockTrainingModels: true,
      timezone: "UTC",
      createdAt: stamp,
      updatedAt: stamp,
      archivedAt: null,
    } as Project;
  };

  /** A project is created; the service's `project.created` handler does exactly this call. */
  const add = (id: string): Automation[] => {
    store.append([{ type: "project.created", sessionId: null, payload: { project: project(id) } }]);
    return automations.definitions.starterSet(id, false);
  };

  const schedule = (projectId: string, templateId: string): string | undefined => {
    const trigger = automations.definitions.find(starterId(projectId, templateId))?.trigger;
    return trigger?.type === "cron" ? trigger.expression : undefined;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-starter-stagger-"));
    db = openDatabase(join(dir, "codeden.db"));
    store = new EventStore(db.db);
    projects = new ProjectService({
      db: db.db,
      store,
      exec: async () => ({
        code: 0,
        stdout: "",
        stderr: "",
        notFound: false,
        timedOut: false,
        path: null,
      }),
      projectsDir: dir,
    });
    automations = new AutomationService({
      db: db.db,
      store,
      settings: new SettingsStore(join(dir, "settings.json")),
      projects,
      sessions: {} as never,
      repo: {} as never,
      inbox: new InboxService(db.db, store, () => async () => {}),
      orchestration: () => ({}) as never,
      github: {} as never,
      home: join(dir, "home"),
      rescanMs: 0,
    });
    automations.sources.reload();
  });

  afterEach(async () => {
    automations.stop();
    db.close();
    await removeTree(dir);
  });

  it("gives projects created one after another distinct times, and frees an archived one's", () => {
    add("p1");
    add("p2");
    add("p3");
    // The first project keeps the templates' own schedules; later ones step by 10 minutes.
    expect(schedule("p1", "security-audit")).toBe("0 3 * * 1");
    expect(schedule("p2", "security-audit")).toBe("10 3 * * 1");
    expect(schedule("p3", "security-audit")).toBe("20 3 * * 1");
    expect(schedule("p2", "dependency-updates")).toBe("10 5 * * 2");
    expect(schedule("p3", "test-coverage")).toBe("20 4 * * 4");

    // A hand-moved copy counts with its new time; an archived project's time is free again.
    const moved = automations.definitions.get(starterId("p2", "security-audit"));
    if (moved.trigger.type !== "cron") throw new Error("expected a schedule");
    automations.definitions.update(moved.id, {
      trigger: { ...moved.trigger, expression: "30 6 * * 1" },
    });
    projects.archive("p1");
    add("p4");
    expect(schedule("p4", "security-audit")).toBe("0 3 * * 1");
    add("p5");
    expect(schedule("p5", "security-audit")).toBe("10 3 * * 1");
    // Asking again keeps what a project already has.
    automations.definitions.starterSet("p5", false);
    expect(schedule("p5", "security-audit")).toBe("10 3 * * 1");
  });
});
