const $graphArea = document.getElementById("graphArea");
const $graphControls = document.getElementById("graphControls");
const $minimizeControls = document.getElementById("minimizeControls");
const $toggleGranular = document.getElementById("toggleGranular");

const $cyContainer = document.getElementById("cy");
const $graphCanvas = document.getElementById("graphCanvas");
const $tooltip = document.getElementById("tooltip");

const $messages = document.getElementById("messages");
const $waitingCard = document.getElementById("waitingCard");
const $chatForm = document.getElementById("chatForm");
const $chatInput = document.getElementById("chatInput");

const $minimap = document.getElementById("minimap");
const $minimapCanvas = document.getElementById("minimapCanvas");
const minimapCtx = $minimapCanvas ? $minimapCanvas.getContext("2d") : null;

let cy = null;
let lastSubgraphData = null;
let nodeById = new Map(); // cytoscape node id => {label,node_id,props}

let canvasNodes = new Map(); // node id => {x,y,r,color,props,label,node_id}
let canvasSize = { w: 1000, h: 680 };

function nodeColor(label) {
  const map = {
    SalesOrder: "#4da3ff",
    SalesOrderItem: "#6fd3ff",
    Delivery: "#4ee59a",
    DeliveryItem: "#a7f3d0",
    BillingDocument: "#ffcc66",
    BillingItem: "#ffe9b5",
    JournalEntry: "#b28dff",
    Payment: "#ff7a9e",
    Customer: "#9fb0d0",
    Product: "#5eead4",
    Plant: "#60a5fa",
    Address: "#93c5fd",
  };
  return map[label] || "#4da3ff";
}

function edgeColor(relType) {
  const map = {
    FULFILLS: "#cbd5e1",
    BILLED_AS: "#f97316",
    HAS_ITEM: "#60a5fa",
    FOR_PRODUCT: "#34d399",
    HAS_JOURNAL_ENTRY: "#a78bfa",
    RECEIVES_PAYMENT: "#fb7185",
    PLACES: "#94a3b8",
    HAS_ADDRESS: "#93c5fd",
    AT_PLANT: "#22c55e",
  };
  return map[relType] || "rgba(99,102,241,0.35)";
}

