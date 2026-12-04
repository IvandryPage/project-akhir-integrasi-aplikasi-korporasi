const portal = document.body.dataset.appView;
const pageByPortal = { customer: "app", cs: "cs", picker: "picking", pos: "pos", admin: "admin" };
const activePage = pageByPortal[portal];
const apiBase = document.body.dataset.apiBase;
const demoPortalUrls = JSON.parse(decodeURIComponent(document.body.dataset.demoUrls || "%7B%7D"));
let cart = new Map();
let csLines = [];
let csSuggestedLines = [];
let catalogProducts = [];
let editingOrderId = null;
let editingOrderLines = [];
let currentPosOrder = null;
let currentPosRewardsTimer = null;
let offlinePaymentFlushRunning = false;
let lastCustomerRequest = null;
let customerOrderSnapshot = null;
let customerOrderPollFailed = false;
let customerTab = "home";
const consentStorageKey = "order-to-pos-demo-consent";
const consentPreferences = { marketing: false, analytics: false, sweepstakes: false, location: false };
const pickerMissingSelections = new Map();
let toggleEditVersion = 0;
let toggleFormDirty = false;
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

const roadmapPhases = [
  {
    id: 1,
    title: "Foundation",
    period: "Bulan 0–3",
    goal: "Bangun jalur pesanan pertama yang tahan gangguan dan menghubungkan kanal ke POS gerai pilot.",
    available: [
      "Pesanan pelanggan dan formulir CS memakai model pesanan yang sama.",
      "Order Hub, outbox, antrean, retry, circuit breaker, DLQ, dan replay untuk demonstrasi gangguan.",
      "Adaptor POS memuat keranjang dari kode ambil; pembayaran demo tercatat dan dapat dilaporkan."
    ],
    roadmap: [
      "Shadow-run dan rekonsiliasi nyata dengan POS lama selama 14 hari belum berjalan.",
      "SSO, API Gateway produksi, alert operasional, dan validasi kesiapan gerai belum diterapkan."
    ],
    steps: [
      "Buat pesanan lewat Pelanggan atau formulir CS, lalu pilih gerai MK5.",
      "Di Petugas toko, tandai pesanan siap. Di Kasir, cari kode ambil dan selesaikan pembayaran.",
      "Di Admin, periksa jejak pesanan dan laporan penjualan harian."
    ],
    portals: ["customer", "cs", "picker", "pos", "admin"]
  },
  {
    id: 2,
    title: "Data Layer",
    period: "Bulan 3–9",
    goal: "Perkuat kualitas data, persetujuan pelanggan, ketersediaan stok, dan operasi saat gerai terputus.",
    available: [
      "Stok diperiksa dan direservasi saat pesanan dibuat; pembatalan atau penjualan memperbarui reservasi.",
      "Pelanggan dapat mengubah preferensi demo dan mengajukan permintaan akses, koreksi, atau penghapusan data.",
      "Gangguan stok dapat dicoba dengan toggle Admin; pesanan tertahan dan diproses kembali saat layanan pulih."
    ],
    roadmap: [
      "Medallion warehouse, dbt, skor kualitas data, serta MDM produk/member belum tersedia.",
      "WhatsApp Business Platform, store edge offline 24 jam, dan consent end-to-end belum terintegrasi."
    ],
    steps: [
      "Di Pelanggan → Akun, ubah persetujuan demo dan lihat riwayat lokal di browser.",
      "Untuk mencoba pemulihan: matikan Pengecekan stok di Admin, buat pesanan, lalu aktifkan kembali.",
      "Amati status pesanan dan antrean Admin setelah stok pulih; kembalikan toggle ke kondisi aktif."
    ],
    portals: ["customer", "admin"]
  },
  {
    id: 3,
    title: "Core Migration",
    period: "Bulan 9–18",
    goal: "Pindahkan alur inti secara bertahap ke platform bersama dan perluas layanan lintas gerai.",
    available: [
      "Alur pesanan mendukung gerai demo MK1 dan MK5 dari kanal pelanggan maupun CS.",
      "Loyalti demo memberi poin dan kupon setelah transaksi kasir selesai.",
      "Laporan penjualan merangkum transaksi yang tercatat pada POS demo."
    ],
    roadmap: [
      "Migrasi 10 gerai, harga dan promosi terpadu, serta tutup buku otomatis belum diterapkan.",
      "Marketplace dan penghentian alur file lama masih merupakan target roadmap."
    ],
    steps: [
      "Buat satu pesanan untuk MK1 dan satu untuk MK5, dari Pelanggan atau CS.",
      "Siapkan dan bayarkan pesanan di portal toko yang sesuai; periksa poin dan kupon anggota.",
      "Bandingkan pesanan dan transaksi pada laporan harian Admin."
    ],
    portals: ["customer", "cs", "picker", "pos", "admin"]
  },
  {
    id: 4,
    title: "Optimization",
    period: "Bulan 18–36",
    goal: "Optimalkan operasi dan tata kelola data setelah migrasi inti stabil.",
    available: [
      "Admin menampilkan metrik pesanan, status antrean, pesan gagal, replay DLQ, dan jejak per pesanan.",
      "Laporan penjualan harian serta permintaan privasi dapat diperiksa dari portal Admin."
    ],
    roadmap: [
      "FinOps, katalog data, prakiraan permintaan ML, dan target kualitas data belum tersedia.",
      "DR drill dengan target RTO/RPO, audit keamanan/PDP, dan penonaktifan modul lama belum dijalankan."
    ],
    steps: [
      "Buka Admin untuk melihat metrik, antrean, serta pesan gagal.",
      "Masukkan nomor pesanan ke Riwayat satu pesanan untuk melihat perjalanan antar modul.",
      "Tampilkan laporan penjualan dan diskusikan target optimasi roadmap yang masih perlu dibangun."
    ],
    portals: ["admin"]
  }
];
const demoPortalLabels = {
  customer: "Pelanggan",
  cs: "CS",
  picker: "Petugas toko",
  pos: "Kasir",
  admin: "Admin"
};
let activePhaseId = 1;
let phaseChangePending = false;
const portalHealth = Object.fromEntries(Object.keys(demoPortalLabels).map((name) => [name, "checking"]));

