import { describe, expect, it } from "vitest";
import { parseInfraWebhook } from "../src/adapters/infra";
import { MalformedPayloadError } from "../src/events";

describe("parseInfraWebhook", () => {
  it("maps a k8s-shaped CrashLoopBackOff payload into a pod_crashloop event", () => {
    const body = {
      source: "k8s",
      service: "acme/widgets",
      dedupe_key: "k8s-event-1",
      event: "CrashLoopBackOff",
      occurred_at: "2026-12-01T10:00:00Z",
    };

    const events = parseInfraWebhook(body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "pod_crashloop",
      subject: "acme/widgets",
      source: "k8s",
      dedupe_key: "k8s-event-1",
      occurred_at: "2026-12-01T10:00:00Z",
    });
  });

  it("maps a k8s-shaped RolloutFailed payload into a rollout_failed event", () => {
    const body = {
      source: "k8s",
      service: "acme/widgets",
      dedupe_key: "k8s-event-2",
      event: "RolloutFailed",
      occurred_at: "2026-12-01T10:05:00Z",
    };

    const events = parseInfraWebhook(body);

    expect(events[0]).toMatchObject({ type: "rollout_failed" });
  });

  it("maps an Alertmanager HighErrorRate alert into an error_rate_spike event", () => {
    const body = {
      source: "alertmanager",
      groupKey: '{}:{alertname="HighErrorRate"}',
      status: "firing",
      alerts: [
        {
          status: "firing",
          labels: { alertname: "HighErrorRate", service: "acme/widgets" },
          annotations: { summary: "Error rate above threshold" },
          startsAt: "2026-12-01T10:10:00Z",
          fingerprint: "abc123",
        },
      ],
    };

    const events = parseInfraWebhook(body);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error_rate_spike",
      subject: "acme/widgets",
      source: "alertmanager",
      dedupe_key: "abc123",
      occurred_at: "2026-12-01T10:10:00Z",
    });
  });

  it("maps an Alertmanager HighLatency alert into a latency_spike event", () => {
    const body = {
      source: "alertmanager",
      alerts: [
        {
          labels: { alertname: "HighLatency", service: "acme/widgets" },
          annotations: {},
          startsAt: "2026-12-01T10:15:00Z",
          fingerprint: "def456",
        },
      ],
    };

    const events = parseInfraWebhook(body);

    expect(events[0]).toMatchObject({ type: "latency_spike" });
  });

  it("drops alerts with an alertname we don't correlate on", () => {
    const body = {
      source: "alertmanager",
      alerts: [
        {
          labels: { alertname: "DiskAlmostFull", service: "acme/widgets" },
          annotations: {},
          startsAt: "2026-12-01T10:15:00Z",
          fingerprint: "ghi789",
        },
      ],
    };

    expect(parseInfraWebhook(body)).toEqual([]);
  });

  it("rejects a payload with an unrecognized source", () => {
    expect(() => parseInfraWebhook({ source: "nagios" })).toThrow(MalformedPayloadError);
  });

  it("rejects a malformed k8s payload missing required fields", () => {
    expect(() => parseInfraWebhook({ source: "k8s", service: "acme/widgets" })).toThrow(
      MalformedPayloadError
    );
  });

  it("rejects a malformed alertmanager payload with a non-array alerts field", () => {
    expect(() => parseInfraWebhook({ source: "alertmanager", alerts: "nope" })).toThrow(
      MalformedPayloadError
    );
  });

  // Regression: a demo script produced startsAt="2026-12-13T15" (cut at the hour). It was
  // accepted, stored, and made every burst-window comparison NaN, so the rule silently never fired.
  it("rejects an alert whose startsAt isn't a parseable timestamp", () => {
    const body = {
      source: "alertmanager",
      alerts: [
        {
          status: "firing",
          fingerprint: "fp-1",
          labels: { alertname: "HighErrorRate", service: "acme/widgets" },
          annotations: {},
          startsAt: "2026-12-13T15",
        },
      ],
    };
    expect(() => parseInfraWebhook(body)).toThrow(/startsAt must be a valid ISO timestamp/);
  });
});
