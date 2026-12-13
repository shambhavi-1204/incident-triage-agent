#!/usr/bin/env node
// Ask one question over the /chat WebSocket and print the answer.
// Usage: node demo/chat-ask.mjs <subject> "<question>"
// Env:   WS_URL (default: the live deployment), TIMEOUT_MS (default 45000)
// Requires Node 22+ (global WebSocket).

const [subject, question] = process.argv.slice(2);
if (!subject || !question) {
  console.error('usage: node demo/chat-ask.mjs <subject> "<question>"');
  process.exit(2);
}

const base = process.env.WS_URL ?? "wss://infra-incident-evidence-agent.sham1204.workers.dev";
const timeoutMs = Number(process.env.TIMEOUT_MS ?? 45000);
const ws = new WebSocket(`${base}/chat?subject=${encodeURIComponent(subject)}`);

const timer = setTimeout(() => {
  console.error(`[timeout] no answer within ${timeoutMs}ms`);
  ws.close();
  process.exit(1);
}, timeoutMs);

ws.addEventListener("open", () => ws.send(question));
ws.addEventListener("message", (event) => {
  clearTimeout(timer);
  const text = String(event.data);
  console.log(text);
  ws.close();
  process.exit(text.startsWith("error:") ? 1 : 0);
});
ws.addEventListener("error", () => {
  clearTimeout(timer);
  console.error("[error] websocket connection failed");
  process.exit(1);
});