function syncCanvasSize() {
  if (!$graphCanvas) return;
  const rect = $graphCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  canvasSize = { w, h };

  $graphCanvas.width = Math.floor(w * dpr);
  $graphCanvas.height = Math.floor(h * dpr);
  const ctx = $graphCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function clearTooltip() {
  if (!$tooltip) return;
  $tooltip.style.display = "none";
  $tooltip.innerHTML = "";
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showTooltipFromNode(nodeId, clientX, clientY) {
  if (!$tooltip) return;
  if (!nodeById.has(nodeId)) return;
  const node = nodeById.get(nodeId);
  const label = node.label;
  const nodeIdValue = node.node_id;
  const props = node.props || {};

  const entries = Object.entries(props)
    .filter(([k, v]) => !k.startsWith("_"))
    .filter(([k, v]) => v !== null && v !== undefined && v !== "")
    .slice(0, 16);

  const rows = entries
    .map(([k, v]) => {
      let vv = v;
      if (typeof vv === "object") vv = JSON.stringify(vv);
      return `<div class="tt-row"><span class="tt-key">${escapeHtml(k)}</span><span class="tt-val">${escapeHtml(vv)}</span></div>`;
    })
    .join("");

  $tooltip.innerHTML = `
    <div class="tt-title">${escapeHtml(label)}</div>
    <div class="tt-subtitle muted small">id: ${escapeHtml(nodeIdValue)}</div>
    <div class="tt-body">
      ${rows || `<div class="muted small">No metadata available</div>`}
    </div>
  `;

  $tooltip.style.display = "block";

  const rect = $graphArea ? $graphArea.getBoundingClientRect() : { left: 0, top: 0 };
  const pad = 14;
  let left = clientX - rect.left + pad;
  let top = clientY - rect.top + pad;

  // Clamp into viewport.
  const tipRect = $tooltip.getBoundingClientRect();
  const maxLeft = rect.width - tipRect.width - 10;
  const maxTop = rect.height - tipRect.height - 10;
  left = Math.max(10, Math.min(maxLeft, left));
  top = Math.max(10, Math.min(maxTop, top));

  $tooltip.style.left = `${left}px`;
  $tooltip.style.top = `${top}px`;
}

function createCytoscape() {
  if (cy) return cy;
  if (typeof window.cytoscape === "undefined") return null;
  cy = cytoscape({
    container: $cyContainer,
    elements: [],
    style: [
      {
        selector: "node",
        style: {
          "background-color": (ele) => ele.data("color"),
          "width": (ele) => {
            const d = ele.data("deg") || 0;
            return Math.min(18, 4 + d * 0.6);
          },
          "height": (ele) => {
            const d = ele.data("deg") || 0;
            return Math.min(18, 4 + d * 0.6);
          },
          label: "",
          "border-width": (ele) => (ele.hasClass("highlight") ? 3 : 0),
          "border-color": (ele) => (ele.hasClass("highlight") ? "#111827" : "#00000000"),
          "opacity": 0.95,
        },
      },
      {
        selector: "node.highlight",
        style: {
          "background-color": "#ff6b6b",
          "border-width": 3,
          "border-color": "#ff6b6b",
          "opacity": 1,
        },
      },
      {
        selector: "edge",
        style: {
          "line-color": (ele) => ele.data("color"),
          "target-arrow-shape": "none",
          width: 1,
          opacity: 0.55,
          "curve-style": "bezier",
        },
      },
    ],
    layout: { name: "cose" },
    userZoomingEnabled: true,
    userPanningEnabled: true,
    boxSelectionEnabled: false,
    minZoom: 0.1,
    maxZoom: 2,
  });

  cy.on("tap", "node", (evt) => {
    const nodeId = evt.target.id();
    const clientX = evt.originalEvent && evt.originalEvent.clientX ? evt.originalEvent.clientX : null;
    const clientY = evt.originalEvent && evt.originalEvent.clientY ? evt.originalEvent.clientY : null;
    showTooltipFromNode(nodeId, clientX || rectCenterX(), clientY || rectCenterY());
    highlightNodes([{ label: evt.target.data("label"), node_id: evt.target.data("node_id") }]);
  });

  // Hide tooltip when clicking empty space.
  cy.on("tap", (evt) => {
    if (evt.target === cy) clearTooltip();
  });

  return cy;
}

function rectCenterX() {
  const rect = $graphArea ? $graphArea.getBoundingClientRect() : { left: 0, width: 0 };
  return rect.left + rect.width / 2;
}

function rectCenterY() {
  const rect = $graphArea ? $graphArea.getBoundingClientRect() : { top: 0, height: 0 };
  return rect.top + rect.height / 2;
}

function showCanvas(show) {
  if (!$graphCanvas) return;
  $graphCanvas.style.display = show ? "block" : "none";
}

function highlightNodes(highlightedNodes) {
  const highlightSet = new Set();
  if (highlightedNodes && highlightedNodes.length) {
    for (const n of highlightedNodes) {
      highlightSet.add(`${n.label}:${n.node_id}`);
    }
  }

  // Canvas redraw.
  if (lastSubgraphData) {
    if (!cy) {
      drawSubgraphOnCanvas(lastSubgraphData, highlightedNodes || []);
    } else {
      // If Cytoscape is active, just let class highlighting drive visuals.
    }
  }

  if (!cy) return;
  cy.nodes().removeClass("highlight");
  if (!highlightSet.size) return;

  for (const id of highlightSet) {
    const ele = cy.getElementById(id);
    if (ele && ele.nonempty()) ele.addClass("highlight");
  }
}

function drawSubgraphOnCanvas(data, highlightedNodes = []) {
  if (!$graphCanvas) return;
  const ctx = $graphCanvas.getContext("2d");
  if (!ctx) return;

  syncCanvasSize();

  const highlightSet = new Set();
  for (const n of highlightedNodes) highlightSet.add(`${n.label}:${n.node_id}`);

  // Build node index for tooltip.
  nodeById = new Map();
  for (const n of data.nodes || []) {
    nodeById.set(n.id, n);
  }

  const w = canvasSize.w;
  const h = canvasSize.h;
  ctx.clearRect(0, 0, w, h);

  const nodes = data.nodes || [];
  const edges = data.edges || [];

  // Assign deterministic positions on a circle.
  const cx = w / 2;
  const cy0 = h / 2;
  const count = nodes.length || 1;
  const radius = Math.min(w, h) * 0.35;
  const step = (Math.PI * 2) / count;

  canvasNodes = new Map();

  nodes.forEach((n, i) => {
    const angle = i * step;
    const x = cx + Math.cos(angle) * radius;
    const y = cy0 + Math.sin(angle) * radius;
    const isHighlighted = highlightSet.has(n.id);
    const r = isHighlighted ? 6 : 2.5;
    canvasNodes.set(n.id, {
      x,
      y,
      r,
      color: nodeColor(n.label),
      props: n.props,
      label: n.label,
      node_id: n.node_id,
    });
  });

  // Edges.
  ctx.lineWidth = 1;
  for (const e of edges) {
    const s = canvasNodes.get(e.source);
    const t = canvasNodes.get(e.target);
    if (!s || !t) continue;
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(t.x, t.y);
    ctx.strokeStyle = edgeColor(e.rel_type);
    ctx.globalAlpha = 0.45;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Nodes.
  for (const n of nodes) {
    const cn = canvasNodes.get(n.id);
    if (!cn) continue;
    const isHighlighted = highlightSet.has(n.id);
    ctx.beginPath();
    ctx.arc(cn.x, cn.y, cn.r, 0, Math.PI * 2);
    ctx.fillStyle = isHighlighted ? "rgba(255,107,107,0.95)" : cn.color;
    ctx.fill();
  }

  // Tooltip metadata doesn't draw here, but minimap would.
  if ($minimap && minimapCtx) {
    drawMinimap();
  }
}

function drawMinimap() {
  if (!$minimapCanvas || !minimapCtx) return;
  const ctx = minimapCtx;
  const nodes = Array.from(canvasNodes.values());
  ctx.clearRect(0, 0, $minimapCanvas.width, $minimapCanvas.height);
  if (!nodes.length) return;

  // Map canvas nodes to minimap coordinates.
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
  }
  const pad = 12;
  const w = $minimapCanvas.width - pad * 2;
  const h = $minimapCanvas.height - pad * 2;

  const scaleX = nodes.length ? w / Math.max(1, maxX - minX) : 1;
  const scaleY = nodes.length ? h / Math.max(1, maxY - minY) : 1;

  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillRect(0, 0, $minimapCanvas.width, $minimapCanvas.height);
  ctx.strokeStyle = "rgba(0,0,0,0.08)";
  ctx.strokeRect(0, 0, $minimapCanvas.width, $minimapCanvas.height);

  ctx.globalAlpha = 0.9;
  for (const n of nodes) {
    const mx = pad + (n.x - minX) * scaleX;
    const my = pad + (n.y - minY) * scaleY;
    ctx.beginPath();
    ctx.arc(mx, my, Math.max(1, n.r * 0.9), 0, Math.PI * 2);
    ctx.fillStyle = n.color;
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function renderSubgraph(data, highlightedNodes = []) {
  lastSubgraphData = data;

  // Always draw on canvas first.
  showCanvas(true);
  drawSubgraphOnCanvas(data, highlightedNodes || []);

  const maybeCy = createCytoscape();
  if (!maybeCy) return;

  const elements = [];

  // Degree for node sizing.
  const degree = new Map();
  for (const n of data.nodes || []) degree.set(n.id, 0);
  for (const e of data.edges || []) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
  }

  for (const n of data.nodes || []) {
    elements.push({
      data: {
        id: n.id,
        label: n.label,
        node_id: n.node_id,
        deg: degree.get(n.id) || 0,
        color: nodeColor(n.label),
      },
    });
  }
  for (const e of data.edges || []) {
    elements.push({
      data: {
        id: `${e.source}__${e.rel_type}__${e.target}`,
        source: e.source,
        target: e.target,
        rel_type: e.rel_type,
        color: edgeColor(e.rel_type),
      },
    });
  }

  cy.elements().remove();
  cy.add(elements);

  try {
    cy.layout({ name: "cose", animate: false, fit: false, padding: 30 }).run();
    cy.fit(undefined, 40);
    highlightNodes(highlightedNodes || []);
    // If Cytoscape rendered, hide canvas.
    showCanvas(false);
  } catch (e) {
    // Keep canvas visible.
    console.error(e);
    showCanvas(true);
  }
}

async function loadSubgraph(label, nodeId, highlightedNodes = []) {
  const resp = await fetch("/api/graph/subgraph", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      label,
      node_id: nodeId,
      depth: 2,
      max_nodes: 260,
      max_edges: 520,
    }),
  });
  if (!resp.ok) throw new Error(await resp.text());
  const data = await resp.json();
  renderSubgraph(data, highlightedNodes || []);
}

