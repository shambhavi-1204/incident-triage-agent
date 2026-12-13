// Worker origin for the WebSocket connection. Points at the live deployment by default;
// change to "ws://localhost:8787" for local `wrangler dev` testing instead.
const WORKER_ORIGIN = "wss://infra-incident-evidence-agent.sham1204.workers.dev";

const subjectInput = document.getElementById("subject");
const connectButton = document.getElementById("connect");
const questionInput = document.getElementById("question");
const sendButton = document.getElementById("send");
const log = document.getElementById("log");
const status = document.getElementById("status");

let socket = null;

function appendMessage(text, kind) {
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  el.textContent = text;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
}

function setConnected(connected) {
  questionInput.disabled = !connected;
  sendButton.disabled = !connected;
  subjectInput.disabled = connected;
  connectButton.textContent = connected ? "disconnect" : "connect";
}

function connect() {
  const subject = subjectInput.value.trim();
  if (!subject) {
    appendMessage("enter a subject first", "error");
    return;
  }

  const url = `${WORKER_ORIGIN}/chat?subject=${encodeURIComponent(subject)}`;
  socket = new WebSocket(url);

  status.textContent = `connecting to ${url}...`;

  socket.addEventListener("open", () => {
    status.textContent = `connected (subject: ${subject})`;
    appendMessage(`connected to ${subject}`, "system");
    setConnected(true);
  });

  socket.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : "(binary message)";
    appendMessage(text, text.startsWith("error:") ? "error" : "agent");
  });

  socket.addEventListener("close", () => {
    status.textContent = "disconnected";
    appendMessage("disconnected", "system");
    setConnected(false);
    socket = null;
  });

  socket.addEventListener("error", () => {
    appendMessage("websocket error -- check the console and that the Worker is running", "error");
  });
}

function disconnect() {
  socket?.close(1000, "user disconnected");
}

function sendQuestion() {
  const question = questionInput.value.trim();
  if (!question || !socket || socket.readyState !== WebSocket.OPEN) return;

  appendMessage(question, "user");
  socket.send(question);
  questionInput.value = "";
}

connectButton.addEventListener("click", () => {
  if (socket) {
    disconnect();
  } else {
    connect();
  }
});

sendButton.addEventListener("click", sendQuestion);
questionInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") sendQuestion();
});

setConnected(false);
