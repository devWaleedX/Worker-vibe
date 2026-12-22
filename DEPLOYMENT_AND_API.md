# Global Opportunity Hub — Deployment, Database & API Architecture

## 1. Architecture Overview
- **Public SEO Website (`src/web/*` + SSR injection in `server.ts`)**: Handles organic search traffic, crawlable GEO HTML summaries, Schema.org JSON-LD (`Organization`, `WebSite`, `JobPosting`, `Course`, `Article`, `BreadcrumbList`), dynamic `<title>` / OpenGraph / Canonical URLs, `/sitemap.xml` (automatically omitting expired listings), and `/robots.txt`.
- **Authenticated Workspace (`src/dashboard/*`)**: Lazy-loaded Jet White SaaS workspace serving three RBAC experiences:
  - **Applicant (`/dashboard/*`)**: Multi-version Digital CV builder, printable PDF CV sheet, weighted deterministic 0–100 recommendation engine with hard exclusion gates, saved shortlist, internal application tracker, notifications, and GDPR data export/deletion.
  - **Employer (`/company/*`)**: Strict tenant-isolated organization profile, job/internship publisher with duplicate detection, and private Candidate ATS with Digital CV & document review.
  - **Admin & Super Admin (`/admin/*`)**: Live SQL telemetry, listing moderation (publish/unpublish/feature/expire), organization verification badges, user suspension, report resolution, and immutable permission-checked audit logs.
- **Database Layer (`prisma/schema.prisma` + `src/server/db.ts`)**: Normalized 30-table MySQL 8 Prisma schema alongside an embedded persistent SQLite (`sql.js`) engine (`data/global_opportunity_hub.sqlite`) for zero-configuration container execution.

## 2. Commands
```bash
# Development server (Express API + Vite on Port 3000)
npm run dev

# Type-check & lint verification
npm run lint

# Build production client bundle
npm run build

# Run automated verification suite (DB, Recommendations, SEO & Sitemap)
npx tsx tests/platform.test.ts

# Production MySQL 8 Prisma migration commands
npx prisma migrate deploy
npx prisma generate

# Start production server
NODE_ENV=production npm start
```

## 3. Core REST API Endpoints
- `POST /api/auth/register/applicant` · `POST /api/auth/register/company` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me`
- `GET /api/stats` · `GET /api/opportunities` · `GET /api/opportunities/suggestions` · `GET /api/opportunities/:slug`
- `POST /api/opportunities/:id/external-click` · `POST /api/opportunities/:id/apply` · `POST /api/opportunities/:id/report`
- `GET /api/companies` · `GET /api/companies/:slug` · `GET /api/guides` · `GET /api/guides/:slug` · `POST /api/newsletter/subscribe`
- `GET /api/applicant/overview` · `GET|PUT /api/applicant/profile` · `POST|DELETE /api/applicant/education` · `POST|DELETE /api/applicant/experience` · `POST|DELETE /api/applicant/cv-versions` · `GET /api/applicant/recommendations` · `GET|POST /api/applicant/saved` · `GET /api/applicant/applications` · `GET /api/applicant/export-data`
- `GET /api/company/dashboard` · `PUT /api/company/profile` · `POST|PATCH|DELETE /api/company/opportunities` · `GET /api/company/applications` · `PATCH /api/company/applications/:id/status`
- `GET /api/admin/overview` · `GET|POST|PATCH /api/admin/opportunities` · `GET|PATCH /api/admin/companies` · `GET|PATCH /api/admin/users` · `PATCH /api/admin/reports/:id`
