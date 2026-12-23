'use strict';

const crypto = require('node:crypto');
const { CMS, INBOX_STATUSES } = require('./validation');

const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));
const randomHex = bytes => crypto.randomBytes(bytes).toString('hex');
const WA = 'https://wa.me/923177192694';

function createViews({ db, config }) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const hidden = req => `<input type="hidden" name="_csrf" value="${esc(req.csrf)}">`;

  function page(req, res, { title, desc, body, ld = [], noindex = false }) {
    const url = config.site + req.path;
    const nav = place => all('SELECT * FROM menu WHERE place=? ORDER BY position,id', place)
      .map(item => {
        const href = /^(\/(?!\/)|https:\/\/)/.test(item.url) ? item.url : '#';
        return `<a href="${esc(href)}">${esc(item.label)}</a>`;
      }).join('');
    const admin = req.path.startsWith('/admin');
    const data = [
      { '@context': 'https://schema.org', '@type': 'Organization', name: 'Strivex', url: config.site, telephone: '+92 317 7192694' },
      {
        '@context': 'https://schema.org', '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${config.site}/` },
          { '@type': 'ListItem', position: 2, name: title, item: url }
        ]
      },
      ...ld
    ];
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | Strivex</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}">${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:type" content="website"><meta name="twitter:card" content="summary">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">
<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script><script src="/app.js" defer></script></head>
<body class="${admin ? 'admin-shell' : 'storefront-shell'}"><a class="skip-link" href="#main-content">Skip to content</a><header><a class="logo" href="/">STRIVEX</a><button class="menu-toggle" type="button" data-menu-toggle aria-controls="site-nav" aria-expanded="false"><span class="menu-toggle-label">Menu</span><span class="menu-toggle-icon" aria-hidden="true"></span></button><nav id="site-nav" aria-label="Primary navigation">${nav('header')}</nav></header><main id="main-content">${body}</main>
<footer><nav aria-label="Footer navigation">${nav('footer')}</nav><p>Strivex. CEO Mubashir Iqbal. <a href="${WA}">WhatsApp +92 317 7192694</a></p></footer></body></html>`);
  }

  const viewAdmin = (req, res, body) => page(req, res, {
    title: 'Admin', desc: 'Admin', noindex: true, body
  });

  function publicForm(req, kind, product = '') {
    return `<form method="post" action="/submit" class="form">${hidden(req)}<input type="hidden" name="_submission" value="${randomHex(24)}">
<select name="kind" aria-label="Request type">${['B2C order', 'B2B quote', 'Sponsorship', 'Contact'].map(value => `<option ${value === kind ? 'selected' : ''}>${value}</option>`).join('')}</select>
<input name="name" placeholder="Your name" aria-label="Your name" required maxlength="80"><input name="email" type="email" placeholder="Email" aria-label="Email address" required maxlength="120"><input name="phone" placeholder="Phone / WhatsApp" aria-label="Phone or WhatsApp number" maxlength="30">
<input name="product" placeholder="Product SKU" aria-label="Product SKU" value="${esc(product)}" maxlength="60"><input name="qty" type="number" min="1" max="1000000" placeholder="Quantity (pairs)" aria-label="Quantity in pairs">
<textarea name="message" placeholder="Colours, sizes, logo or private label details" aria-label="Request details" required maxlength="2000"></textarea>
<input name="website" class="trap" tabindex="-1" autocomplete="off"><button>Send request</button></form>`;
  }

  const price = product => product.price * (1 - (product.discount || 0) / 100);
  function productCard(product) {
    const cost = price(product);
    return `<article class="card" data-cat="${esc(product.category)}" data-colors="${esc(product.colors).toLowerCase()}" data-price="${cost}" data-stock="${product.stock}" data-b2c="${product.b2c}" data-b2b="${product.b2b}">
<div class="shot">${product.image ? `<img src="/uploads/${esc(product.image)}" alt="${esc(product.name)}" loading="lazy">` : '<span>STRIVEX</span>'}</div>
<h3>${esc(product.name)}</h3><p>${esc(product.category)}. ${esc(product.colors)}</p><p class="price">$${cost.toFixed(2)} ${product.discount > 0 ? `<s>$${product.price.toFixed(2)}</s>` : ''}</p>
${product.b2b ? `<p>${product.bulk_min}+ pairs: $${(cost * (1 - product.bulk_discount / 100)).toFixed(2)} each</p>` : ''}
<button data-open="d${product.id}" aria-haspopup="dialog" aria-controls="d${product.id}">Quick view</button>
<dialog id="d${product.id}" aria-labelledby="d${product.id}-title"><h3 id="d${product.id}-title" tabindex="-1">${esc(product.name)}</h3><p>${esc(product.description)}</p><p>SKU ${esc(product.sku)}. ${product.stock > 0 ? `${product.stock} in stock` : 'Out of stock'}</p>
<a class="btn" href="/order?product=${encodeURIComponent(product.sku)}">${product.can_order && product.stock > 0 ? 'Order now' : 'Send inquiry'}</a><button data-close>Close</button></dialog></article>`;
  }

  function field(table, name, value) {
    const schema = CMS[table];
    if (schema.booleans.includes(name)) {
      return `<label><input type="checkbox" name="${name}" ${value ? 'checked' : ''}> ${name.replace('_', ' ')}</label>`;
    }
    const select = choices => `<label>${name}<select name="${name}">${choices.map(choice => `<option ${choice === value ? 'selected' : ''}>${esc(choice)}</option>`).join('')}</select></label>`;
    if (name === 'category') return select(all('SELECT name FROM categories ORDER BY position,id').map(category => category.name));
    if (name === 'place') return select(['header', 'footer']);
    if (name === 'body' || name === 'description') return `<label>${name}<textarea name="${name}">${esc(value)}</textarea></label>`;
    return `<label>${name.replace('_', ' ')}<input name="${name}" ${schema.numbers.includes(name) ? 'type="number" step="any" min="0"' : ''} value="${esc(value)}"></label>`;
  }

  function editor(req, table, row = {}) {
    const schema = CMS[table];
    const name = row.name || row.label || row.title;
    const initial = schema.fields.map(fieldName => field(
      table,
      fieldName,
      row[fieldName] ?? (schema.booleans.includes(fieldName) && !row.id ? 1 : '')
    )).join('');
    return `<details><summary>${row.id ? esc(name) : 'Add new'}</summary>
