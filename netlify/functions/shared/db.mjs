import Database from "better-sqlite3";
import path from "path";

let _db;

export function getDb() {
  if (_db) return _db;
  // In Netlify Functions, included_files are relative to the site root
  const dbPath = path.resolve("backend/data/graph.sqlite3");
  _db = new Database(dbPath, { readonly: true });
  _db.pragma("journal_mode = WAL");
  return _db;
}

export const ALLOWED_LABELS = [
  "SalesOrder", "SalesOrderItem", "Delivery", "DeliveryItem",
  "BillingDocument", "BillingItem", "JournalEntry", "Payment",
  "Customer", "Product", "Plant", "Address",
];

export function nodeExists(db, label, nodeId) {
  const row = db.prepare("SELECT 1 FROM nodes WHERE label=? AND node_id=? LIMIT 1").get(label, nodeId);
  return !!row;
}

export function getNode(db, label, nodeId) {
  const row = db.prepare("SELECT props FROM nodes WHERE label=? AND node_id=?").get(label, nodeId);
  if (!row) return null;
  const props = JSON.parse(row.props);
  props._label = label;
  props._id = nodeId;
  return props;
}

export function iterNeighbors(db, label, nodeId, maxNeighbors) {
  const rows = db.prepare(`
    SELECT src_label, src_id, rel_type, dst_label, dst_id
    FROM edges
    WHERE (src_label=? AND src_id=?) OR (dst_label=? AND dst_id=?)
  `).all(label, nodeId, label, nodeId);

  const out = [];
  for (const r of rows) {
    out.push({
      src: { label: r.src_label, node_id: r.src_id },
      rel_type: r.rel_type,
      dst: { label: r.dst_label, node_id: r.dst_id },
    });
    if (maxNeighbors && out.length >= maxNeighbors) break;
  }
  return out;
}

export function countNodesByLabel(db) {
  const rows = db.prepare("SELECT label, COUNT(*) as c FROM nodes GROUP BY label").all();
  const result = {};
  for (const r of rows) result[r.label] = r.c;
  return result;
}

function idBeforeColon(nodeId) {
  const idx = nodeId.indexOf(":");
  return idx === -1 ? nodeId : nodeId.substring(0, idx);
}

export function topProductsByBillingDocuments(db, topN = 10) {
  const rows = db.prepare(`
    SELECT
      p.node_id AS product_id,
      COUNT(DISTINCT bdoc.node_id) AS billing_document_count
    FROM edges e_has_item
    JOIN nodes bdoc
      ON bdoc.label='BillingDocument' AND bdoc.node_id=e_has_item.src_id
    JOIN edges e_for_product
      ON e_for_product.src_label='BillingItem'
     AND e_for_product.src_id=e_has_item.dst_id
     AND e_for_product.rel_type='FOR_PRODUCT'
    JOIN nodes p
      ON p.label='Product' AND p.node_id=e_for_product.dst_id
    WHERE e_has_item.rel_type='HAS_ITEM'
      AND e_has_item.src_label='BillingDocument'
      AND e_has_item.dst_label='BillingItem'
    GROUP BY p.node_id
    ORDER BY billing_document_count DESC, product_id ASC
    LIMIT ?
  `).all(topN);
  return { top_products: rows.map(r => ({ product_id: r.product_id, billing_document_count: r.billing_document_count })) };
}

export function traceBillingDocumentFlow(db, billingDocumentId) {
  // Journal entries
  const journalRows = db.prepare(`
    SELECT dst_id FROM edges
    WHERE src_label='BillingDocument' AND src_id=? AND rel_type='HAS_JOURNAL_ENTRY' AND dst_label='JournalEntry'
  `).all(billingDocumentId);
  const journalEntries = journalRows.map(r => r.dst_id);

  // Billing items
  const billingItemRows = db.prepare(`
    SELECT dst_id FROM edges
    WHERE src_label='BillingDocument' AND src_id=? AND rel_type='HAS_ITEM' AND dst_label='BillingItem'
  `).all(billingDocumentId);
  const billingItemIds = billingItemRows.map(r => r.dst_id);

  let deliveryItems = [];
  if (billingItemIds.length > 0) {
    const placeholders = billingItemIds.map(() => "?").join(",");
    deliveryItems = db.prepare(`
      SELECT DISTINCT src_id FROM edges
      WHERE rel_type='BILLED_AS' AND src_label='DeliveryItem' AND dst_label='BillingItem' AND dst_id IN (${placeholders})
    `).all(...billingItemIds).map(r => r.src_id);
  }

  const deliveryDocToSalesOrders = {};
  const allSalesOrderIds = new Set();

  if (deliveryItems.length > 0) {
    const placeholders = deliveryItems.map(() => "?").join(",");
    const rows = db.prepare(`
      SELECT src_id AS sales_order_item_id, dst_id AS delivery_item_id FROM edges
      WHERE rel_type='FULFILLS' AND src_label='SalesOrderItem' AND dst_label='DeliveryItem' AND dst_id IN (${placeholders})
    `).all(...deliveryItems);

    for (const r of rows) {
      const soDoc = idBeforeColon(r.sales_order_item_id);
      const deliveryDoc = idBeforeColon(r.delivery_item_id);
      if (!deliveryDocToSalesOrders[deliveryDoc]) deliveryDocToSalesOrders[deliveryDoc] = new Set();
      deliveryDocToSalesOrders[deliveryDoc].add(soDoc);
      allSalesOrderIds.add(soDoc);
    }

    for (const dItemId of deliveryItems) {
      const deliveryDoc = idBeforeColon(dItemId);
      if (!deliveryDocToSalesOrders[deliveryDoc]) deliveryDocToSalesOrders[deliveryDoc] = new Set();
    }
  }

  const deliveries = Object.keys(deliveryDocToSalesOrders).sort().map(d => ({
    deliveryDocument: d,
    salesOrders: [...(deliveryDocToSalesOrders[d] || [])].sort(),
  }));

  const highlighted = [{ label: "BillingDocument", node_id: billingDocumentId }];
  for (const j of journalEntries) highlighted.push({ label: "JournalEntry", node_id: j });
  for (const d of Object.keys(deliveryDocToSalesOrders).sort()) highlighted.push({ label: "Delivery", node_id: d });
  for (const so of [...allSalesOrderIds].sort()) highlighted.push({ label: "SalesOrder", node_id: so });

  return {
    billingDocument: billingDocumentId,
    deliveries,
    salesOrders: [...allSalesOrderIds].sort(),
    journalEntries,
    highlighted_nodes: highlighted,
  };
}

