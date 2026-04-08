import type { DB } from '../db';
import { log } from '../log';

export interface StubReconcilerResult {
  bridgesCreated: number;
  warnings: string[];
}

/**
 * Known stub node IDs from behavioral-facts.ts that have canonical file mappings.
 * Maintained here rather than querying by source to avoid adding a new DB method.
 * When a new stub is added to behavioral-facts.ts with canonical_file, add its ID here.
 */
const STUB_NODE_IDS = [
  'el:federated-claims',
  'el:ie-expression-language',
];

/**
 * Bridge seed stub nodes to their corresponding indexed file nodes.
 *
 * Seed nodes use short IDs (e.g. "el:federated-claims") while indexed docs
 * use file-based IDs (e.g. "file:okta-developer-docs/.../index.md").
 * Without a SAME_AS edge between them, BFS traversal from search results
 * never reaches seed behavioral facts.
 *
 * Runs after both seeds and docs are indexed (called from indexer.ts).
 */
export function reconcileStubNodes(db: DB): StubReconcilerResult {
  const warnings: string[] = [];
  let bridgesCreated = 0;
  const now = new Date().toISOString();

  const stubNodes = db.getNodesBatch(STUB_NODE_IDS);

  for (const [stubId, node] of stubNodes) {
    const meta = node.metadata as Record<string, unknown> | undefined;
    if (!meta || typeof meta.canonical_file !== 'string') continue;

    const canonicalId = meta.canonical_file;
    const target = db.getNode(canonicalId);

    if (!target) {
      warnings.push(`Stub ${stubId}: canonical file not indexed (${canonicalId})`);
      continue;
    }

    // Retract old bridges before creating new ones — canonical_file may have changed
    db.execute(
      `DELETE FROM edges WHERE relationship = 'SAME_AS' AND source = 'seed' AND (from_id = ? OR to_id = ?)`,
      [stubId, stubId]
    );

    // Bidirectional SAME_AS so BFS reaches stubs from either direction
    db.upsertEdge({
      from_id: stubId,
      to_id: canonicalId,
      relationship: 'SAME_AS',
      confidence: 0.95,
      source: 'seed',
      metadata: { statement: `${node.name} is the curated knowledge node for this document.` },
      detected_at: now,
    });
    db.upsertEdge({
      from_id: canonicalId,
      to_id: stubId,
      relationship: 'SAME_AS',
      confidence: 0.95,
      source: 'seed',
      metadata: { statement: `${node.name} is the curated knowledge node for this document.` },
      detected_at: now,
    });
    bridgesCreated++;
  }

  if (bridgesCreated > 0) {
    log.info(`Reconciled ${bridgesCreated} stub node(s) to file nodes`, 'stub-reconciler');
  }
  for (const w of warnings) {
    log.warn(w, 'stub-reconciler');
  }

  return { bridgesCreated, warnings };
}
