const $status = document.getElementById("status");
const $labelSelect = document.getElementById("labelSelect");
const $nodeIdInput = document.getElementById("nodeIdInput");
const $loadBtn = document.getElementById("loadBtn");
const $resetBtn = document.getElementById("resetBtn");
const $cy = document.getElementById("cy");
const $graphCanvas = document.getElementById("graphCanvas");
const graphCtx = $graphCanvas ? $graphCanvas.getContext("2d") : null;
const $subgraphMeta = document.getElementById("subgraphMeta");
const $inspector = document.getElementById("inspector");
const $inspectorEmpty = document.getElementById("inspectorEmpty");
const $messages = document.getElementById("messages");

let cy = null;
let canvasNodes = new Map(); // `${label}:${node_id}` -> {x,y,node}
let lastSubgraphData = null;

function createCytoscape() {
  if (cy) return cy;
  if (typeof window.cytoscape === "undefined") {
    $status.textContent =
      "Graph visualization unavailable (cytoscape not loaded). Buttons and chat still work.";
    return null;
  }

  try {
    cy = cytoscape({
      container: $cy,
      elements: [],
      style: [
        {
          selector: "node",
          style: {
            "background-color": "#4da3ff",
            "label": (ele) => ele.data("label"),
            "color": "#e7eefc",
            "font-size": 11,
            "text-wrap": "wrap",
            "text-max-width": 90,
            "width": 14,
            "height": 14,
          },
        },
        {
          selector: "node.highlight",
          style: {
            "background-color": "#ff6b6b",
            "border-width": 3,
            "border-color": "#ff6b6b",
            "width": 18,
            "height": 18,
          },
        },
        {
          selector: "edge",
          style: {
            "width": 1,
            "line-color": "rgba(255,255,255,0.28)",
            "target-arrow-color": "rgba(255,255,255,0.28)",
            "target-arrow-shape": "triangle",
            "curve-style": "bezier",
            "label": (ele) => ele.data("rel_type"),
            "font-size": 8,
            "text-background-opacity": 0.7,
            "text-background-color": "rgba(0,0,0,0.5)",
            "text-background-padding": 2,
            "text-rotation": "autorotate",
          },
        },
      ],
      layout: { name: "cose" },
      userZoomingEnabled: true,
      userPanningEnabled: true,
    });

    cy.on("tap", "node", (evt) => {
      const node = evt.target;
      const id = node.id(); // `${label}:${node_id}`
      const [label, nodeId] = id.split(":", 2);
      loadInspector(label, nodeId);
    });
    return cy;
  } catch (e) {
    $status.textContent = "Graph visualization init failed; showing data in inspector.";
    console.error(e);
    return null;
  }
}

function clearGraph() {
  if (cy) {
    cy.elements().remove();
    cy.layout({ name: "cose" }).run();
    return;
  }
  // Cytoscape unavailable; clear canvas.
  showCanvas(false);
  if (graphCtx && $graphCanvas) {
    graphCtx.clearRect(0, 0, $graphCanvas.width, $graphCanvas.height);
  }
  lastSubgraphData = null;
  if ($inspector) {
    $inspector.textContent = "";
  }
  canvasNodes = new Map();
  if ($subgraphMeta) $subgraphMeta.textContent = "";
}

function showCanvas(show) {
  if (!$graphCanvas) return;
  $graphCanvas.style.display = show ? "block" : "none";
  if (show && graphCtx) {
    graphCtx.clearRect(0, 0, $graphCanvas.width, $graphCanvas.height);
  }
}

