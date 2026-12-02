const portal = document.body.dataset.appView;
const pageByPortal = { customer: "app", cs: "cs", picker: "picking", pos: "pos", admin: "admin" };
const activePage = pageByPortal[portal];
const apiBase = document.body.dataset.apiBase;
let cart = new Map();
let csLines = [];
let catalogProducts = [];
let editingOrderId = null;
let editingOrderLines = [];
let currentPosOrder = null;
let currentPosRewardsTimer = null;
const money = (value) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const toast = (message) => {
  const element = document.querySelector("#toast");
  element.textContent = message;
  element.classList.add("show");
  window.setTimeout(() => element.classList.remove("show"), 2800);
};

async function api(path, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(new URL(path, apiBase), {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.detail || payload.title || `HTTP ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function renderCatalog(products) {
  document.querySelector("#product-count").textContent = `${products.length} produk`;
  const icons = ["🛒", "🌾", "🧴", "📦", "🥫"];
  document.querySelector("#catalog").innerHTML = products.map((product, index) => {
    const qty = cart.get(product.sku)?.qty || 0;
    return `<article class="product-row">
      <div class="product-art">${icons[index % icons.length]}</div>
      <div class="product-info"><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.sku)} · ${escapeHtml(product.category)} · stok ${product.available}</small></div>
      <span class="product-price">${money(product.price)}</span>
      <div class="quantity-control"><button data-cart="remove" data-sku="${product.sku}" aria-label="Kurangi">−</button><span>${qty}</span><button data-cart="add" data-sku="${product.sku}" aria-label="Tambah" ${product.available < 1 ? "disabled" : ""}>+</button></div>
    </article>`;
  }).join("");
  renderCart();
}

async function loadCatalog() {
  try {
    const result = await api("/v1/products?store=MK5");
    catalogProducts = result.products;
    renderCatalog(result.products);
  } catch (error) { toast(error.message); }
}

function renderCustomerOrders(orders) {
  const container = document.querySelector("#customer-orders");
  if (!orders.length) {
    container.innerHTML = '<div class="empty-state">Belum ada pesanan untuk anggota ini.</div>';
    return;
  }
  container.innerHTML = orders.map((order) => {
    const editable = ["PAY_AT_STORE", "PAID"].includes(order.status);
    const cancellable = ["PENDING_STOCK", "PAY_AT_STORE", "PAID", "PICKING"].includes(order.status);
    const lines = order.lines.map((line) => `${escapeHtml(line.name)} × ${line.qty}`).join(" · ");
    return `<article class="customer-order" data-order-id="${escapeHtml(order.orderId)}">
      <div class="customer-order-head"><strong>${escapeHtml(order.orderId)}</strong><span class="status-pill">${escapeHtml(order.status)}</span></div>
      <div class="customer-order-meta">${escapeHtml(order.storeId)} · ${new Date(order.createdAt).toLocaleString("id-ID")} · ${money(order.total)}</div>
      <div class="customer-order-lines">${lines}</div>
      <div class="customer-order-actions">
        <button class="button button-secondary" data-order-view>Lihat detail</button>
        ${editable ? '<button class="button button-secondary" data-order-edit>Ubah item</button>' : ""}
        ${cancellable ? '<button class="button button-secondary" data-order-delete>Batalkan</button>' : ""}
      </div>
      <div class="order-details hidden" aria-live="polite"></div>
    </article>`;
  }).join("");
}

async function loadCustomerOrders() {
  const customerRef = document.querySelector("#customer-ref").value;
  const container = document.querySelector("#customer-orders");
  container.innerHTML = '<div class="loading">Memuat pesanan…</div>';
  try {
    const result = await api(`/v1/orders?customerRef=${encodeURIComponent(customerRef)}`);
    renderCustomerOrders(result.orders);
  } catch (error) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

function renderOrderEditor() {
  const container = document.querySelector("#edit-order-lines");
  container.innerHTML = editingOrderLines.map((line) => {
    const product = catalogProducts.find((item) => item.sku === line.sku);
    return `<div class="edit-order-line">
      <div><strong>${escapeHtml(product?.name || line.sku)}</strong><small>${escapeHtml(line.sku)} · ${money(product?.price ?? 0)}</small></div>
      <input type="number" min="1" max="99" value="${line.qty}" data-edit-qty="${escapeHtml(line.sku)}" aria-label="Jumlah ${escapeHtml(product?.name || line.sku)}">
      <button class="button button-secondary" data-edit-remove="${escapeHtml(line.sku)}">Hapus item</button>
    </div>`;
  }).join("") || '<div class="empty-state">Tambahkan minimal satu item untuk menyimpan.</div>';
  const selectedSkus = new Set(editingOrderLines.map((line) => line.sku));
  const productSelect = document.querySelector("#add-order-product");
  productSelect.innerHTML = catalogProducts
    .map((product) => `<option value="${escapeHtml(product.sku)}" ${selectedSkus.has(product.sku) ? "disabled" : ""}>${escapeHtml(product.name)} · ${escapeHtml(product.sku)}</option>`)
    .join("");
  const firstAvailable = [...productSelect.options].find((option) => !option.disabled);
  if (firstAvailable) productSelect.value = firstAvailable.value;
}

async function openOrderEditor(orderId) {
  const order = await api(`/v1/orders/${encodeURIComponent(orderId)}`);
  if (!["PAY_AT_STORE", "PAID"].includes(order.status)) {
    throw new Error("Item hanya dapat diubah sebelum picking dimulai.");
  }
  editingOrderId = orderId;
  editingOrderLines = order.lines.map(({ sku, qty }) => ({ sku, qty }));
  renderOrderEditor();
  document.querySelector("#order-edit-panel").classList.remove("hidden");
  document.querySelector("#order-edit-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function closeOrderEditor() {
  editingOrderId = null;
  editingOrderLines = [];
  document.querySelector("#order-edit-panel").classList.add("hidden");
}

function renderCart() {
  const entries = [...cart.values()];
  const count = entries.reduce((sum, item) => sum + item.qty, 0);
  const total = entries.reduce((sum, item) => sum + item.qty * item.price, 0);
  document.querySelector("#cart-count").textContent = String(count);
  document.querySelector("#cart-total").textContent = money(total);
  document.querySelector("#cart-items").innerHTML = entries.length ? entries.map((item) => `
    <div class="cart-line"><div><strong>${escapeHtml(item.name)}</strong><small>${money(item.price)} / item</small></div>
    <div class="cart-qty"><button data-cart="remove" data-sku="${item.sku}">−</button><span>${item.qty}</span><button data-cart="add" data-sku="${item.sku}">+</button></div></div>`).join("") : '<div class="empty-state">Pilih produk untuk memulai.</div>';
}

document.querySelector("#catalog").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-cart]");
  if (!button) return;
  const result = await api("/v1/products?store=MK5");
  const product = result.products.find((item) => item.sku === button.dataset.sku);
  if (!product) return;
  const current = cart.get(product.sku);
  if (button.dataset.cart === "add") {
    if ((current?.qty || 0) >= product.available) return toast("Jumlah melebihi stok tersedia.");
    cart.set(product.sku, { ...product, qty: (current?.qty || 0) + 1 });
  } else if (current) {
    if (current.qty === 1) cart.delete(product.sku);
    else cart.set(product.sku, { ...current, qty: current.qty - 1 });
  }
  renderCatalog(result.products);
});

document.querySelector("#place-order").addEventListener("click", async () => {
  const lines = [...cart.values()].map(({ sku, qty }) => ({ sku, qty }));
  if (!lines.length) return toast("Keranjang masih kosong.");
  const button = document.querySelector("#place-order");
  button.disabled = true;
  try {
    const order = await api("/v1/orders", {
      method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { channel: "app", storeId: "MK5", customerRef: document.querySelector("#customer-ref").value, lines, paymentMethod: "pay_at_store" }
    });
    const result = document.querySelector("#customer-result");
    result.classList.remove("hidden");
    result.innerHTML = `<strong>Pesanan diterima · ${escapeHtml(order.status)}</strong><br>ID: ${escapeHtml(order.orderId)}<br>Total: ${money(order.total)}${order.pickupCode ? `<br>Kode ambil<br><span class="pickup-code">${escapeHtml(order.pickupCode)}</span>` : "<br>Kode ambil akan tersedia setelah stok dikonfirmasi."}<br><small>Kirim ulang untuk uji D3 dengan Idempotency-Key yang sama tersedia melalui API.</small>`;
    cart.clear();
    renderCart();
    await loadCustomerOrders();
    toast(`Pesanan ${order.orderId} berhasil dibuat.`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

document.querySelector("#server-address").textContent = window.location.host;
document.querySelectorAll(".page").forEach((page) => page.classList.toggle("active", page.id === `page-${activePage}`));

document.querySelector("#customer-ref").addEventListener("change", () => {
  closeOrderEditor();
  loadCustomerOrders();
});
document.querySelector("#refresh-customer-orders").addEventListener("click", loadCustomerOrders);
document.querySelector("#customer-orders").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-order-view], [data-order-edit], [data-order-delete]");
  if (!button) return;
  const orderCard = button.closest(".customer-order");
  const orderId = orderCard.dataset.orderId;
  try {
    if (button.hasAttribute("data-order-view")) {
      const order = await api(`/v1/orders/${encodeURIComponent(orderId)}`);
      orderCard.querySelector(".order-details").innerHTML = `
        <strong>${escapeHtml(order.channel)} · ${escapeHtml(order.paymentMethod)}</strong><br>
        Anggota: ${escapeHtml(order.customerRef || "—")} · Kode ambil: ${escapeHtml(order.pickupCode || "belum tersedia")}<br>
        ${order.lines.map((line) => `${escapeHtml(line.name)} (${escapeHtml(line.sku)}) × ${line.qty} · ${money(line.price)}`).join("<br>")}`;
      orderCard.querySelector(".order-details").classList.remove("hidden");
    } else if (button.hasAttribute("data-order-edit")) {
      await openOrderEditor(orderId);
    } else if (button.hasAttribute("data-order-delete")) {
      if (!window.confirm(`Batalkan pesanan ${orderId}? Riwayat pesanan tetap disimpan.`)) return;
      const result = await api(`/v1/orders/${encodeURIComponent(orderId)}`, {
        method: "DELETE", headers: { "Idempotency-Key": crypto.randomUUID() }
      });
      toast(`Pesanan ${result.orderId} dibatalkan.`);
      closeOrderEditor();
      await loadCustomerOrders();
    }
  } catch (error) { toast(error.message); }
});

document.querySelector("#edit-order-lines").addEventListener("click", (event) => {
  const button = event.target.closest("[data-edit-remove]");
  if (!button) return;
  const sku = button.dataset.editRemove;
  editingOrderLines = [...document.querySelectorAll("[data-edit-qty]")]
    .map((input) => ({ sku: input.dataset.editQty, qty: Number(input.value) }));
  editingOrderLines = editingOrderLines.filter((line) => line.sku !== sku);
  renderOrderEditor();
});
document.querySelector("#add-order-line").addEventListener("click", () => {
  const sku = document.querySelector("#add-order-product").value;
  if (!sku) return toast("Tidak ada produk yang bisa ditambahkan.");
  const quantityInputs = [...document.querySelectorAll("[data-edit-qty]")];
  editingOrderLines = quantityInputs.map((input) => ({ sku: input.dataset.editQty, qty: Number(input.value) }));
  editingOrderLines.push({ sku, qty: 1 });
  renderOrderEditor();
});
document.querySelector("#close-order-editor").addEventListener("click", closeOrderEditor);
document.querySelector("#save-order-edit").addEventListener("click", async () => {
  if (!editingOrderId) return;
  const lines = [...document.querySelectorAll("[data-edit-qty]")].map((input) => ({
    sku: input.dataset.editQty,
    qty: Number(input.value)
  }));
  if (!lines.length) return toast("Pesanan harus memiliki minimal satu item.");
  if (lines.some((line) => !Number.isInteger(line.qty) || line.qty < 1 || line.qty > 99)) {
    return toast("Jumlah item harus berupa bilangan bulat antara 1 dan 99.");
  }
  const button = document.querySelector("#save-order-edit");
  button.disabled = true;
  try {
    await api(`/v1/orders/${encodeURIComponent(editingOrderId)}`, { method: "PATCH", body: { lines } });
    toast("Perubahan item pesanan berhasil disimpan.");
    closeOrderEditor();
    await loadCustomerOrders();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

document.querySelector("#suggest-products").addEventListener("click", async () => {
  try {
    const { suggestions } = await api("/v1/whatsapp/suggestions", {
      method: "POST", body: { text: document.querySelector("#chat-message").value }
    });
    csLines = suggestions.map(({ product, qty }) => ({ ...product, qty }));
    document.querySelector("#suggestions").innerHTML = csLines.length ? csLines.map((item, index) => `
      <div class="suggestion-row"><div class="product-art">📦</div><div class="product-info"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.sku)} · ${money(item.price)}</small></div>
      <input type="number" min="1" value="${item.qty}" data-suggestion-qty="${index}" aria-label="Jumlah ${escapeHtml(item.name)}"></div>`).join("") : '<div class="empty-state">Belum ada SKU yang cocok. CS dapat memilih produk dari katalog.</div>';
  } catch (error) { toast(error.message); }
});

document.querySelector("#create-cs-order").addEventListener("click", async () => {
  if (!csLines.length) return toast("Tambahkan saran SKU terlebih dahulu.");
  csLines = csLines.map((item, index) => ({ ...item, qty: Math.max(1, Number(document.querySelector(`[data-suggestion-qty="${index}"]`)?.value || item.qty)) }));
  try {
    const order = await api("/v1/orders", {
      method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { channel: "whatsapp", storeId: document.querySelector("#cs-store").value, customerRef: "M-000002", lines: csLines.map(({ sku, qty }) => ({ sku, qty })), paymentMethod: "pay_at_store" }
    });
    const result = document.querySelector("#cs-result");
    result.classList.remove("hidden");
    result.innerHTML = `<strong>Pesanan WhatsApp masuk ke Order Hub</strong><br>${escapeHtml(order.orderId)} · ${escapeHtml(order.status)} · ${money(order.total)}<br>Kode ambil: <b>${escapeHtml(order.pickupCode || "menunggu stok")}</b>`;
    toast("Pesanan terstruktur berhasil dikirim.");
  } catch (error) { toast(error.message); }
});

async function loadPicker() {
  try {
    const { orders } = await api("/v1/stores/MK5/orders?status=PAY_AT_STORE,PAID,PICKING,PARTIAL");
    document.querySelector("#picker-orders").innerHTML = orders.length ? orders.map((order) => `
      <article class="order-card"><div class="order-card-main"><strong>${escapeHtml(order.orderId)}</strong> <span class="status-pill">${escapeHtml(order.status)}</span>
        <small>${escapeHtml(order.channel)} · ${new Date(order.createdAt).toLocaleTimeString("id-ID")}</small>
        <div class="order-card-items">${order.lines.map((line) => order.status === "PARTIAL"
          ? `${escapeHtml(line.name)} × ${line.qty}`
          : `<label><input type="checkbox" data-missing-sku="${escapeHtml(line.sku)}"> ${escapeHtml(line.name)} × ${line.qty}</label>`).join(" · ")}</div></div>
        ${order.status === "PARTIAL"
          ? `<button class="button button-primary" data-ready="${escapeHtml(order.orderId)}">Setujui & siap</button>`
          : `<div><button class="button button-primary" data-ready="${escapeHtml(order.orderId)}">Siap diambil</button><button class="button button-secondary" data-partial="${escapeHtml(order.orderId)}">Ada yang kosong</button></div>`}
      </article>`).join("") : '<div class="empty-state">Tidak ada pesanan menunggu picking.</div>';
  } catch (error) {
    document.querySelector("#picker-orders").innerHTML = `<div class="empty-state">${escapeHtml(error.message)} · gateway API belum tersedia.</div>`;
  }
}
document.querySelector("#picker-orders").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-ready], [data-partial]");
  if (!button) return;
  const partial = button.hasAttribute("data-partial");
  const orderId = button.dataset.ready || button.dataset.partial;
  const missingSkus = partial
    ? [...button.closest(".order-card").querySelectorAll("[data-missing-sku]:checked")].map((input) => input.dataset.missingSku)
    : [];
  if (partial && missingSkus.length === 0) return toast("Pilih barang yang tidak tersedia terlebih dahulu.");
  try {
    const result = await api(`/v1/orders/${encodeURIComponent(orderId)}/ready`, {
      method: "POST", body: partial ? { partial: true, missingSkus } : {}
    });
    toast(result.status === "PARTIAL" ? "Barang kosong dilepas dari stok dan POS." : `Pesanan siap. Kode ambil: ${result.pickupCode}`);
    loadPicker();
  } catch (error) { toast(error.message); }
});

document.querySelector("#scan-pickup").addEventListener("click", async () => {
  const code = document.querySelector("#pickup-code").value.trim();
  if (!code) return toast("Masukkan kode ambil.");
  try {
    const basket = await api(`/v1/pickups/${encodeURIComponent(code)}`);
    currentPosOrder = basket;
    document.querySelector("#pos-basket").innerHTML = basket.items.map((item) => `
      <div class="pos-line"><span><strong>${escapeHtml(item.name)}</strong><br><small>${escapeHtml(item.sku)} × ${item.qty}</small></span><b>${money(item.price * item.qty)}</b></div>`).join("");
    document.querySelector("#pos-total").textContent = money(basket.total);
    document.querySelector("#pay-order").disabled = false;
    document.querySelector("#pos-result").classList.add("hidden");
    toast("Keranjang dimuat otomatis dari adaptor POS.");
  } catch (error) { toast(error.message); }
});

document.querySelector("#pay-order").addEventListener("click", async () => {
  if (!currentPosOrder) return;
  try {
    const sale = await api(`/v1/orders/${encodeURIComponent(currentPosOrder.orderId)}/pay`, { method: "POST", body: {} });
    const result = document.querySelector("#pos-result");
    result.classList.remove("hidden");
    result.innerHTML = `<strong>Struk ${escapeHtml(sale.receiptNo)}</strong><br>Penjualan selesai. Menghitung poin dan kupon…`;
    document.querySelector("#pay-order").disabled = true;
    if (currentPosRewardsTimer) window.clearInterval(currentPosRewardsTimer);
    let attempts = 0;
    currentPosRewardsTimer = window.setInterval(async () => {
      attempts += 1;
      try {
        const status = await api(`/v1/orders/${encodeURIComponent(currentPosOrder.orderId)}/rewards`);
        if (status.status === "COMPLETED" || attempts > 20) {
          window.clearInterval(currentPosRewardsTimer);
          const rewards = status.rewards;
          result.innerHTML = `<strong>Struk ${escapeHtml(sale.receiptNo)} · COMPLETED</strong><br>Total ${money(sale.total)}<br>Poin anggota: <b>${rewards?.points ?? 0}</b> · Kupon: <b>${rewards?.coupons ?? 0}</b>`;
          toast("Pembayaran selesai; sale.completed diterima.");
        }
      } catch (error) { toast(error.message); }
    }, 250);
  } catch (error) { toast(error.message); }
});

document.querySelector("#save-toggles").addEventListener("click", async () => {
  const body = {
    inventory: document.querySelector("#toggle-inventory").checked,
    posMK5: document.querySelector("#toggle-pos").checked,
    outboxRelay: document.querySelector("#toggle-outbox").checked
  };
  try {
    await api("/admin/toggles", { method: "POST", body });
    document.querySelector("#toggle-result").textContent = "Toggle diterapkan.";
    toast("Konfigurasi gangguan diperbarui.");
    loadAdmin();
  } catch (error) { document.querySelector("#toggle-result").textContent = error.message; }
});

async function loadAdmin() {
  try {
    const state = await api("/admin/state");
    document.querySelector("#admin-refresh").innerHTML = '<i></i> LIVE';
    const counts = Object.fromEntries(state.counts.map((item) => [item.status, item.count]));
    const queueCount = state.queues.reduce((sum, item) => sum + item.count, 0);
    const cards = [
      ["Total pesanan", Object.values(counts).reduce((sum, count) => sum + count, 0), "semua status"],
      ["Antrean aktif", queueCount, "pesan menunggu diproses"],
      ["Isi DLQ", state.dlq.length, "perlu replay / investigasi"],
      ["Outbox pending", state.outbox.pending, "event belum direlay"]
    ];
    document.querySelector("#metrics").innerHTML = cards.map(([label, value, note]) => `<div class="metric-card"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-foot">${note}</div></div>`).join("");
    const toggles = Object.fromEntries(state.toggles.map(({ name, enabled }) => [name, Boolean(enabled)]));
    document.querySelector("#toggle-inventory").checked = toggles.inventory;
    document.querySelector("#toggle-pos").checked = toggles["pos-MK5"];
    document.querySelector("#toggle-outbox").checked = toggles["outbox-relay"];
    document.querySelector("#dlq-count").textContent = String(state.dlq.length);
    document.querySelector("#dlq-list").innerHTML = state.dlq.length ? state.dlq.map((message) => `
      <div class="dlq-item"><div><strong>${escapeHtml(message.queue)} · ${escapeHtml(message.eventId)}</strong><small>${Number(message.attempts)} percobaan gagal · ${escapeHtml(message.lastError || "Tidak diketahui")} · ${new Date(message.movedAt).toLocaleTimeString("id-ID")}</small></div>
      <button class="button button-secondary" data-replay="${escapeHtml(message.id)}">Replay</button></div>`).join("") : '<div class="empty-state">Belum ada pesan di DLQ.</div>';
    const pendingMessages = state.pendingMessages || [];
    const queueNames = new Set([...state.queues.map((item) => item.queue), ...Object.keys(state.breakers).map((store) => `order.created.${store}`)]);
    document.querySelector("#queue-status").innerHTML = [...queueNames].sort().map((queue) => {
      const store = queue.split(".").pop();
      const breaker = state.breakers[store];
      const count = state.queues.find((item) => item.queue === queue)?.count || 0;
      const retries = pendingMessages.filter((message) => message.queue === queue).map((message) => {
        const delayMs = Math.max(0, Number(message.nextAttemptAt) - Date.now());
        const delay = delayMs < 1000 ? "segera" : `${(delayMs / 1000).toFixed(1)} dtk`;
        const attemptLabel = Number(message.attempts) > 0
          ? `Retry ke-${Number(message.attempts) + 1}`
          : "Pengiriman awal";
        const error = message.lastError ? ` · ${escapeHtml(message.lastError)}` : "";
        return `<div class="queue-message"><strong>${escapeHtml(message.eventId)}</strong><small>${attemptLabel} dalam ${delay}${error}</small></div>`;
      }).join("");
      return `<div class="queue-group"><div class="queue-row"><span>${escapeHtml(queue)}</span><strong>${count}</strong><span class="breaker ${breaker === "OPEN" ? "open" : ""}">CB ${escapeHtml(breaker || "—")}</span></div>${retries || '<div class="queue-message queue-empty">Tidak ada retry tertunda.</div>'}</div>`;
    }).join("");
  } catch (error) {
    document.querySelector("#admin-refresh").textContent = "GATEWAY TIDAK TERSEDIA";
    document.querySelector("#metrics").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

document.querySelector("#dlq-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-replay]");
  if (!button) return;
  try {
    await api(`/admin/dlq/${encodeURIComponent(button.dataset.replay)}/replay`, { method: "POST", body: {} });
    toast("Pesan dijadwalkan untuk replay.");
    loadAdmin();
  } catch (error) { toast(error.message); }
});

