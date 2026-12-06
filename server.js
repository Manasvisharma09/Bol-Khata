import "dotenv/config";
import express from "express";
import { GoogleGenAI, Behavior, Modality, Type } from "@google/genai";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  cancel_pending,
  confirm_entry,
  decideApproval,
  find_customer,
  getState,
  propose_entry,
  undo_last,
} from "./store.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { isAuthorizedOwner } from "./security.js";
import { classifyLiveDiagnostic, sanitizeLogText } from "./live-logging.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const server = createServer(app);
const websocketServer = new WebSocketServer({ noServer: true });

function logLiveDiagnostic(event, details = {}) {
  const secrets = [process.env.GEMINI_API_KEY, process.env.OWNER_APPROVAL_TOKEN];
  const rawDetails = Object.values(details).filter((value) => typeof value === "string").join(" ");
  const classifications = classifyLiveDiagnostic(rawDetails);
  const configuredTimeoutSeconds = Number(process.env.CLOUD_RUN_REQUEST_TIMEOUT_SECONDS);
  const durationSuggestsTimeout = Number.isFinite(configuredTimeoutSeconds) &&
    configuredTimeoutSeconds > 0 &&
    typeof details.session_duration_ms === "number" &&
    details.session_duration_ms >= configuredTimeoutSeconds * 1000 - 1000;
  const record = {
    severity: event.endsWith("_error") ? "ERROR" : "WARNING",
    event,
    ...classifications,
    timeout_suspected: classifications.timeout || durationSuggestsTimeout,
  };

  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined && value !== null) {
      record[key] = typeof value === "number" || typeof value === "boolean"
        ? value
        : sanitizeLogText(value, secrets);
    }
  }

  const output = JSON.stringify(record);
  if (record.severity === "ERROR") console.error(output);
  else console.warn(output);
}

const tools = {
  find_customer,
  propose_entry,
  confirm_entry,
  cancel_pending,
  undo_last,
  decideApproval,
};

const functionDeclarations = [
  {
    name: "find_customer",
    description: "Find all customers matching a spoken name. Call before proposing a new entry.",
    parameters: {
      type: Type.OBJECT,
      properties: { name: { type: Type.STRING, description: "Customer name as heard." } },
      required: ["name"],
    },
    behavior: Behavior.BLOCKING,
  },
  {
    name: "propose_entry",
    description: "Create or replace a pending proposal. This never commits an entry.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        customer_id: { type: Type.STRING },
        entry_type: { type: Type.STRING, enum: ["udhaar", "payment"] },
        item: {
          type: Type.STRING,
          enum: ["cheeni", "atta", "chai_patti", "tel"],
          description: "Use only canonical IDs: cheeni (चीनी/chini/sugar), atta (आटा/aata/flour), chai_patti (चाय पत्ती/chai patti/tea leaves), or tel (तेल/oil). Translate aliases to the canonical ID; clarify unknown or ambiguous items.",
        },
        quantity: { type: Type.NUMBER, description: "Quantity for udhaar." },
        amount: { type: Type.NUMBER, description: "Payment amount only; udhaar price is inventory-derived." },
      },
      required: ["customer_id", "entry_type"],
    },
    behavior: Behavior.BLOCKING,
  },
  {
    name: "confirm_entry",
    description: "Commit a pending proposal only after the user explicitly says yes to its read-back.",
    parameters: {
      type: Type.OBJECT,
      properties: { pending_id: { type: Type.STRING } },
      required: ["pending_id"],
    },
    behavior: Behavior.BLOCKING,
  },
  {
    name: "cancel_pending",
    description: "Cancel an unconfirmed pending proposal.",
    parameters: {
      type: Type.OBJECT,
      properties: { pending_id: { type: Type.STRING } },
      required: ["pending_id"],
    },
    behavior: Behavior.BLOCKING,
  },
  {
    name: "undo_last",
    description: "Undo the latest committed entry within its five-minute undo window.",
    parameters: { type: Type.OBJECT, properties: {} },
    behavior: Behavior.BLOCKING,
  },
  {
    name: "decideApproval",
    description: "Owner-only decision for a pending over-limit approval. The server accepts decisions only from the Owner Approvals panel.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        approval_id: { type: Type.STRING },
        approve: { type: Type.BOOLEAN },
      },
      required: ["approval_id", "approve"],
    },
    behavior: Behavior.BLOCKING,
  },
];

