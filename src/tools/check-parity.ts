import type { DB } from '../db';
import { META } from '../meta';

export interface CheckParityInput {
  identifier: string;
}

export interface CheckParityResult {
  node: { id: string; name: string; type: string } | null;
  spec_definition: { relationship: string; confidence: number; source: string } | null;
  sdk_implementations: Array<{ relationship: string; target: string; confidence: number; source: string }>;
  terraform_exposure: Array<{ relationship: string; target: string; confidence: number; source: string }>;
  parity_gaps: Array<{ relationship: string; target: string; confidence: number; source: string; statement?: string }>;
  identifier: string;
  verdict: string;
  summary: string;
  index_version: string;
}

export function checkParity(db: DB, input: CheckParityInput): CheckParityResult {
  // Find node
  let node = db.getNode(input.identifier);
  if (!node) {
    node = db.findNodeByName(input.identifier) ?? null;
  }

  // Fallback: try known Terraform ID patterns
  if (!node) {
    const id = input.identifier;
    // okta_request_condition → request_condition (strip okta_ prefix)
    const stripped = id.startsWith('okta_') ? id.slice(5) : id;

    const candidateIds = [
      `file:terraform-provider-okta/docs/resources/${stripped}.md`,
      `file:terraform-provider-okta/docs/data-sources/${stripped}.md`,
      `file:terraform-provider-okta/okta/services/governance/resource_${id}.go`,
    ];

    const candidateNodes = db.getNodesBatch(candidateIds);
    for (const candidateId of candidateIds) {
      const candidate = candidateNodes.get(candidateId);
      if (candidate) { node = candidate; break; }
    }
  }

  // Fallback: FTS search for Terraform resources
  if (!node) {
    const ftsResults = db.searchFTS(input.identifier, 10);
    const ftsNodeIds = ftsResults.map(r => r.node_id);
    const ftsNodes = db.getNodesBatch(ftsNodeIds);

    // Prefer tf_resource/tf_field nodes, then terraform provider files
    for (const result of ftsResults) {
      const candidate = ftsNodes.get(result.node_id);
      if (!candidate) continue;
      if (candidate.type === 'tf_resource' || candidate.type === 'tf_field') {
        node = candidate;
        break;
      }
    }
    // If no tf nodes, accept terraform provider file nodes
    if (!node) {
      for (const result of ftsResults) {
        const candidate = ftsNodes.get(result.node_id);
        if (!candidate) continue;
        if (candidate.id.includes('terraform-provider-okta')) {
          node = candidate;
          break;
        }
      }
    }
  }

  // If not found, return empty result
  if (!node) {
    const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';
    return {
      node: null,
      spec_definition: null,
      sdk_implementations: [],
      terraform_exposure: [],
      parity_gaps: [],
      verdict: 'UNKNOWN',
      identifier: input.identifier,
      summary: `"${input.identifier}" not found in knowledge graph`,
      index_version: indexVersion,
    };
  }

  // Get all edges from this node
  const edges = db.getEdgesFrom(node.id);

  // Batch-fetch all target nodes instead of N individual getNode() calls
  const targetNodeIds = [...new Set(edges.map(e => e.to_id))];
  const targetNodesMap = db.getNodesBatch(targetNodeIds);

  // Categorize edges
  let specDefinition: { relationship: string; confidence: number; source: string } | null = null;
  const sdkImplementations: Array<{ relationship: string; target: string; confidence: number; source: string }> = [];
  const terraformExposure: Array<{ relationship: string; target: string; confidence: number; source: string }> = [];
  const parityGaps: Array<{ relationship: string; target: string; confidence: number; source: string; statement?: string }> = [];

  for (const edge of edges) {
    const targetNode = targetNodesMap.get(edge.to_id);
    if (!targetNode) {
      continue;
    }

    // Check for spec definition
    if (edge.source === 'openapi' || edge.to_id.includes('openapi')) {
      specDefinition = {
        relationship: edge.relationship,
        confidence: edge.confidence,
        source: edge.source,
      };
    }

    // Check for SDK implementations
    if (edge.relationship === 'IMPLEMENTED_BY') {
      sdkImplementations.push({
        relationship: edge.relationship,
        target: targetNode.name,
        confidence: edge.confidence,
        source: edge.source,
      });
    }

    // Check for Terraform exposure
    if (edge.relationship === 'WRAPPED_BY') {
      terraformExposure.push({
        relationship: edge.relationship,
        target: targetNode.name,
        confidence: edge.confidence,
        source: edge.source,
      });
    }

    // Check for parity gaps
    if (edge.relationship === 'PARITY_GAP') {
      parityGaps.push({
        relationship: edge.relationship,
        target: targetNode.name,
        confidence: edge.confidence,
        source: edge.source,
        statement: edge.metadata?.statement,
      });
    }
  }

  // Determine verdict
  let verdict = 'UNKNOWN';
  if (parityGaps.length > 0) {
    verdict = 'PROBABLE';
  } else if (sdkImplementations.length > 0 && terraformExposure.length > 0) {
    verdict = 'CONFIRMED';
  } else if (sdkImplementations.length > 0 || terraformExposure.length > 0) {
    verdict = 'PROBABLE';
  }

  // Generate summary
  const summaryParts: string[] = [];
  if (specDefinition) {
    summaryParts.push(`Defined in OpenAPI spec`);
  }
  if (sdkImplementations.length > 0) {
    summaryParts.push(`Implemented in ${sdkImplementations.length} SDK(s)`);
  }
  if (terraformExposure.length > 0) {
    summaryParts.push(`Exposed in ${terraformExposure.length} Terraform resource(s)`);
  }
  if (parityGaps.length > 0) {
    summaryParts.push(`${parityGaps.length} parity gap(s) detected`);
  }

  const summary =
    summaryParts.length > 0
      ? summaryParts.join('. ')
      : 'No parity information found for this identifier';

  // Get index version
  const indexVersion = db.getMeta(META.LAST_INDEX) ?? 'unknown';

  return {
    node: {
      id: node.id,
      name: node.name,
      type: node.type,
    },
    spec_definition: specDefinition,
    sdk_implementations: sdkImplementations,
    terraform_exposure: terraformExposure,
    parity_gaps: parityGaps,
    identifier: input.identifier,
    verdict,
    summary,
    index_version: indexVersion,
  };
}
