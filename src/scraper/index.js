const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { executablePath } = require('puppeteer');

puppeteer.use(StealthPlugin());

class GoogleBusinessScraper {
  constructor(config = {}) {
    this.config = {
      headless: config.headless !== false,
      proxy: config.proxy || null,
      userAgent: config.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      timeout: config.timeout || 30000,
      maxResults: config.maxResults || 50,
      delayMin: config.delayMin || 2000,
      delayMax: config.delayMax || 5000
    };
    this.browser = null;
    this.page = null;
  }

  async randomDelay() {
    const delay = Math.random() * (this.config.delayMax - this.config.delayMin) + this.config.delayMin;
    await new Promise(resolve => setTimeout(resolve, delay));
  }

  async init() {
    const args = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--disable-gpu',
      '--window-size=1920,1080',
      '--disable-blink-features=AutomationControlled'
    ];

    if (this.config.proxy) {
      args.push(`--proxy-server=${this.config.proxy}`);
    }

    this.browser = await puppeteer.launch({
      headless: this.config.headless,
      executablePath: executablePath(),
      args
    });

    this.page = await this.browser.newPage();

    await this.page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      Object.defineProperty(navigator, 'languages', { get: () => ['pt-BR', 'pt', 'en-US', 'en'] });
    });

    await this.page.setUserAgent(this.config.userAgent);
    await this.page.setViewport({ width: 1920, height: 1080 });
  }

  async search(query, location) {
    const searchQuery = `${query} em ${location}`;
    const url = `https://www.google.com/maps/search/${encodeURIComponent(searchQuery)}`;
    await this.page.goto(url, { waitUntil: 'networkidle2', timeout: this.config.timeout });
    await this.randomDelay();
    await this.page.waitForSelector('div[role="feed"]', { timeout: 15000 });
    return await this.scrollAndCollect();
  }

  async scrollAndCollect() {
    const results = [];
    let previousCount = 0;
    let attempts = 0;
    const maxAttempts = 10;

    while (attempts < maxAttempts && results.length < this.config.maxResults) {
      await this.page.evaluate(() => {
        const feed = document.querySelector('div[role="feed"]');
        if (feed) feed.scrollTop = feed.scrollHeight;
      });

      await this.randomDelay();

      const newData = await this.page.evaluate(() => {
        const items = [];
        const elements = document.querySelectorAll('div[role="feed"] > div > div[jsaction]');
        elements.forEach(el => {
          try {
            const nameEl = el.querySelector('div.fontHeadlineSmall');
            const ratingEl = el.querySelector('span[role="img"]');
            const reviewsEl = el.querySelector('span[role="img"] + span');
            const categoryEl = el.querySelector('div.fontBodyMedium > div > div');
            const addressEl = el.querySelectorAll('div.fontBodyMedium > div')[1];
            if (nameEl) {
              items.push({
                name: nameEl.textContent.trim(),
                rating: ratingEl ? ratingEl.getAttribute('aria-label') : null,
                reviews: reviewsEl ? reviewsEl.textContent.trim() : null,
                category: categoryEl ? categoryEl.textContent.trim() : null,
                address: addressEl ? addressEl.textContent.trim() : null,
                link: el.querySelector('a') ? el.querySelector('a').href : null
              });
            }
          } catch (e) {
            // ignore individual errors
          }
        });
        return items;
      });

      newData.forEach(item => {
        if (!results.find(r => r.name === item.name)) {
          results.push(item);
        }
      });

      if (results.length === previousCount) attempts++;
      else attempts = 0;
      previousCount = results.length;

      const endReached = await this.page.evaluate(() => {
        const feed = document.querySelector('div[role="feed"]');
        return feed && feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 100;
      });
      if (endReached && attempts > 3) break;
    }
    return results.slice(0, this.config.maxResults);
  }

  async enrichProfile(profileUrl) {
    try {
      await this.page.goto(profileUrl, { waitUntil: 'networkidle2', timeout: this.config.timeout });
      await this.randomDelay();

      const details = await this.page.evaluate(() => {
        const data = {};
        const phoneBtn = Array.from(document.querySelectorAll('button')).find(b =>
          b.getAttribute('data-item-id')?.includes('phone')
        );
        data.phone = phoneBtn ? phoneBtn.getAttribute('data-item-id').replace('phone:tel:', '') : null;

        const websiteBtn = Array.from(document.querySelectorAll('a')).find(a =>
          a.getAttribute('data-item-id')?.includes('authority')
        );
        data.website = websiteBtn ? websiteBtn.href : null;

        const hoursBtn = document.querySelector('button[data-item-id="oh"]');
        data.hasHours = !!hoursBtn;

        data.photoCount = document.querySelectorAll('button[jsaction*="photo"]').length;

        const updateText = Array.from(document.querySelectorAll('span')).find(s =>
          s.textContent.includes('atualizado') || s.textContent.includes('ago')
        );
        data.lastUpdate = updateText ? updateText.textContent : null;

        const ownerReplies = document.querySelectorAll('div[data-review-id] div.fontBodySmall').length;
        data.ownerRepliesCount = ownerReplies;
        return data;
      });

      return details;
    } catch (e) {
      return {};
    }
  }

  async processLeads(query, location) {
    await this.init();
    try {
      const basicData = await this.search(query, location);
      const enrichedLeads = [];
      for (let i = 0; i < basicData.length; i++) {
        const lead = basicData[i];
        if (lead.link) {
          const details = await this.enrichProfile(lead.link);
          enrichedLeads.push({ ...lead, ...details });
          await this.randomDelay();
        } else {
          enrichedLeads.push(lead);
        }
      }
      return enrichedLeads;
    } finally {
      await this.close();
    }
  }

  async close() {
    if (this.browser) {
      await this.browser.close();
    }
  }
}

