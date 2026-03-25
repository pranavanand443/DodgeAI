import {
  getDb,
  nodeExists,
  topProductsByBillingDocuments,
  traceBillingDocumentFlow,
  brokenFlowAnalysis,
} from "./shared/db.mjs";

function heuristicExtractTask(message) {
  const msg = message.toLowerCase();
  const digits = message.match(/\b(\d{5,})\b/g);
  const billingDoc = digits ? digits[0] : null;

  if (["broken", "incomplete", "missing", "not billed", "billed without", "untraceable"].some(k => msg.includes(k))) {
    return { task: "broken_flow_analysis", billingDocument: null, top_n: 10 };
  }
  if (["trace", "tracing", "flow", "route", "order-to-cash"].some(k => msg.includes(k))) {
    return { task: "trace_billing_document_flow", billingDocument: billingDoc, top_n: 10 };
  }
  if (["top", "highest", "most", "largest", "products", "billing documents", "billing document"].some(k => msg.includes(k))) {
    return { task: "top_products_by_billing_documents", billingDocument: null, top_n: 10 };
  }
  return { task: "out_of_scope", billingDocument: null, top_n: 10 };
}

async function llmExtractTask(message, apiKey, baseUrl, model, timeoutS) {
  const systemPrompt =
    'You are a query planner for a SAP order-to-cash dataset graph app.\n' +
    'You must output ONLY valid JSON that conforms to the schema:\n' +
    '{ "task": one of ["top_products_by_billing_documents", "trace_billing_document_flow", "broken_flow_analysis", "out_of_scope"], ' +
    '"billingDocument": optional string, "top_n": optional integer }\n\n' +
    'Rules:\n' +
    '- If the user asks about orders/deliveries/billing/journal entries/payments within the dataset domain, pick the best task.\n' +
    '- If the user asks anything unrelated, set task=out_of_scope.\n' +
    '- If the user mentions a specific billing document number, set billingDocument to that exact number.\n' +
    '- Use top_n=10 unless the user explicitly asks for a different number.\n' +
    '- Do not include any other keys.\n';

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message },
      ],
      temperature: 0.1,
    }),
    signal: AbortSignal.timeout((timeoutS || 60) * 1000),
  });

  if (!resp.ok) {
    return heuristicExtractTask(message);
  }

  const data = await resp.json();
  let text = (data.choices?.[0]?.message?.content || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```\w*\n?/, "").replace(/```$/, "").trim();
  }
  try {
    return JSON.parse(text);
  } catch {
    return { task: "out_of_scope" };
  }
}

function fallbackDatasetAnswer(db, message) {
  const digits = message.match(/\b(\d{5,})\b/g);
  const maybeBilling = digits ? digits[0] : null;

  if (maybeBilling && nodeExists(db, "BillingDocument", maybeBilling)) {
    const trace = traceBillingDocumentFlow(db, maybeBilling);
    const lines = [`Trace for billing document \`${maybeBilling}\`:`];
    if (trace.salesOrders?.length) lines.push(`Sales Order(s): ${trace.salesOrders.slice(0, 20).join(", ")}`);
    if (trace.deliveries?.length) {
      const summaries = trace.deliveries.slice(0, 10).map(d => `${d.deliveryDocument} (sales orders: ${d.salesOrders.length})`);
      lines.push("Delivery(ies): " + summaries.join("; "));
    }
    if (trace.journalEntries?.length) lines.push(`Journal Entry(ies): ${trace.journalEntries.slice(0, 20).join(", ")}`);
    else lines.push("Journal Entry: none found for this billing document.");
    return { answer: lines.join("\n"), highlighted_nodes: trace.highlighted_nodes, task: "trace_billing_document_flow" };
  }

  const data = topProductsByBillingDocuments(db, 10);
  const lines = [
    "I couldn't confidently map your prompt to a specific supported analysis,",
    "but here's a dataset-grounded answer: top products by number of billing documents.",
  ];
  for (const p of data.top_products) {
    lines.push(`- ${p.product_id}: ${p.billing_document_count} billing document(s)`);
  }
  const highlighted = data.top_products.slice(0, 10).map(p => ({ label: "Product", node_id: p.product_id }));
  return { answer: lines.join("\n"), highlighted_nodes: highlighted, task: "top_products_by_billing_documents" };
}

