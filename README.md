# Prototype Order-to-POS

Bukti konsep akademik yang menunjukkan pesanan dari aplikasi atau WhatsApp masuk ke sistem yang sama dan muncul di kasir. Aplikasi ini tidak terhubung ke Manna Kampus/Mirota; semua barang, toko, dan anggota adalah contoh.

## Menjalankan di Windows

Persyaratan: Node.js 24, npm, dan Docker Desktop dengan Docker Compose.

```powershell
npm install
Copy-Item .env.example .env
docker compose up -d
npm run db:migrate
npm run dev
```

Server berjalan sebagai satu API Gateway dan lima server UI pada port berbeda:

| Aplikasi | URL |
|---|---|
| API Gateway | `http://127.0.0.1:3000` |
| Pelanggan | `http://127.0.0.1:3001` |
| Pesanan dari WhatsApp | `http://127.0.0.1:3002` |
| Petugas toko | `http://127.0.0.1:3003` |
| Kasir | `http://127.0.0.1:3004` |
| Pantau sambungan | `http://127.0.0.1:3005` |

Setiap portal punya endpoint dan port sendiri, tanpa navbar pengalih aplikasi. Buka URL portal yang diperlukan secara langsung. Semua portal memakai satu API Gateway dan worker terintegrasi. PostgreSQL menjadi penyimpanan modul Omni; RabbitMQ menangani event. `data\legacy_pos.db` tetap SQLite untuk simulasi POS lama di belakang adaptor ACL.

Migrasi PostgreSQL dijalankan otomatis saat server mulai, dan bisa dijalankan sendiri melalui `npm run db:migrate`. Sistem mencatat versi migrasi pada `platform.schema_migrations`; migrasi yang sudah diterapkan tidak dijalankan ulang. Database lama `data\omni.db` tidak otomatis disalin atau dihapus. POS tetap memakai database SQLite-nya sendiri sebagai sistem legacy demo.

Konfigurasi dapat ditaruh di `.env` (mulai dari [.env.example](./.env.example)):

| Variabel | Default | Fungsi |
|---|---:|---|
| `HOST` | `127.0.0.1` | Alamat bind untuk gateway dan semua portal |
| `API_PORT` | `3000` | Port API Gateway |
| `CUSTOMER_PORT` | `3001` | Port aplikasi pelanggan |
| `CS_PORT` | `3002` | Halaman pesanan dari WhatsApp |
| `PICKER_PORT` | `3003` | Halaman petugas toko |
| `POS_PORT` | `3004` | Halaman kasir |
| `ADMIN_PORT` | `3005` | Halaman pemantauan sambungan |
| `DATABASE_URL` | koneksi lokal Compose | Koneksi penyimpanan PostgreSQL Omni |
| `RABBITMQ_URL` | koneksi lokal Compose | Koneksi RabbitMQ untuk outbox relay dan consumer |
| `POS_DATABASE_PATH` | `./data/legacy_pos.db` | Database SQLite simulasi POS lama |
| `BUS` | `rabbit` | Runtime aplikasi mensyaratkan `rabbit` |
| `RETRY_MAX` | `6` | Percobaan gagal sebelum DLQ |
| `CB_FAILURE_RATE` | `0.5` | Ambang kegagalan breaker dari 20 hasil terakhir |
| `CB_OPEN_SECONDS` | `30` | Durasi OPEN sebelum HALF-OPEN |
| `TIME_SCALE` | `1` | Skala jeda retry dan durasi breaker untuk demo |

### Fondasi layanan integrasi target

PostgreSQL dan RabbitMQ lokal dapat dijalankan:

```powershell
docker compose up -d
npm run db:migrate
```

Migrasi berversi membuat skema per modul (`catalog`, `inventory`, `orders`, `integration`, `loyalty`, `observability`, `privacy`, `platform`, dan `reference`) beserta data demo awal. RabbitMQ menggunakan topic exchange `omni.events`, antrean durable per gerai, antrean retry ber-TTL, dan dead-letter tersimpan di PostgreSQL agar dapat ditinjau atau di-replay. RabbitMQ Management tersedia di `http://127.0.0.1:15672` dengan kredensial demo dari `compose.yaml`.

Server aplikasi memakai PostgreSQL dan RabbitMQ secara default. `SqliteStore` dan `SqliteBus` hanya dipakai oleh tes yang secara eksplisit membuat runtime dengan `databasePath: ":memory:"`. Nilai kredensial pada Compose hanya untuk demo lokal dan harus diganti sebelum lingkungan bersama.

