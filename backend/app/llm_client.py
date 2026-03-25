from __future__ import annotations

import os
from typing import Any

from openai import OpenAI
from tenacity import retry, stop_after_attempt, wait_exponential

from .schemas import LlmTask


class LLMClient:
    def __init__(self, api_key: str, base_url: str, model: str, timeout_s: int = 60):
        # OpenAI-compatible client for Groq/OpenRouter.
        self._client = OpenAI(api_key=api_key, base_url=base_url, timeout=timeout_s)
        self._model = model

    @retry(wait=wait_exponential(multiplier=0.5, min=1, max=10), stop=stop_after_attempt(3))
    def extract_task(self, user_message: str) -> LlmTask:
        system = (
            "You are a query planner for a SAP order-to-cash dataset graph app.\n"
            "You must output ONLY valid JSON that conforms to the schema:\n"
            "{ \"task\": one of "
            "[\"top_products_by_billing_documents\", \"trace_billing_document_flow\", \"broken_flow_analysis\", \"out_of_scope\"], "
            "\"billingDocument\": optional string, \"top_n\": optional integer }\n\n"
            "Rules:\n"
            "- If the user asks about orders/deliveries/billing/journal entries/payments within the dataset domain, pick the best task.\n"
            "- If the user asks anything unrelated (general knowledge, creative writing, etc.), set task=out_of_scope.\n"
            "- If the user mentions a specific billing document number, set billingDocument to that exact number.\n"
            "- Use top_n=10 unless the user explicitly asks for a different number.\n"
            "- Do not include any other keys.\n"
        )

        resp = self._client.chat.completions.create(
            model=self._model,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": user_message},
            ],
            temperature=0.1,
        )
        text = resp.choices[0].message.content or ""
        # The model might still wrap JSON in code fences; strip them lightly.
        text = text.strip()
        if text.startswith("```"):
            text = text.strip("`")
            text = text.strip()
        data: dict[str, Any] = {}
        try:
            import json

            data = json.loads(text)
        except Exception:
            data = {"task": "out_of_scope"}
        return LlmTask.model_validate(data)

