import { Event, MalformedPayloadError } from "./events";
import { parseGithubWebhook } from "./adapters/github";
import { parseInfraWebhook } from "./adapters/infra";
import { Env } from "./incident-do";

export { IncidentDO } from "./incident-do";
export { EvaluationWorkflow } from "./workflow";

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new MalformedPayloadError("request body is not valid JSON");
  }
}

async function ingest(events: Event[], env: Env): Promise<Response> {
  let inserted = 0;
  let skipped = 0;

  for (const event of events) {
    const stub = env.INCIDENT_DO.get(env.INCIDENT_DO.idFromName(event.subject));
    const result = await stub.insertEvent(event);
    if (result.inserted) {
      inserted++;
      // create() only resolves once the instance is enqueued, not once it finishes running,
      // so awaiting it here doesn't hold up the webhook response on rule evaluation.
      await env.EVAL_WORKFLOW.create({ params: { subject: event.subject, eventId: result.id as number } });
    } else {
      skipped++;
    }
  }

  return Response.json({ ok: true, inserted, skipped });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        service: "infra-incident-evidence-agent",
        routes: {
          "POST /webhook/github": "GitHub webhook ingestion",
          "POST /webhook/infra": "k8s/Alertmanager-shaped synthetic webhook ingestion",
          "POST /incidents/resolve?subject=<name>": "resolve the open incident for a subject",
          "GET /chat?subject=<name>": "WebSocket upgrade for evidence-grounded chat",
        },
      });
    }

    if (url.pathname === "/chat") {
      const subject = url.searchParams.get("subject");
      if (!subject) {
        return new Response("missing subject query param", { status: 400 });
      }
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("expected websocket upgrade", { status: 426 });
      }
      const stub = env.INCIDENT_DO.get(env.INCIDENT_DO.idFromName(subject));
      return stub.fetch(request);
    }

    if (request.method !== "POST") {
      return new Response("not found", { status: 404 });
    }

    try {
      if (url.pathname === "/webhook/github") {
        const body = await parseJsonBody(request);
        const events = parseGithubWebhook(request.headers, body);
        return await ingest(events, env);
      }

      if (url.pathname === "/webhook/infra") {
        const body = await parseJsonBody(request);
        const events = parseInfraWebhook(body);
        return await ingest(events, env);
      }

      if (url.pathname === "/incidents/resolve") {
        const subject = url.searchParams.get("subject");
        if (!subject) {
          return Response.json({ ok: false, error: "missing subject query param" }, { status: 400 });
        }
        // Body is optional -- a bare resolve with no note is still valid.
        const rawBody = await request.text();
        let resolutionNote: string | undefined;
        if (rawBody.length > 0) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawBody);
          } catch {
            // Was an uncaught SyntaxError -> HTTP 500 (found by the e2e HTTP contract checks).
            throw new MalformedPayloadError("request body is not valid JSON");
          }
          if (typeof parsed === "object" && parsed !== null && typeof (parsed as { resolution_note?: unknown }).resolution_note === "string") {
            resolutionNote = (parsed as { resolution_note: string }).resolution_note;
          }
        }
        const stub = env.INCIDENT_DO.get(env.INCIDENT_DO.idFromName(subject));
        const open = await stub.getOpenIncident();
        if (!open) {
          return Response.json({ ok: false, error: "no open incident for subject" }, { status: 404 });
        }
        await stub.resolveIncident(open.id, resolutionNote);
        return Response.json({ ok: true, resolved_incident_id: open.id });
      }

      return new Response("not found", { status: 404 });
    } catch (err) {
      if (err instanceof MalformedPayloadError) {
        return Response.json({ ok: false, error: err.message }, { status: 400 });
      }
      throw err;
    }
  },
};
