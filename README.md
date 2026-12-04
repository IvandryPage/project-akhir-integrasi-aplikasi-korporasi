# Prototype Order-to-POS

Prototype akademik Integrasi Aplikasi Korporasi (IAK) untuk memperagakan bagaimana pesanan dari aplikasi pelanggan dan WhatsApp dapat masuk ke alur toko yang sama, lalu muncul otomatis di kasir.

> **Penting:** ini aplikasi demo, bukan aplikasi resmi Manna Kampus/Mirota. Produk, anggota, toko, POS, dan transaksi di dalamnya adalah data simulasi. Aplikasi tidak terhubung ke sistem atau layanan eksternal.

## Tentang proyek

### Masalah yang ingin diperagakan

Roadmap menggambarkan kondisi lama sebagai beberapa sistem yang berjalan sendiri-sendiri: kanal online, WhatsApp CS, POS gerai, dan sistem back-office. Sebagian alur diduga masih menggunakan file, batch, atau input manual. Ketika kanal online bermasalah, WhatsApp dapat menjadi jalur cadangan yang tetap memerlukan staf mengetik ulang pesanan.

Gambaran As-Is tersebut berasal dari asumsi dan pengalaman yang dicatat di [ROADMAP.md](./ROADMAP.md); bukan hasil audit sistem internal organisasi. Bagian yang masih berupa asumsi perlu divalidasi sebelum dianggap sebagai fakta.

### Arah sistem baru: decentralized but integrated

Sistem baru tidak berarti mengganti seluruh aplikasi dan POS sekaligus. Kanal dan sistem gerai tetap dapat berbeda, tetapi semuanya bertukar pesanan lewat model dan kontrak integrasi yang sama:

1. Aplikasi pelanggan atau formulir bantuan WhatsApp mengirim pesanan ke **API Gateway**.
2. **Order Hub** memvalidasi dan mencatat pesanan dalam format kanonik.
3. **Transactional outbox** dan **RabbitMQ** mengirim event secara asinkron ke gerai tujuan.
4. Adaptor POS menerjemahkan format pesanan dan SKU ke format POS lama.
5. Kasir mencari kode ambil; item pesanan sudah dimuat sehingga tidak perlu diketik ulang.

Arsitektur target menggunakan **Modular Monolith + API Gateway + RabbitMQ**, bukan migrasi big-bang atau microservices penuh. Event, retry, circuit breaker, DLQ, idempotensi, dan trace membantu memperagakan apa yang terjadi saat layanan terganggu.

### Apa yang sudah berjalan di prototype

| Bagian | Implementasi demo |
|---|---|
| Kanal pelanggan | Katalog, keranjang, checkout, riwayat dan perubahan pesanan |
| Kanal WhatsApp | Formulir CS untuk mencocokkan isi pesan dengan produk lalu mengirim pesanan |
| Order Hub | API pesanan, validasi kontrak, idempotensi, status dan reservasi stok |
| Integrasi pesan | RabbitMQ, outbox, antrean per gerai, retry, circuit breaker, DLQ dan replay |
| POS lama | Adaptor ACL ke database SQLite lokal `data\\legacy_pos.db` |
| Operasional toko | Picker, kode/QR ambil, kasir dan pembayaran simulasi |
| Admin | Status antrean, DLQ, trace, laporan demo, pengecualian, aktivasi Fase 1–4 dan pemantauan portal, serta tampilan As-Is/paralel/To-Be |

Runtime aplikasi memakai PostgreSQL dan RabbitMQ. Data POS demo tetap berada di SQLite terpisah. Migrasi PostgreSQL dijalankan saat server mulai; perintah migrasi manual juga tersedia.

Jika file `data\\omni.db` dari percobaan lama masih ada, runtime baru tidak otomatis mengimpor atau menghapusnya. PostgreSQL adalah penyimpanan Omni saat aplikasi berjalan; `data\\legacy_pos.db` hanya menyimpan POS demo.

