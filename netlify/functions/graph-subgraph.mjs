import { getDb, ALLOWED_LABELS, nodeExists, getNode, iterNeighbors } from "./shared/db.mjs";

export default async (req) => {
  try {
    const body = await req.json();
    const { label, node_id, depth = 1, max_nodes = 200, max_edges = 400 } = body;

    if (!ALLOWED_LABELS.includes(label)) {
      return Response.json({ error: "Invalid label for this dataset." }, { status: 400 });
    }

    const db = getDb();
    if (!nodeExists(db, label, node_id)) {
      return Response.json({ error: "Node not found in dataset." }, { status: 404 });
    }

    const visitedNodes = new Set();
    visitedNodes.add(`${label}:${node_id}`);
    const visitedEdges = new Set();
    let frontier = [{ label, node_id }];
    const nodesPayload = new Map();
    const edgesPayload = [];

    function addNode(lbl, nid) {
      const key = `${lbl}:${nid}`;
      if (nodesPayload.has(key)) return;
      const node = getNode(db, lbl, nid) || { _label: lbl, _id: nid };
      nodesPayload.set(key, { label: lbl, node_id: nid, props: node });
    }

    addNode(label, node_id);

    for (let d = 0; d < depth; d++) {
      if (!frontier.length) break;
      const nextFrontier = [];
      for (const { label: lbl, node_id: nid } of frontier) {
        const maxNeighborsPerNode = Math.max(50, Math.floor(max_edges / Math.max(1, frontier.length)));
        const neighbors = iterNeighbors(db, lbl, nid, maxNeighborsPerNode);

        for (const e of neighbors) {
          const edgeKey = `${e.src.label}:${e.src.node_id}|${e.rel_type}|${e.dst.label}:${e.dst.node_id}`;
          if (!visitedEdges.has(edgeKey)) {
            visitedEdges.add(edgeKey);
            if (edgesPayload.length < max_edges) {
              edgesPayload.push({
                source: `${e.src.label}:${e.src.node_id}`,
                target: `${e.dst.label}:${e.dst.node_id}`,
                rel_type: e.rel_type,
              });
            }

            for (const n of [e.src, e.dst]) {
              const nkey = `${n.label}:${n.node_id}`;
              if (!visitedNodes.has(nkey)) {
                visitedNodes.add(nkey);
                nextFrontier.push(n);
                addNode(n.label, n.node_id);
                if (visitedNodes.size >= max_nodes) break;
              }
            }
          }
          if (visitedNodes.size >= max_nodes || edgesPayload.length >= max_edges) break;
        }
        if (visitedNodes.size >= max_nodes || edgesPayload.length >= max_edges) break;
      }
      frontier = nextFrontier;
    }

    const nodes = [];
    for (const [key, val] of nodesPayload) {
      nodes.push({ id: key, ...val });
    }

    return Response.json({ nodes, edges: edgesPayload });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
};

export const config = { path: "/api/graph/subgraph", method: "POST" };