function addMessage(role, text) {
  const row = document.createElement("div");
  row.className = "msg-row";

  const bubble = document.createElement("div");
  bubble.className = `msg-bubble ${role === "user" ? "user" : ""}`;
  bubble.textContent = text;

  const meta = document.createElement("div");
  meta.className = "msg-meta";

  if (role === "user") {
    meta.style.justifyContent = "flex-end";
  } else {
    const avatar = document.createElement("div");
    avatar.className = "msg-avatar";
    avatar.textContent = "D";
    meta.appendChild(avatar);
  }

  meta.appendChild(bubble);
  row.appendChild(meta);
  $messages.appendChild(row);
  $messages.scrollTop = $messages.scrollHeight;
  return row;
}

function setWaitingVisible(visible) {
  if (!$waitingCard) return;
  $waitingCard.style.display = visible ? "block" : "none";
}

async function sendChat(message) {
  const msg = (message || "").trim();
  if (!msg) return;

  setWaitingVisible(false);
  addMessage("user", msg);

  const assistantRow = addMessage("assistant", "Thinking...");

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg }),
    });
    if (!resp.ok) throw new Error(await resp.text());
    const data = await resp.json();

    // Replace bubble text.
    const bubble = assistantRow.querySelector(".msg-bubble");
    if (bubble) bubble.textContent = data.answer || "No answer.";

    const highlighted = data.highlighted_nodes || [];
    if (highlighted.length > 0) {
      const seed = highlighted[0];
      await loadSubgraph(seed.label, seed.node_id, highlighted);
    }
  } catch (e) {
    const bubble = assistantRow.querySelector(".msg-bubble");
    if (bubble) bubble.textContent = `Chat failed: ${e.message || e}`;
    console.error(e);
  }
}

