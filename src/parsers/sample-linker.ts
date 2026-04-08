import type { DB, Edge, RelationshipType } from '../db';
import { log } from '../log';

// Map samples-* repos to the SDK repos they demonstrate
// Target is the SDK REPO NAME (we'll find file nodes from that repo)
const SAMPLE_TO_SDK_REPO: Record<string, string[]> = {
  'samples-js-react': ['okta-react', 'okta-auth-js'],
  'samples-js-angular': ['okta-angular', 'okta-auth-js'],
  'samples-js-vue': ['okta-vue', 'okta-auth-js'],
  'samples-java-spring': ['okta-spring-boot-starter'],
  'samples-nodejs-express': ['okta-sdk-nodejs'],
  'samples-aspnet': ['okta-aspnet'],
  'samples-golang': ['okta-sdk-golang'],
  'samples-python-flask': ['okta-sdk-python'],
  'samples-android': ['okta-oidc-android'],
};

export interface SampleLinkerResult {
  edgesAdded: number;
  reposLinked: number;
  sdkDocEdgesAdded: number;
}

const SAMPLE_LINKER_RELATIONSHIPS: readonly RelationshipType[] = ['DEMONSTRATED_BY', 'EXPLAINED_BY'];

function edgeKey(edge: Pick<Edge, 'from_id' | 'to_id' | 'relationship'>): string {
  return `${edge.from_id}\u0000${edge.to_id}\u0000${edge.relationship}`;
}

function getMappedSampleRepos(db: DB): Map<string, { representativeId: string; sampleCount: number }> {
  const sampleRepos = Object.keys(SAMPLE_TO_SDK_REPO);
  if (sampleRepos.length === 0) return new Map();

  const rows = db.queryAll<{ id: string }>(
    `SELECT id FROM nodes WHERE type = 'sample_file' AND (${sampleRepos.map(() => 'id LIKE ?').join(' OR ')}) ORDER BY id`,
    sampleRepos.map((sampleRepo) => `file:${sampleRepo}/%`)
  );

  const samplePrefixes = sampleRepos.map((sampleRepo) => ({
    sampleRepo,
    prefix: `file:${sampleRepo}/`,
  }));
  const mappedRepos = new Map<string, { representativeId: string; sampleCount: number }>();

  for (const row of rows) {
    const match = samplePrefixes.find(({ prefix }) => row.id.startsWith(prefix));
    if (!match) continue;

    const existing = mappedRepos.get(match.sampleRepo);
    if (existing) {
      existing.sampleCount += 1;
      continue;
    }

    mappedRepos.set(match.sampleRepo, {
      representativeId: row.id,
      sampleCount: 1,
    });
  }

  return mappedRepos;
}

function getDirectSdkDocs(db: DB, sdkRepos: string[]): Map<string, string[]> {
  if (sdkRepos.length === 0) return new Map();

  const rows = db.queryAll<{ id: string }>(
    `SELECT id FROM nodes WHERE ${sdkRepos.map(() => '(id LIKE ? AND id NOT LIKE ?)').join(' OR ')} ORDER BY id`,
    sdkRepos.flatMap((sdkRepo) => [`file:${sdkRepo}/docs/%.md`, `file:${sdkRepo}/docs/%/%.md`])
  );

  const docPrefixes = sdkRepos.map((sdkRepo) => ({
    sdkRepo,
    prefix: `file:${sdkRepo}/docs/`,
  }));
  const docsByRepo = new Map<string, string[]>();

  for (const row of rows) {
    const match = docPrefixes.find(({ prefix }) => row.id.startsWith(prefix));
    if (!match) continue;
    const docs = docsByRepo.get(match.sdkRepo) ?? [];
    docs.push(row.id);
    docsByRepo.set(match.sdkRepo, docs);
  }

  return docsByRepo;
}

export function linkSamples(db: DB): SampleLinkerResult {
  let edgesAdded = 0;
  let sdkDocEdgesAdded = 0;
  const reposLinked = new Set<string>();
  const desiredEdges = new Map<string, Edge>();
  const now = new Date().toISOString();

  const mappedSampleRepos = getMappedSampleRepos(db);
  const sdkRepos = [...new Set(Object.values(SAMPLE_TO_SDK_REPO).flat())];
  const readmeIds = sdkRepos.map((sdkRepo) => `file:${sdkRepo}/README.md`);
  const readmesById = db.getNodesBatch(readmeIds);
  const presentSdkRepos = sdkRepos.filter((sdkRepo) => readmesById.has(`file:${sdkRepo}/README.md`));
  const docsByRepo = getDirectSdkDocs(db, presentSdkRepos);

  for (const [sampleRepo, sdkReposForSample] of Object.entries(SAMPLE_TO_SDK_REPO)) {
    const sampleRepoState = mappedSampleRepos.get(sampleRepo);
    if (!sampleRepoState) continue;

    // Create one DEMONSTRATED_BY edge per sample repo → SDK repo (not per file)
    // This avoids 8K+ edges while still making the graph traversable.
    for (const sdkRepo of sdkReposForSample) {
      const sdkReadmeId = `file:${sdkRepo}/README.md`;
      if (!readmesById.has(sdkReadmeId)) continue;

      const edge: Edge = {
        from_id: sdkReadmeId,
        to_id: sampleRepoState.representativeId,
        relationship: 'DEMONSTRATED_BY',
        confidence: 0.8,
        source: 'sample-linker',
        metadata: { sample_repo: sampleRepo, sample_count: String(sampleRepoState.sampleCount) },
        detected_at: now,
      };
      desiredEdges.set(edgeKey(edge), edge);
      edgesAdded++;
      reposLinked.add(sampleRepo);
    }
  }

  // Phase 2: SDK docs linking — connect each SDK repo's README to its direct docs/*.md files.
  // SDK doc files (e.g. okta-auth-js/docs/idx.md) are otherwise orphan nodes with no edges:
  // help-doc-linker skips them (wrong type), edge-detector skips .md files, and sample-linker
  // Phase 1 only links sample repos to SDK READMEs, not to docs subdirectories.
  // Creating README → docs/* EXPLAINED_BY edges makes these files reachable via traverse.
  for (const sdkRepo of presentSdkRepos) {
    const sdkReadmeId = `file:${sdkRepo}/README.md`;
    for (const docId of docsByRepo.get(sdkRepo) ?? []) {
      const edge: Edge = {
        from_id: sdkReadmeId,
        to_id: docId,
        relationship: 'EXPLAINED_BY',
        confidence: 0.7,
        source: 'sample-linker',
        metadata: { sdk_repo: sdkRepo },
        detected_at: now,
      };
      desiredEdges.set(edgeKey(edge), edge);
      sdkDocEdgesAdded++;
    }
  }

  const existingEdges = db.getEdgeRefsBySource('sample-linker', SAMPLE_LINKER_RELATIONSHIPS);
  const staleEdges = existingEdges.filter((edge) => !desiredEdges.has(edgeKey(edge)));

  db.transaction(() => {
    db.deleteEdgeRefs(staleEdges);
    for (const edge of desiredEdges.values()) {
      db.upsertEdge(edge);
    }
  });

  log.info(
    `Linked sample files: ${edgesAdded} DEMONSTRATED_BY + ${sdkDocEdgesAdded} EXPLAINED_BY edges (${reposLinked.size} repos, ${staleEdges.length} stale removed)`,
    'sample-linker complete'
  );
  return { edgesAdded, reposLinked: reposLinked.size, sdkDocEdgesAdded };
}
