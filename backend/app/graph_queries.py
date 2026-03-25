from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from typing import Any

from .db import GraphDB


def _id_before_colon(node_id: str) -> str:
    if ":" not in node_id:
        return node_id
    return node_id.split(":", 1)[0]


def top_products_by_billing_documents(db: GraphDB, top_n: int) -> dict[str, Any]:
    """
    Product = material from order/billing items.
    Compute distinct billing documents per product.
    """
    # BillingDocument -HAS_ITEM-> BillingItem -FOR_PRODUCT-> Product
    sql = """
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
    LIMIT ?;
    """
    rows = db.conn.execute(sql, (top_n,)).fetchall()
    results = [{"product_id": r["product_id"], "billing_document_count": int(r["billing_document_count"])} for r in rows]
    return {"top_products": results}


def trace_billing_document_flow(db: GraphDB, billing_document_id: str) -> dict[str, Any]:
    # JournalEntry: BillingDocument -HAS_JOURNAL_ENTRY-> JournalEntry
    journal_sql = """
    SELECT dst_id
    FROM edges
    WHERE src_label='BillingDocument'
      AND src_id=?
      AND rel_type='HAS_JOURNAL_ENTRY'
      AND dst_label='JournalEntry';
    """
    journal_rows = db.conn.execute(journal_sql, (billing_document_id,)).fetchall()
    journal_entries = [r["dst_id"] for r in journal_rows]

    # Deliveries: BillingDocument -HAS_ITEM-> BillingItem <-BILLED_AS- DeliveryItem
    delivery_sql = """
    SELECT
      DISTINCT ditem.dst_id AS billing_item_id,
      ditem.src_id AS delivery_item_id
    FROM edges e_bh
    JOIN edges e_billed
      ON e_billed.rel_type='BILLED_AS'
     AND e_billed.src_label='DeliveryItem'
     AND e_billed.dst_label='BillingItem'
     AND e_billed.dst_id=e_bh.dst_id
    JOIN edges ditem
      ON ditem.rel_type='BILLED_AS'
     AND ditem.src_label='DeliveryItem'
     AND ditem.dst_label='BillingItem'
     AND ditem.dst_id=e_bh.dst_id
    WHERE e_bh.rel_type='HAS_ITEM'
      AND e_bh.src_label='BillingDocument'
      AND e_bh.src_id=?
      AND e_bh.dst_label='BillingItem';
    """
    # The SQL above is over-complicated; we'll use a simpler set-based query.
    # Fetch all BillingItem ids for the billing document, then fetch related delivery items.
    billing_item_rows = db.conn.execute(
        """
        SELECT dst_id
        FROM edges
        WHERE src_label='BillingDocument'
          AND src_id=?
          AND rel_type='HAS_ITEM'
          AND dst_label='BillingItem';
        """,
        (billing_document_id,),
    ).fetchall()
    billing_item_ids = [r["dst_id"] for r in billing_item_rows]

    delivery_items: list[str] = []
    if billing_item_ids:
        qmarks = ",".join(["?"] * len(billing_item_ids))
        rows = db.conn.execute(
            f"""
            SELECT DISTINCT src_id
            FROM edges
            WHERE rel_type='BILLED_AS'
              AND src_label='DeliveryItem'
              AND dst_label='BillingItem'
              AND dst_id IN ({qmarks});
            """,
            tuple(billing_item_ids),
        ).fetchall()
        delivery_items = [r["src_id"] for r in rows]

    # From DeliveryItem -> SalesOrderItem via Fulfilled edges (SalesOrderItem -FULFILLS-> DeliveryItem)
    delivery_doc_to_sales_orders: dict[str, set[str]] = {}
    all_sales_order_ids: set[str] = set()
    if delivery_items:
        qmarks = ",".join(["?"] * len(delivery_items))
        rows = db.conn.execute(
            f"""
            SELECT src_id AS sales_order_item_id, dst_id AS delivery_item_id
            FROM edges
            WHERE rel_type='FULFILLS'
              AND src_label='SalesOrderItem'
              AND dst_label='DeliveryItem'
              AND dst_id IN ({qmarks});
            """,
            tuple(delivery_items),
        ).fetchall()
        for r in rows:
            so_item_id = r["sales_order_item_id"]
            delivery_item_id = r["delivery_item_id"]
            so_doc = _id_before_colon(so_item_id)
            delivery_doc = _id_before_colon(delivery_item_id)
            delivery_doc_to_sales_orders.setdefault(delivery_doc, set()).add(so_doc)
            all_sales_order_ids.add(so_doc)

        # Ensure delivery documents exist even if we couldn't trace them to SO items.
        for d_item_id in delivery_items:
            delivery_doc = _id_before_colon(d_item_id)
            delivery_doc_to_sales_orders.setdefault(delivery_doc, set())

    # Provide a compact trace narrative.
    deliveries = [
        {"deliveryDocument": d, "salesOrders": sorted(list(delivery_doc_to_sales_orders.get(d, set())))}
        for d in sorted(delivery_doc_to_sales_orders.keys())
    ]

    highlighted = []
    highlighted.append({"label": "BillingDocument", "node_id": billing_document_id})
    for j in journal_entries:
        highlighted.append({"label": "JournalEntry", "node_id": j})
    for d in sorted(delivery_doc_to_sales_orders.keys()):
        highlighted.append({"label": "Delivery", "node_id": d})
    for so in sorted(all_sales_order_ids):
        highlighted.append({"label": "SalesOrder", "node_id": so})

    return {
        "billingDocument": billing_document_id,
        "deliveries": deliveries,
        "salesOrders": sorted(all_sales_order_ids),
        "journalEntries": journal_entries,
        "highlighted_nodes": highlighted,
    }


