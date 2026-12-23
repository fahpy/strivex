'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { sha } = require('../auth');
const { validPublicSubmission } = require('../validation');
const { esc, WA } = require('../views');
const { transaction } = require('../db');

const ABOUT = 'Built for players who refuse to lose traction in the 90th minute, Strivex engineers performance athletic socks and grip-focused soccer socks for both individual athletes (B2C) and clubs, academies, distributors, and retail buyers (B2B). Under the leadership of CEO Mubashir Iqbal, we combine high-density yarn tension, targeted arch compression, breathable micro-channels, and reinforced heel-and-toe zones so every cut, sprint, and strike feels locked in. Whether you are ordering a single pair for match day or outfitting an entire squad with custom colors and bulk tiers, Strivex delivers consistency at scale. Direct inquiries & WhatsApp: +92 317 7192694.';

function createStorefrontRouter({ db, config, views, mailer }) {
  const router = express.Router();
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const prods = where => all(`SELECT * FROM products WHERE (b2c=1 OR b2b=1) ${where} ORDER BY position,id`);
  const page = views.page;

  router.get('/', (req, res) => page(req, res, {
    title: 'Grip soccer socks and performance socks',
    desc: 'Strivex makes grip soccer socks and athletic socks for players, clubs and distributors.',
    body: `<section class="hero"><h1>Lock in until the 90th minute</h1><p>Grip-focused soccer socks for one player or a whole squad.</p><a class="btn" href="/products?mode=b2c">Shop single pairs</a> <a class="btn alt" href="/products?mode=b2b">Buy for a team</a></section>
<h2>Featured socks</h2><div class="grid">${prods('AND featured=1').map(views.productCard).join('')}</div>
<h2>What holds you in place</h2><div class="grid">${[['High-density yarn', 'Firm tension that keeps its shape.'], ['Arch compression', 'Targeted support under the midfoot.'], ['Micro-channels', 'Airflow where heat builds.'], ['Reinforced heel and toe', 'Extra strength where socks wear first.']].map(([title, text]) => `<div class="card"><h3>${title}</h3><p>${text}</p></div>`).join('')}</div>
<section class="trust-strip" aria-label="Strivex ordering options"><div><strong>01</strong><span>Single pairs for match day</span></div><div><strong>02</strong><span>Squad and club quantities</span></div><div><strong>03</strong><span>Private-label inquiries</span></div><div><strong>04</strong><span>Direct CEO contact</span></div></section>
<section class="band"><h2>Clubs, academies and retailers</h2><p>Custom colours and bulk pricing.</p><a class="btn" href="/partnership">See wholesale tiers</a></section>`
  }));

  router.get('/products', (req, res) => {
    const products = prods('');
    const options = values => values.map(value => `<option>${esc(value)}</option>`).join('');
    page(req, res, {
      title: 'Products',
      desc: 'Filter Strivex socks by category, colour, price, stock and retail or bulk.',
      ld: products.map(product => ({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.name,
        sku: product.sku,
        description: product.description,
        offers: {
          '@type': 'Offer',
          price: (product.price * (1 - (product.discount || 0) / 100)).toFixed(2),
          priceCurrency: 'USD',
          availability: `https://schema.org/${product.stock > 0 ? 'InStock' : 'OutOfStock'}`
        }
      })),
      body: `<h1>Products</h1><form id="filters" class="filters"><select name="mode" aria-label="Retail or bulk"><option value="">Retail and bulk</option><option value="b2c">Single pair</option><option value="b2b">Bulk</option></select>
<select name="cat" aria-label="Product category"><option value="">All categories</option>${options(all('SELECT name FROM categories ORDER BY position,id').map(category => category.name))}</select>
<select name="color" aria-label="Product colour"><option value="">All colours</option>${options([...new Set(products.flatMap(product => product.colors.split(',').map(value => value.trim()).filter(Boolean)))])}</select>
<input name="max" type="number" min="0" placeholder="Max price" aria-label="Maximum price"><input name="minstock" type="number" min="0" placeholder="Minimum pairs in stock" aria-label="Minimum stock"><label><input name="stock" type="checkbox"> In stock only</label></form>
<div class="grid">${products.map(views.productCard).join('')}</div><p id="empty" hidden aria-live="polite">No socks match. Clear a filter.</p>`
    });
  });

  router.get('/about', (req, res) => page(req, res, {
    title: 'About us', desc: 'About Strivex and CEO Mubashir Iqbal.',
    body: `<h1>About us</h1><p class="lead">${esc(ABOUT)}</p>`
  }));
  router.get('/vision', (req, res) => page(req, res, {
    title: 'Our vision', desc: 'Strivex goals for materials, sustainability and club supply.',
    body: '<h1>Our vision</h1><p>These are goals we are working toward.</p><h2>Material research</h2><p>Test yarns and grip patterns for longer-lasting traction.</p><h2>Circular manufacturing</h2><p>Reduce offcuts and packaging, and explore recycled yarns.</p><h2>Club supply roadmap</h2><p>Start with dependable squad orders, then grow distributor partnerships region by region.</p>'
  }));
  router.get('/order', (req, res) => page(req, res, {
    title: 'Custom order', desc: 'Order socks, request a bulk quote or ask about sponsorship.',
    body: `<h1>Custom order</h1>${views.publicForm(req, req.query.product ? 'B2C order' : 'B2B quote', String(req.query.product || ''))}`
  }));
  router.get('/partnership', (req, res) => page(req, res, {
    title: 'Partnership', desc: 'Wholesale tiers, MOQ calculator, private label and distributor onboarding.',
    body: `<h1>Partnership</h1><table><tr><th>Tier</th><th>Pairs</th><th>Discount</th></tr><tr><td>Squad</td><td>50 to 199</td><td>15%</td></tr><tr><td>Club</td><td>200 to 999</td><td>22%</td></tr><tr><td>Distributor</td><td>1000+</td><td>30%</td></tr></table><p>Indicative tiers. Your written quote is final.</p>
<h2>Estimate your order</h2><div class="form"><input id="players" type="number" min="1" placeholder="Players" aria-label="Number of players"><input id="pairs" type="number" min="1" placeholder="Pairs per player" aria-label="Pairs per player"><input id="unit" type="number" min="0" step="0.01" placeholder="Unit price in USD" aria-label="Unit price in US dollars"><output id="moq" aria-live="polite">Minimum bulk order: 50 pairs</output></div>
<h2>Private label and distributors</h2><p>Tell us your colours, logo, market and monthly volume.</p>${views.publicForm(req, 'B2B quote')}`
  }));
  router.get('/contact', (req, res) => page(req, res, {
    title: 'Contact us', desc: 'Contact Mubashir Iqbal and Strivex by WhatsApp or form.',
    body: `<h1>Contact us</h1><p>Mubashir Iqbal, CEO</p><p><a class="btn" href="${WA}" target="_blank" rel="noopener">Chat on WhatsApp</a></p>${views.publicForm(req, 'Contact')}`
  }));

  const publicSubmitLimit = rateLimit({ windowMs: 9e5, limit: 8 });
  router.post('/submit', publicSubmitLimit, async (req, res, next) => {
    const body = req.body;
    if (!body.website) {
      const validated = validPublicSubmission(body);
      if (validated.error) return res.status(400).send(validated.error);
      const { field, quantity, token } = validated;
      const hashedToken = token ? sha(token) : null;
      try {
        const inserted = transaction(db, () => {
          if (hashedToken && get('SELECT id FROM inbox WHERE submission_token=?', hashedToken)) return false;
          run(
            'INSERT INTO inbox(kind,name,email,phone,product,qty,message,submission_token) VALUES(?,?,?,?,?,?,?,?)',
            field('kind'), field('name'), field('email'), field('phone'), field('product'), quantity, field('message'), hashedToken
          );
          return true;
        });
        if (inserted) {
          await mailer.send(
            config.notifyEmail,
            `New Strivex ${field('kind')}`,
            ['name', 'email', 'phone', 'product', 'qty', 'message'].map(key => `${key}: ${field(key)}`).join('\n')
          );
        }
      } catch (error) {
        return next(error);
      }
    }
    page(req, res, {
      title: 'Request received', desc: 'Thank you', noindex: true,
      body: `<h1>Request received</h1><p>We saved your request. For a faster reply, <a href="${WA}">message us on WhatsApp</a>.</p>`
    });
  });

  router.get('/p/:slug', (req, res, next) => {
    const record = get('SELECT * FROM pages WHERE slug=?', req.params.slug);
    if (!record) return next();
    page(req, res, {
      title: record.title,
      desc: record.meta,
      body: `<h1>${esc(record.title)}</h1>${String(record.body).split('\n').filter(line => line.trim())
        .map(line => line.startsWith('## ') ? `<h2>${esc(line.slice(3))}</h2>` : `<p>${esc(line)}</p>`).join('')}`
    });
  });
  router.get('/robots.txt', (req, res) => res.type('text').send(`User-agent: *\nDisallow: /admin\nSitemap: ${config.site}/sitemap.xml`));
  router.get('/sitemap.xml', (req, res) => res.type('xml').send(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/products', '/about', '/vision', '/partnership', '/order', '/contact', ...all('SELECT slug FROM pages').map(record => `/p/${record.slug}`)].map(url => `<url><loc>${esc(config.site + url)}</loc></url>`).join('')}</urlset>`
  ));

  return router;
}

module.exports = { createStorefrontRouter };
