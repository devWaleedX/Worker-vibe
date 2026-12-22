import type { Database } from 'sql.js';
import { OPPORTUNITY_CATEGORIES } from '../shared/types.ts';
import { queryAll, queryOne, hydrateOpportunityRow } from './db.ts';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getOpportunityCanonicalPath(type: string, slug: string): string {
  if (type === 'INTERNATIONAL_JOB' || type === 'REMOTE_JOB') return `/jobs/${slug}`;
  if (type === 'INTERNATIONAL_INTERNSHIP') return `/internships/${slug}`;
  if (
    type === 'FREE_CERTIFICATION' ||
    type === 'FREE_COURSE' ||
    type === 'TRAINING_PROGRAM'
  ) {
    return `/certifications/${slug}`;
  }
  return `/scholarships/${slug}`;
}

export function injectServerSeo(
  htmlTemplate: string,
  db: Database,
  reqPath: string,
  baseUrl: string
): string {
  const cleanPath = reqPath.split('?')[0] || '/';
  const canonicalUrl = `${baseUrl}${cleanPath}`;

  let title = 'Global Opportunity Hub – Jobs, Scholarships & Internships';
  let description =
    'Explore verified international jobs, fully funded scholarships, global internships, fellowships, and free certifications across 60+ countries.';
  const jsonLdObjects: Record<string, unknown>[] = [];
  let crawlableSummaryHtml = '';

  // Base Organization + WebSite Schema on Homepage
  if (cleanPath === '/') {
    jsonLdObjects.push({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Global Opportunity Hub',
      url: baseUrl,
      description
    });
    jsonLdObjects.push({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Global Opportunity Hub',
      url: baseUrl,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${baseUrl}/opportunities?q={search_term_string}`,
        'query-input': 'required name=search_term_string'
      }
    });

    const activeOpps = queryAll<Record<string, unknown>>(
      db,
      `SELECT title, organization_name, country, compensation_text, deadline, type, slug
       FROM opportunities WHERE status = 'PUBLISHED' AND deleted_at IS NULL LIMIT 8`
    );
    crawlableSummaryHtml = `<noscript><section><h1>Global Opportunity Hub</h1><p>${escapeHtml(
      description
    )}</p><ul>${activeOpps
      .map(
        (o) =>
          `<li><a href="${getOpportunityCanonicalPath(String(o.type), String(o.slug))}">${escapeHtml(
            String(o.title)
          )} — ${escapeHtml(String(o.organization_name))} (${escapeHtml(
            String(o.country)
          )}) · ${escapeHtml(String(o.compensation_text))}</a></li>`
      )
      .join('')}</ul></section></noscript>`;
  }

  if (cleanPath === '/paid-projects') {
    title = 'Paid Projects from Verified Companies – Worker Vibes';
    description =
      'Find paid freelance projects published by platform-verified companies, with transparent budgets, project timelines and skill requirements.';
  }

  const paidProjectMatch = cleanPath.match(/^\/paid-projects\/([a-zA-Z0-9-_]+)$/);
  if (paidProjectMatch) {
    const project = queryOne<Record<string, unknown>>(
      db,
      `SELECT p.title, p.summary, p.description, p.budget_type, p.budget_min,
              p.budget_max, p.currency, p.duration, p.slug, c.name AS company_name
       FROM paid_projects p
       JOIN companies c ON c.id = p.company_id
       WHERE p.slug = ? AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
         AND (p.deadline IS NULL OR p.deadline >= ?)
         AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0`,
      [paidProjectMatch[1], new Date().toISOString()]
    );
    if (project) {
      title = `${String(project.title)} – Paid Project at ${String(project.company_name)} | Worker Vibes`;
      description = String(project.summary).slice(0, 158);
      jsonLdObjects.push({
        '@context': 'https://schema.org',
        '@type': 'CreativeWork',
        name: String(project.title),
        description: String(project.description),
        creator: { '@type': 'Organization', name: String(project.company_name) },
        timeRequired: String(project.duration),
        offers: {
          '@type': 'Offer',
          priceCurrency: String(project.currency),
          price: Number(project.budget_min),
          description: `${String(project.budget_type).toLowerCase()} project budget: ${project.budget_min}–${project.budget_max} ${project.currency}`
        }
      });
      crawlableSummaryHtml = `<noscript><article><h1>${escapeHtml(
        String(project.title)
      )}</h1><p>Verified company: ${escapeHtml(String(project.company_name))} · Budget: ${escapeHtml(
        `${project.currency} ${project.budget_min}–${project.budget_max}`
      )} · Duration: ${escapeHtml(String(project.duration))}</p><p>${escapeHtml(
        String(project.summary)
      )}</p><div>${escapeHtml(String(project.description))}</div></article></noscript>`;
    }
  }

  // Detail Pages: /jobs/:slug, /scholarships/:slug, /internships/:slug, /certifications/:slug
  const detailMatch = cleanPath.match(
    /^\/(jobs|scholarships|internships|certifications)\/([a-zA-Z0-9-_]+)$/
  );
  if (detailMatch) {
    const slug = detailMatch[2];
    const row = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE slug = ? AND deleted_at IS NULL`,
      [slug]
    );
    if (row) {
      const opp = hydrateOpportunityRow(db, row);
      title = `${opp.title} at ${opp.organizationName} (${opp.country}) – Global Opportunity Hub`;
      description = opp.summary.slice(0, 158);

      jsonLdObjects.push({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: baseUrl },
          {
            '@type': 'ListItem',
            position: 2,
            name: detailMatch[1].charAt(0).toUpperCase() + detailMatch[1].slice(1),
            item: `${baseUrl}/${detailMatch[1]}`
          },
          { '@type': 'ListItem', position: 3, name: opp.title, item: canonicalUrl }
        ]
      });

      const isExpired = new Date(opp.deadline).getTime() < Date.now() || opp.status === 'EXPIRED';

      if (
        !isExpired &&
        (opp.type === 'INTERNATIONAL_JOB' ||
          opp.type === 'REMOTE_JOB' ||
          opp.type === 'INTERNATIONAL_INTERNSHIP')
      ) {
        jsonLdObjects.push({
          '@context': 'https://schema.org',
          '@type': 'JobPosting',
          title: opp.title,
          description: opp.description,
          datePosted: opp.publishedAt,
          validThrough: opp.deadline,
          employmentType: opp.type === 'INTERNATIONAL_INTERNSHIP' ? 'INTERN' : 'FULL_TIME',
          hiringOrganization: {
            '@type': 'Organization',
            name: opp.organizationName
          },
          jobLocationType: opp.workMode === 'REMOTE' ? 'TELECOMMUTE' : undefined,
          jobLocation: {
            '@type': 'Place',
            address: {
              '@type': 'PostalAddress',
              addressLocality: opp.city,
              addressCountry: opp.country
            }
          }
        });
      } else if (opp.type === 'FREE_CERTIFICATION' || opp.type === 'FREE_COURSE') {
        jsonLdObjects.push({
          '@context': 'https://schema.org',
          '@type': 'Course',
          name: opp.title,
          description: opp.summary,
          provider: {
            '@type': 'Organization',
            name: opp.organizationName
          },
          isAccessibleForFree: true
        });
      }

      crawlableSummaryHtml = `<noscript><article><h1>${escapeHtml(opp.title)}</h1><p>Organization: ${escapeHtml(
        opp.organizationName
      )} | Country: ${escapeHtml(opp.country)} | Funding: ${escapeHtml(
        opp.compensationText
      )} | Deadline: ${escapeHtml(opp.deadline)}</p><p>${escapeHtml(opp.summary)}</p></article></noscript>`;
    }
  }

  // Category / Discovery Pages
  const directoryMap: Record<string, string> = {
    '/opportunities': 'all',
    '/jobs': 'international-jobs',
    '/scholarships': 'fully-funded-scholarships',
    '/internships': 'internships',
    '/certifications': 'free-certifications'
  };
  const catMatch = cleanPath.match(/^\/categories\/([a-z0-9-]+)$/);
  const matchedCatSlug = catMatch ? catMatch[1] : directoryMap[cleanPath];
  if (matchedCatSlug) {
    const catInfo = OPPORTUNITY_CATEGORIES.find((c) => c.slug === matchedCatSlug);
    if (catInfo) {
      title = catInfo.seoTitle;
      description = catInfo.seoDescription;
    }
  }

  // Guides / Blog Detail
  const guideMatch = cleanPath.match(/^\/guides\/([a-zA-Z0-9-_]+)$/);
  if (guideMatch) {
    const post = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM blog_posts WHERE slug = ?`,
      [guideMatch[1]]
    );
    if (post) {
      title = `${String(post.title)} – Global Opportunity Hub`;
      description = String(post.excerpt).slice(0, 158);
      jsonLdObjects.push({
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: String(post.title),
        description: String(post.excerpt),
        author: { '@type': 'Person', name: String(post.author_name) },
        datePublished: String(post.published_at)
      });
    }
  }

  const escapedTitle = escapeHtml(title);
  const escapedDesc = escapeHtml(description);

  let out = htmlTemplate
    .replace(/<title>.*?<\/title>/s, `<title>${escapedTitle}</title>`)
    .replace(
      /<meta\s+name="description"\s+content=".*?"\s*\/>/s,
      `<meta name="description" content="${escapedDesc}" />`
    )
    .replace(
      /<link rel="canonical" href=".*?" id="canonical-link" \/>/,
      `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" id="canonical-link" />`
    )
    .replace(
      /<meta property="og:title" content=".*?" \/>/,
      `<meta property="og:title" content="${escapedTitle}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content=".*?"\s*\/>/s,
      `<meta property="og:description" content="${escapedDesc}" />`
    )
    .replace(
      /<meta name="twitter:title" content=".*?" \/>/,
      `<meta name="twitter:title" content="${escapedTitle}" />`
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content=".*?"\s*\/>/s,
      `<meta name="twitter:description" content="${escapedDesc}" />`
    );

  const jsonLdScript =
    jsonLdObjects.length > 0
      ? jsonLdObjects
          .map((obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`)
          .join('\n')
      : '';

  out = out
    .replace('<!--SSR_JSON_LD-->', jsonLdScript)
    .replace('<!--SSR_CRAWLABLE_SUMMARY-->', crawlableSummaryHtml);

  return out;
}

