# CloudScale — Scalable Web App Deployment on Cloud

**SkillOrbit Cloud Computing Capstone Project**
Submitted by **Ganesh Bomma**

A dynamic web application deployed on cloud infrastructure with scalability,
monitoring, database integration and continuous deployment — the same workflow
real SaaS companies, startups and e-commerce platforms use in production.

## Live demo

- Deployment link: _(see `06_Links_and_Instructions.txt` in the submission folder)_
- Demo login: `demo@cloudscale.local` / `Demo@12345`
- Health check: `/health` · Monitoring data: `/api/metrics`

## What the project covers

| Module | Implementation |
|---|---|
| 1. Web Application Development | Responsive UI, register/login (scrypt-hashed passwords, signed tokens), database-backed form submissions, REST API |
| 2. Cloud Environment Setup (AWS) | EC2 virtual server, S3 cloud storage (optional), environment variables (`PORT`, `DATABASE_URL`, `SESSION_SECRET`), `/health` + `/ready`, IAM + security groups |
| 3. Database Integration | Amazon RDS PostgreSQL via `DATABASE_URL` with connection pooling; automatic table creation; JSON fallback for zero-setup local demo |
| 4. Scalable Deployment | Stateless Docker container on EC2 (non-root, healthcheck), GitHub integration, GitHub Actions CI/CD, ALB + Auto Scaling concept, monitoring + error logging, rate limiting, load-test script |
| 5. Monitoring Dashboard | Active users, uptime, server status, request logs, error rate, latency; structured logs for Amazon CloudWatch |

## Tech stack

- **Frontend:** HTML, CSS, JavaScript (responsive, no build step)
- **Backend:** Node.js 20 + Express
- **Database:** Amazon RDS PostgreSQL via `pg` pool
- **DevOps:** Docker, Docker Compose, GitHub, GitHub Actions
- **Cloud (primary):** AWS — Application Load Balancer, EC2 (Docker),
  Auto Scaling group, Amazon RDS PostgreSQL, CloudWatch, S3 (optional),
  IAM + security groups. This is exactly the brief's recommended stack:
  HTML/CSS, Node.js, PostgreSQL, AWS EC2, GitHub, Docker, GitHub Actions.

## Run locally (zero setup)

```bash
npm install
npm start
# open http://localhost:3000
```

Without `DATABASE_URL`, the app uses a local JSON demo store automatically.

## Run with Docker + PostgreSQL

```bash
docker compose up --build
# open http://localhost:3000
```

## Deploy to AWS (primary cloud)

Full step-by-step guide: **[docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md)**
(EC2 t3.micro, security groups 80/443/22, Docker install, RDS PostgreSQL,
`.env` with `DATABASE_URL`, health check, CloudWatch logs, ALB + Auto Scaling,
free-tier cost warning and resource cleanup steps).

Included AWS helpers:

- `scripts/aws-ec2-user-data.sh` — EC2 user-data bootstrap (installs Docker,
  clones the repo, starts the container; no secrets hardcoded)
- `deploy/aws-cloudformation.yaml` — basic CloudFormation template
  (EC2 + security groups + RDS PostgreSQL; YAML validated)

Summary: create RDS PostgreSQL → launch EC2 with security groups
(80/443 open, 22 only from your IP, 5432 only from the EC2 security group) →
install Docker → clone repo → create `.env` (`DATABASE_URL` to RDS +
`SESSION_SECRET`, `chmod 600`) → `docker build` + `docker run -p 80:3000` →
verify `/health` → ALB/Auto Scaling + CloudWatch. Check AWS Billing and
stop/delete resources after the demo to avoid charges.

> Alternative backup demo only: the same codebase can run on Render
> (`render.yaml`) or serverlessly on Vercel/Netlify (`vercel.json`,
> `netlify.toml`). **AWS is the primary architecture for this project.**

## Environment variables

| Variable | Purpose |
|---|---|
| `PORT` | Port injected by the cloud platform |
| `DATABASE_URL` | PostgreSQL connection string (cloud database) |
| `SESSION_SECRET` | Secret used to sign login tokens |
| `NODE_ENV` | `production` in the cloud |
| `APP_NAME` | Display name |
| `SEED_DEMO` | Seed the evaluator demo account (`true`/`false`) |

See `.env.example`. Never commit real secrets to Git.

## API

| Method | Route | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | – | Load-balancer health check (app + database) |
| GET | `/ready` | – | Readiness probe |
| POST | `/api/register` | – | Create account, returns token |
| POST | `/api/login` | – | Login, returns token |
| GET | `/api/me` | Bearer | Current user |
| POST | `/api/submissions` | Bearer | Save a form submission |
| GET | `/api/submissions` | Bearer | List my submissions |
| DELETE | `/api/submissions/:id` | Bearer | Delete my submission |
| GET | `/api/metrics` | – | Monitoring dashboard data |

## Tests and scalability check

```bash
npm test                                   # 7 automated API tests
npm start                                  # in one terminal
npm run load-test                          # 200 requests, 20 concurrent
BASE_URL=https://your-app.onrender.com REQUESTS=500 CONCURRENCY=50 npm run load-test
```

## Project structure

```
cloudscale-app/
├── public/index.html          # Frontend UI + monitoring dashboard
├── src/app.js                 # Express app: auth, API, metrics, logging
├── src/db.js                  # PostgreSQL / JSON database layer
├── server.js                  # Entry point, graceful shutdown
├── test/app.test.js           # Automated tests (node:test)
├── scripts/load-test.js       # Concurrency / scalability check
├── docs/schema.sql            # Database schema
├── Dockerfile                 # Production container image
├── docker-compose.yml         # App + PostgreSQL locally
├── docs/AWS_DEPLOYMENT.md     # AWS step-by-step deployment guide
├── scripts/aws-ec2-user-data.sh # EC2 bootstrap user-data script
├── deploy/aws-cloudformation.yaml # Basic AWS CloudFormation template
├── render.yaml                # Alternative backup demo (Render)
├── api/index.js               # Vercel serverless entry point
├── vercel.json                # Vercel rewrites + bundled public assets
├── netlify/functions/api.js   # Netlify Function entry point
├── netlify.toml               # Netlify publish + API redirects
└── .github/workflows/ci.yml   # GitHub Actions CI pipeline
```

## Scalability notes

- **Stateless web tier:** no session data on the server; tokens are signed,
  so any instance can serve any user behind a load balancer.
- **Managed database:** state lives in PostgreSQL, separate from the app
  tier, with connection pooling (`DB_POOL_MAX`).
- **Health-based routing:** `/health` lets the platform stop sending traffic
  to unhealthy instances and restart them.
- **Graceful shutdown:** SIGTERM handling finishes in-flight requests during
  redeploys and scale-in events.
- **Observability:** structured JSON logs on stdout (collected by the cloud
  platform) plus the built-in metrics dashboard.
- **Next steps at larger scale:** Redis for shared rate limiting/cache,
  CDN for static assets, read replicas, and autoscaling rules on CPU/latency.
