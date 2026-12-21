import { app } from './app.ts';
import { readEnv } from './config/env.ts';

const { PORT } = readEnv();

app.listen(PORT, () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});
