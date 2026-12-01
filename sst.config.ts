/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(input) {
    const stage = input?.stage ?? "dev";
    return {
      name: "ohgraffy",
      removal: stage === "prod" ? "retain" : "remove",
      protect: stage === "prod",
      home: "aws",
      providers: {
        aws: {
          region: "us-east-2",
          defaultTags: {
            tags: {
              Project: "ohgraffy",
              Stage: stage,
              ManagedBy: "sst",
            },
          },
        },
        cloudflare: { package: "@pulumi/cloudflare", version: "6.24.0" },
      },
    };
  },
  async run() {
    const stage = $app.stage;
    const isProd = stage === "prod";
    const prefix = `ohgraffy-${stage}`;

    const rootDomain = "ohgraffy.com";
    const cloudflareZoneId = "813b91338bf9a84b589797ce7d3475bd";
    const landingDomain = isProd ? rootDomain : `${stage}.${rootDomain}`;
    const appDomain = isProd ? `app.${rootDomain}` : `app-${stage}.${rootDomain}`;
    const apiDomain = isProd ? `api.${rootDomain}` : `api-${stage}.${rootDomain}`;

    // In `sst dev`, Vite runs locally while AWS routes api-<stage>.ohgraffy.com
    // through the Live Lambda tunnel to localhost + local Docker Postgres.
    const frontendOrigin = $dev ? "http://localhost:5173" : `https://${appDomain}`;
    const landingOrigin = $dev ? "http://localhost:5174" : `https://${landingDomain}`;
    const apiOrigin = `https://${apiDomain}`;

    const accountId = aws.getCallerIdentityOutput().accountId;
    const cloudflareDns = sst.cloudflare.dns({
      zone: cloudflareZoneId,
      proxy: false,
    });

    // 1. Secrets (managed via `./scripts/setup-secrets.sh --stage <stage>`)
    //    `DatabaseUrl` is only provisioned for deployed stages (prod -> Supabase :6543).
    //    In `sst dev`, the local tunnel talks directly to local Docker Postgres.
    const databaseUrl = $dev ? undefined : new sst.Secret("DatabaseUrl");
    const openaiApiKey = new sst.Secret("OpenaiApiKey");
    const anthropicApiKey = new sst.Secret("AnthropicApiKey");
    const falApiKey = new sst.Secret("FalApiKey");
    const googleOauthClientSecret = new sst.Secret("GoogleOauthClientSecret");
    const jwtSecretKey = new sst.Secret("JwtSecretKey");
    const authSessionSecret = new sst.Secret("AuthSessionSecret");
    const fernetEncryptionKey = new sst.Secret("FernetEncryptionKey");
    const stripeSecretKey = new sst.Secret("StripeSecretKey");
    const stripeWebhookSecret = new sst.Secret("StripeWebhookSecret");

    const localDatabaseUrl =
      process.env.LOCAL_DATABASE_URL ??
      "postgresql+psycopg://postgres:postgres@127.0.0.1:5435/ohgraffy";

    // 2. Private S3 media bucket (ohgraffy-<stage>-media-<account>)
    //    In `dev`, this bucket is also reused for local development.
    const mediaBucket = new sst.aws.Bucket("Media", {
      cors: {
        allowMethods: ["GET", "HEAD"],
        allowOrigins: [
          frontendOrigin,
          landingOrigin,
          `https://${appDomain}`,
          `https://${landingDomain}`,
        ],
        allowHeaders: ["*"],
      },
      transform: {
        bucket: (args) => {
          args.bucket = $interpolate`${prefix}-media-${accountId}`;
        },
      },
    });

    // 3. FastAPI Serverless Lambda (ohgraffy-<stage>-api)
    //    - `sst dev` ($dev=true): Live Lambda tunnel -> backend/lambda_handler.py (Mangum) -> localhost Docker Postgres
    //    - `sst deploy` ($dev=false): ARM64 Container Lambda (Dockerfile + Uvicorn + Lambda Web Adapter) + RESPONSE_STREAM
    const api = new sst.aws.Function("Api", {
      name: `${prefix}-api`,
      runtime: "python3.12",
      handler: "backend/lambda_handler.handler",
      architecture: "arm64",
      memory: "1024 MB",
      timeout: "5 minutes",
      streaming: !$dev,
      python: {
        container: !$dev,
      },
      hook: !$dev
        ? {
            // SST's Python container builder stages only top-level .py files,
            // pyproject.toml, and Dockerfile into .sst/artifacts/Api-src.
            // Copy uv.lock, .dockerignore, and backend/core (including runtime
            // font assets) before docker-build runs so backend/Dockerfile can
            // execute `uv sync --frozen --no-dev` identically locally and in CI.
            async postbuild(dir) {
              const fs = await import("node:fs/promises");
              const path = await import("node:path");
              const backendDir = path.resolve(dir, "..", "..", "..", "backend");
              await fs.copyFile(
                path.join(backendDir, "uv.lock"),
                path.join(dir, "uv.lock"),
              );
              await fs.copyFile(
                path.join(backendDir, ".dockerignore"),
                path.join(dir, ".dockerignore"),
              );
              await fs.cp(
                path.join(backendDir, "core"),
                path.join(dir, "core"),
                {
                  recursive: true,
                  filter: (src) => {
                    const base = path.basename(src);
                    return (
                      base !== "__pycache__" &&
                      base !== ".DS_Store" &&
                      !base.endsWith(".pyc") &&
                      !base.endsWith(".pyo")
                    );
                  },
                },
              );
            },
          }
        : undefined,
      url: {
        cors: false, // FastAPI CORSMiddleware owns CORS headers exclusively
      },
      link: [mediaBucket],
      transform: {
        role: (args) => {
          args.name = `${prefix}-api-role`;
        },
        function: (args) => {
          // For container deploys, clear SST's generated imageConfig.commands so
          // Lambda runs Dockerfile ENTRYPOINT (Uvicorn + Lambda Web Adapter)
          // without passing the Python handler string as an extra CLI arg.
          if (!$dev) {
            args.imageConfig = undefined;
          }
        },
      },
      environment: {
        ENV: isProd ? "production" : "development",
        AWS_S3_BUCKET: mediaBucket.name,
        FRONTEND_URL: frontendOrigin,
        LANDING_URL: landingOrigin,
        API_URL: apiOrigin,
        CSRF_COOKIE_DOMAIN: $dev ? "" : rootDomain,
        GOOGLE_OAUTH_CLIENT_ID:
          "198254519613-2lqv10fqhpm5731lhf2192n6tpdalo1h.apps.googleusercontent.com",
        STRIPE_CUSTOMER_PORTAL_URL:
          "https://billing.stripe.com/p/login/fZu7sK4PB0mUgb5ftzdwc00",
        STRIPE_LIVEMODE: isProd ? "true" : "false",
        DATABASE_URL: databaseUrl ? databaseUrl.value : localDatabaseUrl,
        OPENAI_API_KEY: openaiApiKey.value,
        ANTHROPIC_API_KEY: anthropicApiKey.value,
        FAL_API_KEY: falApiKey.value,
        GOOGLE_OAUTH_CLIENT_SECRET: googleOauthClientSecret.value,
        JWT_SECRET_KEY: jwtSecretKey.value,
        AUTH_SESSION_SECRET: authSessionSecret.value,
        FERNET_ENCRYPTION_KEY: fernetEncryptionKey.value,
        STRIPE_SECRET_KEY: stripeSecretKey.value,
        STRIPE_WEBHOOK_SECRET: stripeWebhookSecret.value,
      },
    });

    // 4. Custom domain CloudFront Router (ohgraffy-<stage>-api -> api(-dev).ohgraffy.com)
    //    Router attaches AWS Managed-AllViewerExceptHostHeader automatically
    //    (forwarding cookies, Origin, X-CSRF-Token, stripe-signature, query strings).
    const apiRouter = new sst.aws.Router("ApiRouter", {
      domain: {
        name: apiDomain,
        dns: cloudflareDns,
      },
      routes: {
        "/*": {
          url: api.url,
          // AWS Managed-CachingDisabled policy for dynamic API responses
          cachePolicy: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
        },
      },
      transform: {
        cdn: (args) => {
          args.comment = `${prefix}-api`;
          // Bump CloudFront origin read timeout from SST's 20s default to 60s
          // for Fal.ai renders, PDF exports, and LLM first-byte latency.
          args.transform = {
            distribution: (distArgs) => {
              distArgs.origins = $util.output(distArgs.origins).apply((origins) =>
                origins.map((origin) =>
                  origin.customOriginConfig
                    ? {
                        ...origin,
                        customOriginConfig: {
                          ...origin.customOriginConfig,
                          originReadTimeout: 60,
                        },
                      }
                    : origin,
                ),
              );
            },
          };
        },
      },
    });

    // 5. App Frontend SPA (app.ohgraffy.com in prod; Vite localhost:5173 in sst dev)
    const frontend = new sst.aws.StaticSite("Frontend", {
      path: "frontend",
      build: {
        command: "bun install --frozen-lockfile && bun run build",
        output: "dist",
      },
      dev: {
        command: "bun run dev -- --port 5173",
        url: "http://localhost:5173",
      },
      environment: {
        VITE_BACKEND_URL: apiOrigin,
      },
      domain: {
        name: appDomain,
        dns: cloudflareDns,
      },
      transform: {
        assets: (args) => {
          args.transform = {
            ...args.transform,
            bucket: (bucketArgs) => {
              bucketArgs.bucket = $interpolate`${prefix}-frontend-${accountId}`;
            },
          };
        },
        cdn: (args) => {
          args.comment = `${prefix}-frontend`;
        },
      },
    });

    // 6. Marketing Landing SPA (ohgraffy.com in prod; Vite localhost:5174 in sst dev)
    const landing = new sst.aws.StaticSite("Landing", {
      path: "landing",
      build: {
        command: "bun install --frozen-lockfile && bun run build",
        output: "dist",
      },
      dev: {
        command: "bun run dev -- --port 5174",
        url: "http://localhost:5174",
      },
      environment: {
        VITE_API_URL: apiOrigin,
        VITE_APP_URL: frontendOrigin,
      },
      domain: {
        name: landingDomain,
        redirects: isProd ? [`www.${rootDomain}`] : undefined,
        dns: cloudflareDns,
      },
      transform: {
        assets: (args) => {
          args.transform = {
            ...args.transform,
            bucket: (bucketArgs) => {
              bucketArgs.bucket = $interpolate`${prefix}-landing-${accountId}`;
            },
          };
        },
        cdn: (args) => {
          args.comment = `${prefix}-landing`;
        },
      },
    });

    return {
      stage,
      apiUrl: apiRouter.url,
      apiFunctionUrl: api.url,
      frontendUrl: frontend.url,
      landingUrl: landing.url,
      mediaBucket: mediaBucket.name,
    };
  },
});