Untuk mempercepat D2 sambil memberi dashboard waktu menampilkan retry, atur `.env` menjadi `TIME_SCALE=0.2`. Nilai default tetap memakai backoff 1, 2, 4, 8, 16, 32 detik dengan jitter ±30% dan breaker OPEN 30 detik.

## Skenario manual D1–D6

Buka URL aplikasi pada tabel di atas. Tiap aplikasi terbuka langsung pada halaman masing-masing; tidak ada pemilih peran atau login demo. API Gateway dan portal hanya untuk simulasi lokal, bukan untuk diekspos ke jaringan publik.

| ID | Cara memperagakan | Bukti yang diharapkan |
|---|---|---|
| **D1** | Di halaman Pelanggan pilih 2 × `Beras Pulen 5 kg` dan 1 × `Minyak Goreng 1 L`, lalu buat pesanan. Di halaman Petugas toko tandai siap. Di Kasir masukkan kode ambil, lalu terima pembayaran. | Total Rp88.626; barang muncul otomatis di kasir; status selesai; anggota mendapat 8 poin dan 2 kupon. |
| **D2** | Atur `TIME_SCALE=0.2`, jalankan ulang server. Di Admin integrasi matikan Modul Stok dan Adaptor POS MK5. Buat order aplikasi. Tunggu breaker OPEN, hidupkan Modul Stok saja, tunggu order dibuat dan retry adaptor masuk DLQ. Hidupkan adaptor lalu klik Replay. | Pelanggan menerima 202/PENDING_STOCK tanpa pickup code; dashboard memperlihatkan retry berikutnya, jeda backoff, breaker OPEN, dan jumlah percobaan gagal di DLQ; Replay membuat dua baris item POS tepat satu kali. |
| **D3** | Kirim dua `POST /v1/orders` dengan `Idempotency-Key` UUID yang sama dan payload identik; lalu ulangi key itu dengan payload berbeda. | Pesanan dan respons pertama tidak terduplikasi; payload berbeda mendapat 422 problem+json. |
| **D4** | Buka halaman Pesanan lewat WhatsApp → pilih barang dan jumlah → pilih toko → Kirim pesanan. Petugas toko menyiapkan barang, lalu kasir memasukkan kode ambil. | Pesanan WhatsApp masuk ke sistem dan daftar yang sama dengan pesanan dari aplikasi pelanggan. |
| **D5** | Dua klien mengirim pesanan `SKU-700001` di MK5 hampir bersamaan; produk Tepung Terigu Demo ini disiapkan dengan stok 1. | Dari 20 request paralel: tepat 1 sukses, 19 mendapat 409 out-of-stock. |
| **D6** | Kirim `POST /v1/orders` dengan `qty: 0` atau `storeId` tidak sah. | 422 application/problem+json; tidak ada order/outbox yang tercipta. |

Jika petugas menandai barang sebagai kosong, aplikasi pelanggan menampilkan nama barang yang tidak tersedia dan total pesanan yang sudah diperbarui. Saat halaman pelanggan terbuka, pemberitahuan muncul otomatis dalam beberapa detik; pemberitahuan juga tetap terlihat di riwayat pesanan. Ini notifikasi di dalam prototype, bukan pesan WhatsApp sungguhan.

### CRUD pesanan

Di halaman Pelanggan, pilih anggota untuk melihat riwayatnya. Sebelum petugas toko mulai menyiapkan, barang pesanan bisa ditambah, diubah, atau dihapus. Sistem akan memeriksa stok dan memperbarui daftar barang di kasir. Tombol **Batalkan** membatalkan pesanan tanpa menghapus riwayatnya.

### Alur UI tambahan

- Katalog pelanggan dapat dicari, difilter menurut kategori, dan dipesan untuk gerai MK5/MK1. Picker dapat memilih gerai yang sama. Pada PARTIAL, pelanggan dapat melanjutkan pesanan atau membatalkannya melalui alur pengembalian simulasi.
- Halaman bantuan pesanan dapat mengenali nama barang dan jumlah dari pesan sederhana (jumlah boleh ditulis sebelum atau sesudah nama barang). Hasilnya diperiksa sebelum dikirim; kode barang tidak ditampilkan.
- Petugas menampilkan QR untuk kode ambil. POS menerima tunai (dengan hitung kembalian), kartu, dan QRIS sebagai metode simulasi; saat jaringan terputus, permintaan pembayaran dapat mengantre di penyimpanan browser dan dicoba lagi saat tersambung.
- Admin menyediakan laporan penjualan harian, daftar pengecualian, toggle Shadow Mode demo, serta alur permintaan akses/koreksi/penghapusan data. Permintaan privasi hanya dicatat dan ditutup di prototype; data tidak benar-benar diubah atau dihapus.

