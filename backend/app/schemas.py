from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class GraphSubgraphRequest(BaseModel):
    label: str = Field(..., description="Node label, e.g. SalesOrder")
    node_id: str = Field(..., description="Node id value for the given label")
    depth: int = Field(1, ge=1, le=4)
    max_nodes: int = Field(200, ge=10, le=2000)
    max_edges: int = Field(400, ge=10, le=5000)


class GraphNodeResponse(BaseModel):
    label: str
    node_id: str
    props: dict[str, Any]


class GraphSubgraphResponse(BaseModel):
    nodes: list[dict[str, Any]]
    edges: list[dict[str, Any]]


class ChatRequest(BaseModel):
    message: str


class ChatAnswer(BaseModel):
    answer: str
    highlighted_nodes: list[dict[str, str]] = Field(default_factory=list)
    task: str | None = None


class LlmTask(BaseModel):
    task: Literal[
        "top_products_by_billing_documents",
        "trace_billing_document_flow",
        "broken_flow_analysis",
        "out_of_scope",
    ]
    billingDocument: str | None = None
    top_n: int = 10

