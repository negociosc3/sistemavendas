import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  getDoc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  runTransaction,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { firebaseConfig, LOGIN_DOMAIN } from './firebase-config.js';

export const PHASES = [
  'Pedido confirmado',
  'Fazendo a arte',
  'Em produção',
  'Concluído',
  'Entregue',
];

export const PAYMENT_STATUSES = [
  'Já pagou',
  'Pagou metade',
  'Vai pagar na entrega',
];

export const SERVICE_TYPES = ['Bordado', 'Estampa'];

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig?.apiKey &&
      !firebaseConfig.apiKey.includes('COLE_SUA') &&
      firebaseConfig?.projectId &&
      !firebaseConfig.projectId.includes('SEU_PROJECT_ID')
  );
}

let app = null;
let auth = null;
let db = null;

if (isFirebaseConfigured()) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

export function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100) / 100;
}

export function getTodayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function loginToEmail(loginInput) {
  const raw = String(loginInput || '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return raw.toLowerCase();
  const slug = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]/g, '');
  return `${slug}@${LOGIN_DOMAIN}`;
}

export function formatDisplayUser(email) {
  if (!email) return '';
  const suffix = `@${LOGIN_DOMAIN}`;
  if (email.endsWith(suffix)) {
    const name = email.slice(0, -suffix.length);
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return email;
}

export function subscribeAuth(callback) {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function loginWithCredentials(loginInput, password) {
  if (!auth) {
    throw new Error('Configure suas chaves do Firebase em public/firebase-config.js primeiro.');
  }
  const email = loginToEmail(loginInput);
  if (!email) throw new Error('Informe o login.');
  try {
    return await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found' ||
      code === 'auth/invalid-email'
    ) {
      throw new Error('Login ou senha incorretos.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error('Muitas tentativas. Aguarde alguns instantes e tente novamente.');
    }
    throw new Error(err?.message || 'Erro ao entrar no sistema.');
  }
}

export async function logoutUser() {
  if (auth) await signOut(auth);
}

// Compressão automática para caber com folga no Firestore (plano gratuito Spark sem cartão)
export async function compressImageFile(file) {
  const imageUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
      el.src = imageUrl;
    });

    const renderCompressed = (maxDim, quality) => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', quality);
    };

    let dataUrl = renderCompressed(900, 0.74);
    if (dataUrl.length > 220 * 1024) {
      dataUrl = renderCompressed(720, 0.58);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

function normalizeOrderPayload(body, existingOrder = null) {
  const clientName = String(body.clientName || '').trim();
  if (!clientName) throw new Error('Nome do cliente é obrigatório.');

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

  if (items.length === 0) throw new Error('Adicione pelo menos uma peça ao pedido.');

  const itemsTotal = roundMoney(items.reduce((sum, it) => sum + it.subtotal, 0));
  const totalAmount = roundMoney(Math.max(0, servicePrice + artPrice + itemsTotal - discount));

  const paymentStatus = PAYMENT_STATUSES.includes(body.paymentStatus)
    ? body.paymentStatus
    : 'Vai pagar na entrega';

  let paidAmount = 0;
  if (paymentStatus === 'Já pagou') {
    paidAmount = totalAmount;
  } else if (paymentStatus === 'Pagou metade') {
    const requestedPaid =
      body.paidAmount !== undefined && body.paidAmount !== ''
        ? roundMoney(body.paidAmount)
        : roundMoney(totalAmount / 2);
    paidAmount = Math.min(totalAmount, requestedPaid);
  }

  const images = Array.isArray(body.images)
    ? body.images
        .map((img) => String(img || '').trim())
        .filter((img) => img.startsWith('data:image/'))
        .slice(0, 5)
    : [];

  const totalImageBytes = images.reduce((acc, img) => acc + img.length, 0);
  if (totalImageBytes > 750 * 1024) {
    throw new Error('Muitas imagens pesadas nesta OS. Remova uma foto antes de salvar.');
  }

  const orderDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.orderDate || ''))
    ? String(body.orderDate)
    : existingOrder?.orderDate || getTodayISO();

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

// Products CRUD
const DEFAULT_PRODUCTS = [
  { name: 'Camiseta Algodão', price: 35.0, stock: 30 },
  { name: 'Camiseta Dry-Fit', price: 42.0, stock: 25 },
  { name: 'Camisa Polo Piquet', price: 58.0, stock: 15 },
  { name: 'Boné Americano', price: 28.0, stock: 20 },
];

