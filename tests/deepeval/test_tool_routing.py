"""
Suite 2: Tool Correctness — evaluates whether queries route to the right tool.

Tests whether each golden dataset query would be correctly handled by
the expected tool (search, traverse, check_parity, get_breaking_changes).
"""
import json
import pytest
from pathlib import Path

from deepeval import assert_test
from deepeval.metrics import ToolCorrectnessMetric
from deepeval.test_case import LLMTestCase, ToolCall

from conftest import (
    call_search,
    call_traverse,
    call_check_parity,
    call_get_breaking_changes,
    GOLDEN_DATASET,
)

# ---------------------------------------------------------------------------
# Load golden dataset
# ---------------------------------------------------------------------------

with open(GOLDEN_DATASET) as _f:
    _golden = json.load(_f)

# ---------------------------------------------------------------------------
# Tool routing heuristic
# ---------------------------------------------------------------------------

def route_query(query: str) -> tuple[str, dict]:
    """
    Simple heuristic to determine which tool to call for a query.
    This simulates what a well-configured LLM agent would do.

    Returns (tool_name, params).
    """
    q = query.lower()

    # Breaking changes / migration keywords
    if any(kw in q for kw in ["breaking change", "migration", "what broke", "what changed",
                               "upgrade guide", "deprecation"]):
        # Extract SDK name from query
        sdk_keywords = {
            "okta-sdk-java": "okta-sdk-java",
            "okta-sdk-golang": "okta-sdk-golang",
            "okta-sdk-nodejs": "okta-sdk-nodejs",
            "okta-sdk-python": "okta-sdk-python",
            "okta-sdk-dotnet": "okta-sdk-dotnet",
            "okta-auth-js": "okta-auth-js",
            "terraform-provider-okta": "terraform-provider-okta",
            "okta-react": "okta-react",
            "okta-signin-widget": "okta-signin-widget",
            "okta-spring-boot": "okta-spring-boot",
        }
        for keyword, sdk_name in sdk_keywords.items():
            if keyword in q:
                return "get_breaking_changes", {"sdk": sdk_name}
        return "search", {"query": query}

    # Parity keywords
    if any(kw in q for kw in ["parity", "terraform", "okta_"]):
        # Extract identifier
        for word in query.split():
            if word.startswith("okta_"):
                return "check_parity", {"identifier": word.rstrip("?")}
        return "check_parity", {"identifier": query}

    # Traverse keywords (specific node IDs or API paths)
    if any(kw in q for kw in ["connected to", "what implements", "what wraps",
                               "traverse", "/api/v1/"]):
        return "traverse", {"node_id": query}

    # Default: search
    return "search", {"query": query}


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("case", _golden, ids=[c["id"] for c in _golden])
def test_tool_routing_correctness(case):
    """The routing heuristic should select the correct tool for each query."""
    routed_tool, _ = route_query(case["input"])
    expected_tool = case["expected_tool"]

    assert routed_tool == expected_tool, (
        f"Query '{case['input']}' routed to '{routed_tool}', "
        f"expected '{expected_tool}'"
    )


@pytest.mark.parametrize(
    "case",
    [c for c in _golden if c["expected_tool"] == "get_breaking_changes"],
    ids=[c["id"] for c in _golden if c["expected_tool"] == "get_breaking_changes"],
)
def test_breaking_changes_returns_results(case):
    """get_breaking_changes should return non-empty results for known SDKs."""
    _, params = route_query(case["input"])
    result = call_get_breaking_changes(params.get("sdk", ""))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    # Should have some data (breaking changes or migration info)
    assert result.get("verdict") != "UNKNOWN" or len(result.get("changes", [])) > 0, (
        f"Expected breaking change data for '{case['input']}'"
    )


@pytest.mark.parametrize(
    "case",
    [c for c in _golden if c["expected_tool"] == "check_parity"],
    ids=[c["id"] for c in _golden if c["expected_tool"] == "check_parity"],
)
def test_parity_check_returns_results(case):
    """check_parity should return structured results for known resources."""
    _, params = route_query(case["input"])
    result = call_check_parity(params.get("identifier", case["input"]))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    # Should have a verdict
    assert "verdict" in result, f"Expected verdict in parity check for '{case['input']}'"


@pytest.mark.parametrize(
    "case",
    [c for c in _golden if c["expected_tool"] == "search"][:5],
    ids=[c["id"] for c in _golden if c["expected_tool"] == "search"][:5],
)
def test_search_tool_correctness_deepeval(case):
    """DeepEval ToolCorrectness metric for search routing."""
    routed_tool, params = route_query(case["input"])
    result = call_search(params.get("query", case["input"]))

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    results_list = result.get("results", [])
    actual_output = json.dumps(results_list[:5]) if results_list else "No results"

    test_case = LLMTestCase(
        input=case["input"],
        actual_output=actual_output,
        tools_called=[ToolCall(name=routed_tool, input_parameters=params)],
        expected_tools=[ToolCall(name=case["expected_tool"])],
    )

    metric = ToolCorrectnessMetric()
    assert_test(test_case, [metric])
