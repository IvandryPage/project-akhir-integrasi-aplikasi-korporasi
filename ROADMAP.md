## Identitas

| Field | Isi |
|---|---|
| Kelompok | <XX> |
| Anggota | <5 nama + NIM> |
| Link video YouTube (Unlisted) | <https://youtu.be/...> |
| Tanggal rekaman | <YYYY-MM-DD> |
| Sub-CPMK | Sub-CPMK08 (CPMK02 → CPL03) |
| Studi kasus organisasi | Manna Kampus (dahulu Mirota Kampus), jaringan swalayan lokal di DIY. Organisasi nyata; arsitektur internal hipotetis [A][V]. |
| Skenario | A: Retail |
| Fokus utama | Pesanan online (app, web) dan WhatsApp masuk otomatis ke POS gerai tanpa input ulang, dan tidak hilang saat terjadi gangguan |

---

## 1. Executive Summary (1 halaman)

**Masalah.** Manna Kampus adalah swalayan lokal berusia 40 tahun dengan 10 gerai di DIY [F][P1][P7].
Pelanggan bisa memesan lewat aplikasi dan web MK Online, lalu memilih diantar atau diambil di gerai, dan boleh
membayar di kasir; poin MKMC dan kupon undian tetap berlaku [F][P3][P43]. Anggota kelompok mengalami sendiri
bahwa saat aplikasi dan web error, pesanan **gagal tercatat**. Pelanggan lalu dilayani lewat WhatsApp CS, dan
staf memasukkan daftar belanja **secara manual ke kasir** [F-PL]. Jadi ada dua masalah. Pertama, kanal online
tidak tangguh, sehingga pesanan hilang saat ada gangguan. Kedua, WhatsApp menjadi kanal pesanan bayangan yang selalu diketik
ulang. Akibatnya waktu staf terbuang, terjadi salah input, stok online dan fisik tidak sinkron, dan pengalaman
pelanggan buruk. Ulasan publik juga mengeluhkan pesanan online yang lama dan aplikasi yang sering error [F][P41][P3].
Selain itu, PP 33/2026 tentang PDP berlaku **16 Januari 2027** dengan denda sampai 2% pendapatan tahunan [F][P13][P14].

**Rekomendasi.** Bangun **Order Hub**: satu tempat pencatatan semua pesanan (app, web, WhatsApp, lalu marketplace)
dengan satu model pesanan kanonik. Pesanan diteruskan ke POS gerai lewat event bus dan adaptor POS, sehingga kasir
cukup **memindai kode pesanan**. Order Hub menerima pesanan walaupun POS atau modul stok sedang gangguan; pesanan
diantre dan dikirim ulang otomatis (Outbox, Retry, Circuit Breaker, DLQ). Arsitekturnya **Modular Monolith +
API Gateway + RabbitMQ** di cloud terkelola, bukan microservices di Kubernetes. Pilihan ini sesuai ukuran tim dan beban
(≈7,5 event/detik). Order-to-POS dibuktikan dulu di 1 gerai. Setelah itu fondasi lain (harga/promo, stok, loyalti,
data, PDP) dibangun bertahap dengan **Strangler Fig** dalam 4 fase selama 36 bulan.

| Ukuran (skenario realistis) | Nilai |
|---|---|
| Investasi 3 tahun (termasuk kontinjensi 10%) | **Rp4,42 miliar** |
| Manfaat 3 tahun | Rp4,34 miliar |
| ROI 3 tahun / 5 tahun | **−1,9%** / **+65,6%** |
| Titik balik modal | sekitar **bulan ke-37** |
| NPV 5 tahun (diskonto 10%) | **+Rp2,32 miliar** |
| Kebutuhan kas puncak | Rp1,61 miliar (akhir tahun ke-2) |
| Porsi manfaat yang terkait pesanan online/WhatsApp | **39,5%** (Rp1,71 miliar) |
| Titik impas volume (ROI 3 tahun = 0) | **≈367 pesanan online/hari** (asumsi dasar 330) |

**Pesan jujur untuk manajemen.** Menghilangkan input ulang saja bernilai kecil (≈16% manfaat). Nilai besar datang
dari platform di sekitarnya: stok akurat, rekonsiliasi, susut, dan risiko PDP. Order-to-POS adalah **pintu masuk dan
bukti nilai**. Angka volume pesanan masih tebakan, jadi **ukur 30 hari sebelum Fase 2**.

**Keputusan yang diminta:** (1) setujui Fase 1 dan MVP Order-to-POS (Rp1,58 miliar tahun pertama); (2) tunjuk
pemilik proses pesanan online/WhatsApp dan penanggung jawab PDP; (3) minta vendor POS membuka API atau akses data
untuk uji coba.

> **Catatan v2:** angka diperbarui dari model baru (Bagian 7). Masalah dirumuskan ulang dari pengalaman langsung
> sehingga cerita video dimulai dari kejadian nyata, bukan asumsi. Panjang dipangkas agar muat 1 halaman.
>
> **Untuk laporan:** uraikan kronologi pengalaman (tanggal, kanal yang dicoba, isi chat tanpa data pribadi staf),
> lalu kaitkan ke 6 *business drivers* EAI (Modul 1.1): efisiensi operasional, *single source of truth*, akselerasi
> *order-to-cash*, *customer experience* omnichannel, kepatuhan, dan skalabilitas.

---

## 2. As-Is Architecture Assessment

> **Status:** seluruh Bagian 2.1–2.3 adalah **hipotesis [A][V]** kecuali yang
> bertanda **[F]**, **[F-PL]**, atau **[F-OBS]**. Validasi dengan Lampiran B.

### 2.0 Profil organisasi (fakta publik)

| Item | Isi | Status |
|---|---|---|
| Badan usaha | PT Mirota Nayan, pendiri Siswanto Hendro Sutikno dan Nico Iskandar; berbentuk PT sejak 13 Mei 1983 | [F][P2] |
| Gerai Simanjuntak | Dibuka 13 Mei 1985 di Jl. C. Simanjuntak 70; titik awal pertumbuhan | [F][P2] |
| Usia | Manajemen menyebut 40 tahun pada 2025 | [F][P1] |
| Nama | Berganti dari Mirota Kampus ke Manna Kampus (2021) | [F][P3][P40] |
| Jumlah gerai | 10 gerai (2025) [P1][P7]. Halaman resmi lama menyebut 6 outlet/drop point (MK1–MK6, termasuk Imogiri) [P43]; selisih sumber perlu dikonfirmasi. Gerai teridentifikasi: Babarsari (MK1), Simanjuntak (MK2), Supeno (MK3), Palagan (MK4), Godean (MK5), Imogiri (MK6), Gondomanan, DM Baru 7 (Jl. Bantul Km 7), Kaliurang. Satu gerai lain perlu dicek. | [F][V][P1][P3][P4][P7][P43] |
| Pasar | Mahasiswa, anak kos, rumah tangga. Banyak gerai dekat kampus. | [F][P2][P6] |
| Program dan layanan online | Kartu member MKMC, undian BLBMBDR, promo Jumat. Aplikasi Manna Kampus dan MK Online: pesanan **diantar** (armada sendiri dalam area Ring Road, Rp2.000/km, atau ekspedisi) atau **diambil di drop point**; bayar lewat transfer, COD, atau **tunai/bayar di cabang**. Untuk pesanan online, **poin MKMC tetap dihitung dan kupon undian tetap didapat**. | [F][P1][P3][P42][P43] |
| Lini usaha lain | MK Cafe dan MK Fashion (data 2019; status sekarang belum jelas) | [F][V][P2] |
| Rating aplikasi | Google Play 4,0 dari 467 ulasan, 100 ribu+ unduhan; App Store 2,1 dari 52 rating (dibaca 26 Nov 2026). Selisih besar antar toko aplikasi perlu dijelaskan. | [F][P3][P41] |
| Kanal lain | Toko resmi di Tokopedia dan Blibli muncul di hasil pencarian. Isinya belum dibuka. | [F][V][P44][P45] |
| Riset akademik | Ada skripsi UPN "Veteran" Yogyakarta tentang pemodelan proses bisnis (BPI) aplikasi Manna Kampus. **Isinya belum dibaca kelompok. Baca dulu**; kemungkinan memuat alur pesanan As-Is. | [F][V][P46] |
| Catatan data | Satu esai menulis tahun pendirian 1950 [P39]. Dokumen ini memakai data resmi PR dan akta (1983/1985). | [F] |
| Kanal WhatsApp | Situs resmi memuat tautan "Hubungi Customer Service" ke WhatsApp (tombol mengambang dan footer). Dalam pengalaman anggota kelompok, kanal ini dipakai untuk menerima pesanan saat aplikasi error. | [F-OBS][P48]; [F-PL] |
| Klaim layanan | Beranda menjanjikan "Order 24 Jam, bisa order kapan saja" dan pengiriman *door to door* di Yogyakarta. Ekspektasi ini menaikkan kebutuhan ketersediaan (uptime) kanal online. | [F-OBS][P48] |
| Katalog online | Nama produk di web memuat kode 6 digit (contoh pola: "… 2 Lt - 023057"); ketersediaan hanya ditampilkan "In stock", tanpa jumlah dan tanpa pilihan gerai. Dugaan: kode berasal dari master barang back-office, dan stok online tidak per gerai. | [F-OBS][P48]; dugaan [A] |
| Registrasi akun | Formulir meminta nama, email, telepon, tanggal lahir, jenis kelamin. Persetujuan berupa satu kalimat: membuat akun berarti setuju dengan *Terms of Service*, *Privacy Policy*, dan *Refund Policy*. Tidak terlihat pilihan persetujuan terpisah per tujuan. | [F-OBS][P47] |
| Program undian | BLBMBDR berjalan sejak 2002; 1 kupon untuk tiap belanja Rp30.000 dan kelipatannya; berlaku di semua outlet **dan** belanja online (data periode 2020). | [F][P49] |

> **Catatan v2:** lima baris terakhir baru, dari observasi situs resmi pada 2 Desember 2026. Baris "Katalog online"
> penting untuk feasibility: bila kode 6 digit memang kode barang back-office, pemetaan SKU online ↔ barcode POS
> lebih mudah (skor Feasibility di 4.1a naik).

### 2.1 Inventory Aplikasi

Skala Health: **Hijau** = stabil dan ada dukungan. **Kuning** = jalan, tetapi sulit diubah. **Merah** = risiko tinggi.

| # | Aplikasi | Vendor/Tech (hipotesis) | Umur | Kritis? | Owner | Health | Status |
|---|---|---|---|---|---|---|---|
| 1 | POS kasir gerai (10 gerai) | Paket POS retail lokal atau semi-custom; database lokal per gerai | 5–10 thn | Ya | Operasional Toko | Kuning | [A][V] |
| 2 | Back-office pusat (pembelian, stok, harga) | Retail suite lokal; database pusat | 8–12 thn | Ya | Merchandising + Gudang | Kuning | [A][V] |
| 3 | Member card MKMC (poin, hadiah) | Modul atau aplikasi terpisah | 5–8 thn | Ya | Marketing | Kuning | [F ada][A detail] |
| 4 | Kupon undian BLBMBDR | Aturan kupon di POS; pengundian semi-manual | n/a | Sedang | Marketing + Legal | Kuning | [F ada][A detail] |
| 5 | Aplikasi Manna Kampus + MK Online (web) + admin + backend | App Android dan iOS, web MK Online; backend vendor (pengembang di Play Store: PT Mirota Nayan) | ≤5 thn (hak cipta 2021) | Ya (untuk pesanan online) | E-commerce / IT | Kuning (rating Play 4,0; App Store 2,1; ulasan melaporkan crash) | [F][P3][P41][V] |
| 6 | Pembayaran: EDC, QRIS, payment gateway | Bank acquirer dan penyedia jasa pembayaran | beragam | Ya | Keuangan | Hijau | [A] |
| 7 | Akuntansi dan pajak | Software akuntansi lokal | 8+ thn | Ya | Keuangan | Kuning | [A][V] |
| 8 | HRIS, absensi, payroll | Aplikasi SDM | ~5 thn | Sedang | SDM | Hijau | [A] |
| 9 | Gudang dan distribusi | Modul back-office dan Excel | n/a | Sedang | Gudang | Merah | [A][V] |
| 10 | Spreadsheet dan email (rencana promo, rekonsiliasi) | Excel / Google Sheets / WhatsApp | n/a | Ya (de facto) | Semua bagian | Merah (shadow IT) | [A] |
| 11 | Parkir, CCTV/NVR, jaringan gerai | Perangkat berdiri sendiri per gerai (mis. mesin karcis di Godean [F]) | beragam | Sedang | Fasilitas / IT | Kuning | [F sebagian][P4][A] |
| 12 | POS MK Cafe / MK Fashion | Belum diketahui | n/a | Rendah | Unit usaha | ? | [V] |
| 13 | Toko marketplace (Tokopedia, Blibli) dan dasbor penjual | Platform pihak ketiga | n/a | Sedang | E-commerce | Kuning | [F][V][P44][P45] |
| 14 | WhatsApp CS (nomor resmi di situs) | Aplikasi WhatsApp/WhatsApp Business di ponsel staf; daftar belanja dicatat manual | n/a | Ya (jalur cadangan pesanan) | Customer Service / E-commerce | Merah (tidak terintegrasi, tidak tercatat terstruktur) | [F-OBS][F-PL][A detail] |

> **Catatan v2:** baris 14 baru. WhatsApp CS adalah *shadow channel*: penting secara operasional tetapi tidak
> punya data terstruktur, tidak punya jejak audit, dan menyimpan data pribadi di ponsel staf (risiko PDP).

### 2.1a Business Capability Map (Level 0–2) dan Application Capability Matrix

> **Catatan v2:** bagian baru, menerapkan *Business Capability Modeling* (Modul 1.4) untuk mendeteksi redundansi,
> celah fungsional, dan *high coupling* sebelum memilih solusi.

```mermaid
flowchart TB
  L0["L0 Retail Manna Kampus"]
  L0 --> M["L1 Merchandising"]
  L0 --> S["L1 Penjualan Omnichannel"]
  L0 --> I["L1 Persediaan"]
  L0 --> C["L1 Pelanggan dan Loyalti"]
  L0 --> F["L1 Pembayaran dan Keuangan"]
  L0 --> D["L1 Analitik dan Pelaporan"]
  M --> M1["L2 Kelola produk dan barcode"]
  M --> M2["L2 Harga dan promo"]
  M --> M3["L2 Pembelian ke pemasok"]
  S --> S1["L2 Penjualan kasir"]
  S --> S2["L2 Pesanan app dan web"]
  S --> S3["L2 Pesanan WhatsApp"]
  S --> S4["L2 Pesanan marketplace"]
  S --> S5["L2 Fulfilment: picking, ambil, antar"]
  I --> I1["L2 Stok per gerai"]
  I --> I2["L2 Reservasi stok pesanan"]
  I --> I3["L2 Penerimaan dan opname"]
  C --> C1["L2 Member MKMC dan poin"]
  C --> C2["L2 Kupon undian BLBMBDR"]
  C --> C3["L2 Consent dan hak subjek data"]
  F --> F1["L2 Terima pembayaran"]
  F --> F2["L2 Rekonsiliasi"]
  F --> F3["L2 Akuntansi dan pajak"]
```

**Application Capability Matrix (L2 penting) [A][V]:** ● = mendukung penuh, ◐ = sebagian/manual, — = tidak ada.

| Kapabilitas L2 | POS | Back-office | MKMC | App/Web | WhatsApp CS | Excel | Temuan |
|---|---|---|---|---|---|---|---|
| Harga dan promo | ◐ (salinan lokal) | ● | — | ◐ (diisi admin) | — | ◐ | **Redundansi**: 3 tempat menyimpan harga |
| Stok per gerai | ● (lokal) | ◐ (terlambat) | — | ◐ ("In stock" saja) | — | ◐ | **Redundansi** + data tidak segar |
| Reservasi stok pesanan | — | — | — | — | — | — | **GAP**: penyebab risiko *overselling* |
| Pesanan app dan web | ◐ (diketik ulang? [V]) | — | — | ● | — | — | **High coupling manual** ke POS |
| Pesanan WhatsApp | ◐ (diketik ulang) [F-PL] | — | — | — | ◐ | — | **GAP**: tidak ada sistem pencatat |
| Member dan poin | ◐ | — | ● | ◐ (akun terpisah) | — | — | **Redundansi**: dua identitas pelanggan |
| Consent dan hak subjek | — | — | — | ◐ (satu kalimat setuju) [F-OBS] | — | — | **GAP** kepatuhan |
| Rekonsiliasi | — | ◐ | — | — | — | ● | Bergantung Excel (*shadow IT*) |

> **Untuk laporan:** jelaskan hierarki L0–L2, cara membaca matriks, dan bagaimana tiga jenis temuan (redundansi,
> gap, coupling) menjadi masukan langsung untuk Gap Analysis di Bagian 4.

### 2.2 Integration Map (as-is)

Hipotesis: **14 aplikasi, 16 alur data, tidak ada API gateway atau API terdokumentasi.** Alur dihubungkan oleh
batch, file, dan input manual.

**Kompleksitas point-to-point (Modul 1.1, 5.1).** Bila tiap aplikasi dihubungkan langsung satu sama lain, jumlah
koneksi potensial adalah:

$$
K_{P2P} = \frac{N(N-1)}{2} = \frac{14 \times 13}{2} = 91
$$

Saat ini baru 16 alur yang dipakai, tetapi **10 di antaranya manual**. Setiap kebutuhan baru, misalnya kanal
WhatsApp atau marketplace, menambah koneksi langsung ke POS, back-office, stok, dan loyalti. Dengan *hub*
(API Gateway + event bus), tiap aplikasi cukup punya **1 koneksi ke hub**, sehingga koneksi tumbuh linear
($K_{hub} = N = 14$).

| Alur | Dari → Ke | Isi data | Mekanisme (hipotesis) | Frekuensi | Risiko |
|---|---|---|---|---|---|
| F1 | POS → Back-office | Transaksi penjualan | Batch file / sinkron DB | Malam atau tiap jam | Stok pusat terlambat |
| F2 | Back-office → POS | Master barang, harga, promo | Batch push | Harian | Promo tidak seragam, telat |
| F3 | Back-office → Akuntansi | Jurnal penjualan/pembelian | Export CSV lalu unggah manual | Harian/mingguan | Salah input, tutup buku lambat |
| F4 | POS → MKMC | Poin per transaksi | Batch / lokal | Harian | Poin berbeda antar gerai |
| F5 | MKMC → POS | Saldo poin, hadiah | Lookup online | Real-time | Gagal saat jaringan putus |
| F6 | POS → Kupon undian | Kupon berdasar nilai belanja | Aturan lokal di POS | Per transaksi | Aturan beda antar gerai |
| F7 | Back-office → App | Harga dan stok produk | Manual / semi-manual | Harian | Stok online tidak akurat |
| F8 | App / MK Online → Gerai | Pesanan online, ambil di drop point atau antar | Dasbor admin, picking manual, **input ulang di kasir [V, laporan pengguna]** | Per pesanan | Salah input, antrean, stok tidak sinkron |
| F9 | App ↔ Payment gateway | Pembayaran online | API gateway pembayaran | Real-time | Rekonsiliasi manual |
| F10 | Gudang → Back-office | Penerimaan barang | Input manual | Harian | Stok salah |
| F11 | Supplier → Back-office | PO, faktur | Email / WhatsApp lalu input | Harian | Lambat, tidak terlacak |
| F12 | SDM → Akuntansi | Jurnal gaji | Manual | Bulanan | Salah jurnal |
| F13 | EDC/QRIS → Keuangan | Laporan settlement bank | Unduh lalu cocokkan di Excel | Harian | Selisih lambat terdeteksi |
| F14 | Back-office → Excel → Manajemen | Laporan penjualan | Manual | Harian/mingguan | Laporan lambat, beda versi |
| F15 | Marketplace → Back-office / POS | Pesanan dan pembayaran marketplace | Dasbor penjual; input manual [V] | Per pesanan | Stok ganda, lambat |
| F16 | WhatsApp CS → Gerai/POS | Daftar belanja pelanggan (teks bebas) | Chat dibaca staf, **diketik manual ke POS** | Per pesanan | Salah input; tidak tercatat; data pribadi di ponsel staf |

**Ringkasan:** 3 batch, **10 manual**, 2 real-time, 1 lokal (total 16). Tidak ada satu pun event stream, dan tidak
ada mekanisme yang menyimpan pesanan saat aplikasi gagal. [A][V][F-PL untuk F16]

```mermaid
flowchart LR
  subgraph G["Per gerai (10 gerai)"]
    POS["POS kasir<br/>DB lokal"]
    LOK["Parkir / CCTV<br/>berdiri sendiri"]
  end
  BO["Back-office pusat<br/>stok, harga, beli"]
  MK["Member MKMC"]
  KP["Kupon undian"]
  APP["App + Web MK Online<br/>+ admin"]
  WA["WhatsApp CS<br/>ponsel staf"]
  CUST["Pelanggan"]
  PAY["Payment gateway<br/>EDC / QRIS"]
  FIN["Akuntansi + pajak"]
  HR["HRIS / payroll"]
  WH["Gudang"]
  XLS["Excel"]
  POS -->|"F1 batch"| BO
  BO -->|"F2 batch"| POS
  POS -->|"F4 batch"| MK
  MK -->|"F5 lookup"| POS
  POS -->|"F6 lokal"| KP
  BO -.->|"F3 export manual"| FIN
  BO -.->|"F7 manual"| APP
  APP -.->|"F8 manual"| G
  CUST -->|"pesan"| APP
  CUST -.->|"app error, chat"| WA
  WA -.->|"F16 ketik ulang"| POS
  APP -->|"F9 API"| PAY
  WH -.->|"F10 manual"| BO
  HR -.->|"F12 manual"| FIN
  PAY -.->|"F13 manual"| FIN
  BO -.->|"F14 manual"| XLS
  XLS -.->|"F11 supplier"| BO
```

*Garis putus-putus = manual. Garis penuh = otomatis.*

> **Catatan v2:** F16 dan node WhatsApp ditambahkan. Rumus $\frac{N(N-1)}{2}$ dipakai untuk menunjukkan bahwa
> masalahnya bukan hanya jumlah koneksi hari ini, tetapi biaya setiap kanal baru di masa depan.

### 2.2a Alur pesanan (As-Is, fokus proyek)

> **Status:** fakta kuat: opsi antar/ambil, opsi bayar (transfer, COD, tunai di cabang), poin dan kupon tetap
> berlaku, pembatalan tidak bisa setelah "Diproses" [F][P3][P42][P43]; jalur WhatsApp manual [F-PL].
> Jalur "kasir mengetik ulang pesanan aplikasi yang berhasil" masih [V].

