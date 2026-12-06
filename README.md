# Bol Khata

A Hinglish-first voice assistant for kirana counters. It records udhaar and payments only after a spoken confirmation, updates stock, and routes over-limit entries to owner approval.

## Architecture

- `public/index.html` serves the browser UI, captures microphone audio, and connects to the server over `/live` using WebSocket.
- `server.js` hosts the Express app and WebSocket endpoint, authenticates to Vertex AI through ADC, relays 16 kHz PCM audio to Gemini Live, and streams audio/transcripts back to the browser.
- Gemini function calls are dispatched to the local tools in `store.js`; the in-memory store validates and applies proposals, confirmations, credit-limit approvals, inventory updates, and undo operations.
- Owner approval decisions are accepted only from the browser approval panel and require `OWNER_APPROVAL_TOKEN`; leave it unset for a public demo.

## Features

- Hindi, English, and Hinglish voice interaction with transcription and spoken responses.
- Exact inventory alias normalization to canonical IDs, inventory-derived pricing, stock checks, and reorder drafts.
- Two-phase entry confirmation, duplicate warnings, credit-limit approval workflow, cancellation, and a five-minute undo window.
- Synthetic customer fixtures and local offline business-logic tests.

## Requirements

- Node.js 20+
- Chrome (microphone access requires `localhost` or HTTPS)
- Headphones recommended to prevent speaker audio from feeding back into the microphone
- A Google Cloud project with the Vertex AI API enabled and access to Gemini Live API
- Google Cloud CLI (`gcloud`)

## Vertex AI model and regions

The server uses the Vertex AI Gemini Live model `gemini-live-2.5-flash-native-audio` through `@google/genai`. The official regional availability table lists these supported locations:

- United States: `us-west1`, `us-west4`, `us-central1`, `us-east1`, `us-east4`, `us-east5`, `us-south1`
- Europe: `europe-west1`, `europe-west4`, `europe-north1`, `europe-central2`, `europe-west8`, `europe-southwest1`

The model is not listed for `asia-south1` (Mumbai), the Asia regions, the global endpoint, or the `us`/`eu` multi-regions. This configuration uses `us-central1` for the Cloud Run service and Vertex AI endpoint.

The current model supports native audio and function calling. Its default conversation length is 10 minutes, and the WebSocket connection lifetime is around 10 minutes. The browser can start another session after a session closes; this app does not implement session resumption.

## Local run

Authenticate with Application Default Credentials (ADC):

```powershell
gcloud config set project gen-lang-client-0178841249
gcloud auth application-default login
```

Create local configuration and start the server:

```powershell
npm install
Copy-Item .env.example .env
npm start
```

Open [http://localhost:3000](http://localhost:3000) in Chrome and select **Start**. The browser streams 16 kHz PCM to the server; model audio plays at 24 kHz. `/health` is available for a basic server check. The SDK obtains Vertex credentials from ADC; no Gemini Developer API key is used.

`OWNER_APPROVAL_TOKEN` is blank by default, which disables owner decisions. To enable them locally, set a strong, rotated token in `.env`; do not commit `.env` or paste its value into logs or chat.

## Cloud Run setup and deployment

These are instructions only; they do not run automatically. Enable the APIs, create a dedicated runtime service account, and grant it Vertex AI access:

```powershell
gcloud services enable aiplatform.googleapis.com run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com --project gen-lang-client-0178841249
gcloud iam service-accounts create bol-khata-runtime --project gen-lang-client-0178841249 --display-name "Bol Khata runtime"
gcloud projects add-iam-policy-binding gen-lang-client-0178841249 --member="serviceAccount:bol-khata-runtime@gen-lang-client-0178841249.iam.gserviceaccount.com" --role="roles/aiplatform.user"
```

Deploy the public demo with synthetic sample data and owner approvals disabled:

```powershell
gcloud run deploy bol-khata --source . --project gen-lang-client-0178841249 --region us-central1 --service-account bol-khata-runtime@gen-lang-client-0178841249.iam.gserviceaccount.com --allow-unauthenticated --timeout 660 --set-env-vars "GOOGLE_CLOUD_PROJECT=gen-lang-client-0178841249,GOOGLE_CLOUD_LOCATION=us-central1,GEMINI_LIVE_MODEL=gemini-live-2.5-flash-native-audio,CLOUD_RUN_REQUEST_TIMEOUT_SECONDS=660"
```

Cloud Run uses the assigned runtime service account through ADC; do not add API keys to the service configuration. The runtime service account needs `roles/aiplatform.user`.

To enable owner approval in Cloud Run, create a new token (the previously shared token must not be reused), store it in Secret Manager, grant the runtime service account `roles/secretmanager.secretAccessor` on that secret, and run:

```powershell
gcloud secrets create bol-khata-owner-token --replication-policy=automatic --project gen-lang-client-0178841249
gcloud secrets add-iam-policy-binding bol-khata-owner-token --project gen-lang-client-0178841249 --member="serviceAccount:bol-khata-runtime@gen-lang-client-0178841249.iam.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"
gcloud run services update bol-khata --project gen-lang-client-0178841249 --region us-central1 --update-secrets "OWNER_APPROVAL_TOKEN=bol-khata-owner-token:latest"
```

Add the rotated token as a Secret Manager version using the Cloud Console or a protected local file. Do not pass it as a plain environment variable or commit it to source. The repository excludes local environment and secret files from Git and Cloud Run source uploads.

Live connection diagnostics are emitted as sanitized structured server logs with close codes/reasons, session duration, and quota/timeout indicators. Set `CLOUD_RUN_REQUEST_TIMEOUT_SECONDS` to the Cloud Run request timeout so closures near that limit are flagged.

## Four-step Hinglish demo

1. **Correction:** “Demo Sharma One ke naam 2 kilo cheeni udhaar likho… nahi, 3 kilo.” Wait for the corrected read-back, then say “haan.”
2. **Two Sharmas:** “Sharma ji ka 1 kilo atta udhaar.” When asked, choose “Demo Area One” (or “Demo Area Two”).
3. **Credit-limit approval:** “Demo Area Two wale Demo Sharma Two ko 3 kilo cheeni udhaar.” The agent should request owner approval; owner decisions require the configured token in the Owner Approvals panel.
4. **Undo:** “Pichhli entry undo karo.” The agent should call `undo_last` and report the result.

## Tests

```powershell
npm test
```

The offline store tests use Node's built-in `node:assert`; they do not call the network or require Google Cloud credentials.

The built-in customer records are synthetic demo fixtures. The store is in-memory and resets on instance restart; it is not suitable for production customer-data storage.

## Public repository safety

The `.env.example` contains placeholders/configuration only. Do not include `.env`, ADC files, service-account keys, Secret Manager exports, or other credentials in a commit. `.gitignore` excludes common credential paths; `.gcloudignore` and `.dockerignore` apply corresponding source/build exclusions. This workspace has not yet been initialized as a Git repository, so no tracked files or Git history could be audited here.
