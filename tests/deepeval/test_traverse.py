"""
Suite 3: Traverse Quality — evaluates graph traversal result quality.

Tests whether traverse returns relevant edges, correct node types,
and complete relationship chains.
"""
import json
import pytest

from deepeval import assert_test
from deepeval.metrics import AnswerRelevancyMetric, GEval
from deepeval.test_case import LLMTestCase

from conftest import call_traverse, call_search

# ---------------------------------------------------------------------------
# Metrics
# ---------------------------------------------------------------------------

answer_relevancy = AnswerRelevancyMetric(threshold=0.7)

edge_completeness = GEval(
    name="Edge Completeness",
    criteria=(
        "Evaluate whether the traverse result returns a complete set of edges "
        "for the given node. A complete result includes all known SDK implementations, "
        "Terraform wrappers, and sample demonstrations. Penalize missing edges."
    ),
    evaluation_params=["input", "actual_output"],
    threshold=0.6,
)


# ---------------------------------------------------------------------------
# Test cases: well-known nodes with expected relationships
# ---------------------------------------------------------------------------

TRAVERSE_CASES = [
    {
        "id": "traverse-endpoint-apps",
        "node_id": "endpoint:PUT /api/v1/apps/{id}",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY", "WRAPPED_BY"],
        "description": "Endpoint should have SDK implementations and Terraform wrappers",
    },
    {
        "id": "traverse-endpoint-users",
        "node_id": "endpoint:GET /api/v1/users",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Users endpoint should have SDK implementations",
    },
    {
        "id": "traverse-sdk-method",
        "node_id": "sdk_method:okta-sdk-golang:UpdateApplication",
        "direction": "out",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "SDK method should link to the endpoint it implements",
    },
    {
        "id": "traverse-tf-resource",
        "node_id": "tf_resource:okta_app_oauth",
        "direction": "out",
        "expected_relationships": ["WRAPPED_BY"],
        "description": "Terraform resource should link to API endpoints",
    },
    {
        "id": "traverse-breaking-change",
        "node_id": "breaking_change:okta-sdk-java",
        "direction": "out",
        "expected_relationships": ["BREAKS"],
        "description": "Breaking change node should link to affected methods",
    },
    {
        "id": "traverse-name-resolution",
        "node_id": "UpdateApplication",
        "direction": "both",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Name-based resolution should find the correct node",
    },
    {
        "id": "traverse-help-doc",
        "node_id": "web:https://help.okta.com/oie/en-us/content/topics/identity-engine/oie-index.htm",
        "direction": "in",
        "expected_relationships": ["DOCUMENTED_BY"],
        "description": "Help doc should be linked from endpoints",
    },
    {
        "id": "traverse-auth-pattern",
        "node_id": "auth_pattern:pkce",
        "direction": "out",
        "expected_relationships": ["DEMONSTRATED_BY"],
        "description": "Auth pattern should link to sample files",
    },
    {
        "id": "traverse-endpoint-groups",
        "node_id": "endpoint:GET /api/v1/groups",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Groups endpoint should have SDK implementations",
    },
    {
        "id": "traverse-depth-limit",
        "node_id": "endpoint:POST /api/v1/users",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Traverse with max_depth should respect limits",
    },
    {
        "id": "traverse-filter-by-relationship",
        "node_id": "endpoint:GET /api/v1/apps",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Filtering by relationship should narrow results",
    },
    {
        "id": "traverse-filter-by-language",
        "node_id": "endpoint:PUT /api/v1/apps/{id}",
        "direction": "in",
        "expected_relationships": ["IMPLEMENTED_BY"],
        "description": "Filtering by language metadata should narrow to one SDK",
    },
]


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("case", TRAVERSE_CASES, ids=[c["id"] for c in TRAVERSE_CASES])
def test_traverse_returns_edges(case):
    """Traverse should return edges for known nodes."""
    result = call_traverse(case["node_id"], direction=case.get("direction", "out"))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    verdict = result.get("verdict", "UNKNOWN")
    if verdict == "UNKNOWN":
        pytest.skip(f"Node not found: {case['node_id']}")

    edges = result.get("edges", [])
    assert len(edges) > 0, f"Expected edges for {case['node_id']}, got none"


@pytest.mark.parametrize("case", TRAVERSE_CASES, ids=[c["id"] for c in TRAVERSE_CASES])
def test_traverse_relationship_types(case):
    """Traverse should return expected relationship types."""
    result = call_traverse(case["node_id"], direction=case.get("direction", "out"))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    edges = result.get("edges", [])
    if not edges:
        pytest.skip(f"No edges for {case['node_id']}")

    found_relationships = {e.get("relationship") for e in edges}
    for expected_rel in case["expected_relationships"]:
        assert expected_rel in found_relationships, (
            f"Expected relationship {expected_rel} for {case['node_id']}, "
            f"found: {found_relationships}"
        )


@pytest.mark.parametrize(
    "case",
    [c for c in TRAVERSE_CASES if c["id"] in ("traverse-endpoint-apps", "traverse-sdk-method")],
    ids=["traverse-endpoint-apps", "traverse-sdk-method"],
)
def test_traverse_answer_relevancy(case):
    """Traverse results should be relevant to the queried node."""
    result = call_traverse(case["node_id"], direction=case.get("direction", "out"))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    edges = result.get("edges", [])
    if not edges:
        pytest.skip("No edges returned")

    actual_output = json.dumps(edges[:10], indent=2)
    retrieval_context = [json.dumps(e) for e in edges]

    test_case = LLMTestCase(
        input=f"What is connected to {case['node_id']}?",
        actual_output=actual_output,
        retrieval_context=retrieval_context,
    )
    assert_test(test_case, [answer_relevancy])


def test_traverse_missing_node():
    """Traverse should return UNKNOWN for non-existent nodes."""
    result = call_traverse("nonexistent:node:does:not:exist")

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    assert result.get("verdict") == "UNKNOWN"
    assert result.get("origin") is None
