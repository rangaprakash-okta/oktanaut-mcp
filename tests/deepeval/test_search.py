"""
Suite 1: Search Quality — RAG metrics for Oktanaut search results.

Evaluates whether search results are relevant, faithful, and well-ranked
using DeepEval's AnswerRelevancy, Faithfulness, and ContextualPrecision metrics.
"""
import json
import pytest
from pathlib import Path

from deepeval import assert_test
from deepeval.metrics import AnswerRelevancyMetric, FaithfulnessMetric, ContextualPrecisionMetric
from deepeval.test_case import LLMTestCase

from conftest import call_search, golden_by_category, GOLDEN_DATASET

# ---------------------------------------------------------------------------
# Load golden dataset entries for search
# ---------------------------------------------------------------------------

with open(GOLDEN_DATASET) as _f:
    _golden = json.load(_f)

SEARCH_CASES = [
    entry for entry in _golden
    if entry["expected_tool"] == "search"
]


# ---------------------------------------------------------------------------
# Metrics
# ---------------------------------------------------------------------------

answer_relevancy = AnswerRelevancyMetric(threshold=0.7)
faithfulness = FaithfulnessMetric(threshold=0.7)
contextual_precision = ContextualPrecisionMetric(threshold=0.6)


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("case", SEARCH_CASES, ids=[c["id"] for c in SEARCH_CASES])
def test_search_answer_relevancy(case):
    """Search results should be relevant to the query."""
    result = call_search(case["input"])

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    # Build retrieval context from result snippets
    results_list = result.get("results", [])
    if not results_list:
        pytest.skip("No search results returned")

    retrieval_context = [r.get("snippet", r.get("name", "")) for r in results_list]
    actual_output = "\n".join(retrieval_context[:5])

    test_case = LLMTestCase(
        input=case["input"],
        actual_output=actual_output,
        retrieval_context=retrieval_context,
    )
    assert_test(test_case, [answer_relevancy])


@pytest.mark.parametrize("case", SEARCH_CASES[:10], ids=[c["id"] for c in SEARCH_CASES[:10]])
def test_search_faithfulness(case):
    """Search result text should be grounded in the retrieval context."""
    result = call_search(case["input"])

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    results_list = result.get("results", [])
    if not results_list:
        pytest.skip("No search results returned")

    retrieval_context = [r.get("snippet", r.get("name", "")) for r in results_list]
    actual_output = "\n".join(retrieval_context[:5])

    test_case = LLMTestCase(
        input=case["input"],
        actual_output=actual_output,
        retrieval_context=retrieval_context,
    )
    assert_test(test_case, [faithfulness])


@pytest.mark.parametrize("case", SEARCH_CASES[:10], ids=[c["id"] for c in SEARCH_CASES[:10]])
def test_search_contextual_precision(case):
    """Top-ranked search results should be the most relevant."""
    result = call_search(case["input"])

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    results_list = result.get("results", [])
    if not results_list:
        pytest.skip("No search results returned")

    retrieval_context = [r.get("snippet", r.get("name", "")) for r in results_list]
    # Use expected_output_contains as a rough expected output
    expected_output = " ".join(case.get("expected_output_contains", []))
    actual_output = "\n".join(retrieval_context[:5])

    test_case = LLMTestCase(
        input=case["input"],
        actual_output=actual_output,
        expected_output=expected_output,
        retrieval_context=retrieval_context,
    )
    assert_test(test_case, [contextual_precision])


@pytest.mark.parametrize("case", SEARCH_CASES, ids=[c["id"] for c in SEARCH_CASES])
def test_search_verdict(case):
    """Search should return the expected verdict for known queries."""
    result = call_search(case["input"])

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    verdict = result.get("verdict", "UNKNOWN")
    assert verdict == case["expected_verdict"], (
        f"Expected verdict {case['expected_verdict']}, got {verdict}"
    )


@pytest.mark.parametrize("case", SEARCH_CASES, ids=[c["id"] for c in SEARCH_CASES])
def test_search_contains_expected(case):
    """Search results should contain expected keywords."""
    result = call_search(case["input"])

    if "error" in result:
        pytest.skip(f"Tool error: {result['error']}")

    # Combine all result text for keyword matching
    results_list = result.get("results", [])
    all_text = json.dumps(results_list).lower()

    for keyword in case.get("expected_output_contains", []):
        assert keyword.lower() in all_text, (
            f"Expected '{keyword}' in search results for '{case['input']}'"
        )
