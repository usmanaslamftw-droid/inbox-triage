import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 8080;

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
// Gmail OAuth callback lands here; hand the code/state back to the SPA.
app.get('/oauth2callback', (req, res) => {
  const q = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect('/' + q);
});
app.get('/healthz', (_req, res) => res.send('ok'));
app.listen(PORT, () => console.log(`inbox-triage listening on ${PORT}`));