export function generateSitemapXml(db: Database, baseUrl: string): string {
  const nowIso = new Date().toISOString();
  const staticRoutes = [
    '/',
    '/opportunities',
    '/paid-projects',
    '/jobs',
    '/scholarships',
    '/internships',
    '/certifications',
    '/guides',
    '/about',
    '/contact'
  ];

  // Exclude EXPIRED or past-deadline opportunities automatically
  const activeOpps = queryAll<{ slug: string; type: string; updated_at: string; deadline: string }>(
    db,
    `SELECT slug, type, updated_at, deadline
     FROM opportunities
     WHERE status = 'PUBLISHED' AND deleted_at IS NULL`
  ).filter((o) => new Date(o.deadline).getTime() > Date.now());

  const guides = queryAll<{ slug: string; updated_at: string }>(
    db,
    `SELECT slug, updated_at FROM blog_posts`
  );

  const paidProjects = queryAll<{ slug: string; updated_at: string }>(
    db,
    `SELECT p.slug, p.updated_at
     FROM paid_projects p
     JOIN companies c ON c.id = p.company_id
     WHERE p.status = 'PUBLISHED' AND p.deleted_at IS NULL
       AND (p.deadline IS NULL OR p.deadline >= ?)
       AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0`,
    [nowIso]
  );

  const companies = queryAll<{ slug: string; updated_at: string }>(
    db,
    `SELECT slug, updated_at FROM companies WHERE approval_status = 'APPROVED' AND is_suspended = 0`
  );

  const urls: string[] = [];

  for (const r of staticRoutes) {
    urls.push(
      `  <url><loc>${baseUrl}${r}</loc><lastmod>${nowIso}</lastmod><changefreq>daily</changefreq><priority>${
        r === '/' ? '1.0' : '0.8'
      }</priority></url>`
    );
  }

  for (const cat of OPPORTUNITY_CATEGORIES) {
    if (cat.slug !== 'all') {
      urls.push(
        `  <url><loc>${baseUrl}/categories/${cat.slug}</loc><lastmod>${nowIso}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>`
      );
    }
  }

  for (const opp of activeOpps) {
    const loc = `${baseUrl}${getOpportunityCanonicalPath(opp.type, opp.slug)}`;
    urls.push(
      `  <url><loc>${loc}</loc><lastmod>${opp.updated_at}</lastmod><changefreq>weekly</changefreq><priority>0.9</priority></url>`
    );
  }

  for (const project of paidProjects) {
    urls.push(
      `  <url><loc>${baseUrl}/paid-projects/${project.slug}</loc><lastmod>${project.updated_at}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`
    );
  }

  for (const g of guides) {
    urls.push(
      `  <url><loc>${baseUrl}/guides/${g.slug}</loc><lastmod>${g.updated_at}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`
    );
  }

  for (const c of companies) {
    urls.push(
      `  <url><loc>${baseUrl}/companies/${c.slug}</loc><lastmod>${c.updated_at}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join(
    '\n'
  )}\n</urlset>`;
}

export function generateRobotsTxt(baseUrl: string): string {
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /opportunities',
    'Allow: /jobs/',
    'Allow: /paid-projects/',
    'Allow: /scholarships/',
    'Allow: /internships/',
    'Allow: /certifications/',
    'Allow: /categories/',
    'Allow: /companies/',
    'Allow: /guides/',
    'Disallow: /dashboard/',
    'Disallow: /company/',
    'Disallow: /admin/',
    'Disallow: /api/',
    `Sitemap: ${baseUrl}/sitemap.xml`
  ].join('\n');
}