function drawSubgraphOnCanvas(data, highlightedNodes = []) {
  if (!$graphCanvas || !graphCtx) return;

  showCanvas(true);
  lastSubgraphData = data;

  // Build highlight lookup.
  const highlightSet = new Set();
  for (const n of highlightedNodes) {
    highlightSet.add(`${n.label}:${n.node_id}`);
  }

  graphCtx.clearRect(0, 0, $graphCanvas.width, $graphCanvas.height);

  const nodes = data.nodes || [];
  const edges = data.edges || [];

  // Assign deterministic positions on a circle.
  const W = $graphCanvas.width;
  const H = $graphCanvas.height;
  const cx = W / 2;
  const cy0 = H / 2;

  const count = nodes.length || 1;
  const radius = Math.min(W, H) * 0.35;
  const step = (Math.PI * 2) / count;

  canvasNodes = new Map();
  const idToPos = new Map();

  nodes.forEach((n, i) => {
    const angle = i * step;
    const x = cx + Math.cos(angle) * radius;
    const y = cy0 + Math.sin(angle) * radius;
    const nodeId = n.id || `${n.label}:${n.node_id}`;
    idToPos.set(nodeId, { x, y });
    canvasNodes.set(nodeId, { x, y, r: 14, node: n });
  });

  // Draw edges first.
  graphCtx.lineWidth = 1;
  graphCtx.strokeStyle = "rgba(255,255,255,0.28)";
  for (const e of edges) {
    const s = e.source;
    const t = e.target;
    const sp = idToPos.get(s);
    const tp = idToPos.get(t);
    if (!sp || !tp) continue;
    graphCtx.beginPath();
    graphCtx.moveTo(sp.x, sp.y);
    graphCtx.lineTo(tp.x, tp.y);
    graphCtx.stroke();
  }

  // Draw nodes on top.
  const baseR = 14;
  for (const n of nodes) {
    const nodeId = n.id || `${n.label}:${n.node_id}`;
    const pos = idToPos.get(nodeId);
    if (!pos) continue;

    const isHighlighted = highlightSet.has(nodeId);
    const r = isHighlighted ? 18 : baseR;
    if (canvasNodes.has(nodeId)) {
      const entry = canvasNodes.get(nodeId);
      entry.r = r;
      canvasNodes.set(nodeId, entry);
    }

    graphCtx.beginPath();
    graphCtx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
    graphCtx.fillStyle = isHighlighted ? "rgba(255,107,107,0.45)" : "rgba(77,163,255,0.35)";
    graphCtx.fill();
    graphCtx.lineWidth = isHighlighted ? 3 : 1;
    graphCtx.strokeStyle = isHighlighted ? "rgba(255,107,107,0.95)" : "rgba(77,163,255,0.8)";
    graphCtx.stroke();

    // Labels
    graphCtx.fillStyle = "rgba(231,238,252,0.98)";
    graphCtx.font = "11px sans-serif";
    const label = `${n.label}`;
    const nodeIdText = `${n.node_id}`;
    graphCtx.textAlign = "center";
    graphCtx.fillText(label, pos.x, pos.y - 20);
    graphCtx.font = "10px sans-serif";
    graphCtx.fillText(nodeIdText, pos.x, pos.y + 35);
  }

  if ($subgraphMeta) {
    const nodeCount = nodes.length;
    const edgeCount = edges.length;
    const hiCount = highlightedNodes ? highlightedNodes.length : 0;
    $subgraphMeta.textContent = `Nodes: ${nodeCount} | Edges: ${edgeCount} | Highlighted: ${hiCount}`;
  }
}

function renderSubgraph(data) {
  const maybeCy = createCytoscape();
  if (!maybeCy) {
    // Cytoscape isn't available; still draw to canvas so graph is visible.
    drawSubgraphOnCanvas(data, []);
    lastSubgraphData = data;
    $inspectorEmpty.style.display = "none";
    $inspector.textContent = "";
    return;
  }

  showCanvas(false);
  cy.elements().remove();

  const elements = [];
  for (const n of data.nodes) {
    elements.push({
      data: {
        id: n.id,
        label: `${n.label}\n${n.node_id}`,
      },
    });
  }
  for (const e of data.edges) {
    elements.push({
      data: {
        id: `${e.source}__${e.rel_type}__${e.target}`,
        source: e.source,
        target: e.target,
        rel_type: e.rel_type,
      },
    });
  }
  cy.add(elements);
  cy.layout({ name: "cose", animate: false }).run();
  $inspectorEmpty.style.display = "block";
  $inspector.textContent = "";

  if ($subgraphMeta) {
    $subgraphMeta.textContent = `Nodes: ${data.nodes.length} | Edges: ${data.edges.length}`;
  }
}

function highlightNodes(highlighted) {
  if (!cy) {
    if (!lastSubgraphData) return;
    drawSubgraphOnCanvas(lastSubgraphData, highlighted || []);
    return;
  }
  cy.nodes().removeClass("highlight");
  if (!highlighted) return;
  for (const n of highlighted) {
    const id = `${n.label}:${n.node_id}`;
    const ele = cy.getElementById(id);
    if (ele && ele.nonempty()) ele.addClass("highlight");
  }
}

async function loadInspector(label, nodeId) {
  $inspectorEmpty.style.display = "none";
  $inspector.textContent = "Loading...";
  try {
    const resp = await fetch(`/api/graph/node/${encodeURIComponent(label)}/${encodeURIComponent(nodeId)}`);
    if (!resp.ok) throw new Error(await resp.text());
    const data = await resp.json();
    $inspector.textContent = JSON.stringify(data.props, null, 2);
  } catch (e) {
    $inspector.textContent = `Failed to load node: ${e.message || e}`;
  }
}

