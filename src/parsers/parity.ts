import { DB, type Edge } from '../db';
import { PARITY_GAP_CONFIDENCE_TF, PARITY_GAP_CONFIDENCE_SDK, errorMessage } from '../config';
import { log } from '../log';

export interface ParityParserResult {
  parityGapsAdded: number;
  checked: number; // parity candidates examined in this run
}

const PARITY_SENTINEL_ID = 'openapi:management-spec';
const PARITY_SENTINEL_NAME = 'Okta Management OpenAPI Spec';

interface SqlScope {
  clause: string;
  params: string[];
}

interface ParityCandidate {
  id: string;
  name: string;
  type: string;
}

function combineScopes(scopes: SqlScope[]): SqlScope {
  const nonEmpty = scopes.filter(scope => scope.clause.length > 0);
  if (nonEmpty.length === 0) return { clause: '', params: [] };
  return {
    clause: nonEmpty.length === 1
      ? nonEmpty[0]!.clause
      : `(${nonEmpty.map(scope => scope.clause).join(' OR ')})`,
    params: nonEmpty.flatMap(scope => scope.params),
  };
}

function buildScopedTfClause(repoNames: readonly string[], alias: string): SqlScope {
  const clauses: string[] = [];
  const params: string[] = [];

  for (const repoName of repoNames) {
    const escaped = DB.escapeForLike(repoName);
    clauses.push(
      `(${alias}.type = 'tf_resource' AND (${alias}.id LIKE ? ESCAPE '\\' OR ${alias}.id LIKE ? ESCAPE '\\'))`
    );
    params.push(`file:${escaped}/%`, `tf_resource:${escaped}:%`);
    clauses.push(`(${alias}.type = 'tf_field' AND ${alias}.id LIKE ? ESCAPE '\\')`);
    params.push(`tf_field:${escaped}:%`);
  }

  return combineScopes([{ clause: clauses.join(' OR '), params }]);
}

function buildScopedSdkClause(repoNames: readonly string[], alias: string): SqlScope {
  const clauses: string[] = [];
  const params: string[] = [];

  for (const repoName of repoNames) {
    const escaped = DB.escapeForLike(repoName);
    clauses.push(
      `(${alias}.type = 'sdk_method' AND (${alias}.id LIKE ? ESCAPE '\\' OR ${alias}.id LIKE ? ESCAPE '\\'))`
    );
    params.push(`sdk_method:${escaped}:%`, `sdk:${escaped}:%`);
  }

  return combineScopes([{ clause: clauses.join(' OR '), params }]);
}

function buildScopedParityOwnerClause(repoNames: readonly string[], alias: string): SqlScope {
  return combineScopes([
    buildScopedTfClause(repoNames, alias),
    buildScopedSdkClause(repoNames, alias),
  ]);
}

function getExistingParityGapRefs(
  db: DB,
  repoNames?: readonly string[],
): Array<{ from_id: string; to_id: string; relationship: 'PARITY_GAP' }> {
  if (!repoNames) {
    return db.getEdgeRefsBySource('openapi', ['PARITY_GAP']).map(edgeRef => ({
      ...edgeRef,
      relationship: 'PARITY_GAP' as const,
    }));
  }

  const scope = buildScopedParityOwnerClause(repoNames, 'n');
  const rows = db.queryAll<{ from_id: string; to_id: string; relationship: string }>(
    `
      SELECT e.from_id, e.to_id, e.relationship
      FROM edges e
      JOIN nodes n ON n.id = e.from_id
      WHERE e.relationship = 'PARITY_GAP'
        AND e.source = 'openapi'
        AND ${scope.clause}
    `,
    scope.params,
  );

  return rows.map(row => ({
    from_id: row.from_id,
    to_id: row.to_id,
    relationship: 'PARITY_GAP' as const,
  }));
}

function getTerraformParityCandidates(db: DB, repoNames?: readonly string[]): ParityCandidate[] {
  const params: string[] = [];
  let scopeClause = '';
  if (repoNames) {
    const scope = buildScopedTfClause(repoNames, 'n');
    scopeClause = `AND ${scope.clause}`;
    params.push(...scope.params);
  }

  return db.queryAll<ParityCandidate>(
    `
      SELECT n.id, n.name, n.type
      FROM nodes n
      WHERE n.type IN ('tf_resource', 'tf_field')
        AND n.id NOT LIKE 'file:%'
        ${scopeClause}
        AND NOT EXISTS (
          SELECT 1 FROM edges e
          WHERE e.from_id = n.id AND e.relationship = 'WRAPPED_BY'
        )
      ORDER BY n.id
    `,
    params,
  );
}