def broken_flow_analysis(db: GraphDB) -> dict[str, Any]:
    """
    1) Delivered but not billed: sales orders with deliveries but no billings traced from those deliveries.
    2) Billed but not traceable: billing docs that can't be linked back to any sales order via delivery items.
    """
    # Sales orders -> deliveries (via SalesOrderItem -FULFILLS-> DeliveryItem)
    delivered_sql = """
    SELECT
      substr(e.src_id, 1, instr(e.src_id, ':')-1) AS sales_order_id,
      COUNT(DISTINCT substr(e.dst_id, 1, instr(e.dst_id, ':')-1)) AS delivery_doc_count
    FROM edges e
    WHERE e.rel_type='FULFILLS'
      AND e.src_label='SalesOrderItem'
      AND e.dst_label='DeliveryItem'
    GROUP BY sales_order_id;
    """
    delivered_rows = db.conn.execute(delivered_sql).fetchall()
    delivered_map = {r["sales_order_id"]: int(r["delivery_doc_count"]) for r in delivered_rows if r["sales_order_id"] is not None}

    # Sales orders -> billings (via SOItem -> DeliveryItem -> BillingItem -> BillingDocument)
    billed_sql = """
    SELECT
      substr(e1.src_id, 1, instr(e1.src_id, ':')-1) AS sales_order_id,
      COUNT(DISTINCT e3.src_id) AS billing_doc_count
    FROM edges e1
    JOIN edges e2
      ON e2.rel_type='BILLED_AS'
     AND e2.src_label='DeliveryItem'
     AND e2.dst_label='BillingItem'
     AND e2.src_id=e1.dst_id
    JOIN edges e3
      ON e3.rel_type='HAS_ITEM'
     AND e3.src_label='BillingDocument'
     AND e3.dst_label='BillingItem'
     AND e3.dst_id=e2.dst_id
    WHERE e1.rel_type='FULFILLS'
      AND e1.src_label='SalesOrderItem'
      AND e1.dst_label='DeliveryItem'
    GROUP BY sales_order_id;
    """
    billed_rows = db.conn.execute(billed_sql).fetchall()
    billed_map = {r["sales_order_id"]: int(r["billing_doc_count"]) for r in billed_rows}

    delivered_not_billed = [
        so_id for so_id, del_cnt in delivered_map.items() if del_cnt > 0 and billed_map.get(so_id, 0) == 0
    ]
    delivered_not_billed.sort()

    # Billed but not traceable: billing docs that have delivery items billed, but none trace back to sales order items.
    # We test existence of any Fulfilled edge from SalesOrderItem to those delivery items.
    billed_traceable_sql = """
    WITH billing_delivery AS (
      SELECT
        substr(e3.src_id, 1, length(e3.src_id)) AS billing_document_id,
        e2.src_id AS delivery_item_id
      FROM edges e1
      JOIN edges e2
        ON e2.rel_type='BILLED_AS'
       AND e2.src_label='DeliveryItem'
       AND e2.dst_label='BillingItem'
       AND e2.dst_id=e1.dst_id
      JOIN edges e3
        ON e3.rel_type='HAS_ITEM'
       AND e3.src_label='BillingDocument'
       AND e3.dst_label='BillingItem'
       AND e3.dst_id=e1.dst_id
      WHERE e1.rel_type='HAS_ITEM'
        AND e1.src_label='BillingDocument'
        AND e1.dst_label='BillingItem'
    ),
    delivery_with_sales AS (
      SELECT DISTINCT bd.billing_document_id
      FROM billing_delivery bd
      JOIN edges e
        ON e.rel_type='FULFILLS'
       AND e.src_label='SalesOrderItem'
       AND e.dst_label='DeliveryItem'
       AND e.dst_id=bd.delivery_item_id
    )
    SELECT b.billing_document_id
    FROM (
      SELECT DISTINCT src_id AS billing_document_id
      FROM edges
      WHERE src_label='BillingDocument' AND rel_type='HAS_ITEM' AND dst_label='BillingItem'
    ) b
    LEFT JOIN delivery_with_sales dws
      ON dws.billing_document_id=b.billing_document_id
    WHERE dws.billing_document_id IS NULL
    ORDER BY b.billing_document_id;
    """
    billed_not_traceable_rows = db.conn.execute(billed_traceable_sql).fetchall()
    billed_not_traceable = [r["billing_document_id"] for r in billed_not_traceable_rows]

    return {
        "delivered_not_billed_sales_orders": delivered_not_billed[:50],
        "billed_but_untraceable_billing_documents": billed_not_traceable[:50],
        "highlighted_nodes": [
            *[{"label": "SalesOrder", "node_id": x} for x in delivered_not_billed[:50]],
            *[{"label": "BillingDocument", "node_id": x} for x in billed_not_traceable[:50]],
        ],
    }

