const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PHASES = [
  'Pedido confirmado',
  'Fazendo a arte',
  'Em produção',
  'Concluído',
  'Entregue',
];

const PAYMENT_STATUSES = [
  'Já pagou',
  'Pagou metade',
  'Vai pagar na entrega',
];

const SERVICE_TYPES = ['Bordado', 'Estampa'];

function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100) / 100;
}

function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createDefaultDb() {
  return {
    lastOrderNumber: 0,
    products: [
      { id: crypto.randomUUID(), name: 'Camiseta Algodão', price: 35.0, stock: 30 },
      { id: crypto.randomUUID(), name: 'Camiseta Dry-Fit', price: 42.0, stock: 25 },
      { id: crypto.randomUUID(), name: 'Camisa Polo Piquet', price: 58.0, stock: 15 },
      { id: crypto.randomUUID(), name: 'Boné Americano', price: 28.0, stock: 20 },
    ],
    orders: [],
  };
}

function normalizeOrderPayload(body, existingOrder = null) {
  const clientName = String(body.clientName || '').trim();
  if (!clientName) {
    throw new Error('Nome do cliente é obrigatório.');
  }

  const serviceType = SERVICE_TYPES.includes(body.serviceType) ? body.serviceType : 'Bordado';
  const phase = PHASES.includes(body.phase) ? body.phase : 'Pedido confirmado';
  const artOrigin = body.artOrigin === 'nos' ? 'nos' : 'cliente';
  const artPrice = artOrigin === 'nos' ? roundMoney(body.artPrice) : 0;
  const servicePrice = roundMoney(body.servicePrice);
  const discount = roundMoney(body.discount);

  const rawItems = Array.isArray(body.items) ? body.items : [];
  const items = rawItems
    .map((item) => {
      const source = item.source === 'loja' ? 'loja' : 'cliente';
      const qty = Math.max(1, Math.floor(Number(item.qty) || 1));
      const unitPrice = source === 'loja' ? roundMoney(item.unitPrice) : 0;
      const name = String(item.name || '').trim();
      if (!name) return null;
      return {
        id: item.id || crypto.randomUUID(),
        source,
        productId: source === 'loja' && item.productId ? String(item.productId) : null,
        name,
        qty,
        unitPrice,
        subtotal: roundMoney(qty * unitPrice),
      };
    })
    .filter(Boolean);

  if (items.length === 0) {
    throw new Error('Adicione pelo menos uma peça ao pedido.');
  }

  const itemsTotal = roundMoney(items.reduce((sum, it) => sum + it.subtotal, 0));
  const totalAmount = roundMoney(Math.max(0, servicePrice + artPrice + itemsTotal - discount));

  const paymentStatus = PAYMENT_STATUSES.includes(body.paymentStatus)
    ? body.paymentStatus
    : 'Vai pagar na entrega';

  let paidAmount = 0;
  if (paymentStatus === 'Já pagou') {
    paidAmount = totalAmount;
  } else if (paymentStatus === 'Pagou metade') {
    const requestedPaid = body.paidAmount !== undefined && body.paidAmount !== ''
      ? roundMoney(body.paidAmount)
      : roundMoney(totalAmount / 2);
    paidAmount = Math.min(totalAmount, requestedPaid);
  } else {
    paidAmount = 0;
  }

  const images = Array.isArray(body.images)
    ? body.images
        .map((img) => String(img || '').trim())
        .filter((img) => img.startsWith('/uploads/'))
    : [];

  const orderDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.orderDate || ''))
    ? String(body.orderDate)
    : existingOrder?.orderDate || getLocalDateString();

  return {
    clientName,
    clientPhone: String(body.clientPhone || '').trim(),
    clientNotes: String(body.clientNotes || '').trim(),
    orderDate,
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(body.dueDate || '')) ? String(body.dueDate) : '',
    serviceType,
    serviceDetails: String(body.serviceDetails || '').trim(),
    servicePrice,
    artOrigin,
    artPrice,
    items,
    itemsTotal,
    discount,
    totalAmount,
    paymentStatus,
    paidAmount,
    remainingAmount: roundMoney(Math.max(0, totalAmount - paidAmount)),
    phase,
    images,
  };
}