**Yang belum diimplementasikan:** dual-run dan rekonsiliasi nyata antara sistem lama dan baru, koneksi ke POS vendor, WhatsApp Business Platform, payment gateway, marketplace, serta consent end-to-end. Fase aktif demo di Admin tersimpan bersama dan menentukan portal yang direkomendasikan untuk dibuka; indikator UP/DOWN memeriksa endpoint health masing-masing portal. Semua proses portal tetap berjalan bersamaan—pemilihan fase tidak mengubah deployment atau mengaktifkan layanan yang belum ada. Tab **Jalankan paralel** menjelaskan rencana roadmap, bukan menyalin transaksi ke sistem kedua. Toggle **Shadow mode** juga hanya menyimpan konfigurasi demo dan belum mengubah alur pesanan.

## Menjalankan di Windows

### Prasyarat

- Windows dengan PowerShell.
- Node.js 24 atau lebih baru dan npm.
- Docker Desktop dengan Docker Compose, sedang berjalan.
- Port lokal `3000–3005`, `5432`, `5672`, dan `15672` tersedia.

Periksa versi dan instalasi sebelum mulai:

```powershell
node --version
npm --version
docker compose version
```

### 1. Pasang dependency dan konfigurasi lokal

Buka PowerShell di folder proyek:

```powershell
npm install

if (-not (Test-Path .env)) {
  Copy-Item .env.example .env
}
```

Jika `.env` sudah ada, perintah di atas tidak menimpanya. Untuk konfigurasi standar lokal, nilai di `.env.example` sudah sesuai dengan port dan kredensial demo pada `compose.yaml`.

### 2. Jalankan PostgreSQL dan RabbitMQ

Pastikan Docker Desktop sudah aktif, lalu jalankan:

```powershell
docker compose up -d
docker compose ps
```

Tunggu sampai layanan PostgreSQL dan RabbitMQ berstatus `healthy`. Dashboard manajemen RabbitMQ tersedia di `http://127.0.0.1:15672` (kredensial demo lokal tercantum di `compose.yaml`).

### 3. Terapkan migrasi database

```powershell
npm run db:migrate
```

Migrasi membuat skema modul dan data awal untuk demo. Server juga memeriksa dan menerapkan migrasi yang belum dijalankan saat startup.

### 4. Jalankan aplikasi

```powershell
npm run dev
```

Biarkan terminal ini tetap terbuka. Server menampilkan alamat API dan lima portal. Hentikan server dengan `Ctrl+C`.

### 5. Buka portal demo

Setiap portal memakai port dan URL sendiri; tidak ada menu untuk berpindah peran.

| Portal | URL |
|---|---|
| API Gateway / health | `http://127.0.0.1:3000` |
| Pelanggan | `http://127.0.0.1:3001` |
| Bantuan pesanan WhatsApp (CS) | `http://127.0.0.1:3002` |
| Petugas toko / picker | `http://127.0.0.1:3003` |
| Kasir / POS | `http://127.0.0.1:3004` |
| Admin / pemantauan integrasi | `http://127.0.0.1:3005` |

Cek `http://127.0.0.1:3000/health` untuk memastikan API aktif.

## Tutorial demo utama: aplikasi pelanggan sampai kasir

Skenario ini memperlihatkan satu pesanan melewati Order Hub dan muncul di POS tanpa kasir mengetik ulang barang. Buka portal Pelanggan, Petugas toko, dan Kasir di tab browser terpisah.

### A. Buat pesanan sebagai pelanggan

1. Buka `http://127.0.0.1:3001`.
2. Pilih gerai **Manna Kampus Godean (MK5)**.
3. Tambahkan:
   - **2 × Beras Pulen 5 kg**
   - **1 × Minyak Goreng 1 L**
4. Tekan **Lihat keranjang**, lalu **Lanjut ke checkout**.
5. Pilih anggota demo (default `M-000001`), lalu tekan **Buat pesanan**.
6. Catat **kode ambil** yang muncul. Kode ini diperlukan kasir.

Total yang diharapkan: **Rp88.626**. Halaman juga menampilkan nomor pesanan dan statusnya.

### B. Siapkan pesanan sebagai petugas toko

