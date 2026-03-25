import { getDb, ALLOWED_LABELS, nodeExists, getNode } from "./shared/db.mjs";

export default async (req, context) => {
  try {
    const { label, node_id } = context.params;
    if (!ALLOWED_LABELS.includes(label)) {
      return Response.json({ error: "Invalid label for this dataset." }, { status: 400 });
    }
    const db = getDb();
    const node = getNode(db, label, node_id);
    if (!node) {
      return Response.json({ error: "Node not found in dataset." }, { status: 404 });
    }
    return Response.json({ label, node_id, props: node });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
};

export const config = { path: "/api/graph/node/:label/:node_id", method: "GET" };