```mermaid
flowchart TD
  A["Pelanggan memesan<br/>App / Web"] --> Q{"Aplikasi / web<br/>berjalan?"}
  Q -->|"Ya"| B["Pesanan masuk<br/>dasbor admin MK Online"]
  Q -->|"Tidak: error"| X["Pesanan GAGAL tercatat<br/>(pengalaman langsung, F-PL)"]
  X --> W["Pelanggan menghubungi<br/>WhatsApp CS"]
  W --> W2["Staf meminta daftar belanja<br/>lewat chat"]
  W2 --> M["Staf / kasir MENGETIK MANUAL<br/>item ke POS (F-PL)"]
  B --> C{"Cara bayar dan serah"}
  C -->|"Transfer atau COD, antar"| D["Admin cek bukti transfer<br/>atau siapkan COD"]
  C -->|"Ambil di gerai,<br/>bayar di kasir"| E["Picker kumpulkan barang"]
  D --> E
  E --> F["Kasir mengetik ulang item ke POS<br/>(perlu diverifikasi, V)"]
  F --> G["Struk POS, poin MKMC,<br/>kupon undian, stok turun"]
  M --> G
  G --> H["Serah ke pelanggan atau kurir"]
  H --> I["Status pesanan ditutup<br/>manual (jika ada catatannya)"]
```

| Skenario | Kanal | Bayar | Pencatatan di POS | Risiko utama | Status |
|---|---|---|---|---|---|
| S1 | App/Web | COD, antar | Dicatat setelah uang disetor; poin dan kupon belum jelas | Telat tercatat; poin terlewat | [V] |
| S2 | App/Web | Transfer | Admin cek bukti transfer lalu catat penjualan | Salah cocok; rekonsiliasi manual | [V] |
| S3 | App/Web | Tunai di kasir | Kasir mengetik ulang item | Antrean, salah input, poin/kupon salah | [V] |
| **S5** | **App/Web error → WhatsApp** | Tunai/transfer | **Staf mengetik manual dari chat** | **Pesanan pertama hilang; data pribadi di chat; salah input; tidak ada jejak audit** | **[F-PL]** |
| S4 | Marketplace | Platform | Pesanan dari dasbor penjual dimasukkan manual | Stok ganda, lambat | [V] |

**Yang harus diukur (Lampiran E):**

| Metrik | Cara ukur | Dipakai di |
|---|---|---|
| Menit input ulang per pesanan (app dan WhatsApp terpisah) | Time-and-motion 20 pesanan per gerai pilot | Manfaat efisiensi (7.2) |
| Pesanan online dan WhatsApp per hari per gerai | Dasbor admin 30 hari; hitung chat pesanan di WhatsApp CS | Titik impas volume (7.4) |
| Frekuensi dan lama gangguan aplikasi/web | Catatan insiden TI; pemantauan *uptime* sederhana selama 30 hari | Target resiliensi (3.4) |
| Persentase pesanan salah atau retur | Data admin + wawancara kasir | Manfaat salah input |
| Waktu pesanan masuk sampai siap diambil | Cap waktu dasbor | Target C0 (3.1) |
| Pesanan batal karena stok kosong | Data admin | Manfaat stok tersedia |
| Selisih stok online vs fisik | Sampel opname 50 SKU | Manfaat stok tersedia |

### 2.2b Data Source Catalog, System of Record, dan Dependency Matrix

> **Catatan v2:** bagian baru, menerapkan Modul 2 (taksonomi sumber data, SoR, *dependency matrix*, 6 dimensi
> kualitas data). Tujuannya: **menentukan siapa pemilik kebenaran tiap data sebelum memilih alat** (Aturan Emas 1).

**Data Source Catalog [A][V]**

| Entitas | Jenis data | SoR sekarang | SoR target | Konsumen utama | Masalah kualitas (dimensi) |
|---|---|---|---|---|---|
| Produk / SKU / barcode | Master | Back-office (+ salinan di POS dan admin app) | Modul Produk (MDM ringan) di back-office | POS, App, Order Hub, Analitik | Barcode ganda (*Uniqueness*), atribut kosong (*Completeness*) |
| Harga dan promo | Master (berubah sering) | **Tersebar**: back-office, POS lokal, admin app | Modul Harga + Promo | POS, App, Analitik | Beda antar gerai (*Consistency*), promo telat (*Timeliness*) |
| Stok per gerai | Transaksional (state) | POS lokal per gerai; back-office terlambat | Modul Stok (SoR per atribut: kuantitas fisik = POS/edge; reservasi = Order Hub) | App, Order Hub, Restock | Stok online tidak segar (*Timeliness*), selisih opname (*Accuracy*) |
| Pesanan online | Transaksional | Backend app; **WhatsApp tidak tercatat** | **Order Hub** | POS, Stok, Loyalti, Pelanggan | Pesanan hilang saat error (*Completeness*) |
| Transaksi penjualan | Transaksional | POS | POS (**KEEP**) | Back-office, Loyalti, Keuangan | Terlambat ke pusat (*Timeliness*) |
| Member dan poin | Master | MKMC; akun app terpisah | Modul Pelanggan + Loyalti | POS, App, Analitik | Duplikat member (*Uniqueness*), nomor HP tidak valid (*Validity*) |
| Consent | Master | **Tidak ada** | Modul Consent | Semua yang memakai data pribadi | Tidak ada catatan (*Completeness*) |
| Gerai, drop point | Reference | Back-office / situs | Back-office | Semua | — |
| Mata uang, wilayah, metode bayar | Reference | Implisit di tiap sistem | Tabel referensi bersama (ISO 4217 IDR; kode wilayah Kemendagri) | Semua | Format beda (*Validity*) |

**Dependency Matrix (R = baca, RW = baca-tulis) [A][V]**

| Aplikasi ↓ / Entitas → | Produk | Harga | Stok | Pesanan | Penjualan | Member |
|---|---|---|---|---|---|---|
| POS | R | **RW** (override lokal) | **RW** | — | RW | R |
| Back-office | RW | **RW** | **RW** | — | R | — |
| App/Web + admin | R | **RW** (diisi admin) | **RW** (manual) | RW | — | **RW** |
| MKMC | — | — | — | — | R | **RW** |
| WhatsApp CS | — | — | — | (tidak tercatat) | — | (ponsel staf) |

**Konflik yang terdeteksi (istilah Modul 2.2):**

| Konflik | Di mana | Akibat | Solusi di To-Be |
|---|---|---|---|
| **Multiple SoR** | Harga (3 penulis), Member (2 penulis) | Harga beda antar gerai/kanal; dua identitas pelanggan | Satu SoR per entitas (modul Harga + Promo; modul Pelanggan) |
| **Race condition** | Stok: kasir menjual barang yang sama dengan pesanan online | *Overselling*, pesanan PARTIAL | Reservasi stok atomik di Order Hub + event `stock.moved` |
| **Cascading updates** | Perubahan promo harus dikirim ke POS, app, dan kupon | Promo setengah jalan | Event `promo.published` sekali, banyak konsumen (*publish-subscribe*) |
| **Cyclical dependency** | POS ↔ MKMC (F4, F5) | Gagal saat jaringan putus | Poin dihitung dari event `sale.completed`; lookup saldo di-cache di edge |

**Skor kualitas data awal (6 dimensi, perkiraan kelompok 0–100) [A][V]:**

| Domain | Completeness | Accuracy | Consistency | Timeliness | Uniqueness | Validity |
|---|---|---|---|---|---|---|
| Produk | 85 | 90 | 75 | 80 | 92 | 90 |
| Harga | 95 | 85 | **60** | **65** | 95 | 95 |
| Stok | 90 | **75** | 70 | **50** | 95 | 90 |
| Pesanan online | **70** (WhatsApp tidak tercatat) | 85 | 70 | 75 | 90 | 85 |
| Member | 80 | 80 | 70 | 85 | **75** | **75** |

> **Untuk laporan:** jelaskan perbedaan *master*, *reference*, dan *transactional data*; konsep **SoR pada level
> atribut** (contoh stok: kuantitas fisik vs reservasi); cara membaca R/RW; dan alasan tiap skor. Skor ini
> perkiraan dan harus diganti dengan hasil uji (Lampiran E).

### 2.3 Pain Points (3 teratas)

| # | Pain point | Dampak | Evidence |
|---|---|---|---|
| 1 | **Kanal pesanan online tidak tangguh.** Saat aplikasi/web error, pesanan tidak tersimpan sama sekali. Tidak ada antrean, tidak ada penyimpanan ulang, tidak ada jalur cadangan yang terstruktur. | Pesanan dan pendapatan hilang; pelanggan harus mengulang di kanal lain; reputasi turun. Bertentangan dengan janji "Order 24 Jam". | **[F-PL]** pesanan anggota kelompok gagal masuk saat app dan web error. **[F, ulasan]** "Aplikasi sering … error setiap kali dibuka", aplikasi crash saat mencari barang [P41][P3]. **[F-OBS]** klaim "Order 24 Jam" [P48]. Rating App Store 2,1 [P3]. |
| 2 | **Pesanan tidak masuk otomatis ke POS; WhatsApp menjadi kanal bayangan yang manual.** Staf mengetik ulang daftar belanja dari chat (dan diduga juga pesanan app) untuk struk, poin MKMC, kupon, dan pengurangan stok. **(Fokus proyek)** | Waktu staf terbuang; salah input barang, harga, jumlah; stok online dan fisik tidak sinkron; poin/kupon bisa terlewat; data pribadi tersimpan di chat ponsel staf tanpa kontrol. | **[F-PL]** staf meminta daftar belanja via WhatsApp dan memasukkannya manual ke kasir. **[F-OBS]** WhatsApp CS adalah kontak resmi [P48]. **[F]** pesanan app bisa dibayar di cabang dengan poin dan kupon tetap berlaku [P3][P43]. **[F, ulasan]** "order online sangat lama", refund 7–14 hari kerja [P41]. **[V]** input ulang untuk pesanan app yang berhasil. |
| 3 | **Harga, promo, dan stok terpecah per gerai dan per kanal (Multiple SoR); rekonsiliasi manual.** | Promo tidak seragam; stok online hanya "In stock"; hadiah poin habis tanpa terlihat; tutup buku dan refund lambat. | **[F, anekdot]** diskon barang yang sama berbeda antara Babarsari dan Godean [P4]. **[F-OBS]** stok online biner tanpa pilihan gerai [P48]. **[A]** ≈20.000 jam/tahun rekonsiliasi. **[F, ulasan]** refund 7–14 hari kerja [P41]. |

**Pain point tambahan:** (a) data pelanggan tersebar di MKMC, aplikasi, kupon undian, dan chat WhatsApp **tanpa
catatan persetujuan per tujuan dan tanpa ROPA** [F-OBS][P47][A] (dibahas di 2.4 dan 6.3); (b) antrean kasir
[F, anekdot][P5]; (c) tidak ada observabilitas, sehingga TI tidak tahu kapan aplikasi error sebelum pelanggan
mengeluh [A].

> **Catatan v2:** v1 menaruh semua masalah pesanan dalam satu baris. v2 memisahkan *ketahanan kanal* (pain 1)
> dari *integrasi ke POS* (pain 2) karena solusinya berbeda: pain 1 dijawab pola resiliensi Modul 7 (Timeout,
> Retry + Jitter, Circuit Breaker, Fallback) dan Outbox Modul 6; pain 2 dijawab adaptor kanal + Normalizer
> Modul 5 dan ACL Modul 6. Pain rekonsiliasi digabung dengan Multiple SoR karena akarnya sama.

### 2.3a Bukti (yang berhasil dikumpulkan)

**A. Pengalaman langsung anggota kelompok [F-PL]** (wajib dilengkapi sebelum dikumpulkan)

| Item | Isi |
|---|---|
| Siapa dan kapan | <nama anggota>, <tanggal dan jam kejadian> |
| Kanal yang dicoba | Aplikasi Manna Kampus <versi/OS> dan web MK Online; keduanya error (<pesan error, mis. gagal memuat/force close>) |
| Akibat | Pesanan tidak tercatat (tidak ada nomor pesanan / email konfirmasi) |
| Jalur cadangan | Menghubungi WhatsApp CS dari tautan di situs |
| Respons staf | Staf meminta daftar barang, lalu menyampaikan bahwa daftar itu akan dimasukkan ke kasir secara manual |
| Bukti | Tangkapan layar error dan chat. **Sembunyikan nomor HP dan nama staf**; simpan aslinya di folder privat kelompok |
| Keterbatasan | Satu kasus; belum diketahui apakah ini prosedur rutin atau hanya saat gangguan → validasi lewat wawancara (Lampiran B) |

**B. Ulasan toko aplikasi** (dari v1, tetap berlaku)

> Ulasan di toko aplikasi, **bukan Google Maps**. Dari ulasan yang terbaca (3 dari 467 di Play Store, 4 dari 52
> rating di App Store), tidak ada yang menyebut kasir atau input ulang. Ulasan ini bukti **tidak langsung**.
> Buka halaman aslinya dan cocokkan kutipan sebelum dipakai. Nama pengulas disingkat.

| Sumber | Pengulas, tanggal | Kutipan atau ringkasan | Kaitan dengan fokus | Status |
|---|---|---|---|---|
| Google Play [P41] | G.M., 6 Agu 2026 | "order online sangat lama. proses refund juga sangat lambat, bisa 7-14 hari kerja." | Proses pesanan lama dan refund lambat; konsisten dengan proses manual | [F] |
| Google Play [P41] | D.R.V., 4 Jan 2026 | Metode bayar terbatas, ongkir mahal, pilihan produk "incomplete or limited" (ringkasan) | Katalog online kurang lengkap (sinkron katalog/stok?) | [F] |
| Google Play [P41] | T.H., 3 Jan 2026 | Aplikasi sering menutup sendiri dan error setiap kali dibuka (ringkasan) | **Mendukung pain 1** (kanal tidak tangguh) | [F] |
| App Store [P3] | 4 ulasan | Alamat belum bisa diisi; aplikasi crash saat mencari barang; force close saat memilih alamat (ringkasan) | **Mendukung pain 1** | [F] |
| Google Maps | belum ada | tempel di Lampiran E | Bukti tambahan pola input ulang | [V] |

**C. Observasi situs resmi, 2 Desember 2026 [F-OBS]:** tautan WhatsApp CS [P48]; klaim "Order 24 Jam" [P48];
formulir registrasi dengan persetujuan tergabung [P47]; stok biner tanpa pilihan gerai [P48]. Saat diakses, situs
berjalan normal; gangguan bersifat sesekali dan perlu dipantau (metrik di 2.2a).

### 2.4 Compliance Gaps

| Regulasi | Status | Gap |
|---|---|---|
| UU PDP 27/2022 dan PP 33/2026 (terbit 16 Juli 2026, berlaku 16 Jan 2027) [F][P12][P13][P14][P15] | Belum siap [A][V] | **Persetujuan registrasi digabung** dengan ToS/Privacy/Refund Policy dalam satu kalimat, tanpa pilihan per tujuan [F-OBS][P47]; tanggal lahir dikumpulkan tanpa penjelasan tujuan (relevan untuk aturan data anak) [F-OBS]; data pelanggan di chat WhatsApp ponsel staf tanpa kontrol akses dan retensi [F-PL][A]; tidak ada ROPA dan DPIA; SOP kebocoran dan alur hak subjek (3×24 jam) belum ada; penunjukan petugas PDP belum jelas; perjanjian dengan prosesor (cloud, vendor app, POS) belum ditinjau |
| UU ITE dan PP 71/2019 (penyelenggara sistem elektronik) | Perlu dicek [V] | Pendaftaran PSE untuk aplikasi; standar keamanan sistem elektronik |
| PP 80/2019 (perdagangan melalui sistem elektronik) | Perlu dicek [V] | Informasi produk, syarat transaksi, layanan keluhan di aplikasi |
| UU 8/1999 Perlindungan Konsumen | Risiko sedang [V] | Konsistensi harga dan promo antar gerai dan aplikasi |
| Program undian berhadiah | Perlu dicek [V] | Izin atau pelaporan undian; syarat peserta; pengumuman pemenang (data pribadi) |
| Pembayaran (QRIS, kartu) | Hijau [A] | Jangan menyimpan data kartu (PAN); pakai acquirer/gateway; kontrol akses laporan settlement |
| Pajak dan pembukuan | Perlu dicek [V] | Retensi dokumen pembukuan (umumnya 10 tahun); jejak audit dari POS ke jurnal |
| SPBE | **Tidak berlaku** (organisasi swasta) | n/a |

> **Catatan hukum:** dokumen ini bukan nasihat hukum. Baris bertanda [V]
> perlu dikonfirmasi penasihat hukum.

> **Catatan v2:** baris PDP diperkuat dengan fakta yang bisa ditunjukkan (tangkapan layar formulir registrasi),
> bukan hanya asumsi. Tanggal PP 33/2026 dicek ulang ke PwC dan RSM [P14][P15].

---

## 3. To-Be Architecture Vision

### 3.0 Kerangka arsitektur: Zachman dan TOGAF ADM

> **Catatan v2:** bagian baru. Zachman (Modul 1.2) dipakai sebagai *checklist* agar tidak ada sudut pandang yang
> terlewat; TOGAF ADM (Modul 1.3) dipakai sebagai urutan kerja. Matriks dibatasi pada lingkup Order-to-POS agar
> tidak menjadi dokumen yang terlalu luas.

**Zachman Framework untuk lingkup Order-to-POS (4 perspektif × 6 interogatif):**

| Perspektif ↓ / Tanya → | What (data) | How (fungsi) | Where (lokasi) | Who (orang) | When (waktu) | Why (motivasi) |
|---|---|---|---|---|---|---|
| **Planner** (direksi) | Pesanan, produk, stok, member | Order-to-cash omnichannel | 10 gerai + kanal online | Pelanggan, kasir, CS | Jam buka gerai; "Order 24 Jam" | Pesanan tidak hilang; tanpa input ulang; patuh PDP |
| **Owner** (pemilik proses) | Model pesanan kanonik; status pesanan | Pesan → reservasi → picking → scan → bayar → poin/kupon | Gerai pilot Godean, lalu drop point | Pemilik proses pesanan online; CS; kepala gerai | Pesanan tampil di POS ≤10 detik | KPI: ≥98% pesanan tanpa input ulang |
| **Designer** (arsitek) | Skema JSON pesanan; event `order.*`; SoR per entitas (2.2b) | Order Hub + Saga orkestrasi + adaptor kanal | Cloud region Jakarta + edge per gerai | Peran RBAC: kasir, picker, CS, admin | SLA API p95; Retry/DLQ | Loose coupling; kepatuhan; resiliensi |
| **Builder** (insinyur) | PostgreSQL skema per modul + tabel outbox; BigQuery Medallion | Modul Pesanan, Stok, Harga; adaptor POS (ACL) dan WhatsApp | Cloud Run, VM RabbitMQ, mini-PC gerai | Keycloak (OIDC), OAuth2 client credentials | Antrean RabbitMQ; jadwal dbt | ADR di repositori |

**TOGAF ADM → bagian dokumen:** Preliminary dan A (Visi) = Bagian 1 dan 3.1 · B (Bisnis) = 2.1a · C (Data dan
Aplikasi) = 2.2b dan 3.3 · D (Teknologi) = 5 · E (Peluang dan Solusi) = 4.1 · F (Rencana Migrasi) = 4.2 dan 8 ·
G (Tata Kelola Implementasi) = 6 · H (Manajemen Perubahan) = 9.

### 3.1 Target Business Capabilities

Setelah integrasi, Manna Kampus **bisa** melakukan hal berikut. Sekarang belum bisa.

| # | Kapabilitas | Ukuran keberhasilan (target Fase 4) |
|---|---|---|
| C0 | **Order-to-POS tanpa input ulang.** Pesanan dari app, web, dan WhatsApp (marketplace menyusul di Fase 3) otomatis menjadi keranjang di POS gerai tujuan, lengkap dengan poin MKMC dan kupon undian. Kasir memindai kode pesanan. | ≥98% pesanan tanpa input ulang; selisih pesanan vs POS ≤0,1%; pesanan tampil di POS ≤10 detik |
| C1 | **Satu mesin harga dan promo.** Satu definisi promo dikirim ke semua gerai dan aplikasi. | Promo tampil di semua kanal ≤5 menit; selisih harga tak sah antar gerai = 0 |
| C2 | **Stok lintas gerai hampir real-time**, termasuk untuk aplikasi dan ambil di gerai. | Kesegaran stok ≤60 detik; kesesuaian stok vs opname ≥97% |
| C3 | **Pelanggan 360 dengan persetujuan.** Satu ID member untuk MKMC dan aplikasi. | Duplikat member ≤2%; 100% data pemasaran punya catatan consent |
| C4 | **Rekonsiliasi otomatis** POS ↔ bank/EDC ↔ buku besar. | Tutup buku harian selesai sebelum 06.00; selisih tak terjelaskan ≤0,1% |
| C5 | **Kasir tahan gangguan jaringan.** Gerai tetap jual saat internet putus. | Operasi offline ≥24 jam tanpa kehilangan transaksi |
| C6 | **Analitik mandiri dan saran restock.** Manajer lihat penjualan, margin, susut per gerai. | Dasbor harian; saran pemesanan ulang untuk kategori utama |
| C7 | **Kupon dan poin dengan jejak audit.** | Setiap kupon dan poin dapat dilacak ke transaksi |
| C8 | **PDP by design.** Hak subjek, consent, dan notifikasi kebocoran berjalan terstruktur. | Permintaan subjek data dijawab ≤3×24 jam |
| C9 | **Pesanan WhatsApp terstruktur.** Pesanan dari WhatsApp dicatat sekali di Order Hub (Fase 1: diisi CS lewat formulir; Fase 2: otomatis lewat WhatsApp Business Platform), lalu mengalir ke POS seperti pesanan lain. | ≥90% pesanan WhatsApp tercatat di Order Hub; 0 pesanan diketik langsung ke POS dari chat |
| C10 | **Kanal pesanan tahan gangguan.** Pesanan valid tetap diterima dan disimpan walau stok, POS, atau gerai sedang gangguan; gangguan terdeteksi sebelum pelanggan mengeluh. | 0 pesanan valid hilang; gangguan terdeteksi ≤5 menit; pelanggan mendapat status "diterima" dalam ≤2 detik |

### 3.2 Target Integration Pattern

| Pilihan | Alasan |
|---|---|
| **Hybrid: API-led (REST) + event-driven (RabbitMQ) + ELT**, dijalankan oleh **Modular Monolith** "Platform Omni" dan **store edge** per gerai | **API-led** untuk proses yang butuh jawaban langsung (buat pesanan, cek stok, scan kode pesanan). **Event-driven** agar satu kejadian (`order.created`, `sale.completed`) diterima banyak konsumen (stok, poin, analitik, keuangan) tanpa saling memanggil: ini *loose coupling* (Erl) dan menghindari rantai sinkron yang menurunkan ketersediaan secara perkalian. **ELT** untuk analitik karena tidak perlu real-time. **Modular Monolith** karena tim kecil dan domain belum stabil (Aturan Emas 5). **Store edge** karena gerai adalah titik pendapatan; kasir tidak boleh berhenti saat WAN putus. |

**Mengapa rantai sinkron dihindari (Modul 6.3).** Bila pembuatan pesanan memanggil 4 komponen secara berurutan dan
masing-masing punya ketersediaan 99,9%, ketersediaan gabungan menjadi:

$$
A_{total} = 0{,}999^{4} \approx 99{,}6\%
$$