export default async (req) => {
  try {
    const body = await req.json();
    const message = (body.message || "").trim();
    if (!message) {
      return Response.json({ answer: "Please enter a message.", highlighted_nodes: [] });
    }

    const db = getDb();
    const llmApiKey = Netlify.env.get("LLM_API_KEY") || "";
    const llmBaseUrl = Netlify.env.get("LLM_BASE_URL") || "https://api.groq.com/openai/v1";
    const llmModel = Netlify.env.get("LLM_MODEL") || "llama3-70b-8192";
    const llmTimeoutS = parseInt(Netlify.env.get("LLM_TIMEOUT_S") || "60", 10);

    let task;
    if (!llmApiKey) {
      task = heuristicExtractTask(message);
    } else {
      task = await llmExtractTask(message, llmApiKey, llmBaseUrl, llmModel, llmTimeoutS);
    }

    if (task.task === "out_of_scope") {
      return Response.json(fallbackDatasetAnswer(db, message));
    }

    if (task.task === "top_products_by_billing_documents") {
      const data = topProductsByBillingDocuments(db, task.top_n || 10);
      if (!data.top_products.length) {
        return Response.json({ answer: "No billing-document/product relationships were found in the dataset.", highlighted_nodes: [] });
      }
      const lines = ["Top products by number of billing documents:"];
      const highlighted = [];
      for (const p of data.top_products.slice(0, 10)) {
        lines.push(`- ${p.product_id}: ${p.billing_document_count} billing document(s)`);
        highlighted.push({ label: "Product", node_id: p.product_id });
      }
      return Response.json({ answer: lines.join("\n"), highlighted_nodes: highlighted, task: task.task });
    }

    if (task.task === "trace_billing_document_flow") {
      if (!task.billingDocument) {
        return Response.json({ answer: "Please specify a billing document id (e.g., `90504248`).", highlighted_nodes: [] });
      }
      if (!nodeExists(db, "BillingDocument", task.billingDocument)) {
        return Response.json({ answer: `I couldn't find billing document \`${task.billingDocument}\` in the dataset.`, highlighted_nodes: [] });
      }
      const trace = traceBillingDocumentFlow(db, task.billingDocument);
      const lines = [`Trace for billing document \`${task.billingDocument}\`:`];
      if (trace.salesOrders?.length) lines.push(`Sales Order(s): ${trace.salesOrders.slice(0, 20).join(", ")}`);
      if (trace.deliveries?.length) {
        const summaries = trace.deliveries.slice(0, 10).map(d => `${d.deliveryDocument} (sales orders: ${d.salesOrders.length})`);
        lines.push("Delivery(ies): " + summaries.join("; "));
      }
      if (trace.journalEntries?.length) lines.push(`Journal Entry(ies): ${trace.journalEntries.slice(0, 20).join(", ")}`);
      else lines.push("Journal Entry: none found for this billing document.");
      return Response.json({ answer: lines.join("\n"), highlighted_nodes: trace.highlighted_nodes, task: task.task });
    }

    if (task.task === "broken_flow_analysis") {
      const data = brokenFlowAnalysis(db);
      const lines = ["Broken/incomplete order-to-cash flows detected:"];
      if (data.delivered_not_billed_sales_orders.length) {
        lines.push("1) Delivered but not billed (sales orders): " + data.delivered_not_billed_sales_orders.join(", "));
      } else {
        lines.push("1) Delivered but not billed (sales orders): none found (within the computed scope).");
      }
      if (data.billed_but_untraceable_billing_documents.length) {
        lines.push("2) Billed but not traceable back to sales orders (billing documents): " + data.billed_but_untraceable_billing_documents.join(", "));
      } else {
        lines.push("2) Billed but not traceable back to sales orders (billing documents): none found (within the computed scope).");
      }
      return Response.json({ answer: lines.join("\n"), highlighted_nodes: data.highlighted_nodes, task: task.task });
    }

    return Response.json({
      answer: "I couldn't map your prompt to a supported dataset analysis. Try: `Trace billing document <id>` or `Which products are associated with the highest number of billing documents?`",
      highlighted_nodes: [],
      task: "out_of_scope",
    });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
};

export const config = { path: "/api/chat", method: "POST" };
