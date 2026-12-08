"""Shared fixtures: an app wired to recorded HTTP responses and a frozen clock."""

import httpx
import pytest
import scenarios
from fastapi.testclient import TestClient
from fixture_http import NOW_MS, replay_transport

from perptail.app import create_app


@pytest.fixture
def services():
    return scenarios.services(httpx.Client(transport=replay_transport()))


@pytest.fixture
def api(services):
    with scenarios.frozen(NOW_MS):
        yield TestClient(create_app(services))
