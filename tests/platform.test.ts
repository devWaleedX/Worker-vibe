import assert from 'node:assert';
import { getDb, queryAll, getFullApplicantProfile, hydrateOpportunityRow } from '../src/server/db.ts';
import { evaluateOpportunityMatch } from '../src/server/recommendationEngine.ts';
import { generateSitemapXml, injectServerSeo } from '../src/server/seo.ts';

async function runVerificationSuite() {
  const db = await getDb();

  // 1. Verify Relational Schema & Seed Integrity
  const opps = queryAll<Record<string, unknown>>(db, `SELECT * FROM opportunities`);
  assert.ok(opps.length >= 12, 'Should seed at least 12 international opportunities across categories');

  // 2. Verify Weighted Recommendation Engine & Hard Exclusion Rules
  const amiraProfile = getFullApplicantProfile(db, 'usr_applicant_1');
  assert.ok(amiraProfile, 'Applicant profile should hydrate cleanly');

  const munichJobRow = opps.find((o) => o.slug === 'software-engineer-germany')!;
  const munichJob = hydrateOpportunityRow(db, munichJobRow);
  const munichMatch = evaluateOpportunityMatch(amiraProfile!, munichJob);
  assert.strictEqual(munichMatch.eligible, true, 'Amira should be eligible for Munich SWE role');
  assert.ok(munichMatch.score >= 80, `Expected high match score >=80, got ${munichMatch.score}`);

  // PhD requires MASTERS; Amira holds BACHELORS -> Mandatory Exclusion Rule must fire!
  const phdRow = opps.find((o) => o.slug === 'max-planck-doctoral-position-intelligent-systems')!;
  const phdOpp = hydrateOpportunityRow(db, phdRow);
  const phdMatch = evaluateOpportunityMatch(amiraProfile!, phdOpp);
  assert.strictEqual(
    phdMatch.eligible,
    false,
    'Mandatory degree requirement (MASTERS) must exclude BACHELORS profile'
  );
  assert.strictEqual(phdMatch.score, 0, 'Excluded opportunity must score 0');

  // 3. Verify SEO XML Sitemap Excludes Expired Opportunities
  const sitemap = generateSitemapXml(db, 'https://globalopportunityhub.org');
  assert.ok(
    sitemap.includes('/jobs/software-engineer-germany'),
    'Active job must appear in XML sitemap'
  );
  assert.ok(
    !sitemap.includes('singapore-fintech-fellowship-2026-archive'),
    'Expired opportunity must be excluded from XML sitemap'
  );

  // 4. Verify Server-Side Metadata & JSON-LD Injection
  const baseHtml = `<!doctype html><html><head><title>Default</title><meta name="description" content="Default" /><link rel="canonical" href="http://x/" id="canonical-link" /><meta property="og:title" content="Default" /><meta property="og:description" content="Default" /><meta name="twitter:title" content="Default" /><meta name="twitter:description" content="Default" /><!--SSR_JSON_LD--></head><body><!--SSR_CRAWLABLE_SUMMARY--></body></html>`;
  const detailHtml = injectServerSeo(
    baseHtml,
    db,
    '/jobs/software-engineer-germany',
    'https://globalopportunityhub.org'
  );
  assert.ok(detailHtml.includes('JobPosting'), 'Job detail page must embed JobPosting JSON-LD');
  assert.ok(
    detailHtml.includes('Siemens Grid Technologies'),
    'Job detail page must inject crawlable organization title'
  );

  console.log('ALL PLATFORM TESTS PASSED: DB, Recommendation Engine, Sitemap & SSR SEO verified.');
}

runVerificationSuite().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