app.use(express.static(fileURLToPath(new URL("./public/", import.meta.url))));
app.get("/health", (_request, response) => {
  response.json({ status: "ok" });
});

server.on("upgrade", (request, socket, head) => {
  const pathname = new URL(request.url, `http://${request.headers.host}`).pathname;
  if (pathname !== "/live") {
    socket.destroy();
    return;
  }
  websocketServer.handleUpgrade(request, socket, head, (websocket) => {
    websocketServer.emit("connection", websocket, request);
  });
});

function sendJson(socket, value) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function sendSnapshot(socket) {
  const state = getState();
  sendJson(socket, {
    type: "snapshot",
    customers: state.customers,
    stock: state.inventory,
    reorders: state.reorder_drafts,
    approvals: state.approvals,
    pending_entries: state.pending_entries,
  });
}

function sendTimeline(socket, name, result) {
  sendJson(socket, {
    type: "timeline",
    event: {
      name,
      result,
      timestamp: new Date().toISOString(),
    },
  });
}

function addBalanceToCommitResult(result) {
  if (!result || !["committed", "approved"].includes(result.status)) return result;
  const entry = result.entry;
  const customer = getState().customers.find((record) => record.id === entry?.customer_id);
  return customer ? { ...result, customer_balance: customer.balance } : result;
}

async function handleModelToolCalls(socket, session, toolCall) {
  const functionResponses = [];
  for (const call of toolCall.functionCalls ?? []) {
    const tool = tools[call.name];
    let result;
    if (!tool) {
      result = { error: "Unknown tool." };
    } else if (call.name === "decideApproval") {
      result = { error: "Only the Owner Approvals panel can decide an approval." };
    } else {
      result = call.name === "undo_last"
        ? tool()
        : tool(call.args ?? {});
      result = addBalanceToCommitResult(result);
    }

    sendTimeline(socket, call.name, result);
    sendSnapshot(socket);
    functionResponses.push({
      id: call.id,
      name: call.name,
      response: { result },
    });
  }
  if (functionResponses.length) {
    await session.sendToolResponse({ functionResponses });
  }
}

async function handleBrowserMessage(socket, session, data, isBinary) {
  if (isBinary) {
    session.sendRealtimeInput({
      audio: {
        data: data.toString("base64"),
        mimeType: "audio/pcm;rate=16000",
      },
    });
    return;
  }

  let request;
  try {
    request = JSON.parse(data.toString());
  } catch {
    sendJson(socket, { type: "error", message: "Message must be valid JSON." });
    return;
  }

  if (request?.type !== "owner_decision") {
    sendJson(socket, { type: "error", message: "Unknown message type." });
    return;
  }

  if (!process.env.OWNER_APPROVAL_TOKEN) {
    sendJson(socket, {
      type: "error",
      message: "Owner approvals are disabled; OWNER_APPROVAL_TOKEN is not configured.",
    });
    return;
  }
  if (!isAuthorizedOwner(request.owner_token, process.env.OWNER_APPROVAL_TOKEN)) {
    sendJson(socket, { type: "error", message: "Owner authorization failed." });
    return;
  }

  const result = decideApproval(request.approval_id, request.approve);
  const enrichedResult = addBalanceToCommitResult(result);
  sendTimeline(socket, "decideApproval", enrichedResult);
  sendSnapshot(socket);
  session.sendRealtimeInput({
    text: request.approve
      ? "[OWNER] Owner approved the pending entry."
      : "[OWNER] Owner rejected the pending entry.",
  });
}