function adjustProductStock(db, items, direction) {
  for (const item of items) {
    if (item.source !== 'loja' || !item.productId) continue;
    const product = db.products.find((p) => p.id === item.productId);
    if (product) {
      product.stock = Number(product.stock || 0) + direction * item.qty;
    }
  }
}

function computeMonthlyReport(db, requestedMonth) {
  const currentMonth = getLocalDateString().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(String(requestedMonth || ''))
    ? String(requestedMonth)
    : currentMonth;

  const monthSet = new Set([currentMonth]);
  for (const order of db.orders) {
    if (order.orderDate && order.orderDate.length >= 7) {
      monthSet.add(order.orderDate.slice(0, 7));
    }
  }
  const availableMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  const orders = db.orders
    .filter((o) => (o.orderDate || '').startsWith(month))
    .sort((a, b) => b.orderNumber - a.orderNumber);

  const byPhase = {};
  for (const p of PHASES) byPhase[p] = 0;

  const byService = {
    Bordado: { orders: 0, pieces: 0, serviceRevenue: 0, totalRevenue: 0 },
    Estampa: { orders: 0, pieces: 0, serviceRevenue: 0, totalRevenue: 0 },
  };

  let totalPieces = 0;
  let storePieces = 0;
  let clientPieces = 0;
  let serviceTotal = 0;
  let artTotal = 0;
  let storeItemsTotal = 0;
  let discountTotal = 0;
  let grandTotal = 0;
  let paidTotal = 0;
  let producedOrders = 0;
  let completedOrders = 0;

  const stockMap = new Map();

  for (const order of orders) {
    if (byPhase[order.phase] !== undefined) {
      byPhase[order.phase] += 1;
    }
    if (['Em produção', 'Concluído', 'Entregue'].includes(order.phase)) {
      producedOrders += 1;
    }
    if (['Concluído', 'Entregue'].includes(order.phase)) {
      completedOrders += 1;
    }

    const orderPieces = order.items.reduce((sum, it) => sum + Number(it.qty || 0), 0);
    totalPieces += orderPieces;

    if (byService[order.serviceType]) {
      byService[order.serviceType].orders += 1;
      byService[order.serviceType].pieces += orderPieces;
      byService[order.serviceType].serviceRevenue = roundMoney(
        byService[order.serviceType].serviceRevenue + order.servicePrice
      );
      byService[order.serviceType].totalRevenue = roundMoney(
        byService[order.serviceType].totalRevenue + order.totalAmount
      );
    }

    serviceTotal = roundMoney(serviceTotal + order.servicePrice);
    artTotal = roundMoney(artTotal + order.artPrice);
    storeItemsTotal = roundMoney(storeItemsTotal + order.itemsTotal);
    discountTotal = roundMoney(discountTotal + (order.discount || 0));
    grandTotal = roundMoney(grandTotal + order.totalAmount);
    paidTotal = roundMoney(paidTotal + order.paidAmount);

    for (const item of order.items) {
      if (item.source === 'loja') {
        storePieces += item.qty;
        const key = item.productId || `custom:${item.name.toLowerCase()}`;
        const existing = stockMap.get(key) || {
          productId: item.productId,
          name: item.name,
          qtySold: 0,
          totalValue: 0,
        };
        existing.qtySold += item.qty;
        existing.totalValue = roundMoney(existing.totalValue + item.subtotal);
        stockMap.set(key, existing);
      } else {
        clientPieces += item.qty;
      }
    }
  }

  const stockSold = Array.from(stockMap.values()).sort((a, b) => b.qtySold - a.qtySold);

  return {
    month,
    availableMonths,
    summary: {
      totalOrders: orders.length,
      producedOrders,
      completedOrders,
      byPhase,
      totalPieces,
      storePieces,
      clientPieces,
      byService,
      revenue: {
        serviceTotal,
        artTotal,
        storeItemsTotal,
        discountTotal,
        grandTotal,
        paidTotal,
        pendingTotal: roundMoney(Math.max(0, grandTotal - paidTotal)),
      },
    },
    stockSold,
    orders,
  };
}

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Arquivo ou requisição muito grande (máx. 15MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON inválido na requisição.'));
      }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

