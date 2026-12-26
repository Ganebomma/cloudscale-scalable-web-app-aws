# AWS Deployment Guide — CloudScale (primary cloud)

**Project:** Scalable Web App Deployment on Cloud · SkillOrbit Cloud Computing Capstone · Ganesh Bomma

Primary architecture on Amazon Web Services:

```
Users ──HTTPS──▶ Application Load Balancer ──▶ EC2 (Docker container, Auto Scaling group)
                                                      │
                                                      ▼
                                            Amazon RDS PostgreSQL
Monitoring: Amazon CloudWatch (logs, metrics, alarms) + built-in /api/metrics dashboard
Storage (optional): Amazon S3 for static assets / backups
Access control: IAM roles + security groups · Secrets: environment variables only
CI/CD: GitHub Actions (tests + Docker build) → deploy tested image to EC2
```

> **Cost / free-tier warning:** EC2 `t3.micro` and RDS `db.t3.micro` can be
> free-tier eligible, but eligibility depends on your AWS account age, region
> and current AWS offers. An Application Load Balancer is generally **not**
> free. Always check **AWS Billing** before and after deploying, set a billing
> alarm, and stop/delete every resource after the demo (steps at the end).
> Never leave resources running unattended.

---

## 1. Create the RDS PostgreSQL database

1. AWS Console → **RDS** → **Create database** → **PostgreSQL** (16.x).
2. Template: **Free tier** (if offered). DB instance class: `db.t3.micro`.
3. DB instance identifier: `cloudscale-db`. Master username: `cloudscale`.
   Set a strong master password and store it in a password manager — never in Git.
4. Storage: 20 GiB gp3, storage autoscaling off (keeps cost predictable).
5. Connectivity: same VPC as the EC2 instance. **Public access: No.**
6. VPC security group: create `cloudscale-rds-sg`. After the EC2 security group
   exists, add an inbound rule: PostgreSQL `5432` **only from the EC2 security
   group** (not from the internet).
7. Initial database name: `cloudscale`. Automated backups: keep the default
   retention for the demo.
8. Create, wait for **Available**, and note the **endpoint** hostname.

Connection string used later (replace password and endpoint):

```
DATABASE_URL=postgresql://cloudscale:<password>@<rds-endpoint>:5432/cloudscale?sslmode=require
```

## 2. Launch the EC2 virtual server

1. AWS Console → **EC2** → **Launch instance**. Name: `cloudscale-app`.
2. AMI: **Ubuntu Server 24.04 LTS**. Instance type: **t3.micro**.
3. Key pair: create/download one and keep the `.pem` file private.
4. Network: default VPC (or your VPC), auto-assign public IP **enabled**
   (needed for the demo link; with an ALB in front, instances can be private).
5. Security group `cloudscale-ec2-sg` inbound rules:
   - HTTP `80` from `0.0.0.0/0` (or only from the ALB security group)
   - HTTPS `443` from `0.0.0.0/0` (when TLS is terminated on the instance/ALB)
   - SSH `22` from **My IP only** — never `0.0.0.0/0`
   - Do **not** open PostgreSQL `5432` or app port `3000` to the internet.
6. IAM role (optional but recommended): attach a role with only
   `CloudWatchAgentServerPolicy` (logs/metrics) — no admin access.
7. Optional bootstrap: paste `scripts/aws-ec2-user-data.sh` into
   **Advanced details → User data** after setting its `REPO_URL` variable.
   It installs Docker and starts the app; it contains no secrets.
8. Launch and note the **public IPv4 DNS / IP**. That becomes the deployment
   link recorded in `06_Links_and_Instructions.txt`.

## 3. Install Docker and deploy the app (manual path)

```bash
ssh -i your-key.pem ubuntu@<ec2-public-dns>

sudo apt-get update
sudo apt-get install -y docker.io git
sudo systemctl enable --now docker
sudo usermod -aG docker ubuntu   # log out and back in after this

git clone <your-github-repository-url> cloudscale-app
cd cloudscale-app
```

Create the environment file (secrets live only here, never in Git):

```bash
cat > .env <<'EOF'
PORT=3000
NODE_ENV=production
APP_NAME=CloudScale
SESSION_SECRET=<long-random-secret>
DATABASE_URL=postgresql://cloudscale:<password>@<rds-endpoint>:5432/cloudscale?sslmode=require
SEED_DEMO=true
EOF
chmod 600 .env
```

Build and run (container port 3000 published on host port 80):

```bash
docker build -t cloudscale-app .
docker run -d --name cloudscale --restart unless-stopped \
  --env-file .env -p 80:3000 cloudscale-app
```

Alternative with Compose (app + local PostgreSQL — for local testing only,
not a substitute for RDS in the cloud deployment):

```bash
docker compose up -d --build
```

## 4. Verify

```bash
curl http://127.0.0.1/health
# {"status":"ok","app":"CloudScale","database":"PostgreSQL (cloud)",...}
docker logs -f cloudscale
```

Then open `http://<ec2-public-dns>/` in a browser, log in with the demo
account (`demo@cloudscale.local` / `Demo@12345`), submit the form and check
the monitoring dashboard. The database field in `/health` must show
PostgreSQL — if it shows the JSON fallback, `DATABASE_URL` is not set.

