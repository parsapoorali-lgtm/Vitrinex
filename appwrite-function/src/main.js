const { Client, Account, TablesDB, Storage, InputFile, Query, ID, Permission, Role } = require('node-appwrite');

module.exports = async ({ req, res, log, error }) => {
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

    // Appwrite normally injects these system variables. Keep the public project
    // configuration as a fallback so auth checks still work if they are absent.
    const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT || 'https://fra.cloud.appwrite.io/v1';
    const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID || '6b2956520021a79f25ab';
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

    if (path === '/marketplace/products/list' || path === '/marketplace/products/submit') {
      let body = req.bodyJson || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      const jwt = typeof body.jwt === 'string' ? body.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);

      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const account = new Account(userClient);
      const user = await account.get();
      const functionKey = req.headers?.['x-appwrite-key'];
      if (!functionKey) return res.json({ ok: false, error: 'function_api_key_missing' }, 500);
      const serviceClient = new Client().setEndpoint(endpoint).setProject(projectId).setKey(functionKey);
      const tablesDB = new TablesDB(serviceClient);
      const productTableId = process.env.VITRINEX_PRODUCTS_TABLE_ID;
      if (!databaseId || !productTableId) return res.json({ ok: false, error: 'database_not_configured' }, 503);
      const marketplaceStoreId = 'vitrinex-marketplace';

      if (path === '/marketplace/products/list') {
        const result = await tablesDB.listRows({
          databaseId, tableId: productTableId,
          queries: [Query.equal('storeId', [marketplaceStoreId]), Query.limit(100)]
        });
        return res.json({ ok: true, products: result.rows });
      }

      const name = String(body.name || '').trim().slice(0, 180);
      const price = Number(body.price);
      const stock = Number(body.stock);
      if (name.length < 2 || !Number.isSafeInteger(price) || price <= 0 ||
          !Number.isSafeInteger(stock) || stock < 0) {
        return res.json({ ok: false, error: 'invalid_product_data' }, 400);
      }
      const data = {
        storeId: marketplaceStoreId,
        name,
        description: String(body.description || '').slice(0, 5000),
        price,
        discountPrice: price,
        stock,
        category: String(body.category || 'عمومی').trim().slice(0, 120) || 'عمومی',
        imageUrl: typeof body.imageUrl === 'string' && /^https:\/\//i.test(body.imageUrl) ? body.imageUrl.slice(0, 2048) : ''
      };
      const row = await tablesDB.createRow({
        databaseId, tableId: productTableId, rowId: ID.unique(), data,
        permissions: [
          Permission.read(Role.any()),
          Permission.update(Role.user(user.$id)),
          Permission.delete(Role.user(user.$id))
        ]
      });
      return res.json({ ok: true, product: row }, 201);
    }

    if (path === '/stores/list' || path === '/stores/create' ||
        path === '/products/list' || path === '/products/create' ||
        path === '/products/update' || path === '/products/delete') {
      let body = req.bodyJson || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      const jwt = typeof body.jwt === 'string' ? body.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);

      // Verify the caller with their JWT before using the function's scoped server key.
      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const account = new Account(userClient);
      const user = await account.get();
      const configuredAdminEmail = (process.env.VITRINEX_ADMIN_EMAIL || '').trim().toLowerCase();
      const verifiedEmail = String(user.email || '').trim().toLowerCase();
      const isManager = Boolean(configuredAdminEmail && user.emailVerification === true &&
        verifiedEmail === configuredAdminEmail);
      if (!isManager) return res.json({ ok: false, error: 'manager_access_required' }, 403);

      // Use Appwrite's per-execution key for database operations. The caller's
      // JWT is still used above for identity; ownership is checked below.
      const functionKey = req.headers?.['x-appwrite-key'];
      if (!functionKey) return res.json({ ok: false, error: 'function_api_key_missing' }, 500);
      const serviceClient = new Client().setEndpoint(endpoint).setProject(projectId).setKey(functionKey);
      const tablesDB = new TablesDB(serviceClient);
      const storeTableId = process.env.VITRINEX_STORES_TABLE_ID;
      const productTableId = process.env.VITRINEX_PRODUCTS_TABLE_ID;
      if (!databaseId || !storeTableId || !productTableId) {
        return res.json({ ok: false, error: 'database_not_configured' }, 503);
      }

      if (path === '/stores/list') {
        const result = await tablesDB.listRows({
          databaseId, tableId: storeTableId,
          queries: [Query.equal('ownerId', [user.$id]), Query.limit(100)]
        });
        return res.json({ ok: true, stores: result.rows });
      }

      if (path === '/stores/create') {
        const name = String(body.name || '').trim().slice(0, 120);
        const slug = String(body.slug || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
        const description = String(body.description || '').trim().slice(0, 2000);
        if (name.length < 2 || !slug) return res.json({ ok: false, error: 'invalid_store_data' }, 400);
        let duplicateSlug = null;
        try {
          duplicateSlug = await tablesDB.listRows({
            databaseId, tableId: storeTableId,
            queries: [Query.equal('slug', [slug]), Query.limit(1)]
          });
        } catch (lookupError) {
          // A missing optional slug index must not break store creation.
          log(`Store slug uniqueness lookup skipped: ${lookupError?.message || String(lookupError)}`);
        }
        if (duplicateSlug?.rows?.length) return res.json({ ok: false, error: 'store_slug_already_exists' }, 409);
        const row = await tablesDB.createRow({
          databaseId, tableId: storeTableId, rowId: ID.unique(),
          data: { ownerId: user.$id, name, slug, description },
          permissions: [
            Permission.read(Role.user(user.$id)),
            Permission.update(Role.user(user.$id)),
            Permission.delete(Role.user(user.$id))
          ]
        });
        return res.json({ ok: true, store: row }, 201);
      }

      const storeId = String(body.storeId || '').trim();
      if (!storeId) return res.json({ ok: false, error: 'store_id_required' }, 400);
      const store = await tablesDB.getRow({ databaseId, tableId: storeTableId, rowId: storeId });
      if (store.ownerId !== user.$id) return res.json({ ok: false, error: 'store_access_denied' }, 403);

      if (path === '/products/list') {
        const result = await tablesDB.listRows({
          databaseId, tableId: productTableId,
          queries: [Query.equal('storeId', [storeId]), Query.limit(100)]
        });
        return res.json({ ok: true, products: result.rows });
      }

      if (path === '/products/create') {
        const name = String(body.name || '').trim().slice(0, 180);
        const price = Number(body.price);
        const stock = Number(body.stock);
        if (!name || !Number.isSafeInteger(price) || price < 0 ||
            !Number.isSafeInteger(stock) || stock < 0) {
          return res.json({ ok: false, error: 'invalid_product_data' }, 400);
        }
        const discountPrice = body.discountPrice === undefined ? price : Number(body.discountPrice);
        if (!Number.isSafeInteger(discountPrice) || discountPrice < 0 || discountPrice > price) {
          return res.json({ ok: false, error: 'invalid_discount_price' }, 400);
        }
        const data = {
          storeId, name,
          description: String(body.description || '').slice(0, 5000),
          price, discountPrice,
          stock, category: String(body.category || 'عمومی').trim().slice(0, 120),
          imageUrl: typeof body.imageUrl === 'string' && /^https:\/\//i.test(body.imageUrl) ? body.imageUrl.slice(0, 2048) : ''
        };
        const row = await tablesDB.createRow({
          databaseId, tableId: productTableId,
          rowId: /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(String(body.productId || '')) ? String(body.productId) : ID.unique(),
          data,
          permissions: [
            Permission.read(Role.any()),
            Permission.update(Role.user(user.$id)),
            Permission.delete(Role.user(user.$id))
          ]
        });
        return res.json({ ok: true, product: row }, 201);
      }

      const productId = String(body.productId || '').trim();
      if (!productId) return res.json({ ok: false, error: 'product_id_required' }, 400);
      const product = await tablesDB.getRow({ databaseId, tableId: productTableId, rowId: productId });
      if (product.storeId !== storeId) return res.json({ ok: false, error: 'product_store_mismatch' }, 403);

      if (path === '/products/delete') {
        await tablesDB.deleteRow({ databaseId, tableId: productTableId, rowId: productId });
        return res.json({ ok: true, deleted: productId });
      }

      const patch = {};
      if (body.name !== undefined) {
        const value = String(body.name).trim().slice(0, 180);
        if (value.length < 2) return res.json({ ok: false, error: 'invalid_product_name' }, 400);
        patch.name = value;
      }
      if (body.description !== undefined) patch.description = String(body.description).slice(0, 5000);
      if (body.price !== undefined) {
        const value = Number(body.price);
        if (!Number.isSafeInteger(value) || value < 0) return res.json({ ok: false, error: 'invalid_price' }, 400);
        patch.price = value;
      }
      if (body.discountPrice !== undefined) {
        const value = Number(body.discountPrice);
        if (!Number.isSafeInteger(value) || value < 0) return res.json({ ok: false, error: 'invalid_discount_price' }, 400);
        patch.discountPrice = value;
      }
      if (body.stock !== undefined) {
        const value = Number(body.stock);
        if (!Number.isSafeInteger(value) || value < 0) return res.json({ ok: false, error: 'invalid_stock' }, 400);
        patch.stock = value;
      }
      if (body.category !== undefined) patch.category = String(body.category).slice(0, 120);
      if (body.imageUrl !== undefined) patch.imageUrl = typeof body.imageUrl === 'string' && /^https:\/\//i.test(body.imageUrl) ? body.imageUrl.slice(0, 2048) : '';
      const finalPrice = patch.price === undefined ? Number(product.price) : patch.price;
      const finalDiscountPrice = patch.discountPrice === undefined ? Number(product.discountPrice ?? product.price) : patch.discountPrice;
      if (Number.isSafeInteger(finalPrice) && Number.isSafeInteger(finalDiscountPrice) && finalDiscountPrice > finalPrice) {
        return res.json({ ok: false, error: 'discount_cannot_exceed_price' }, 400);
      }
      if (!Object.keys(patch).length) return res.json({ ok: false, error: 'no_product_changes' }, 400);
      const updated = await tablesDB.updateRow({
        databaseId, tableId: productTableId, rowId: productId, data: patch
      });
      return res.json({ ok: true, product: updated });
    }

    if (path === '/app-data/list' || path === '/app-data/get' ||
        path === '/app-data/save' || path === '/app-data/delete' ||
        path === '/app-data/admin-list' || path === '/app-data/admin-save' ||
        path === '/app-data/shared-reviews') {
      let body = req.bodyJson || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      const jwt = typeof body.jwt === 'string' ? body.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);

      // Every record is scoped to the authenticated Appwrite user.
      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const account = new Account(userClient);
      const user = await account.get();
      const functionKey = req.headers?.['x-appwrite-key'];
      if (!functionKey) return res.json({ ok: false, error: 'function_api_key_missing' }, 500);
      const serviceClient = new Client().setEndpoint(endpoint).setProject(projectId).setKey(functionKey);
      const tablesDB = new TablesDB(serviceClient);
      const appDataTableId = 'app_data';
      if (!databaseId) return res.json({ ok: false, error: 'database_not_configured' }, 503);

      if (path === '/app-data/shared-reviews') {
        const result = await tablesDB.listRows({ databaseId, tableId: appDataTableId,
          queries: [Query.equal('dataKey', ['local:vitrinyar_product_reviews_v1']), Query.limit(100)] });
        const approved = {};
        for (const record of result.rows) {
          let parsed = {};
          try { parsed = JSON.parse(String(record.payload || '{}')); } catch { continue; }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          for (const [productId, rows] of Object.entries(parsed)) {
            if (!Array.isArray(rows)) continue;
            const visible = rows.filter(item => item && item.status === 'approved');
            if (visible.length) {
              const unique = new Map((approved[productId] || []).map(item => [String(item.id || ''), item]));
              for (const item of visible) unique.set(String(item.id || ''), item);
              approved[productId] = [...unique.values()];
            }
          }
        }
        return res.json({ ok: true, reviews: approved });
      }

      if (path === '/app-data/admin-list' || path === '/app-data/admin-save') {
        const configuredAdminEmail = (process.env.VITRINEX_ADMIN_EMAIL || '').trim().toLowerCase();
        const verifiedEmail = String(user.email || '').trim().toLowerCase();
        const isManager = Boolean(configuredAdminEmail && user.emailVerification === true &&
          verifiedEmail === configuredAdminEmail);
        if (!isManager) return res.json({ ok: false, error: 'manager_access_required' }, 403);

        if (path === '/app-data/admin-list') {
          const key = String(body.dataKey || '').trim().slice(0, 255);
          const queries = [Query.limit(100)];
          if (key) queries.unshift(Query.equal('dataKey', [key]));
          const result = await tablesDB.listRows({ databaseId, tableId: appDataTableId, queries });
          return res.json({ ok: true, records: result.rows });
        }

        const ownerId = String(body.ownerId || '').trim();
        const dataKey = String(body.dataKey || '').trim().slice(0, 255);
        if (!ownerId || !dataKey) return res.json({ ok: false, error: 'owner_and_key_required' }, 400);
        const payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload ?? null);
        if (payload.length > 200000) return res.json({ ok: false, error: 'payload_too_large' }, 413);
        const found = await tablesDB.listRows({ databaseId, tableId: appDataTableId,
          queries: [Query.equal('ownerId', [ownerId]), Query.equal('dataKey', [dataKey]), Query.limit(1)] });
        const row = found.rows[0];
        if (!row) return res.json({ ok: false, error: 'record_not_found' }, 404);
        const updated = await tablesDB.updateRow({ databaseId, tableId: appDataTableId,
          rowId: row.$id, data: { ownerId, dataKey, payload } });
        return res.json({ ok: true, record: updated });
      }

      if (path === '/app-data/list') {
        const result = await tablesDB.listRows({
          databaseId, tableId: appDataTableId,
          queries: [Query.equal('ownerId', [user.$id]), Query.limit(100)]
        });
        return res.json({ ok: true, records: result.rows });
      }

      const dataKey = String(body.dataKey || '').trim().slice(0, 255);
      if (!dataKey) return res.json({ ok: false, error: 'data_key_required' }, 400);

      const existingResult = await tablesDB.listRows({
        databaseId, tableId: appDataTableId,
        queries: [
          Query.equal('ownerId', [user.$id]),
          Query.equal('dataKey', [dataKey]),
          Query.limit(1)
        ]
      });
      const existing = existingResult.rows[0] || null;

      if (path === '/app-data/get') {
        return res.json({ ok: true, record: existing });
      }

      if (path === '/app-data/delete') {
        if (!existing) return res.json({ ok: true, deleted: false });
        await tablesDB.deleteRow({ databaseId, tableId: appDataTableId, rowId: existing.$id });
        return res.json({ ok: true, deleted: true });
      }

      let payload = typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload ?? null);
      if (dataKey === 'local:vitrinyar_product_reviews_v1') {
        let reviews;
        try { reviews = JSON.parse(payload); } catch { return res.json({ ok: false, error: 'invalid_reviews_payload' }, 400); }
        if (!reviews || typeof reviews !== 'object' || Array.isArray(reviews)) {
          return res.json({ ok: false, error: 'invalid_reviews_payload' }, 400);
        }
        // Customers may submit reviews, but only the manager-only admin-save route may approve them.
        for (const [productId, rows] of Object.entries(reviews)) {
          if (!Array.isArray(rows)) { delete reviews[productId]; continue; }
          reviews[productId] = rows.filter(item => item && typeof item === 'object' && !Array.isArray(item))
            .map(item => ({ ...item, status: 'pending' }));
        }
        payload = JSON.stringify(reviews);
      }
      if (payload.length > 200000) return res.json({ ok: false, error: 'payload_too_large' }, 413);
      const data = { ownerId: user.$id, dataKey, payload };
      if (existing) {
        const updated = await tablesDB.updateRow({
          databaseId, tableId: appDataTableId, rowId: existing.$id, data
        });
        return res.json({ ok: true, record: updated, created: false });
      }
      const created = await tablesDB.createRow({
        databaseId, tableId: appDataTableId, rowId: ID.unique(), data,
        permissions: [
          Permission.read(Role.user(user.$id)),
          Permission.update(Role.user(user.$id)),
          Permission.delete(Role.user(user.$id))
        ]
      });
      return res.json({ ok: true, record: created, created: true }, 201);
    }


    if (path === '/product-images/upload') {
      let body = req.bodyJson || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      const jwt = typeof body.jwt === 'string' ? body.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);

      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const user = await new Account(userClient).get();
      const configuredAdminEmail = (process.env.VITRINEX_ADMIN_EMAIL || '').trim().toLowerCase();
      const isManager = Boolean(configuredAdminEmail && user.emailVerification === true &&
        String(user.email || '').trim().toLowerCase() === configuredAdminEmail);
      if (!isManager) return res.json({ ok: false, error: 'manager_access_required' }, 403);

      const bucketId = String(process.env.VITRINEX_PRODUCT_IMAGES_BUCKET_ID || '').trim();
      const storeId = String(body.storeId || '').trim();
      const base64 = String(body.imageBase64 || '');
      const mimeType = String(body.mimeType || '').toLowerCase();
      const fileName = String(body.fileName || 'product-image').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
      if (!bucketId) return res.json({ ok: false, error: 'image_bucket_not_configured' }, 503);
      if (!storeId || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
        return res.json({ ok: false, error: 'invalid_image_data' }, 400);
      }
      if (base64.length > 2800000) return res.json({ ok: false, error: 'image_too_large' }, 413);
      const storeTableId = process.env.VITRINEX_STORES_TABLE_ID;
      const functionKey = req.headers?.['x-appwrite-key'];
      if (!databaseId || !storeTableId || !functionKey) return res.json({ ok: false, error: 'storage_backend_not_configured' }, 503);
      const serviceClient = new Client().setEndpoint(endpoint).setProject(projectId).setKey(functionKey);
      const tablesDB = new TablesDB(serviceClient);
      const store = await tablesDB.getRow({ databaseId, tableId: storeTableId, rowId: storeId });
      if (store.ownerId !== user.$id) return res.json({ ok: false, error: 'store_access_denied' }, 403);

      let bytes;
      try { bytes = Buffer.from(base64, 'base64'); } catch { return res.json({ ok: false, error: 'invalid_image_data' }, 400); }
      if (!bytes.length || bytes.length > 2000000) return res.json({ ok: false, error: 'image_too_large' }, 413);
      const validImage = mimeType === 'image/jpeg'
        ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : mimeType === 'image/png'
          ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
          : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
      if (!validImage) return res.json({ ok: false, error: 'image_content_type_mismatch' }, 400);
      const storage = new Storage(serviceClient);
      const uploaded = await storage.createFile({
        bucketId,
        fileId: ID.unique(),
        file: InputFile.fromBuffer(bytes, fileName || 'product-image'),
        permissions: [
          Permission.read(Role.any()),
          Permission.update(Role.user(user.$id)),
          Permission.delete(Role.user(user.$id))
        ]
      });
      const imageUrl = endpoint.replace(/\/$/, '') + '/storage/buckets/' +
        encodeURIComponent(bucketId) + '/files/' + encodeURIComponent(uploaded.$id) +
        '/view?project=' + encodeURIComponent(projectId);
      return res.json({ ok: true, fileId: uploaded.$id, imageUrl }, 201);
    }

    if (path === '/db-check') {
      let body = req.bodyJson || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      const jwt = typeof body.jwt === 'string' ? body.jwt : '';
      if (!jwt) return res.json({ ok: false, error: 'authentication_required' }, 401);
      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      const user = await new Account(userClient).get();
      const configuredAdminEmail = (process.env.VITRINEX_ADMIN_EMAIL || '').trim().toLowerCase();
      const verifiedEmail = String(user.email || '').trim().toLowerCase();
      const isManager = Boolean(configuredAdminEmail && user.emailVerification === true &&
        verifiedEmail === configuredAdminEmail);
      if (!isManager) return res.json({ ok: false, error: 'manager_access_required' }, 403);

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

// Deployment trigger: verify Appwrite Git-based production deployment.
