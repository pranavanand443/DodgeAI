from __future__ import annotations

import argparse
import json
import os
from typing import Any

import sys

# Allow `from app.db import ...` when running this script directly.
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.db import open_graph_db


def norm_int_str(v: Any) -> str:
    if v is None:
        return ""
    s = str(v).strip()
    if s == "":
        return s
    try:
        return str(int(s))
    except Exception:
        # Fallback: strip leading zeros
        return s.lstrip("0") or "0"


def iter_jsonl_files(dir_path: str) -> list[str]:
    if not os.path.isdir(dir_path):
        return []
    out: list[str] = []
    for fn in os.listdir(dir_path):
        if fn.endswith(".jsonl"):
            out.append(os.path.join(dir_path, fn))
    out.sort()
    return out


def ingest(dataset_path: str, db_path: str) -> None:
    dataset_path = os.path.abspath(dataset_path)
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    db = open_graph_db(db_path)

    # Speed: wrap in a long transaction.
    cur = db.conn.cursor()
    cur.execute("BEGIN;")

    def up_node(label: str, node_id: str, props: dict[str, Any]) -> None:
        db.upsert_node(label, node_id, props)

    def up_edge(src_label: str, src_id: str, rel_type: str, dst_label: str, dst_id: str, props: dict[str, Any] | None = None) -> None:
        db.upsert_edge(src_label, src_id, rel_type, dst_label, dst_id, props)

    # ---- Sales Order Headers -> SalesOrder + Customer edges ----
    so_hdr_dir = os.path.join(dataset_path, "sales_order_headers")
    for f in iter_jsonl_files(so_hdr_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                so = str(r["salesOrder"])
                sold_to = str(r.get("soldToParty") or "")
                if sold_to:
                    up_node("Customer", sold_to, {"soldToParty": sold_to, **{k: v for k, v in r.items() if k != "salesOrder"}})
                    up_edge("Customer", sold_to, "PLACES", "SalesOrder", so, None)
                up_node("SalesOrder", so, r)

    # ---- Sales Order Items -> SalesOrderItem + Product + edges ----
    so_item_dir = os.path.join(dataset_path, "sales_order_items")
    for f in iter_jsonl_files(so_item_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                so = str(r["salesOrder"])
                so_item = norm_int_str(r["salesOrderItem"])
                so_item_id = f"{so}:{so_item}"
                up_node("SalesOrderItem", so_item_id, r)

                # Link back to parent sales order.
                up_edge("SalesOrder", so, "HAS_ITEM", "SalesOrderItem", so_item_id)

                material = str(r.get("material") or "")
                if material:
                    # Product node keyed by material.
                    up_node("Product", material, r)
                    up_edge("SalesOrderItem", so_item_id, "FOR_PRODUCT", "Product", material)

    # ---- Deliveries Headers -> Delivery ----
    del_hdr_dir = os.path.join(dataset_path, "outbound_delivery_headers")
    for f in iter_jsonl_files(del_hdr_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                delivery_doc = str(r["deliveryDocument"])
                up_node("Delivery", delivery_doc, r)

    # ---- Delivery Items -> DeliveryItem + Plant edges + FULFILLS from SOItem ----
    del_item_dir = os.path.join(dataset_path, "outbound_delivery_items")
    for f in iter_jsonl_files(del_item_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                delivery_doc = str(r["deliveryDocument"])
                delivery_item = norm_int_str(r["deliveryDocumentItem"])
                delivery_item_id = f"{delivery_doc}:{delivery_item}"
                up_node("DeliveryItem", delivery_item_id, r)

                up_edge("Delivery", delivery_doc, "HAS_ITEM", "DeliveryItem", delivery_item_id)

                plant = str(r.get("plant") or "")
                if plant:
                    # Plant nodes may be enriched later by plants/*.jsonl.
                    up_node("Plant", plant, {"plant": plant})
                    up_edge("DeliveryItem", delivery_item_id, "AT_PLANT", "Plant", plant, None)

                # Reference back to sales order.
                ref_so = str(r.get("referenceSdDocument") or "")
                ref_so_item_raw = r.get("referenceSdDocumentItem")
                if ref_so and ref_so_item_raw is not None:
                    ref_so_item = norm_int_str(ref_so_item_raw)
                    ref_so_item_id = f"{ref_so}:{ref_so_item}"
                    up_edge("SalesOrderItem", ref_so_item_id, "FULFILLS", "DeliveryItem", delivery_item_id)

    # ---- Billing Document Headers -> BillingDocument ----
    bill_hdr_dir = os.path.join(dataset_path, "billing_document_headers")
    for f in iter_jsonl_files(bill_hdr_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                billing_doc = str(r["billingDocument"])
                up_node("BillingDocument", billing_doc, r)

    # ---- Billing Items -> BillingItem + Product + BILLED_AS from DeliveryItem ----
    bill_item_dir = os.path.join(dataset_path, "billing_document_items")
    for f in iter_jsonl_files(bill_item_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                billing_doc = str(r["billingDocument"])
                billing_item = norm_int_str(r["billingDocumentItem"])
                billing_item_id = f"{billing_doc}:{billing_item}"
                up_node("BillingItem", billing_item_id, r)

                up_edge("BillingDocument", billing_doc, "HAS_ITEM", "BillingItem", billing_item_id)

                material = str(r.get("material") or "")
                if material:
                    up_node("Product", material, r)
                    up_edge("BillingItem", billing_item_id, "FOR_PRODUCT", "Product", material)

                # Reference back to delivery doc/item.
                ref_del = str(r.get("referenceSdDocument") or "")
                ref_del_item_raw = r.get("referenceSdDocumentItem")
                if ref_del and ref_del_item_raw is not None:
                    ref_del_item = norm_int_str(ref_del_item_raw)
                    ref_del_item_id = f"{ref_del}:{ref_del_item}"
                    up_edge("DeliveryItem", ref_del_item_id, "BILLED_AS", "BillingItem", billing_item_id)

    # ---- Journal Entry Items -> JournalEntry + BillingDocument HAS_JOURNAL_ENTRY ----
    journal_dir = os.path.join(dataset_path, "journal_entry_items_accounts_receivable")
    for f in iter_jsonl_files(journal_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                accounting_doc = str(r["accountingDocument"])
                journal_entry_id = accounting_doc
                up_node("JournalEntry", journal_entry_id, r)

                billing_doc = r.get("referenceDocument")
                if billing_doc:
                    billing_doc = str(billing_doc)
                    up_edge("BillingDocument", billing_doc, "HAS_JOURNAL_ENTRY", "JournalEntry", journal_entry_id)

    # ---- Payments -> Payment + Customer edges ----
    pay_dir = os.path.join(dataset_path, "payments_accounts_receivable")
    for f in iter_jsonl_files(pay_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                company_code = str(r.get("companyCode") or "")
                fiscal_year = str(r.get("fiscalYear") or "")
                accounting_doc = str(r.get("accountingDocument") or "")
                accounting_item = norm_int_str(r.get("accountingDocumentItem") or "0")
                payment_id = f"{company_code}:{fiscal_year}:{accounting_doc}:{accounting_item}"
                up_node("Payment", payment_id, r)

                customer = str(r.get("customer") or "")
                if customer:
                    up_edge("Customer", customer, "RECEIVES_PAYMENT", "Payment", payment_id)

    # ---- Enrichment: business partner -> Customer ----
    bp_dir = os.path.join(dataset_path, "business_partners")
    for f in iter_jsonl_files(bp_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                bp = str(r["businessPartner"])
                # Keep only stable props for UI.
                props = {
                    "businessPartner": bp,
                    "businessPartnerFullName": r.get("businessPartnerFullName"),
                    "businessPartnerName": r.get("businessPartnerName"),
                    "businessPartnerGrouping": r.get("businessPartnerGrouping"),
                    "businessPartnerCategory": r.get("businessPartnerCategory"),
                    "businessPartnerIsBlocked": r.get("businessPartnerIsBlocked"),
                    "isMarkedForArchiving": r.get("isMarkedForArchiving"),
                }
                up_node("Customer", bp, {**props})

    # ---- Enrichment: addresses ----
    addr_dir = os.path.join(dataset_path, "business_partner_addresses")
    for f in iter_jsonl_files(addr_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                bp = str(r["businessPartner"])
                address_id = str(r["addressId"])
                up_node("Address", address_id, r)
                up_edge("Customer", bp, "HAS_ADDRESS", "Address", address_id)

    # ---- Enrichment: plants ----
    plants_dir = os.path.join(dataset_path, "plants")
    for f in iter_jsonl_files(plants_dir):
        with open(f, "r") as fh:
            for line in fh:
                if not line.strip():
                    continue
                r = json.loads(line)
                plant = str(r["plant"])
                up_node("Plant", plant, r)

    cur.execute("COMMIT;")


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest sap-o2c-data JSONL into a SQLite-backed graph.")
    parser.add_argument("--dataset-path", required=True, help="Path to sap-o2c-data folder")
    parser.add_argument("--db-path", required=False, default=None, help="Output sqlite path (default: backend/data/graph.sqlite3)")
    args = parser.parse_args()

    dataset_path = args.dataset_path
    if args.db_path:
        db_path = args.db_path
    else:
        db_path = os.path.join(os.path.dirname(__file__), "..", "data", "graph.sqlite3")
        db_path = os.path.abspath(db_path)

    ingest(dataset_path=dataset_path, db_path=db_path)
    print(f"Ingestion complete. Graph DB at: {db_path}")


if __name__ == "__main__":
    main()