1. Buka `http://127.0.0.1:3003`.
2. Pastikan gerai yang dipilih adalah **MK5**.
3. Cari pesanan yang baru dibuat dan tekan **Siap diambil**.
4. Pesanan berpindah ke bagian **Pesanan siap diambil** dan menampilkan kode/QR ambil.

### C. Selesaikan transaksi di kasir

1. Buka `http://127.0.0.1:3004`.
2. Masukkan kode ambil dari langkah A, lalu tekan **Cari pesanan**.
3. Periksa item dan total yang dimuat otomatis. Pilih metode pembayaran; untuk demo ini bisa gunakan **Tunai**.
4. Nominal tunai terisi sebesar total pesanan. Tekan **Bayar dan cetak struk**.
5. Periksa hasil transaksi. Untuk pesanan contoh ini, anggota demo memperoleh **8 poin dan 2 kupon**.

**Yang perlu diperhatikan:** aplikasi pelanggan dan formulir CS mengirim pesanan dengan format yang sama. Event diteruskan ke adaptor POS, dan kasir cukup mencari kode ambil untuk memuat barang.

## Demonstrasi perjalanan Fase 1–4

Buka portal Admin (`http://127.0.0.1:3005`) dan pilih tombol **Fase 1**, **Fase 2**, **Fase 3**, atau **Fase 4** pada bagian **Jelajahi Fase 1 sampai Fase 4** untuk mengaktifkan fase demo secara bersama. Setiap fase menampilkan tujuan, kemampuan yang benar-benar bisa dicoba di prototype, target roadmap yang belum aktif, urutan demonstrasi, portal yang dibutuhkan, dan status UP/DOWN hasil pemeriksaan health. Tombol **Buka** tersedia untuk portal yang dibutuhkan; port mengikuti konfigurasi lokal di `.env`.

### Fase 1 — Foundation