Itu ≈2,9 jam gangguan per bulan, bukan 43 menit. Karena itu Order Hub hanya menyimpan pesanan + outbox secara
sinkron (1 komponen), lalu sisanya diproses asinkron.

**Mengapa bukan ESB penuh, bukan microservices penuh, bukan big-bang.** ESB terpusat menjadi titik gagal tunggal
dan mahal dioperasikan (Modul 5: "ESB adalah jalan tol, bukan gudang logika bisnis"). Microservices penuh untuk tim
3 orang berisiko menjadi **distributed monolith** (Modul 6.1; Hukum Conway: 1 tim → 1 unit deploy). Big-bang
berisiko menghentikan penjualan. Modul di dalam monolith tetap dipisah per **bounded context** dengan skema DB
sendiri, sehingga bisa diekstrak menjadi layanan terpisah bila pemicunya muncul (lihat 5.3).

**Bounded context dan context mapping (Modul 6.2):**

| Bounded context | Bahasa bersama (*ubiquitous language*) | Relasi dengan konteks lain |
|---|---|---|
| Pesanan (Order Hub) | pesanan, kode ambil (*pickup code*), status, kanal | **Customer-Supplier** ke Stok (Pesanan = customer) |
| Stok | stok fisik, reservasi, mutasi | **Published Language** lewat event `stock.moved` |
| Harga + Promo | harga dasar, promo, periode | **Open Host Service** (API harga) |
| Pelanggan + Loyalti + Consent | member, poin, kupon, persetujuan | **Customer-Supplier** ke POS untuk poin |
| POS lama (legacy) | struk, PLU, shift | **Anti-Corruption Layer** di adaptor edge; Platform Omni tidak memakai model data POS |
| WhatsApp / marketplace | chat, katalog pihak ketiga | **Conformist** ke API pihak ketiga, dibungkus adaptor kanal |

**Pola Enterprise Integration Patterns yang dipakai (Modul 5.2) [P22]:**

| Pola EIP | Dipakai di | Alasan |
|---|---|---|
| **Channel Adapter + Message Translator** | Adaptor app/web, WhatsApp, marketplace | Tiap kanal punya format sendiri; diterjemahkan ke model kanonik |
| **Normalizer → Canonical Data Model** | Semua pesanan menjadi satu skema `Order v1` (JSON Schema) | Konsumen hanya mengenal satu format; kanal baru tidak mengubah POS |
| **Command Message / Event Message** | `CreateOrder` (perintah) vs `order.created` (kejadian) | Membedakan "tolong lakukan" dan "sudah terjadi" |
| **Content-Based Router** | Topic exchange RabbitMQ, routing key `order.created.<store_id>` | Pesanan hanya dikirim ke antrean gerai tujuan |
| **Recipient List / Publish-Subscribe** | `sale.completed` ke Stok, Loyalti, Keuangan, Analitik | Satu kejadian, banyak konsumen |
| **Scatter-Gather** | Cek ketersediaan barang di beberapa gerai terdekat | Pelanggan memilih gerai ambil yang stoknya ada |
| **Content Enricher** | Adaptor POS menambah PLU/barcode POS dari master produk | POS hanya mengenal kode lokalnya |
| **Content Filter** | Event ke analitik membuang nama dan nomor HP, menyisakan `member_id_hash` | Minimalisasi data (UU PDP) |
| **Request-Reply + `correlationId`** | Adaptor POS membalas `order.posted_to_pos` dengan `correlationId = order_id` | Order Hub tahu pesanan mana yang sudah masuk POS |
| **Idempotent Receiver** | Adaptor POS, Loyalti, Stok menyimpan `event_id` yang sudah diproses | Standar *at-least-once* + idempotensi |
| **Competing Consumers** | Beberapa worker notifikasi dan stok membaca antrean yang sama | Skala saat promo Jumat |
| **Dead Letter Channel (DLQ)** | Pesan yang gagal setelah N kali retry | Mencegah *head-of-line blocking*; bisa diperiksa dan diputar ulang |
| **Messaging Gateway** | Library bus di dalam Platform Omni | Kode bisnis tidak bergantung langsung pada RabbitMQ |

**Pola lain:** Strangler Fig [P25]; Transactional Outbox (Modul 6.4); CDC atau polling untuk DB lama; store-and-forward
di edge; mesin status pesanan + **Saga orkestrasi** (3.3c); event envelope CloudEvents + kontrak OpenAPI/AsyncAPI [P37].

**Pola yang sengaja tidak dipakai:** Claim Check (payload pesanan kecil, <10 KB); Saga koreografi (alur pesanan
butuh satu tempat yang tahu status lengkap); Shared Database antar modul (anti-pattern Modul 6.1).

### 3.3 Target Architecture Diagram

```mermaid
flowchart TB
  subgraph CH["Kanal"]
    APP["App Manna Kampus"]
    WEB["Web MK Online"]
    WA["WhatsApp<br/>(Business Platform)"]
    MP["Marketplace<br/>(Fase 3, V)"]
    BOF["Konsol staf / CS"]
  end
  subgraph EDGE["Gerbang"]
    GW["API Gateway APISIX<br/>OAuth2/JWT, rate limit,<br/>validasi skema, Idempotency-Key"]
    IAM["Keycloak<br/>(OIDC)"]
  end
  subgraph OMNI["Platform Omni: Modular Monolith (Cloud Run)"]
    ORD["Modul Pesanan<br/>(Order Hub + Saga)"]
    INV["Modul Stok<br/>(reservasi)"]
    PR["Modul Harga + Promo"]
    CUS["Modul Pelanggan,<br/>Loyalti, Consent"]
    ADP["Adaptor kanal<br/>(Translator / Normalizer)"]
    DB[("PostgreSQL<br/>skema per modul<br/>+ tabel outbox")]
  end
  BUS["RabbitMQ<br/>topic exchange, DLQ, Streams"]
  subgraph ST["Store edge (tiap gerai)"]
    ACL["Adaptor POS (ACL)<br/>Idempotent Receiver<br/>antrean lokal (Shovel)"]
    POS["POS lama"]
  end
  subgraph LEG["Sistem lama"]
    LBO["Back-office"]
    MKMC["MKMC"]
  end
  subgraph DP["Platform data"]
    BR["Bronze (raw)"]
    SI["Silver (bersih)"]
    GO["Gold (star schema)"]
    BI["Dasbor BI"]
  end
  OBS["OpenTelemetry → Grafana<br/>(log, metrik, trace)"]
  APP --> GW
  WEB --> GW
  BOF --> GW
  WA --> ADP
  MP -.-> ADP
  GW --- IAM
  GW --> ORD
  GW --> INV
  GW --> PR
  GW --> CUS
  ADP --> ORD
  ORD --- DB
  INV --- DB
  PR --- DB
  CUS --- DB
  DB -->|"outbox relay"| BUS
  BUS -->|"order.created.MKx"| ACL
  ACL --> POS
  ACL -->|"sale.completed"| BUS
  BUS --> INV
  BUS --> CUS
  LBO -->|"ACL / CDC"| BUS
  MKMC -->|"ACL"| CUS
  BUS --> BR
  LBO -->|"incremental"| BR
  BR --> SI --> GO --> BI
  OMNI -.-> OBS
  GW -.-> OBS
  ACL -.-> OBS
```

> **Catatan v2:** v1 menggambar 6 layanan terpisah di Kubernetes. v2 menyatukannya menjadi satu unit deploy dengan
> modul berbatas jelas. Komponen di diagram berkurang, tetapi semua pola integrasi tetap ada. Katalog data tidak
> digambar karena baru masuk di Fase 4.

#### 3.3a Alur kritis 1: Order-to-POS (pesan online, ambil di gerai, tanpa input ulang)

```mermaid
sequenceDiagram
  participant C as Pelanggan (App/Web)
  participant G as API Gateway
  participant O as Modul Pesanan
  participant I as Modul Stok
  participant DB as PostgreSQL + outbox
  participant B as RabbitMQ
  participant E as Adaptor POS (edge)
  participant K as Kasir (POS)
  C->>G: POST /v1/orders (Idempotency-Key: UUID, traceparent)
  G->>G: Validasi JWT, rate limit, JSON Schema
  G->>O: teruskan
  O->>I: reservasi stok gerai X (timeout 300 ms)
  I-->>O: OK + reservation_id
  O->>DB: simpan pesanan + event order.created (1 transaksi)
  O-->>C: 201 Created, order_id, status CREATED
  DB-->>B: outbox relay: order.created.MK5
  B->>E: order.created (routing per gerai)
  E->>E: Idempotent Receiver, Content Enricher (PLU POS)
  E-->>B: order.posted_to_pos (correlationId = order_id)
  Note over E,K: Picker menyiapkan barang, status READY, pelanggan diberi kode ambil
  C->>K: Tunjukkan kode ambil (QR)
  K->>E: Scan kode, POS memuat keranjang tertahan
  K->>K: Bayar (bila di kasir), struk, poin MKMC, kupon BLBMBDR
  E->>B: sale.completed (order_id)
  B->>O: Tutup pesanan (COMPLETED)
  B->>I: Stok final, lepas reservasi
```

#### 3.3b Alur kritis 2: saat terjadi gangguan (kasus yang dialami kelompok)

```mermaid
sequenceDiagram
  participant C as App / Web
  participant G as API Gateway
  participant O as Modul Pesanan
  participant I as Modul Stok
  participant B as RabbitMQ
  participant E as Adaptor POS (gerai)
  participant DLQ as Dead Letter Queue
  C->>G: POST /v1/orders (Idempotency-Key K1)
  G->>O: teruskan
  O->>I: reservasi stok
  I--xO: timeout (modul stok lambat)
  O->>O: Circuit Breaker OPEN, Fallback: status PENDING_STOCK
  O-->>C: 202 Accepted, order_id, "pesanan diterima, sedang dikonfirmasi"
  C->>G: kirim ulang karena jaringan putus (Idempotency-Key K1 sama)
  G-->>C: 202 yang sama (tidak ada pesanan ganda)
  O->>I: retry dengan exponential backoff + jitter (HALF-OPEN)
  I-->>O: OK
  B->>E: order.created
  E--xB: gerai offline
  B->>B: retry 1s, 2s, 4s, ... (maks 6 kali)
  B->>DLQ: pindah ke DLQ, alert ke TI
  Note over E,DLQ: Setelah gerai online, pesan diputar ulang dari DLQ, Idempotent Receiver mencegah duplikat
```

**Jalur cadangan bila aplikasi itu sendiri error (frontend crash).** Pola di atas melindungi pesanan yang sudah
sampai ke gateway. Bila aplikasi di ponsel crash sebelum mengirim, maka: (1) keranjang disimpan lokal dan dikirim
ulang dengan `Idempotency-Key` yang sama; (2) halaman status menampilkan gangguan; (3) pelanggan diarahkan ke
**WhatsApp atau formulir web ringan yang menulis ke Order Hub yang sama**, sehingga pesanan tetap tercatat
terstruktur dan **tidak kembali ke pengetikan manual di POS**.

#### 3.3c Alur kritis 3: pesanan WhatsApp

| Tahap | Fase 1 (bulan 0–3): cepat dan murah | Fase 2 (bulan 3–9): otomatis |
|---|---|---|
| Masuk | Chat tetap diterima CS seperti sekarang | Webhook WhatsApp Business Platform (Cloud API lewat BSP) |
| Pencatatan | CS mengisi **formulir pesanan di Konsol Staf** (memilih SKU dari katalog, bukan mengetik bebas) → `POST /v1/orders` dengan `channel = whatsapp` | Pelanggan memilih barang lewat pesan katalog/formulir di WhatsApp; **adaptor WhatsApp** (Message Translator) mengubahnya ke `Order v1` |
| Ke POS | Sama dengan app: event `order.created` → adaptor POS → kasir scan kode | Sama |
| Konfirmasi | CS mengirim kode ambil ke pelanggan | Pesan template otomatis berisi kode ambil dan status |
| Data pribadi | Chat tetap di ponsel staf (risiko tersisa, dicatat di DPIA) | Chat tersimpan di sistem dengan kontrol akses dan retensi |

> **Catatan v2:** Fase 1 sengaja tidak memakai chatbot. Mengganti "ketik ke POS" dengan "pilih SKU di formulir
> Order Hub" sudah menghapus input ulang di kasir dengan biaya hampir nol. Ini *quick win* yang sesuai Aturan
> Emas 5.

#### 3.3d Saga orkestrasi pesanan (Modul 6.4)

| Langkah | Aksi | Kompensasi bila langkah berikutnya gagal |
|---|---|---|
| 1 | Buat pesanan (CREATED) | Batalkan pesanan (CANCELLED) |
| 2 | Reservasi stok di gerai tujuan | Lepas reservasi (`stock.released`) |
| 3 | Pembayaran online (bila dipilih) | Refund otomatis lewat payment gateway |
| 4 | Kirim ke POS gerai (POSTED_TO_POS) | Hapus keranjang tertahan di POS |
| 5 | Penjualan selesai di POS (`sale.completed`) | Retur penjualan di POS (proses standar retur) |

Orkestrator adalah **Modul Pesanan** (mesin status di 4.2a). Orkestrasi dipilih, bukan koreografi, karena CS dan
pelanggan perlu satu tempat untuk melihat status lengkap pesanan.

#### 3.3e Kontrak API inti (Modul 3–4)

| Method dan resource | Fungsi | Safe / Idempotent | Status sukses |
|---|---|---|---|
| `POST /v1/orders` | Buat pesanan (wajib header `Idempotency-Key`) | Tidak / ya, lewat kunci | 201 Created, atau 202 Accepted saat fallback |
| `GET /v1/orders/{orderId}` | Lihat status pesanan | Ya / ya | 200 |
| `GET /v1/stores/{storeId}/orders?status=READY` | Daftar pesanan siap di gerai | Ya / ya | 200 |
| `GET /v1/pickups/{pickupCode}` | Adaptor POS memuat keranjang dari kode ambil | Ya / ya | 200 |
| `POST /v1/orders/{orderId}/cancellations` | Ajukan pembatalan | Tidak / ya, lewat kunci | 202 |
| `GET /v1/products/{sku}/availability?stores=MK1,MK5` | Cek stok beberapa gerai (Scatter-Gather) | Ya / ya | 200 |

Contoh error mengikuti **RFC 7807** `application/problem+json` (diperbarui oleh RFC 9457, format sama) [P53];
tidak boleh memakai `200 OK` untuk error:

```json
{
  "type": "https://api.mannakampus.example/problems/out-of-stock",
  "title": "Stok tidak cukup",
  "status": 409,
  "detail": "SKU 023057 tersisa 1 di gerai MK5, diminta 3.",
  "instance": "/v1/orders",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

Potongan **JSON Schema** model pesanan kanonik (Draft 2020-12), divalidasi di gateway dan di konsumen:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://api.mannakampus.example/schemas/order/v1",
  "type": "object",
  "required": ["channel", "storeId", "lines", "paymentMethod"],
  "properties": {
    "channel": { "enum": ["app", "web", "whatsapp", "tokopedia", "blibli"] },
    "storeId": { "type": "string", "pattern": "^MK[0-9]{1,2}$" },
    "customerRef": { "type": "string", "description": "ID member atau hash; tanpa nama/HP" },
    "lines": {
      "type": "array", "minItems": 1,
      "items": {
        "type": "object", "required": ["sku", "qty"],
        "properties": { "sku": { "type": "string" }, "qty": { "type": "integer", "minimum": 1 } }
      }
    },
    "paymentMethod": { "enum": ["pay_at_store", "transfer", "qris", "cod"] }
  }
}
```

> **Untuk laporan:** jelaskan 6 batasan REST (Fielding) dan contohnya di API ini (*stateless*: tiap request membawa
> JWT; *uniform interface*: kata benda jamak + method HTTP; *cacheable*: `GET availability` boleh di-cache 30 detik);
> mengapa REST, bukan SOAP/gRPC/GraphQL (5.3); dan bagaimana `Idempotency-Key` mencegah pesanan ganda.

#### 3.3f Integrasi analitis: ELT dengan Medallion (Modul 8)

| Lapisan | Isi | Cara masuk |
|---|---|---|
| **Bronze** (raw, *append-only*) | Event bus (`order.*`, `sale.completed`, `stock.moved`) apa adanya; ekstrak back-office | Event: sink terjadwal per 15 menit. Back-office: **incremental high-water mark** (`updated_at`). POS: CDC bila vendor mengizinkan |
| **Silver** (bersih) | Deduplikasi `event_id`, SKU diseragamkan, tipe data benar | Model dbt + uji (*not_null*, *unique*, *relationships*); baris gagal masuk **tabel karantina** (*fail fast, fail loud*) |
| **Gold** (mart) | Star schema: `fact_sales`, `fact_online_order`, `dim_product` (**SCD Type 2** untuk riwayat harga/kategori), `dim_member` (**SCD Type 2** untuk tier), `dim_store`, `dim_date` | Model dbt; dasbor BI |

Alasan ELT, bukan ETL: data mentah tersimpan dulu sehingga transformasi bisa diulang saat aturan berubah (*schema
drift*). Lambda dan Kappa tidak dipakai: tidak ada kebutuhan *stream processing*; kesegaran 15 menit cukup.

**Katalog event inti** (nama dan isi dikunci lewat AsyncAPI):

| Event | Pemilik | Konsumen utama |
|---|---|---|
| `sale.completed` | POS / edge | Stok, Loyalti, Keuangan, Analitik |
| `stock.moved` | Stok | Pesanan omni, Analitik, Restock |
| `price.changed`, `promo.published` | Harga + Promo | Edge, Aplikasi, Analitik |
| `member.points_accrued` | Loyalti | Aplikasi, Analitik |
| `consent.changed` | Pelanggan | Semua layanan yang memakai data pribadi |
| `order.created`, `order.ready`, `order.posted_to_pos`, `order.completed`, `order.cancelled` | Order Hub | Edge/POS, Stok, Loyalti, Aplikasi |
| `order.posted_to_pos`, `order.failed_to_post` | Adaptor POS | Order Hub, Observabilitas |
| `stock.reserved`, `stock.released` | Stok | Order Hub, Aplikasi |

Contoh envelope (CloudEvents):

```json
{
  "specversion": "1.0",
  "id": "evt-20270412-0007-000123",
  "type": "id.mannakampus.sale.completed.v1",
  "source": "/store/MK5/pos/03",
  "time": "2027-04-12T10:15:30+07:00",
  "datacontenttype": "application/json",
  "data": { "receipt_no": "MK5-03-000123", "lines": [ { "sku": "8991234567890", "qty": 2, "price": 12500 } ], "member_id_hash": "b7f1…", "total": 25000 }
}
```

**Hitungan beban (right-sizing)** [A]:

| Ukuran | Nilai | Cara hitung |
|---|---|---|
| Transaksi per hari (semua gerai) | ≈15.000 (≈1.500 per gerai) | Rp700 miliar ÷ 365 ÷ rata-rata keranjang Rp128 ribu |
| Event per hari | ≈180.000 | 12 event per transaksi |
| Event per detik saat puncak | **≈7,5** | 15% event harian dalam 1 jam |
| Beban 10× pertumbuhan | ≈75 per detik | |
| Data penjualan mentah | ≈11 GB per tahun | 8 baris × 250 byte × 15.000 × 365 |

Beban ini **kecil**. Itu sebabnya broker ringan (RabbitMQ) cukup dan Kafka tidak dipilih (Bagian 5.3).

### 3.4 Non-Functional Targets

| NFR | Target |
|---|---|
| Latensi API (p95), baca (harga, stok, member) | < 200 ms |
| Latensi API (p95), tulis (pesanan, reservasi) | < 500 ms |
| Transaksi di kasir (lokal ke edge) | < 300 ms |
| Uptime platform pusat | 99,9% (≈43,8 menit per bulan) |
| Uptime kasir per gerai (jam buka) | 99,95% berkat edge |
| Operasi offline gerai | ≥ 24 jam tanpa kehilangan transaksi |
| RTO / RPO platform pusat | 1 jam / 5 menit |
| RTO / RPO analitik | 8 jam / 24 jam |
| Kesegaran data stok lintas gerai | < 60 detik |
| Propagasi promo ke semua kanal | ≤ 5 menit |
| Pesanan online tampil di POS gerai | ≤ 10 detik |
| Pesanan ganda atau hilang | 0 (idempotency key + rekonsiliasi harian) |
| Kesegaran analitik | ≤ 15 menit |
| Tutup buku harian otomatis | Selesai sebelum 06.00 |
| Kapasitas rancangan | 100 event/detik (>10× beban puncak) |
| Perbaikan kerentanan kritis | ≤ 14 hari |
| Respon hak subjek data | ≤ 3×24 jam |
| Biaya cloud | ≤ 0,1% pendapatan |
| Pesanan valid hilang saat komponen hilir gangguan | 0 (Outbox + DLQ + replay) |
| Waktu respons ke pelanggan saat fallback | ≤ 2 detik (202 Accepted) |
| Deteksi gangguan kanal (alert) | ≤ 5 menit |
| Error rate API saat uji beban (k6, 10× puncak) | < 1% |
| Pesanan WhatsApp tercatat di Order Hub | ≥ 90% (akhir Fase 2) |

> **Catatan v2:** lima baris terakhir baru, langsung menjawab pain 1 dan pain 2. Angka p95 < 200 ms untuk baca
> mengikuti standar SLA gateway di Modul 3.4.

---

## 4. Gap Analysis & Migration

### 4.1 Gap Matrix

**A. Status aset aplikasi (TOGAF Gap Analysis, Modul 1.3)**

| # | Aplikasi / aset As-Is | Status | Tindakan |
|---|---|---|---|
| 1 | POS kasir gerai | **KEEP** (dibungkus ACL) | Tidak diganti; diberi adaptor di edge. Ganti hanya bila vendor menolak opsi A–C (4.2a) |
| 2 | Back-office pusat | **CHANGE** | Tetap SoR produk; fungsi harga/promo dan stok dipindah bertahap ke modul baru (Strangler Fig) |
| 3 | MKMC | **CHANGE** | Dibungkus ACL; poin dihitung dari event `sale.completed`; digabung dengan akun aplikasi |
| 4 | Kupon undian BLBMBDR | **CHANGE** | Aturan kupon (Rp30.000 per kupon) dipusatkan; jejak audit per transaksi |
| 5 | Aplikasi + web MK Online | **CHANGE** | Tetap jadi kanal depan; backend memanggil Order Hub lewat API; aturan kirim ulang dengan `Idempotency-Key` |
| 6 | Payment gateway / EDC / QRIS | **KEEP** | Tambah adaptor rekonsiliasi |
| 7 | Akuntansi dan pajak | **KEEP** | Jurnal otomatis dari event (Fase 3) |
| 8 | HRIS / payroll | **KEEP** | Di luar lingkup integrasi inti |
| 9 | Gudang (modul + Excel) | **CHANGE** | Penerimaan barang lewat modul Stok (Fase 3) |
| 10 | Spreadsheet rekonsiliasi dan laporan | **RETIRE** | Diganti dasbor dan rekonsiliasi otomatis |
| 11 | Alur file/batch harga dan transaksi (F1, F2, F7) | **RETIRE** | Dimatikan setelah event bus stabil (Fase 3) |
| 12 | Pengetikan manual pesanan dari chat WhatsApp ke POS (F16) | **RETIRE** | Diganti formulir Order Hub (Fase 1) lalu WhatsApp Business Platform (Fase 2) |
| 13 | Order Hub + model pesanan kanonik | **GAP** | Dibangun baru (Fase 1) |
| 14 | Reservasi stok, Consent, observabilitas, API gateway, event bus | **GAP** | Dibangun baru (Fase 1–2) |

