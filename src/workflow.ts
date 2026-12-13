import { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { Env } from "./incident-do";
import { Finding, RULES } from "./rules";

export interface EvaluationWorkflowParams {
  subject: string;
  eventId: number;
}

export class EvaluationWorkflow extends WorkflowEntrypoint<Env, EvaluationWorkflowParams> {
  async run(event: WorkflowEvent<EvaluationWorkflowParams>, step: WorkflowStep): Promise<void> {
    const stub = this.env.INCIDENT_DO.get(this.env.INCIDENT_DO.idFromName(event.payload.subject));

    const findings = await step.do("evaluate", async () => {
      const timeline = await stub.getTimeline(24);
      const results: Finding[] = [];
      for (const rule of RULES) {
        results.push(...rule.evaluate(timeline));
      }
      return results;
    });

    await step.do("persist", async () => {
      for (const finding of findings) {
        await stub.upsertFinding({
          rule_id: finding.rule_id,
          severity: finding.severity,
          evidence_event_ids: finding.evidence_event_ids,
          message: finding.message,
        });
      }
    });

    await step.do("scheduleNarration", async () => {
      if (findings.length > 0) {
        await stub.scheduleNarrationRefresh();
      }
    });
  }
}
