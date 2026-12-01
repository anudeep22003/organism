"""AWS Lambda handler for `sst dev` Live Lambda tunneling.

Production deploys use the container Dockerfile with AWS Lambda Web Adapter
for full response streaming (`RESPONSE_STREAM`). During `sst dev`, SST invokes
this Python handler directly on localhost via Mangum so requests hitting
`api-dev.ohgraffy.com` tunnel cleanly to local FastAPI + local Docker Postgres.
"""

import sys
from pathlib import Path

_BACKEND_DIR = str(Path(__file__).resolve().parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from mangum import Mangum  # noqa: E402

from main import app  # noqa: E402

handler = Mangum(app, lifespan="auto")
