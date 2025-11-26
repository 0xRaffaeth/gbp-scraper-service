const express = require('express');
const { GoogleBusinessScraper, LeadQualifier } = require('../scraper');
const dotenv = require('dotenv');

dotenv.config();

const app = express();
app.use(express.json({ limit: '2mb' }));

app.post('/scrape', async (req, res) => {
  try {
    const {
      niche,
      location,
      maxResults,
      headless,
      proxy,
      delayMin,
      delayMax
    } = req.body || {};

    if (!niche || !location) {
      return res.status(400).json({ success: false, error: 'niche and location are required' });
    }

    const scraper = new GoogleBusinessScraper({
      headless: headless ?? true,
      proxy: proxy || process.env.PROXY_URL || null,
      maxResults: maxResults ? Number(maxResults) : Number(process.env.MAX_RESULTS || 50),
      delayMin: delayMin ? Number(delayMin) : Number(process.env.DELAY_MIN_MS || 2000),
      delayMax: delayMax ? Number(delayMax) : Number(process.env.DELAY_MAX_MS || 5000)
    });

    const leads = await scraper.processLeads(niche, location);
    const qualifiedLeads = leads.map(lead => ({
      ...lead,
      qualification: LeadQualifier.calculate(lead),
      search_query: niche,
      search_location: location,
      scraped_at: new Date().toISOString()
    }));

    res.json({ success: true, count: qualifiedLeads.length, data: qualifiedLeads });
  } catch (error) {
    console.error('[SCRAPE ERROR]', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`GBP scraper API running on port ${port}`);
});