**B. Gap kategori arsitektur**

| # | Kategori As-Is | Kategori To-Be | Gap Action |
|---|---|---|---|
| 1 | Batch/file dan input manual antar sistem | API Gateway + event bus | Pindahkan per alur sesuai skor prioritas (4.1a) |
| 2 | Pesanan hilang saat aplikasi error; WhatsApp manual | Order Hub tahan gangguan + adaptor kanal | Outbox, Retry + Jitter, Circuit Breaker, DLQ; formulir WhatsApp di Fase 1 |
| 3 | DB lokal per gerai tanpa sinkron kuat | Store edge + modul pusat | Pasang edge node di gerai pilot; uji offline 24 jam |
| 4 | Akses langsung ke DB bersama (back-office) | Skema DB per modul + API | Strangler Fig per bounded context: Pesanan → Harga+Promo → Stok → Loyalti |
| 5 | Laporan manual di Excel | ELT Medallion ke BigQuery | Ekstrak inkremental + model dbt penjualan dan stok |
| 6 | Data member terpisah (MKMC, app, kupon, chat) | Modul Pelanggan + Loyalti + Consent | Gabung ID member; hapus duplikat; kumpulkan consent per tujuan |
| 7 | Tidak ada katalog dan lineage | dbt docs (Fase 2), OpenMetadata (Fase 4) | Lineage dari dbt dulu; katalog penuh setelah sumber data > 10 |
| 8 | Tidak ada observabilitas | OpenTelemetry + Grafana | Pasang di gateway, Platform Omni, dan edge sejak Fase 1 |
| 9 | Akses sistem per akun lokal | SSO Keycloak + RBAC/ABAC | Pindahkan staf dan admin; MFA untuk admin |
| 10 | Tanpa ROPA, DPIA, SOP kebocoran | Tata kelola PDP berjalan | ROPA v0, 3 DPIA, SOP kebocoran, saluran hak subjek |
| 11 | Backup tidak teruji | 3-2-1 + latihan pemulihan | Backup tak dapat diubah; uji restore tiap kuartal |
| 12 | Keputusan arsitektur tidak tercatat | Review board + ADR | Template ADR; rapat dua mingguan |

### 4.1a Skor prioritas integrasi (Modul 2.3)

$$
\text{Prioritas} = \text{Business Value (1–5)} \times \text{Feasibility (1–5)}
$$

Aturan gelombang dari materi: skor **≥ 20 → Gelombang 1**; **9–19 → Gelombang 2**; **< 9 → ditunda** sampai data
dibersihkan. Skor adalah penilaian kelompok [A]; alasan tiap angka ditulis agar bisa dibela.

| Alur | BV | Feas. | Skor | Gelombang | Alasan singkat |
|---|---|---|---|---|---|
| F8 Pesanan app/web → POS | 5 | 4 | **20** | 1 | Fokus proyek; feasibility tinggi karena ada opsi C (scan barcode) bila vendor tidak punya API |
| F16 WhatsApp → POS | 4 | 5 | **20** | 1 | Formulir Order Hub murah dan tidak bergantung vendor |
| F2 Harga/promo → POS dan app | 5 | 4 | **20** | 1 | Mengatasi Multiple SoR harga; data sudah ada di back-office |
| F14 Laporan penjualan → dasbor | 4 | 5 | **20** | 1 | *Quick win* ELT; cukup replika baca |
| F7 Stok → app | 5 | 3 | 15 | 2 | Butuh modul Stok dan edge dulu |
| F1 Transaksi POS → pusat | 4 | 4 | 16 | 2 | Bergantung akses data POS |
| F9 App ↔ payment gateway | 3 | 5 | 15 | 2 | Sudah API; tinggal rekonsiliasi |
| F4/F5 POS ↔ MKMC | 4 | 3 | 12 | 2 | Siklus dependensi; perlu ACL |
| F13 EDC/QRIS → keuangan | 4 | 3 | 12 | 2 | Format laporan bank beragam |
| F3 Back-office → akuntansi | 3 | 3 | 9 | 2 | Bernilai, tetapi tidak mendesak |
| F15 Marketplace → POS | 3 | 3 | 9 | 2 (Fase 3) | Keberadaan toko masih [V] |
| F6 POS → kupon | 2 | 4 | 8 | Tunda | Aturan kupon perlu disepakati dulu |
| F10 Gudang → back-office | 3 | 2 | 6 | Tunda | Data penerimaan barang perlu dibersihkan |
| F11 Pemasok → back-office | 2 | 2 | 4 | Tunda | Pemasok belum siap digital |
| F12 SDM → akuntansi | 1 | 4 | 4 | Tunda | Bulanan, nilai kecil |

**Matriks Business Value vs Effort (prioritas Work Package, Modul 1.3):**

| | Effort rendah | Effort tinggi |
|---|---|---|
| **Value tinggi** | **Quick Wins:** F16 formulir WhatsApp, F14 dasbor, Order-to-POS mode bayangan | **Strategic Bets:** store edge, modul Stok + reservasi, gabung member |
| **Value rendah** | **Fill-ins:** F12, F3 | **Avoid (sekarang):** ESB penuh, data mesh, ganti POS total |

> **Untuk laporan:** tampilkan rumus, tabel skor, dan alasan tiap angka. Dosen bisa menanyakan "mengapa F7 tidak
> di gelombang 1?" Jawabannya ada di kolom alasan: butuh fondasi modul Stok dulu.

### 4.2 Phasing Strategy (Strangler Fig)

Mulai proyek (T0) = **Januari 2027** [A]. Gerai dimigrasi bergelombang.
**Gerai pilot yang diusulkan: Godean (MK5)** karena gerai besar dan paling modern fasilitasnya menurut pengulas
[F, anekdot][P4]. Pilih ulang bila data volume dan jaringan menunjukkan gerai lain lebih cocok [V]. Gerai dengan
lalu lintas tertinggi (Simanjuntak, Babarsari) dimigrasi **terakhir**.

| Phase | Durasi | Service/flow dipisah | Quick win? |
|---|---|---|---|
| 1: Foundation | 0–3 bln | Landing zone cloud (Terraform), CI/CD, APISIX, Keycloak, observabilitas, RabbitMQ. **Platform Omni v0: Modul Pesanan (Order Hub) + Outbox + DLQ.** **Formulir pesanan WhatsApp di Konsol Staf.** **MVP Order-to-POS mode bayangan di 1 gerai.** Alur F2 (harga+promo) lewat gateway untuk 1 gerai. **PDP Quick Start.** | **Ya**: pesanan WhatsApp tidak diketik lagi ke POS; dasbor penjualan harian; pesanan online tampil otomatis di POS pilot |
| 2: Data Layer | 3–9 bln | ELT Medallion (BigQuery + dbt), skor kualitas data, MDM produk dan member, Modul Consent, **Modul Stok + reservasi**, **adaptor WhatsApp Business Platform**, **pilot store edge** | Ya: laporan stok lintas gerai; WhatsApp otomatis |
| 3: Core Migration | 9–18 bln | Modul Harga+Promo dan Loyalti penuh; rollout 9 gerai sisanya (Gelombang 2 dan 3); adaptor marketplace (bila [V] terbukti); matikan alur file lama | Ya: ambil di gerai dengan stok akurat |
| 4: Optimization | 18–36 bln | FinOps, katalog data (OpenMetadata), prakiraan permintaan (ML), personalisasi dengan consent, DR drill, persiapan ISO 27001, matikan modul lama, **evaluasi ekstraksi modul menjadi layanan terpisah bila pemicu 5.3 terpenuhi** | Sebagian |

**Langkah Strangler Fig (Modul 6.3):** (1) pasang **facade** (API Gateway) di depan sistem lama; (2) ekstrak
kapabilitas berisiko rendah lebih dulu: pencatatan pesanan, yang saat ini belum punya sistem; (3) jalankan
**shadow traffic** (mode bayangan 14 hari: pesanan dikirim ke POS baru dan dicocokkan dengan catatan kasir);
(4) alihkan per gerai lewat *feature flag* (pola canary per gerai); (5) matikan jalur lama.

### 4.2a Jalur Fokus: Order-to-POS (MVP, bulan 0–6)

**Tujuan:** kasir tidak lagi mengetik pesanan online maupun WhatsApp. Pesanan datang dari Order Hub sebagai
keranjang di POS; kasir memindai kode pesanan, menerima pembayaran bila perlu, dan POS mencetak struk, poin, kupon.

**Opsi menyambung ke POS** (keputusan minggu 2 setelah uji coba kecil; **urutan coba A → B → C → D**):

| Opsi | Cara | Syarat | Kelebihan | Kekurangan | Pakai bila |
|---|---|---|---|---|---|
| A. API POS vendor | Order Hub memanggil API POS untuk membuat transaksi tertahan | Vendor punya API | Bersih dan didukung | Tergantung roadmap vendor | Vendor menyediakan API |
| B. Adaptor database (outbox atau CDC) | Adaptor menulis ke antrean POS atau membaca perubahan | Izin akses DB dari vendor | Tanpa ubah kode POS | Rapuh saat versi POS berubah; risiko garansi | API tidak ada, vendor setuju |
| C. Kode pesanan + barcode/QR (jalur cadangan) | Struk pesanan memuat barcode daftar item; kasir memindai; POS memuat lewat impor atau paket barang | POS bisa impor atau scan paket | Murah dan cepat untuk MVP | Masih satu langkah scan | Tidak ada API atau DB |
| D. Ganti atau upgrade modul POS | Pilih POS dengan API terbuka | Anggaran dan jadwal | Tuntas | Mahal dan berisiko | Vendor menolak A–C |

**Status pesanan (mesin status di Order Hub, sekaligus orkestrator Saga):**

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> PENDING_STOCK: modul stok gangguan (fallback)
  PENDING_STOCK --> CREATED: reservasi berhasil saat retry
  CREATED --> PAID: bayar online
  CREATED --> PAY_AT_STORE: pilih bayar di kasir
  PAID --> PICKING
  PAY_AT_STORE --> PICKING
  PICKING --> READY: barang lengkap
  PICKING --> PARTIAL: ada barang kosong
  PARTIAL --> READY: pelanggan setuju
  PARTIAL --> REFUND: batal sebagian
  READY --> POSTED_TO_POS: kasir scan kode
  POSTED_TO_POS --> COMPLETED: bayar selesai, struk, poin, kupon
  CREATED --> CANCELLED: batal sebelum diproses
  COMPLETED --> [*]
  REFUND --> [*]
  CANCELLED --> [*]
