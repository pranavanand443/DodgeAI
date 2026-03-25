from __future__ import annotations

import re
import os
from typing import Any

from fastapi import APIRouter, HTTPException

from .config import load_settings
from .db import GraphDB
from .graph_queries import broken_flow_analysis, trace_billing_document_flow, top_products_by_billing_documents
from .llm_client import LLMClient
from .schemas import (
    ChatAnswer,
    ChatRequest,
    GraphNodeResponse,
    GraphSubgraphRequest,
    GraphSubgraphResponse,
    LlmTask,
)

router = APIRouter()


def _get_db() -> GraphDB:
    # Lazy init so the server still starts even if ingestion hasn't happened yet.
    global _DB  # type: ignore
    try:
        return _DB
    except Exception:
        settings = load_settings()
        if not os.path.exists(settings.graph_db_path):
            raise RuntimeError(
                f"Graph DB not found at `{settings.graph_db_path}`. Run ingestion first."
            )
        _DB = GraphDB(settings.graph_db_path)
        return _DB


def _get_llm() -> LLMClient:
    global _LLM  # type: ignore
    try:
        return _LLM
    except Exception:
        settings = load_settings()
        if not settings.llm_api_key:
            raise HTTPException(
                status_code=500,
                detail="Missing LLM_API_KEY. Set it in backend/.env or export env vars.",
            )
        _LLM = LLMClient(
            api_key=settings.llm_api_key,
            base_url=settings.llm_base_url,
            model=settings.llm_model,
            timeout_s=settings.llm_timeout_s,
        )
        return _LLM


@router.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/api/graph/labels")
def graph_labels() -> dict[str, Any]:
    db = _get_db()
    counts = db.count_nodes_by_label()
    return {"labels": sorted(counts.keys()), "counts": counts}


