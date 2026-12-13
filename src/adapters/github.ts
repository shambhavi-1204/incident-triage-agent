import { Event, MalformedPayloadError } from "../events";

type Json = Record<string, unknown>;

function asObject(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MalformedPayloadError(`${what} must be a JSON object`);
  }
  return value as Json;
}

function requireString(obj: Json, key: string, what: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v.length === 0) {
    throw new MalformedPayloadError(`${what}.${key} must be a non-empty string`);
  }
  return v;
}

// Every occurred_at feeds time-window comparisons in the rule engine. An unparseable value
// (e.g. "2026-12-13T15") would be stored fine and then make every comparison NaN, so its rules
// never fire, with no error anywhere. Reject at the door instead.
function requireTimestamp(obj: Json, key: string, what: string): string {
  const v = requireString(obj, key, what);
  if (Number.isNaN(Date.parse(v))) {
    throw new MalformedPayloadError(`${what}.${key} must be a valid ISO timestamp`);
  }
  return v;
}

/**
 * Parses a GitHub webhook delivery into zero or more normalized Events.
 * Pure function of (headers, body) so it's testable without a real Worker/Request.
 *
 * GitHub event types we don't care about (e.g. "issues") yield [] — only
 * genuinely malformed deliveries throw MalformedPayloadError (-> HTTP 400).
 */
export function parseGithubWebhook(headers: Headers, rawBody: unknown): Event[] {
  const githubEvent = headers.get("x-github-event");
  const deliveryId = headers.get("x-github-delivery");

  if (!githubEvent) {
    throw new MalformedPayloadError("missing X-GitHub-Event header");
  }
  if (!deliveryId) {
    throw new MalformedPayloadError("missing X-GitHub-Delivery header");
  }

  const body = asObject(rawBody, "body");

  switch (githubEvent) {
    case "push":
      return parsePush(body, deliveryId);
    case "workflow_run":
      return parseWorkflowRun(body, deliveryId);
    case "deployment_status":
      return parseDeploymentStatus(body, deliveryId);
    case "pull_request":
      return parsePullRequest(body, deliveryId);
    default:
      return [];
  }
}

function repoFullName(body: Json): string {
  const repository = asObject(body.repository, "body.repository");
  return requireString(repository, "full_name", "body.repository");
}

function parsePush(body: Json, deliveryId: string): Event[] {
  const repository = asObject(body.repository, "body.repository");
  const defaultBranch = requireString(repository, "default_branch", "body.repository");
  const ref = requireString(body, "ref", "body");

  // only pushes to the repo's default branch count as a deploy-worthy event
  if (ref !== `refs/heads/${defaultBranch}`) return [];

  // head_commit is absent on branch deletions etc. -- nothing deploy-worthy happened
  const headCommit = body.head_commit;
  if (typeof headCommit !== "object" || headCommit === null) return [];
  const commit = headCommit as Json;
  if (typeof commit.timestamp !== "string") return [];
  const timestamp = requireTimestamp(commit, "timestamp", "body.head_commit");

  const filesChanged = [
    ...(Array.isArray(commit.added) ? commit.added : []),
    ...(Array.isArray(commit.modified) ? commit.modified : []),
    ...(Array.isArray(commit.removed) ? commit.removed : []),
  ];

  return [
    {
      type: "deploy",
      subject: repoFullName(body),
      source: "github",
      dedupe_key: deliveryId,
      payload: {
        ref,
        before: body.before,
        after: body.after,
        pusher: body.pusher,
        head_commit_id: commit.id,
        head_commit_message: commit.message,
        head_commit_files_changed: filesChanged.length > 0 ? filesChanged : undefined,
      },
      occurred_at: timestamp,
    },
  ];
}

function parseWorkflowRun(body: Json, deliveryId: string): Event[] {
  const workflowRun = asObject(body.workflow_run, "body.workflow_run");
  if (workflowRun.conclusion !== "failure") return [];

  const updatedAt = requireTimestamp(workflowRun, "updated_at", "body.workflow_run");

  return [
    {
      type: "build_failure",
      subject: repoFullName(body),
      source: "github",
      dedupe_key: deliveryId,
      payload: {
        workflow_name: workflowRun.name,
        run_id: workflowRun.id,
        html_url: workflowRun.html_url,
        conclusion: workflowRun.conclusion,
      },
      occurred_at: updatedAt,
    },
  ];
}

function parseDeploymentStatus(body: Json, deliveryId: string): Event[] {
  const deploymentStatus = asObject(body.deployment_status, "body.deployment_status");
  if (deploymentStatus.state !== "success") return [];

  const createdAt = requireTimestamp(deploymentStatus, "created_at", "body.deployment_status");

  // `deployment` (sha/description/creator) is a sibling of `deployment_status` on the real
  // webhook payload, not always present on hand-built test payloads -- optional, not required.
  const deployment = typeof body.deployment === "object" && body.deployment !== null ? (body.deployment as Json) : {};

  return [
    {
      type: "deploy",
      subject: repoFullName(body),
      source: "github",
      dedupe_key: deliveryId,
      payload: {
        environment: deploymentStatus.environment,
        state: deploymentStatus.state,
        sha: deployment.sha,
        description: deployment.description,
        creator_login: typeof deployment.creator === "object" && deployment.creator !== null
          ? (deployment.creator as Json).login
          : undefined,
      },
      occurred_at: createdAt,
    },
  ];
}

function parsePullRequest(body: Json, deliveryId: string): Event[] {
  const action = body.action;
  const pr = asObject(body.pull_request, "body.pull_request");

  if (action === "opened") {
    const createdAt = requireTimestamp(pr, "created_at", "body.pull_request");
    return [
      {
        type: "pr_opened",
        subject: repoFullName(body),
        source: "github",
        dedupe_key: deliveryId,
        payload: { number: body.number, title: pr.title, url: pr.html_url },
        occurred_at: createdAt,
      },
    ];
  }

  if (action === "closed" && pr.merged === true) {
    const mergedAt = requireTimestamp(pr, "merged_at", "body.pull_request");
    return [
      {
        type: "pr_merged",
        subject: repoFullName(body),
        source: "github",
        dedupe_key: deliveryId,
        payload: { number: body.number, title: pr.title, url: pr.html_url },
        occurred_at: mergedAt,
      },
    ];
  }

  return [];
}