function renderPhasePortalStatus(phase) {
  const portalCards = Object.keys(demoPortalLabels).map((name) => {
    const required = phase.portals.includes(name);
    const url = demoPortalUrls[name];
    const health = portalHealth[name];
    const healthLabel = health === "up" ? "UP" : health === "down" ? "DOWN" : "MEMERIKSA";
    const openLink = required && url
      ? `<a class="button button-secondary roadmap-portal-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Buka ${escapeHtml(demoPortalLabels[name])}</a>`
      : '<span class="phase-portal-unused">Tidak perlu dibuka</span>';
    return `<article class="phase-portal-card${required ? " required" : ""}">
      <div class="phase-portal-card-heading"><strong>${escapeHtml(demoPortalLabels[name])}</strong><span class="phase-health phase-health-${health}">${healthLabel}</span></div>
      <small>${required ? "Dibutuhkan pada fase ini" : "Di luar kebutuhan fase ini"}</small>${openLink}
    </article>`;
  }).join("");
  document.querySelector("#phase-portal-status").innerHTML = portalCards;
}

function renderRoadmapPhase(phaseId) {
  const phase = roadmapPhases.find((item) => item.id === phaseId);
  if (!phase) return;
  activePhaseId = phase.id;
  document.querySelectorAll("[data-roadmap-phase]").forEach((tab) => {
    const selected = Number(tab.dataset.roadmapPhase) === phase.id;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.disabled = phaseChangePending;
  });
  document.querySelector("#active-phase-badge").textContent = `FASE ${phase.id} AKTIF`;
  renderPhasePortalStatus(phase);
  const tabs = document.querySelector("#roadmap-phase-content");
  tabs.setAttribute("aria-labelledby", `roadmap-phase-tab-${phase.id}`);
  tabs.innerHTML = `
    <div class="roadmap-phase-heading">
      <div><span>FASE ${phase.id} · ${escapeHtml(phase.period)}</span><h3>${escapeHtml(phase.title)}</h3><p>${escapeHtml(phase.goal)}</p></div>
      <span class="roadmap-phase-number">0${phase.id}</span>
    </div>
    <div class="roadmap-phase-columns">
      <section class="roadmap-phase-list"><h4>Sudah bisa dicoba di prototype</h4><ul>${phase.available.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>
      <section class="roadmap-phase-list roadmap-phase-future"><h4>Target roadmap · belum aktif</h4><ul>${phase.roadmap.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>
    </div>
    <div class="roadmap-demo-steps"><h4>Urutan demonstrasi</h4><ol>${phase.steps.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol></div>`;
}

async function activateRoadmapPhase(phaseId) {
  if (phaseChangePending || !roadmapPhases.some((phase) => phase.id === phaseId)) return;
  phaseChangePending = true;
  renderRoadmapPhase(activePhaseId);
  try {
    const result = await api("/admin/phase", { method: "POST", body: { phase: phaseId } });
    renderRoadmapPhase(result.activePhase);
    toast(`Fase ${result.activePhase} diaktifkan.`);
  } catch (error) {
    renderRoadmapPhase(activePhaseId);
    toast(`Fase tidak dapat diubah: ${error.message}`);
  } finally {
    phaseChangePending = false;
    renderRoadmapPhase(activePhaseId);
  }
}

document.querySelectorAll("[data-roadmap-phase]").forEach((button) => {
  button.addEventListener("click", () => activateRoadmapPhase(Number(button.dataset.roadmapPhase)));
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const nextPhase = ((Number(button.dataset.roadmapPhase) - 1 + direction + roadmapPhases.length) % roadmapPhases.length) + 1;
    const nextTab = document.querySelector(`[data-roadmap-phase="${nextPhase}"]`);
    nextTab.focus();
    activateRoadmapPhase(nextPhase);
  });
});
if (activePage === "admin") renderRoadmapPhase(1);

document.querySelectorAll("[data-admin-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    const tabName = button.dataset.adminTab;
    document.querySelectorAll("[data-admin-tab]").forEach((tab) => {
      const active = tab.dataset.adminTab === tabName;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll("[data-admin-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.adminPanel !== tabName;
    });
  });

  document.querySelectorAll("[data-open-system]").forEach((button) => {
    button.addEventListener("click", () => {
      window.open(`${document.body.dataset.apiBase}${button.dataset.openSystem}`, "_blank", "noopener,noreferrer");
    });
  });
});

async function refreshPortalHealth() {
  await Promise.all(Object.entries(demoPortalUrls).map(async ([name, url]) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(new URL("/health", url), {
        cache: "no-store",
        signal: controller.signal
      });
      const result = response.ok ? await response.json() : null;
      portalHealth[name] = result?.status === "ok" && result.portal === name ? "up" : "down";
    } catch {
      portalHealth[name] = "down";
    } finally {
      window.clearTimeout(timeout);
    }
  }));
  if (activePage === "admin") {
    const upCount = Object.values(portalHealth).filter((status) => status === "up").length;
    document.querySelector("#portal-health-summary").textContent = `${upCount}/${Object.keys(portalHealth).length} WEB UP`;
    const phase = roadmapPhases.find((item) => item.id === activePhaseId);
    if (phase) renderPhasePortalStatus(phase);
  }
}

