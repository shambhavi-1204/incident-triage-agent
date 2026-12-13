// Static, declarative runbook steps keyed by rule_id -- same spirit as config.ts's RULES and
// detail-field lists: domain knowledge belongs in config/data, not hardcoded into the LLM
// prompt. This gives the narration/chat layer a *grounded* answer for "what should I check
// first" instead of letting the model invent plausible-sounding steps from nothing.
export const RUNBOOKS: Record<string, string[]> = {
  "cooccurrence:deploy->build_failure": [
    "Open the CI run link in the finding and read the actual failure output.",
    "Diff the deploy commit against the last known-good deploy for this service.",
    "If the failure is isolated to this commit, revert or roll forward with a fix.",
  ],
  "cooccurrence:deploy->pod_crashloop": [
    "Check recent pod events/logs for the crashing pod (e.g. `kubectl describe pod`, `kubectl logs --previous`).",
    "Compare resource requests/limits against actual usage after the deploy -- OOMKills are a common cause.",
    "If the crash loop started immediately after the deploy, roll back to the previous image first and investigate after.",
  ],
  "burst:error_rate_spike": [
    "Check error logs/traces for the specific endpoint or component named in the alert during the spike window.",
    "Check whether the spike correlates with a recent deploy or config change for this service.",
    "Check downstream dependencies (DB, cache, third-party APIs) for correlated latency/errors in the same window.",
  ],
};
