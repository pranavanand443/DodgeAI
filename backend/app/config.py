from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    dataset_path: str
    graph_db_path: str

    # LLM configuration (OpenAI-compatible endpoints, e.g. Groq/OpenRouter).
    llm_api_key: str
    llm_base_url: str
    llm_model: str
    llm_timeout_s: int

    # Guardrails
    allowed_labels: tuple[str, ...]


def _env_required(name: str) -> str:
    v = os.getenv(name)
    if not v:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return v


def load_settings() -> Settings:
    dataset_path = os.getenv("DATASET_PATH", "")
    graph_db_path = os.getenv("GRAPH_DB_PATH", os.path.join(os.path.dirname(__file__), "..", "data", "graph.sqlite3"))

    llm_api_key = os.getenv("LLM_API_KEY", "")
    llm_base_url = os.getenv("LLM_BASE_URL", "https://api.groq.com/openai/v1")
    llm_model = os.getenv("LLM_MODEL", "llama3-70b-8192")
    llm_timeout_s = int(os.getenv("LLM_TIMEOUT_S", "60"))

    allowed_labels = (
        "SalesOrder",
        "SalesOrderItem",
        "Delivery",
        "DeliveryItem",
        "BillingDocument",
        "BillingItem",
        "JournalEntry",
        "Payment",
        "Customer",
        "Product",
        "Plant",
        "Address",
    )

    return Settings(
        dataset_path=dataset_path,
        graph_db_path=os.path.abspath(graph_db_path),
        llm_api_key=llm_api_key,
        llm_base_url=llm_base_url,
        llm_model=llm_model,
        llm_timeout_s=llm_timeout_s,
        allowed_labels=allowed_labels,
    )