```

**Data minimum pesanan:** `order_id`, `channel` (app/web/tokopedia/blibli), `store_id`, `customer_id_hash`,
`lines[sku, qty, price_at_order]`, `payment_method`, `payment_status`, `pickup_code`, `status`, `created_at`.
Pemetaan **SKU online ↔ barcode POS** dikelola di MDM produk (Fase 2); tanpa ini adaptor gagal.

**Kasus tepi yang harus diputuskan sebelum go-live:**

| Kasus | Aturan usulan [A][V] |
|---|---|
| Bayar tunai di kasir | Status PAY_AT_STORE; pembayaran dicatat oleh POS; event `sale.completed` menutup pesanan |
| Barang kosong saat picking | Pesanan PARTIAL; pelanggan diberi pilihan ganti atau refund sebagian; stok dikoreksi |
| Harga berubah antara pesan dan ambil | Harga dikunci saat pesanan dibuat (kebijakan perlu persetujuan Merchandising) |
| Poin MKMC dan kupon undian | Dihitung oleh POS saat `sale.completed`; Order Hub hanya meneruskan `customer_id` |
| Jaringan putus | Edge menyimpan pesanan lokal; kirim ulang saat pulih |
| Pesanan ganda | Idempotency key di gateway; Order Hub menolak duplikat |
| Batal setelah "Diproses" | FAQ melarang [P42]; sediakan alur pengecualian dengan persetujuan supervisor |
| Pesanan marketplace | Adaptor impor lewat API marketplace atau file CSV; status disinkronkan dua arah |
| Pesanan WhatsApp | Fase 1: CS memilih SKU di formulir Order Hub (`channel = whatsapp`); kode ambil dikirim lewat chat. Fase 2: otomatis lewat adaptor WhatsApp |
| Aplikasi/web error saat pelanggan memesan | Keranjang disimpan lokal dan dikirim ulang dengan `Idempotency-Key` yang sama; jika masih gagal, pelanggan diarahkan ke WhatsApp/formulir ringan yang menulis ke Order Hub |
| Modul stok gangguan | Pesanan diterima sebagai PENDING_STOCK (202); reservasi diulang dengan backoff; bila stok ternyata habis, pelanggan diberi pilihan ganti atau batal |
| Kupon BLBMBDR untuk pesanan online | 1 kupon per Rp30.000 dan kelipatannya [F][P49]; dihitung POS saat `sale.completed`, sama seperti belanja di gerai |

**Kriteria sukses MVP:** (1) ≥95% pesanan muncul di POS ≤10 detik; (2) kasir tidak mengetik item;
(3) mode bayangan 14 hari dengan selisih ≤0,1%; (4) rollback per gerai ≤1 jam lewat feature flag;
(5) waktu antrean kasir untuk pesanan ambil-di-gerai tercatat sebelum dan sesudah.

**Urutan rollout drop point:** pilot 1 gerai → MK1–MK6 (drop point resmi [P43]) → gerai lain.

### 4.3 Rencana Migrasi Data

| Data | Masalah umum | Cara | Kriteria lulus |
|---|---|---|---|
| Master produk (SKU) | Barcode ganda, kategori tidak seragam, atribut kosong | Bersihkan di sprint MDM sebelum tiap gelombang; satu pemilik: Merchandising | Barcode unik ≥99,9%; atribut wajib lengkap ≥98% |
| Member MKMC | Duplikat, nomor HP tidak valid | Normalisasi nomor HP; pencocokan nama; tinjau manual yang meragukan | Duplikat ≤2% |
| Saldo poin | Selisih antar sistem | Hitung ulang dari riwayat; cocokkan sebelum dan sesudah | Total poin sebelum = sesudah (100%) |
| Riwayat penjualan | Format beda per gerai | Muat 24 bulan ke gudang data lewat ELT | Total harian cocok dengan laporan keuangan |
| Data pribadi lama | Disimpan tanpa batas | Terapkan jadwal retensi (Bagian 6.3) | Data lewat retensi dianonimkan atau dihapus |

### 4.4 Runbook Cutover per Gerai (ringkas)

| Waktu | Langkah |
|---|---|
| T−14 hari | Pembersihan data selesai; edge node dipasang; pelatihan kasir dan manajer |
| T−7 hari | Uji beban dan uji offline 24 jam di gerai; keputusan Go/No-Go |
| T−1 hari | Cadangkan semua DB; bekukan perubahan master harga |
| T (hari H) | Jalankan **paralel**: sistem lama tetap sumber utama; sistem baru menerima salinan |
| T+1 s.d. T+7 | Bandingkan hasil tiap hari (penjualan, stok, poin); perbaiki selisih |
| T+8 | Alihkan sumber utama ke sistem baru jika selisih ≤0,1% selama 7 hari |
| Rollback | Aktifkan kembali jalur lama (flag per gerai) dalam ≤1 jam |

**Hindari jadwal cutover** pada: hari Jumat (promo mingguan) [F][P4],
awal semester, Ramadan–Lebaran, Natal–Tahun Baru, dan masa pengundian BLBMBDR. [A]

### 4.5 Risk Register (teratas)

| # | Risiko | Dampak | Mitigasi |
|---|---|---|---|
| R1 | Vendor POS tidak mau atau tidak bisa membuka API/DB | Tinggi | CDC atau replika baca; klausul kontrak; titik keputusan ganti POS di Fase 3 |
| R2 | Tim kecil kurang ahli broker, gateway, dan operasi cloud | Tinggi | Pelatihan Fase 1; layanan terkelola sebagai cadangan; bantuan konsultan |
| R3 | Gangguan penjualan saat cutover | Tinggi | Pilot, paralel run, rollback ≤1 jam, kalender beku |
| R4 | Pegawai menolak perubahan | Sedang | Champion per gerai; pelatihan; libatkan kasir sejak desain |
| R5 | Kualitas data master buruk | Sedang | Sprint MDM sebelum tiap gelombang; skor DQ jadi syarat Go |
| R6 | Biaya melebihi anggaran | Sedang | Kontinjensi 10%; peringatan anggaran cloud; tinjau bulanan |
| R7 | Regulasi PDP berubah; lembaga PDP belum penuh terbentuk [F][P13] | Sedang | Modul consent dan hak subjek fleksibel; pantau aturan turunan |
| R8 | Lock-in vendor | Sedang | Standar terbuka; IaC; rencana keluar (Bagian 9.2) |
| R9 | Insiden keamanan atau ransomware | Tinggi | Segmentasi jaringan; backup tak dapat diubah; latihan insiden |
| R10 | Jaringan WAN gerai tidak andal | Sedang | Edge offline-first; link LTE cadangan |
| R11 | Kasir tetap mengetik ulang karena kebiasaan atau tidak percaya sistem baru | Sedang | Pelatihan; metrik "pesanan diketik ulang" per gerai; tutup jalur input manual setelah 30 hari paralel |
| R12 | Volume pesanan online jauh di bawah asumsi (330/hari) | Tinggi | Ukur 30 hari sebelum Fase 2; titik impas ≈510/hari (7.4); bila rendah, tahan platform luas dan jalankan hanya MVP |
| R13 | Aplikasi/web vendor tetap sering error di sisi frontend sehingga pesanan tidak pernah sampai ke Order Hub | Tinggi | Pantau *uptime* sejak Fase 1; kirim ulang dengan `Idempotency-Key`; jalur cadangan WhatsApp/formulir ringan; masukkan SLA ke kontrak vendor app |
| R14 | Biaya pesan WhatsApp Business Platform naik atau aturan Meta berubah | Rendah | Fase 1 tidak bergantung API WhatsApp; adaptor dipisah sehingga bisa diganti; pantau tarif tiap kuartal [V] |
| R15 | Modular Monolith tumbuh tanpa batas modul yang jelas (*big ball of mud*) | Sedang | Skema DB per modul; modul hanya berkomunikasi lewat antarmuka/event; uji arsitektur di CI; tinjau di ARB |

### 4.6 Strategi pengujian dan gerbang kualitas (Modul 4.4)

> **Catatan v2:** bagian baru. Template tidak memintanya, tetapi materi Modul 4 menekankan piramida pengujian, dan
> ini menjadi syarat Go/No-Go tiap gelombang gerai.

| Lapisan | Porsi | Contoh untuk Order-to-POS | Alat |
|---|---|---|---|
| Unit test | ≈70% | Mesin status pesanan; aturan kupon Rp30.000; validasi JSON Schema | Framework uji bahasa yang dipakai |
| Integration + contract test | ≈20% | **Consumer-Driven Contract**: adaptor POS (consumer) vs API Order Hub (provider); event `order.created` sesuai AsyncAPI | Pact; validator AsyncAPI |
| E2E + performa | ≈10% | Pesan → POS → `sale.completed` di lingkungan uji; uji beban 10× puncak (≈75 event/detik): p95 tulis < 500 ms, error < 1% | k6 (mengukur p50, p95, p99, RPS, error rate) |
| Chaos sederhana | — | Matikan modul stok / adaptor POS saat uji: pesanan tetap diterima, masuk DLQ, bisa diputar ulang | Skrip uji |

---

## 5. Technology Stack Evaluation

### 5.1 Kriteria Evaluasi (7)

| Kriteria | Bobot |
|---|---|
| Fit | 30% |
| Scalability | 20% |
| Cost (TCO) | 15% |
| Community & support | 10% |
| Compliance | 10% |
| Lock-in risk | 10% |
| Future-proof | 5% |

**Cara menilai:** tiap alternatif diberi skor 1–10 per kriteria.
Skor akhir = jumlah (skor × bobot). Skala "10" selalu berarti **lebih baik**
(mis. lock-in rendah = skor tinggi). Skor di bawah adalah **penilaian
kelompok [A]**, bukan hasil pengukuran. **Wajib diverifikasi dengan PoC
(proof of concept) kecil** sebelum keputusan akhir.

### 5.2 Stack Rekomendasi

| Layer | Tool | Skor | Alternatif yang dinilai (skor) | Justifikasi |
|---|---|---|---|---|
| **Gaya arsitektur aplikasi** | **Modular Monolith** | 8,35 | Microservices 6,85; monolith tanpa modul 6,55 | Tim 3 orang, 1 unit deploy (Hukum Conway); bounded context tetap terpisah; bisa diekstrak nanti |
| **Runtime** | **Cloud Run (container terkelola)** | 8,25 | GKE Autopilot 7,55; VM + Docker Compose 7,40 | Tanpa mengelola cluster; *scale-to-zero*; *revision traffic split* untuk canary/blue-green |
| API Gateway | **Apache APISIX** (mode standalone/deklaratif) | 8,35 | Kong 8,00; gateway cloud terkelola 6,45 | Open source (Apache); plugin auth, rate limit, validasi skema, observabilitas; lock-in rendah |
| Message broker | **RabbitMQ (+ Streams)** | 8,10 | NATS JetStream 7,65; Kafka 7,60 | Beban ≈7,5 event/detik; topic exchange untuk Content-Based Router; DLX untuk DLQ; Streams untuk replay |
| Data warehouse | **BigQuery (region Jakarta)** | 8,30 | PostgreSQL 7,50; ClickHouse 7,30; Snowflake 7,30 | Tanpa server; biaya kecil pada volume kecil; cocok untuk Medallion; data dapat diekspor ke Parquet |
| ETL/ELT | **Airbyte OSS + dbt Core** | 7,90 | Airflow+dbt 7,70; Fivetran+dbt 6,75 | Konektor siap pakai; transformasi sebagai kode (uji, versi, lineage). Lihat catatan di bawah |
| Observability | **OpenTelemetry + Grafana (Prometheus, Loki, Tempo)** | 8,30 | Elastic 7,25; Datadog 7,10 | Standar terbuka; W3C Trace Context; versi terkelola (Grafana Cloud) agar tim tidak mengoperasikan sendiri |
| Data catalog | **dbt docs (Fase 2) → OpenMetadata (Fase 4)** | 7,70 | DataHub 7,65; Collibra 6,35 | Lineage awal dari dbt; katalog penuh baru bernilai saat sumber data banyak |
| Identity (IAM) | **Keycloak** | 8,45 | Identity cloud 7,10; Auth0/Okta 6,90 | OIDC/OAuth2 standar; SSO staf + *client credentials* untuk adaptor; data identitas tetap di kendali sendiri |
| Kanal WhatsApp | **WhatsApp Business Platform (Cloud API) via BSP** | tanpa skor | — | Satu-satunya jalur resmi untuk integrasi WhatsApp bisnis; Fase 1 cukup formulir Order Hub |

**Rincian skor tambahan (v2):**

| Layer | Alternatif | Fit | Scal | TCO | Komunitas | Compliance | Lock-in | Future | **Skor** |
|---|---|---|---|---|---|---|---|---|---|
| Gaya arsitektur | Modular Monolith | 9 | 7 | 9 | 8 | 8 | 9 | 8 | **8,35** |
| | Microservices | 5 | 10 | 4 | 9 | 7 | 7 | 9 | 6,85 |
| | Monolith tanpa modul | 7 | 5 | 8 | 8 | 7 | 6 | 3 | 6,55 |
| Runtime | Cloud Run | 9 | 8 | 9 | 8 | 8 | 6 | 8 | **8,25** |
| | GKE Autopilot | 6 | 10 | 6 | 9 | 8 | 7 | 9 | 7,55 |
| | VM + Docker Compose | 8 | 5 | 9 | 8 | 7 | 9 | 5 | 7,40 |

Contoh hitung Modular Monolith: $0{,}30(9) + 0{,}20(7) + 0{,}15(9) + 0{,}10(8) + 0{,}10(8) + 0{,}10(9) + 0{,}05(8) = 8{,}35$.

**Keputusan pendukung (tanpa skor):**

| Area | Pilihan | Catatan |
|---|---|---|
| Cloud | **Google Cloud, region Jakarta** | Mengikuti BigQuery dan Cloud Run. Bila memilih AWS: App Runner/ECS + Redshift/Athena, nilai ulang |
| Database operasional | Cloud SQL PostgreSQL (HA) | Skema per modul + tabel outbox; tidak ada modul yang membaca skema modul lain |
| IaC | Terraform / OpenTofu | Semua infrastruktur sebagai kode; bantu rencana keluar |
| CI/CD | GitHub Actions + SCA + SBOM; image di-tag `git-sha` (*immutable artifact*) | Deploy Cloud Run dengan *traffic split* 5% → 25% → 100% |
| Secrets | Google Secret Manager + Cloud KMS | HashiCorp Vault berpindah ke lisensi BSL sejak 2023; OpenBao alternatif |
| Store edge | Mini-PC per gerai + UPS; Docker Compose; adaptor POS + antrean lokal; RabbitMQ Shovel untuk store-and-forward | Tanpa Kubernetes di gerai |
| Kontrak | OpenAPI 3.1 (sinkron) + AsyncAPI + CloudEvents (event) + JSON Schema 2020-12 | Dikunci di repositori; diuji di CI |

**Catatan ELT:** Airbyte OSS kini dipasang dengan Kubernetes ringan (abctl/kind) dan butuh VM sekitar 4 vCPU/8 GB
[V, cek dokumentasi terbaru]. Bila itu terlalu berat untuk Fase 2, mulai dengan *job* ekstraksi inkremental
sederhana (Cloud Run Job + `updated_at`) lalu pindah ke Airbyte saat sumber data bertambah. Model dbt tidak berubah.

**Rincian skor (untuk pembelaan saat tanya jawab):**

| Layer | Alternatif | Fit | Scal | TCO | Komunitas | Compliance | Lock-in | Future | **Skor** |
|---|---|---|---|---|---|---|---|---|---|
| API Gateway | APISIX | 8 | 9 | 9 | 7 | 8 | 9 | 8 | **8,35** |
| | Kong | 8 | 9 | 7 | 9 | 8 | 7 | 7 | 8,00 |
| | Terkelola cloud | 6 | 8 | 7 | 6 | 7 | 4 | 6 | 6,45 |
| Broker | RabbitMQ | 8 | 7 | 9 | 9 | 8 | 9 | 7 | **8,10** |
| | NATS JetStream | 7 | 9 | 8 | 6 | 8 | 8 | 7 | 7,65 |
| | Kafka | 6 | 10 | 5 | 10 | 8 | 8 | 9 | 7,60 |
| Warehouse | BigQuery | 9 | 10 | 7 | 8 | 8 | 5 | 9 | **8,30** |
| | PostgreSQL | 7 | 5 | 9 | 10 | 8 | 10 | 5 | 7,50 |
| | ClickHouse | 6 | 8 | 7 | 7 | 9 | 9 | 7 | 7,30 |
| | Snowflake | 8 | 10 | 5 | 8 | 5 | 4 | 9 | 7,30 |
| ELT | Airbyte + dbt | 8 | 7 | 8 | 8 | 9 | 8 | 8 | **7,90** |
| | Airflow + dbt | 7 | 8 | 6 | 9 | 9 | 9 | 8 | 7,70 |
| | Fivetran + dbt | 8 | 9 | 3 | 8 | 5 | 4 | 8 | 6,75 |
| Observability | Prom+Grafana+Loki+OTel | 8 | 7 | 9 | 9 | 9 | 9 | 9 | **8,30** |
| | Elastic | 7 | 8 | 6 | 8 | 8 | 7 | 7 | 7,25 |
| | Datadog | 9 | 9 | 4 | 8 | 5 | 3 | 8 | 7,10 |
| Catalog | OpenMetadata | 8 | 7 | 8 | 7 | 8 | 8 | 8 | **7,70** |
| | DataHub | 8 | 8 | 5 | 9 | 8 | 8 | 8 | 7,65 |
| | Collibra | 7 | 9 | 2 | 7 | 7 | 4 | 7 | 6,35 |
| IAM | Keycloak | 8 | 8 | 9 | 9 | 9 | 9 | 8 | **8,45** |
| | Identity cloud | 7 | 9 | 6 | 7 | 7 | 5 | 8 | 7,10 |
| | Auth0/Okta | 8 | 9 | 4 | 9 | 5 | 3 | 8 | 6,90 |

*Selisih tipis (<0,5) berarti hasil rapuh. Contoh: Catalog (7,70 vs 7,65)
dan Broker (8,10 vs 7,65). Uji dengan PoC dan bahas di tradeoff.*

### 5.3 Tradeoff utama

**1. Modular Monolith, bukan microservices (keputusan baru v2).**
- *Alasan:* tim inkremental 3 orang; domain pesanan omnichannel belum stabil; beban kecil. Microservices menambah
  jaringan antarlayanan, tracing lintas layanan, dan deploy terpisah tanpa manfaat nyata pada skala ini.
- *Tradeoff:* satu unit deploy; kesalahan di satu modul bisa memengaruhi modul lain; skala per modul tidak bisa
  dipisah.
- *Mitigasi:* skema DB per modul; komunikasi antarmodul lewat antarmuka dan event; *bulkhead* (pool koneksi per
  modul). **Pemicu ekstraksi** menjadi layanan terpisah: (a) tim > 2 squad; (b) satu modul butuh skala 10× modul
  lain; (c) rilis satu modul sering terhambat modul lain.

**2. Cloud Run, bukan GKE (keputusan baru v2).**
- *Alasan:* tidak perlu mengelola cluster, node, dan upgrade Kubernetes; biaya compute turun ≈Rp200 juta dalam 3
  tahun; pelatihan Kubernetes tidak diperlukan.
- *Tradeoff:* kontrol lebih sedikit; workload yang selalu berjalan (RabbitMQ, APISIX) tetap butuh VM.
- *Mitigasi:* container standar (portabel ke GKE bila pemicu 1 terpenuhi); IaC.

**3. RabbitMQ, bukan Kafka.**
- *Alasan:* beban puncak hanya ≈7,5 event/detik (Bagian 3.3). Kafka dibuat untuk beban jauh lebih besar dan lebih mahal dioperasikan. RabbitMQ Streams sudah memberi replay untuk audit.
- *Tradeoff:* RabbitMQ lebih kecil kapasitas dan ekosistem streamingnya. Jika beban naik >100× atau butuh banyak pemroses stream, kita perlu pindah.
- *Mitigasi:* pakai CloudEvents + AsyncAPI agar konsumen tidak terikat; adaptor ke Kafka/NATS dapat dibuat. Titik tinjau: bila beban puncak >50 event/detik atau replay >7 hari.

**4. REST + event, bukan SOAP, gRPC, atau GraphQL.**
- *Alasan:* konsumen utama adalah aplikasi, web, dan adaptor sederhana; REST/JSON paling mudah diuji dan didukung
  vendor. SOAP/WSDL cocok untuk B2B ketat (perbankan), tidak dibutuhkan di sini. gRPC unggul untuk komunikasi
  internal berlatensi rendah, tetapi modul berada dalam satu proses. GraphQL mengatasi *over/under-fetching* bila
  konsumen banyak dan beragam, kondisi yang belum ada.
- *Tradeoff:* bila kelak ada banyak kanal dengan kebutuhan data berbeda, GraphQL bisa dipertimbangkan sebagai
  lapisan *aggregator* di depan REST.

**5. BigQuery, bukan PostgreSQL.**
- *Alasan:* PostgreSQL sebenarnya **cukup** untuk ≈11 GB per tahun. BigQuery dipilih karena tanpa operasi server, ELT dan partisi mudah, dan siap tumbuh 10×.
- *Tradeoff:* lock-in lebih tinggi (skor 5) dan biaya per kueri bila tidak dijaga.
- *Mitigasi:* simpan data mentah juga dalam Parquet di Cloud Storage; model dbt tetap portabel; batasi biaya per kueri. **Jika kelompok ingin paling sederhana, PostgreSQL + dbt + Metabase adalah pilihan sah.**

**6. APISIX, bukan Kong (selisih 0,35).**
- *Alasan:* semua fitur yang dibutuhkan ada di edisi open source di bawah tata kelola Apache; konfigurasi deklaratif. [V — cek lisensi dan fitur versi terbaru kedua produk]
- *Tradeoff:* komunitas dan dukungan komersial Kong lebih besar.
- *Mitigasi:* rute dan kebijakan disimpan sebagai konfigurasi deklaratif; pindah ke gateway lain memakan sekitar 6–8 minggu [A].

---

## 6. Governance, Security & Compliance

### 6.1 Governance Framework

| Komponen | Plan |
|---|---|
| **Framework rujukan** | DAMA-DMBOK2 [P26]. Fokus 6 area: Data Governance, Data Architecture, Data Quality, Metadata, Master & Reference Data, Data Security. Arsitektur mengacu TOGAF [P27] sebagai metode. |
| **Peran** | **Sponsor:** Direktur Operasional. **Data Owner per domain:** Produk dan Harga = Merchandising Manager; Stok = Manajer Gudang/Operasional; Pelanggan = Marketing/CRM; Keuangan = Finance Manager; SDM = HR Manager. **Data Steward:** satu per domain (≈20% waktu). **Data Custodian:** tim TI. **Petugas PDP (DPO/PPDP):** independen, lapor ke tingkat manajemen tertinggi. **Data Council:** rapat bulanan, semua owner + DPO + TI. |
| **DQ score** | Lihat rumus dan tabel di bawah. Dihitung otomatis lewat uji dbt tiap hari. |
| **Architecture governance** | **Architecture Review Board (ARB)** rapat dua mingguan. Setiap keputusan penting dicatat sebagai **ADR** [P32] di repositori (`docs/adr/NNNN-judul.md`). Perubahan kontrak API/event wajib lewat review. |

**Rumus DQ (6 dimensi, Modul 2.3)**

$$
\text{Skor}_{dimensi} = \frac{\text{record lulus}}{\text{record diperiksa}} \times 100
$$

$$
DQ_{domain} = 0{,}20\,C_{omp} + 0{,}20\,V_{al} + 0{,}15\,U_{niq} + 0{,}15\,C_{ons} + 0{,}15\,A_{cc} + 0{,}15\,T_{ime}
$$

*Accuracy* diukur dengan sampel: stok sistem dibandingkan opname fisik, harga sistem dibandingkan label rak.

> **Catatan v2:** v1 memakai 5 dimensi tanpa *Accuracy*. Materi Modul 2.3 menetapkan 6 dimensi, dan *Accuracy*
> justru paling relevan untuk stok (selisih sistem vs fisik).

| Domain | Pemeriksaan utama | Target akhir Fase 2 | Target Fase 4 |
|---|---|---|---|
| Produk | Atribut wajib lengkap (barcode, kategori, satuan, harga beli/jual, pemasok); barcode unik; harga sama antar gerai kecuali promo lokal sah | ≥ 90 | ≥ 98 |
| Pelanggan | Nomor HP valid; duplikat ≤2%; consent tercatat untuk tiap tujuan | ≥ 85 | ≥ 95 |
| Stok | Kesesuaian stok sistem vs opname; tidak ada stok negatif | ≥ 90 | ≥ 97 |
| Keuangan | Selisih rekonsiliasi harian ≤0,1%; jurnal seimbang | ≥ 95 | ≥ 99,5 |

Contoh uji dbt:

```yaml
models:
  - name: dim_product
    columns:
      - name: barcode
        tests: [not_null, unique]
      - name: category_id
        tests:
          - not_null
          - relationships: { to: ref('dim_category'), field: category_id }
