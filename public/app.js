import {
  PHASES,
  isFirebaseConfigured,
  getTodayISO,
  formatDisplayUser,
  subscribeAuth,
  loginWithCredentials,
  logoutUser,
  compressImageFile,
  listProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  listOrders,
  createOrder,
  updateOrder,
  updateOrderPhase,
  deleteOrder,
  computeMonthlyReport,
} from './firebase-store.js';

(() => {
  const state = {
    allOrders: [],
    orders: [],
    products: [],
    currentReport: null,
    modalImages: [],
    modalItems: [],
    submitAction: 'save',
    initializedApp: false,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function formatMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    });
  }

  function formatDateBR(iso) {
    if (!iso) return '—';
    const [y, m, d] = iso.split('-');
    if (!y || !m || !d) return iso;
    return `${d}/${m}/${y}`;
  }

  function formatMonthLabel(ym) {
    if (!ym || !ym.includes('-')) return ym;
    const [y, m] = ym.split('-');
    const names = [
      'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
      'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
    ];
    const idx = Number(m) - 1;
    return `${names[idx] || m}/${y}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function phaseClass(phase) {
    return (
      'phase-' +
      String(phase || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '-')
    );
  }

  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  // Navigation Tabs
  function switchTab(tabName) {
    $$('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    $$('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
    if (tabName === 'report') {
      loadMonthlyReport($('#report-month').value);
    } else if (tabName === 'stock') {
      loadProducts();
    } else {
      loadOrders();
    }
  }

  // Data Loading
  async function loadProducts() {
    state.products = await listProducts();
    renderProducts();
  }

  function applyOrderFilters() {
    const search = $('#filter-search').value.trim().toLowerCase();
    const month = $('#filter-month').value;
    const phase = $('#filter-phase').value;

    let filtered = [...state.allOrders];
    if (month) {
      filtered = filtered.filter((o) => (o.orderDate || '').startsWith(month));
    }
    if (phase && phase !== 'Todas') {
      filtered = filtered.filter((o) => o.phase === phase);
    }
    if (search) {
      filtered = filtered.filter((o) => {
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

    state.orders = filtered;
    renderOrders();
  }

  async function loadOrders() {
    state.allOrders = await listOrders();
    populateMonthSelectors();
    applyOrderFilters();
  }

  function populateMonthSelectors() {
    const report = computeMonthlyReport(state.allOrders);
    const months = report.availableMonths || [getTodayISO().slice(0, 7)];

    const filterSel = $('#filter-month');
    const prevFilter = filterSel.value;
    filterSel.innerHTML =
      '<option value="">Todos os meses</option>' +
      months.map((m) => `<option value="${m}">${escapeHtml(formatMonthLabel(m))}</option>`).join('');
    filterSel.value = months.includes(prevFilter) ? prevFilter : '';

    const reportSel = $('#report-month');
    const prevReport = reportSel.value;
    reportSel.innerHTML = months
      .map((m) => `<option value="${m}">${escapeHtml(formatMonthLabel(m))}</option>`)
      .join('');
    reportSel.value = months.includes(prevReport) ? prevReport : months[0];
  }

  // Render Orders
  function renderOrders() {
    const orders = state.orders;
    const statsEl = $('#orders-stats');

    const totalOrders = orders.length;
    const inProgress = orders.filter((o) =>
      ['Pedido confirmado', 'Fazendo a arte', 'Em produção'].includes(o.phase)
    ).length;
    const readyOrDelivered = orders.filter((o) =>
      ['Concluído', 'Entregue'].includes(o.phase)
    ).length;
    const totalPending = orders.reduce((s, o) => s + Number(o.remainingAmount || 0), 0);

    statsEl.innerHTML = `
      <div class="stat-card">
        <div class="stat-label">Ordens listadas</div>
        <div class="stat-value">${totalOrders}</div>
        <div class="stat-sub">Total no filtro atual</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Em andamento</div>
        <div class="stat-value">${inProgress}</div>
        <div class="stat-sub">Confirmado / Arte / Produção</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Concluídas / Entregues</div>
        <div class="stat-value">${readyOrDelivered}</div>
        <div class="stat-sub">Prontas ou já entregues</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">A receber</div>
        <div class="stat-value">${formatMoney(totalPending)}</div>
        <div class="stat-sub">Saldo restante dos pedidos</div>
      </div>
    `;

    const tbody = $('#orders-tbody');
    if (orders.length === 0) {
      $('#orders-empty').classList.remove('hidden');
      $('#orders-table-wrap').classList.add('hidden');
      tbody.innerHTML = '';
      return;
    }

    $('#orders-empty').classList.add('hidden');
    $('#orders-table-wrap').classList.remove('hidden');

    tbody.innerHTML = orders
      .map((o) => {
        const osLabel = `#${String(o.orderNumber).padStart(4, '0')}`;
        const totalQty = o.items.reduce((s, it) => s + Number(it.qty || 0), 0);
        const itemsHtml = o.items
          .map((it) => {
            const originTag = it.source === 'loja' ? 'Loja' : 'Cliente';
            return `<div><strong>${it.qty}x</strong> ${escapeHtml(it.name)} <span class="muted">(${originTag})</span></div>`;
          })
          .join('');

        const payClass =
          o.paymentStatus === 'Já pagou'
            ? 'badge-paid'
            : o.paymentStatus === 'Pagou metade'
            ? 'badge-half'
            : 'badge-delivery';

        const serviceClass = o.serviceType === 'Bordado' ? 'badge-bordado' : 'badge-estampa';
        const artLabel =
          o.artOrigin === 'nos'
            ? `Nós produzimos (${formatMoney(o.artPrice)})`
            : 'Cliente trouxe';

        const thumbHtml =
          o.images && o.images.length > 0
            ? `<div class="thumb-wrap">
                 <img src="${escapeHtml(o.images[0])}" class="thumb-img" data-zoom="${escapeHtml(o.images[0])}" alt="Arte OS ${osLabel}" />
                 ${o.images.length > 1 ? `<span class="thumb-more">+${o.images.length - 1}</span>` : ''}
               </div>`
            : '<span class="muted">Sem foto</span>';

        const phaseOptions = PHASES.map(
          (p) => `<option value="${escapeHtml(p)}" ${o.phase === p ? 'selected' : ''}>${escapeHtml(p)}</option>`
        ).join('');

        return `
          <tr>
            <td>
              <div class="os-num">${osLabel}</div>
              <div class="muted">${formatDateBR(o.orderDate)}</div>
              ${o.dueDate ? `<div class="muted">Entrega: ${formatDateBR(o.dueDate)}</div>` : ''}
            </td>
            <td>${thumbHtml}</td>
            <td>
              <strong>${escapeHtml(o.clientName)}</strong>
              ${o.clientPhone ? `<div class="muted">${escapeHtml(o.clientPhone)}</div>` : ''}
            </td>
            <td>
              <span class="badge ${serviceClass}">${escapeHtml(o.serviceType)}</span>
              <span class="muted">${formatMoney(o.servicePrice)}</span>
              ${o.serviceDetails ? `<div class="muted">${escapeHtml(o.serviceDetails)}</div>` : ''}
              <div class="muted">Arte: ${artLabel}</div>
            </td>
            <td>
              <div><strong>${totalQty} pç(s)</strong></div>
              ${itemsHtml}
            </td>
            <td>
              <div><strong>${formatMoney(o.totalAmount)}</strong></div>
              <span class="badge ${payClass}">${escapeHtml(o.paymentStatus)}</span>
              ${
                o.remainingAmount > 0
                  ? `<div class="muted">Pago: ${formatMoney(o.paidAmount)} | Falta: ${formatMoney(o.remainingAmount)}</div>`
                  : ''
              }
            </td>
            <td>
              <select class="phase-select ${phaseClass(o.phase)}" data-phase-id="${escapeHtml(o.id)}">
                ${phaseOptions}
              </select>
            </td>
            <td class="actions-cell text-right">
              <button class="btn btn-secondary btn-sm" data-print-id="${escapeHtml(o.id)}">Imprimir</button>
              <button class="btn btn-ghost btn-sm" data-edit-id="${escapeHtml(o.id)}">Editar</button>
              <button class="btn btn-danger btn-sm" data-delete-id="${escapeHtml(o.id)}">Excluir</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  // Render Products
  function renderProducts() {
    const tbody = $('#products-tbody');
    if (state.products.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">Nenhum produto cadastrado no estoque.</td></tr>';
      return;
    }

    tbody.innerHTML = state.products
      .map((p) => {
        const badgeCls = p.stock <= 5 ? 'badge-low' : 'badge-ok';
        return `
          <tr>
            <td><strong>${escapeHtml(p.name)}</strong></td>
            <td>${formatMoney(p.price)}</td>
            <td><span class="badge ${badgeCls}">${p.stock} un.</span></td>
            <td class="actions-cell text-right">
              <button class="btn btn-ghost btn-sm" data-edit-product="${escapeHtml(p.id)}">Editar</button>
              <button class="btn btn-danger btn-sm" data-delete-product="${escapeHtml(p.id)}">Excluir</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  // Monthly Report
  async function loadMonthlyReport(month) {
    if (state.allOrders.length === 0) {
      state.allOrders = await listOrders();
    }
    const report = computeMonthlyReport(state.allOrders, month);
    state.currentReport = report;
    renderMonthlyReport(report);
  }

  function renderMonthlyReport(report) {
    const { summary, stockSold, orders, month } = report;
    $('#report-month').value = month;

    $('#report-stats').innerHTML = `
      <div class="stat-card">
        <div class="stat-label">OS no mês (${escapeHtml(formatMonthLabel(month))})</div>
        <div class="stat-value">${summary.totalOrders}</div>
        <div class="stat-sub">${summary.completedOrders} concluídas/entregues</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Peças produzidas</div>
        <div class="stat-value">${summary.totalPieces} pçs</div>
        <div class="stat-sub">Loja: ${summary.storePieces} | Cliente: ${summary.clientPieces}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Faturamento do mês</div>
        <div class="stat-value">${formatMoney(summary.revenue.grandTotal)}</div>
        <div class="stat-sub">Recebido: ${formatMoney(summary.revenue.paidTotal)} | A receber: ${formatMoney(summary.revenue.pendingTotal)}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Vendido de estoque (peças da loja)</div>
        <div class="stat-value">${formatMoney(summary.revenue.storeItemsTotal)}</div>
        <div class="stat-sub">${summary.storePieces} peça(s) de estoque vendidas</div>
      </div>
    `;

    const phasesHtml = PHASES.map(
      (p) => `
        <div class="kv-row">
          <span>${escapeHtml(p)}</span>
          <strong>${summary.byPhase[p] || 0} pedido(s)</strong>
        </div>
      `
    ).join('');

    $('#report-production').innerHTML = `
      <div class="kv-list">
        <div class="kv-row">
          <span>Bordado</span>
          <strong>${summary.byService.Bordado.orders} OS / ${summary.byService.Bordado.pieces} peças (${formatMoney(summary.byService.Bordado.totalRevenue)})</strong>
        </div>
        <div class="kv-row">
          <span>Estampa</span>
          <strong>${summary.byService.Estampa.orders} OS / ${summary.byService.Estampa.pieces} peças (${formatMoney(summary.byService.Estampa.totalRevenue)})</strong>
        </div>
        <div class="kv-row">
          <span>Receita só de Serviços (Bordado/Estampa)</span>
          <strong>${formatMoney(summary.revenue.serviceTotal)}</strong>
        </div>
        <div class="kv-row">
          <span>Receita de Artes produzidas</span>
          <strong>${formatMoney(summary.revenue.artTotal)}</strong>
        </div>
        ${phasesHtml}
      </div>
    `;

    if (stockSold.length === 0) {
      $('#report-stock-sold').innerHTML = '<p class="muted">Nenhuma peça de estoque da loja vendida neste mês.</p>';
    } else {
      $('#report-stock-sold').innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Produto de estoque</th>
              <th>Qtd vendida</th>
              <th class="text-right">Total vendido</th>
            </tr>
          </thead>
          <tbody>
            ${stockSold
              .map(
                (item) => `
                  <tr>
                    <td><strong>${escapeHtml(item.name)}</strong></td>
                    <td>${item.qtySold} un.</td>
                    <td class="text-right"><strong>${formatMoney(item.totalValue)}</strong></td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      `;
    }

    const ordersTbody = $('#report-orders-tbody');
    if (orders.length === 0) {
      ordersTbody.innerHTML = '<tr><td colspan="8" class="muted">Nenhum pedido registrado neste mês.</td></tr>';
    } else {
      ordersTbody.innerHTML = orders
        .map((o) => {
          const qty = o.items.reduce((s, it) => s + Number(it.qty || 0), 0);
          return `
            <tr>
              <td><strong>#${String(o.orderNumber).padStart(4, '0')}</strong></td>
              <td>${formatDateBR(o.orderDate)}</td>
              <td>${escapeHtml(o.clientName)}</td>
              <td>${escapeHtml(o.serviceType)}</td>
              <td>${qty} pç(s)</td>
              <td>${escapeHtml(o.phase)}</td>
              <td>${escapeHtml(o.paymentStatus)}</td>
              <td class="text-right"><strong>${formatMoney(o.totalAmount)}</strong></td>
            </tr>
          `;
        })
        .join('');
    }
  }

  // Order Modal & Dynamic Items
  function openOrderModal(order = null) {
    $('#order-form').reset();
    $('#order-id').value = order ? order.id : '';
    $('#modal-title').textContent = order
      ? `Editar Ordem de Serviço #${String(order.orderNumber).padStart(4, '0')}`
      : 'Nova Ordem de Serviço';

    $('#client-name').value = order?.clientName || '';
    $('#client-phone').value = order?.clientPhone || '';
    $('#order-date').value = order?.orderDate || getTodayISO();
    $('#due-date').value = order?.dueDate || '';
    $('#order-phase').value = order?.phase || 'Pedido confirmado';
    $('#client-notes').value = order?.clientNotes || '';

    const serviceType = order?.serviceType || 'Bordado';
    $(`input[name="serviceType"][value="${serviceType}"]`).checked = true;
    $('#service-price').value = order?.servicePrice ?? 0;
    $('#service-details').value = order?.serviceDetails || '';

    const artOrigin = order?.artOrigin || 'cliente';
    $(`input[name="artOrigin"][value="${artOrigin}"]`).checked = true;
    $('#art-price').value = order?.artPrice ?? 0;
    syncArtFieldState();

    $('#order-discount').value = order?.discount ?? 0;

    state.modalItems = order?.items?.length
      ? order.items.map((it) => ({ ...it }))
      : [
          {
            source: 'loja',
            productId: state.products[0]?.id || '',
            name: state.products[0]?.name || '',
            qty: 1,
            unitPrice: state.products[0]?.price || 0,
          },
        ];

    state.modalImages = order?.images ? [...order.images] : [];

    renderModalItems();
    renderModalImages();

    const payStatus = order?.paymentStatus || 'Vai pagar na entrega';
    $(`input[name="paymentStatus"][value="${payStatus}"]`).checked = true;
    if (order) {
      $('#paid-amount').value = Number(order.paidAmount || 0).toFixed(2);
    }
    recalculateTotals(!order);

    $('#order-modal').classList.remove('hidden');
    setTimeout(() => $('#client-name').focus(), 40);
  }

  function closeOrderModal() {
    $('#order-modal').classList.add('hidden');
  }

  function syncArtFieldState() {
    const artOrigin = $('input[name="artOrigin"]:checked')?.value || 'cliente';
    const artInput = $('#art-price');
    if (artOrigin === 'cliente') {
      artInput.value = 0;
      artInput.disabled = true;
    } else {
      artInput.disabled = false;
    }
  }

  function renderModalItems() {
    const container = $('#items-container');
    container.innerHTML = state.modalItems
      .map((item, idx) => {
        const isStore = item.source === 'loja';
        const productOptions =
          `<option value="">-- Outro / Digitar peça --</option>` +
          state.products
            .map(
              (p) =>
                `<option value="${escapeHtml(p.id)}" ${item.productId === p.id ? 'selected' : ''}>${escapeHtml(
                  p.name
                )} (${formatMoney(p.price)} | est: ${p.stock})</option>`
            )
            .join('');

        return `
          <div class="item-row" data-item-index="${idx}">
            <select class="item-source">
              <option value="loja" ${isStore ? 'selected' : ''}>Da Loja</option>
              <option value="cliente" ${!isStore ? 'selected' : ''}>Cliente trouxe</option>
            </select>

            <div class="item-name-wrap">
              ${isStore ? `<select class="item-product-select">${productOptions}</select>` : ''}
              <input type="text" class="item-name-input" placeholder="${
                isStore ? 'Nome da peça da loja' : 'Ex: Camisa polo do cliente'
              }" value="${escapeHtml(item.name || '')}" required />
            </div>

            <input type="number" class="item-qty" min="1" step="1" value="${item.qty || 1}" title="Quantidade" />

            <input type="number" class="item-price" min="0" step="0.01" value="${
              isStore ? Number(item.unitPrice || 0) : 0
            }" ${isStore ? '' : 'disabled'} title="Valor unitário (R$)" />

            <button type="button" class="btn btn-danger btn-sm item-remove" title="Remover">&times;</button>
          </div>
        `;
      })
      .join('');

    const totalQty = state.modalItems.reduce((s, it) => s + (Number(it.qty) || 0), 0);
    const storeQty = state.modalItems
      .filter((it) => it.source === 'loja')
      .reduce((s, it) => s + (Number(it.qty) || 0), 0);
    const clientQty = totalQty - storeQty;
    $('#items-summary').innerHTML = `
      <span>Total de peças: <strong>${totalQty}</strong></span>
      <span>Loja: <strong>${storeQty}</strong> | Cliente: <strong>${clientQty}</strong></span>
    `;
  }

  function recalculateTotals(autoUpdatePaid = true) {
    const servicePrice = Math.max(0, Number($('#service-price').value) || 0);
    const artOrigin = $('input[name="artOrigin"]:checked')?.value || 'cliente';
    const artPrice = artOrigin === 'nos' ? Math.max(0, Number($('#art-price').value) || 0) : 0;
    const itemsTotal = state.modalItems.reduce((sum, it) => {
      if (it.source !== 'loja') return sum;
      return sum + (Number(it.qty) || 0) * (Number(it.unitPrice) || 0);
    }, 0);
    const discount = Math.max(0, Number($('#order-discount').value) || 0);
    const total = Math.max(0, servicePrice + artPrice + itemsTotal - discount);

    $('#sum-service').textContent = formatMoney(servicePrice);
    $('#sum-art').textContent = formatMoney(artPrice);
    $('#sum-items').textContent = formatMoney(itemsTotal);
    $('#sum-total').textContent = formatMoney(total);

    const payStatus = $('input[name="paymentStatus"]:checked')?.value || 'Vai pagar na entrega';
    const paidInput = $('#paid-amount');

    if (payStatus === 'Já pagou') {
      paidInput.readOnly = true;
      paidInput.value = total.toFixed(2);
    } else if (payStatus === 'Vai pagar na entrega') {
      paidInput.readOnly = true;
      paidInput.value = '0.00';
    } else {
      paidInput.readOnly = false;
      if (autoUpdatePaid) {
        paidInput.value = (Math.round((total / 2) * 100) / 100).toFixed(2);
      }
    }

    const paid = Math.min(total, Math.max(0, Number(paidInput.value) || 0));
    const remaining = Math.max(0, total - paid);
    $('#remaining-amount').textContent = formatMoney(remaining);
  }

  // Image Upload / Ctrl+V Paste with automatic compression for Firestore
  function renderModalImages() {
    const container = $('#images-preview');
    container.innerHTML = state.modalImages
      .map(
        (url, idx) => `
          <div class="preview-card">
            <img src="${escapeHtml(url)}" data-zoom="${escapeHtml(url)}" alt="Foto ${idx + 1}" />
            <button type="button" class="preview-remove" data-remove-img="${idx}" title="Remover foto">&times;</button>
          </div>
        `
      )
      .join('');
  }

  async function uploadImageFiles(files) {
    const imageFiles = Array.from(files || []).filter((f) => f && f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    if (state.modalImages.length >= 5) {
      alert('Máximo de 5 fotos por Ordem de Serviço.');
      return;
    }

    const statusEl = $('#upload-status');
    statusEl.textContent = 'Comprimindo e anexando imagem...';
    statusEl.classList.remove('hidden');
    try {
      for (const file of imageFiles) {
        if (state.modalImages.length >= 5) break;
        const compressedDataUrl = await compressImageFile(file);
        state.modalImages.push(compressedDataUrl);
      }
      renderModalImages();
      showToast(`${imageFiles.length} imagem(ns) anexada(s)!`);
    } catch (err) {
      alert(err.message);
    } finally {
      statusEl.classList.add('hidden');
    }
  }

  // Printing
  function printOrder(order) {
    const osNum = `#${String(order.orderNumber).padStart(4, '0')}`;
    const itemsRows = order.items
      .map(
        (it) => `
          <tr>
            <td>${it.source === 'loja' ? 'Loja (Estoque)' : 'Cliente trouxe'}</td>
            <td>${escapeHtml(it.name)}</td>
            <td>${it.qty}</td>
            <td>${it.source === 'loja' ? formatMoney(it.unitPrice) : '—'}</td>
            <td>${it.source === 'loja' ? formatMoney(it.subtotal) : '—'}</td>
          </tr>
        `
      )
      .join('');

    const imagesHtml =
      order.images && order.images.length > 0
        ? `
          <div class="print-box" style="margin-bottom: 12px;">
            <h3>Arte / Foto de Referência</h3>
            <div class="print-images">
              ${order.images.map((src) => `<img src="${escapeHtml(src)}" alt="Arte OS ${osNum}" />`).join('')}
            </div>
          </div>
        `
        : '';

    $('#print-area').innerHTML = `
      <div class="print-sheet">
        <div class="print-header">
          <div>
            <h1>ORDEM DE SERVIÇO ${osNum}</h1>
            <div>Data do Pedido: <strong>${formatDateBR(order.orderDate)}</strong> ${
              order.dueDate ? `| Previsão de Entrega: <strong>${formatDateBR(order.dueDate)}</strong>` : ''
            }</div>
          </div>
          <div style="text-align: right;">
            <div>Fase Atual: <strong>${escapeHtml(order.phase)}</strong></div>
            <div>Serviço: <strong>${escapeHtml(order.serviceType)}</strong></div>
          </div>
        </div>

        <div class="print-grid">
          <div class="print-box">
            <h3>Dados do Cliente</h3>
            <div><strong>Nome:</strong> ${escapeHtml(order.clientName)}</div>
            <div><strong>Telefone:</strong> ${escapeHtml(order.clientPhone || '—')}</div>
            ${order.clientNotes ? `<div><strong>Obs:</strong> ${escapeHtml(order.clientNotes)}</div>` : ''}
          </div>
          <div class="print-box">
            <h3>Serviço e Arte</h3>
            <div><strong>Tipo:</strong> ${escapeHtml(order.serviceType)} — ${formatMoney(order.servicePrice)}</div>
            <div><strong>Detalhes:</strong> ${escapeHtml(order.serviceDetails || '—')}</div>
            <div><strong>Arte:</strong> ${
              order.artOrigin === 'nos'
                ? `Nós produzimos (${formatMoney(order.artPrice)})`
                : 'Cliente trouxe a arte'
            }</div>
          </div>
        </div>

        <table class="print-table">
          <thead>
            <tr>
              <th>Origem</th>
              <th>Peça / Produto</th>
              <th>Qtd</th>
              <th>Valor Unit.</th>
              <th>Subtotal</th>
            </tr>
          </thead>
          <tbody>${itemsRows}</tbody>
        </table>

        ${imagesHtml}

        <div class="print-box">
          <h3>Resumo Financeiro</h3>
          <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:10px;">
            <span>Serviço: <strong>${formatMoney(order.servicePrice)}</strong></span>
            <span>Arte: <strong>${formatMoney(order.artPrice)}</strong></span>
            <span>Peças Loja: <strong>${formatMoney(order.itemsTotal)}</strong></span>
            ${order.discount > 0 ? `<span>Desconto: <strong>-${formatMoney(order.discount)}</strong></span>` : ''}
            <span>Total: <strong>${formatMoney(order.totalAmount)}</strong></span>
          </div>
          <div style="margin-top:6px; border-top:1px solid #ccc; padding-top:6px; display:flex; justify-content:space-between;">
            <span>Pagamento: <strong>${escapeHtml(order.paymentStatus)}</strong></span>
            <span>Valor Pago: <strong>${formatMoney(order.paidAmount)}</strong></span>
            <span>Falta Pagar: <strong>${formatMoney(order.remainingAmount)}</strong></span>
          </div>
        </div>

        <div class="print-signatures">
          <div class="print-sig-line">Responsável / Loja</div>
          <div class="print-sig-line">Assinatura do Cliente</div>
        </div>
      </div>
    `;

    window.print();
  }

  function printMonthlyReport(report) {
    if (!report) return;
    const { summary, stockSold, month } = report;
    const stockRows =
      stockSold.length === 0
        ? '<tr><td colspan="3">Nenhuma venda de estoque registrada no mês.</td></tr>'
        : stockSold
            .map(
              (s) => `
                <tr>
                  <td>${escapeHtml(s.name)}</td>
                  <td>${s.qtySold} un.</td>
                  <td>${formatMoney(s.totalValue)}</td>
                </tr>
              `
            )
            .join('');

    $('#print-area').innerHTML = `
      <div class="print-sheet">
        <div class="print-header">
          <div>
            <h1>BALANÇO MENSAL — ${escapeHtml(formatMonthLabel(month))}</h1>
            <div>Relatório de Produção e Vendas de Estoque</div>
          </div>
          <div style="text-align:right;">
            <div>Emitido em: ${formatDateBR(getTodayISO())}</div>
          </div>
        </div>

        <div class="print-grid">
          <div class="print-box">
            <h3>Produção do Mês</h3>
            <div>Total de Pedidos (OS): <strong>${summary.totalOrders}</strong></div>
            <div>Concluídos / Entregues: <strong>${summary.completedOrders}</strong></div>
            <div>Total de Peças Produzidas: <strong>${summary.totalPieces}</strong> (Loja: ${summary.storePieces} | Cliente: ${summary.clientPieces})</div>
            <div>Bordado: <strong>${summary.byService.Bordado.orders} OS (${summary.byService.Bordado.pieces} pçs)</strong></div>
            <div>Estampa: <strong>${summary.byService.Estampa.orders} OS (${summary.byService.Estampa.pieces} pçs)</strong></div>
          </div>
          <div class="print-box">
            <h3>Resumo Financeiro</h3>
            <div>Serviços (Bordado/Estampa): <strong>${formatMoney(summary.revenue.serviceTotal)}</strong></div>
            <div>Artes Produzidas: <strong>${formatMoney(summary.revenue.artTotal)}</strong></div>
            <div>Produtos de Estoque: <strong>${formatMoney(summary.revenue.storeItemsTotal)}</strong></div>
            <div>Total Geral: <strong>${formatMoney(summary.revenue.grandTotal)}</strong></div>
            <div>Recebido: <strong>${formatMoney(summary.revenue.paidTotal)}</strong> | A Receber: <strong>${formatMoney(summary.revenue.pendingTotal)}</strong></div>
          </div>
        </div>

        <h3 style="margin:10px 0 6px;">Produtos de Estoque Vendidos no Mês</h3>
        <table class="print-table">
          <thead>
            <tr>
              <th>Produto</th>
              <th>Quantidade Vendida</th>
              <th>Total Vendido</th>
            </tr>
          </thead>
          <tbody>${stockRows}</tbody>
        </table>
      </div>
    `;
    window.print();
  }

  // Event Wiring
  function bindEvents() {
    // Login & Logout
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errorEl = $('#login-error');
      const btn = $('#login-submit-btn');
      errorEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Entrando...';

      try {
        await loginWithCredentials($('#login-user').value, $('#login-password').value);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Entrar no Sistema';
      }
    });

    $('#btn-logout').addEventListener('click', async () => {
      await logoutUser();
    });

    // Tabs
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Filters
    $('#filter-search').addEventListener('input', () => applyOrderFilters());
    $('#filter-month').addEventListener('change', () => applyOrderFilters());
    $('#filter-phase').addEventListener('change', () => applyOrderFilters());

    // Open New Order
    $('#btn-new-order').addEventListener('click', () => openOrderModal(null));
    $('#modal-close-btn').addEventListener('click', closeOrderModal);
    $('#btn-cancel-order').addEventListener('click', closeOrderModal);

    // Table actions
    $('#orders-tbody').addEventListener('change', async (e) => {
      const sel = e.target.closest('select[data-phase-id]');
      if (!sel) return;
      try {
        await updateOrderPhase(sel.dataset.phaseId, sel.value);
        showToast('Fase atualizada!');
        await loadOrders();
      } catch (err) {
        alert(err.message);
      }
    });

    $('#orders-tbody').addEventListener('click', async (e) => {
      const zoomImg = e.target.closest('img[data-zoom]');
      if (zoomImg) {
        $('#lightbox-img').src = zoomImg.dataset.zoom;
        $('#lightbox-modal').classList.remove('hidden');
        return;
      }

      const printBtn = e.target.closest('button[data-print-id]');
      if (printBtn) {
        const order = state.allOrders.find((o) => o.id === printBtn.dataset.printId);
        if (order) printOrder(order);
        return;
      }

      const editBtn = e.target.closest('button[data-edit-id]');
      if (editBtn) {
        const order = state.allOrders.find((o) => o.id === editBtn.dataset.editId);
        if (order) openOrderModal(order);
        return;
      }

      const delBtn = e.target.closest('button[data-delete-id]');
      if (delBtn) {
        if (!confirm('Deseja realmente excluir esta Ordem de Serviço?')) return;
        const order = state.allOrders.find((o) => o.id === delBtn.dataset.deleteId);
        if (!order) return;
        try {
          await deleteOrder(order);
          showToast('Ordem excluída!');
          await Promise.all([loadOrders(), loadProducts()]);
        } catch (err) {
          alert(err.message);
        }
      }
    });

    // Modal form dynamic events
    $$('input[name="artOrigin"]').forEach((r) => {
      r.addEventListener('change', () => {
        syncArtFieldState();
        recalculateTotals(true);
      });
    });

    ['#service-price', '#art-price', '#order-discount'].forEach((id) => {
      $(id).addEventListener('input', () => recalculateTotals(true));
    });

    $$('input[name="paymentStatus"]').forEach((r) => {
      r.addEventListener('change', () => recalculateTotals(true));
    });

    $('#paid-amount').addEventListener('input', () => recalculateTotals(false));

    $('#btn-add-item').addEventListener('click', () => {
      state.modalItems.push({
        source: 'loja',
        productId: state.products[0]?.id || '',
        name: state.products[0]?.name || '',
        qty: 1,
        unitPrice: state.products[0]?.price || 0,
      });
      renderModalItems();
      recalculateTotals(true);
    });

    $('#items-container').addEventListener('change', (e) => {
      const row = e.target.closest('.item-row');
      if (!row) return;
      const idx = Number(row.dataset.itemIndex);
      const item = state.modalItems[idx];

      if (e.target.classList.contains('item-source')) {
        item.source = e.target.value;
        if (item.source === 'cliente') {
          item.productId = null;
          item.unitPrice = 0;
        } else {
          item.productId = state.products[0]?.id || '';
          if (state.products[0]) {
            item.name = state.products[0].name;
            item.unitPrice = state.products[0].price;
          }
        }
        renderModalItems();
        recalculateTotals(true);
      } else if (e.target.classList.contains('item-product-select')) {
        const prod = state.products.find((p) => p.id === e.target.value);
        if (prod) {
          item.productId = prod.id;
          item.name = prod.name;
          item.unitPrice = prod.price;
        } else {
          item.productId = null;
        }
        renderModalItems();
        recalculateTotals(true);
      }
    });

    $('#items-container').addEventListener('input', (e) => {
      const row = e.target.closest('.item-row');
      if (!row) return;
      const idx = Number(row.dataset.itemIndex);
      const item = state.modalItems[idx];
      if (e.target.classList.contains('item-name-input')) {
        item.name = e.target.value;
      } else if (e.target.classList.contains('item-qty')) {
        item.qty = Math.max(1, Math.floor(Number(e.target.value) || 1));
        recalculateTotals(true);
      } else if (e.target.classList.contains('item-price')) {
        item.unitPrice = Math.max(0, Number(e.target.value) || 0);
        recalculateTotals(true);
      }
    });

    $('#items-container').addEventListener('click', (e) => {
      const remBtn = e.target.closest('.item-remove');
      if (!remBtn) return;
      if (state.modalItems.length === 1) {
        alert('A ordem precisa ter pelo menos 1 peça.');
        return;
      }
      const row = e.target.closest('.item-row');
      state.modalItems.splice(Number(row.dataset.itemIndex), 1);
      renderModalItems();
      recalculateTotals(true);
    });

    // Image Ctrl+V Paste
    document.addEventListener('paste', async (e) => {
      if ($('#order-modal').classList.contains('hidden')) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles = [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        await uploadImageFiles(imageFiles);
      }
    });

    const pasteZone = $('#paste-zone');
    pasteZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      pasteZone.classList.add('drag-over');
    });
    pasteZone.addEventListener('dragleave', () => pasteZone.classList.remove('drag-over'));
    pasteZone.addEventListener('drop', async (e) => {
      e.preventDefault();
      pasteZone.classList.remove('drag-over');
      await uploadImageFiles(e.dataTransfer?.files);
    });

    $('#image-file-input').addEventListener('change', async (e) => {
      await uploadImageFiles(e.target.files);
      e.target.value = '';
    });

    $('#images-preview').addEventListener('click', (e) => {
      const rem = e.target.closest('button[data-remove-img]');
      if (rem) {
        state.modalImages.splice(Number(rem.dataset.removeImg), 1);
        renderModalImages();
        return;
      }
      const img = e.target.closest('img[data-zoom]');
      if (img) {
        $('#lightbox-img').src = img.dataset.zoom;
        $('#lightbox-modal').classList.remove('hidden');
      }
    });

    // Save Order / Save & Print
    $$('#order-form button[type="submit"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.submitAction = btn.dataset.action || 'save';
      });
    });

    $('#order-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const orderId = $('#order-id').value;
      const existingOrder = orderId ? state.allOrders.find((o) => o.id === orderId) : null;
      const payload = {
        clientName: $('#client-name').value.trim(),
        clientPhone: $('#client-phone').value.trim(),
        orderDate: $('#order-date').value,
        dueDate: $('#due-date').value,
        phase: $('#order-phase').value,
        clientNotes: $('#client-notes').value.trim(),
        serviceType: $('input[name="serviceType"]:checked').value,
        servicePrice: Number($('#service-price').value) || 0,
        serviceDetails: $('#service-details').value.trim(),
        artOrigin: $('input[name="artOrigin"]:checked').value,
        artPrice: Number($('#art-price').value) || 0,
        items: state.modalItems,
        discount: Number($('#order-discount').value) || 0,
        paymentStatus: $('input[name="paymentStatus"]:checked').value,
        paidAmount: Number($('#paid-amount').value) || 0,
        images: state.modalImages,
      };

      try {
        const saved = orderId
          ? await updateOrder(orderId, payload, existingOrder)
          : await createOrder(payload);

        closeOrderModal();
        showToast(orderId ? 'Ordem de Serviço atualizada!' : 'Ordem de Serviço criada!');
        await Promise.all([loadOrders(), loadProducts()]);

        if (state.submitAction === 'save-print') {
          printOrder(saved);
        }
      } catch (err) {
        alert(err.message);
      }
    });

    // Product CRUD
    $('#product-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#product-id').value;
      const payload = {
        name: $('#product-name').value.trim(),
        price: Number($('#product-price').value) || 0,
        stock: Number($('#product-stock').value) || 0,
      };

      try {
        if (id) {
          await updateProduct(id, payload);
          showToast('Produto atualizado!');
        } else {
          await createProduct(payload);
          showToast('Produto adicionado ao estoque!');
        }
        resetProductForm();
        await loadProducts();
      } catch (err) {
        alert(err.message);
      }
    });

    $('#product-cancel-btn').addEventListener('click', resetProductForm);

    $('#products-tbody').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('button[data-edit-product]');
      if (editBtn) {
        const p = state.products.find((prod) => prod.id === editBtn.dataset.editProduct);
        if (!p) return;
        $('#product-id').value = p.id;
        $('#product-name').value = p.name;
        $('#product-price').value = p.price;
        $('#product-stock').value = p.stock;
        $('#product-submit-btn').textContent = 'Salvar Alterações';
        $('#product-cancel-btn').classList.remove('hidden');
        return;
      }

      const delBtn = e.target.closest('button[data-delete-product]');
      if (delBtn) {
        if (!confirm('Excluir este produto do estoque?')) return;
        try {
          await deleteProduct(delBtn.dataset.deleteProduct);
          showToast('Produto removido!');
          await loadProducts();
        } catch (err) {
          alert(err.message);
        }
      }
    });

    // Report events
    $('#report-month').addEventListener('change', (e) => loadMonthlyReport(e.target.value));
    $('#btn-print-report').addEventListener('click', () => printMonthlyReport(state.currentReport));

    // Lightbox
    $('#lightbox-close').addEventListener('click', () => $('#lightbox-modal').classList.add('hidden'));
    $('#lightbox-modal').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox-modal') $('#lightbox-modal').classList.add('hidden');
    });
  }

  function resetProductForm() {
    $('#product-form').reset();
    $('#product-id').value = '';
    $('#product-submit-btn').textContent = 'Adicionar Produto';
    $('#product-cancel-btn').classList.add('hidden');
  }

  // Auth Bootstrap
  function init() {
    bindEvents();

    if (!isFirebaseConfigured()) {
      $('#firebase-setup-warning').classList.remove('hidden');
    }

    subscribeAuth(async (user) => {
      if (!user) {
        $('#app-shell').classList.add('hidden');
        $('#login-screen').classList.remove('hidden');
        $('#login-password').value = '';
        state.initializedApp = false;
        return;
      }

      $('#user-badge').textContent = `Olá, ${formatDisplayUser(user.email)}`;
      $('#login-screen').classList.add('hidden');
      $('#app-shell').classList.remove('hidden');

      if (!state.initializedApp) {
        state.initializedApp = true;
        try {
          await loadProducts();
          await loadOrders();
        } catch (err) {
          console.error(err);
          alert('Erro ao carregar dados do Firestore: ' + err.message);
        }
      }
    });
  }

  init();
})();