function createApp(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const publicDir = path.join(rootDir, 'public');
  const dataDir = options.dataDir || path.join(rootDir, 'data');
  const uploadsDir = path.join(dataDir, 'uploads');
  const dbPath = path.join(dataDir, 'db.json');

  fs.mkdirSync(uploadsDir, { recursive: true });

  function readDb() {
    if (!fs.existsSync(dbPath)) {
      const initial = createDefaultDb();
      writeDb(initial);
      return initial;
    }
    const raw = fs.readFileSync(dbPath, 'utf-8');
    return JSON.parse(raw);
  }

  function writeDb(db) {
    const tmpPath = `${dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf-8');
    fs.renameSync(tmpPath, dbPath);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);

      // Serve uploaded images
      if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
        const safeName = path.basename(pathname);
        const filePath = path.join(uploadsDir, safeName);
        if (!filePath.startsWith(uploadsDir) || !fs.existsSync(filePath)) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const ext = path.extname(safeName).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return fs.createReadStream(filePath).pipe(res);
      }

      // API Routes
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/uploads' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const dataUrl = String(body.dataUrl || '');
        const match = dataUrl.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
        if (!match) {
          return sendJson(res, 400, { error: 'Formato de imagem inválido. Use PNG, JPG, WEBP ou GIF.' });
        }
        const ext = match[2] === 'jpeg' ? 'jpg' : match[2];
        const buffer = Buffer.from(match[3], 'base64');
        const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(uploadsDir, filename), buffer);
        return sendJson(res, 201, { filename, url: `/uploads/${filename}` });
      }

      // Products CRUD
      if (pathname === '/api/products' && req.method === 'GET') {
        const db = readDb();
        return sendJson(res, 200, db.products);
      }

      if (pathname === '/api/products' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        if (!name) return sendJson(res, 400, { error: 'Nome do produto é obrigatório.' });
        const db = readDb();
        const product = {
          id: crypto.randomUUID(),
          name,
          price: roundMoney(body.price),
          stock: Math.floor(Number(body.stock) || 0),
        };
        db.products.push(product);
        writeDb(db);
        return sendJson(res, 201, product);
      }

      const productMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
      if (productMatch) {
        const productId = productMatch[1];
        const db = readDb();
        const idx = db.products.findIndex((p) => p.id === productId);
        if (idx === -1) return sendJson(res, 404, { error: 'Produto não encontrado.' });

        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendJson(res, 400, { error: 'Nome do produto é obrigatório.' });
          db.products[idx] = {
            ...db.products[idx],
            name,
            price: roundMoney(body.price),
            stock: Math.floor(Number(body.stock) || 0),
          };
          writeDb(db);
          return sendJson(res, 200, db.products[idx]);
        }

        if (req.method === 'DELETE') {
          db.products.splice(idx, 1);
          writeDb(db);
          return sendJson(res, 200, { ok: true });
        }
      }

      // Orders CRUD
      if (pathname === '/api/orders' && req.method === 'GET') {
        const db = readDb();
        let orders = [...db.orders].sort((a, b) => b.orderNumber - a.orderNumber);
        const month = url.searchParams.get('month');
        const phase = url.searchParams.get('phase');
        const search = (url.searchParams.get('search') || '').trim().toLowerCase();

        if (month) {
          orders = orders.filter((o) => (o.orderDate || '').startsWith(month));
        }
        if (phase && phase !== 'Todas') {
          orders = orders.filter((o) => o.phase === phase);
        }
        if (search) {
          orders = orders.filter((o) => {
            const osNum = `#${String(o.orderNumber).padStart(4, '0')}`;
            return (
              osNum.includes(search) ||
              String(o.orderNumber).includes(search) ||
              o.clientName.toLowerCase().includes(search) ||
              (o.clientPhone || '').toLowerCase().includes(search) ||
              (o.serviceDetails || '').toLowerCase().includes(search) ||
              o.items.some((it) => it.name.toLowerCase().includes(search))
            );
          });
        }
        return sendJson(res, 200, orders);
      }

      if (pathname === '/api/orders' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const db = readDb();
        const normalized = normalizeOrderPayload(body);
        db.lastOrderNumber += 1;
        const now = new Date().toISOString();
        const order = {
          id: crypto.randomUUID(),
          orderNumber: db.lastOrderNumber,
          ...normalized,
          createdAt: now,
          updatedAt: now,
        };
        adjustProductStock(db, order.items, -1);
        db.orders.push(order);
        writeDb(db);
        return sendJson(res, 201, order);
      }

      const orderPhaseMatch = pathname.match(/^\/api\/orders\/([^/]+)\/phase$/);
      if (orderPhaseMatch && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (!PHASES.includes(body.phase)) {
          return sendJson(res, 400, { error: 'Fase inválida.' });
        }
        const db = readDb();
        const order = db.orders.find((o) => o.id === orderPhaseMatch[1]);
        if (!order) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
        order.phase = body.phase;
        order.updatedAt = new Date().toISOString();
        writeDb(db);
        return sendJson(res, 200, order);
      }

      const orderPaymentMatch = pathname.match(/^\/api\/orders\/([^/]+)\/payment$/);
      if (orderPaymentMatch && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (!PAYMENT_STATUSES.includes(body.paymentStatus)) {
          return sendJson(res, 400, { error: 'Status de pagamento inválido.' });
        }
        const db = readDb();
        const order = db.orders.find((o) => o.id === orderPaymentMatch[1]);
        if (!order) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
        order.paymentStatus = body.paymentStatus;
        if (body.paymentStatus === 'Já pagou') {
          order.paidAmount = order.totalAmount;
        } else if (body.paymentStatus === 'Pagou metade') {
          order.paidAmount = body.paidAmount !== undefined
            ? Math.min(order.totalAmount, roundMoney(body.paidAmount))
            : roundMoney(order.totalAmount / 2);
        } else {
          order.paidAmount = 0;
        }
        order.remainingAmount = roundMoney(Math.max(0, order.totalAmount - order.paidAmount));
        order.updatedAt = new Date().toISOString();
        writeDb(db);
        return sendJson(res, 200, order);
      }

      const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
      if (orderMatch) {
        const orderId = orderMatch[1];
        const db = readDb();
        const idx = db.orders.findIndex((o) => o.id === orderId);
        if (idx === -1) return sendJson(res, 404, { error: 'Pedido não encontrado.' });

        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          const existing = db.orders[idx];
          const normalized = normalizeOrderPayload(body, existing);
          adjustProductStock(db, existing.items, +1);
          adjustProductStock(db, normalized.items, -1);
          db.orders[idx] = {
            ...existing,
            ...normalized,
            updatedAt: new Date().toISOString(),
          };
          writeDb(db);
          return sendJson(res, 200, db.orders[idx]);
        }

        if (req.method === 'DELETE') {
          const [removed] = db.orders.splice(idx, 1);
          adjustProductStock(db, removed.items, +1);
          writeDb(db);
          return sendJson(res, 200, { ok: true });
        }
      }

      // Monthly Report
      if (pathname === '/api/reports/monthly' && req.method === 'GET') {
        const db = readDb();
        const month = url.searchParams.get('month');
        return sendJson(res, 200, computeMonthlyReport(db, month));
      }

      // Static files from public/
      if (req.method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.join(publicDir, relPath);
        if (filePath.startsWith(publicDir) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          return fs.createReadStream(filePath).pipe(res);
        }
      }

      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Rota não encontrada.' }));
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Erro ao processar requisição.' });
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp();
  server.listen(port, () => {
    console.log(`Sistema de Vendas MVP rodando em http://localhost:${port}`);
  });
}

module.exports = { createApp, computeMonthlyReport, PHASES, PAYMENT_STATUSES, SERVICE_TYPES };