```

Template ADR (ringkas): `Judul · Status · Konteks · Keputusan · Alternatif · Konsekuensi · Tanggal · Pemutus`.

### 6.1a Service Governance (Modul 3.4)

| Komponen | Aturan |
|---|---|
| **Kebijakan API Gateway** | OAuth2: JWT untuk app/web (OIDC Keycloak), *client credentials* untuk adaptor edge dan WhatsApp; TLS 1.2+ (1.3 diutamakan); *rate limit* per klien (mis. 20 pesanan/menit per akun); validasi JSON Schema di gateway sebelum masuk Platform Omni (Aturan Emas 4: data tidak valid dilarang mengalir) |
| **SLA layanan** | Uptime 99,9%; p95 baca < 200 ms, tulis < 500 ms; error rate < 1% (3.4) |
| **Versioning** | **Semantic Versioning** `MAJOR.MINOR.PATCH` untuk kontrak OpenAPI/AsyncAPI. MAJOR tampil di URL (`/v1`) dan nama event (`…sale.completed.v1`). Perubahan aditif = MINOR; perubahan yang merusak = MAJOR baru, versi lama tetap jalan |
| **Postel's Law** | Gateway ketat saat menerima (validasi skema); konsumen toleran saat membaca (abaikan field tak dikenal), sehingga MINOR tidak merusak konsumen |
| **Siklus hidup layanan (7 fase)** | Design → Review (ARB) → Develop → Deploy → Operate → **Deprecate (6–12 bulan, header `Deprecation` dan `Sunset`)** → Retire |
| **Kontrak sebagai kode** | Kontrak disimpan di repositori; perubahan wajib lewat *pull request* + review ARB; *contract test* (Pact) wajib hijau di CI (Aturan Emas 2) |
| **Discoverability** | Portal dokumentasi API internal dibangun dari OpenAPI/AsyncAPI |

### 6.2 Security Architecture

| Aspek | Implementasi |
|---|---|
| **Classification** | **4 kelas.** *Public:* katalog harga, info gerai. *Internal:* laporan penjualan agregat, SOP. *Confidential:* data member (nama, HP, email, riwayat belanja), harga beli dan pemasok, payroll, rekaman CCTV. *Restricted:* data pribadi **spesifik** (kesehatan, anak, keuangan pribadi, biometrik) [F][P12], kredensial, kunci enkripsi. |
| **Encryption** | AES-256 at rest (kunci di KMS). TLS 1.2 minimum, TLS 1.3 diutamakan, in transit. mTLS antar layanan. Tokenisasi atau hash (HMAC) untuk ID member di analitik. **Tidak menyimpan data kartu (PAN)**; pembayaran lewat acquirer/gateway. |
| **Access control** | RBAC + ABAC. Atribut **gerai**: kasir hanya lihat gerai sendiri. MFA wajib untuk admin. Akses sementara (just-in-time) untuk produksi. Tinjau hak akses tiap kuartal. Prinsip need-to-know. |
| **Secrets management** | Google Secret Manager + KMS; rotasi 90 hari; tidak ada secret di kode atau repositori (pemindaian otomatis). |
| **Jaringan** | Segmentasi di gerai: VLAN terpisah untuk POS, CCTV, Wi-Fi pelanggan. WAF dan rate limit di gateway. Link LTE cadangan. |
| **Log dan audit** | Log akses data pribadi tidak dapat diubah; retensi log keamanan 12 bulan (kebijakan internal [A]). |
| **Backup dan DR** | 3-2-1; salinan tak dapat diubah; uji pemulihan tiap kuartal; DR drill tahunan. |
| **Siklus pengembangan aman** | SAST/DAST, pemindaian dependensi, SBOM, review kode; pentest eksternal tiap tahun. |
| **Standar** | Menuju ISO/IEC 27001:2022 [P33] (opsional, Fase 4), perluasan privasi ISO/IEC 27701 [P34], dan NIST CSF 2.0 [P35] sebagai kerangka kontrol. |

> **Catatan khusus:** pembelian di **konter obat** [F][P4] dapat menjadi
> informasi kesehatan bila terkait ke individu. Perlakukan sebagai
> **Restricted** dan jangan dipakai untuk personalisasi tanpa DPIA dan
> persetujuan eksplisit. [A — interpretasi; konfirmasi penasihat hukum]

### 6.2a Resiliensi, observabilitas, dan operasi (Modul 7)

> **Catatan v2:** bagian baru. Ini jawaban teknis langsung atas kejadian yang dialami kelompok (pain 1):
> asumsikan jaringan dan komponen **pasti** gagal (Aturan Emas 3).

**Pola resiliensi**

| Pola | Di mana | Parameter awal [A] |
|---|---|---|
| **Timeout** | Panggilan Order Hub → Stok; adaptor → POS | 300 ms (internal); 2 s (POS lokal) |
| **Retry + exponential backoff + jitter** | Outbox relay; konsumen event; kirim ulang dari app | 1 s, 2 s, 4 s, … maks 6 kali; jitter acak ±30% agar tidak terjadi *thundering herd* |
| **Circuit Breaker** | Order Hub → Stok; Order Hub → payment gateway | OPEN setelah 50% gagal dalam 20 panggilan; HALF-OPEN setelah 30 s |
| **Bulkhead** | Pool koneksi DB terpisah per modul; antrean terpisah per gerai | Satu gerai yang macet tidak menghambat gerai lain |
| **Fallback** | Stok gangguan → status PENDING_STOCK (202); aplikasi gangguan → WhatsApp/formulir ringan ke Order Hub | Pelanggan tetap mendapat konfirmasi |
| **Idempotency** | Header `Idempotency-Key` (UUID) di `POST`; Idempotent Receiver di konsumen | Kunci disimpan 24 jam |
| **Dead Letter Queue** | Semua antrean RabbitMQ | Alert ke TI; replay manual setelah akar masalah diperbaiki |

**Tiga pilar observabilitas**

| Pilar | Implementasi | Contoh pemakaian |
|---|---|---|
| **Logs** | JSON terstruktur ke *stdout* (Twelve-Factor XI), dikumpulkan ke Loki/Cloud Logging; tanpa data pribadi mentah | Cari semua log untuk `order_id` tertentu |
| **Metrics** | Prometheus/OTel: laju pesanan per kanal, p95 latensi, panjang antrean per gerai, jumlah pesan di DLQ, status circuit breaker | Alert: DLQ > 0 selama 5 menit; error rate kanal > 2% |
| **Traces** | OpenTelemetry dengan header **W3C Trace Context** (`traceparent`) dibawa dari gateway → Platform Omni → header pesan RabbitMQ → adaptor edge | Melihat di titik mana pesanan tertahan |

`order_id` dipakai sebagai **correlation ID** bisnis, sedangkan `traceparent` sebagai korelasi teknis.

**Twelve-Factor dan deployment:** konfigurasi lewat *environment variable* (Faktor III); proses *stateless*, state di
PostgreSQL/RabbitMQ (VI); *graceful shutdown* saat SIGTERM agar pesan yang sedang diproses tidak hilang (IX).
Container memakai *multi-stage build*, base image minimal, user non-root, tag versi tetap. Rilis Platform Omni
memakai **canary** lewat *traffic split* Cloud Run (5% → 25% → 100%); rollout gerai memakai canary per gerai
(1 → 6 → 10) dengan *feature flag*; **blue-green** untuk perubahan skema besar.

### 6.3 UU PDP Compliance

Dasar: UU 27/2022 [P12] dan PP 33/2026 [P13]. PP 33/2026 diundangkan
16 Juli 2026 dan **berlaku 16 Januari 2027** [F][P14][P15]. Lembaga
pengawas PDP belum sepenuhnya terbentuk per September 2026, tetapi kewajiban
tetap berjalan [F][P13]. Manna Kampus berperan sebagai **Pengendali Data
Pribadi**. Cloud, vendor aplikasi, POS, dan payment gateway adalah
**Prosesor** dan wajib terikat perjanjian pemrosesan data.

| Item | Plan |
|---|---|
| **Dasar pemrosesan** | Petakan tiap kegiatan ke satu dasar: perjanjian (jual-beli, pesanan app), kewajiban hukum (pajak), persetujuan (pemasaran, profil, poin lintas tujuan), kepentingan yang sah dengan **LIA** terdokumentasi (CCTV, pencegahan penipuan) [F][P13]. |
| **Consent management** | Eksplisit, terpisah per tujuan (pemasaran, analitik, undian, lokasi), tidak digabung dengan syarat layanan, **dapat dicabut semudah memberikan**, dan **dicatat** (siapa, kapan, versi teks, tujuan, kanal). Disimpan di layanan Consent; event `consent.changed` dikirim ke semua layanan. |
| **Pemberitahuan privasi** | Kebijakan privasi baru di aplikasi, struk/poster gerai, dan formulir MKMC. Untuk data yang dikumpulkan tidak langsung: beri tahu ≤30 hari kerja [F][P13]. Tidak memakai klausul yang menghapus kewajiban pengendali [F][P13]. |
| **Hak subjek data** | Portal di aplikasi + email + meja layanan gerai. Verifikasi identitas. **SLA 3×24 jam** untuk akses, perbaikan, penarikan persetujuan, pembatasan [F][P13]. Alur dan log tercatat. |
| **ROPA** | Draf awal di tabel berikut. Disimpan di repositori (Fase 1–3), lalu di katalog data (Fase 4); pemilik: DPO. |
| **DPIA** | Wajib untuk pemrosesan skala besar atau teknologi baru (AI/ML) [F][P13][P16]. Rencana: **DPIA-1** program loyalti dan profil; **DPIA-2** CCTV dan analitik pengunjung; **DPIA-3** konsolidasi pelanggan 360. Saran DPO dicatat di DPIA. |
| **Breach response** | SOP di bawah. Notifikasi **3×24 jam** sejak kegagalan dinyatakan pasti, patut, dan wajar berdasarkan log dan hasil forensik [F][P13]. Kepada subjek dan lembaga PDP (saluran dipastikan saat insiden, karena lembaga belum penuh terbentuk [V]). |
| **PDP Officer** | **Direkomendasikan menunjuk.** Penunjukan wajib jika salah satu kriteria Pasal 53 ayat (1) UU PDP terpenuhi (Putusan MK 151/PUU-XXII/2024 mengubah "dan" menjadi "dan/atau") [F][P13][P21]. Untuk Manna Kampus, kriteria "kegiatan inti berupa pemantauan teratur dan sistematis atas data pribadi skala besar" masih dapat diperdebatkan [A][V]. Langkah aman: tunjuk petugas internal atau DPO paruh waktu eksternal (Rp40 juta/tahun, sudah masuk biaya). PPDP harus independen, punya akses ke manajemen puncak, dan punya sumber daya [F][P13]. |
| **Transfer lintas negara** | Pakai region Jakarta. Untuk layanan lain (email, crash report, analitik) yang memproses di luar negeri, ikuti 3 lapis: kecukupan → pelindungan memadai (SCC/BCR) → persetujuan hanya untuk kasus terbatas [F][P13]. |
| **Data anak** | Aturan data anak diperketat; persetujuan harus dari orang tua atau wali [F][P18]. Tambahkan pernyataan usia di aplikasi dan syarat usia untuk undian [V]. |
| **Keputusan otomatis** | Tidak ada harga personal atau keputusan otomatis berdampak hukum. Jalur keberatan atas pemrosesan otomatis tersedia [F][P13]. |
| **Pelatihan** | Semua kasir dan staf gerai: 2 jam per tahun tentang data member dan hak subjek. |
| **Sanksi** | Denda administratif hingga **2% pendapatan tahunan** (Pasal 185 PP 33/2026). Pada asumsi Rp700 miliar, batas atasnya **Rp14 miliar** [F][P13][P17][A]. |

> **Temuan observasi situs (2 Des 2026) [F-OBS][P47] dan tindakan:**
> (1) Persetujuan registrasi digabung dengan ToS, *Privacy Policy*, dan *Refund Policy* dalam satu kalimat →
> pisahkan menjadi persetujuan per tujuan (layanan akun = dasar perjanjian; pemasaran, analitik, undian =
> persetujuan terpisah yang bisa dicabut). (2) Tanggal lahir dikumpulkan tanpa penjelasan tujuan → jelaskan tujuan
> (verifikasi usia untuk aturan data anak dan undian) atau berhenti mengumpulkannya (minimalisasi data).
> (3) Pesanan WhatsApp menyimpan nama, nomor HP, dan alamat di ponsel staf → Fase 1: aturan retensi chat dan
> ponsel kantor; Fase 2: chat pindah ke sistem dengan kontrol akses. Masukkan ke **DPIA-1**.

**ROPA v0 (draf awal)** — retensi adalah usulan [A][V]:

| # | Kegiatan | Data | Subjek | Dasar | Tujuan | Penerima/Prosesor | Retensi (usulan) | Pengamanan | Transfer luar negeri |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Transaksi kasir | Struk, item, total, metode bayar | Pelanggan | Perjanjian; kewajiban hukum | Penjualan, pajak | POS vendor, acquirer | 10 tahun (pembukuan) [V] | Enkripsi, akses per gerai | Tidak |
| 2 | Keanggotaan MKMC | Nama, HP, email, poin | Member | Perjanjian + persetujuan | Poin dan hadiah | Vendor loyalti, cloud | Aktif + 2 tahun, lalu anonim | Enkripsi, hash ID | Tidak |
| 3 | Pemasaran dan promo personal | Riwayat belanja, preferensi | Member | Persetujuan | Penawaran | Cloud, mesin kampanye | Sampai persetujuan dicabut | Pseudonim | Cek vendor |
| 4 | Aplikasi Manna Kampus | Akun, alamat, pesanan, token notifikasi | Pengguna | Perjanjian | Pesanan, ambil di gerai | Vendor app, cloud, kurir/ekspedisi mitra, marketplace | Akun aktif + 2 tahun | mTLS, MFA admin | Cek crash/analitik |
| 5 | Undian BLBMBDR | Nama, HP, kupon, data pemenang | Peserta | Persetujuan + perjanjian program | Pengundian | Panitia, notaris/pihak terkait [V] | Selama program + sesuai aturan | Akses terbatas | Tidak |
| 6 | CCTV | Rekaman gambar | Pengunjung, staf | Kepentingan sah (LIA) | Keamanan, susut | Vendor CCTV | 30 hari | Akses terbatas, log | Tidak |
| 7 | SDM dan payroll | Identitas, gaji, absensi | Karyawan | Perjanjian kerja; hukum | Gaji, pajak | HRIS, bank | Sesuai aturan ketenagakerjaan | Restricted | Cek vendor |
| 8 | Analitik penjualan | ID member ter-hash, agregat | Member | Kepentingan sah/persetujuan | Perbaikan layanan | Cloud (BigQuery) | 24 bulan baris detail | Pseudonim | Tidak (region Jakarta) |

**SOP kebocoran data (garis waktu)**

| Waktu | Tindakan |
|---|---|
| T0 | Deteksi (alert/laporan). Buka insiden; tunjuk pemimpin insiden |
| T0 + 1 jam | Triase tingkat keparahan; **isolasi** sistem terdampak |
| T0 + 24 jam | Kumpulkan bukti (log, forensik); tentukan data dan jumlah subjek terdampak |
| Saat dinyatakan **pasti, patut, wajar** | Mulai hitung **3×24 jam** |
| ≤ 72 jam | **Notifikasi** ke subjek terdampak dan lembaga PDP; catat waktu |
| Setelah itu | Pemulihan, perbaikan akar masalah, laporan dan ADR, pelajaran |

**PDP Quick Start (30 hari pertama, sebelum atau saat 16 Jan 2027)** [A]:

| # | Tugas | Pemilik |
|---|---|---|
| 1 | Tunjuk penanggung jawab PDP (sementara) | Direktur Operasional |
| 2 | Tulis dan uji SOP kebocoran | TI + Legal |
| 3 | Susun ROPA v0 (tabel di atas) | DPO + domain owner |
| 4 | Perbarui kebijakan privasi dan hapus klausul eksonerasi | Legal |
| 5 | Buat saluran hak subjek (email + formulir) dengan SLA 3×24 jam | CRM |
| 6 | Inventaris prosesor dan kirim perjanjian pemrosesan data | Legal + TI |
| 7 | Petakan transfer data lintas negara | TI |
| 8 | Dokumentasikan dasar pemrosesan (termasuk LIA CCTV) | Legal |
| 9 | Latih kasir dan staf layanan | SDM |
| 10 | Mulai DPIA-1 (loyalti) | DPO |


---

## 7. Cost-Benefit & ROI Analysis

Satuan: **juta rupiah (Rp juta)**. Jangka: 3 tahun (dan 5 tahun sebagai pembanding). Angka adalah **perkiraan [A]**.
Rincian tiap baris ada di Lampiran C. Seluruh model dihitung dengan skrip agar penjumlahan konsisten; angka
dibulatkan ke juta terdekat.

> **Catatan v2:** perubahan biaya dari v1: compute Kubernetes → Cloud Run (−Rp200 juta), pelatihan tanpa
> Kubernetes (−Rp35 juta), observabilitas terkelola (−Rp15 juta), **tambah** WhatsApp Business Platform (+Rp66 juta)
> dan adaptor WhatsApp (+Rp50 juta). Manfaat baru: penanganan pesanan WhatsApp dan pesanan yang tidak lagi hilang
> saat gangguan. Total biaya 3 tahun turun dari Rp4.569 juta menjadi **Rp4.422 juta**.

### 7.1 Cost (3 tahun)

| Komponen | Tahun 1 | Tahun 2 | Tahun 3 | Total |
|---|---|---|---|---|
| License, layanan dan kepatuhan (software open source; dukungan, keamanan, pentest, DPO eksternal, WhatsApp Business Platform) | 258 | 274 | 274 | 806 |
| Cloud infra + perangkat edge | 210 | 295 | 280 | 785 |
| Salary tim (inkremental: 3, 3, 2 FTE) | 540 | 567 | 397 | 1.504 |
| Training | 60 | 40 | 25 | 125 |
| Transition (migrasi, adaptor Order-to-POS dan WhatsApp) | 370 | 330 | 100 | 800 |
| *Subtotal* | *1.438* | *1.506* | *1.076* | *4.020* |
| Kontinjensi 10% | 144 | 150 | 108 | 402 |
| **Total** | **1.582** | **1.656** | **1.184** | **Rp 4.422 juta (≈Rp4,42 miliar)** |

Pembagian CapEx dan OpEx: perangkat edge (Rp100 juta), transisi (Rp800 juta), dan sebagian pelatihan adalah
**CapEx-like** (≈Rp0,95 miliar). Sisanya OpEx. Biaya jalan tahun ke-4 dan ke-5 ≈Rp762 juta dan Rp800 juta
(lisensi + cloud tahun ke-3 + 1 FTE operasi).

### 7.2 Benefit (3 tahun)

| Komponen | Tahun 1 | Tahun 2 | Tahun 3 | Total |
|---|---|---|---|---|
| Efficiency (jam terbebaskan: input ulang pesanan app, pesanan WhatsApp, rekonsiliasi) | 146 | 538 | 821 | 1.505 |
| Revenue enablement (stok tersedia, loyalti/omni, pesanan tidak hilang saat gangguan) | 4 | 251 | 698 | 953 |
| Risk avoidance (denda PDP dan insiden, nilai harapan) | 103 | 206 | 206 | 515 |
| Cost avoidance (salah input pesanan, susut, legacy, modal kerja) | 9 | 372 | 986 | 1.367 |
| **Total** | **262** | **1.367** | **2.711** | **4.340** |

**Rincian dan rumus (nilai saat matang, per tahun, Rp juta):**

| Komponen | Rumus | Nilai matang | Ramp T1/T2/T3 |
|---|---|---|---|
| **Input ulang pesanan app/web** | 330 pesanan/hari × 365 × 4 menit ÷ 60 = 8.030 jam × Rp45.000 × 90% hilang | 325 | 15% / 60% / 100% |
| **Penanganan pesanan WhatsApp** (baru) | 40 pesanan/hari × 365 × 6 menit ÷ 60 = 1.460 jam × Rp45.000 × 70% hilang | 46 | 15% / 60% / 100% |
| Rekonsiliasi dan pelaporan manual | 20.000 jam × Rp45.000 × 50% | 450 | 20% / 70% / 100% |
| **Salah input atau retur pesanan** | 330 × 365 × 3% salah × Rp25.000 × turun 70% | 63 | 15% / 60% / 100% |
| **Pesanan tidak hilang saat gangguan** (baru) | 330 × 365 × 1,5% gagal × keranjang Rp150.000 × margin 16% × 60% terselamatkan | 26 | 15% / 60% / 100% |
| **Stok tersedia (kurangi stok kosong)** | Pendapatan × 0,3% × margin 16% | 336 | 0 / 40% / 100% |
| **Loyalti, promo, omni** | Pendapatan × 0,3% × margin 16% | 336 | 0 / 30% / 100% |
| Susut (shrinkage) | Pendapatan × 0,6% × turun 12% | 504 | 0 / 40% / 100% |
| Risk avoidance | 2% × Pendapatan × peluang 1,5% × efektivitas kontrol 60% **+** Rp4.000 juta × peluang 4% × 50% | 206 | 50% / 100% / 100% |
| Hemat sistem lama | Lisensi dan hosting modul lama | 300 | 0 / 25% / 75% |
| Modal kerja | Persediaan (30 hari HPP) × turun 4% × biaya modal 10% | 193 | 0 / 30% / 100% |

Tebal = komponen yang terkait pesanan online/WhatsApp. Total jam manual ≈29.500 per tahun = 8.030 (pesanan app) +
1.460 (pesanan WhatsApp) + 20.000 (rekonsiliasi dan lainnya).

**Seberapa besar peran fokus pesanan online/WhatsApp?**

| Kelompok manfaat | 3 tahun | Porsi |
|---|---|---|
| Input ulang pesanan app/web oleh kasir | 569 | 13,1% |
| Salah input atau retur pesanan | 111 | 2,6% |
| Stok online akurat | 470 | 10,8% |
| Loyalti, promo, omni | 437 | 10,1% |
| Penanganan pesanan WhatsApp | 80 | 1,9% |
| Pesanan tidak hilang saat gangguan | 46 | 1,0% |
| **Subtotal terkait pesanan** | **1.713** | **39,5%** |
| Rekonsiliasi dan pelaporan | 855 | 19,7% |
| Susut | 706 | 16,3% |
| Risk avoidance | 515 | 11,9% |
| Hemat sistem lama | 300 | 6,9% |
| Modal kerja | 251 | 5,8% |
| **Total** | **4.340** | **100%** |

> **Catatan jujur:** manfaat langsung kanal WhatsApp dan "pesanan tidak hilang" kecil (≈3%). Nilainya ada pada
> **pengalaman pelanggan dan jejak audit**, yang sulit dirupiahkan. Kami tidak menggelembungkan angkanya.

### 7.3 ROI

$$
ROI = \frac{\text{Total manfaat} - \text{Total biaya}}{\text{Total biaya}} \times 100\%
\qquad
NPV = \sum_{t=1}^{n} \frac{B_t - C_t}{(1+0{,}10)^t}
$$

| Skenario | Definisi | Manfaat 3 thn | Biaya 3 thn | **ROI 3 tahun** | ROI 5 tahun | NPV 3 thn |
|---|---|---|---|---|---|---|
| Optimistic | Input ulang hilang 95%; WhatsApp 85%; rekonsiliasi 65%; salah input turun 85%; stok dan loyalti 0,4%; susut turun 15%; legacy 400; modal kerja turun 5%; pesanan terselamatkan 75%; biaya −10% | 5.322 | 3.980 | **+33,7%** | +127,5% | +843 |
| **Realistic** | Asumsi dasar (7.2) | 4.340 | 4.422 | **−1,9%** | **+65,6%** | −292 |
| Conservative | Input ulang hilang 60%; WhatsApp 50%; rekonsiliasi 30%; salah input turun 40%; stok dan loyalti 0,15%; susut turun 6%; legacy 150; modal kerja turun 2%; peluang denda 1%; terselamatkan 40%; biaya +20% | 2.536 | 5.306 | **−52,2%** | −20,9% | −2.440 |

**Arus kas kumulatif (Realistic):** T1 −1.320 · T2 −1.609 (**puncak kebutuhan kas**) · T3 −82 · T4 +1.941 ·
T5 +3.927. **Balik modal ≈ bulan ke-37.** NPV 5 tahun (diskonto 10%) = **+Rp2.323 juta**.

**ROI 3 tahun negatif tipis dan tidak diatur agar positif.** Manfaat besar baru muncul setelah migrasi selesai.
Proyek lebih tepat dinilai pada horizon 5 tahun dan sebagai penutup risiko kepatuhan.

### 7.4 Asumsi terbesar

Efek tiap asumsi terhadap ROI 3 tahun (dasar: −1,9%), diurutkan dari yang paling merugikan:

| Perubahan | ROI 3 tahun | Selisih |
|---|---|---|
| **Biaya naik 20%** | −18,2% | −16,4 poin |
| Risk avoidance = 0 | −13,5% | −11,6 poin |
| **Rekonsiliasi hanya 25% (bukan 50%)** | −11,5% | −9,7 poin |
| **Volume pesanan online setengahnya (165/hari)** | −10,1% | −8,2 poin |
| Penurunan susut hanya 6% | −9,8% | −8,0 poin |
| Hemat sistem lama = 0 | −8,6% | −6,8 poin |
| **Input ulang hanya 2 menit per pesanan** | −8,3% | −6,4 poin |
| Stok kosong pulih hanya 0,15% | −7,2% | −5,3 poin |
| Uplift loyalti hanya 0,15% | −6,8% | −4,9 poin |
| **Input ulang hilang hanya 60% (bukan 90%)** | −6,1% | −4,3 poin |
| Margin 14% (bukan 16%) | −4,4% | −2,6 poin |
| **Pesanan WhatsApp = 0** | −3,7% | −1,8 poin |
| **Pesanan gagal saat gangguan = 0** | −2,9% | −1,0 poin |
| **Volume pesanan online dua kali lipat (660/hari)** | **+14,5%** | +16,4 poin |
| Biaya turun 20% | **+22,7%** | +24,5 poin |

**Titik impas:** ROI 3 tahun mencapai nol pada **≈367 pesanan online per hari** (asumsi dasar 330), dengan asumsi
lain tetap. Pada horizon 5 tahun, ROI tetap positif walau volume pesanan sangat kecil, karena manfaat platform
(rekonsiliasi, susut, stok) tidak bergantung pada pesanan online. **Asumsi paling berbahaya:** (1) **biaya**,
terutama perubahan sisi vendor POS dan gaji tim; (2) **volume pesanan online 330/hari**, tebakan (≈2,2% dari
≈15.000 transaksi harian), maka ukur 30 hari sebelum Fase 2; (3) **pendapatan Rp700 miliar**, yang menggerakkan
hampir semua manfaat berbasis persentase. Validasi ketiganya lebih dulu (Lampiran B dan E).

> **Catatan:** manfaat "efisiensi" adalah jam yang *terbebaskan*, bukan uang tunai. Nilai ini baru nyata bila
> jam itu dipakai untuk pekerjaan bernilai atau mengurangi lembur.
>
> **Untuk laporan:** tampilkan rumus ROI, NPV, payback; jelaskan arti *ramp*; dan sertakan skrip/spreadsheet
> perhitungan sebagai lampiran agar dosen bisa memeriksa.

---

## 8. Timeline & Phasing (Gantt)

T0 = Januari 2027 [A].

```mermaid
gantt
  title Roadmap Integrasi Manna Kampus 2027-2029
  dateFormat YYYY-MM-DD
  axisFormat %b %y
  section Fase
  Fase 1 Foundation              :f1, 2027-01-01, 2027-03-31
  Fase 2 Data Layer              :f2, 2027-04-01, 2027-09-30
  Fase 3 Core Migration          :f3, 2027-10-01, 2028-06-30
  Fase 4 Optimization            :f4, 2028-07-01, 2029-12-31
  section Fokus pesanan
  Formulir pesanan WhatsApp      :crit, wa1, 2027-02-01, 2027-03-31
  Order-to-POS MVP (1 gerai)     :crit, otp, 2027-01-01, 2027-06-30
  Adaptor WhatsApp Business      :wa2, 2027-05-01, 2027-08-31
  Order-to-POS drop point MK1-MK6 :otp2, 2027-07-01, 2027-12-31
  Marketplace (bila terbukti)    :mp, 2028-01-01, 2028-06-30
  section Gerai
  Pilot edge 1 gerai             :p1, 2027-04-01, 2027-09-30
  Gelombang 2 (2 gerai)          :g2, 2027-10-01, 2028-03-31
  Gelombang 3 (7 gerai)          :g3, 2028-01-01, 2028-06-30
  Decommission alur lama         :dc, 2028-04-01, 2028-12-31
  section PDP dan keamanan
  PDP Quick Start                :crit, pdp, 2027-01-04, 30d
  Kepatuhan PDP berjalan         :pdp2, 2027-02-03, 2029-12-31
  DR drill + audit 2027          :milestone, 2027-12-01, 0d
  DR drill + audit 2028          :milestone, 2028-12-01, 0d
  DR drill + audit 2029          :milestone, 2029-12-01, 0d
