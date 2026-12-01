"""AWS Lambda handler for `sst dev` Live Lambda tunneling.

Production deploys use the container Dockerfile with AWS Lambda Web Adapter
for full response streaming (`RESPONSE_STREAM`). During `sst dev`, SST invokes
this Python handler directly on localhost via Mangum so requests hitting
`api-dev.ohgraffy.com` tunnel cleanly to local FastAPI + local Docker Postgres.
"""

from mangum import Mangum

from main import app

handler = Mangum(app, lifespan="auto")