function renderCatalog(products) {
  const search = document.querySelector("#catalog-search").value.trim().toLocaleLowerCase("id");
  const category = document.querySelector("#catalog-category").value;
  const visibleProducts = products.filter((product) =>
    (!category || product.category === category) &&
    (!search || `${product.name} ${product.sku} ${product.category}`.toLocaleLowerCase("id").includes(search))
  );
  document.querySelector("#product-count").textContent = `${visibleProducts.length} produk`;
  const icons = ["🛒", "🌾", "🧴", "📦", "🥫"];
  document.querySelector("#catalog").innerHTML = visibleProducts.length ? visibleProducts.map((product, index) => {
    const qty = cart.get(product.sku)?.qty || 0;
    return `<article class="product-row">
      <div class="product-art">${icons[index % icons.length]}</div>
      <div class="product-info"><strong>${escapeHtml(product.name)}</strong><small>Kode ${escapeHtml(product.sku)} · ${escapeHtml(product.category)} · tersedia ${product.available}</small></div>
      <span class="product-price">${money(product.price)}</span>
      <div class="quantity-control"><button data-cart="remove" data-sku="${product.sku}" aria-label="Kurangi">−</button><span>${qty}</span><button data-cart="add" data-sku="${product.sku}" aria-label="Tambah" ${product.available < 1 ? "disabled" : ""}>+</button></div>
    </article>`;
  }).join("") : '<div class="empty-state">Tidak ada barang yang sesuai pencarian.</div>';
  renderCart();
}

async function loadCatalog() {
  try {
    const storeId = document.querySelector("#customer-store").value;
    const result = await api(`/v1/products?store=${encodeURIComponent(storeId)}`);
    catalogProducts = result.products;
    const categorySelect = document.querySelector("#catalog-category");
    const categories = [...new Set(result.products.map((product) => product.category))].sort();
    categorySelect.innerHTML = '<option value="">Semua kategori</option>' +
      categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
    renderCatalog(result.products);
  } catch (error) { toast(error.message); }
}

document.querySelector("#catalog-search").addEventListener("input", () => renderCatalog(catalogProducts));
document.querySelector("#catalog-category").addEventListener("change", () => renderCatalog(catalogProducts));
document.querySelector("#customer-store").addEventListener("change", () => {
  updateCustomerStoreLabels();
  loadCatalog();
});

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
        ${order.status === "PARTIAL" ? `<button class="button button-secondary" data-partial-decision="continue">Lanjutkan pesanan</button><button class="button button-secondary" data-partial-decision="refund">Batalkan & minta pengembalian</button>` : ""}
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
  const cartMarkup = entries.length ? entries.map((item) => `
    <div class="cart-line"><div><strong>${escapeHtml(item.name)}</strong><small>${money(item.price)} / item</small></div>
    <div class="cart-qty"><button data-cart="remove" data-sku="${escapeHtml(item.sku)}" aria-label="Kurangi ${escapeHtml(item.name)}">−</button><span>${item.qty}</span><button data-cart="add" data-sku="${escapeHtml(item.sku)}" aria-label="Tambah ${escapeHtml(item.name)}">+</button></div></div>`).join("") : '<div class="empty-state">Pilih produk untuk memulai.</div>';
  document.querySelector("#cart-items").innerHTML = cartMarkup;
  document.querySelector("#customer-flow-cart-items").innerHTML = entries.length ? entries.map((item) => `
    <article class="flow-cart-line"><div class="product-art">🛒</div><div class="flow-cart-product"><strong>${escapeHtml(item.name)}</strong><small>${money(item.price)} / item</small><span>${money(item.price * item.qty)}</span></div>
    <div class="cart-qty"><button data-cart="remove" data-sku="${escapeHtml(item.sku)}" aria-label="Kurangi ${escapeHtml(item.name)}">−</button><span>${item.qty}</span><button data-cart="add" data-sku="${escapeHtml(item.sku)}" aria-label="Tambah ${escapeHtml(item.name)}">+</button></div></article>`).join("") : '<div class="empty-state">Keranjang masih kosong. Pilih produk untuk melanjutkan.</div>';
  document.querySelector("#mobile-cart-count").textContent = `${count} item`;
  document.querySelector("#mobile-cart-total").textContent = money(total);
  document.querySelector("#customer-mobile-cart").classList.toggle("has-items", count > 0);
  document.querySelector("#flow-subtotal").textContent = money(total);
  document.querySelector("#flow-total").textContent = money(total);
  document.querySelector("#checkout-total").textContent = money(total);
  document.querySelector("#flow-points").textContent = `+${Math.floor(total / 10_000)} poin`;
  document.querySelector("#flow-coupons").textContent = `${Math.floor(total / 30_000)} kupon`;
}

async function changeCart(button) {
  const sku = button.dataset.sku;
  const current = cart.get(sku);
  if (button.dataset.cart === "remove") {
    if (!current) return;
    if (current.qty === 1) cart.delete(sku);
    else cart.set(sku, { ...current, qty: current.qty - 1 });
    renderCatalog(catalogProducts);
    return;
  }
  try {
    const result = await api(`/v1/products?store=${encodeURIComponent(document.querySelector("#customer-store").value)}`);
    const product = result.products.find((item) => item.sku === sku);
    if (!product) return toast("Produk tidak tersedia di gerai ini.");
    if ((current?.qty || 0) >= product.available) return toast("Jumlah melebihi stok tersedia.");
    cart.set(sku, { ...product, qty: (current?.qty || 0) + 1 });
    catalogProducts = result.products;
    renderCatalog(result.products);
  } catch (error) { toast(error.message); }
}

