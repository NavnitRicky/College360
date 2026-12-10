/** Bootstrap: create the app and listen. All wiring lives in app.ts. */
import { createApp } from './app';
import { getEnv, isSupabaseConfigured } from './config/env';

const env = getEnv();
const app = createApp();

app.listen(env.port, () => {
  // eslint-disable-next-line no-console
  console.log(`College360 API listening on http://localhost:${env.port}`);
  if (!isSupabaseConfigured(env)) {
    // eslint-disable-next-line no-console
    console.log('Supabase not configured — data endpoints will return 503 until SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.');
  }
});
