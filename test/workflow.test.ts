import { env, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { Event } from "../src/events";
import { Env } from "../src/incident-do";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    type: "deploy",
    subject: "acme/widgets",
    source: "github",
    dedupe_key: "dedupe-1",
    payload: { foo: "bar" },
    occurred_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function stub(subject: string) {
  return env.INCIDENT_DO.get(env.INCIDENT_DO.idFromName(subject));
}

async function runWorkflow(subject: string, eventId: number): Promise<void> {
  const instanceId = crypto.randomUUID();
  const instance = await introspectWorkflowInstance(env.EVAL_WORKFLOW, instanceId);
  try {
    await env.EVAL_WORKFLOW.create({ id: instanceId, params: { subject, eventId } });
    await instance.waitForStatus("complete");
  } finally {
    await instance.dispose();
  }
}

describe("EvaluationWorkflow", () => {
  it("persists a finding and opens an incident when the timeline matches a rule", async () => {
    const subject = "acme/workflow-match";
    const s = stub(subject);
    const now = Date.now();

    const deploy = await s.insertEvent(
      makeEvent({ dedupe_key: "wf-deploy", subject, occurred_at: new Date(now - 5 * 60_000).toISOString() })
    );
    const failure = await s.insertEvent(
      makeEvent({
        type: "build_failure",
        dedupe_key: "wf-failure",
        subject,
        occurred_at: new Date(now - 1 * 60_000).toISOString(),
      })
    );
    expect(deploy.inserted).toBe(true);
    expect(failure.inserted).toBe(true);

    await runWorkflow(subject, failure.id as number);

    const openIncident = await s.getOpenIncident();
    expect(openIncident).not.toBeNull();
    expect(openIncident?.subject).toBe(subject);

    const findings = await s.getFindingsForIncident(openIncident!.id);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule_id).toBe("cooccurrence:deploy->build_failure");
  });

  it("produces zero findings and no incident for an event that matches no rule", async () => {
    const subject = "acme/workflow-no-match";
    const s = stub(subject);

    const pr = await s.insertEvent(
      makeEvent({ type: "pr_opened", dedupe_key: "wf-pr", subject, occurred_at: new Date().toISOString() })
    );
    expect(pr.inserted).toBe(true);

    await runWorkflow(subject, pr.id as number);

    const openIncident = await s.getOpenIncident();
    expect(openIncident).toBeNull();
  });

  it("running the workflow twice over overlapping evidence does not duplicate findings", async () => {
    const subject = "acme/workflow-idempotent";
    const s = stub(subject);
    const now = Date.now();

    const deploy = await s.insertEvent(
      makeEvent({ dedupe_key: "wf2-deploy", subject, occurred_at: new Date(now - 5 * 60_000).toISOString() })
    );
    const failure = await s.insertEvent(
      makeEvent({
        type: "build_failure",
        dedupe_key: "wf2-failure",
        subject,
        occurred_at: new Date(now - 1 * 60_000).toISOString(),
      })
    );
    expect(deploy.inserted).toBe(true);
    expect(failure.inserted).toBe(true);

    await runWorkflow(subject, failure.id as number);
    await runWorkflow(subject, failure.id as number);

    const openIncident = await s.getOpenIncident();
    expect(openIncident).not.toBeNull();

    const findings = await s.getFindingsForIncident(openIncident!.id);
    expect(findings).toHaveLength(1);
  });
});
