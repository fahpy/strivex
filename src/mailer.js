'use strict';

const nodemailer = require('nodemailer');

const cleanHeader = value => String(value || '').replace(/[\r\n]/g, '').slice(0, 998);

function createMailer(config, logger = console) {
  const transport = config.smtp.host ? nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    ...(config.smtp.user && config.smtp.pass
      ? { auth: { user: config.smtp.user, pass: config.smtp.pass } }
      : {})
  }) : null;

  async function send(to, subject, text) {
    const recipient = cleanHeader(to);
    if (!transport || !recipient) {
      logger.warn('[Strivex email not sent] SMTP or recipient is not configured.');
      return false;
    }
    try {
      await transport.sendMail({
        from: cleanHeader(config.smtp.from || config.smtp.user),
        to: recipient,
        subject: cleanHeader(subject),
        text: String(text || '')
      });
      return true;
    } catch (error) {
      logger.error(JSON.stringify({ level: 'error', event: 'email_delivery_failed', code: error.code || null }));
      return false;
    }
  }

  return { send };
}

module.exports = { cleanHeader, createMailer };