export async function listProducts() {
  const snap = await getDocs(collection(db, 'products'));
  if (snap.empty) {
    const metaRef = doc(db, 'meta', 'init');
    const metaSnap = await getDoc(metaRef);
    if (!metaSnap.exists()) {
      await setDoc(metaRef, { seeded: true, createdAt: new Date().toISOString() });
      const created = [];
      for (const p of DEFAULT_PRODUCTS) {
        const ref = await addDoc(collection(db, 'products'), p);
        created.push({ id: ref.id, ...p });
      }
      return created;
    }
  }
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export async function createProduct(data) {
  const name = String(data.name || '').trim();
  if (!name) throw new Error('Nome do produto é obrigatório.');
  const payload = {
    name,
    price: roundMoney(data.price),
    stock: Math.floor(Number(data.stock) || 0),
  };
  const ref = await addDoc(collection(db, 'products'), payload);
  return { id: ref.id, ...payload };
}

export async function updateProduct(id, data) {
  const name = String(data.name || '').trim();
  if (!name) throw new Error('Nome do produto é obrigatório.');
  const payload = {
    name,
    price: roundMoney(data.price),
    stock: Math.floor(Number(data.stock) || 0),
  };
  await updateDoc(doc(db, 'products', id), payload);
  return { id, ...payload };
}

export async function deleteProduct(id) {
  await deleteDoc(doc(db, 'products', id));
}

async function applyStockDelta(items, direction) {
  const deltaByProduct = new Map();
  for (const item of items) {
    if (item.source !== 'loja' || !item.productId) continue;
    const prev = deltaByProduct.get(item.productId) || 0;
    deltaByProduct.set(item.productId, prev + direction * Number(item.qty || 0));
  }
  for (const [productId, delta] of deltaByProduct.entries()) {
    if (delta === 0) continue;
    const ref = doc(db, 'products', productId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const current = Number(snap.data().stock || 0);
      tx.update(ref, { stock: current + delta });
    });
  }
}

// Orders CRUD
export async function listOrders() {
  const snap = await getDocs(collection(db, 'orders'));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => Number(b.orderNumber || 0) - Number(a.orderNumber || 0));
}

export async function createOrder(body) {
  const normalized = normalizeOrderPayload(body);
  const counterRef = doc(db, 'meta', 'counters');

  const orderNumber = await runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const next = (snap.exists() ? Number(snap.data().lastOrderNumber || 0) : 0) + 1;
    tx.set(counterRef, { lastOrderNumber: next }, { merge: true });
    return next;
  });

  const now = new Date().toISOString();
  const payload = {
    orderNumber,
    ...normalized,
    createdAt: now,
    updatedAt: now,
  };
  const ref = await addDoc(collection(db, 'orders'), payload);
  await applyStockDelta(payload.items, -1);
  return { id: ref.id, ...payload };
}

export async function updateOrder(id, body, existingOrder) {
  const normalized = normalizeOrderPayload(body, existingOrder);
  const payload = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
  await updateDoc(doc(db, 'orders', id), payload);
  if (existingOrder?.items) {
    await applyStockDelta(existingOrder.items, +1);
  }
  await applyStockDelta(payload.items, -1);
  return { ...existingOrder, ...payload, id };
}

export async function updateOrderPhase(id, phase) {
  if (!PHASES.includes(phase)) throw new Error('Fase inválida.');
  await updateDoc(doc(db, 'orders', id), {
    phase,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteOrder(order) {
  await deleteDoc(doc(db, 'orders', order.id));
  if (order.items) {
    await applyStockDelta(order.items, +1);
  }
}

export function computeMonthlyReport(allOrders, requestedMonth) {
  const currentMonth = getTodayISO().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(String(requestedMonth || ''))
    ? String(requestedMonth)
    : currentMonth;

  const monthSet = new Set([currentMonth]);
  for (const order of allOrders) {
    if (order.orderDate && order.orderDate.length >= 7) {
      monthSet.add(order.orderDate.slice(0, 7));
    }
  }
  const availableMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  const orders = allOrders
    .filter((o) => (o.orderDate || '').startsWith(month))
    .sort((a, b) => Number(b.orderNumber || 0) - Number(a.orderNumber || 0));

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
    if (byPhase[order.phase] !== undefined) byPhase[order.phase] += 1;
    if (['Em produção', 'Concluído', 'Entregue'].includes(order.phase)) producedOrders += 1;
    if (['Concluído', 'Entregue'].includes(order.phase)) completedOrders += 1;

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
