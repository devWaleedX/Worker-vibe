import fs from 'fs';
import path from 'path';
import express from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { getDb } from './src/server/db.ts';
import { migrateLegacyPendingReviewSubmissions } from './src/server/identityVerification.ts';
import { createApiRouter } from './src/server/apiRoutes.ts';
import {
  injectServerSeo,
  generateSitemapXml,
  generateRobotsTxt
} from './src/server/seo.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const db = await getDb();
  migrateLegacyPendingReviewSubmissions(db);
  const app = express();

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  // Dynamic XML Sitemap & Robots.txt
  app.get('/sitemap.xml', (req, res) => {
    const baseUrl =
      process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(generateSitemapXml(db, baseUrl));
  });

  app.get('/robots.txt', (req, res) => {
    const baseUrl =
      process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(generateRobotsTxt(baseUrl));
  });

  // Shared REST API
  app.use('/api', createApiRouter());

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom'
    });
    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const rawHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        const transformed = await vite.transformIndexHtml(url, rawHtml);
        const baseUrl =
          process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
        const seoHtml = injectServerSeo(transformed, db, url, baseUrl);
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(seoHtml);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath, { index: false }));

    app.get('*', (req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      const fallbackFile = path.resolve(process.cwd(), 'index.html');
      const rawHtml = fs.existsSync(indexFile)
        ? fs.readFileSync(indexFile, 'utf-8')
        : fs.readFileSync(fallbackFile, 'utf-8');
      const baseUrl =
        process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const seoHtml = injectServerSeo(rawHtml, db, req.originalUrl, baseUrl);
      res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(seoHtml);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Global Opportunity Hub server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to initialize server:', err);
  process.exit(1);
});