export function brokenFlowAnalysis(db) {
  const deliveredRows = db.prepare(`
    SELECT
      substr(e.src_id, 1, instr(e.src_id, ':')-1) AS sales_order_id,
      COUNT(DISTINCT substr(e.dst_id, 1, instr(e.dst_id, ':')-1)) AS delivery_doc_count
    FROM edges e
    WHERE e.rel_type='FULFILLS' AND e.src_label='SalesOrderItem' AND e.dst_label='DeliveryItem'
    GROUP BY sales_order_id
  `).all();
  const deliveredMap = {};
  for (const r of deliveredRows) {
    if (r.sales_order_id) deliveredMap[r.sales_order_id] = r.delivery_doc_count;
  }

  const billedRows = db.prepare(`
    SELECT
      substr(e1.src_id, 1, instr(e1.src_id, ':')-1) AS sales_order_id,
      COUNT(DISTINCT e3.src_id) AS billing_doc_count
    FROM edges e1
    JOIN edges e2
      ON e2.rel_type='BILLED_AS' AND e2.src_label='DeliveryItem' AND e2.dst_label='BillingItem' AND e2.src_id=e1.dst_id
    JOIN edges e3
      ON e3.rel_type='HAS_ITEM' AND e3.src_label='BillingDocument' AND e3.dst_label='BillingItem' AND e3.dst_id=e2.dst_id
    WHERE e1.rel_type='FULFILLS' AND e1.src_label='SalesOrderItem' AND e1.dst_label='DeliveryItem'
    GROUP BY sales_order_id
  `).all();
  const billedMap = {};
  for (const r of billedRows) billedMap[r.sales_order_id] = r.billing_doc_count;

  const deliveredNotBilled = Object.entries(deliveredMap)
    .filter(([soId, delCnt]) => delCnt > 0 && !billedMap[soId])
    .map(([soId]) => soId)
    .sort()
    .slice(0, 50);

  const billedNotTraceableRows = db.prepare(`
    WITH billing_delivery AS (
      SELECT
        substr(e3.src_id, 1, length(e3.src_id)) AS billing_document_id,
        e2.src_id AS delivery_item_id
      FROM edges e1
      JOIN edges e2
        ON e2.rel_type='BILLED_AS' AND e2.src_label='DeliveryItem' AND e2.dst_label='BillingItem' AND e2.dst_id=e1.dst_id
      JOIN edges e3
        ON e3.rel_type='HAS_ITEM' AND e3.src_label='BillingDocument' AND e3.dst_label='BillingItem' AND e3.dst_id=e1.dst_id
      WHERE e1.rel_type='HAS_ITEM' AND e1.src_label='BillingDocument' AND e1.dst_label='BillingItem'
    ),
    delivery_with_sales AS (
      SELECT DISTINCT bd.billing_document_id
      FROM billing_delivery bd
      JOIN edges e
        ON e.rel_type='FULFILLS' AND e.src_label='SalesOrderItem' AND e.dst_label='DeliveryItem' AND e.dst_id=bd.delivery_item_id
    )
    SELECT b.billing_document_id
    FROM (
      SELECT DISTINCT src_id AS billing_document_id
      FROM edges
      WHERE src_label='BillingDocument' AND rel_type='HAS_ITEM' AND dst_label='BillingItem'
    ) b
    LEFT JOIN delivery_with_sales dws ON dws.billing_document_id=b.billing_document_id
    WHERE dws.billing_document_id IS NULL
    ORDER BY b.billing_document_id
  `).all();
  const billedNotTraceable = billedNotTraceableRows.map(r => r.billing_document_id).slice(0, 50);

  return {
    delivered_not_billed_sales_orders: deliveredNotBilled,
    billed_but_untraceable_billing_documents: billedNotTraceable,
    highlighted_nodes: [
      ...deliveredNotBilled.map(x => ({ label: "SalesOrder", node_id: x })),
      ...billedNotTraceable.map(x => ({ label: "BillingDocument", node_id: x })),
    ],
  };
}