function updateCustomerStoreLabels() {
  const store = document.querySelector("#customer-store");
  const storeName = store.selectedOptions[0]?.textContent || `Gerai ${store.value}`;
  document.querySelector("#customer-flow-store").textContent = `Gerai ${store.value}`;
  document.querySelector("#checkout-store-name").textContent = `${storeName} · tanpa ongkir`;
}

document.querySelector("#page-app").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-cart]");
  if (!button) return;
  if (button.disabled) return;
  await changeCart(button);
});

function openCustomerFlow() {
  document.querySelector("#customer-flow").classList.remove("hidden");
  document.body.classList.add("customer-flow-open");
  showCustomerCheckout(false);
  updateCustomerStoreLabels();
}

function closeCustomerFlow() {
  document.querySelector("#customer-flow").classList.add("hidden");
  document.body.classList.remove("customer-flow-open");
}

function showCustomerCheckout(showCheckout) {
  document.querySelector("#customer-cart-stage").classList.toggle("hidden", showCheckout);
  document.querySelector("#customer-checkout-stage").classList.toggle("hidden", !showCheckout);
  document.querySelector("#customer-flow-title").textContent = showCheckout ? "Checkout" : "Keranjang";
  document.querySelector("#customer-flow-step").textContent = showCheckout ? "2 dari 2" : "1 dari 2";
  document.querySelector("#close-customer-flow").setAttribute("aria-label", showCheckout ? "Kembali ke keranjang" : "Tutup keranjang");
  document.querySelector("#checkout-member-preview").textContent = document.querySelector("#customer-ref").value;
}

