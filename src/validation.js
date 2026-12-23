'use strict';

const CMS = Object.freeze({
  products: Object.freeze({
    fields: ['name', 'slug', 'sku', 'category', 'colors', 'price', 'discount', 'stock', 'bulk_min', 'bulk_discount', 'b2c', 'b2b', 'can_order', 'featured', 'description', 'position'],
    selectAll: 'SELECT * FROM products ORDER BY position,id',
    selectById: 'SELECT * FROM products WHERE id=?',
    insert: 'INSERT INTO products(name,slug,sku,category,colors,price,discount,stock,bulk_min,bulk_discount,b2c,b2b,can_order,featured,description,position,image) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    update: 'UPDATE products SET name=?,slug=?,sku=?,category=?,colors=?,price=?,discount=?,stock=?,bulk_min=?,bulk_discount=?,b2c=?,b2b=?,can_order=?,featured=?,description=?,position=?,image=? WHERE id=?',
    delete: 'DELETE FROM products WHERE id=?',
    numbers: ['price', 'discount', 'stock', 'bulk_min', 'bulk_discount', 'position'],
    booleans: ['b2c', 'b2b', 'can_order', 'featured']
  }),
  categories: Object.freeze({
    fields: ['name', 'position'],
    selectAll: 'SELECT * FROM categories ORDER BY position,id',
    selectById: 'SELECT * FROM categories WHERE id=?',
    insert: 'INSERT INTO categories(name,position) VALUES(?,?)',
    update: 'UPDATE categories SET name=?,position=? WHERE id=?',
    delete: 'DELETE FROM categories WHERE id=?',
    numbers: ['position'],
    booleans: []
  }),
  menu: Object.freeze({
    fields: ['label', 'url', 'place', 'position'],
    selectAll: 'SELECT * FROM menu ORDER BY position,id',
    selectById: 'SELECT * FROM menu WHERE id=?',
    insert: 'INSERT INTO menu(label,url,place,position) VALUES(?,?,?,?)',
    update: 'UPDATE menu SET label=?,url=?,place=?,position=? WHERE id=?',
    delete: 'DELETE FROM menu WHERE id=?',
    numbers: ['position'],
    booleans: []
  }),
  pages: Object.freeze({
    fields: ['slug', 'title', 'meta', 'body', 'position'],
    selectAll: 'SELECT * FROM pages ORDER BY position,id',
    selectById: 'SELECT * FROM pages WHERE id=?',
    insert: 'INSERT INTO pages(slug,title,meta,body,position) VALUES(?,?,?,?,?)',
    update: 'UPDATE pages SET slug=?,title=?,meta=?,body=?,position=? WHERE id=?',
    delete: 'DELETE FROM pages WHERE id=?',
    numbers: ['position'],
    booleans: []
  })
});

const REQUEST_KINDS = Object.freeze(['B2C order', 'B2B quote', 'Sponsorship', 'Contact']);
const INBOX_STATUSES = Object.freeze(['new', 'in progress', 'done', 'cancelled']);

function cmsValues(table, body) {
  const schema = CMS[table];
  if (!schema) return { error: 'Unsupported record type.' };
  for (const field of schema.numbers) {
    if (body[field] !== undefined && String(body[field]).trim() !== '') {
      const value = Number(body[field]);
      if (!Number.isFinite(value) || value < 0) return { error: `Enter a valid non-negative number for ${field}.` };
    }
  }
  for (const field of schema.fields) {
    if (!schema.numbers.includes(field) && !schema.booleans.includes(field)
      && String(body[field] || '').length > 2000) {
      return { error: 'Text fields cannot exceed 2,000 characters.' };
    }
  }
  const value = {};
  for (const field of schema.fields) {
    if (schema.booleans.includes(field)) value[field] = body[field] ? 1 : 0;
    else if (schema.numbers.includes(field)) {
      const number = Number(body[field]);
      value[field] = Number.isFinite(number) ? number : 0;
    } else value[field] = String(body[field] || '').trim().slice(0, 2000);
  }
  return { value };
}

function validPublicSubmission(body) {
  const field = key => String(body[key] || '').trim();
  const quantityText = field('qty');
  const quantity = quantityText ? Number(quantityText) : 0;
  if (!REQUEST_KINDS.includes(field('kind')) || !field('name')
    || !/^\S+@\S+\.\S+$/.test(field('email')) || !field('message')
    || field('name').length > 80 || field('email').length > 120 || field('phone').length > 30
    || field('product').length > 60 || field('message').length > 2000
    || !Number.isInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
    return { error: 'Please check the request type, name, email, message and quantity.' };
  }
  const submission = field('_submission');
  if (submission && !/^[a-f0-9]{48}$/.test(submission)) {
    return { error: 'This form expired. Refresh the page and try again.' };
  }
  return { field, quantity, token: submission };
}

function imageExtension(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF'
    && buffer.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@]/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

module.exports = {
  CMS,
  INBOX_STATUSES,
  REQUEST_KINDS,
  cmsValues,
  csvCell,
  imageExtension,
  validPublicSubmission
};
