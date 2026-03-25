# DodgeAI (SAP Order-to-Cash Graph + NL Query)

This project ingests the provided `sap-o2c-data` JSONL files into a graph stored in **SQLite** (nodes + edges). A lightweight web UI lets you explore the graph, while a chat endpoint uses a free-tier **OpenAI-compatible LLM** to convert natural language into a constrained set of structured graph queries.

No authentication is required.

## Architecture

- **Data ingestion** (`backend/scripts/ingest.py`)
  - Reads `*.jsonl` per entity folder
  - Creates graph `nodes` and `edges` in SQLite (`backend/data/graph.sqlite3`)
  - Models the order-to-cash flow via item-level foreign keys:
    - `SalesOrderItem --FULFILLS--> DeliveryItem`
    - `DeliveryItem --BILLED_AS--> BillingItem`
    - `BillingDocument --HAS_JOURNAL_ENTRY--> JournalEntry`
- **Graph visualization**
  - Served from `backend/static/` using **Cytoscape.js** (CDN)
  - Clicking a node loads metadata from the backend
- **Conversational query interface**
  - `POST /api/chat`:
    1. LLM produces a strict JSON plan: `task` + optional `billingDocument` + `top_n`
    2. Backend executes only predefined, read-only graph computations (no arbitrary query execution)
    3. Backend returns data-grounded natural language results + highlighted nodes

## Guardrails

- If the LLM classifies the prompt as unrelated, the backend responds:
  - `"This system is designed to answer questions related to the provided dataset only."`
- The backend only supports these tasks:
  - `top_products_by_billing_documents`
  - `trace_billing_document_flow`
  - `broken_flow_analysis`
  - `out_of_scope`
- The backend rejects any request requiring a missing `billingDocument` id or an id not present in the dataset.

If `LLM_API_KEY` is not configured, `POST /api/chat` falls back to a deterministic keyword-based planner for the supported tasks (so the demo still works without spending time on LLM setup).

## Setup

### 1) (One-time) Ingest dataset into the graph DB

The repo includes a prebuilt graph at `backend/data/graph.sqlite3` (so you can run immediately).
If you want to rebuild it from scratch, run:

```bash
python3 -m pip install -r backend/requirements.txt
python3 backend/scripts/ingest.py --dataset-path "/home/user/Downloads/sap-o2c-data" --db-path "/home/user/Desktop/DodgeAI/backend/data/graph.sqlite3"
```

This creates `backend/data/graph.sqlite3`.

### 2) Configure LLM (free-tier, OpenAI-compatible)

Create `backend/.env` (or export env vars) using:

```bash
cp backend/.env.example backend/.env
```

Set at least:

- `LLM_API_KEY`
- `LLM_BASE_URL` (e.g. Groq/OpenRouter)
- `LLM_MODEL`

Example (Groq):

- `LLM_BASE_URL=https://api.groq.com/openai/v1`

### 3) Run the server

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

For deployment platforms that use a `startCommand`, you can also use `backend/Procfile` / `render.yaml`.

Then open:

- `http://localhost:8000`

## What to ask

Examples:

- `Which products are associated with the highest number of billing documents?`
- `Trace billing document 90504248`
- `Identify sales orders with broken or incomplete flows`

## Notes

- This implementation intentionally avoids Docker/Neo4j so it can run in environments without Docker/Node.js installed.