document.querySelectorAll("[data-open-customer-flow]").forEach((button) => button.addEventListener("click", openCustomerFlow));
document.querySelector("#close-customer-flow").addEventListener("click", () => {
  if (!document.querySelector("#customer-checkout-stage").classList.contains("hidden")) showCustomerCheckout(false);
  else closeCustomerFlow();
});
document.querySelector("#customer-flow").addEventListener("click", (event) => {
  if (event.target.id === "customer-flow") closeCustomerFlow();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !document.querySelector("#customer-flow").classList.contains("hidden")) closeCustomerFlow();
});
document.querySelector("#continue-to-checkout").addEventListener("click", () => {
  if (!cart.size) return toast("Keranjang masih kosong.");
  showCustomerCheckout(true);
});
document.querySelectorAll("[data-customer-tab]").forEach((button) => button.addEventListener("click", () => {
  customerTab = button.dataset.customerTab;
  renderCustomerTab();
  if (customerTab === "categories") {
    document.querySelector("#catalog-category").focus();
    document.querySelector(".catalog-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}));

function renderCustomerTab() {
  const mobile = window.matchMedia("(max-width: 760px)").matches;
  const visibleSection = customerTab === "orders" ? "orders" : customerTab === "account" ? "account" : "browse";
  document.querySelectorAll("[data-customer-section]").forEach((section) => {
    section.classList.toggle("customer-section-hidden", mobile && section.dataset.customerSection !== visibleSection);
  });
  document.querySelector("#customer-mobile-cart").classList.toggle(
    "customer-cart-hidden",
    mobile && visibleSection !== "browse"
  );
  document.querySelectorAll("[data-customer-tab]").forEach((button) => {
    const selected = button.dataset.customerTab === customerTab;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-selected", String(selected));
  });
  document.querySelector("#catalog-heading").textContent = customerTab === "categories" ? "Jelajahi kategori" : "Produk populer";
}

const consentPurposeLabels = {
  marketing: "Promo & pemasaran",
  analytics: "Analitik belanja",
  sweepstakes: "Undian",
  location: "Lokasi"
};

function renderConsentHistory(history) {
  const container = document.querySelector("#consent-history");
  container.innerHTML = history.length ? history.map((entry) => `
    <div class="consent-history-row"><strong>${escapeHtml(consentPurposeLabels[entry.purpose] || entry.purpose)}</strong>
      <span>${entry.granted ? "Diizinkan" : "Dicabut"}</span><small>${new Date(entry.at).toLocaleString("id-ID")}</small></div>`).join("") : '<div class="empty-state">Belum ada perubahan persetujuan.</div>';
}

function loadConsentPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(consentStorageKey) || "null");
    const preferences = stored?.preferences;
    if (preferences && Object.keys(consentPreferences).every((key) => typeof preferences[key] === "boolean")) {
      Object.assign(consentPreferences, preferences);
    }
    const history = Array.isArray(stored?.history) ? stored.history : [];
    document.querySelectorAll("[data-consent]").forEach((input) => {
      input.checked = consentPreferences[input.dataset.consent];
    });
    renderConsentHistory(history);
  } catch (error) {
    document.querySelector("#consent-history").innerHTML = `<div class="empty-state">Preferensi tidak dapat dibaca: ${escapeHtml(error.message)}</div>`;
    toast(`Preferensi demo tidak dapat dibaca: ${error.message}`);
  }
}

document.querySelector(".consent-list").addEventListener("change", (event) => {
  const input = event.target.closest("[data-consent]");
  if (!input) return;
  const purpose = input.dataset.consent;
  const previous = consentPreferences[purpose];
  const updated = { ...consentPreferences, [purpose]: input.checked };
  try {
    const saved = JSON.parse(localStorage.getItem(consentStorageKey) || "null");
    const history = Array.isArray(saved?.history) ? saved.history : [];
    const nextHistory = [{ purpose, granted: input.checked, at: new Date().toISOString() }, ...history].slice(0, 20);
    localStorage.setItem(consentStorageKey, JSON.stringify({ preferences: updated, history: nextHistory }));
    Object.assign(consentPreferences, updated);
    renderConsentHistory(nextHistory);
  } catch (error) {
    input.checked = previous;
    toast(`Preferensi tidak tersimpan di browser ini: ${error.message}`);
  }
});

document.querySelector("#customer-ref").addEventListener("change", () => {
  document.querySelector("#checkout-member-preview").textContent = document.querySelector("#customer-ref").value;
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
        storeId: document.querySelector("#customer-store").value,
        customerRef: document.querySelector("#customer-ref").value,
        lines,
        paymentMethod: document.querySelector("#customer-payment").value
      },
      headers: {
        "Idempotency-Key": crypto.randomUUID(),
        traceparent: createTraceparent()
      }
    };
    await submitCustomerOrder(false);
    cart.clear();
    renderCart();
    showCustomerCheckout(true);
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

document.querySelectorAll("[data-architecture-view]").forEach((button) => {
  button.addEventListener("click", () => {
    const selectedView = button.dataset.architectureView;
    document.querySelectorAll("[data-architecture-view]").forEach((tab) => {
      const selected = tab === button;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-pressed", String(selected));
    });
    document.querySelectorAll("[data-architecture-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.architecturePanel !== selectedView;
    });
  });
});

document.querySelector("#customer-ref").addEventListener("change", () => {
  closeOrderEditor();
  loadCustomerOrders();
  loadCustomerPrivacyRequests();
});
document.querySelector("#refresh-customer-orders").addEventListener("click", () => loadCustomerOrders());
document.querySelector("#customer-orders").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-order-view], [data-order-edit], [data-order-delete], [data-partial-decision]");
  if (!button) return;
  const orderCard = button.closest(".customer-order");
  const orderId = orderCard.dataset.orderId;
  try {
    if (button.hasAttribute("data-partial-decision")) {
      const decision = button.dataset.partialDecision;
      if (decision === "refund" && !window.confirm(`Batalkan pesanan ${orderId} dan ajukan pengembalian dana demo?`)) return;
      const result = await api(`/v1/orders/${encodeURIComponent(orderId)}/partial-decision`, {
        method: "POST", body: { decision }
      });
      toast(decision === "continue"
        ? "Pesanan dilanjutkan dan siap diproses."
        : result.refundAmount > 0
          ? `Pesanan dibatalkan. Pengembalian demo: ${money(result.refundAmount)}.`
          : "Pesanan dibatalkan. Tidak ada pembayaran yang perlu dikembalikan.");
      await loadCustomerOrders();
    } else if (button.hasAttribute("data-order-view")) {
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

function renderPrivacyRequests(container, requests, admin = false) {
  container.innerHTML = requests.length ? requests.map((item) => `
    <article class="customer-order">
      <div class="customer-order-head"><strong>${escapeHtml(item.requestId)}</strong><span class="status-pill">${escapeHtml(item.status)}</span></div>
      <div class="customer-order-meta">${escapeHtml(item.memberRef)} · ${escapeHtml(item.requestType)} · ${new Date(item.createdAt).toLocaleString("id-ID")}</div>
      ${item.resolvedAt ? `<small>Diselesaikan ${new Date(item.resolvedAt).toLocaleString("id-ID")}</small>` : ""}
      ${admin && item.status === "OPEN" ? `<div class="customer-order-actions"><button class="button button-secondary" data-privacy-resolution="COMPLETED" data-request-id="${escapeHtml(item.requestId)}">Selesaikan</button><button class="button button-secondary" data-privacy-resolution="REJECTED" data-request-id="${escapeHtml(item.requestId)}">Tolak</button></div>` : ""}
    </article>`).join("") : '<div class="empty-state">Belum ada permintaan data.</div>';
}

async function loadCustomerPrivacyRequests() {
  const memberRef = document.querySelector("#customer-ref").value;
  const container = document.querySelector("#customer-privacy-requests");
  try {
    const result = await api(`/v1/privacy/requests?memberRef=${encodeURIComponent(memberRef)}`);
    renderPrivacyRequests(container, result.requests);
  } catch (error) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

document.querySelector("#submit-privacy-request").addEventListener("click", async () => {
  try {
    const result = await api("/v1/privacy/requests", {
      method: "POST",
      body: {
        memberRef: document.querySelector("#customer-ref").value,
        requestType: document.querySelector("#privacy-request-type").value
      }
    });
    toast(`Permintaan data ${result.requestId} diajukan.`);
    await loadCustomerPrivacyRequests();
  } catch (error) { toast(error.message); }
});
document.querySelector("#refresh-privacy-requests").addEventListener("click", loadCustomerPrivacyRequests);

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
document.querySelector("#parse-cs-message").addEventListener("click", async () => {
  const text = document.querySelector("#cs-message").value.trim();
  if (!text) return toast("Tempel pesan pelanggan terlebih dahulu.");
  try {
    const result = await api("/v1/whatsapp/suggestions", { method: "POST", body: { text } });
    csSuggestedLines = result.suggestions;
    document.querySelector("#cs-suggestions").innerHTML = csSuggestedLines.length
      ? csSuggestedLines.map(({ product, qty }) => `<div class="cs-suggestion">
          <span><strong>${escapeHtml(product.name)}</strong><small>Jumlah: ${qty}</small></span>
          <button class="button button-secondary" data-add-suggestion="${escapeHtml(product.sku)}">Tambahkan</button>
        </div>`).join("")
      : '<div class="empty-state">Belum menemukan barang. Coba sebut “beras”, “gula”, “tepung”, atau “minyak goreng”, lalu tambahkan manual jika perlu.</div>';
  } catch (error) { toast(error.message); }
});
document.querySelector("#cs-suggestions").addEventListener("click", (event) => {
  const button = event.target.closest("[data-add-suggestion]");
  if (!button) return;
  const suggestion = csSuggestedLines.find(({ product }) => product.sku === button.dataset.addSuggestion);
  if (!suggestion) return;
  const existing = csLines.find((item) => item.sku === suggestion.product.sku);
  if (existing) existing.qty = Math.min(99, existing.qty + suggestion.qty);
  else csLines.push({ ...suggestion.product, qty: Math.min(99, suggestion.qty) });
  renderCsOrderLines();
});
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
    const result = await api("/v1/orders", {
      method: "POST",
      headers,
      body
    });
    const box = document.querySelector("#cs-result");
    const statusMessage = result.status === "PENDING_STOCK"
      ? "Pesanan tercatat. Toko akan memeriksa ketersediaan barang."
      : "Pesanan telah dikirim ke toko untuk disiapkan.";
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Pesanan berhasil dikirim</strong><p>${statusMessage}</p><p>Nomor pesanan: <strong>${escapeHtml(result.orderId)}</strong><br>Total: ${money(result.total)}</p>`;
    csLines = [];
    csSuggestedLines = [];
    document.querySelector("#cs-message").value = "";
    document.querySelector("#cs-suggestions").innerHTML = '<div class="empty-state">Pesan sudah diproses. Masukkan pesan baru jika ingin membuat pesanan lain.</div>';
    renderCsOrderLines();
    toast("Pesanan berhasil dikirim ke toko.");
  } catch (error) {
    const box = document.querySelector("#cs-result");
    box.classList.remove("hidden");
    box.innerHTML = `<strong>Pesanan belum terkirim</strong><p>${escapeHtml(error.message)} Silakan periksa kembali sebelum mencoba lagi.</p>`;
    toast(error.message);
  }
  finally { button.disabled = false; }
});

async function loadPicker() {
  try {
    const storeId = document.querySelector("#picker-store").value;
    const { orders: storeOrders } = await api(`/v1/stores/${encodeURIComponent(storeId)}/orders?status=PAY_AT_STORE,PAID,PICKING,PARTIAL,READY`);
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
    document.querySelector("#picker-store").addEventListener("change", loadPicker);
    pickerOrders.innerHTML = orders.length ? orders.map((order) => `
      <article class="order-card" data-order-id="${escapeHtml(order.orderId)}"><div class="order-card-main"><strong>${escapeHtml(order.orderId)}</strong> <span class="status-pill">${escapeHtml(friendlyStatus(order.status))}</span>
        <small>${escapeHtml(friendlyChannel(order.channel))} · ${new Date(order.createdAt).toLocaleTimeString("id-ID")}</small>
        <div class="order-card-items">${order.lines.map((line) => order.status === "PARTIAL"
          ? `${escapeHtml(line.name)} × ${line.qty}`
          : `<label><input type="checkbox" data-missing-sku="${escapeHtml(line.sku)}"> ${escapeHtml(line.name)} × ${line.qty}</label>`).join(" · ")}</div></div>
        ${order.status === "PARTIAL"
          ? '<span class="status-pill">Menunggu keputusan pelanggan</span>'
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
        <div class="picker-ready-code"><small>Kode ambil</small><strong class="pickup-code">${escapeHtml(order.pickupCode || "Belum tersedia")}</strong>
          ${order.pickupCode ? `<img class="pickup-qr" src="${escapeHtml(new URL(`/v1/pickups/${encodeURIComponent(order.pickupCode)}/qr`, apiBase).href)}" alt="QR kode ambil ${escapeHtml(order.pickupCode)}">` : ""}
        </div>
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
    document.querySelector("#pos-store-label").textContent = `Toko ${basket.storeId}`;
    document.querySelector("#pos-screen-store").textContent = `KASIR · ${basket.storeId}`;
    document.querySelector("#pos-basket").innerHTML = basket.items.map((item) => `
      <div class="pos-line"><span><strong>${escapeHtml(item.name)}</strong><br><small>${escapeHtml(item.sku)} × ${item.qty}</small></span><b>${money(item.price * item.qty)}</b></div>`).join("");
    document.querySelector("#pos-total").textContent = money(basket.total);
    document.querySelector("#pos-amount-paid").value = String(basket.total);
    updatePosPayment();
    document.querySelector("#pos-result").classList.add("hidden");
    toast("Barang pesanan sudah dimuat otomatis.");
  } catch (error) { toast(error.message); }
});

function updatePosPayment() {
  const method = document.querySelector("#pos-payment-method").value;
  const amountInput = document.querySelector("#pos-amount-paid");
  if (method !== "cash" && currentPosOrder) amountInput.value = String(currentPosOrder.total);
  amountInput.disabled = method !== "cash";
  const paid = Number(amountInput.value);
  const change = currentPosOrder && Number.isSafeInteger(paid) ? Math.max(0, paid - currentPosOrder.total) : 0;
  document.querySelector("#pos-change").textContent = `Kembalian: ${money(change)}`;
  document.querySelector("#pay-order").disabled = !currentPosOrder ||
    (method === "cash" && (!Number.isSafeInteger(paid) || paid < currentPosOrder.total));
}

document.querySelector("#pos-payment-method").addEventListener("change", updatePosPayment);
document.querySelector("#pos-amount-paid").addEventListener("input", updatePosPayment);

function readOfflinePayments() {
  const stored = localStorage.getItem("order-to-pos-pending-payments");
  if (!stored) return [];
  const value = JSON.parse(stored);
  if (!Array.isArray(value) || value.some((entry) =>
    !entry || typeof entry.orderId !== "string" ||
    !["cash", "card", "qris"].includes(entry.method) ||
    !Number.isSafeInteger(entry.amountPaid)
  )) {
    throw new Error("Antrean pembayaran offline di perangkat tidak valid.");
  }
  return value;
}

function saveOfflinePayments(payments) {
  localStorage.setItem("order-to-pos-pending-payments", JSON.stringify(payments));
  const queue = document.querySelector("#pos-offline-queue");
  if (!queue) return;
  queue.innerHTML = payments.length
    ? `<div class="inline-message">Pembayaran tertunda di perangkat ini: ${payments.length} · ${payments.map((item) => escapeHtml(item.orderId)).join(", ")}</div>`
    : "";
}

async function flushOfflinePayments() {
  if (offlinePaymentFlushRunning) return;
  offlinePaymentFlushRunning = true;
  const queue = document.querySelector("#pos-offline-queue");
  try {
    const pending = readOfflinePayments();
    for (const payment of [...pending]) {
      try {
        await api(`/v1/orders/${encodeURIComponent(payment.orderId)}/pay`, {
          method: "POST",
          body: { method: payment.method, amountPaid: payment.amountPaid }
        });
        const remaining = readOfflinePayments().filter((item) => item.orderId !== payment.orderId);
        saveOfflinePayments(remaining);
      } catch (error) {
        if (queue) queue.innerHTML = `<div class="inline-message">Pembayaran ${escapeHtml(payment.orderId)} belum tersinkron: ${escapeHtml(error.message)}</div>`;
        return;
      }
    }
    saveOfflinePayments(readOfflinePayments());
  } catch (error) {
    if (queue) queue.innerHTML = `<div class="inline-message">${escapeHtml(error.message)}</div>`;
  } finally {
    offlinePaymentFlushRunning = false;
  }
}

document.querySelector("#pay-order").addEventListener("click", async () => {
  if (!currentPosOrder) return;
  const orderId = currentPosOrder.orderId;
  const method = document.querySelector("#pos-payment-method").value;
  const amountPaid = method === "cash" ? Number(document.querySelector("#pos-amount-paid").value) : currentPosOrder.total;
  try {
    const sale = await api(`/v1/orders/${encodeURIComponent(orderId)}/pay`, {
      method: "POST", body: { method, amountPaid }
    });
    const result = document.querySelector("#pos-result");
    result.classList.remove("hidden");
    result.innerHTML = `<strong>Struk ${escapeHtml(sale.receiptNo)}</strong><br>Pembayaran ${escapeHtml(sale.method)} · ${money(sale.amountPaid)} · kembalian ${money(sale.changeDue)}. Menghitung poin dan kupon…`;
    document.querySelector("#pay-order").disabled = true;
    if (currentPosRewardsTimer) window.clearInterval(currentPosRewardsTimer);
    let attempts = 0;
    currentPosRewardsTimer = window.setInterval(async () => {
      attempts += 1;
      try {
        const status = await api(`/v1/orders/${encodeURIComponent(orderId)}/rewards`);
        if (status.status === "COMPLETED" || attempts > 20) {
          window.clearInterval(currentPosRewardsTimer);
          const rewards = status.rewards;
          result.innerHTML = `<strong>Struk ${escapeHtml(sale.receiptNo)} · Selesai</strong><br>Total ${money(sale.total)} · kembalian ${money(sale.changeDue)}<br>Poin anggota: <b>${rewards?.points ?? 0}</b> · Kupon: <b>${rewards?.coupons ?? 0}</b>`;
          toast("Pembayaran selesai.");
        }
      } catch (error) { toast(error.message); }
    }, 250);
  } catch (error) {
    if (error.status === undefined || error.status >= 500) {
      try {
        const pending = readOfflinePayments().filter((payment) => payment.orderId !== orderId);
        pending.push({ orderId, method, amountPaid });
        saveOfflinePayments(pending);
        toast(error.status === undefined
          ? "API tidak dapat dihubungi. Pembayaran disimpan di antrean perangkat."
          : `Server gagal mengonfirmasi pembayaran (HTTP ${error.status}: ${error.message}). Pembayaran disimpan di antrean; periksa status transaksi sebelum mencoba lagi.`);
      } catch (storageError) { toast(storageError.message); }
    } else toast(error.message);
  }
});

const adminToggleInputs = [
  document.querySelector("#toggle-inventory"),
  document.querySelector("#toggle-pos"),
  document.querySelector("#toggle-outbox"),
  document.querySelector("#toggle-shadow")
];
for (const input of adminToggleInputs) {
  input.addEventListener("change", () => {
    toggleEditVersion += 1;
    toggleFormDirty = true;
    document.querySelector("#toggle-result").textContent = "Ada perubahan yang belum disimpan.";
  });
}

function applyAdminToggles(rows) {
  const toggles = Object.fromEntries(rows.map(({ name, enabled }) => [name, Boolean(enabled)]));
  document.querySelector("#toggle-inventory").checked = toggles.inventory;
  document.querySelector("#toggle-pos").checked = toggles["pos-MK5"];
  document.querySelector("#toggle-outbox").checked = toggles["outbox-relay"];
  document.querySelector("#toggle-shadow").checked = toggles["shadow-mode"];
}

document.querySelector("#save-toggles").addEventListener("click", async () => {
  const button = document.querySelector("#save-toggles");
  const submittedVersion = toggleEditVersion;
  const body = {
    inventory: document.querySelector("#toggle-inventory").checked,
    posMK5: document.querySelector("#toggle-pos").checked,
    outboxRelay: document.querySelector("#toggle-outbox").checked,
    shadowMode: document.querySelector("#toggle-shadow").checked
  };
  button.disabled = true;
  try {
    const result = await api("/admin/toggles", { method: "POST", body });
    if (toggleEditVersion === submittedVersion) {
      toggleFormDirty = false;
      toggleEditVersion += 1;
      applyAdminToggles(result.toggles);
    }
    document.querySelector("#toggle-result").textContent = "Toggle diterapkan.";
    toast("Konfigurasi gangguan diperbarui.");
    loadAdmin();
  } catch (error) { document.querySelector("#toggle-result").textContent = error.message; }
  finally { button.disabled = false; }
});

async function loadAdmin() {
  const toggleVersionAtRequest = toggleEditVersion;
  try {
    const state = await api("/admin/state");
    document.querySelector("#admin-refresh").innerHTML = '<i></i> LIVE';
    if (Number.isInteger(state.activePhase) && state.activePhase !== activePhaseId && !phaseChangePending) {
      renderRoadmapPhase(state.activePhase);
    }
    const counts = Object.fromEntries(state.counts.map((item) => [item.status, item.count]));
    const queueCount = state.queues.reduce((sum, item) => sum + item.count, 0);
    const cards = [
      ["Total pesanan", Object.values(counts).reduce((sum, count) => sum + count, 0), "semua status"],
      ["Pesan menunggu", queueCount, "sedang menunggu dikirim"],
      ["Pesan gagal", state.dlq.length, "perlu dicoba lagi"],
      ["Belum terkirim", state.outbox.pending, "menunggu pengiriman"]
    ];
    document.querySelector("#metrics").innerHTML = cards.map(([label, value, note]) => `<div class="metric-card"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-foot">${note}</div></div>`).join("");
    if (!toggleFormDirty && toggleVersionAtRequest === toggleEditVersion) {
      applyAdminToggles(state.toggles);
    }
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
    const exceptions = (state.recentOrders || []).filter((order) =>
      ["PARTIAL", "REFUND", "CANCELLED", "PENDING_STOCK"].includes(order.status)
    );
    document.querySelector("#order-exceptions").innerHTML = exceptions.length
      ? exceptions.map((order) => `<article class="customer-order">
          <div class="customer-order-head"><strong>${escapeHtml(order.orderId)}</strong><span class="status-pill">${escapeHtml(friendlyStatus(order.status))}</span></div>
          <div class="customer-order-meta">${escapeHtml(order.storeId)} · ${escapeHtml(order.customerRef || "tanpa anggota")} · ${money(order.total)}</div>
          <div class="customer-order-lines">${order.lines.map((line) => `${escapeHtml(line.name)} × ${line.qty}`).join(" · ")}</div>
          ${order.unavailableLines?.length ? `<small>Barang kosong: ${order.unavailableLines.map((line) => `${escapeHtml(line.name)} × ${line.qty}`).join(" · ")}</small>` : ""}
          <button class="button button-secondary" data-exception-trace="${escapeHtml(order.orderId)}">Lihat riwayat</button>
        </article>`).join("")
      : '<div class="empty-state">Tidak ada pengecualian pesanan.</div>';
    try {
      const { requests } = await api("/admin/privacy/requests");
      renderPrivacyRequests(document.querySelector("#admin-privacy-requests"), requests, true);
    } catch (error) {
      document.querySelector("#admin-privacy-requests").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }
  } catch (error) {
    document.querySelector("#admin-refresh").textContent = "SAMBUNGAN TERPUTUS";
    document.querySelector("#metrics").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

async function loadSalesReport() {
  const date = document.querySelector("#sales-report-date").value;
  const container = document.querySelector("#sales-report");
  if (!date) return toast("Pilih tanggal laporan.");
  container.innerHTML = '<div class="loading">Memuat laporan…</div>';
  try {
    const report = await api(`/admin/reports/sales?date=${encodeURIComponent(date)}`);
    container.innerHTML = `<div class="queue-row"><strong>${escapeHtml(report.date)}</strong><strong>${report.count} transaksi</strong><strong>${money(report.total)}</strong></div>
      ${report.sales.length ? report.sales.map((sale) => `<div class="queue-message">
        <strong>${escapeHtml(sale.receiptNo)} · ${money(sale.total)}</strong>
        <small>${new Date(sale.createdAt).toLocaleTimeString("id-ID")} · ${escapeHtml(sale.paymentMethod || "metode lama")} · kembalian ${money(sale.changeDue || 0)}</small>
      </div>`).join("") : '<div class="empty-state">Tidak ada transaksi pada tanggal tersebut.</div>'}`;
  } catch (error) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

document.querySelector("#load-sales-report").addEventListener("click", loadSalesReport);
document.querySelector("#admin-privacy-requests").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-privacy-resolution]");
  if (!button) return;
  try {
    await api(`/admin/privacy/requests/${encodeURIComponent(button.dataset.requestId)}/resolve`, {
      method: "POST", body: { decision: button.dataset.privacyResolution }
    });
    toast("Permintaan data diperbarui.");
    loadAdmin();
  } catch (error) { toast(error.message); }
});
document.querySelector("#order-exceptions").addEventListener("click", (event) => {
  const button = event.target.closest("[data-exception-trace]");
  if (!button) return;
  document.querySelector("#trace-order-id").value = button.dataset.exceptionTrace;
  document.querySelector("#load-trace").click();
});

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
  updateCustomerStoreLabels();
  renderCustomerTab();
  loadConsentPreferences();
  window.addEventListener("resize", renderCustomerTab);
  loadCatalog();
  loadCustomerOrders();
  loadCustomerPrivacyRequests();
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
if (activePage === "pos") {
  try { saveOfflinePayments(readOfflinePayments()); }
  catch (error) { document.querySelector("#pos-offline-queue").textContent = error.message; }
  window.addEventListener("online", flushOfflinePayments);
  window.setInterval(() => {
    if (navigator.onLine) void flushOfflinePayments();
  }, 5000);
  if (navigator.onLine) flushOfflinePayments();
}
if (activePage === "admin") {
  document.querySelector("#sales-report-date").value = new Date().toISOString().slice(0, 10);
  loadSalesReport();
  loadAdmin();
  refreshPortalHealth();
  window.setInterval(refreshPortalHealth, 5000);
  window.setInterval(loadAdmin, 1000);
}
