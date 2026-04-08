"""
Shared fixtures for Oktanaut DeepEval test suites.

Calls Oktanaut tools via subprocess (bun run src/cli.ts) and parses JSON output.
"""
import json
import os
import subprocess
from pathlib import Path

import pytest

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

PROJECT_ROOT = Path(__file__).resolve().parents[2]  # tests/deepeval -> oktanaut/
GOLDEN_DATASET = Path(__file__).parent / "golden_dataset.json"
CLI_PATH = PROJECT_ROOT / "src" / "cli.ts"


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture(scope="session")
def golden_dataset():
    """Load the curated golden dataset once per session."""
    with open(GOLDEN_DATASET) as f:
        return json.load(f)


@pytest.fixture(scope="session")
def golden_by_category(golden_dataset):
    """Group golden dataset entries by category."""
    categories: dict[str, list] = {}
    for entry in golden_dataset:
        cat = entry["category"]
        categories.setdefault(cat, []).append(entry)
    return categories


# ---------------------------------------------------------------------------
# Oktanaut tool invocation helpers
# ---------------------------------------------------------------------------

def call_oktanaut_tool(tool_name: str, params: dict, timeout: int = 30) -> dict:
    """
    Call an Oktanaut MCP tool via the CLI and return the parsed JSON result.

    The CLI exposes tools as subcommands:
        bun run src/cli.ts search '{"query": "..."}'
    """
    payload = json.dumps(params)
    cmd = ["bun", "run", str(CLI_PATH), tool_name, payload]

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(PROJECT_ROOT),
        )
        # Try to parse stdout as JSON
        output = result.stdout.strip()
        if output:
            return json.loads(output)
        # Fallback: return stderr as error
        return {"error": result.stderr.strip(), "raw_stdout": output}
    except subprocess.TimeoutExpired:
        return {"error": "timeout", "tool": tool_name}
    except json.JSONDecodeError:
        return {"error": "invalid_json", "raw": result.stdout[:500]}


def call_search(query: str, **kwargs) -> dict:
    """Convenience wrapper for search tool."""
    params = {"query": query, **kwargs}
    return call_oktanaut_tool("search", params)


def call_traverse(node_id: str, **kwargs) -> dict:
    """Convenience wrapper for traverse tool."""
    params = {"node_id": node_id, **kwargs}
    return call_oktanaut_tool("traverse", params)


def call_check_parity(identifier: str) -> dict:
    """Convenience wrapper for check_parity tool."""
    return call_oktanaut_tool("check_parity", {"identifier": identifier})


def call_get_breaking_changes(sdk: str, **kwargs) -> dict:
    """Convenience wrapper for get_breaking_changes tool."""
    params = {"sdk": sdk, **kwargs}
    return call_oktanaut_tool("get_breaking_changes", params)


# ---------------------------------------------------------------------------
# Judge model configuration
# ---------------------------------------------------------------------------

def get_judge_model():
    """
    Return the model string for DeepEval's LLM judge.

    Uses DEEPEVAL_MODEL env var if set, otherwise defaults to Claude Haiku
    via the Anthropic provider (~$0.08/run vs ~$0.45/run for GPT-4.1).
    """
    return os.environ.get("DEEPEVAL_MODEL", "claude-haiku-4-5-20251001")