function wireUI() {
  // Minimize controls.
  if ($minimizeControls && $graphControls) {
    $minimizeControls.addEventListener("click", () => {
      const hidden = $graphControls.style.display === "none";
      $graphControls.style.display = hidden ? "flex" : "none";
    });
  }

  // Granular overlay: toggle background grid.
  if ($toggleGranular) {
    const update = () => {
      // Checkbox text is "Hide Granular Overlay":
      // checked => hide overlay
      const hideOverlay = !!$toggleGranular.checked;
      document.body.classList.toggle("granular-overlay-hidden", hideOverlay);
    };
    $toggleGranular.addEventListener("change", update);
    update();
  }

  clearTooltip();

  $chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const msg = $chatInput.value || "";
    $chatInput.value = "";
    sendChat(msg);
  });

  // Canvas click -> tooltip + (optional) highlight.
  if ($graphCanvas) {
    $graphCanvas.addEventListener("click", (evt) => {
      if (!lastSubgraphData) return;
      const rect = $graphCanvas.getBoundingClientRect();
      const x = evt.clientX - rect.left;
      const y = evt.clientY - rect.top;

      let bestId = null;
      let bestDist = Infinity;
      for (const [id, entry] of canvasNodes.entries()) {
        const dx = entry.x - x;
        const dy = entry.y - y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= (entry.r + 6) && dist < bestDist) {
          bestDist = dist;
          bestId = id;
        }
      }
      if (!bestId) return;
      showTooltipFromNode(bestId, evt.clientX, evt.clientY);

      const node = canvasNodes.get(bestId);
      if (!node) return;
      highlightNodes([{ label: node.label, node_id: node.node_id }]);
    });
  }
}

async function init() {
  wireUI();

  // Load default seed so the graph is visible immediately.
  try {
    const resp = await fetch("/api/graph/default_seed");
    if (resp.ok) {
      const seed = await resp.json();
      await loadSubgraph(seed.label, seed.node_id, []);
    }
  } catch (e) {
    console.error(e);
  }
}

init();