### Pemetaan Figma dan roadmap implementasi

| Area referensi | Status di prototype | Iterasi berikutnya |
|---|---|---|
| Customer C1–C3: beranda, katalog, keranjang, checkout | Layout mobile memakai kartu produk, tab Beranda/Kategori/Pesanan/Akun, keranjang bertahap, pilihan gerai dan anggota demo. Estimasi poin/kupon mengikuti aturan loyalty demo; pembayaran tetap dilakukan di portal kasir. | Validasi konten dan urutan tahap dengan pemilik desain; dukungan alamat/pengiriman tidak ditambahkan karena alur saat ini ambil di gerai. |
| Customer C9: preferensi privasi | Pilihan pemasaran, analitik, undian, dan lokasi tersimpan di `localStorage` browser, dengan riwayat perubahan lokal. Semua pilihan awal nonaktif. | D8 belum end-to-end: perlu API, penyimpanan, autentikasi/identitas anggota, audit terpusat, dan kebijakan retensi sebelum consent menjadi data operasional. |
| Staff, picker, cashier | Workflow order bersama, picking parsial, kode QR/pickup, tender demo, retry pembayaran offline, serta status pesanan sudah tersedia. | Perhalus tampilan tiap peran sesuai layar referensi tanpa mengganti alur status/order yang sudah diuji. |
| Admin A1/A3/A4/A5/A6/A7 | Laporan penjualan, exceptions, privacy requests, DLQ/trace, dan toggle bernama Shadow Mode tersedia; beberapa layar masih berupa panel pada satu dashboard. Toggle Shadow Mode saat ini hanya menyimpan konfigurasi, belum membandingkan hasil shadow dengan POS atau menyediakan rollback per gerai. | Pecah dashboard menjadi Order Hub, Shadow Mode, laporan, exceptions, dan detail produk. Implementasikan perbandingan serta rollback hanya setelah aturan sumber data dan perilaku per gerai disepakati; tampilkan metrik dari transaksi demo, bukan angka mockup. |
| Integrasi operasional | Tidak ada koneksi nyata ke katalog, POS, WhatsApp, pembayaran, pengiriman, atau sistem consent. | Sebelum produksi: autentikasi dan otorisasi, kontrak integrasi/vendor, observability, pengelolaan rahasia, keamanan jaringan, migrasi data, serta uji beban dan pemulihan. |

### Naskah demo video (±2,5 menit)

1. **20 dtk:** “Ini kendala yang kami alami: saat sistem hilir terganggu, pesanan tetap perlu tercatat dan tidak diketik ulang.”
2. **40 dtk:** D1—buat pesanan, picker menyiapkan, kasir scan kode, tunjukkan struk, poin/kupon dan “0 item diketik manual”.
3. **40 dtk:** D2—matikan stok dan adaptor POS, buat pesanan, tunjukkan 202, breaker dan DLQ, pulihkan lalu replay.
4. **30 dtk:** D4—di halaman WhatsApp pilih barang, jumlah, dan toko. Tunjukkan bahwa pesanan muncul di daftar yang sama.
5. **20 dtk:** D3/D5—tunjukkan respons idempotensi dan satu penolakan stok terakhir.

## Uji dan bukti

```powershell
npm test
npm run typecheck
```

Uji integrasi D1–D6, transactional outbox saat relay mati/hidup, duplikasi event `order.created`, pemisahan antrean MK5/MK1, pembatalan Saga, dan picking PARTIAL terdapat di `tests/integration/scenarios.test.ts`. Unit mesin status, kupon/poin, backoff+jitter, dan threshold breaker berada di `tests/unit/`. Integrasi juga menguji QR ambil, keputusan PARTIAL, pembayaran kasir, laporan harian, serta permintaan privasi. Kontrak request/response/event dan contoh OpenAPI/AsyncAPI diperiksa di `tests/contract/`.

## Perilaku 1–14 → implementasi dan bukti

