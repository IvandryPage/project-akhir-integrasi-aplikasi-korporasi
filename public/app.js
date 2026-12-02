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
let lastCustomerRequest = null;
let customerOrderSnapshot = null;
let customerOrderPollFailed = false;
const pickerMissingSelections = new Map();
const money = (value) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const statusNames = {
  PENDING_STOCK: "Menunggu stok",
  CREATED: "Pesanan dibuat",
  PAY_AT_STORE: "Bayar di toko",
  PAID: "Sudah dibayar",
  PICKING: "Sedang disiapkan",
  PARTIAL: "Sebagian barang tidak tersedia",
  READY: "Siap diambil",
  POSTED_TO_POS: "Sudah masuk ke kasir",
  COMPLETED: "Selesai",
  REFUND: "Dana dikembalikan",
  CANCELLED: "Dibatalkan"
};
const friendlyStatus = (status) => statusNames[status] || status;
const friendlyChannel = (channel) => channel === "whatsapp" ? "WhatsApp" : "Aplikasi pelanggan";
const friendlyPayment = (method) => method === "pay_at_store" ? "Bayar di toko" : method;
const traceLabels = {
  "order-hub": "Sistem pesanan",
  "pos-adapter": "Penghubung kasir",
  inventory: "Pengecekan stok",
  "order.accepted": "Pesanan dicatat",
  "order.created.received": "Pesanan diterima kasir",
  "order.posted_to_pos-recorded": "Pesanan masuk ke kasir",
  "order.ready": "Pesanan siap diambil",
  "order.updated": "Pesanan diubah",
  "sale.completed": "Pembayaran selesai",
  "stock.reserved": "Stok disisihkan",
  "stock.released": "Stok dilepas"
};
const reasonLabels = {
  "inventory-unavailable": "Stok belum bisa diperiksa",
  "order-created": "Pesanan dibuat",
  "inventory-reserved": "Stok berhasil disisihkan",
  "picker-started": "Petugas mulai menyiapkan",
  "picker-ready": "Barang siap diambil",
  "picker-partial": "Ada barang yang tidak tersedia",
  "cashier-scanned-pickup": "Kasir mencari kode ambil",
  "customer-cancelled": "Pesanan dibatalkan"
};
const friendlyTraceLabel = (label) => traceLabels[label] || reasonLabels[label] || label;
const friendlyQueue = (queue) => queue.startsWith("order.created.")
  ? `Pesanan ke toko ${queue.slice("order.created.".length)}`
  : queue;
const createTraceparent = () => {
  const randomHex = (length) => [...crypto.getRandomValues(new Uint8Array(length))]
    .map((value) => value.toString(16).padStart(2, "0")).join("");
  return `00-${randomHex(16)}-${randomHex(8)}-01`;
};
const toast = (message) => {
  const element = document.querySelector("#toast");
  element.textContent = message;
  element.classList.add("show");
  window.setTimeout(() => element.classList.remove("show"), 2800);
};

