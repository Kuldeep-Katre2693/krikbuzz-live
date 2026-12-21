import express from 'express';
import helmet from 'helmet';
import { handleError } from './middleware/error.ts';
import { healthRouter } from './routes/health.ts';

export const app = express();

app.use(helmet());
app.use(healthRouter);
app.use(handleError);