## 5. Application Load Balancer + Auto Scaling (scalability layer)

For the scalable production shape (note the ALB cost warning above):

1. EC2 → **Target Groups** → create an HTTP target group, port `80`,
   health-check path `/health`, register the instance.
2. EC2 → **Load Balancers** → **Application Load Balancer**, internet-facing,
   listeners `80` (and `443` with an ACM certificate for HTTPS), forwarding to
   the target group. Its security group allows 80/443 from the internet; the
   EC2 security group then allows 80 **only from the ALB security group**.
3. Create a **Launch Template** from the configured instance (AMI, t3.micro,
   security group, IAM role, user-data script) and an **Auto Scaling group**
   across two Availability Zones with desired capacity 1–2 and a target-tracking
   policy on CPU or request count. New instances bootstrap via user data, pass
   `/health`, and only then receive traffic — this is the basic scalability
   mechanism of the project. The app is stateless (signed tokens), so any
   instance can serve any user.

## 6. CloudWatch monitoring and logs

- The app writes one structured JSON log line per request to stdout.
  `docker logs cloudscale` shows them locally.
- Ship them to **CloudWatch Logs** with the CloudWatch agent or Docker's
  `awslogs` log driver (requires the IAM role from step 2), e.g.:

```bash
docker run -d --name cloudscale --restart unless-stopped \
  --env-file .env -p 80:3000 \
  --log-driver=awslogs \
  --log-opt awslogs-region=<your-region> \
  --log-opt awslogs-group=/cloudscale/app \
  --log-opt awslogs-create-group=true \
  cloudscale-app
```

- In **CloudWatch**, watch EC2 CPU/network, ALB healthy-host count and target
  response time, and RDS connections/storage. Create alarms on high error
  responses and unhealthy hosts. The built-in dashboard (`/api/metrics`)
  complements CloudWatch with app-level uptime, active users and request logs.

## 7. S3 cloud storage (Module 2 configure point)

Amazon S3 is the cloud-storage part of the architecture: static assets
(images/CSS/JS or uploaded files) and database/backup exports live in a bucket
instead of on the EC2 disk, so instances stay disposable and scalable.
The app runs without S3 for the basic demo; configure it as follows:

1. S3 → **Create bucket**, e.g. `cloudscale-assets-<your-name>`, same region
   as EC2/RDS, **Block Public Access ON** by default.
2. Create two prefixes: `assets/` (public static files) and `backups/`
   (private database/backup exports — never public).
3. Bucket policy: allow public read **only** on the `assets/` prefix, nothing
   else. Replace the bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadAssetsOnly",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::cloudscale-assets-example/assets/*"
    }
  ]
}
```

   (With Block Public Access on, first allow bucket policies for this bucket
   in Permissions → Block public access settings, keeping ACLs blocked.)
4. Give the EC2 IAM role a least-privilege policy scoped to this bucket only
   (`s3:PutObject`/`s3:GetObject`/`s3:ListBucket` on the bucket and its
   prefixes) — no account-wide S3 access, and no access keys in code.
5. Tell the app where the bucket is through environment variables in the EC2
   `.env` file (see `.env.example`):

```bash
S3_BUCKET=cloudscale-assets-example
AWS_REGION=ap-south-1
```

6. Optional: enable bucket versioning for backup safety and a lifecycle rule
   to expire old backups, so storage cost stays near zero for the capstone.

## 8. CI/CD flow

GitHub Actions (`.github/workflows/ci.yml`) runs on every push: install,
`npm test` (7 tests), Docker image build. To deploy the tested version to EC2:

```bash
ssh -i your-key.pem ubuntu@<ec2-public-dns>
cd cloudscale-app && git pull
docker build -t cloudscale-app .
docker stop cloudscale && docker rm cloudscale
docker run -d --name cloudscale --restart unless-stopped \
  --env-file .env -p 80:3000 cloudscale-app
curl http://127.0.0.1/health
```

With an Auto Scaling group, publish a new launch-template version instead and
let instance refresh replace instances behind the load balancer.

## 9. Stop / delete resources after the demo (avoid charges)

1. **Auto Scaling group:** set desired capacity to 0, then delete the group
   and launch template.
2. **Load balancer:** delete the ALB and its target group.
3. **EC2:** stop the instance for a pause, or **terminate** it to end charges.
   Delete unattached EBS volumes and release any Elastic IP.
4. **RDS:** delete the database (take a final snapshot only if you need the
   data; snapshots also cost money) and delete old snapshots.
5. **S3:** empty and delete the bucket if created. **CloudWatch:** delete log
   groups/alarms if no longer needed.
6. Check **AWS Billing → Bills / Cost Explorer** the next day to confirm
   charges have stopped.

## Alternative backup demo (not the primary architecture)

The same codebase can run on Render (`render.yaml`) or serverlessly on
Vercel/Netlify (`vercel.json`, `netlify.toml`) as a backup demo link.
**AWS (EC2 + ALB + RDS + CloudWatch) is the primary cloud for this project.**