async function api(path, { method = "GET", body, headers = {}, onResponse } = {}) {
  const response = await fetch(new URL(path, apiBase), {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (onResponse) onResponse({ status: response.status, body: payload });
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
      <div class="product-info"><strong>${escapeHtml(product.name)}</strong><small>Kode ${escapeHtml(product.sku)} · ${escapeHtml(product.category)} · tersedia ${product.available}</small></div>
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
      <div class="customer-order-head"><strong>${escapeHtml(order.orderId)}</strong><span class="status-pill">${escapeHtml(friendlyStatus(order.status))}</span></div>
      <div class="customer-order-meta">${escapeHtml(order.storeId)} · ${new Date(order.createdAt).toLocaleString("id-ID")} · ${money(order.total)}</div>
      <div class="customer-order-lines">${lines}</div>
      ${order.unavailableLines?.length ? `<div class="customer-order-notice" role="status" aria-live="polite"><strong>Barang tidak tersedia</strong><p>${order.unavailableLines.map((line) => `${escapeHtml(line.name)} × ${line.qty}`).join(" · ")}</p><small>Jumlah pesanan sudah disesuaikan.</small></div>` : ""}
      <div class="customer-order-actions">
        <button class="button button-secondary" data-order-view>Lihat detail</button>
        ${editable ? '<button class="button button-secondary" data-order-edit>Ubah item</button>' : ""}
        ${cancellable ? '<button class="button button-secondary" data-order-delete>Batalkan</button>' : ""}
      </div>
      <div class="order-details hidden" aria-live="polite"></div>
    </article>`;
  }).join("");
}

async function loadCustomerOrders(isPolling = false) {
  const customerRef = document.querySelector("#customer-ref").value;
  const container = document.querySelector("#customer-orders");
  if (!isPolling) container.innerHTML = '<div class="loading">Memuat pesanan…</div>';
  try {
    const result = await api(`/v1/orders?customerRef=${encodeURIComponent(customerRef)}`);
    const signature = JSON.stringify(result.orders);
    if (isPolling && customerOrderSnapshot?.customerRef === customerRef && customerOrderSnapshot.signature === signature) return;
    const previousUnavailableOrders = customerOrderSnapshot?.customerRef === customerRef
      ? customerOrderSnapshot.unavailableOrderIds
      : new Set();
    renderCustomerOrders(result.orders);
    if (isPolling) {
      const newlyUnavailable = result.orders.filter((order) =>
        order.unavailableLines?.length && !previousUnavailableOrders.has(order.orderId)
      );
      if (newlyUnavailable.length) {
        const unavailableNames = [...new Set(newlyUnavailable.flatMap((order) => order.unavailableLines || []).map((line) => line.name))];
        toast(unavailableNames.length
          ? `Barang tidak tersedia: ${unavailableNames.join(", ")}. Pesanan diperbarui.`
          : "Sebagian barang tidak tersedia. Pesanan diperbarui.");
      }
    }
    customerOrderSnapshot = {
      customerRef,
      signature,
      unavailableOrderIds: new Set(result.orders
        .filter((order) => order.unavailableLines?.length)
        .map((order) => order.orderId))
    };
    customerOrderPollFailed = false;
  } catch (error) {
    if (isPolling) {
      if (!customerOrderPollFailed) toast(`Pembaruan pesanan gagal: ${error.message}`);
      customerOrderPollFailed = true;
    } else {
      container.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }
  }
}

function renderOrderEditor() {
  const container = document.querySelector("#edit-order-lines");
  container.innerHTML = editingOrderLines.map((line) => {
    const product = catalogProducts.find((item) => item.sku === line.sku);
    return `<div class="edit-order-line">
      <div><strong>${escapeHtml(product?.name || line.sku)}</strong><small>Kode barang: ${escapeHtml(line.sku)} · ${money(product?.price ?? 0)}</small></div>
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
    throw new Error("Barang hanya bisa diubah sebelum mulai disiapkan.");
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
    lastCustomerRequest = {
      body: {
        channel: "app",
        storeId: "MK5",
        customerRef: document.querySelector("#customer-ref").value,
        lines,
        paymentMethod: "pay_at_store"
      },
      headers: {
        "Idempotency-Key": crypto.randomUUID(),
        traceparent: createTraceparent()
      }
    };
    await submitCustomerOrder(false);
    cart.clear();
    renderCart();
    await loadCustomerOrders();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

async function submitCustomerOrder(isReplay) {
  if (!lastCustomerRequest) return;
  return api("/v1/orders", {
    method: "POST",
    headers: lastCustomerRequest.headers,
    body: lastCustomerRequest.body,
    onResponse: (result) => {
      const details = {
        method: "POST",
        endpoint: `${apiBase}/v1/orders`,
        headers: lastCustomerRequest.headers,
        request: lastCustomerRequest.body,
        response: { status: result.status, body: result.body }
      };
      const box = document.querySelector("#customer-result");
      box.classList.remove("hidden");
      const order = result.body;
      const succeeded = result.status >= 200 && result.status < 300;
      const outcome = !succeeded ? "Pesanan belum terkirim" : isReplay ? "Pesanan yang sama dikirim ulang" : "Pesanan terkirim";
      const pickup = order.pickupCode
        ? `<br>Kode ambil<br><span class="pickup-code">${escapeHtml(order.pickupCode)}</span>`
        : order.status === "PENDING_STOCK" ? "<br>Kode ambil muncul setelah stok tersedia." : "";
      const status = succeeded ? friendlyStatus(order.status || "Menunggu") : `Gagal (${result.status})`;
      box.innerHTML = `<strong>${outcome} · ${escapeHtml(status)}</strong><br>Nomor pesanan: ${escapeHtml(order.orderId || "belum dibuat")}<br>${succeeded ? `Total: ${money(order.total || 0)}${pickup}<br><button class="button button-secondary" data-repeat-order>Kirim ulang dengan kunci yang sama</button>` : ""}<details><summary>Lihat data kiriman dan jawaban sistem</summary><pre>${escapeHtml(JSON.stringify(details, null, 2))}</pre></details>`;
      if (succeeded && isReplay) toast("Sistem mengenali pesanan yang sama. Tidak ada pesanan baru.");
      else if (succeeded && order.orderId) toast(`Pesanan ${order.orderId} berhasil dibuat.`);
    }
  });
}

document.querySelector("#customer-result").addEventListener("click", async (event) => {
  if (!event.target.closest("[data-repeat-order]")) return;
  try {
    await submitCustomerOrder(true);
  } catch (error) {
    toast(error.message);
  }
});

document.querySelector("#server-address").textContent = window.location.host;
document.querySelectorAll(".page").forEach((page) => page.classList.toggle("active", page.id === `page-${activePage}`));

document.querySelector("#customer-ref").addEventListener("change", () => {
  closeOrderEditor();
  loadCustomerOrders();
});
document.querySelector("#refresh-customer-orders").addEventListener("click", () => loadCustomerOrders());
document.querySelector("#customer-orders").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-order-view], [data-order-edit], [data-order-delete]");
  if (!button) return;
  const orderCard = button.closest(".customer-order");
  const orderId = orderCard.dataset.orderId;
  try {
    if (button.hasAttribute("data-order-view")) {
      const order = await api(`/v1/orders/${encodeURIComponent(orderId)}`);
      orderCard.querySelector(".order-details").innerHTML = `
        <strong>${escapeHtml(friendlyChannel(order.channel))} · ${escapeHtml(friendlyPayment(order.paymentMethod))}</strong><br>
        Anggota: ${escapeHtml(order.customerRef || "—")} · Kode ambil: ${escapeHtml(order.pickupCode || "belum tersedia")}<br>
        ${order.lines.map((line) => `${escapeHtml(line.name)} (kode ${escapeHtml(line.sku)}) × ${line.qty} · ${money(line.price)}`).join("<br>")}`;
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

function renderCsOrderLines() {
  const container = document.querySelector("#cs-order-lines");
  container.innerHTML = csLines.length ? csLines.map((item, index) => `
    <div class="cs-order-line">
      <div><strong>${escapeHtml(item.name)}</strong><small>${money(item.price)} per barang</small></div>
      <div class="cs-line-controls">
        <input type="number" min="1" max="99" value="${item.qty}" data-cs-qty="${index}" aria-label="Jumlah ${escapeHtml(item.name)}">
        <button class="button button-secondary" data-cs-remove="${index}">Hapus</button>
      </div>
    </div>`).join("") : '<div class="empty-state">Belum ada barang. Pilih barang lalu tekan “Tambah barang”.</div>';
  const count = csLines.reduce((sum, item) => sum + item.qty, 0);
  const total = csLines.reduce((sum, item) => sum + item.qty * item.price, 0);
  document.querySelector("#cs-order-count").textContent = String(count);
  document.querySelector("#cs-order-total").textContent = money(total);
}

async function loadCsCatalog() {
  try {
    const storeId = document.querySelector("#cs-store").value;
    const { products } = await api(`/v1/products?store=${encodeURIComponent(storeId)}`);
    catalogProducts = products;
    document.querySelector("#cs-product").innerHTML = products
      .map((product) => `<option value="${escapeHtml(product.sku)}">${escapeHtml(product.name)} · ${money(product.price)}</option>`)
      .join("");
  } catch (error) { toast(error.message); }
}

document.querySelector("#cs-store").addEventListener("change", loadCsCatalog);
document.querySelector("#add-cs-line").addEventListener("click", () => {
  const product = catalogProducts.find((item) => item.sku === document.querySelector("#cs-product").value);
  const quantity = Number(document.querySelector("#cs-quantity").value);
  if (!product) return toast("Pilih barang terlebih dahulu.");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return toast("Masukkan jumlah dari 1 sampai 99.");
  const existing = csLines.find((item) => item.sku === product.sku);
  if (existing) {
    if (existing.qty + quantity > 99) return toast("Jumlah satu barang paling banyak 99.");
    existing.qty += quantity;
  } else {
    csLines.push({ ...product, qty: quantity });
  }
  document.querySelector("#cs-quantity").value = "1";
  renderCsOrderLines();
});

document.querySelector("#cs-order-lines").addEventListener("click", (event) => {
  const button = event.target.closest("[data-cs-remove]");
  if (!button) return;
  csLines.splice(Number(button.dataset.csRemove), 1);
  renderCsOrderLines();
});
document.querySelector("#cs-order-lines").addEventListener("change", (event) => {
  const input = event.target.closest("[data-cs-qty]");
  if (!input) return;
  const quantity = Number(input.value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    input.value = String(csLines[Number(input.dataset.csQty)].qty);
    return toast("Masukkan jumlah dari 1 sampai 99.");
  }
  csLines[Number(input.dataset.csQty)].qty = quantity;
  renderCsOrderLines();
});

document.querySelector("#create-cs-order").addEventListener("click", async () => {
  if (!csLines.length) return toast("Tambahkan setidaknya satu barang.");
  const button = document.querySelector("#create-cs-order");
  button.disabled = true;
  const body = {
    channel: "whatsapp",
    storeId: document.querySelector("#cs-store").value,
    customerRef: "M-000002",
    lines: csLines.map(({ sku, qty }) => ({ sku, qty })),
    paymentMethod: "pay_at_store"
  };
  const headers = { "Idempotency-Key": crypto.randomUUID(), traceparent: createTraceparent() };
  try {
    await api("/v1/orders", {
      method: "POST",
      headers,
      body,
      onResponse: (result) => {
        const details = {
          method: "POST",
          endpoint: `${apiBase}/v1/orders`,
          headers,
          request: body,
          response: { status: result.status, body: result.body }
        };
        const box = document.querySelector("#cs-result");
        box.classList.remove("hidden");
        const succeeded = result.status >= 200 && result.status < 300;
        const status = succeeded ? friendlyStatus(result.body.status || "Menunggu") : `Gagal (${result.status})`;
        box.innerHTML = `<strong>${succeeded ? "Pesanan terkirim" : "Pesanan belum terkirim"} · ${escapeHtml(status)}</strong><br>Nomor pesanan: ${escapeHtml(result.body.orderId || "belum dibuat")}<br>${succeeded ? `Total: ${money(result.body.total || 0)}` : ""}<details><summary>Lihat data kiriman dan jawaban sistem</summary><pre>${escapeHtml(JSON.stringify(details, null, 2))}</pre></details>`;
        if (succeeded && result.body.orderId) toast(`Pesanan ${result.body.orderId} masuk ke sistem.`);
      }
    });
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});

async function loadPicker() {
  try {
    const { orders: storeOrders } = await api("/v1/stores/MK5/orders?status=PAY_AT_STORE,PAID,PICKING,PARTIAL,READY");
    const orders = storeOrders.filter((order) => order.status !== "READY");
    const readyOrders = storeOrders.filter((order) => order.status === "READY");
    const ordersById = new Map(orders.map((order) => [order.orderId, order]));
    for (const [orderId, selectedSkus] of pickerMissingSelections) {
      const order = ordersById.get(orderId);
      if (!order || order.status === "PARTIAL") {
        pickerMissingSelections.delete(orderId);
        continue;
      }
      const availableSkus = new Set(order.lines.map((line) => line.sku));
      const retainedSkus = new Set([...selectedSkus].filter((sku) => availableSkus.has(sku)));
      if (retainedSkus.size) pickerMissingSelections.set(orderId, retainedSkus);
      else pickerMissingSelections.delete(orderId);
    }
    const pickerOrders = document.querySelector("#picker-orders");
    pickerOrders.innerHTML = orders.length ? orders.map((order) => `
      <article class="order-card" data-order-id="${escapeHtml(order.orderId)}"><div class="order-card-main"><strong>${escapeHtml(order.orderId)}</strong> <span class="status-pill">${escapeHtml(friendlyStatus(order.status))}</span>
        <small>${escapeHtml(friendlyChannel(order.channel))} · ${new Date(order.createdAt).toLocaleTimeString("id-ID")}</small>
        <div class="order-card-items">${order.lines.map((line) => order.status === "PARTIAL"
          ? `${escapeHtml(line.name)} × ${line.qty}`
          : `<label><input type="checkbox" data-missing-sku="${escapeHtml(line.sku)}"> ${escapeHtml(line.name)} × ${line.qty}</label>`).join(" · ")}</div></div>
        ${order.status === "PARTIAL"
          ? `<button class="button button-primary" data-ready="${escapeHtml(order.orderId)}">Setujui & siap</button>`
          : `<div><button class="button button-primary" data-ready="${escapeHtml(order.orderId)}">Siap diambil</button><button class="button button-secondary" data-partial="${escapeHtml(order.orderId)}">Ada yang kosong</button></div>`}
      </article>`).join("") : '<div class="empty-state">Tidak ada pesanan menunggu picking.</div>';
    pickerOrders.querySelectorAll(".order-card[data-order-id]").forEach((card) => {
      const selectedSkus = pickerMissingSelections.get(card.dataset.orderId);
      card.querySelectorAll("[data-missing-sku]").forEach((checkbox) => {
        checkbox.checked = Boolean(selectedSkus && selectedSkus.has(checkbox.dataset.missingSku));
      });
    });
    document.querySelector("#picker-ready-count").textContent = `${readyOrders.length} pesanan`;
    document.querySelector("#picker-ready-orders").innerHTML = readyOrders.length ? readyOrders.map((order) => `
      <article class="order-card"><div class="order-card-main"><strong>${escapeHtml(order.orderId)}</strong> <span class="status-pill">${escapeHtml(friendlyStatus(order.status))}</span>
        <small>${escapeHtml(friendlyChannel(order.channel))} · ${new Date(order.createdAt).toLocaleTimeString("id-ID")}</small>
        <div class="order-card-items">${order.lines.map((line) => `${escapeHtml(line.name)} × ${line.qty}`).join(" · ")}</div></div>
        <div class="picker-ready-code"><small>Kode ambil</small><strong class="pickup-code">${escapeHtml(order.pickupCode || "Belum tersedia")}</strong></div>
      </article>`).join("") : '<div class="empty-state">Belum ada pesanan siap diambil.</div>';
  } catch (error) {
    document.querySelector("#picker-orders").innerHTML = `<div class="empty-state">${escapeHtml(error.message)} · Sistem pesanan belum bisa dihubungi.</div>`;
    document.querySelector("#picker-ready-orders").innerHTML = `<div class="empty-state">${escapeHtml(error.message)} · Sistem pesanan belum bisa dihubungi.</div>`;
  }
}
const pickerOrders = document.querySelector("#picker-orders");
pickerOrders.addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-missing-sku]");
  if (!checkbox) return;
  const orderId = checkbox.closest("[data-order-id]").dataset.orderId;
  const selectedSkus = pickerMissingSelections.get(orderId) || new Set();
  if (checkbox.checked) selectedSkus.add(checkbox.dataset.missingSku);
  else selectedSkus.delete(checkbox.dataset.missingSku);
  if (selectedSkus.size) pickerMissingSelections.set(orderId, selectedSkus);
  else pickerMissingSelections.delete(orderId);
});
pickerOrders.addEventListener("click", async (event) => {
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
    pickerMissingSelections.delete(orderId);
    toast(result.status === "PARTIAL" ? "Barang yang tidak tersedia sudah dilepas dari pesanan." : `Pesanan siap. Kode ambil: ${result.pickupCode}`);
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
    toast("Barang pesanan sudah dimuat otomatis.");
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
          result.innerHTML = `<strong>Struk ${escapeHtml(sale.receiptNo)} · Selesai</strong><br>Total ${money(sale.total)}<br>Poin anggota: <b>${rewards?.points ?? 0}</b> · Kupon: <b>${rewards?.coupons ?? 0}</b>`;
          toast("Pembayaran selesai.");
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
      ["Pesan menunggu", queueCount, "sedang menunggu dikirim"],
      ["Pesan gagal", state.dlq.length, "perlu dicoba lagi"],
      ["Belum terkirim", state.outbox.pending, "menunggu pengiriman"]
    ];
    document.querySelector("#metrics").innerHTML = cards.map(([label, value, note]) => `<div class="metric-card"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-foot">${note}</div></div>`).join("");
    const toggles = Object.fromEntries(state.toggles.map(({ name, enabled }) => [name, Boolean(enabled)]));
    document.querySelector("#toggle-inventory").checked = toggles.inventory;
    document.querySelector("#toggle-pos").checked = toggles["pos-MK5"];
    document.querySelector("#toggle-outbox").checked = toggles["outbox-relay"];
    document.querySelector("#dlq-count").textContent = String(state.dlq.length);
    document.querySelector("#dlq-list").innerHTML = state.dlq.length ? state.dlq.map((message) => `
      <div class="dlq-item"><div><strong>${escapeHtml(friendlyQueue(message.queue))}</strong><small>ID pesan: ${escapeHtml(message.eventId)} · ${Number(message.attempts)} kali gagal · ${escapeHtml(message.lastError || "Penyebab tidak diketahui")} · ${new Date(message.movedAt).toLocaleTimeString("id-ID")}</small></div>
      <button class="button button-secondary" data-replay="${escapeHtml(message.id)}">Coba kirim lagi</button></div>`).join("") : '<div class="empty-state">Belum ada pesan gagal.</div>';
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
          ? `Percobaan ke-${Number(message.attempts) + 1}`
          : "Pengiriman pertama";
        const error = message.lastError ? ` · ${escapeHtml(message.lastError)}` : "";
        return `<div class="queue-message"><strong>ID pesan: ${escapeHtml(message.eventId)}</strong><small>${attemptLabel} dalam ${delay}${error}</small></div>`;
      }).join("");
      const breakerName = breaker === "OPEN" ? "Jeda" : breaker === "HALF_OPEN" ? "Uji sambungan" : "Normal";
      const queueLabel = friendlyQueue(queue);
      return `<div class="queue-group"><div class="queue-row"><span>${escapeHtml(queueLabel)}</span><strong>${count}</strong><span class="breaker ${breaker === "OPEN" ? "open" : ""}">Sambungan: ${breakerName}</span></div>${retries || '<div class="queue-message queue-empty">Tidak ada pesan menunggu.</div>'}</div>`;
    }).join("");
  } catch (error) {
    document.querySelector("#admin-refresh").textContent = "SAMBUNGAN TERPUTUS";
    document.querySelector("#metrics").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

document.querySelector("#dlq-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-replay]");
  if (!button) return;
  try {
    await api(`/admin/dlq/${encodeURIComponent(button.dataset.replay)}/replay`, { method: "POST", body: {} });
    toast("Pesan akan dikirim ulang.");
    loadAdmin();
  } catch (error) { toast(error.message); }
});

