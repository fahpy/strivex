const { createApp } = require('../server');

let app;
module.exports = (req, res) => {
  if (!app) app = createApp();
  return app(req, res);
};
