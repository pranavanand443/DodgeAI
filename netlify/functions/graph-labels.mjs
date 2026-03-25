import { getDb, countNodesByLabel } from "./shared/db.mjs";

export default async (req) => {
  try {
    const db = getDb();
    const counts = countNodesByLabel(db);
    return Response.json({ labels: Object.keys(counts).sort(), counts });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
};

export const config = { path: "/api/graph/labels", method: "GET" };
