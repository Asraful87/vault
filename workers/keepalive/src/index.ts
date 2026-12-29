export default {
  async scheduled(event, env, ctx) {
    const targets = [
      { name: 'prod', url: env.PROD_SUPABASE_URL + '/auth/v1/health', key: env.PROD_SUPABASE_ANON_KEY },
      { name: 'dev', url: env.DEV_SUPABASE_URL + '/auth/v1/health', key: env.DEV_SUPABASE_ANON_KEY },
    ];
    for (const t of targets) {
      try {
        const r = await fetch(t.url, { headers: { apikey: t.key, Authorization: 'Bearer ' + t.key } });
        console.log(t.name, r.status);
      } catch (e) {
        console.log(t.name, 'error', String(e));
      }
    }
  },
};
