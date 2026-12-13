import { describe, expect, it } from "vitest";
import { parseGithubWebhook } from "../src/adapters/github";
import { MalformedPayloadError } from "../src/events";

function headers(event: string, delivery = "delivery-123") {
  return new Headers({
    "x-github-event": event,
    "x-github-delivery": delivery,
  });
}

describe("parseGithubWebhook", () => {
  it("maps a push to the default branch into a deploy event", () => {
    const body = {
      ref: "refs/heads/main",
      before: "aaa",
      after: "bbb",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      pusher: { name: "octocat" },
      head_commit: { id: "bbb", timestamp: "2026-12-01T10:00:00Z" },
    };

    const events = parseGithubWebhook(headers("push"), body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "deploy",
      subject: "acme/widgets",
      source: "github",
      dedupe_key: "delivery-123",
      occurred_at: "2026-12-01T10:00:00Z",
    });
  });

  it("captures the changed files on a push, for enriched correlation messages later", () => {
    const body = {
      ref: "refs/heads/main",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      head_commit: {
        id: "bbb",
        message: "fix payment retry handler",
        timestamp: "2026-12-01T10:00:00Z",
        added: ["src/new.ts"],
        modified: ["src/retry.ts"],
        removed: [],
      },
    };

    const events = parseGithubWebhook(headers("push"), body);

    expect(events[0]?.payload.head_commit_files_changed).toEqual(["src/new.ts", "src/retry.ts"]);
  });

  it("omits head_commit_files_changed when the commit lists no files", () => {
    const body = {
      ref: "refs/heads/main",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      head_commit: { id: "bbb", timestamp: "2026-12-01T10:00:00Z" },
    };

    const events = parseGithubWebhook(headers("push"), body);

    expect(events[0]?.payload.head_commit_files_changed).toBeUndefined();
  });

  it("captures the commit message on a push, for enriched correlation messages later", () => {
    const body = {
      ref: "refs/heads/main",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      head_commit: { id: "bbb", message: "fix payment retry handler", timestamp: "2026-12-01T10:00:00Z" },
    };

    const events = parseGithubWebhook(headers("push"), body);

    expect(events[0]?.payload.head_commit_message).toBe("fix payment retry handler");
  });

  it("captures deployment sha/description/creator on deployment_status when present", () => {
    const body = {
      repository: { full_name: "acme/widgets" },
      deployment: { sha: "abc123", description: "release v2", creator: { login: "octocat" } },
      deployment_status: { state: "success", created_at: "2026-12-01T10:00:00Z", environment: "prod" },
    };

    const events = parseGithubWebhook(headers("deployment_status"), body);

    expect(events[0]?.payload).toMatchObject({
      sha: "abc123",
      description: "release v2",
      creator_login: "octocat",
    });
  });

  it("does not choke on deployment_status with no sibling deployment object", () => {
    const body = {
      repository: { full_name: "acme/widgets" },
      deployment_status: { state: "success", created_at: "2026-12-01T10:00:00Z", environment: "prod" },
    };

    const events = parseGithubWebhook(headers("deployment_status"), body);

    expect(events).toHaveLength(1);
    expect(events[0]?.payload.sha).toBeUndefined();
  });

  it("ignores a push to a non-default branch", () => {
    const body = {
      ref: "refs/heads/feature-x",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      head_commit: { id: "bbb", timestamp: "2026-12-01T10:00:00Z" },
    };

    expect(parseGithubWebhook(headers("push"), body)).toEqual([]);
  });

  it("maps a failed workflow_run into a build_failure event", () => {
    const body = {
      repository: { full_name: "acme/widgets", default_branch: "main" },
      workflow_run: {
        id: 42,
        name: "CI",
        conclusion: "failure",
        updated_at: "2026-12-01T11:00:00Z",
        html_url: "https://github.com/acme/widgets/actions/runs/42",
      },
    };

    const events = parseGithubWebhook(headers("workflow_run"), body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "build_failure",
      subject: "acme/widgets",
      dedupe_key: "delivery-123",
      occurred_at: "2026-12-01T11:00:00Z",
    });
  });

  it("ignores a successful workflow_run", () => {
    const body = {
      repository: { full_name: "acme/widgets", default_branch: "main" },
      workflow_run: { conclusion: "success", updated_at: "2026-12-01T11:00:00Z" },
    };

    expect(parseGithubWebhook(headers("workflow_run"), body)).toEqual([]);
  });

  it("maps an opened pull_request into a pr_opened event", () => {
    const body = {
      action: "opened",
      number: 7,
      repository: { full_name: "acme/widgets", default_branch: "main" },
      pull_request: {
        title: "Add feature",
        html_url: "https://github.com/acme/widgets/pull/7",
        created_at: "2026-12-01T09:00:00Z",
        merged: false,
      },
    };

    const events = parseGithubWebhook(headers("pull_request"), body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "pr_opened", subject: "acme/widgets" });
  });

  it("maps a merged pull_request into a pr_merged event", () => {
    const body = {
      action: "closed",
      number: 7,
      repository: { full_name: "acme/widgets", default_branch: "main" },
      pull_request: {
        title: "Add feature",
        merged: true,
        merged_at: "2026-12-01T12:00:00Z",
      },
    };

    const events = parseGithubWebhook(headers("pull_request"), body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "pr_merged", subject: "acme/widgets" });
  });

  it("ignores a closed-but-not-merged pull_request", () => {
    const body = {
      action: "closed",
      repository: { full_name: "acme/widgets", default_branch: "main" },
      pull_request: { merged: false },
    };

    expect(parseGithubWebhook(headers("pull_request"), body)).toEqual([]);
  });

  it("returns an empty array for GitHub event types we don't care about", () => {
    const body = { action: "opened", repository: { full_name: "acme/widgets" } };

    expect(parseGithubWebhook(headers("issues"), body)).toEqual([]);
  });

  it("rejects a malformed payload with MalformedPayloadError", () => {
    expect(() => parseGithubWebhook(headers("push"), { ref: "refs/heads/main" })).toThrow(
      MalformedPayloadError
    );
  });

  it("rejects a request missing the delivery id header", () => {
    const h = new Headers({ "x-github-event": "push" });
    expect(() => parseGithubWebhook(h, {})).toThrow(MalformedPayloadError);
  });

  it("rejects unparseable event timestamps instead of storing data no rule can compare", () => {
    expect(() =>
      parseGithubWebhook(headers("workflow_run"), {
        repository: { full_name: "acme/widgets" },
        workflow_run: { conclusion: "failure", updated_at: "2026-12-13T15", name: "CI", id: 1 },
      })
    ).toThrow(/updated_at must be a valid ISO timestamp/);

    expect(() =>
      parseGithubWebhook(headers("push"), {
        ref: "refs/heads/main",
        repository: { full_name: "acme/widgets", default_branch: "main" },
        head_commit: { id: "abc", message: "m", timestamp: "not-a-time" },
      })
    ).toThrow(/head_commit.timestamp must be a valid ISO timestamp/);
  });
});
