export type EventType =
  | "deploy"
  | "build_failure"
  | "pr_opened"
  | "pr_merged"
  | "pod_crashloop"
  | "rollout_failed"
  | "error_rate_spike"
  | "latency_spike";

export type EventSource = "github" | "k8s" | "alertmanager";

export interface Event {
  /** DO-assigned row id; absent on events not yet persisted (e.g. fresh from an adapter) */
  id?: number;
  type: EventType;
  /** repo full_name for GitHub events, service label for k8s/alert events */
  subject: string;
  source: EventSource;
  /** idempotency key: GitHub delivery id, Alertmanager fingerprint, or caller-supplied for synthetic k8s events */
  dedupe_key: string;
  payload: Record<string, unknown>;
  /** ISO timestamp from the source event itself, not receipt time */
  occurred_at: string;
}

const EVENT_TYPES: readonly EventType[] = [
  "deploy",
  "build_failure",
  "pr_opened",
  "pr_merged",
  "pod_crashloop",
  "rollout_failed",
  "error_rate_spike",
  "latency_spike",
];

const EVENT_SOURCES: readonly EventSource[] = ["github", "k8s", "alertmanager"];

export function isEvent(value: unknown): value is Event {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;

  return (
    typeof v.type === "string" &&
    (EVENT_TYPES as readonly string[]).includes(v.type) &&
    typeof v.subject === "string" &&
    v.subject.length > 0 &&
    typeof v.source === "string" &&
    (EVENT_SOURCES as readonly string[]).includes(v.source) &&
    typeof v.dedupe_key === "string" &&
    v.dedupe_key.length > 0 &&
    typeof v.payload === "object" &&
    v.payload !== null &&
    typeof v.occurred_at === "string" &&
    !Number.isNaN(Date.parse(v.occurred_at))
  );
}

export class MalformedPayloadError extends Error {}
