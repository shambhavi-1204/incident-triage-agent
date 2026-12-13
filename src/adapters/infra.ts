import { Event, EventType, MalformedPayloadError } from "../events";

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

const K8S_EVENT_TO_TYPE: Record<string, EventType> = {
  CrashLoopBackOff: "pod_crashloop",
  RolloutFailed: "rollout_failed",
};

// alertname -> our EventType; alerts with unrecognized names are dropped, not rejected
const ALERTNAME_TO_TYPE: Record<string, EventType> = {
  HighErrorRate: "error_rate_spike",
  HighLatency: "latency_spike",
};

/**
 * Parses an infra webhook body -- either our synthetic k8s-shaped payload or
 * an Alertmanager-shaped payload -- into zero or more normalized Events.
 * Discriminated on the top-level `source` field. Pure function for testability.
 */
export function parseInfraWebhook(rawBody: unknown): Event[] {
  const body = asObject(rawBody, "body");
  const source = body.source;

  if (source === "k8s") return parseK8s(body);
  if (source === "alertmanager") return parseAlertmanager(body);

  throw new MalformedPayloadError('body.source must be "k8s" or "alertmanager"');
}

function parseK8s(body: Json): Event[] {
  const service = requireString(body, "service", "body");
  const dedupeKey = requireString(body, "dedupe_key", "body");
  const eventName = requireString(body, "event", "body");
  const occurredAt = requireTimestamp(body, "occurred_at", "body");

  const type = K8S_EVENT_TO_TYPE[eventName];
  if (!type) {
    throw new MalformedPayloadError(`unrecognized k8s event "${eventName}"`);
  }

  return [
    {
      type,
      subject: service,
      source: "k8s",
      dedupe_key: dedupeKey,
      payload: { event: eventName, ...body },
      occurred_at: occurredAt,
    },
  ];
}

interface AlertmanagerAlert {
  status?: string;
  labels: Json;
  annotations: Json;
  startsAt: string;
  fingerprint: string;
}

function parseAlertmanager(body: Json): Event[] {
  const rawAlerts = body.alerts;
  if (!Array.isArray(rawAlerts)) {
    throw new MalformedPayloadError("body.alerts must be an array");
  }

  const events: Event[] = [];

  for (const rawAlert of rawAlerts) {
    const alert = asObject(rawAlert, "body.alerts[]") as unknown as AlertmanagerAlert;
    const labels = asObject(alert.labels, "body.alerts[].labels");
    const alertname = requireString(labels, "alertname", "body.alerts[].labels");

    const type = ALERTNAME_TO_TYPE[alertname];
    if (!type) continue; // alert we don't correlate on -- not an error, just not ours

    const service = requireString(labels, "service", "body.alerts[].labels");
    const fingerprint = requireString(
      alert as unknown as Json,
      "fingerprint",
      "body.alerts[]"
    );
    const startsAt = requireTimestamp(alert as unknown as Json, "startsAt", "body.alerts[]");

    events.push({
      type,
      subject: service,
      source: "alertmanager",
      dedupe_key: fingerprint,
      payload: {
        alertname,
        status: alert.status,
        labels,
        annotations: alert.annotations ?? {},
      },
      occurred_at: startsAt,
    });
  }

  return events;
}
