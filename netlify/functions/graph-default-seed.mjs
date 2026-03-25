import { getDb } from "./shared/db.mjs";

export default async (req) => {
  try {
    const db = getDb();
    let row = db.prepare("SELECT node_id FROM nodes WHERE label='BillingDocument' LIMIT 1").get();
    if (row) {
      return Response.json({ label: "BillingDocument", node_id: String(row.node_id) });
    }
    row = db.prepare("SELECT node_id FROM nodes WHERE label='SalesOrder' LIMIT 1").get();
    if (row) {
      return Response.json({ label: "SalesOrder", node_id: String(row.node_id) });
    }
    return Response.json({ error: "Graph DB has no nodes to seed." }, { status: 500 });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
};

export const config = { path: "/api/graph/default_seed", method: "GET" };
