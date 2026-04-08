import { readdirSync, existsSync } from 'fs';
import { join, basename } from 'path';
import type { DB } from '../db';
import { log } from '../log';

export interface TfDocLinkerResult {
  edgesAdded: number;
}

/**
 * Link Terraform example .tf files to their corresponding doc files with DOCUMENTED_BY edges.
 *
 * Convention:
 *   docs/resources/request_condition.md ↔ examples/resources/okta_request_condition/*.tf
 *   docs/data-sources/app_oauth.md ↔ examples/data-sources/okta_app_oauth/*.tf
 */
export async function linkTerraformDocs(
  db: DB,
  samplesDir: string
): Promise<TfDocLinkerResult> {
  let edgesAdded = 0;
  const tfProviderDir = join(samplesDir, 'terraform-provider-okta');

  if (!existsSync(tfProviderDir)) {
    return { edgesAdded: 0 };
  }

  const docDirs = [
    { docSubdir: 'docs/resources', exampleSubdir: 'examples/resources', prefix: 'okta_' },
    { docSubdir: 'docs/data-sources', exampleSubdir: 'examples/data-sources', prefix: 'okta_' },
  ];
  const candidateEdges: Array<{
    docNodeId: string;
    exNodeId: string;
    resourceName: string;
    docFile: string;
    exFile: string;
  }> = [];
  const nodeIds = new Set<string>();

  for (const { docSubdir, exampleSubdir, prefix } of docDirs) {
    const docsPath = join(tfProviderDir, docSubdir);
    if (!existsSync(docsPath)) continue;

    let docFiles: string[];
    try {
      docFiles = readdirSync(docsPath).filter(f => f.endsWith('.md'));
    } catch {
      continue;
    }

    for (const docFile of docFiles) {
      // request_condition.md → okta_request_condition
      const resourceName = prefix + docFile.replace('.md', '');
      const examplesPath = join(tfProviderDir, exampleSubdir, resourceName);

      if (!existsSync(examplesPath)) continue;

      let exampleFiles: string[];
      try {
        exampleFiles = readdirSync(examplesPath).filter(f => f.endsWith('.tf'));
      } catch {
        continue;
      }

      const docNodeId = `file:terraform-provider-okta/${docSubdir}/${docFile}`;
      nodeIds.add(docNodeId);

      for (const exFile of exampleFiles) {
        const exNodeId = `file:terraform-provider-okta/${exampleSubdir}/${resourceName}/${exFile}`;
        nodeIds.add(exNodeId);
        candidateEdges.push({
          docNodeId,
          exNodeId,
          resourceName,
          docFile,
          exFile,
        });
      }
    }
  }

  const nodesById = db.getNodesBatch([...nodeIds]);
  const now = new Date().toISOString();

  db.transaction(() => {
    for (const candidate of candidateEdges) {
      if (!nodesById.has(candidate.docNodeId) || !nodesById.has(candidate.exNodeId)) continue;

      db.upsertEdge({
        from_id: candidate.exNodeId,
        to_id: candidate.docNodeId,
        relationship: 'DOCUMENTED_BY',
        confidence: 1.0,
        source: 'terraform',
        metadata: {
          resource: candidate.resourceName,
          notes: `Example ${candidate.exFile} documents ${candidate.docFile}`,
        },
        detected_at: now,
      });
      edgesAdded++;
    }
  });

  if (edgesAdded > 0) log.info(`Linked ${edgesAdded} Terraform example → doc edges`);
  return { edgesAdded };
}
