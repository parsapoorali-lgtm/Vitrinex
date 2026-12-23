import { Client, Account, TablesDB, Query } from 'node-appwrite';

export default async ({ req, res, log, error }) => {
  try {
    const method = req.method || 'GET';
    const path = (req.path || '/').replace(/\/+$/, '') || '/';

    if (method === 'OPTIONS') return res.empty();

    if (method === 'GET' && (path === '/' || path === '/health')) {
      return res.json({
        ok: true,
        service: 'vitrinex-backend',
        stage: 'manager-auth-check',
        message: 'Vitrinex backend is running.'
      });
    }

    if (method !== 'POST') return res.json({ ok: false, error: 'method_not_allowed' }, 405);

    const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT;
    const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID;
    const databaseId = process.env.VITRINEX_DATABASE_ID;

    if (!endpoint || !projectId) {
      return res.json({ ok: false, error: 'server_not_configured' }, 503);
    }

    if (path === '/me') {
      let requestBody = req.bodyJson || {};
      if (typeof requestBody === 'string') {
        try { requestBody = JSON.parse(requestBody); } catch { requestBody = {}; }
      }
      const jwt = typeof requestBody.jwt === 'string' ? requestBody.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);

      const client = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const account = new Account(client);
      const user = await account.get();
      const configuredAdminEmail = (process.env.VITRINEX_ADMIN_EMAIL || '').trim().toLowerCase();
      const verifiedEmail = String(user.email || '').trim().toLowerCase();
      const isManager = Boolean(configuredAdminEmail && user.emailVerification === true &&
        verifiedEmail === configuredAdminEmail);

      return res.json({
        ok: true,
        isManager,
        user: {
          id: user.$id,
          email: user.email,
          name: user.name,
          emailVerification: user.emailVerification === true
        }
      });
    }

    if (path === '/db-check') {
      if (!databaseId) return res.json({ ok: false, error: 'server_not_configured' }, 503);
      const apiKey = req.headers?.['x-appwrite-key'];
      if (!apiKey) return res.json({ ok: false, error: 'function_key_missing' }, 401);

      const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
      const tablesDB = new TablesDB(client);
      const tableIds = {
        stores: process.env.VITRINEX_STORES_TABLE_ID,
        products: process.env.VITRINEX_PRODUCTS_TABLE_ID,
        orders: process.env.VITRINEX_ORDERS_TABLE_ID,
        subscriptions: process.env.VITRINEX_SUBSCRIPTIONS_TABLE_ID
      };
      const results = {};
      for (const [name, tableId] of Object.entries(tableIds)) {
        if (!tableId) {
          results[name] = { ok: false, error: 'table_id_missing' };
          continue;
        }
        try {
          const result = await tablesDB.listRows({ databaseId, tableId, queries: [Query.limit(1)] });
          results[name] = { ok: true, total: result.total };
        } catch (e) {
          results[name] = { ok: false, error: 'table_check_failed' };
          log(`${name} check failed: ${e?.message || String(e)}`);
        }
      }
      const allOk = Object.values(results).every(item => item.ok);
      return res.json({ ok: allOk, database: databaseId, tables: results }, allOk ? 200 : 500);
    }

    return res.json({ ok: false, error: 'route_not_found' }, 404);
  } catch (e) {
    error?.(e?.stack || String(e));
    return res.json({ ok: false, error: 'internal_error' }, 500);
  }
};