document.querySelector("#load-trace").addEventListener("click", async () => {
  const id = document.querySelector("#trace-order-id").value.trim();
  if (!id) return toast("Masukkan ID pesanan.");
  try {
    const trace = await api(`/admin/orders/${encodeURIComponent(id)}/trace`);
    document.querySelector("#trace-output").innerHTML = `<div class="trace-meta">order_id: ${escapeHtml(trace.orderId)}<br>trace_id: ${escapeHtml(trace.traceId)}</div>
      ${trace.statusHistory.map((step) => `<div class="trace-item">${escapeHtml(step.to)}<small>${escapeHtml(step.reason || "")} · ${new Date(step.at).toLocaleTimeString("id-ID")}</small></div>`).join("")}
      ${trace.traceEvents.map((step) => `<div class="trace-item">${escapeHtml(step.component)} · ${escapeHtml(step.event)}<small>trace: ${escapeHtml(step.traceId)} · ${new Date(step.at).toLocaleTimeString("id-ID")}</small></div>`).join("")}`;
  } catch (error) { document.querySelector("#trace-output").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }
});

if (activePage === "app") {
  loadCatalog();
  loadCustomerOrders();
}
if (activePage === "picking") {
  loadPicker();
  window.setInterval(loadPicker, 1000);
}
if (activePage === "admin") {
  loadAdmin();
  window.setInterval(loadAdmin, 1000);
}
