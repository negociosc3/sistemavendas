const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sistema-vendas-test-'));
  const server = createApp({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    tmpDir,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function reqJson(baseUrl, urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('Fluxo completo MVP: upload Ctrl+V, OS, estoque, fases e balanço mensal', async () => {
  const ctx = await startTestServer();
  try {
    // 1. Health check e HTML principal
    const health = await reqJson(ctx.baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const htmlRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Ctrl\+V/);

    // 2. Upload de imagem (simulando colar Ctrl+V)
    const tinyPngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const upload = await reqJson(ctx.baseUrl, '/api/uploads', {
      method: 'POST',
      body: JSON.stringify({ dataUrl: tinyPngBase64 }),
    });
    assert.equal(upload.status, 201);
    assert.ok(upload.data.url.startsWith('/uploads/'));

    const imgRes = await fetch(`${ctx.baseUrl}${upload.data.url}`);
    assert.equal(imgRes.status, 200);

    // 3. Produtos iniciais e criação de produto customizado
    const prodList = await reqJson(ctx.baseUrl, '/api/products');
    assert.equal(prodList.status, 200);
    assert.ok(prodList.data.length >= 1);
    const shirt = prodList.data[0];
    const initialStock = shirt.stock;

    // 4. Criar OS #1 em 2026-12 (Bordado, nós produzimos arte, pagou metade, peça da loja + cliente)
    const order1 = await reqJson(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        clientName: 'João Pereira',
        clientPhone: '(95) 98888-1111',
        orderDate: '2026-12-02',
        serviceType: 'Bordado',
        serviceDetails: 'Peito esquerdo 9cm',
        servicePrice: 40,
        artOrigin: 'nos',
        artPrice: 30,
        items: [
          { source: 'loja', productId: shirt.id, name: shirt.name, qty: 2, unitPrice: shirt.price },
          { source: 'cliente', name: 'Boné do cliente', qty: 1, unitPrice: 0 },
        ],
        paymentStatus: 'Pagou metade',
        phase: 'Pedido confirmado',
        images: [upload.data.url],
      }),
    });
    assert.equal(order1.status, 201);
    assert.equal(order1.data.orderNumber, 1);
    const expectedTotal1 = 40 + 30 + 2 * shirt.price;
    assert.equal(order1.data.totalAmount, expectedTotal1);
    assert.equal(order1.data.paidAmount, Math.round((expectedTotal1 / 2) * 100) / 100);
    assert.equal(order1.data.images.length, 1);

    // Verifica baixa automática no estoque
    const prodAfter1 = await reqJson(ctx.baseUrl, '/api/products');
    const updatedShirt = prodAfter1.data.find((p) => p.id === shirt.id);
    assert.equal(updatedShirt.stock, initialStock - 2);

    // 5. Avançar fase da OS #1 para Concluído
    const phaseRes = await reqJson(ctx.baseUrl, `/api/orders/${order1.data.id}/phase`, {
      method: 'PATCH',
      body: JSON.stringify({ phase: 'Concluído' }),
    });
    assert.equal(phaseRes.status, 200);
    assert.equal(phaseRes.data.phase, 'Concluído');

    // 6. Criar OS #2 em 2026-11 (mês anterior, Estampa, cliente trouxe arte, já pagou)
    const order2 = await reqJson(ctx.baseUrl, '/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        clientName: 'Ana Costa',
        orderDate: '2026-11-15',
        serviceType: 'Estampa',
        servicePrice: 60,
        artOrigin: 'cliente',
        artPrice: 50, // deve ser zerado pelo servidor pois cliente trouxe
        items: [{ source: 'loja', productId: shirt.id, name: shirt.name, qty: 3, unitPrice: shirt.price }],
        paymentStatus: 'Já pagou',
        phase: 'Entregue',
      }),
    });
    assert.equal(order2.status, 201);
    assert.equal(order2.data.artPrice, 0);
    assert.equal(order2.data.paidAmount, order2.data.totalAmount);

    // 7. Balanço mensal separado por mês (2026-12 vs 2026-11)
    const decReport = await reqJson(ctx.baseUrl, '/api/reports/monthly?month=2026-12');
    assert.equal(decReport.status, 200);
    assert.equal(decReport.data.summary.totalOrders, 1);
    assert.equal(decReport.data.summary.totalPieces, 3);
    assert.equal(decReport.data.summary.storePieces, 2);
    assert.equal(decReport.data.summary.clientPieces, 1);
    assert.equal(decReport.data.summary.byService.Bordado.orders, 1);
    assert.equal(decReport.data.stockSold.length, 1);
    assert.equal(decReport.data.stockSold[0].qtySold, 2);

    const novReport = await reqJson(ctx.baseUrl, '/api/reports/monthly?month=2026-11');
    assert.equal(novReport.status, 200);
    assert.equal(novReport.data.summary.totalOrders, 1);
    assert.equal(novReport.data.stockSold[0].qtySold, 3);

    // 8. Excluir OS #2 deve devolver estoque
    const delRes = await reqJson(ctx.baseUrl, `/api/orders/${order2.data.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const prodAfterDel = await reqJson(ctx.baseUrl, '/api/products');
    assert.equal(prodAfterDel.data.find((p) => p.id === shirt.id).stock, initialStock - 2);
  } finally {
    await ctx.close();
  }
});
