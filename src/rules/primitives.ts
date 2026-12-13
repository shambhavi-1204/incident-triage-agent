import { Event, EventType } from "../events";

export type Severity = "low" | "medium" | "high";

export interface Finding {
  rule_id: string;
  severity: Severity;
  evidence_event_ids: number[];
  message: string;
}

export interface Rule {
  id: string;
  evaluate(timeline: Event[]): Finding[];
}

function byOccurredAtAsc(timeline: Event[]): Event[] {
  return [...timeline].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
}

// Timeline events come from IncidentDO.getTimeline(), which only ever returns persisted
// (and therefore id-assigned) events, so this is safe despite Event.id being optional.
function requireId(event: Event): number {
  if (event.id === undefined) {
    throw new Error(`event of type "${event.type}" is missing an id (not yet persisted?)`);
  }
  return event.id;
}

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object") return (acc as Record<string, unknown>)[key];
    return undefined;
  }, obj);
}

// Pulls a curated set of already-known, already-validated fields out of an event's payload
// (e.g. "head_commit_message", "annotations.description") and appends them to a Finding's
// message. This is still fully deterministic and rule-authored -- the field *paths* come from
// config.ts (domain-specific), never hardcoded here -- it just lets a message carry the real
// facts (which commit, what the alert actually says) instead of only type/id/timestamp, so the
// narration/chat layer has something to answer "which change broke it" / "what's the error" with.
//
// These values are third-party text (anyone who can push a commit writes head_commit_message),
// and they end up inside LLM prompts. Collapsing whitespace stops a value from faking new
// prompt lines/sections; the length cap bounds how much of the prompt a single field can own.
// The prompt-side defenses live in incident-do.ts (UNTRUSTED_DATA_RULE + data delimiters).
export const MAX_DETAIL_CHARS = 300;

export function sanitizeDetail(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > MAX_DETAIL_CHARS ? `${flat.slice(0, MAX_DETAIL_CHARS)}…[truncated]` : flat;
}

function payloadDetail(event: Event, paths?: string[]): string {
  if (!paths || paths.length === 0) return "";
  const parts = paths
    .map((p): [string, unknown] => [p, getPath(event.payload, p)])
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([p, v]) => `${p}=${sanitizeDetail(typeof v === "string" ? v : JSON.stringify(v))}`);
  return parts.length > 0 ? `; ${parts.join(", ")}` : "";
}

export interface CoOccurrenceConfig {
  id: string;
  triggerType: EventType;
  followType: EventType;
  windowMinutes: number;
  severity: Severity;
  // Payload field paths (dot-notation for nested fields, e.g. "annotations.description")
  // to surface in the message, when present on the respective event's payload.
  triggerDetailFields?: string[];
  followDetailFields?: string[];
}

export function coOccurrence(config: CoOccurrenceConfig): Rule {
  return {
    id: config.id,
    evaluate(timeline: Event[]): Finding[] {
      const sorted = byOccurredAtAsc(timeline);
      const triggers = sorted.filter((e) => e.type === config.triggerType);
      const follows = sorted.filter((e) => e.type === config.followType);
      const findings: Finding[] = [];

      for (const trigger of triggers) {
        const triggerTime = Date.parse(trigger.occurred_at);

        for (const follow of follows) {
          const minutesBetween = (Date.parse(follow.occurred_at) - triggerTime) / 60_000;
          if (minutesBetween < 0 || minutesBetween > config.windowMinutes) continue;

          findings.push({
            rule_id: config.id,
            severity: config.severity,
            evidence_event_ids: [requireId(trigger), requireId(follow)],
            message: `${trigger.type} (event ${requireId(trigger)}) at ${trigger.occurred_at} followed by ${follow.type} (event ${requireId(follow)}) at ${follow.occurred_at}, ${Math.round(minutesBetween)}min later${payloadDetail(trigger, config.triggerDetailFields)}${payloadDetail(follow, config.followDetailFields)}`,
          });
        }
      }

      return findings;
    },
  };
}

export interface BurstConfig {
  id: string;
  eventType: EventType;
  minCount: number;
  windowMinutes: number;
  severity: Severity;
  detailFields?: string[];
}

export function burst(config: BurstConfig): Rule {
  return {
    id: config.id,
    evaluate(timeline: Event[]): Finding[] {
      const matching = byOccurredAtAsc(timeline.filter((e) => e.type === config.eventType));
      const windowMs = config.windowMinutes * 60_000;
      const findings: Finding[] = [];

      // Two-pointer scan: for each right edge `hi`, advance `lo` so [lo, hi] is the widest
      // suffix ending at hi that still fits in windowMinutes. `lo` is monotonic non-decreasing
      // as hi grows (timeline is sorted), so this is a single O(n) pass.
      //
      // A qualifying index (count >= minCount) marks "a burst is active here". Rather than
      // emitting one Finding per qualifying index -- which would flood a single real burst
      // with heavily overlapping near-duplicate findings, one per sliding position -- we merge
      // every contiguous run of qualifying indices into a single Finding, spanning from the
      // smallest `lo` seen in the run (the earliest event implicated by any sub-window) to the
      // run's last `hi`. That's one Finding per maximal qualifying window, which is the
      // simplest thing that avoids both under- and over-reporting at this scale.
      let lo = 0;
      let clusterStart = -1;
      let clusterEnd = -1;

      const flush = () => {
        if (clusterStart === -1) return;
        const windowEvents = matching.slice(clusterStart, clusterEnd + 1);
        const first = windowEvents[0];
        const details = windowEvents
          .map((e) => {
            const detail = payloadDetail(e, config.detailFields);
            return detail.length > 0 ? `event ${requireId(e)}${detail}` : "";
          })
          .filter((d) => d.length > 0);
        findings.push({
          rule_id: config.id,
          severity: config.severity,
          evidence_event_ids: windowEvents.map(requireId),
          message: `${windowEvents.length} ${config.eventType} events within ${config.windowMinutes}min starting ${first?.occurred_at}${details.length > 0 ? `; ${details.join("; ")}` : ""}`,
        });
        clusterStart = -1;
      };

      for (let hi = 0; hi < matching.length; hi++) {
        const hiEvent = matching[hi];
        if (!hiEvent) continue;
        while (lo < hi) {
          const loEvent = matching[lo];
          if (!loEvent || Date.parse(hiEvent.occurred_at) - Date.parse(loEvent.occurred_at) <= windowMs) break;
          lo++;
        }

        const count = hi - lo + 1;
        if (count >= config.minCount) {
          if (clusterStart === -1) clusterStart = lo;
          clusterEnd = hi;
        } else {
          flush();
        }
      }
      flush();

      return findings;
    },
  };
}

export interface SequenceViolationConfig {
  id: string;
  eventType: EventType;
  requiredPriorType: EventType;
  severity: Severity;
  detailFields?: string[];
}

export function sequenceViolation(config: SequenceViolationConfig): Rule {
  return {
    id: config.id,
    evaluate(timeline: Event[]): Finding[] {
      const sorted = byOccurredAtAsc(timeline);
      const findings: Finding[] = [];
      let seenPrior = false;

      for (const event of sorted) {
        if (event.type === config.requiredPriorType) {
          seenPrior = true;
          continue;
        }
        if (event.type === config.eventType && !seenPrior) {
          findings.push({
            rule_id: config.id,
            severity: config.severity,
            evidence_event_ids: [requireId(event)],
            message: `${event.type} (event ${requireId(event)}) occurred with no prior ${config.requiredPriorType} in the lookback window${payloadDetail(event, config.detailFields)}`,
          });
        }
      }

      return findings;
    },
  };
}
