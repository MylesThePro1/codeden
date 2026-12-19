#!/usr/bin/env node
// A fake `glab` for the GitLab tests: answers the handful of calls the client makes with
// canned JSON. Never prints a token. `FAKE_GLAB_LOGGED_OUT=1` behaves like a signed-out glab.
const args = process.argv.slice(2);

function out(value, code = 0) {
  process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
  process.exit(code);
}

const ts = "2026-12-16T10:00:00.000Z";

if (args[0] === "auth" && args[1] === "status") {
  if (process.env.FAKE_GLAB_LOGGED_OUT === "1") {
    process.stderr.write("No authentication configured for gitlab.com\n");
    process.exit(1);
  }
  const asJson = args.includes("--output") && args[args.indexOf("--output") + 1] === "json";
  if (asJson) out({ hosts: [{ host: "gitlab.com", state: "success", login: "alice" }] });
  out("gitlab.com\n  ✓ Logged in to gitlab.com as alice (keyring)\n");
}

if (args[0] === "api") {
  const host = args[args.indexOf("--hostname") + 1];
  const path = args[args.length - 1];
  if (host !== "gitlab.com") out("404 Not Found", 1);
  if (path === "projects/group%2Fsub%2Frepo") {
    out({
      id: 42,
      path_with_namespace: "group/sub/repo",
      web_url: "https://gitlab.com/group/sub/repo",
      default_branch: "main",
    });
  }
  if (path.startsWith("projects/42/issues")) {
    out([
      {
        iid: 3,
        title: "The widget breaks",
        state: "opened",
        web_url: "https://gitlab.com/group/sub/repo/-/issues/3",
        labels: ["bug"],
        author: { username: "bob" },
        description: "It breaks on start.",
        user_notes_count: 2,
        created_at: "2026-12-01T08:00:00.000Z",
        updated_at: ts,
        closed_at: null,
      },
    ]);
  }
  if (path.startsWith("projects/42/merge_requests")) {
    out([
      {
        iid: 7,
        id: 700,
        title: "Fix the widget",
        state: "opened",
        web_url: "https://gitlab.com/group/sub/repo/-/merge_requests/7",
        author: { username: "alice" },
        source_branch: "fix/widget",
        target_branch: "main",
        sha: "abc123",
        draft: false,
        detailed_merge_status: "mergeable",
        has_conflicts: false,
        head_pipeline: {
          id: 9,
          status: "success",
          sha: "abc123",
          web_url: "https://gitlab.com/group/sub/repo/-/pipelines/9",
          created_at: "2026-12-16T09:00:00.000Z",
          started_at: "2026-12-16T09:00:10.000Z",
          finished_at: "2026-12-16T09:05:00.000Z",
        },
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: ts,
        merged_at: null,
        closed_at: null,
      },
      {
        iid: 8,
        id: 800,
        title: "Draft: risky change",
        state: "opened",
        web_url: "https://gitlab.com/group/sub/repo/-/merge_requests/8",
        author: { username: "carol" },
        source_branch: "risky",
        target_branch: "main",
        sha: "def456",
        draft: true,
        detailed_merge_status: "conflict",
        has_conflicts: true,
        head_pipeline: {
          id: 10,
          status: "failed",
          sha: "def456",
          web_url: "https://gitlab.com/group/sub/repo/-/pipelines/10",
          created_at: "2026-12-16T09:10:00.000Z",
          finished_at: "2026-12-16T09:12:00.000Z",
        },
        created_at: "2026-12-15T09:00:00.000Z",
        updated_at: ts,
        merged_at: null,
        closed_at: null,
      },
    ]);
  }
  out("404 Not Found", 1);
}

out(`fake glab: unknown command ${args.join(" ")}`, 1);
