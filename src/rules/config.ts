import { Rule, burst, coOccurrence } from "./primitives";

// Field paths pulled from each event's payload into the rule's deterministic message --
// see payloadDetail() in primitives.ts. Deploy events carry either push's or deployment_status's
// shape depending on source; listing fields from both is safe since missing ones are filtered out.
const DEPLOY_DETAIL_FIELDS = [
  "head_commit_message",
  "head_commit_id",
  "head_commit_files_changed",
  "sha",
  "description",
  "creator_login",
];
const BUILD_FAILURE_DETAIL_FIELDS = ["workflow_name", "html_url"];
const K8S_DETAIL_FIELDS = ["reason"];
const ALERT_DETAIL_FIELDS = ["annotations.description", "annotations.summary"];

export const RULES: Rule[] = [
  coOccurrence({
    id: "cooccurrence:deploy->build_failure",
    triggerType: "deploy",
    followType: "build_failure",
    windowMinutes: 10,
    severity: "high",
    triggerDetailFields: DEPLOY_DETAIL_FIELDS,
    followDetailFields: BUILD_FAILURE_DETAIL_FIELDS,
  }),
  coOccurrence({
    id: "cooccurrence:deploy->pod_crashloop",
    triggerType: "deploy",
    followType: "pod_crashloop",
    windowMinutes: 10,
    severity: "high",
    triggerDetailFields: DEPLOY_DETAIL_FIELDS,
    followDetailFields: K8S_DETAIL_FIELDS,
  }),
  burst({
    id: "burst:error_rate_spike",
    eventType: "error_rate_spike",
    minCount: 3,
    windowMinutes: 15,
    severity: "medium",
    detailFields: ALERT_DETAIL_FIELDS,
  }),
];