| # | Lokasi inti | Uji |
|---:|---|---|
| 1. Transactional Outbox | `src/modules/orders/index.ts`, `src/messaging/bus.ts` | `outbox relay resumes without losing events` |
| 2. Idempotency-Key 24 jam | `src/modules/orders/index.ts`, `src/server.ts` | `D3 same idempotency key...` |
| 3. Validasi gateway JSON Schema | `contracts/schemas/order.v1.json`, `src/server.ts` | `D6 schema and store validation...`; contract tests |
| 4. Reservasi stok atomik | `src/modules/inventory/index.ts` | `D5 exactly one of 20 concurrent orders...` |
| 5. Circuit breaker + PENDING_STOCK | `src/modules/inventory/index.ts`, `src/modules/orders/index.ts` | `D2 stock and POS outage...`; breaker threshold unit test |
| 6. Exponential backoff + jitter | `src/messaging/retry.ts`, `src/messaging/bus.ts` | `retry backoff grows exponentially...` |
| 7. DLQ dan replay | `src/messaging/bus.ts`, `src/server.ts` | `D2 stock and POS outage...` |
| 8. Content-Based Router/bulkhead per gerai | `src/messaging/bus.ts`, `src/modules/orders/index.ts` | `a stuck MK5 queue does not block delivery to MK1` |
| 9. ACL dan Content Enricher PLU | `src/adapters/pos-legacy/index.ts` | D1 memeriksa PLU legacy hasil pemetaan SKU |
| 10. Idempotent Receiver | `src/adapters/pos-legacy/index.ts` | `outbox relay resumes... duplicate order.created...` |
| 11. Saga kompensasi stok/cancel/PARTIAL | `src/modules/orders/index.ts`, `src/modules/inventory/index.ts`, adaptor POS | `saga cancellation releases...`; `partial picking releases...` |
| 12. Loyalti | `src/modules/loyalty/rewards.ts`, `src/modules/loyalty/index.ts` | Unit Rp88.626; D1 memeriksa 8 poin + 2 kupon |
| 13. Correlation dan tracing | `src/observability/index.ts`, `src/server.ts` | D1 memeriksa trace_id konsisten di `trace_events`; log JSON muncul saat `npm test` |
| 14. Pesanan WhatsApp memakai format yang sama | `src/server.ts`, `public/app.js` | Formulir WhatsApp mengirim ke `POST /v1/orders`, sama seperti aplikasi pelanggan |

## Peta fitur → konsep IAK

| Fitur prototype | Konsep yang diperagakan |
|---|---|
| API resource dan kontrak order | REST, JSON Schema, API Gateway |
| Outbox + `MessageBus` + router gerai | Transactional Outbox, asynchronous messaging, Content-Based Router, Bulkhead |
| Idempotency key dan inbox adaptor | Idempotent Producer/Receiver |
| Reservasi dan kompensasi | Race condition, Saga, transactional consistency |
| POS legacy adapter | Anti-Corruption Layer, Content Enricher |
| Toggle, retry, breaker, DLQ | Fault tolerance, exponential backoff+jitter, circuit breaker |
| `traceparent`, JSON log, timeline | W3C Trace Context dan observabilitas |
| Form pesanan WhatsApp | Format pesanan yang sama untuk dua jalur masuk |
| Portal dengan port terpisah | Pemisahan endpoint aplikasi untuk demonstrasi lokal |

## Batasan dan penyimpangan

- Runtime utama memakai `PostgresStore` dan `RabbitBus`; database POS legacy tetap SQLite sebagai batas Anti-Corruption Layer. Jalankan `npm test` untuk skenario terisolasi yang menggunakan SQLite in-memory, dan Docker Compose untuk smoke test layanan runtime.
- D8 (consent/registrasi end-to-end) dan uji beban k6 belum dikerjakan. Prototype hanya menyimpan preferensi consent pada browser lokal; D7 (timeline trace) tersedia di dashboard.
- SQLite, API tanpa autentikasi, data POS, dan pembayaran sepenuhnya simulasi; tidak ada koneksi ke POS, katalog, WhatsApp, atau data pribadi nyata. Semua route API dapat dipanggil tanpa login, jadi jangan bind ke jaringan publik.
- Dashboard memakai polling satu detik, bukan SSE. CB mengikuti ambang 50% dari 20 hasil terakhir; retry pending diproses worker yang berjalan tiap 100 ms.
- Dependency dikunci melalui `package-lock.json`; upgrade framework perlu divalidasi dengan tes sebelum diterapkan.

Layar memakai nama dan data contoh generik serta menampilkan label prototype; tidak menyalin logo, identitas visual, foto, atau teks dari situs Manna Kampus.