document.querySelector("#load-trace").addEventListener("click", async () => {
  const id = document.querySelector("#trace-order-id").value.trim();
  if (!id) return toast("Masukkan nomor pesanan.");
  try {
    const trace = await api(`/admin/orders/${encodeURIComponent(id)}/trace`);
    document.querySelector("#trace-output").innerHTML = `<div class="trace-meta">Nomor pesanan: ${escapeHtml(trace.orderId)}<br>Nomor pelacakan: ${escapeHtml(trace.traceId)}</div>
      ${trace.statusHistory.map((step) => `<div class="trace-item">${escapeHtml(friendlyStatus(step.to))}<small>${escapeHtml(friendlyTraceLabel(step.reason || ""))} · ${new Date(step.at).toLocaleTimeString("id-ID")}</small></div>`).join("")}
      ${trace.traceEvents.map((step) => `<div class="trace-item">${escapeHtml(friendlyTraceLabel(step.component))} · ${escapeHtml(friendlyTraceLabel(step.event))}<small>Nomor pelacakan: ${escapeHtml(step.traceId)} · ${new Date(step.at).toLocaleTimeString("id-ID")}</small></div>`).join("")}`;
  } catch (error) { document.querySelector("#trace-output").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }
});

if (activePage === "app") {
  loadCatalog();
  loadCustomerOrders();
  window.setInterval(() => loadCustomerOrders(true), 5000);
}
if (activePage === "cs") {
  loadCsCatalog();
  renderCsOrderLines();
}
if (activePage === "picking") {
  loadPicker();
  window.setInterval(loadPicker, 1000);
}
if (activePage === "admin") {
  loadAdmin();
  window.setInterval(loadAdmin, 1000);
}
