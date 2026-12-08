import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import apiRouter from './routes/index.js';
import { errorHandler } from './lib/http.js';

const app = express();

// CORS: si CORS_ORIGIN está definido (lista separada por comas) se restringe a esos orígenes
const origins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(origins.length ? { origin: origins } : {}));
app.use(express.json({ limit: '1mb' }));
app.disable('x-powered-by');

app.get('/', (_req, res) => res.json({ app: 'La Constructora API', version: '2.0.0' }));
app.use('/api', apiRouter);
app.use((_req, res) => res.status(404).json({ message: 'Ruta no encontrada.' }));
app.use(errorHandler);

export default app;