@router.post("/api/graph/subgraph", response_model=GraphSubgraphResponse)
def graph_subgraph(req: GraphSubgraphRequest) -> GraphSubgraphResponse:
    settings = load_settings()
    if req.label not in settings.allowed_labels:
        raise HTTPException(status_code=400, detail="Invalid label for this dataset.")
    db = _get_db()
    if not db.node_exists(req.label, req.node_id):
        raise HTTPException(status_code=404, detail="Node not found in dataset.")

    # BFS expansion in undirected mode.
    visited_nodes: set[tuple[str, str]] = {(req.label, req.node_id)}
    visited_edges: set[tuple[str, str, str, str, str]] = set()
    frontier: list[tuple[str, str]] = [(req.label, req.node_id)]

    nodes_payload: dict[tuple[str, str], dict[str, Any]] = {}
    edges_payload: list[dict[str, Any]] = []

    def add_node(label: str, node_id: str) -> None:
        key = (label, node_id)
        if key in nodes_payload:
            return
        node = db.get_node(label, node_id) or {"_label": label, "_id": node_id}
        nodes_payload[key] = node

    add_node(req.label, req.node_id)

    for _depth in range(req.depth):
        if not frontier:
            break
        next_frontier: list[tuple[str, str]] = []
        for (label, node_id) in frontier:
            # Neighbor edges (cap each expansion).
            max_neighbors_per_node = max(50, req.max_edges // max(1, len(frontier)))
            neighbor_edges = db.iter_neighbors(label, node_id, max_neighbors=max_neighbors_per_node)
            for e in neighbor_edges:
                edge_key = (e.src.label, e.src.node_id, e.rel_type, e.dst.label, e.dst.node_id)
                if edge_key not in visited_edges:
                    visited_edges.add(edge_key)
                    if len(edges_payload) < req.max_edges:
                        edges_payload.append(
                            {
                                "source": f"{e.src.label}:{e.src.node_id}",
                                "target": f"{e.dst.label}:{e.dst.node_id}",
                                "rel_type": e.rel_type,
                            }
                        )

                for n in (e.src, e.dst):
                    nkey = (n.label, n.node_id)
                    if nkey not in visited_nodes:
                        visited_nodes.add(nkey)
                        next_frontier.append(nkey)
                        add_node(n.label, n.node_id)
                        if len(visited_nodes) >= req.max_nodes:
                            break
                if len(visited_nodes) >= req.max_nodes or len(edges_payload) >= req.max_edges:
                    break
            if len(visited_nodes) >= req.max_nodes or len(edges_payload) >= req.max_edges:
                break

        frontier = next_frontier

    nodes = []
    for (label, node_id), props in nodes_payload.items():
        # Cytoscape expects node id separately; keep in props too.
        nodes.append({"id": f"{label}:{node_id}", "label": label, "node_id": node_id, "props": props})

    return GraphSubgraphResponse(nodes=nodes, edges=edges_payload)


@router.get("/api/graph/node/{label}/{node_id}", response_model=GraphNodeResponse)
def graph_node(label: str, node_id: str) -> GraphNodeResponse:
    settings = load_settings()
    if label not in settings.allowed_labels:
        raise HTTPException(status_code=400, detail="Invalid label for this dataset.")
    db = _get_db()
    node = db.get_node(label, node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found in dataset.")
    # Response expects props only.
    return GraphNodeResponse(label=label, node_id=node_id, props=node)


@router.get("/api/graph/default_seed")
def graph_default_seed() -> dict[str, str]:
    """
    Return a deterministic default node so the UI can render a first subgraph
    without requiring manual node label/id input.
    """
    db = _get_db()
    row = db.conn.execute(
        "SELECT node_id FROM nodes WHERE label='BillingDocument' LIMIT 1;"
    ).fetchone()
    if row is not None:
        return {"label": "BillingDocument", "node_id": str(row["node_id"])}
    # Fallback to SalesOrder.
    row = db.conn.execute(
        "SELECT node_id FROM nodes WHERE label='SalesOrder' LIMIT 1;"
    ).fetchone()
    if row is not None:
        return {"label": "SalesOrder", "node_id": str(row["node_id"])}
    raise HTTPException(status_code=500, detail="Graph DB has no nodes to seed.")


def _ensure_billing_document_exists(db: GraphDB, billing_document_id: str) -> bool:
    return db.node_exists("BillingDocument", billing_document_id)


@router.post("/api/chat", response_model=ChatAnswer)
def chat(req: ChatRequest) -> ChatAnswer:
    settings = load_settings()
    db = _get_db()

    def heuristic_extract_task(message: str) -> LlmTask:
        msg = message.lower()
        digits = re.findall(r"\b(\d{5,})\b", message)
        billing_doc = digits[0] if digits else None

        if any(k in msg for k in ["broken", "incomplete", "missing", "not billed", "billed without", "untraceable"]):
            return LlmTask(task="broken_flow_analysis", billingDocument=None, top_n=10)
        # Tracing requests should explicitly be about tracing a document/flow.
        if any(k in msg for k in ["trace", "tracing", "flow", "route", "order-to-cash"]):
            if billing_doc:
                return LlmTask(task="trace_billing_document_flow", billingDocument=billing_doc, top_n=10)
            return LlmTask(task="trace_billing_document_flow", billingDocument=None, top_n=10)
        if any(k in msg for k in ["top", "highest", "most", "largest", "products", "billing documents", "billing document"]):
            return LlmTask(task="top_products_by_billing_documents", billingDocument=None, top_n=10)
        return LlmTask(task="out_of_scope", billingDocument=None, top_n=10)

    # If no API key is configured, fall back to deterministic parsing.
    if not settings.llm_api_key:
        task = heuristic_extract_task(req.message)
    else:
        llm = _get_llm()
        task = llm.extract_task(req.message)

    def fallback_dataset_answer(message: str) -> ChatAnswer:
        # Try tracing if we detect a billing document id in the text.
        digits = re.findall(r"\b(\d{5,})\b", message)
        maybe_billing = digits[0] if digits else None
        if maybe_billing and _ensure_billing_document_exists(db, maybe_billing):
            trace = trace_billing_document_flow(db, maybe_billing)
            highlighted_nodes = trace.get("highlighted_nodes", [])
            lines = [f"Trace for billing document `{maybe_billing}`:"]
            if trace.get("salesOrders"):
                lines.append(f"Sales Order(s): {', '.join(trace['salesOrders'][:20])}")
            if trace.get("deliveries"):
                delivery_summaries = []
                for d in trace["deliveries"][:10]:
                    delivery_summaries.append(f"{d['deliveryDocument']} (sales orders: {len(d['salesOrders'])})")
                lines.append("Delivery(ies): " + "; ".join(delivery_summaries))
            if trace.get("journalEntries"):
                lines.append(f"Journal Entry(ies): {', '.join(trace['journalEntries'][:20])}")
            else:
                lines.append("Journal Entry: none found for this billing document.")
            return ChatAnswer(
                answer="\n".join(lines),
                highlighted_nodes=highlighted_nodes,
                task="trace_billing_document_flow",
            )

        # Otherwise, return a generic but still dataset-grounded analysis.
        data = top_products_by_billing_documents(db, top_n=10)
        top_products = data["top_products"]
        answer_lines = [
            "I couldn't confidently map your prompt to a specific supported analysis,",
            "but here's a dataset-grounded answer: top products by number of billing documents.",
        ]
        for p in top_products:
            answer_lines.append(f"- {p['product_id']}: {p['billing_document_count']} billing document(s)")
        highlighted_nodes = [{"label": "Product", "node_id": p["product_id"]} for p in top_products[:10]]
        return ChatAnswer(
            answer="\n".join(answer_lines),
            highlighted_nodes=highlighted_nodes,
            task="top_products_by_billing_documents",
        )

    if task.task == "out_of_scope":
        return fallback_dataset_answer(req.message)

    if task.task == "top_products_by_billing_documents":
        data = top_products_by_billing_documents(db, top_n=task.top_n)
        top_products = data["top_products"]
        if not top_products:
            return ChatAnswer(answer="No billing-document/product relationships were found in the dataset.", highlighted_nodes=[])
        answer_lines = ["Top products by number of billing documents:"]
        highlighted_nodes = [{"label": "Product", "node_id": p["product_id"]} for p in top_products[: min(10, len(top_products))]]
        for p in top_products[: min(10, len(top_products))]:
            answer_lines.append(f"- {p['product_id']}: {p['billing_document_count']} billing document(s)")
        return ChatAnswer(answer="\n".join(answer_lines), highlighted_nodes=highlighted_nodes, task=task.task)

    if task.task == "trace_billing_document_flow":
        if not task.billingDocument:
            return ChatAnswer(answer="Please specify a billing document id (e.g., `90504248`).", highlighted_nodes=[])
        if not _ensure_billing_document_exists(db, task.billingDocument):
            return ChatAnswer(answer=f"I couldn't find billing document `{task.billingDocument}` in the dataset.", highlighted_nodes=[])
        trace = trace_billing_document_flow(db, task.billingDocument)
        highlighted_nodes = trace.get("highlighted_nodes", [])

        lines = [f"Trace for billing document `{task.billingDocument}`:"]
        if trace.get("salesOrders"):
            lines.append(f"Sales Order(s): {', '.join(trace['salesOrders'][:20])}")
        if trace.get("deliveries"):
            delivery_summaries = []
            for d in trace["deliveries"][:10]:
                delivery_summaries.append(f"{d['deliveryDocument']} (sales orders: {len(d['salesOrders'])})")
            lines.append("Delivery(ies): " + "; ".join(delivery_summaries))
        if trace.get("journalEntries"):
            lines.append(f"Journal Entry(ies): {', '.join(trace['journalEntries'][:20])}")
        else:
            lines.append("Journal Entry: none found for this billing document.")
        return ChatAnswer(answer="\n".join(lines), highlighted_nodes=highlighted_nodes, task=task.task)

    if task.task == "broken_flow_analysis":
        data = broken_flow_analysis(db)
        delivered = data["delivered_not_billed_sales_orders"]
        billed_untraceable = data["billed_but_untraceable_billing_documents"]
        lines = ["Broken/incomplete order-to-cash flows detected:"]
        if delivered:
            lines.append("1) Delivered but not billed (sales orders): " + ", ".join(delivered))
        else:
            lines.append("1) Delivered but not billed (sales orders): none found (within the computed scope).")
        if billed_untraceable:
            lines.append("2) Billed but not traceable back to sales orders (billing documents): " + ", ".join(billed_untraceable))
        else:
            lines.append("2) Billed but not traceable back to sales orders (billing documents): none found (within the computed scope).")
        highlighted_nodes = data.get("highlighted_nodes", [])
        return ChatAnswer(answer="\n".join(lines), highlighted_nodes=highlighted_nodes, task=task.task)

    # Fallback
    return ChatAnswer(
        answer="I couldn't map your prompt to a supported dataset analysis. Try: `Trace billing document <id>` or `Which products are associated with the highest number of billing documents?`",
        highlighted_nodes=[],
        task="out_of_scope",
    )