```

**Dependensi utama:** Order-to-POS di drop point MK1–MK6 menunggu **MDM produk** (pemetaan SKU online ↔ PLU POS,
Fase 2); adaptor WhatsApp menunggu Order Hub stabil (Fase 1); Gelombang 2–3 menunggu **pilot edge lulus uji offline
24 jam**; decommission menunggu paralel run dengan selisih ≤0,1% selama 30 hari.

### Exit criteria per phase

| Phase | Exit criteria (semua harus terpenuhi) |
|---|---|
| 1 (bulan 3) | API Gateway + SSO jalan di produksi; Order Hub + Outbox + DLQ berjalan; **pesanan WhatsApp dicatat lewat formulir Order Hub, 0 pesanan WhatsApp diketik langsung ke POS di gerai pilot**; **MVP Order-to-POS mode bayangan di 1 gerai: ≥95% pesanan terbentuk otomatis di POS ≤10 detik dan cocok dengan catatan kasir selama 14 hari**; uji chaos: modul stok dimatikan, 0 pesanan hilang; alur F2 lewat gateway untuk 1 gerai; dasbor penjualan harian; observabilitas aktif (log, metrik, trace, alert DLQ); **PDP Quick Start selesai**; ADR pertama dan ARB berjalan; **volume pesanan online dan WhatsApp terukur 30 hari** |
| 2 (bulan 9) | Medallion Bronze/Silver/Gold jalan dengan uji dbt; DQ score Produk ≥90, Pelanggan ≥85, Stok ≥90; MDM produk dan member (duplikat ≤2%); Modul Consent dan Stok + reservasi aktif; adaptor WhatsApp Business live (≥90% pesanan WhatsApp tercatat otomatis/terstruktur); **pilot edge lulus uji offline 24 jam**; **Order-to-POS live tanpa input ulang di gerai pilot (≥98%)**; contract test (Pact) dan uji beban k6 lulus; DPIA-1 selesai |
| 3 (bulan 18) | Modul Harga+Promo, Stok, Loyalti, Pesanan berjalan; 10 gerai pada platform baru; ambil di gerai aktif dengan stok akurat; **semua pesanan (app, web, WhatsApp, dan marketplace bila ada) masuk POS otomatis**; alur file lama dimatikan; selisih paralel ≤0,1% selama 30 hari; tutup buku harian otomatis |
| 4 (bulan 36) | Biaya cloud ≤0,1% pendapatan; katalog data aktif; prakiraan permintaan (ML) untuk kategori utama; DQ: Produk ≥98, Pelanggan ≥95, Stok ≥97, Keuangan ≥99,5; DR drill lulus (RTO 1 jam / RPO 5 menit); modul lama dimatikan; audit keamanan dan PDP tanpa temuan kritis; keputusan ekstraksi modul tercatat di ADR |

**Gerbang Go/No-Go tiap gelombang gerai:** skor DQ memenuhi target; uji offline lulus; pelatihan selesai ≥95%
staf gerai; rollback teruji (≤1 jam); tidak ada insiden keamanan kritis yang terbuka; pengujian 4.6 hijau.

---

## 9. Future Trends & Adaptability (nilai tambah)

### 9.1 Trend yang dianalisis (min 3)

| Trend | Dampak potensial | Adaptasi roadmap |
|---|---|---|
| **AI/ML** | Prakiraan permintaan dan saran restock; deteksi anomali kasir dan susut; asisten untuk manajer | Simpan event ≥24 bulan di gudang data sebagai bahan latih. Mulai dari data **non-pribadi** (SKU, stok). Pemrosesan profil pelanggan wajib DPIA dan persetujuan [F][P13] |
| **Data mesh (versi ringan)** | Pemilik domain bertanggung jawab atas datanya | Sudah ada Data Owner per domain. Data product berupa model dbt dengan kontrak dan uji [P31]. Skala kecil: tidak perlu platform mesh penuh |
| **Serverless dan autoscaling** | Beban melonjak pada promo Jumat [F][P4] dan musim libur | Layanan ringan (notifikasi, ekspor) dievaluasi di Cloud Run. Autoscaling Cloud Run untuk Platform Omni |
| **Pembayaran digital (QRIS, transfer real-time)** | Pembayaran tanpa tunai makin dominan; rekonsiliasi lebih sering | Adaptor Pembayaran terpisah; event `payment.settled`; rekonsiliasi otomatis |
| **Composable commerce dan retail media** | Aplikasi dan web terdiri dari layanan yang bisa diganti | API-first sejak awal; kontrak OpenAPI; layanan domain terpisah |
| **Label rak elektronik (ESL)** | Harga di rak otomatis sama dengan harga kasir | Layanan Harga+Promo menjadi sumber tunggal; ESL dapat menjadi konsumen event `price.changed` |

### 9.2 Exit strategy

| Teknologi | Jika harus pindah | Cara | Perkiraan upaya |
|---|---|---|---|
| **RabbitMQ** | Beban tumbuh sangat besar atau perlu stream processing | Konsumen memakai CloudEvents + AsyncAPI; tulis adaptor; pindah ke Kafka, NATS, atau Pub/Sub; jalankan paralel (dual-publish) | ≈2–3 bulan [A] |
| **BigQuery** | Biaya naik atau perlu kontrol lebih | Data mentah juga disimpan di Parquet pada Cloud Storage; model dbt dipindah ke PostgreSQL, ClickHouse, Snowflake, atau Databricks; sesuaikan dialek SQL | ≈1–2 bulan per kumpulan model [A] |
| **APISIX** | Fitur atau lisensi berubah | Rute dan kebijakan dalam konfigurasi deklaratif; pindah ke Kong, Envoy, atau gateway cloud | ≈6–8 minggu [A] |
| **Keycloak** | Beban operasi terlalu berat | OIDC/SAML standar; ekspor pengguna; pindah ke IAM cloud atau SaaS | ≈2 bulan [A] |
| **Cloud (GCP)** | Harga atau kepatuhan berubah | Infrastruktur sebagai kode (Terraform); kontainer portabel; layanan terkelola diganti per layanan | ≈3–6 bulan [A] |
| **Modular Monolith** | Satu modul butuh skala atau rilis terpisah (pemicu di 5.3) | Modul sudah punya skema DB dan antarmuka/event sendiri; ekstrak dengan Strangler Fig: gateway mengarahkan rute modul ke layanan baru, jalankan *shadow traffic*, lalu alihkan | ≈1–2 bulan per modul [A] |
| **WhatsApp Business Platform / BSP** | Tarif atau aturan berubah | Adaptor kanal terpisah; ganti BSP atau kembali ke formulir Order Hub (Fase 1) tanpa mengubah POS | ≈2–4 minggu [A] |

> **Catatan v2:** tren *Event Mesh* dan *AI-driven Data Quality* dapat ditambahkan bila ingin nilai tambah lebih:
> deteksi anomali otomatis pada skor DQ harian (mis. lonjakan stok negatif) memakai data gold yang sudah ada.

---

## 10. Refleksi Tim (nilai tambah)

> **Draf awal.** Tulis ulang dengan pengalaman kelompok. Bagian ini akan ditanyakan saat tanya jawab pekan 15.

### 10.1 Tradeoff utama yang kami temukan

Tradeoff terbesar: **kesederhanaan vs kesiapan tumbuh.** Beban Manna Kampus kecil (≈7,5 event/detik). Kami memilih
Modular Monolith, Cloud Run, dan RabbitMQ, bukan microservices, Kubernetes, dan Kafka. Harga tradeoff ini: bila
bisnis tumbuh sangat besar, kami harus mengekstrak modul dan mungkin pindah broker; jalurnya sudah disiapkan (9.2).
Tradeoff kedua: **kecepatan vs tata kelola.** Tata kelola dibuat bertahap; hanya **PDP Quick Start** yang dikerjakan
lebih dulu karena ada tenggat hukum 16 Januari 2027. Tradeoff ketiga: **ROI.** ROI 3 tahun sedikit negatif (−1,9%);
kami melaporkannya apa adanya. Tradeoff keempat: **fokus sempit vs platform luas.** Pesanan online dan WhatsApp hanya
≈40% manfaat, tetapi menjadi pintu masuk yang bisa dibuktikan cepat dan dirasakan langsung oleh pelanggan.

### 10.2 Lesson learned

- Masalah integrasi sering terlihat dari sisi pelanggan lebih dulu. Pengalaman satu anggota (aplikasi error →
  WhatsApp → input manual) membuka dua akar masalah yang berbeda: ketahanan kanal dan integrasi ke POS.
- Data internal perusahaan sering tidak tersedia. Kami belajar memisahkan **fakta, pengalaman langsung, observasi,
  asumsi, dan hal yang harus divalidasi**.
- Tentukan **SoR tiap data dulu** (Modul 2), baru pilih alat (Aturan Emas 1). Dependency matrix langsung
  menunjukkan Multiple SoR harga dan race condition stok.
- Hitung beban **sebelum** memilih teknologi. Angka 7,5 event/detik mengubah pilihan kami dua kali: Kafka → RabbitMQ
  (v1) dan Kubernetes → Cloud Run (v2).
- Skor evaluasi teknologi bersifat subjektif. Selisih tipis harus diuji dengan PoC.
- Kepatuhan PDP adalah persyaratan desain, bukan tambahan di akhir. Formulir registrasi yang tampak biasa ternyata
  memuat persetujuan tergabung.
- *(Tambahkan pelajaran dari materi pekan 1–14 yang paling berguna bagi Anda.)*

### 10.3 Kalau diulang

- Kami akan **mewawancarai orang TI dan CS Mirota lebih awal** untuk memastikan apakah input manual dari WhatsApp
  adalah prosedur rutin atau hanya saat gangguan.
- Kami akan **mencatat pengalaman pelanggan saat itu juga** (tangkapan layar error, jam, versi aplikasi), karena
  bukti seperti ini paling kuat tetapi mudah hilang.
- Kami akan membuat **PoC kecil** (RANCANGAN-PROTOTYPE.md) sebelum menilai teknologi, dan membangun model ROI dengan
  analisis Monte Carlo sederhana, bukan hanya tiga skenario.

### 10.4 Ethics reflection

| Pihak | Diuntungkan | Dirugikan atau berisiko |
|---|---|---|
| Pelanggan (banyak mahasiswa) | Promo konsisten; stok akurat; hak data lebih jelas | Profil belanja bisa disalahgunakan; konsolidasi data memperbesar dampak bila bocor |
| Kasir dan staf gerai | Kerja manual berkurang; shift lebih tertib | Otomasi dapat mengurangi pekerjaan; metrik kinerja dapat menjadi alat pengawasan |
| Pemasok kecil dan UMKM lokal | Pemesanan lebih cepat dan terlacak | Data penjualan transparan dapat memperkuat posisi tawar Mirota |
| Pemilik dan manajemen | Efisiensi; kepatuhan; keputusan berbasis data | Biaya awal besar; ketergantungan vendor |
| Vendor teknologi | Kontrak baru | Lock-in bila rencana keluar diabaikan |

Sebagai arsitek, kami bertanggung jawab atas **minimalisasi data** (jangan
kumpulkan yang tidak perlu), **transparansi** (pelanggan tahu data dipakai
untuk apa), dan **keadilan** (tidak ada harga atau layanan berbeda yang
merugikan kelompok tertentu). Keputusan yang paling berdampak: memperlakukan
data konter obat sebagai Restricted dan tidak memakainya untuk personalisasi.

Tambahan v2: memindahkan pesanan WhatsApp dari ponsel staf ke sistem **mengurangi** risiko kebocoran data pelanggan,
tetapi juga membuat staf CS lebih mudah diukur kinerjanya. Metrik dipakai untuk memperbaiki proses, bukan untuk
menghukum individu.

---

## Lampiran A. Register Asumsi

> **Catatan v2:** A17 diperbarui (kini didukung pengalaman langsung); A18–A22 baru untuk kanal WhatsApp dan gangguan aplikasi.

| ID | Asumsi | Nilai | Dasar | Cara validasi | Owner validasi |
|---|---|---|---|---|---|
| A1 | Pendapatan tahunan | Rp700 miliar | Tebakan untuk 10 gerai ramai | Tanya manajemen; cek laporan keuangan | Keuangan |
| A2 | Margin kotor | 16% | Perkiraan retail swalayan | Laporan laba rugi | Keuangan |
| A3 | Rata-rata keranjang | Rp128 ribu | Perkiraan; menghasilkan ≈15.000 transaksi/hari | Data POS | Operasional |
| A4 | Jam manual per tahun | 28.000 | = 8.030 (input ulang pesanan) + 20.000 (rekonsiliasi dll.), dibulatkan | Time-and-motion + sampling 2 minggu | Operasional |
| A5 | Biaya per jam pegawai | Rp45.000 | Gaji dan beban, wilayah DIY | Data SDM | SDM |
| A6 | Share jam rekonsiliasi terbebaskan | 50% | Hasil otomasi rekonsiliasi | Pilot | Tim proyek |
| A7 | Stok kosong yang pulih | 0,3% pendapatan | Perkiraan | Data stok kosong di POS | Merchandising |
| A8 | Susut dasar dan penurunan | 0,6% dan −12% | Perkiraan | Data opname | Gudang |
| A9 | Peluang insiden/denda | 1,5% dan 4% per tahun | Perkiraan kualitatif | Penilaian risiko DPO | DPO |
| A10 | Biaya FTE tambahan | Rp180 juta per tahun | Rp15 juta/bulan semua beban | Data SDM | SDM |
| A11 | Perubahan vendor POS | Rp280 juta (3 thn) | Perkiraan | Penawaran vendor | TI |
| A12 | Arsitektur As-Is | Bagian 2 | Hipotesis | Lampiran B | TI |
| A13 | Pesanan online per hari (semua kanal) | 330 (≈33 per gerai) | Tebakan, ≈2,2% dari transaksi harian. **Asumsi paling menentukan fokus proyek.** | Data dasbor admin 30 hari | E-commerce |
| A14 | Menit input ulang per pesanan | 4 | Tebakan | Time-and-motion 20 pesanan per gerai | Operasional |
| A15 | Porsi input ulang yang hilang | 90% | Sisa 10% untuk kasus tepi | Pilot Order-to-POS | Tim proyek |
| A16 | Pesanan salah/retur dan biayanya | 3% dan Rp25.000 per kasus | Tebakan | Data admin dan wawancara | Operasional |
| A17 | Jalur WhatsApp diproses manual ke POS | benar untuk ≥1 kasus | **Pengalaman langsung anggota kelompok [F-PL]** | Wawancara CS dan kasir; hitung pesanan WhatsApp 30 hari | Kelompok |
| A18 | Pesanan WhatsApp per hari (semua gerai) | 40 | Tebakan (≈12% dari pesanan online) | Hitung chat pesanan di WhatsApp CS selama 30 hari | E-commerce / CS |
| A19 | Menit penanganan per pesanan WhatsApp (chat + input ulang) | 6 | Tebakan; lebih lama dari pesanan app karena teks bebas | Time-and-motion 20 pesanan | Operasional |
| A20 | Porsi pesanan online yang gagal karena gangguan dan tidak pindah kanal | 1,5% | Tebakan; didukung ulasan "sering error" [P41][P3] | Log error aplikasi + pemantauan uptime 30 hari | TI |
| A21 | Rata-rata keranjang pesanan online | Rp150 ribu | Perkiraan; sedikit di atas keranjang gerai | Data dasbor admin | E-commerce |
| A22 | Biaya WhatsApp Business Platform | Rp18–24 juta/tahun | Perkiraan langganan BSP + pesan template utilitas | Penawaran BSP; tarif resmi Meta [P50] | TI |

## Lampiran B. Panduan Validasi As-Is (wawancara)

Narasumber: manajer TI, manajer operasional/gerai, merchandising, keuangan,
marketing/CRM, kasir senior. Catat jawaban sebagai **[F-wawancara]**.

| Topik | Pertanyaan |
|---|---|
| Sistem | Apa saja aplikasi yang dipakai? Siapa vendornya? Berapa umurnya? Siapa pemilik tiap sistem? |
| POS | Merek dan versi POS? Database apa? Apakah ada API, atau hanya akses DB? Berapa transaksi per gerai per hari? |
| Integrasi | Bagaimana harga dan promo dikirim ke gerai? Seberapa sering? Bagaimana transaksi sampai ke pusat? Apa yang dikerjakan manual? |
| Stok | Seberapa sering opname? Seberapa akurat stok sistem? Bagaimana stok aplikasi dihitung? |
| Aplikasi | Siapa pembuat aplikasi? Ada versi Android? Bagaimana pesanan online diproses di gerai? |
| Loyalti | Di mana data MKMC disimpan? Berapa jumlah member? Bagaimana poin dihitung antar gerai? |
| Undian | Bagaimana kupon dicetak dan diundi? Data apa yang dikumpulkan? |
| Keuangan | Berapa hari untuk tutup buku? Bagaimana rekonsiliasi EDC/QRIS? |
| Jaringan | Jenis jaringan per gerai? Seberapa sering putus? Ada link cadangan? |
| Keamanan | Siapa mengelola akses? Ada MFA? Backup dan uji restore? Insiden masa lalu? |
| PDP | Data pribadi apa yang dikumpulkan? Ada kebijakan privasi? Siapa penanggung jawab? Ada perjanjian dengan vendor? |
| Biaya | Anggaran TI tahunan? Biaya lisensi tiap sistem? |
| Skala | Pendapatan, jumlah SKU, jumlah staf TI |
| Pesanan online | Dari mana pesanan masuk (app, web, Tokopedia, Blibli)? Siapa yang melihat pesanan di gerai? **Apakah kasir mengetik ulang item ke POS? Berapa menit per pesanan?** Bagaimana poin MKMC dan kupon undian dicatat untuk pesanan online? Bagaimana stok online dikurangi? Berapa pesanan per hari per gerai? Berapa persen pesanan salah atau dibatalkan? Bagaimana barang kosong saat picking ditangani? Siapa yang menutup status pesanan? |
| WhatsApp CS | Siapa yang memegang nomor WhatsApp CS? Berapa chat pesanan per hari? Apakah pesanan dari WhatsApp **selalu** dimasukkan manual ke POS, atau hanya saat aplikasi error? Bagaimana poin MKMC dan kupon dicatat untuk pesanan WhatsApp? Berapa lama chat disimpan? |
| Gangguan aplikasi | Seberapa sering aplikasi/web error dalam 3 bulan terakhir? Siapa vendor aplikasinya dan apa SLA-nya? Apakah ada pemantauan uptime? |
| Observasi | Ukur antrean kasir di jam sibuk; catat perbedaan harga antar gerai untuk 30 SKU yang sama; **time-and-motion 20 pesanan ambil-di-gerai per gerai pilot (Lampiran E)** |

## Lampiran C. Rincian Biaya (Rp juta)

| Kelompok | Baris | T1 | T2 | T3 | Total |
|---|---|---|---|---|---|
| License, layanan, kepatuhan | Dukungan komersial / layanan terkelola cadangan | 60 | 60 | 60 | 180 |
| | Keamanan (EDR, pemindaian, WAF) | 90 | 100 | 100 | 290 |
| | Pentest eksternal | 50 | 50 | 50 | 150 |
| | DPO / penasihat PDP eksternal | 40 | 40 | 40 | 120 |
| | **WhatsApp Business Platform via BSP** (baru) | 18 | 24 | 24 | 66 |
| Cloud + edge | **Cloud Run (modular monolith + worker) + 1 VM (RabbitMQ, APISIX)** (v1: GKE 110/120/130) | 45 | 55 | 60 | 160 |
| | Database terkelola (Cloud SQL PostgreSQL HA) | 60 | 65 | 70 | 195 |
| | Gudang data + storage + egress | 20 | 30 | 40 | 90 |
| | Observabilitas terkelola + backup/DR (v1: 40/50/55) | 35 | 45 | 50 | 130 |
| | Jaringan (VPN + link LTE cadangan) | 30 | 40 | 40 | 110 |
| | Edge node + UPS (2, 6, 2 gerai) | 20 | 60 | 20 | 100 |
| Salary | 3, 3, 2 FTE × Rp180 juta (+5% per tahun) | 540 | 567 | 397 | 1.504 |
| Training | Pelatihan dan sertifikasi, tanpa Kubernetes (v1: 80/50/30) | 60 | 40 | 25 | 125 |
| Transition | Adaptor Order-to-POS + perubahan vendor POS | 150 | 120 | 40 | 310 |
| | **Adaptor kanal WhatsApp + formulir Konsol Staf** (baru) | 40 | 10 | 0 | 50 |
| | Migrasi dan pembersihan data | 80 | 60 | 20 | 160 |
| | Paralel run + dukungan cutover | 60 | 100 | 30 | 190 |
| | QA dan uji keamanan kontraktor | 40 | 40 | 10 | 90 |

**Komposisi tim inkremental:** 1 arsitek/PM, 1 insinyur integrasi/backend, 1 insinyur data (T1–T2); di T3 tinggal
2 orang, lalu operasi rutin masuk tim TI yang ada (dihitung 1 FTE di biaya jalan T4–T5).

## Lampiran D. Backlog 90 Hari Pertama (Fase 1)

| Minggu | Fokus | Hasil |
|---|---|---|
| 1–2 | Kickoff, tunjuk owner, wawancara (Lamp. B), **PDP Quick Start** dimulai | Daftar sistem tervalidasi; SOP kebocoran v1; PIC PDP |
| 3–4 | Landing zone cloud (Terraform), jaringan, akun, SSO Keycloak, repositori + CI/CD | Lingkungan dev dan produksi; pipeline hijau |
| 5–6 | APISIX + rute pertama; observabilitas dasar; replika baca POS | Gateway aktif; metrik dan log mengalir |
| 7–8 | Airbyte → BigQuery → dbt: model penjualan harian; dasbor | **Quick win:** dasbor penjualan semua gerai |
| 9–10 | Kontrak OpenAPI/AsyncAPI untuk `order.*`; **adaptor Order-to-POS mode bayangan di 1 gerai**; alur F2 (harga+promo) lewat gateway | Pesanan online muncul otomatis di POS pilot (kasir masih memverifikasi); promo tiba ≤5 menit |
| 11–12 | ROPA v1, DPIA-1 draf, kebijakan privasi baru; uji pemulihan backup; review Fase 1 | **Exit criteria Fase 1** terpenuhi; keputusan lanjut ke Fase 2 |

> **Catatan v2 untuk Lampiran D:** minggu 3–4 menyiapkan Cloud Run + VM RabbitMQ (bukan cluster Kubernetes);
> minggu 5–6 menambah **formulir pesanan WhatsApp di Konsol Staf** sebagai quick win pertama yang dirasakan CS.

---

## Lampiran E. Protokol Bukti: Ulasan Google Maps dan Observasi Lapangan

> **Status:** ulasan Google Maps belum dikumpulkan; isinya tidak dapat diakses lewat alat yang dipakai saat menyusun
> draf. **Ulasan tidak boleh dikarang.** Bagian ini panduan bagi kelompok untuk mengumpulkannya sendiri.

**Langkah mengumpulkan ulasan Google Maps**

1. Buka Google Maps, cari tiap gerai ("Manna Kampus Simanjuntak", "Babarsari", "Supeno", "Palagan", "Godean", "Imogiri", "Gondomanan", "Kaliurang", "DM Baru 7").
2. Buka tab **Ulasan**, urutkan **Terbaru**, lalu cari kata kunci: `online`, `pesan`, `pesanan`, `aplikasi`, `app`, `kasir`, `antre`, `ambil`, `drop point`, `input`, `diketik`, `stok`.
3. Salin kutipan (maksimal 1–2 kalimat), catat tanggal dan rating, ambil tangkapan layar.
4. Jangan menulis ulasan palsu atau meminta orang mengulas demi proyek ini.

**Tabel pencatatan (isi dan tempel ke Bagian 2.3a)**

| No | Gerai | Pengulas (inisial) | Tanggal | Rating | Kutipan | Kategori | Bukti (tautan/screenshot) | Pencatat |
|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | |

Kategori: **A** kasir input ulang/manual, **B** antre atau pesanan lama, **C** stok tidak sesuai, **D** aplikasi error, **E** lainnya.

**Syarat kecukupan:** ≥30 ulasan terkait online dari ≥5 gerai. Laporkan jumlah per kategori. Jika kategori A
hanya sedikit atau nol, tulis itu apa adanya dan andalkan observasi. Ulasan condong ke pengalaman ekstrem,
jadi jangan klaim proporsi pelanggan.

**Observasi lapangan (bukti utama klaim input ulang)**

| Item | Rancangan |
|---|---|
| Sampel | 20 pesanan ambil-di-gerai per gerai pilot, jam sibuk dan sepi |
| Yang diukur | Detik dari pelanggan tiba sampai struk; apakah kasir mengetik item; jumlah item; kesalahan yang dikoreksi |
| Alat | Lembar catat dan stopwatch; foto layar kasir **tanpa wajah pelanggan** |
| Wawancara | 2 kasir senior dan 1 admin MK Online (pertanyaan di Lampiran B) |
| Ukuran hasil | Rata-rata dan median menit per pesanan; persentase pesanan dengan koreksi |

**Etika dan PDP:** minta izin manajemen sebelum observasi; jangan merekam wajah atau data pelanggan; nama
pengulas dapat termasuk data pribadi, jadi tulis inisial; simpan tangkapan layar di folder privat kelompok.

**Pakai hasilnya:** ganti A14 dan A17 (Lampiran A) dengan hasil ukur, lalu jalankan ulang model Bagian 7.

---

## Lampiran F. Peta Materi IAK → Roadmap → Laporan

> **Catatan v2:** lampiran baru. Isi roadmap tetap mengikuti template; lampiran ini menunjukkan **alasan dan cara
> kerjanya berbasis materi**. Tidak semua isi materi dipakai: yang dipakai dipilih karena menjawab masalah nyata
> Manna Kampus, dan yang tidak dipakai diberi alasan.

### F.1 Konsep yang dipakai

| Modul | Konsep | Dipakai di | Mengapa relevan untuk Manna Kampus | Yang diuraikan di laporan |
|---|---|---|---|---|
| 1 | Evolusi EAI; rumus $\frac{N(N-1)}{2}$ | 2.2 | 14 aplikasi, 10 alur manual; tiap kanal baru menambah koneksi | Evolusi P2P → hub → API-led; hitungan 91 vs 14 |
| 1 | 6 Business Drivers | 1 | Efisiensi, SSoT, order-to-cash, omnichannel, kepatuhan PDP, skalabilitas | Pemetaan pain point ke driver |
| 1 | Zachman | 3.0 | Memastikan semua sudut pandang Order-to-POS tercakup | Matriks 4×6 dan cara mengisinya |
| 1 | TOGAF ADM; Gap Analysis KEEP/CHANGE/GAP/RETIRE; Quick Wins/Strategic Bets | Cara kerja, 4.1 | Urutan kerja dan keputusan per aplikasi | Fase ADM ↔ bagian dokumen |
| 1 | Business Capability Model L0–L2; Application Capability Matrix | 2.1a | Menemukan redundansi harga/stok dan GAP pesanan WhatsApp | Hierarki dan matriks |
| 2 | Taksonomi data; SoR (termasuk level atribut); Data Source Catalog | 2.2b | Harga punya 3 penulis; pesanan WhatsApp tanpa SoR | Definisi dan contoh |
| 2 | Dependency Matrix; konflik Multiple SoR, Race Condition, Cascading, Cyclical | 2.2b | Overselling stok; siklus POS ↔ MKMC | Cara membaca R/RW |
| 2 | 6 dimensi kualitas data; skor prioritas BV × Feasibility | 2.2b, 4.1a, 6.1 | Menentukan gelombang integrasi secara terukur | Rumus dan alasan skor |
| 3 | Prinsip Erl (loose coupling, contract, reusability, autonomy, statelessness, discoverability) | 3.2, 6.1a | Kanal baru tidak boleh mengubah POS | Contoh tiap prinsip di Order Hub |
| 3 | Orkestrasi vs koreografi | 3.3d | Status pesanan butuh satu orkestrator | Perbandingan dan alasan memilih orkestrasi |
| 3 | Service governance: SLA, OAuth2/JWT, rate limit, SemVer, Postel's Law, siklus 7 fase | 6.1a | Kontrak dipakai vendor app, adaptor POS, WhatsApp | Kebijakan gateway dan versioning |
| 4 | 6 batasan REST; semantik HTTP; RFC 7807; `Idempotency-Key` | 3.3e | Mencegah pesanan ganda saat jaringan seluler putus | Desain endpoint dan contoh error |
| 4 | JSON Schema 2020-12 | 3.3e | Model pesanan kanonik divalidasi di gateway | Skema lengkap |
| 4 | Piramida pengujian; Pact; k6 | 4.6 | Gerbang Go/No-Go gerai | Rencana uji dan target |
| 5 | EIP: Translator, Normalizer, Content-Based Router, Content Enricher, Content Filter, Scatter-Gather, Request-Reply, Idempotent Receiver, Competing Consumers, DLQ, Messaging Gateway | 3.2 | Setiap pola menjawab satu kebutuhan nyata (tabel 3.2) | Diagram tiap pola pada alur pesanan |
| 5 | Broker RabbitMQ vs Kafka; *at-least-once* + idempotensi; retry + DLQ | 3.2, 5.3, 6.2a | Beban kecil, butuh routing per gerai | Perbandingan broker |
| 6 | Prinsip Newman; Hukum Conway; distributed monolith | 3.2, 5.3 | Tim 3 orang → Modular Monolith | Alasan tidak memilih microservices |
| 6 | DDD: bounded context, ubiquitous language, context mapping (ACL, Customer-Supplier, Conformist, OHS) | 3.2 | POS lama dibungkus ACL | Peta konteks |
| 6 | Strangler Fig; sinkron vs asinkron ($0{,}999^4$) | 3.2, 4.2 | Migrasi tanpa menghentikan penjualan | Langkah strangler per gerai |
| 6 | Saga (orkestrasi + kompensasi); Transactional Outbox | 3.3b, 3.3d | Pesanan tidak hilang; tidak ada *dual-write* | Diagram Saga dan Outbox |
| 7 | Twelve-Factor; container; resiliensi (Timeout, Retry + Jitter, Circuit Breaker, Bulkhead, Fallback) | 6.2a | **Kasus aplikasi error yang dialami kelompok** | Parameter dan skenario gagal |
| 7 | Logs, metrics, traces; W3C Trace Context; CI/CD canary dan blue-green | 6.2a | Gangguan terdeteksi sebelum pelanggan mengeluh | Contoh trace satu pesanan |
| 8 | OLTP vs OLAP; ELT vs ETL; Medallion; incremental/CDC; SCD Type 2; fail fast + karantina | 3.3f | Analitik penjualan dan riwayat harga | Model bintang dan contoh SCD2 |
| 9 | 5 Aturan Emas | Seluruh dokumen | Dasar setiap keputusan teknologi | Satu contoh keputusan per aturan |

### F.2 Konsep yang sengaja tidak dipakai (dan alasannya)

| Konsep | Alasan tidak dipakai |
|---|---|
| ESB penuh | Titik gagal tunggal; mahal; cenderung menjadi gudang logika bisnis (Modul 5) |
| Microservices penuh + Kubernetes | Tim kecil; berisiko distributed monolith (Modul 6, Aturan Emas 5) |
| Kafka | Beban ≈7,5 event/detik; RabbitMQ Streams cukup untuk replay |
| SOAP/WSDL, WS-* | Tidak ada mitra B2B yang mewajibkan |
| gRPC | Modul berada dalam satu proses; tidak ada komunikasi antarlayanan berlatensi kritis |
| GraphQL | Konsumen sedikit dan seragam; belum ada masalah *over/under-fetching* |
| Saga koreografi | Status pesanan perlu satu tempat yang bisa dilihat CS dan pelanggan |
| Claim Check | Payload pesanan kecil |
| Lambda / Kappa | Tidak ada kebutuhan *stream processing*; batch 15 menit cukup |
| Shared Kernel | Menambah coupling antar konteks |

### F.3 Lima Aturan Emas → keputusan di dokumen

| Aturan Emas (Modul 9) | Keputusan |
|---|---|
| 1. Mulai dari arsitektur dan data, bukan alat | SoR dan dependency matrix (2.2b) disusun sebelum memilih stack (5) |
| 2. Tegakkan kontrak secara ketat | OpenAPI + AsyncAPI + JSON Schema; Pact di CI (3.3e, 6.1a) |
| 3. Asumsikan jaringan pasti gagal | Outbox, Retry + Jitter, Circuit Breaker, Idempotency, DLQ, store edge (6.2a) |
| 4. Data tidak valid dilarang mengalir | Validasi skema di gateway; uji dbt + tabel karantina (3.3f) |
| 5. Pertahankan kesederhanaan | Modular Monolith, Cloud Run, formulir WhatsApp sebelum chatbot (3.2, 3.3c, 5.3) |

---

## Lampiran G. Kerangka Laporan (uraian detail dari roadmap)

> Roadmap adalah ringkasan wajib sesuai template. Laporan menguraikan **mengapa dan bagaimana** dengan landasan
> teori. Prototype adalah bukti konsep. Kerangka berikut menjaga ketiganya selaras.

| Bab laporan | Isi | Sumber di roadmap | Materi IAK |
|---|---|---|---|
| 1. Pendahuluan | Latar belakang dari pengalaman langsung; rumusan masalah (2 akar masalah); tujuan; batasan (arsitektur internal hipotetis) | Exec Summary, 2.3, 2.3a | Modul 1.1 |
| 2. Landasan Teori | Hanya konsep yang dipakai (Lampiran F.1) dan alasan konsep yang tidak dipakai (F.2) | Lampiran F | Modul 1–9 |
| 3. Metodologi | TOGAF ADM sebagai urutan; sumber data dan tanda [F]/[F-PL]/[F-OBS]/[A]/[V]; cara validasi | Cara kerja, Lampiran A, B, E | Modul 1.3 |
| 4. Analisis As-Is | Profil, capability map, inventaris, integration map, $\frac{N(N-1)}{2}$, data catalog, dependency matrix, DQ, pain points, compliance | 2.0–2.4 | Modul 1, 2 |
| 5. Rancangan To-Be | Zachman, kapabilitas target, pola integrasi, EIP, bounded context, diagram, alur kritis, Saga, kontrak API, Medallion, NFR | 3.0–3.4 | Modul 3–8 |
| 6. Gap dan Migrasi | KEEP/CHANGE/GAP/RETIRE, skor prioritas, Strangler Fig, Order-to-POS MVP, migrasi data, cutover, risiko, pengujian | 4.1–4.6 | Modul 1, 2, 4, 6 |
| 7. Evaluasi Teknologi | Kriteria, skor, tradeoff, exit strategy | 5, 9.2 | Modul 9 |
| 8. Tata Kelola, Keamanan, PDP | DAMA, DQ 6 dimensi, service governance, keamanan, resiliensi, observabilitas, UU PDP + PP 33/2026 | 6 | Modul 2, 3, 7 |
| 9. Biaya, ROI, Timeline | Model biaya-manfaat, ROI/NPV/payback, sensitivitas, Gantt, exit criteria | 7, 8 | — |
| 10. Rancangan Prototype | Skenario demo, arsitektur prototype, hasil uji, keterbatasan | RANCANGAN-PROTOTYPE.md | Modul 4–7 |
| 11. Penutup | Kesimpulan, refleksi, etika, saran | 10 | — |

---

## Daftar Pustaka

> Sumber web diakses 26 November 2026. Buku, standar, dan spesifikasi
> dicantumkan dari pengetahuan penyusun; **periksa edisi dan halaman** sebelum
> mengutip. Tanda [P#] dipakai di seluruh dokumen.

### A. Profil dan sistem Mirota / Manna Kampus

- [P1] Jumbadi, S. P. (20 September 2025). *Masih Ingat Swalayan Legend Jogja Mirota Kampus yang Rajin Bikin Undian?* detikJogja. https://www.detik.com/jogja/bisnis/d-8121805/masih-ingat-swalayan-legend-jogja-mirota-kampus-yang-rajin-bikin-undian
- [P2] Mamikos. (2019). *Katalog Promo Supermarket Lokal, Mirota Awal Tahun 2019* (sejarah PT Mirota Nayan). https://mamikos.com/info/?p=15110
- [P3] Mirota Kampus. (2021). *Manna Kampus* [aplikasi iOS]. Apple App Store. https://apps.apple.com/id/app/manna-kampus/id1584928138?l=id
- [P4] Mojok. (t.t.). *Membandingkan 5 Cabang Mirota Kampus. Mana yang Jadi Juara?* https://mojok.co/terminal/membandingkan-5-cabang-mirota-kampus-mana-yang-jadi-juara/
- [P5] Gunawan, C. (t.t.). *Mirota Kampus, Surga Belanja Sih, tapi Antrenya Nggak Masuk Akal.* Mojok. https://mojok.co/terminal/mirota-kampus-surga-belanja-sih-tapi-antrenya-nggak-masuk-akal/
- [P6] Mojok. (t.t.). *Manna Kampus, Tempat Belanja Paling Pas di Jogja.* https://mojok.co/awam/manna-kampus-tempat-belanja-paling-pas-di-jogja/
- [P7] Mojok Terminal. (t.t.). Artikel tentang 10 cabang Manna Kampus dan cabang DM Baru 7. https://mojok.co/terminal/?p=204074
- [P8] Prajanti, S. K. (2020). *Analisis Pengaruh Citra Toko terhadap Sikap Positif dan Pembelian Impulsif Konsumen Mirota Kampus Yogyakarta* [Skripsi]. Universitas Gadjah Mada. https://etd.repository.ugm.ac.id/home/detail_pencarian_downloadfiles/482043

- [P39] Mojok. (t.t.). *Golden Campus, Rival Mirota Kampus yang Dilupakan Google dan Sejarah.* https://mojok.co/esai/golden-campus-rival-mirota-kampus-dilupakan-google-dan-sejarah/
- [P40] Mojok. (t.t.). *3 Dosa Mirota Kampus Jogja yang Awet Puluhan Tahun* (menyebut pergantian nama pada 2021). https://mojok.co/terminal/3-dosa-mirota-kampus-jogja-yang-awet-puluhan-tahun/
- [P41] Google Play. (2026). *Manna Kampus* [aplikasi Android, PT Mirota Nayan; rating 4,0 dari 467 ulasan]. https://play.google.com/store/apps/details?id=com.mirotakampus.mkonline
- [P42] Manna Kampus. (t.t.). *FAQ MK Online* (alur pesanan, pembayaran, pembatalan, refund). https://www.mirotakampus.com/ma/FAQ
- [P43] Manna Kampus. (t.t.). *About Us* (MK Online, opsi bayar, pengiriman, drop point). https://www.mirotakampus.com/id/About-us
- [P44] Tokopedia. (t.t.). *Toko Manna Kampus Online.* https://www.tokopedia.com/mannakampus (hanya judul hasil pencarian; belum dibuka)
- [P45] Blibli. (t.t.). *Manna Kampus Official Store.* https://www.blibli.com/merchant/manna-kampus/MIK-60049 (hanya judul hasil pencarian; belum dibuka)
- [P46] Repository UPN "Veteran" Yogyakarta. (t.t.). *Analisis Pemodelan Proses Bisnis Menggunakan Business Process Improvement pada Aplikasi Manna Kampus.* http://eprints.upnyk.ac.id/30724/ (metadata terlihat; isi belum dibaca)
- [P47] Manna Kampus. (t.t.). *Login/Registrasi* (formulir registrasi dan kalimat persetujuan). https://www.mirotakampus.com/id/loginform (diobservasi 2 Desember 2026)
- [P48] Manna Kampus. (t.t.). *Beranda Manna Kampus Online* (tautan WhatsApp Customer Service, klaim "Order 24 Jam", katalog dengan kode barang dan status stok). https://www.mirotakampus.com/id (diobservasi 2 Desember 2026)
- [P49] Manna Kampus. (2 Juli 2020). *Belanja Luar Biasa Murah Bisa Dapat Rumah* (aturan kupon Rp30.000, berlaku outlet dan online). https://www.mirotakampus.com/id/Blog/72/Tutorial-Belanja-Online

### B. Retail, omnichannel, POS, dan persediaan

- [P9] Brynjolfsson, E., Hu, Y. J., & Rahman, M. S. (2013). Competing in the age of omnichannel retailing. *MIT Sloan Management Review, 54*(4), 1–7.
- [P10] Rosari, A. & Wibisono, M. A. (2017). *Perancangan Sistem Pemesanan pada Modern Minimarket (Studi Kasus Modern Minimarket Prawirotaman, Yogyakarta)* [Skripsi]. Universitas Gadjah Mada. https://etd.repository.ugm.ac.id/home/detail_pencarian_downloadfiles/838662
- [P11] Abdillah, M. F. H. (t.t.). *Sistem penjualan omnichannel berbasis web: integrasi POS dan e-commerce (BOPS)* [Skripsi]. Universitas Muhammadiyah Malang. https://eprints.umm.ac.id/id/eprint/34108/52/PENDAHULUAN.pdf
- [P38] Kimball, R., & Ross, M. (2013). *The Data Warehouse Toolkit* (3rd ed.). Wiley.

### C. Regulasi pelindungan data pribadi

- [P12] Republik Indonesia. (2022). *Undang-Undang Nomor 27 Tahun 2022 tentang Pelindungan Data Pribadi.* JDIH Komdigi. https://jdih.komdigi.go.id/produk_hukum/view/id/832/t/undangundang+nomor+27+tahun+2022
- [P13] SIP Law Firm. (23 Oktober 2026). *PP 33/2026 Mulai Berlaku Januari 2027: Apa yang Wajib Disiapkan Perusahaan dalam Pelindungan Data Pribadi?* https://siplawfirm.id/resources/pp-33-2026-pelindungan-data-pribadi
- [P14] PwC Indonesia. (2026). *Government Regulation 33/2026 on Personal Data Protection: key changes and action points.* https://www.pwc.com/id/en/pwc-publications/services-publications/digital-publications/government-regulation-33-2026-personal-data-protection.html
- [P15] RSM Indonesia. (18 September 2026). *Client Alert: PP 33/2026, Six Implementation Priorities before 16 January 2027.* https://www.rsm.global/indonesia/en/node/439
- [P16] Justisio. (2026). *PP PDP Disahkan, Jangan Sampai Kena Sanksi.* https://justisio.com/blog/pp-pdp-disahkan-jangan-sampai-kena-sanksi
- [P17] Jatmiko, L. D. (1 September 2026). *Penerapan Aturan PP Pelindungan Data Pribadi Butuh Dukungan Otoritas Independen.* Bisnis.com. https://teknologi.bisnis.com/read/20260901/84/2000553/penerapan-aturan-pp-pelindungan-data-pribadi-butuh-dukungan-otoritas-independen
- [P18] Subekti, R. (3 September 2026). *PP Pelindungan Data Pribadi Berlaku Januari 2027, Ini Aturan Baru Data Anak.* Katadata. https://katadata.co.id/finansial/makro/6a9979b7c5745/pp-pelindungan-data-pribadi-berlaku-januari-2027-ini-aturan-baru-data-anak
- [P19] Rajah & Tann Asia. (2026). *PDP Law Updates: The PDP Implementing Regulation Is Out.* https://www.rajahtannasia.com/?p=196964
- [P20] Allen & Gledhill. (2026). *Indonesia data protection: Regulation 33 introduces new operational requirements.* https://www.allenandgledhill.com/perspectives/publications/knowledge-updates-indonesia/2026/indonesia-data-protection-regulation-33-introduces-new-operational-requirements/
- [P21] Mahkamah Konstitusi RI. (2025). *Anotasi UU Nomor 27 Tahun 2022 tentang Pelindungan Data Pribadi berdasarkan Putusan MK* (termasuk Putusan 151/PUU-XXII/2024). https://s.mkri.id/public/content/infoumum/undang/pdf/Anotasi_151_UU%20No.%2027%20thn%202022%20PDP%20-hype.pdf

### D. Arsitektur integrasi, data, dan keamanan

- [P22] Hohpe, G., & Woolf, B. (2003). *Enterprise Integration Patterns.* Addison-Wesley.
- [P23] Newman, S. (2021). *Building Microservices* (2nd ed.). O'Reilly.
- [P24] Richardson, C. (2018). *Microservices Patterns.* Manning.
- [P25] Fowler, M. (2004). *StranglerFigApplication.* https://martinfowler.com/bliki/StranglerFigApplication.html
- [P26] DAMA International. (2017). *DAMA-DMBOK: Data Management Body of Knowledge* (2nd ed.). Technics Publications.
- [P27] The Open Group. (2022). *The TOGAF Standard, 10th Edition.*
- [P28] Kleppmann, M. (2017). *Designing Data-Intensive Applications.* O'Reilly.
- [P29] Beyer, B., Jones, C., Petoff, J., & Murphy, N. R. (2016). *Site Reliability Engineering.* O'Reilly.
- [P30] Kim, G., Humble, J., Debois, P., & Willis, J. (2016). *The DevOps Handbook.* IT Revolution.
- [P31] Dehghani, Z. (2022). *Data Mesh.* O'Reilly.
- [P32] Nygard, M. (2011). *Documenting Architecture Decisions.* Cognitect blog. https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions
- [P33] ISO/IEC. (2022). *ISO/IEC 27001:2022 Information security management systems — Requirements.*
- [P34] ISO/IEC. (2019). *ISO/IEC 27701:2019 Privacy information management.*
- [P35] NIST. (2024). *The NIST Cybersecurity Framework (CSF) 2.0.*
- [P36] Reis, J., & Housley, M. (2022). *Fundamentals of Data Engineering.* O'Reilly.
- [P37] CNCF. *CloudEvents Specification v1.0*; AsyncAPI Initiative. *AsyncAPI Specification*; OpenAPI Initiative. *OpenAPI Specification.*
- [P50] Meta. (t.t.). *WhatsApp Business Platform: Pricing.* https://developers.facebook.com/docs/whatsapp/pricing [V: cek tarif Indonesia terbaru]
- [P51] Erl, T. (2005). *Service-Oriented Architecture: Concepts, Technology, and Design.* Prentice Hall.
- [P52] Fielding, R. T. (2000). *Architectural Styles and the Design of Network-based Software Architectures* [Disertasi]. University of California, Irvine.
- [P53] Nottingham, M., Wilde, E., & Dalal, S. (2023). *RFC 9457: Problem Details for HTTP APIs* (menggantikan RFC 7807, 2016). IETF.
- [P54] Wiggins, A. (2011). *The Twelve-Factor App.* https://12factor.net
- [P55] W3C. (2021). *Trace Context* (W3C Recommendation). https://www.w3.org/TR/trace-context/
- [P56] Evans, E. (2003). *Domain-Driven Design.* Addison-Wesley.
- [P57] Garcia-Molina, H., & Salem, K. (1987). Sagas. *Proceedings of ACM SIGMOD*, 249–259.

### E. Bahan kuliah

- [M1] Tim Pengajar IAK. (2026). *Panduan Komprehensif Integrasi Aplikasi Korporasi* (materi Modul 1–9). Program Studi Sistem Informasi, UPN "Veteran" Yogyakarta.
- [M2] Tim Pengajar IAK. (2026). *Tugas Akhir: Enterprise Integration Roadmap* (slide Pertemuan 13) dan *TEMPLATE-CAPSTONE.md*.

---

## Peer Review (diberikan ke kelompok lain)

> Tiap kelompok menonton **video 2 kelompok mitra** (pembagian dari dosen)
> dan mengisi bagian ini sebelum kelas pekan 15.

### Review untuk Kelompok <XX>
**2 kelebihan:**
1. <specific, konkret>
2. <specific, konkret>

**2 saran perbaikan:**
1. <actionable>
2. <actionable>

**1 pertanyaan untuk kelompok mitra (diajukan saat tanya jawab pekan 15):**
- <pertanyaan>

**Skor peer (1-5 per dimensi):**
| Dimensi | Skor |
|---|---|
| Roadmap quality | /5 |
| Tech stack depth | /5 |
| Video presentation | /5 |
| Kejelasan penjelasan | /5 |

---

## Daftar Kontribusi

| Anggota | Bagian yang Dikerjakan | Persentase Kontribusi |
|---|---|---|
| (Ketua) | | % |
| Anggota 2 | | % |
| Anggota 3 | | % |
| Anggota 4 | | % |
| Anggota 5 | | % |
| **Total** | | **100%** |

---

## Checklist Sebelum Push Final

- [ ] Executive summary (1 hal) untuk C-level
- [ ] As-Is: inventory + integration map + pain points (3) + compliance gaps
- [ ] To-Be: capabilities + integration pattern + diagram + NFR targets
- [ ] Gap matrix + phasing 4 tahap (strangler fig) + exit criteria
- [ ] Tech stack: 7 kriteria + justifikasi per layer + tradeoff
- [ ] Governance: DAMA + peran + DQ score + UU PDP compliance
- [ ] Cost-benefit: CapEx/OpEx 3 tahun + ROI range + asumsi terbesar
- [ ] Timeline Gantt + exit criteria per phase
- [ ] (Nilai tambah) Future trends (min 3) + exit strategy (min 2 tech)
- [ ] (Nilai tambah) Refleksi tim: tradeoff + lesson learned + kalau diulang + ethics
- [ ] Peer review untuk 2 kelompok mitra (setelah menonton videonya)
- [ ] Video YouTube Unlisted 12-15 menit, semua anggota tampil + bicara
- [ ] Link video tertulis di tabel Identitas
- [ ] Daftar kontribusi total 100%
- [ ] Minimal 15 commit deskriptif
- [ ] Push sebelum tenggat (H-1 sebelum kelas pekan 15, 23.59 WIB)
- [ ] (v2) Tangkapan layar pengalaman langsung dan formulir registrasi tersimpan; data pribadi disamarkan
- [ ] (v2) Semua kotak "Catatan v2" dan "Untuk laporan" dihapus atau dipindah ke laporan
- [ ] (v2) Diagram Mermaid dicek ter-render di GitHub