1. Ikuti [tutorial demo utama](#tutorial-demo-utama-aplikasi-pelanggan-sampai-kasir) untuk membuat pesanan pelanggan, menyiapkannya, dan memprosesnya di kasir.
2. Ulangi lewat portal CS untuk menunjukkan pesanan dari WhatsApp dicatat melalui formulir, bukan diketik ulang di POS.
3. Di Admin, lihat trace pesanan dan laporan penjualan.

Prototype menunjukkan alur order-ke-POS dan mekanisme antrean, tetapi belum menjalankan shadow-run atau rekonsiliasi terhadap POS produksi. Syarat observasi dan cutover roadmap bukan status yang diklaim sudah lulus.

### Fase 2 — Data Layer

1. Di portal Pelanggan, buka **Akun** untuk mengubah persetujuan demo dan mengajukan permintaan data.
2. Di Admin, matikan **Pengecekan stok**, lalu buat pesanan baru. Pesanan akan tertahan saat stok tidak dapat diproses.
3. Aktifkan kembali **Pengecekan stok** dan amati pesanan/antrean diproses kembali.

Persetujuan pemasaran disimpan di browser demo, bukan sistem consent lintas layanan. Data warehouse, MDM, WhatsApp Business Platform, dan store edge offline masih target roadmap.

### Fase 3 — Core Migration

1. Buat pesanan berbeda untuk gerai **MK1** dan **MK5** melalui portal Pelanggan atau CS.
2. Siapkan dan selesaikan transaksi; setelah pembayaran, periksa poin dan kupon anggota demo.
3. Bandingkan hasilnya di laporan penjualan Admin.

Prototype mendemonstrasikan beberapa gerai dan loyalti, bukan migrasi penuh 10 gerai. Marketplace, harga/promosi terpadu, rekonsiliasi 30 hari, dan penghentian alur file lama belum tersedia.

### Fase 4 — Optimization

1. Di Admin, tinjau metrik pesanan, antrean, pesan gagal, dan laporan penjualan.
2. Masukkan nomor pesanan ke **Riwayat satu pesanan** untuk melihat perjalanan antar modul.
3. Diskusikan target optimasi roadmap yang belum tersedia: FinOps, katalog data, prakiraan permintaan ML, DR, audit, serta penonaktifan modul lama.

Pergantian fase mengubah fase demo yang tersimpan dan daftar portal yang disarankan, tetapi tidak menyalakan atau mematikan proses web. Semua portal tetap bisa merespons selama server berjalan. Kemampuan yang belum tersedia ditandai agar demo tetap jujur terhadap implementasi.

## Panduan penggunaan seluruh portal

Portal dibuka lewat URL masing-masing dari tabel sebelumnya. Semua portal memakai data dan API yang sama. Tidak ada akun demo atau login; gunakan hanya pada komputer lokal.

### Pelanggan

**Belanja dan checkout**

1. Pilih gerai MK5 atau MK1.
2. Cari produk berdasarkan nama/kode atau gunakan filter kategori. Tombol `+`/`−` mengubah jumlah; stok yang tersedia ditampilkan di daftar.
3. Buka keranjang, periksa jumlah dan total, lalu lanjut ke checkout.
4. Pilih anggota demo dan buat pesanan. Prototype hanya mendukung ambil di gerai dan bayar di kasir.
5. Simpan nomor pesanan dan kode ambil yang ditampilkan. Riwayat pesanan diperbarui otomatis; tombol **Muat ulang** juga tersedia.

**Riwayat dan perubahan pesanan**

- **Lihat detail** menampilkan kanal, anggota, kode ambil, barang, dan harga saat pesanan dibuat.
- **Ubah item** tersedia sebelum picker mulai menyiapkan pesanan. Jumlah dan stok divalidasi saat disimpan.
- **Batalkan** tersedia untuk status yang masih bisa dibatalkan. Riwayat tetap disimpan; pembatalan memerlukan konfirmasi.
- Jika picker menandai barang kosong, pesanan menjadi **Sebagian barang tidak tersedia**. Pelanggan dapat memilih **Lanjutkan pesanan** atau **Batalkan & minta pengembalian**. Pengembalian dana hanya simulasi.

**Akun dan privasi demo**

- Preferensi pemasaran, analitik, undian, dan lokasi tersimpan di `localStorage` browser ini; perubahan dan riwayatnya tidak dikirim ke server.
- Pada bagian **Data dan privasi**, pilih akses, koreksi, atau penghapusan, lalu tekan **Ajukan permintaan**. Permintaan demo akan terlihat di Admin; prosesnya tidak mengubah atau menghapus data pelanggan.
- Pada layar sempit, gunakan tab bawah **Beranda**, **Kategori**, **Pesanan**, dan **Akun**. Pada layar lebar, bagian-bagian tersebut berada di halaman yang sama.

### CS — bantuan pesanan WhatsApp

1. Tempel atau tulis teks pelanggan, misalnya `2 minyak goreng, gula 1, beras 2`, lalu tekan **Cocokkan barang**.
2. Periksa saran hasil pencocokan. Tekan **Tambahkan** pada tiap barang yang benar; saran tidak masuk ke pesanan sebelum dipilih.
3. Jika barang tidak cocok, tambahkan lewat pilihan **Barang** dan **Jumlah**. Ubah jumlah atau hapus item di panel pemeriksaan.
4. Pilih toko pengambilan dan tekan **Kirim pesanan ke toko**.

Pesanan CS memakai anggota demo `M-000002`. Form ini menerjemahkan pesan menjadi order yang sama formatnya dengan pesanan pelanggan; staf tetap perlu memeriksa barang dan jumlah sebelum mengirim. Ini bukan chat WhatsApp langsung.

### Petugas toko / picker

1. Pilih gerai yang sesuai (MK5 atau MK1). Daftar diperbarui otomatis.
2. Untuk pesanan lengkap, tekan **Siap diambil**. Kode dan QR ambil muncul pada bagian **Pesanan siap diambil**.
3. Jika ada barang kosong, centang barang yang tidak tersedia terlebih dahulu, lalu tekan **Ada yang kosong**. Jangan pilih opsi ini bila semua barang tersedia.
4. Pesanan parsial menunggu keputusan pelanggan. Setelah pelanggan melanjutkan, pesanan dapat diproses ke tahap siap; jika dibatalkan, pengembalian tetap simulasi.

### Kasir / POS

1. Masukkan atau pindai kode ambil, lalu tekan **Cari pesanan**.
2. Periksa barang dan total yang dimuat otomatis. Pilih tunai, kartu, atau QRIS (kartu dan QRIS adalah simulasi).
3. Untuk tunai, nominal awal terisi sama dengan total dan dapat diubah; nominal di bawah total tidak dapat dibayar. Kembalian dihitung otomatis.
4. Tekan **Bayar dan cetak struk**. Hasil demo menampilkan nomor struk, pembayaran, kembalian, dan poin/kupon setelah transaksi selesai.

Jika permintaan pembayaran gagal karena koneksi atau server, portal Kasir dapat menyimpan **pembayaran tertunda** di browser ini dan mencoba lagi saat koneksi pulih. Antrean tersebut lokal per browser; ini bukan antrean pembayaran offline pada POS sungguhan. Jangan mengulang pembayaran secara manual sebelum memeriksa status transaksi.

### Admin / pemantauan integrasi

- **Fase aktif dan portal:** pilih fase untuk menyimpan konfigurasi demo bersama. Daftar menandai portal yang dibutuhkan, membuka tautan portal terkait, dan memeriksa status UP/DOWN lewat `/health`. Semua portal tetap berjalan; fase tidak menghentikan proses web.
- **Perjalanan Arsitektur:** bandingkan As-Is, jalankan paralel, dan To-Be. As-Is adalah hipotesis roadmap; tampilan paralel hanya penjelasan dan belum mengirim salinan transaksi ke sistem kedua.
- **Ringkasan:** total pesanan, pesan antre, pesan gagal, dan outbox yang belum terkirim. Panel diperbarui otomatis.
- **Simulasi masalah:** matikan/nyalakan pemeriksaan stok, adaptor POS MK5, atau pengiriman pesan. Tekan **Simpan pilihan** untuk menerapkan. Pulihkan layanan setelah eksperimen. Toggle **Shadow mode** saat ini hanya menyimpan konfigurasi.
- **Pesan yang sedang dikirim:** lihat antrean per toko, breaker, percobaan berikutnya, dan waktu retry.
- **Pesan yang gagal (DLQ):** setelah penyebab gangguan diperbaiki dan layanan dipulihkan, tekan **Coba kirim lagi** pada pesan terkait. Adaptor demo dirancang idempoten agar pemrosesan ulang tidak membuat keranjang POS ganda.
- **Riwayat satu pesanan:** masukkan nomor order (misalnya `ORD-...`) untuk melihat perubahan status dan trace. Tombol **Lihat riwayat** pada pengecualian akan mengisi nomor order otomatis.
- **Penjualan harian:** pilih tanggal dan tekan **Tampilkan**. Angka berasal dari transaksi kasir demo.
- **Permintaan data pelanggan:** permintaan yang diajukan dari portal pelanggan dapat ditandai **Selesaikan** atau **Tolak**. Tindakan ini hanya mengubah status permintaan demo.

Panel gangguan mengubah konfigurasi bersama yang disimpan di database, bukan hanya tampilan browser. Bila beberapa orang menjalankan demo pada database yang sama, koordinasikan toggle dan pesanan supaya skenario tidak saling mengganggu.

### Status pesanan

| Status | Arti di alur demo |
|---|---|
| `PENDING_STOCK` | Pesanan tercatat, menunggu pemeriksaan stok berhasil |
| `PAY_AT_STORE` | Pesanan diterima dan menunggu diproses picker; pembayaran di kasir |
| `PICKING` | Barang sedang disiapkan |
| `PARTIAL` | Ada barang kosong; menunggu pilihan pelanggan |
| `READY` | Pesanan siap diambil dan kode ambil tersedia |
| `POSTED_TO_POS` | Kode ambil dicari; keranjang dimuat ke POS |
| `COMPLETED` | Pembayaran dan transaksi selesai |
| `CANCELLED` / `REFUND` | Pesanan dibatalkan / alur pengembalian simulasi |

### API singkat untuk pengembang

Semua endpoint API berada di port `3000`. Kontrak lengkap ada di [`contracts/openapi.yaml`](./contracts/openapi.yaml) dan contoh event di [`contracts/asyncapi.yaml`](./contracts/asyncapi.yaml).

| Endpoint | Kegunaan |
|---|---|
| `GET /health` | Memastikan API aktif |
| `GET /v1/products?store=MK5` | Melihat katalog dan ketersediaan gerai |
| `GET /v1/products/{sku}/availability?stores=MK1,MK5` | Membandingkan ketersediaan SKU |
| `POST /v1/orders` | Membuat order; wajib menyertakan header `Idempotency-Key` berupa UUID |
| `GET /v1/orders?customerRef=M-000001` | Melihat riwayat anggota demo |
| `GET /v1/stores/MK5/orders` | Melihat order gerai untuk alur picker |
| `GET /admin/state` | Melihat ringkasan antrean, breaker, dan DLQ |
| `GET /admin/orders/{orderId}/trace` | Melihat riwayat status dan trace order |
| `GET /admin/reports/sales?date=YYYY-MM-DD` | Melihat laporan transaksi demo per tanggal |

Payload order harus mengikuti JSON Schema [`contracts/schemas/order.v1.json`](./contracts/schemas/order.v1.json). API tidak memakai autentikasi dan hanya ditujukan untuk demo lokal.

## Skenario gangguan tambahan

### Simulasi gangguan dan replay DLQ (D2)

Skenario ini mengubah toggle demo. Selesaikan seluruh langkah dan pulihkan toggle setelahnya.

1. Untuk mempercepat jeda retry, ubah `TIME_SCALE=1` menjadi `TIME_SCALE=0.2` di `.env`, simpan, lalu hentikan dan jalankan ulang `npm run dev`. Ubah kembali ke `1` setelah demo.
2. Buka Admin. Matikan **Pengecekan stok** dan **Sambungan kasir MK5**, lalu tekan **Simpan pilihan**.
3. Buat pesanan baru di portal Pelanggan. Pesanan diterima dengan status **Menunggu stok / PENDING_STOCK**, tanpa kode ambil.
4. Di Admin, hidupkan **Pengecekan stok** saja dan simpan. Biarkan sambungan kasir MK5 tetap mati. Pesanan akan dilanjutkan dan pengiriman ke kasir dicoba ulang.
5. Tunggu sampai pesan gagal terlihat di daftar DLQ.
6. Hidupkan **Sambungan kasir MK5**, simpan, lalu tekan **Coba kirim lagi** pada pesan DLQ.
7. Periksa antrean atau portal Kasir untuk melihat bahwa pesanan diteruskan kembali.
8. Pastikan kedua toggle layanan kembali aktif. Jika perlu, kembalikan `TIME_SCALE=1` dan restart server.

Jika waktu retry berbeda, gunakan panel **Pesan yang sedang dikirim** dan **Pesan yang gagal** untuk melihat status terbaru.

### Urutan presentasi singkat

1. Tunjukkan tab **Sistem lama** di Admin: beberapa kanal dan proses terpisah; jelaskan bahwa bagian As-Is adalah hipotesis roadmap.
2. Tunjukkan **Jalankan paralel** dan **Sistem baru**. Tekankan bahwa strategi target mempertahankan POS lama saat pilot, memakai Order Hub dan event untuk integrasi, lalu cutover per gerai setelah rekonsiliasi.
3. Jalankan satu pesanan pelanggan sampai muncul di Kasir. Tunjukkan bahwa item masuk otomatis dan kasir cukup memindai kode ambil.
4. Jika waktu cukup, tunjukkan formulir CS sebagai kanal kedua atau gunakan D2 untuk memperlihatkan retry dan DLQ.
5. Tutup dengan batasan: seluruh sistem eksternal masih simulasi; dual-run belum aktif.

## Menjalankan tes

```powershell
npm test
npm run typecheck
```

Suite integrasi memeriksa D1 (alur order-ke-POS), D2 (gangguan, retry, DLQ dan replay), D3 (idempotensi), D4 (pesanan WhatsApp), D5 (20 order bersamaan untuk satu stok terakhir), dan D6 (payload tidak valid). Tes lain mencakup perubahan/pembatalan order, picking parsial, pembayaran, loyalti, serta kontrak API dan event. Kontrak ada di folder [`contracts/`](./contracts/); spesifikasi proyek dan roadmap migrasi ada di [ROADMAP.md](./ROADMAP.md).

## Struktur proyek

| Lokasi | Isi |
|---|---|
| `src/server.ts` | API Gateway, API pesanan, admin, dan startup portal |
| `src/modules/` | Domain katalog, stok, pesanan, dan loyalti |
| `src/messaging/` | Message bus, RabbitMQ, retry, dan DLQ |
| `src/adapters/` | Adaptor POS lama dan penerjemah pesanan WhatsApp |
| `src/db/` | Store, migrasi PostgreSQL, dan dukungan database tes |
| `public/` | UI portal pelanggan, CS, picker, kasir, dan Admin |
| `contracts/` | Kontrak OpenAPI, AsyncAPI, dan JSON Schema |
| `tests/` | Tes contract, integrasi, dan unit |
| `data/legacy_pos.db` | Database SQLite untuk simulasi POS lama |

## Konfigurasi

Nilai default tersedia di [.env.example](./.env.example). Variabel yang biasanya diperlukan:

| Variabel | Default | Kegunaan |
|---|---:|---|
| `HOST` | `127.0.0.1` | Alamat bind lokal |
| `API_PORT` | `3000` | Port API Gateway |
| `CUSTOMER_PORT` / `CS_PORT` | `3001` / `3002` | Portal pelanggan dan CS |
| `PICKER_PORT` / `POS_PORT` / `ADMIN_PORT` | `3003` / `3004` / `3005` | Portal petugas, kasir, Admin |
| `DATABASE_URL` | PostgreSQL di Compose | Penyimpanan modul Omni |
| `RABBITMQ_URL` | RabbitMQ di Compose | Broker event |
| `POS_DATABASE_PATH` | `./data/legacy_pos.db` | Penyimpanan POS demo |
| `BUS` | `rabbit` | Runtime utama menggunakan RabbitMQ |
| `RETRY_MAX` | `6` | Maksimum percobaan pengiriman |
| `TIME_SCALE` | `1` | Skala jeda retry; gunakan `0.2` untuk demo gangguan |

Jangan gunakan kredensial demo untuk lingkungan bersama atau produksi. Endpoint demo tidak menggunakan autentikasi dan ditujukan untuk lokal; jangan bind server ke jaringan publik.

## Menghentikan aplikasi dan troubleshooting

- **Menghentikan aplikasi:** tekan `Ctrl+C` di terminal `npm run dev`.
- **Menghentikan layanan Docker tanpa menghapus datanya:** jalankan `docker compose stop`.
- **Menjalankan lagi layanan Docker:** jalankan `docker compose up -d`.
- **Memeriksa status layanan:** jalankan `docker compose ps`.
- **Melihat log layanan:** jalankan `docker compose logs postgres rabbitmq`.
- **Koneksi database/broker gagal:** pastikan Docker Desktop aktif dan kedua service berstatus `healthy`; periksa juga `DATABASE_URL` dan `RABBITMQ_URL` di `.env`.
- **Port sudah dipakai:** ubah port yang bentrok di `.env`, lalu restart server. Pastikan URL browser memakai port yang sama.
- **Perubahan data demo masih terlihat setelah restart:** PostgreSQL dan RabbitMQ memakai volume Docker yang persisten. Restart server tidak menghapus data demo.

Perintah `docker compose down -v` menghapus volume dan data database lokal. Gunakan hanya jika memang ingin menghapus seluruh data demo; biasanya tidak diperlukan.
