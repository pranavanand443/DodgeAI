from __future__ import annotations

import json
import os
import sqlite3
from dataclasses import dataclass
from typing import Any, Iterable


def _json_dumps(v: Any) -> str:
    # Dataset fields are already JSON-compatible (strings, numbers, nulls).
    return json.dumps(v, ensure_ascii=True, separators=(",", ":"), default=str)


@dataclass(frozen=True)
class NodeRef:
    label: str
    node_id: str


@dataclass(frozen=True)
class EdgeRef:
    src: NodeRef
    rel_type: str
    dst: NodeRef


class GraphDB:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.execute("PRAGMA foreign_keys=ON;")

    @property
    def conn(self) -> sqlite3.Connection:
        return self._conn

    def init_schema(self) -> None:
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS nodes (
                label TEXT NOT NULL,
                node_id TEXT NOT NULL,
                props TEXT NOT NULL,
                PRIMARY KEY(label, node_id)
            );
            """
        )
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS edges (
                src_label TEXT NOT NULL,
                src_id TEXT NOT NULL,
                rel_type TEXT NOT NULL,
                dst_label TEXT NOT NULL,
                dst_id TEXT NOT NULL,
                props TEXT,
                PRIMARY KEY(src_label, src_id, rel_type, dst_label, dst_id)
            );
            """
        )
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src_label, src_id);")
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_label, dst_id);")
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_nodes_label_id ON nodes(label, node_id);")
        self.conn.commit()

    def upsert_node(self, label: str, node_id: str, props: dict[str, Any] | None) -> None:
        props = props or {}
        self.conn.execute(
            """
            INSERT INTO nodes(label, node_id, props)
            VALUES(?, ?, ?)
            ON CONFLICT(label, node_id) DO UPDATE SET props=excluded.props;
            """,
            (label, node_id, _json_dumps(props)),
        )

    def upsert_edge(
        self,
        src_label: str,
        src_id: str,
        rel_type: str,
        dst_label: str,
        dst_id: str,
        props: dict[str, Any] | None = None,
    ) -> None:
        props = props or None
        props_json = _json_dumps(props) if props is not None else None
        self.conn.execute(
            """
            INSERT INTO edges(src_label, src_id, rel_type, dst_label, dst_id, props)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(src_label, src_id, rel_type, dst_label, dst_id)
            DO UPDATE SET props=excluded.props;
            """,
            (src_label, src_id, rel_type, dst_label, dst_id, props_json),
        )

    def node_exists(self, label: str, node_id: str) -> bool:
        row = self.conn.execute("SELECT 1 FROM nodes WHERE label=? AND node_id=? LIMIT 1;", (label, node_id)).fetchone()
        return row is not None

    def get_node(self, label: str, node_id: str) -> dict[str, Any] | None:
        row = self.conn.execute("SELECT props FROM nodes WHERE label=? AND node_id=?;", (label, node_id)).fetchone()
        if row is None:
            return None
        props = json.loads(row["props"])
        # Add identifiers for UI.
        props["_label"] = label
        props["_id"] = node_id
        return props

    def iter_neighbors(
        self,
        label: str,
        node_id: str,
        max_neighbors: int | None = None,
    ) -> list[EdgeRef]:
        # Undirected expansion: we include edges in both src->dst and dst->src directions.
        sql = """
            SELECT src_label, src_id, rel_type, dst_label, dst_id
            FROM edges
            WHERE (src_label=? AND src_id=?)
               OR (dst_label=? AND dst_id=?);
        """
        rows = self.conn.execute(sql, (label, node_id, label, node_id)).fetchall()
        out: list[EdgeRef] = []
        for r in rows:
            src = NodeRef(label=r["src_label"], node_id=r["src_id"])
            dst = NodeRef(label=r["dst_label"], node_id=r["dst_id"])
            out.append(EdgeRef(src=src, rel_type=r["rel_type"], dst=dst))
            if max_neighbors is not None and len(out) >= max_neighbors:
                break
        return out

    def count_nodes_by_label(self) -> dict[str, int]:
        rows = self.conn.execute("SELECT label, COUNT(*) as c FROM nodes GROUP BY label;").fetchall()
        return {r["label"]: int(r["c"]) for r in rows}

    def close(self) -> None:
        try:
            self._conn.close()
        except Exception:
            pass


def open_graph_db(db_path: str) -> GraphDB:
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    db = GraphDB(db_path=db_path)
    db.init_schema()
    return db