<form method="post" action="/admin/e/${table}" class="form" ${table === 'products' ? 'enctype="multipart/form-data"' : ''}>${hidden(req)}<input type="hidden" name="id" value="${row.id || ''}">
${initial}
${table === 'products' ? '<label>photo (JPG, PNG, WEBP, max 3 MB)<input type="file" name="image" accept="image/jpeg,image/png,image/webp"></label><label><input type="checkbox" name="noimage"> remove photo</label>' : ''}
<button>Save</button>${row.id ? '<button name="delete" value="1" class="alt" data-confirm>Delete</button>' : ''}</form></details>`;
  }

  function dashboard(req, res) {
    const low = all('SELECT name,stock FROM products WHERE stock<=10');
    const sections = Object.entries(CMS).map(([table, schema]) =>
      `<h2>${esc(table)}</h2>${all(schema.selectAll).map(row => editor(req, table, row)).join('')}${editor(req, table)}`
    ).join('');
    const inbox = all('SELECT * FROM inbox ORDER BY id DESC LIMIT 200').map(message =>
      `<details><summary>#${message.id} ${esc(message.kind)}: ${esc(message.name)} (${esc(message.status)})</summary>
<p>${esc(message.email)} ${esc(message.phone)}<br>${esc(message.product)} x ${message.qty}<br>${esc(message.message)}<br>${esc(message.created)} UTC</p>
<form method="post" action="/admin/inbox" class="form">${hidden(req)}<input type="hidden" name="id" value="${message.id}"><select name="status" aria-label="Status for lead #${message.id}">${INBOX_STATUSES.map(status => `<option ${status === message.status ? 'selected' : ''}>${status}</option>`).join('')}</select><textarea name="reply" placeholder="Email reply (optional)" aria-label="Reply to lead #${message.id}"></textarea><button>Save</button></form></details>`
    ).join('') || '<p>No requests yet.</p>';
    viewAdmin(req, res, `<h1>Dashboard</h1><form method="post" action="/admin/logout">${hidden(req)}<button>Log out</button></form>
${low.length ? `<p class="warn">Low stock: ${low.map(product => `${esc(product.name)} (${product.stock})`).join(', ')}</p>` : ''}
${sections}
<h2>Media library cleanup</h2><p>Remove uploaded files that are no longer used by a product.</p><form method="post" action="/admin/media/cleanup">${hidden(req)}<button class="alt" data-confirm>Remove unused media</button></form>
<h2>Change admin password</h2><form method="post" action="/admin/password" class="form">${hidden(req)}<input name="current" type="password" placeholder="Current password" aria-label="Current password" required autocomplete="current-password"><input name="next" type="password" placeholder="New password (at least 16 characters)" aria-label="New password" required minlength="16" autocomplete="new-password"><input name="confirm" type="password" placeholder="Confirm new password" aria-label="Confirm new password" required minlength="16" autocomplete="new-password"><button>Update password</button></form>
<h2>Rotate authenticator</h2><p>Re-authenticate to replace the TOTP secret and backup codes and revoke all sessions.</p><form method="post" action="/admin/auth/rotate" class="form">${hidden(req)}<input name="password" type="password" placeholder="Current admin password" aria-label="Current admin password" autocomplete="current-password" required><input name="code" placeholder="Current authenticator or backup code" aria-label="Current authenticator or backup code" autocomplete="one-time-code" required><button class="alt">Rotate authenticator</button></form>
<h2>Orders and leads</h2><p><a href="/admin/export">Download CSV</a></p>${inbox}
<h2>Activity log</h2>${all('SELECT * FROM audit ORDER BY id DESC LIMIT 20').map(entry => `<p>${esc(entry.at)} ${esc(entry.action)}</p>`).join('')}`);
  }

  return { dashboard, editor, hidden, page, productCard, publicForm, viewAdmin };
}

module.exports = { createViews, esc, WA };