async function openLiveSession(socket) {
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) {
    sendJson(socket, { type: "error", message: "Set GOOGLE_CLOUD_PROJECT before starting a live session." });
    socket.close(1011, "GOOGLE_CLOUD_PROJECT is not configured");
    return;
  }

  const ai = new GoogleGenAI({
    enterprise: true,
    project,
    location: process.env.GOOGLE_CLOUD_LOCATION || "us-central1",
  });
  const sessionStartedAt = Date.now();
  let session;

  try {
    session = await ai.live.connect({
      model: process.env.GEMINI_LIVE_MODEL || "gemini-live-2.5-flash-native-audio",
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: SYSTEM_PROMPT,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [{ functionDeclarations }],
      },
      callbacks: {
        onmessage: (message) => {
          void (async () => {
            const content = message.serverContent;
            if (content?.interrupted) sendJson(socket, { type: "interrupted" });
            if (content?.inputTranscription?.text) {
              sendJson(socket, {
                type: "transcript",
                speaker: "user",
                text: content.inputTranscription.text,
              });
            }
            if (content?.interimInputTranscription?.text) {
              sendJson(socket, {
                type: "transcript",
                speaker: "user",
                text: content.interimInputTranscription.text,
                interim: true,
              });
            }
            if (content?.outputTranscription?.text) {
              sendJson(socket, {
                type: "transcript",
                speaker: "agent",
                text: content.outputTranscription.text,
              });
            }

            for (const part of content?.interrupted ? [] : content?.modelTurn?.parts ?? []) {
              const audioData = part.inlineData?.data;
              if (!audioData) continue;
              sendJson(socket, { type: "audio", data: audioData });
            }

            if (message.toolCall) {
              await handleModelToolCalls(socket, session, message.toolCall);
            }
          })().catch((error) => {
            logLiveDiagnostic("gemini_live_message_error", {
              name: error?.name,
              code: error?.code,
              message: error?.message,
            });
            sendJson(socket, { type: "error", message: error.message });
          });
        },
        onerror: (event) => {
          logLiveDiagnostic("gemini_live_error", {
            name: event?.name,
            code: event?.code,
            message: event?.message,
          });
          sendJson(socket, { type: "error", message: event.message || "Gemini Live session error." });
        },
        onclose: (event) => {
          logLiveDiagnostic("gemini_live_close", {
            close_code: event?.code,
            close_reason: event?.reason,
            session_duration_ms: Date.now() - sessionStartedAt,
          });
          sendJson(socket, { type: "live_closed", reason: event.reason });
          if (socket.readyState === WebSocket.OPEN) {
            socket.close(1011, "Gemini Live session closed");
          }
        },
      },
    });
  } catch (error) {
    logLiveDiagnostic("gemini_live_connection_error", {
      name: error?.name,
      code: error?.code,
      status: error?.status,
      message: error?.message,
      session_duration_ms: Date.now() - sessionStartedAt,
    });
    sendJson(socket, { type: "error", message: `Could not connect to Gemini Live: ${error.message}` });
    socket.close(1011, "Gemini Live connection failed");
    return;
  }

  if (socket.readyState !== WebSocket.OPEN) {
    session.close();
    return;
  }
  socket.on("message", (data, isBinary) => {
    void handleBrowserMessage(socket, session, data, isBinary).catch((error) => {
      sendJson(socket, { type: "error", message: error.message });
    });
  });
  socket.on("close", (code, reason) => {
    logLiveDiagnostic("browser_websocket_close", {
      close_code: code,
      close_reason: reason.toString(),
      session_duration_ms: Date.now() - sessionStartedAt,
    });
    session.close();
  });
  socket.on("error", (error) => {
    logLiveDiagnostic("browser_websocket_error", {
      name: error?.name,
      code: error?.code,
      message: error?.message,
    });
  });
  sendJson(socket, { type: "ready" });
  sendSnapshot(socket);
}

websocketServer.on("connection", (socket) => {
  void openLiveSession(socket).catch((error) => {
    logLiveDiagnostic("live_session_setup_error", {
      name: error?.name,
      code: error?.code,
      message: error?.message,
    });
    sendJson(socket, { type: "error", message: error.message });
    socket.close(1011, "Live session setup failed");
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Bol Khata server listening on port ${port}`);
});