class LeadQualifier {
  static calculate(lead) {
    let score = 0;
    const issues = [];
    const rating = parseFloat(lead.rating?.match(/[\d.]+/)?.[0] || 0);
    if (rating < 3.5) {
      score += 30;
      issues.push('Avaliacao baixa - precisa melhorar reputacao');
    } else if (rating < 4.0) {
      score += 15;
      issues.push('Avaliacao mediana - pode melhorar');
    }
    const reviewCount = parseInt(lead.reviews?.match(/\d+/)?.[0] || 0);
    if (reviewCount < 10) {
      score += 25;
      issues.push('Poucas avaliacoes - baixa prova social');
    } else if (reviewCount < 30) {
      score += 12;
      issues.push('Numero moderado de avaliacoes');
    }
    if (!lead.phone) {
      score += 20;
      issues.push('Telefone nao informado - perda de contatos');
    }
    if (!lead.website) {
      score += 15;
      issues.push('Sem website vinculado');
    }
    if (lead.hasHours === false) {
      score += 10;
      issues.push('Horario de funcionamento nao informado');
    }
    if (lead.photoCount < 5) {
      score += 15;
      issues.push('Poucas fotos - perfil pouco atrativo');
    } else if (lead.photoCount < 10) {
      score += 7;
      issues.push('Galeria de fotos pode ser melhorada');
    }
    if (reviewCount > 5 && lead.ownerRepliesCount === 0) {
      score += 20;
      issues.push('Nao responde avaliacoes - gestao inexistente');
    }
    if (lead.lastUpdate && (lead.lastUpdate.includes('meses') || lead.lastUpdate.includes('months'))) {
      score += 15;
      issues.push('Perfil desatualizado ha meses');
    }
    let priority = 'LOW';
    if (score >= 70) priority = 'HIGH';
    else if (score >= 40) priority = 'MEDIUM';
    return {
      score,
      priority,
      issues,
      qualificationReason: this.generateReason(score, issues)
    };
  }

  static generateReason(score, issues) {
    if (score >= 70) {
      return `Perfil altamente negligenciado com ${issues.length} problemas criticos detectados. Oportunidade de alto impacto.`;
    } else if (score >= 40) {
      return `Perfil com gestao moderada mas com ${issues.length} oportunidades claras de melhoria.`;
    }
    return `Perfil bem gerenciado mas com ${issues.length} pontos de otimizacao.`;
  }
}

module.exports = { GoogleBusinessScraper, LeadQualifier };
