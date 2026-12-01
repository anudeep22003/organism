# Base image: slim variant keeps the image small — no build tools, no extras.
# Pinned to 3.12 to match pyproject.toml's requires-python constraint.
FROM python:3.12-slim

# AWS Lambda Web Adapter translates AWS Lambda Function URL events (including
# RESPONSE_STREAM) into standard HTTP requests to Uvicorn, while staying inert
# when running the same image locally with `docker run`.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter

# Copy the uv binary directly from the official uv image.
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8000 \
    AWS_LWA_PORT=8000 \
    AWS_LWA_INVOKE_MODE=response_stream \
    AWS_LWA_READINESS_CHECK_PATH=/health

WORKDIR /app

# Copy dependency manifests before application code so Docker caches uv sync.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY . .

# Run as a non-root user.
RUN useradd --create-home --shell /bin/bash app \
    && chown -R app:app /app
USER app

EXPOSE 8000

# Use ENTRYPOINT so Uvicorn always launches even if Lambda ImageConfig overrides CMD.
ENTRYPOINT [".venv/bin/uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