function getSdkParityCandidates(db: DB, repoNames?: readonly string[]): ParityCandidate[] {
  const params: string[] = [];
  let scopeClause = '';
  if (repoNames) {
    const scope = buildScopedSdkClause(repoNames, 'n');
    scopeClause = `AND ${scope.clause}`;
    params.push(...scope.params);
  }

  return db.queryAll<ParityCandidate>(
    `
      SELECT n.id, n.name, n.type
      FROM nodes n
      WHERE n.type = 'sdk_method'
        AND n.id NOT LIKE 'file:%'
        ${scopeClause}
        AND NOT EXISTS (
          SELECT 1 FROM edges e
          WHERE e.from_id = n.id AND e.relationship = 'IMPLEMENTED_BY'
        )
      ORDER BY n.id
    `,
    params,
  );
}

/**
 * Detect parity gaps between Terraform/SDK and OpenAPI spec
 *
 * Runs AFTER openapi.ts and repo.ts have indexed their nodes.
 *
 * Queries:
 * 1. Find tf_field and tf_resource nodes without WRAPPED_BY edges
 * 2. Find sdk_method nodes without IMPLEMENTED_BY edges
 * 3. Reconcile only parity-owned PARITY_GAP edges for the affected producers
 */
export async function detectParityGaps(
  db: DB,
  repoNameFilter?: readonly string[],
): Promise<ParityParserResult> {
  const now = new Date().toISOString();
  const repoNames = repoNameFilter?.filter(Boolean);

  // ============================================================================
  // Ensure sentinel node exists
  // ============================================================================

  db.upsertNode({
    id: PARITY_SENTINEL_ID,
    type: 'endpoint',
    name: PARITY_SENTINEL_NAME,
    source: 'openapi',
    indexed_at: now,
  });

  if (repoNames && repoNames.length === 0) {
    return {
      parityGapsAdded: 0,
      checked: 0,
    };
  }

  let terraformCandidates: ParityCandidate[] = [];
  let sdkCandidates: ParityCandidate[] = [];
  let existingParityGapRefs: Array<{ from_id: string; to_id: string; relationship: 'PARITY_GAP' }> = [];

  // ============================================================================
  // 1. Gather Terraform fields and resources without WRAPPED_BY edges
  // ============================================================================

  try {
    terraformCandidates = getTerraformParityCandidates(db, repoNames);
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.error('Error detecting Terraform parity gaps', message);
  }

  // ============================================================================
  // 2. Gather SDK methods without IMPLEMENTED_BY edges
  // ============================================================================

  try {
    sdkCandidates = getSdkParityCandidates(db, repoNames);
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.error('Error detecting SDK method parity gaps', message);
  }

  try {
    existingParityGapRefs = getExistingParityGapRefs(db, repoNames);
  } catch (err: unknown) {
    const message = errorMessage(err);
    log.error('Error loading existing parity gaps', message);
  }

  const desiredParityEdges: Edge[] = [
    ...terraformCandidates.map(tfNode => ({
      from_id: tfNode.id,
      to_id: PARITY_SENTINEL_ID,
      relationship: 'PARITY_GAP' as const,
      confidence: PARITY_GAP_CONFIDENCE_TF,
      source: 'openapi' as const,
      metadata: {
        notes: `${tfNode.name} exists in Terraform provider but has no corresponding OpenAPI spec edge`,
        statement: `${tfNode.name} is a Terraform ${tfNode.type} with no documented OpenAPI spec equivalent — this is a potential parity gap.`,
      },
      detected_at: now,
    })),
    ...sdkCandidates.map(sdkMethod => ({
      from_id: sdkMethod.id,
      to_id: PARITY_SENTINEL_ID,
      relationship: 'PARITY_GAP' as const,
      confidence: PARITY_GAP_CONFIDENCE_SDK,
      source: 'openapi' as const,
      metadata: {
        notes: `${sdkMethod.name} exists in SDK but has no corresponding OpenAPI endpoint edge`,
        statement: `${sdkMethod.name} is an SDK method with no documented OpenAPI endpoint implementation — this is a potential parity gap.`,
      },
      detected_at: now,
    })),
  ];

  const existingFromIds = new Set(existingParityGapRefs.map(edgeRef => edgeRef.from_id));
  const desiredFromIds = new Set(desiredParityEdges.map(edge => edge.from_id));
  const staleParityGapRefs = existingParityGapRefs.filter(edgeRef => !desiredFromIds.has(edgeRef.from_id));
  const newParityEdges = desiredParityEdges.filter(edge => !existingFromIds.has(edge.from_id));

  db.transaction(() => {
    if (staleParityGapRefs.length > 0) {
      db.deleteEdgeRefs(staleParityGapRefs);
    }

    for (const edge of newParityEdges) {
      db.upsertEdge(edge);
    }
  });

  return {
    parityGapsAdded: newParityEdges.length,
    checked: terraformCandidates.length + sdkCandidates.length,
  };
}