async function loadLabels() {
  try {
    const resp = await fetch("/api/graph/labels");
    if (!resp.ok) throw new Error(await resp.text());
    const data = await resp.json();
    $status.textContent = "Ready";

    $labelSelect.innerHTML = "";
    for (const label of data.labels) {
      const opt = document.createElement("option");
      opt.value = label;
      opt.textContent = `${label} (${data.counts[label] || 0})`;
      $labelSelect.appendChild(opt);
    }
  } catch (e) {
    $status.textContent = "Graph DB not found. Please run ingestion first.";
    console.error(e);
  }
}

async function loadSubgraph() {
  createCytoscape();
  const label = $labelSelect.value;
  const nodeId = ($nodeIdInput.value || "").trim();
  if (!nodeId) {
    alert("Please provide a node id.");
    return;
  }

  $status.textContent = "Loading subgraph...";
  $loadBtn.disabled = true;
  $resetBtn.disabled = true;
  try {
    const resp = await fetch("/api/graph/subgraph", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label,
        node_id: nodeId,
        depth: 2,
        max_nodes: 250,
        max_edges: 500,
      }),
    });
    if (!resp.ok) throw new Error(await resp.text());
    const data = await resp.json();
    renderSubgraph(data);
    highlightNodes([]);
    $status.textContent = "Ready";
  } catch (e) {
    $status.textContent = "Failed to load subgraph.";
    alert(e.message || e);
    console.error(e);
  } finally {
    $loadBtn.disabled = false;
    $resetBtn.disabled = false;
  }
}

function addMessage(role, text) {
  const el = document.createElement("div");
  el.className = `msg ${role === "user" ? "user" : "assistant"}`;
  el.textContent = text;
  el.style.whiteSpace = "pre-wrap";
  $messages.appendChild(el);
  $messages.scrollTop = $messages.scrollHeight;
}

async function sendChat(message) {
  addMessage("user", message);
  const userMsg = message;
  const respEl = document.createElement("div");
  respEl.className = "msg assistant";
  respEl.textContent = "Thinking...";
  $messages.appendChild(respEl);
  $messages.scrollTop = $messages.scrollHeight;

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: userMsg }),
    });
    if (!resp.ok) throw new Error(await resp.text());
    const data = await resp.json();
    respEl.textContent = data.answer || "No answer.";
    highlightNodes(data.highlighted_nodes || []);
  } catch (e) {
    respEl.textContent = `Chat failed: ${e.message || e}`;
    console.error(e);
  }
}

function wireUI() {
  $loadBtn.addEventListener("click", loadSubgraph);
  $resetBtn.addEventListener("click", () => {
    clearGraph();
    $inspectorEmpty.style.display = "block";
    $inspector.textContent = "";
    $messages.innerHTML = "";
    highlightNodes([]);
    if ($subgraphMeta) $subgraphMeta.textContent = "";
  });

  const $chatForm = document.getElementById("chatForm");
  const $chatInput = document.getElementById("chatInput");
  $chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const msg = ($chatInput.value || "").trim();
    if (!msg) return;
    $chatInput.value = "";
    sendChat(msg);
  });

  // Quick prompt chips.
  const chips = document.querySelectorAll(".chip[data-prompt]");
  for (const chip of chips) {
    chip.addEventListener("click", () => {
      const prompt = chip.getAttribute("data-prompt") || "";
      if (!prompt) return;
      sendChat(prompt);
    });
  }
}

async function init() {
  wireUI();
  await loadLabels();
  // Attempt visualization last, so the rest of the UI still works if cytoscape fails to load.
  createCytoscape();

  // Canvas node click -> inspector.
  if ($graphCanvas) {
    $graphCanvas.addEventListener("click", (evt) => {
      if (!canvasNodes || canvasNodes.size === 0) return;
      const rect = $graphCanvas.getBoundingClientRect();
      const sx = $graphCanvas.width / rect.width;
      const sy = $graphCanvas.height / rect.height;
      const x = (evt.clientX - rect.left) * sx;
      const y = (evt.clientY - rect.top) * sy;

      let bestId = null;
      let bestDist = Infinity;
      for (const [id, entry] of canvasNodes.entries()) {
        const dx = entry.x - x; 
        const dy = entry.y - y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= (entry.r || 14) + 2 && dist < bestDist) {
          bestDist = dist;
          bestId = id;
        }
      }
      if (!bestId) return;
      const node = canvasNodes.get(bestId).node;
      const label = node.label;
      const nodeId = node.node_id;
      loadInspector(label, nodeId);
    });
  }
}

init();

