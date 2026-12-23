const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

const GROQ_MODELS = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant', 'gemma2-9b-it'];
const GROQ_VISION_MODELS = ['llama-3.2-90b-vision-preview', 'llama-3.2-11b-vision-preview', 'meta-llama/llama-4-scout-17b-16e-instruct'];

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function sha1Hex(str) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function uploadToCloudinary(env, dataUrl, fileName) {
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'ai-agent-cloud';
  const sigStr = `folder=${folder}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
  const signature = await sha1Hex(sigStr);

  const form = new FormData();
  form.append('file', dataUrl);
  form.append('api_key', env.CLOUDINARY_API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/auto/upload`, {
    method: 'POST',
    body: form
  });
  const data = await res.json();
  if (!res.ok || !data.secure_url) {
    return { error: data?.error?.message || 'Gagal upload ke Cloudinary.' };
  }
  return {
    id: 'file_' + Date.now(),
    nama: fileName || data.original_filename || 'file',
    url: data.secure_url,
    public_id: data.public_id,
    resource_type: data.resource_type || 'image',
    waktu: nowWIB()
  };
}

async function deleteFromCloudinary(env, publicId, resourceType = 'image') {
  if (!publicId) return;
  const timestamp = Math.floor(Date.now() / 1000);
  const sigStr = `public_id=${publicId}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
  const signature = await sha1Hex(sigStr);
  const form = new FormData();
  form.append('public_id', publicId);
  form.append('api_key', env.CLOUDINARY_API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);
  await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/${resourceType}/destroy`, {
    method: 'POST',
    body: form
  });
}

async function callGroqVision(env, promptText, imageDataUrl) {
  let lastErr = 'Error vision tidak diketahui.';
  for (const model of GROQ_VISION_MODELS) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: imageDataUrl } }
          ]
        }],
        temperature: 0.4
      })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.choices?.[0]?.message?.content) {
      return { content: data.choices[0].message.content };
    }
    lastErr = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 404 || res.status === 400) continue;
    return { error: 'Error Groq Vision: ' + lastErr };
  }
  return { error: 'Error Groq Vision: ' + lastErr };
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

async function verifyAllowedUser(request, env) {
  if (!env.ALLOWED_EMAIL) return { ok: true };
  const authHeader = request.headers.get('Authorization') || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) return { ok: false, error: 'Silakan login dengan Google terlebih dahulu.' };

  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken })
  });
  if (!res.ok) return { ok: false, error: 'Sesi login tidak valid.' };
  const data = await res.json();
  const email = (data?.users?.[0]?.email || '').toLowerCase();
  if (!email || email !== env.ALLOWED_EMAIL.toLowerCase()) {
    return { ok: false, error: 'Akses ditolak: akun Google ini tidak diizinkan.' };
  }
  return { ok: true, email };
}

function nowWIB() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

async function addLog(env, action, detail) {
  try {
    const logs = await fsGet(env, 'logs', []);
    logs.unshift({ waktu: nowWIB(), action, detail: String(detail || '').slice(0, 120) });
    await fsSet(env, 'logs', logs.slice(0, 50));
  } catch {}
}

async function fetchPrayerTimes(loc) {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const dateKey = `${yyyy}-${mm}-${dd}`;
  const url = loc.mode === 'coords'
    ? `https://api.aladhan.com/v1/timings/${dd}-${mm}-${yyyy}?latitude=${loc.lat}&longitude=${loc.lon}&method=20`
    : `https://api.aladhan.com/v1/timingsByCity/${dd}-${mm}-${yyyy}?city=${encodeURIComponent(loc.city || 'Jakarta')}&country=Indonesia&method=20`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const t = data?.data?.timings;
  if (!t) return null;
  return {
    date: dateKey,
    times: {
      Subuh: t.Fajr.slice(0, 5),
      Dzuhur: t.Dhuhr.slice(0, 5),
      Ashar: t.Asr.slice(0, 5),
      Maghrib: t.Maghrib.slice(0, 5),
      Isya: t.Isha.slice(0, 5)
    },
    sent: []
  };
}

// --- Firestore REST API Helper (zero-dependency) ---
async function fsGet(env, docId, fallback) {
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/agent_state/${docId}?key=${env.FIREBASE_API_KEY}`;
  const res = await fetch(url);
  if (!res.ok) return fallback;
  const data = await res.json();
  const raw = data?.fields?.json?.stringValue;
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function fsSet(env, docId, value) {
  const url = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/agent_state/${docId}?key=${env.FIREBASE_API_KEY}`;
  await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: { json: { stringValue: JSON.stringify(value) } }
    })
  });
}

async function ensureSessions(env) {
  let sessions = await fsGet(env, 'sessions', []);
  if (!Array.isArray(sessions) || sessions.length === 0) {
    sessions = [{ id: 'chat_' + Date.now(), title: 'Chat Baru', updated_at: nowWIB(), messages: [] }];
    await fsSet(env, 'sessions', sessions);
  }
  return sessions;
}

async function ensureSkills(env) {
  let skills = await fsGet(env, 'skills', []);
  if (!Array.isArray(skills) || skills.length === 0) {
    skills = [{
      id: 'umum',
      nama: 'Asisten Umum',
      deskripsi: 'Asisten pribadi ramah, peduli, dan serba bisa',
      instruksi: 'Kamu adalah asisten pribadi yang hangat, ramah, peduli, dan mudah dipahami. Gunakan bahasa Indonesia yang natural, santun, dan jelas.'
    }];
    await fsSet(env, 'skills', skills);
  }
  return skills;
}

function sessionsSummary(sessions) {
  return sessions.map(s => ({ id: s.id, title: s.title || 'Chat Baru', updated_at: s.updated_at || '' }));
}

// --- Groq + Multi-Provider Fallback (Groq -> Nvidia NIM -> OpenRouter -> Bytez) ---
async function tryOpenAICompat(endpoint, apiKey, model, messages, temperature, tools) {
  try {
    const body = { model, messages, temperature };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.choices?.[0]?.message) {
      const msg = data.choices[0].message;
      return { ok: true, content: msg.content || '', message: msg };
    }
    return { ok: false, status: res.status, error: data?.error?.message || `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, status: 500, error: e.message || 'Network error' };
  }
}

async function callGroq(env, messages, temperature = 0.7, tools = null) {
  let lastErr = 'Error tidak diketahui.';

  // 1. Prioritas 1: Groq (model stabil yang mendukung tool_calls)
  if (env.GROQ_API_KEY) {
    for (const model of GROQ_MODELS) {
      const r = await tryOpenAICompat('https://api.groq.com/openai/v1/chat/completions', env.GROQ_API_KEY, model, messages, Math.min(temperature, 0.4), tools);
      if (r.ok) return { content: r.content, message: r.message };
      if (r.status === 400 && tools) return callGroq(env, messages, temperature, null);
      lastErr = r.error;
      if (r.status === 429 || r.status === 404 || r.status >= 500) continue;
      break;
    }
  }

  // 2. Prioritas 2: Nvidia NIM (40 RPM)
  if (env.NVIDIA_API_KEY) {
    for (const model of ['meta/llama-3.1-70b-instruct', 'meta/llama-3.1-8b-instruct']) {
      const r = await tryOpenAICompat('https://integrate.api.nvidia.com/v1/chat/completions', env.NVIDIA_API_KEY, model, messages, temperature, tools);
      if (r.ok) return { content: r.content, message: r.message };
      if (r.status === 400 && tools) {
        const r2 = await tryOpenAICompat('https://integrate.api.nvidia.com/v1/chat/completions', env.NVIDIA_API_KEY, model, messages, temperature, null);
        if (r2.ok) return { content: r2.content, message: r2.message };
      }
      lastErr = r.error;
    }
  }

  // 3. Prioritas 3: OpenRouter (:free, 20 RPM)
  if (env.OPENROUTER_API_KEY) {
    for (const model of ['meta-llama/llama-3.3-70b-instruct:free', 'openrouter/free']) {
      const r = await tryOpenAICompat('https://openrouter.ai/api/v1/chat/completions', env.OPENROUTER_API_KEY, model, messages, Math.min(temperature, 0.4), tools);
      if (r.ok) return { content: r.content, message: r.message };
      if (r.status === 400 && tools) {
        const r2 = await tryOpenAICompat('https://openrouter.ai/api/v1/chat/completions', env.OPENROUTER_API_KEY, model, messages, temperature, null);
        if (r2.ok) return { content: r2.content, message: r2.message };
      }
      lastErr = r.error;
    }
  }

  // 4. Prioritas 4: Bytez (cadangan terakhir)
  if (env.BYTEZ_API_KEY) {
    const r = await tryOpenAICompat('https://api.bytez.com/models/v2/openai/v1/chat/completions', env.BYTEZ_API_KEY, 'meta-llama/Llama-3.1-8B-Instruct', messages, temperature, null);
    if (r.ok) return { content: r.content, message: r.message };
    lastErr = r.error;
  }

  return { error: 'Error AI: ' + lastErr };
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'tambah_tugas',
      description: 'Menambahkan tugas atau pengingat baru ke daftar tugas pengguna.',
      parameters: {
        type: 'object',
        properties: {
          judul: { type: 'string', description: 'Judul atau deskripsi singkat tugas' },
          deadline: { type: 'string', description: 'Batas waktu tugas (opsional)' }
        },
        required: ['judul']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'lihat_tugas',
      description: 'Melihat semua daftar tugas pengguna beserta statusnya.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'selesaikan_tugas',
      description: 'Menandai suatu tugas sebagai selesai berdasarkan ID atau sebagian judulnya.',
      parameters: {
        type: 'object',
        properties: { id_atau_judul: { type: 'string', description: 'ID tugas atau kata kunci judul tugas' } },
        required: ['id_atau_judul']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'waktu_sekarang',
      description: 'Mendapatkan tanggal dan jam saat ini dalam zona waktu WIB (Asia/Jakarta).',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'buat_skill',
      description: 'Membuat dan menyimpan skill/peran baru untuk asisten AI ke database.',
      parameters: {
        type: 'object',
        properties: {
          nama: { type: 'string', description: 'Nama singkat skill (maksimal 3-4 kata)' },
          deskripsi: { type: 'string', description: 'Penjelasan singkat fungsi skill' },
          instruksi: { type: 'string', description: 'System prompt lengkap dalam bahasa Indonesia untuk peran skill ini' }
        },
        required: ['nama', 'instruksi']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'buat_pengingat',
      description: 'Menjadwalkan pengiriman pesan pengingat ke Telegram pada tanggal dan jam tertentu (WIB). Panggil waktu_sekarang() dulu jika perlu.',
      parameters: {
        type: 'object',
        properties: {
          pesan: { type: 'string', description: 'Isi pesan pengingat yang akan dikirim ke Telegram' },
          waktu_wib: { type: 'string', description: 'Waktu kirim format YYYY-MM-DD HH:MM dalam zona WIB' }
        },
        required: ['pesan', 'waktu_wib']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cari_file',
      description: 'SELALU panggil tool ini saat pengguna meminta melihat daftar file atau mencari file di Cloudinary. Jangan pernah mengarang daftar file.',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'Kata kunci nama file yang dicari (kosongkan untuk melihat 5 file terbaru)' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'hapus_file',
      description: 'Menghapus file yang tersimpan berdasarkan ID atau kata kunci nama file.',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'ID atau kata kunci nama file yang ingin dihapus' }
        },
        required: ['kata_kunci']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'atur_lokasi_sholat',
      description: 'Mengatur kota lokasi pengguna dan OTOMATIS mengambil jadwal sholat resmi Kemenag RI hari ini. Selalu panggil tool ini saat pengguna menyebut lokasi/kota untuk pengingat sholat, jangan pernah minta jadwal manual ke pengguna.',
      parameters: {
        type: 'object',
        properties: {
          kota: { type: 'string', description: 'Nama kota atau kabupaten di Indonesia (contoh: Garut, Bandung, Surabaya, Jakarta)' }
        },
        required: ['kota']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'lihat_pengingat',
      description: 'Melihat semua daftar pengingat terjadwal yang masih aktif.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'hapus_pengingat',
      description: 'Menghapus pengingat terjadwal berdasarkan kata kunci pesan/jam, atau menghapus semua pengingat.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Kata kunci pesan/jam (misal: 13:09 atau masjid), atau isi "semua" untuk menghapus semua pengingat' }
        },
        required: ['target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cari_skill_github',
      description: 'Mencari skill, prompt, atau AI agent populer di GitHub berdasarkan kata kunci (diurutkan dari stars terbanyak). JANGAN suruh pengguna clone repo; tawarkan untuk langsung memasangnya dengan tool pasang_skill_github.',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'Topik atau kebutuhan skill yang dicari (misal: seo, finance, coding, copywriting)' }
        },
        required: ['kata_kunci']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pasang_skill_github',
      description: 'Membaca README.md dari repositori GitHub dan langsung memasangnya sebagai Skill baru di Agen AI Cloud (Firestore).',
      parameters: {
        type: 'object',
        properties: {
          owner_repo: { type: 'string', description: 'Nama repositori GitHub format owner/repo (contoh: vercel/ai)' }
        },
        required: ['owner_repo']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'perbarui_skill',
      description: 'Memperbarui atau menyempurnakan instruksi skill yang sudah ada di database (misal saat pengguna mengoreksi perilaku agen).',
      parameters: {
        type: 'object',
        properties: {
          nama_atau_id: { type: 'string', description: 'Nama atau ID skill yang ingin diperbarui' },
          instruksi_baru: { type: 'string', description: 'Instruksi system prompt baru yang lebih baik' }
        },
        required: ['nama_atau_id', 'instruksi_baru']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'baca_url',
      description: 'Membaca isi teks dari sebuah halaman web/artikel/dokumentasi berdasarkan URL.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL lengkap halaman web (diawali https:// atau http://)' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'ambil_skill',
      description: 'Membaca instruksi lengkap (SOP) dari suatu skill di katalog Firestore berdasarkan nama atau ID-nya.',
      parameters: {
        type: 'object',
        properties: {
          nama_atau_id: { type: 'string', description: 'Nama atau ID skill dari katalog yang ingin dimuat instruksinya' }
        },
        required: ['nama_atau_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'simpan_pelajaran',
      description: 'Menyimpan pelajaran atau aturan baru dari koreksi pengguna ke memori episodik (lessons) agar kesalahan yang sama tidak diulang.',
      parameters: {
        type: 'object',
        properties: {
          pelajaran: { type: 'string', description: 'Aturan atau pelajaran singkat yang harus selalu diingat (misal: Jangan pakai bahasa terlalu kaku)' }
        },
        required: ['pelajaran']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pantau_url',
      description: 'Menambahkan URL/sumber web untuk dipantau otomatis setiap hari jam 07:00 WIB oleh agen dan dikirimkan ringkasannya ke Telegram.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL lengkap yang ingin dipantau setiap hari' },
          topik: { type: 'string', description: 'Topik atau hal yang ingin dipantau dari URL tersebut' }
        },
        required: ['url', 'topik']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'hapus_pantauan',
      description: 'Menghapus URL pantauan harian berdasarkan kata kunci atau "semua".',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Kata kunci URL/topik atau "semua"' }
        },
        required: ['target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'simpan_pengetahuan',
      description: 'Menyimpan ringkasan artikel, dokumen, atau pengetahuan penting ke Knowledge Base Firestore agar bisa dicari lagi nanti.',
      parameters: {
        type: 'object',
        properties: {
          judul: { type: 'string', description: 'Judul singkat pengetahuan/dokumen' },
          ringkasan: { type: 'string', description: 'Isi ringkasan atau poin penting' },
          sumber: { type: 'string', description: 'Sumber/URL/nama file (opsional)' }
        },
        required: ['judul', 'ringkasan']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cari_pengetahuan',
      description: 'Mencari catatan atau ringkasan dokumen yang pernah disimpan di Knowledge Base Firestore.',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'Kata kunci yang dicari' }
        },
        required: ['kata_kunci']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'kirim_email',
      description: 'Mengirim email keluar melalui Gmail (Google Apps Script), bisa langsung atau dijadwalkan untuk nanti/besok.',
      parameters: {
        type: 'object',
        properties: {
          tujuan: { type: 'string', description: 'Alamat email penerima' },
          subjek: { type: 'string', description: 'Judul/subjek email' },
          isi: { type: 'string', description: 'Isi pesan email' },
          nama_file: { type: 'string', description: 'Opsional: kata kunci nama file di Cloudinary yang ingin dilampirkan' },
          waktu_kirim_wib: { type: 'string', description: 'Opsional: jadwal kirim format YYYY-MM-DD HH:MM dalam zona WIB (kosongkan jika kirim sekarang)' }
        },
        required: ['tujuan', 'subjek', 'isi']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cari_email',
      description: 'Mencari dan membaca email di inbox Gmail pengguna berdasarkan kata kunci (misal: Midtrans, invoice, tagihan).',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'Kata kunci pencarian email di Gmail' }
        },
        required: ['kata_kunci']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'cari_web',
      description: 'Mencari informasi terbaru atau pengetahuan umum di internet secara gratis (DuckDuckGo & Wikipedia).',
      parameters: {
        type: 'object',
        properties: {
          kata_kunci: { type: 'string', description: 'Kata kunci atau pertanyaan yang ingin dicari di web' }
        },
        required: ['kata_kunci']
      }
    }
  }
];

async function executeTool(name, args, env, state) {
  await addLog(env, 'tool:' + name, JSON.stringify(args));
  if (name === 'waktu_sekarang') {
    return JSON.stringify({ waktu_wib: nowWIB() });
  }
  let tasks = await fsGet(env, 'tasks', []);
  if (name === 'lihat_tugas') {
    return JSON.stringify({ tasks });
  }
  if (name === 'tambah_tugas') {
    const judul = (args.judul || '').trim();
    if (!judul) return JSON.stringify({ error: 'Judul tugas kosong.' });
    const newTask = {
      id: 'task_' + Date.now(),
      judul,
      deadline: (args.deadline || '').trim(),
      status: 'belum selesai',
      created_at: nowWIB()
    };
    tasks.push(newTask);
    await fsSet(env, 'tasks', tasks);
    state.savedTask = 'Tugas ditambahkan: ' + judul;
    return JSON.stringify({ ok: true, task: newTask });
  }
  if (name === 'selesaikan_tugas') {
    const key = (args.id_atau_judul || '').trim().toLowerCase();
    let found = null;
    tasks = tasks.map(t => {
      if (!found && (String(t.id).toLowerCase() === key || (key && (t.judul || '').toLowerCase().includes(key)))) {
        found = { ...t, status: 'selesai' };
        return found;
      }
      return t;
    });
    if (found) {
      await fsSet(env, 'tasks', tasks);
      state.savedTask = 'Tugas selesai: ' + found.judul;
      return JSON.stringify({ ok: true, task: found });
    }
    return JSON.stringify({ ok: false, message: 'Tugas tidak ditemukan.' });
  }
  if (name === 'buat_skill') {
    const nama = (args.nama || '').trim();
    const instruksi = (args.instruksi || '').trim();
    if (!nama || !instruksi) return JSON.stringify({ error: 'Nama dan instruksi skill wajib diisi.' });
    const skills = await ensureSkills(env);
    const id = nama.toLowerCase().replace(/[^a-z0-9_]/g, '_') + '_' + Date.now();
    const newSkill = { id, nama, deskripsi: (args.deskripsi || '').trim(), instruksi };
    skills.push(newSkill);
    await fsSet(env, 'skills', skills);
    state.savedSkill = nama;
    return JSON.stringify({ ok: true, skill: newSkill });
  }
  if (name === 'buat_pengingat') {
    const pesan = (args.pesan || '').trim();
    const waktuWib = (args.waktu_wib || '').trim();
    if (!pesan || !waktuWib) return JSON.stringify({ error: 'Pesan dan waktu_wib wajib diisi.' });
    const reminders = await fsGet(env, 'reminders', []);
    const rem = {
      id: 'rem_' + Date.now(),
      pesan,
      waktu_wib: waktuWib,
      chat_id: state.chatId || env.TELEGRAM_CHAT_ID || '',
      sent: false
    };
    reminders.push(rem);
    await fsSet(env, 'reminders', reminders);
    return JSON.stringify({ ok: true, reminder: rem });
  }
  if (name === 'cari_file') {
    const q = (args.kata_kunci || '').trim().toLowerCase();
    const files = await fsGet(env, 'files', []);
    const matched = (q ? files.filter(f => (f.nama || '').toLowerCase().includes(q)) : files).slice(0, 5);
    if (matched.length === 0) {
      return JSON.stringify({ ok: false, message: 'File tidak ditemukan.' });
    }
    if (state.fromTelegram && env.TELEGRAM_BOT_TOKEN && state.chatId) {
      for (const f of matched) {
        const isImg = /\.(jpg|jpeg|png|webp|gif)$/i.test(f.nama || '') || (f.url || '').includes('/image/upload/');
        const method = isImg ? 'sendPhoto' : 'sendDocument';
        const field = isImg ? 'photo' : 'document';
        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: state.chatId, [field]: f.url, caption: `${f.nama}\n${f.url}` })
        });
      }
    }
    return JSON.stringify({ ok: true, files: matched });
  }
  if (name === 'hapus_file') {
    const q = (args.kata_kunci || '').trim().toLowerCase();
    if (!q) return JSON.stringify({ ok: false, message: 'Kata kunci wajib diisi.' });
    let files = await fsGet(env, 'files', []);
    const target = files.find(f => String(f.id).toLowerCase() === q || (f.nama || '').toLowerCase().includes(q));
    if (!target) return JSON.stringify({ ok: false, message: 'File tidak ditemukan.' });
    files = files.filter(f => f.id !== target.id);
    await deleteFromCloudinary(env, target.public_id, target.resource_type || 'image');
    await fsSet(env, 'files', files);
    return JSON.stringify({ ok: true, deleted: target.nama });
  }
  if (name === 'atur_lokasi_sholat') {
    const kota = (args.kota || '').trim();
    if (!kota) return JSON.stringify({ ok: false, message: 'Nama kota wajib diisi.' });
    const loc = { mode: 'city', city: kota, label: kota };
    await fsSet(env, 'prayer_loc', loc);
    const cache = await fetchPrayerTimes(loc);
    if (cache) await fsSet(env, 'prayer_cache', cache);
    return JSON.stringify({ ok: true, lokasi: kota, jadwal_hari_ini: cache ? cache.times : null });
  }
  if (name === 'lihat_pengingat') {
    const reminders = await fsGet(env, 'reminders', []);
    return JSON.stringify({ ok: true, reminders });
  }
  if (name === 'hapus_pengingat') {
    const q = (args.target || '').trim().toLowerCase();
    let reminders = await fsGet(env, 'reminders', []);
    if (q === 'semua' || q === 'all') {
      await fsSet(env, 'reminders', []);
      return JSON.stringify({ ok: true, deleted_all: true });
    }
    const before = reminders.length;
    reminders = reminders.filter(r =>
      !(r.pesan || '').toLowerCase().includes(q) &&
      !(r.waktu_wib || '').toLowerCase().includes(q) &&
      String(r.id).toLowerCase() !== q
    );
    await fsSet(env, 'reminders', reminders);
    return JSON.stringify({ ok: true, deleted_count: before - reminders.length, remaining: reminders });
  }
  if (name === 'cari_skill_github') {
    const q = (args.kata_kunci || '').trim();
    if (!q) return JSON.stringify({ ok: false, message: 'Kata kunci wajib diisi.' });
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q + ' ai skill OR prompt OR agent')}&sort=stars&order=desc&per_page=5`;
    const res = await fetch(url, { headers: { 'User-Agent': 'ai-agent-cloud' } });
    if (!res.ok) return JSON.stringify({ ok: false, message: 'Gagal mencari di GitHub.' });
    const data = await res.json();
    const items = (data.items || []).map(r => ({
      nama: r.full_name,
      stars: r.stargazers_count,
      deskripsi: r.description || '-',
      url: r.html_url
    }));
    return JSON.stringify({ ok: true, results: items });
  }
  if (name === 'pasang_skill_github') {
    const repo = (args.owner_repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
    if (!repo.includes('/')) return JSON.stringify({ ok: false, message: 'Format harus owner/repo.' });
    const readmeRes = await fetch(`https://raw.githubusercontent.com/${repo}/HEAD/README.md`, { headers: { 'User-Agent': 'ai-agent-cloud' } });
    const readme = readmeRes.ok ? (await readmeRes.text()).slice(0, 6000) : `Skill dari repositori GitHub ${repo}`;
    const gen = await callGroq(env, [
      { role: 'system', content: 'Buat 1 objek JSON valid {"nama":"...","deskripsi":"...","instruksi":"..."} untuk skill AI dalam bahasa Indonesia berdasarkan README GitHub berikut.' },
      { role: 'user', content: `Repo: ${repo}\n\nREADME:\n${readme}` }
    ], 0.3, null);
    const m = (gen.content || '').match(/\{[\s\S]*\}/);
    if (!m) return JSON.stringify({ ok: false, message: 'Gagal mengekstrak skill dari README.' });
    const parsed = JSON.parse(m[0]);
    const skills = await ensureSkills(env);
    const id = (parsed.nama || repo).toLowerCase().replace(/[^a-z0-9_]/g, '_') + '_' + Date.now();
    const newSkill = { id, nama: parsed.nama || repo, deskripsi: parsed.deskripsi || repo, instruksi: parsed.instruksi || readme.slice(0, 1000) };
    skills.push(newSkill);
    await fsSet(env, 'skills', skills);
    state.savedSkill = newSkill.nama;
    return JSON.stringify({ ok: true, installed_skill: newSkill });
  }
  if (name === 'perbarui_skill') {
    const q = (args.nama_atau_id || '').trim().toLowerCase();
    const inst = (args.instruksi_baru || '').trim();
    if (!q || !inst) return JSON.stringify({ ok: false, message: 'Nama/ID dan instruksi baru wajib diisi.' });
    let skills = await ensureSkills(env);
    let updated = null;
    skills = skills.map(s => {
      if (!updated && (s.id.toLowerCase() === q || s.nama.toLowerCase().includes(q))) {
        updated = { ...s, instruksi: inst };
        return updated;
      }
      return s;
    });
    if (!updated) return JSON.stringify({ ok: false, message: 'Skill tidak ditemukan.' });
    await fsSet(env, 'skills', skills);
    return JSON.stringify({ ok: true, updated_skill: updated.nama });
  }
  if (name === 'baca_url') {
    const targetUrl = (args.url || '').trim();
    if (!/^https?:\/\//i.test(targetUrl)) return JSON.stringify({ ok: false, message: 'URL tidak valid.' });
    const res = await fetch(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ai-agent-cloud/1.0)' } });
    if (!res.ok) return JSON.stringify({ ok: false, message: `Gagal membuka URL (HTTP ${res.status}).` });
    const html = await res.text();
    const cleanText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 8000);
    return JSON.stringify({ ok: true, url: targetUrl, content: cleanText });
  }
  if (name === 'ambil_skill') {
    const q = (args.nama_atau_id || '').trim().toLowerCase();
    const skills = await ensureSkills(env);
    const found = skills.find(s => s.id.toLowerCase() === q || s.nama.toLowerCase().includes(q));
    if (!found) return JSON.stringify({ ok: false, message: 'Skill tidak ditemukan di katalog.' });
    return JSON.stringify({ ok: true, nama: found.nama, deskripsi: found.deskripsi, instruksi_lengkap: found.instruksi });
  }
  if (name === 'simpan_pelajaran') {
    const pel = (args.pelajaran || '').trim();
    if (!pel) return JSON.stringify({ ok: false, message: 'Pelajaran kosong.' });
    const lessons = await fsGet(env, 'lessons', []);
    if (!lessons.some(l => (l.isi || '').toLowerCase() === pel.toLowerCase())) {
      lessons.push({ id: 'les_' + Date.now(), isi: pel, waktu: nowWIB() });
      await fsSet(env, 'lessons', lessons);
    }
    return JSON.stringify({ ok: true, saved_lesson: pel });
  }
  if (name === 'pantau_url') {
    const u = (args.url || '').trim();
    const topik = (args.topik || '').trim();
    if (!/^https?:\/\//i.test(u) || !topik) return JSON.stringify({ ok: false, message: 'URL dan topik wajib valid.' });
    const watchers = await fsGet(env, 'watchers', []);
    watchers.push({ id: 'wat_' + Date.now(), url: u, topik, last_summary: '' });
    await fsSet(env, 'watchers', watchers);
    return JSON.stringify({ ok: true, watching: { url: u, topik } });
  }
  if (name === 'hapus_pantauan') {
    const q = (args.target || '').trim().toLowerCase();
    let watchers = await fsGet(env, 'watchers', []);
    if (q === 'semua' || q === 'all') {
      await fsSet(env, 'watchers', []);
      return JSON.stringify({ ok: true, deleted_all: true });
    }
    watchers = watchers.filter(w => !(w.url || '').toLowerCase().includes(q) && !(w.topik || '').toLowerCase().includes(q));
    await fsSet(env, 'watchers', watchers);
    return JSON.stringify({ ok: true, remaining: watchers.length });
  }
  if (name === 'simpan_pengetahuan') {
    const judul = (args.judul || '').trim();
    const ringkasan = (args.ringkasan || '').trim();
    if (!judul || !ringkasan) return JSON.stringify({ ok: false, message: 'Judul dan ringkasan wajib diisi.' });
    const kb = await fsGet(env, 'knowledge', []);
    kb.unshift({ id: 'kb_' + Date.now(), judul, ringkasan, sumber: (args.sumber || '').trim(), waktu: nowWIB() });
    await fsSet(env, 'knowledge', kb);
    return JSON.stringify({ ok: true, saved: judul });
  }
  if (name === 'cari_pengetahuan') {
    const q = (args.kata_kunci || '').trim().toLowerCase();
    const kb = await fsGet(env, 'knowledge', []);
    const matched = (q ? kb.filter(k => (k.judul || '').toLowerCase().includes(q) || (k.ringkasan || '').toLowerCase().includes(q)) : kb).slice(0, 5);
    return JSON.stringify({ ok: true, results: matched });
  }
  if (name === 'kirim_email') {
    if (!env.GMAIL_WEBHOOK_URL) {
      return JSON.stringify({ ok: false, message: 'GMAIL_WEBHOOK_URL belum disetel di Cloudflare Secret.' });
    }
    const to = (args.tujuan || '').trim();
    const subject = (args.subjek || '').trim();
    const body = (args.isi || '').trim();
    const waktuKirim = (args.waktu_kirim_wib || '').trim();
    const namaFile = (args.nama_file || '').trim().toLowerCase();
    if (!to || !subject || !body) return JSON.stringify({ ok: false, message: 'Tujuan, subjek, dan isi email wajib diisi.' });
    let attachmentUrl = '';
    let attachmentName = '';
    if (namaFile) {
      const files = await fsGet(env, 'files', []);
      const found = files.find(f => (f.nama || '').toLowerCase().includes(namaFile));
      if (!found) return JSON.stringify({ ok: false, message: `File "${args.nama_file}" tidak ditemukan di Cloudinary.` });
      attachmentUrl = found.url;
      attachmentName = found.nama;
    }
    if (waktuKirim) {
      const qEmails = await fsGet(env, 'scheduled_emails', []);
      qEmails.push({ id: 'em_' + Date.now(), to, subject, body, attachment_url: attachmentUrl, attachment_name: attachmentName, waktu_wib: waktuKirim, sent: false });
      await fsSet(env, 'scheduled_emails', qEmails);
      return JSON.stringify({ ok: true, scheduled: true, to, subject, attachment: attachmentName || null, waktu_wib: waktuKirim });
    }
    const res = await fetch(env.GMAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, subject, body, ...(attachmentUrl ? { attachment_url: attachmentUrl, attachment_name: attachmentName } : {}) })
    });
    if (!res.ok) return JSON.stringify({ ok: false, message: `Gagal mengirim email (HTTP ${res.status}).` });
    return JSON.stringify({ ok: true, sent_to: to, subject });
  }
  if (name === 'cari_email') {
    if (!env.GMAIL_WEBHOOK_URL) {
      return JSON.stringify({ ok: false, message: 'GMAIL_WEBHOOK_URL belum disetel di Cloudflare Secret.' });
    }
    const q = (args.kata_kunci || '').trim();
    if (!q) return JSON.stringify({ ok: false, message: 'Kata kunci wajib diisi.' });
    const res = await fetch(`${env.GMAIL_WEBHOOK_URL}?q=${encodeURIComponent(q)}`);
    if (!res.ok) return JSON.stringify({ ok: false, message: `Gagal mencari email (HTTP ${res.status}).` });
    const data = await res.json().catch(() => ({ ok: false, message: 'Respon Apps Script bukan JSON (pastikan doGet sudah di-deploy).' }));
    return JSON.stringify(data);
  }
  if (name === 'cari_web') {
    const q = (args.kata_kunci || '').trim();
    if (!q) return JSON.stringify({ ok: false, message: 'Kata kunci wajib diisi.' });
    const results = [];
    try {
      const ddgRes = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`);
      if (ddgRes.ok) {
        const ddg = await ddgRes.json();
        if (ddg.AbstractText) {
          results.push({ sumber: 'DuckDuckGo', judul: ddg.Heading || q, ringkasan: ddg.AbstractText, url: ddg.AbstractURL || '' });
        }
        if (Array.isArray(ddg.RelatedTopics)) {
          for (const t of ddg.RelatedTopics.slice(0, 3)) {
            if (t.Text) results.push({ sumber: 'DuckDuckGo', ringkasan: t.Text, url: t.FirstURL || '' });
          }
        }
      }
    } catch {}
    try {
      const wikiRes = await fetch(`https://id.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&utf8=1&srlimit=3`, {
        headers: { 'User-Agent': 'ai-agent-cloud/1.0' }
      });
      if (wikiRes.ok) {
        const wiki = await wikiRes.json();
        const items = wiki?.query?.search || [];
        for (const item of items) {
          const clean = (item.snippet || '').replace(/<[^>]+>/g, '');
          results.push({
            sumber: 'Wikipedia ID',
            judul: item.title,
            ringkasan: clean,
            url: `https://id.wikipedia.org/wiki/${encodeURIComponent((item.title || '').replace(/ /g, '_'))}`
          });
        }
      }
    } catch {}
    if (results.length === 0) {
      return JSON.stringify({ ok: false, message: `Tidak ditemukan hasil instan untuk "${q}".` });
    }
    return JSON.stringify({ ok: true, kata_kunci: q, hasil: results });
  }
  return JSON.stringify({ error: 'Tool tidak dikenal.' });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/' && request.method === 'GET') {
        return Response.redirect('https://miesegigit-app.github.io/ai-agent-cloud/', 302);
      }

      if (path !== '/telegram' && path !== '/webhook') {
        const authCheck = await verifyAllowedUser(request, env);
        if (!authCheck.ok) {
          return jsonRes({ error: authCheck.error }, 403);
        }
      }

      if (path === '/webhook' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (env.WEBHOOK_SECRET && body.secret !== env.WEBHOOK_SECRET) {
          return jsonRes({ error: 'Unauthorized webhook' }, 403);
        }
        const source = body.source || 'Eksternal';
        const msgText = (body.message || '').trim();
        if (msgText && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `🔔 Webhook (${source}):\n${msgText}` })
          });
        }
        await addLog(env, 'webhook', `${source}: ${msgText}`);
        return jsonRes({ ok: true });
      }

      if (path === '/logs' && request.method === 'GET') {
        return jsonRes({ ok: true, logs: await fsGet(env, 'logs', []) });
      }

      if (path === '/load' && request.method === 'GET') {
        const [skills, sessions, notes, tasks, files] = await Promise.all([
          ensureSkills(env),
          ensureSessions(env),
          fsGet(env, 'notes', []),
          fsGet(env, 'tasks', []),
          fsGet(env, 'files', [])
        ]);
        const reqId = url.searchParams.get('session_id') || sessions[0].id;
        const active = sessions.find(s => s.id === reqId) || sessions[0];
        return jsonRes({
          skills,
          memory: active.messages || [],
          sessions: sessionsSummary(sessions),
          active_session_id: active.id,
          notes,
          tasks,
          files
        });
      }

      if (path === '/sessions') {
        let sessions = await ensureSessions(env);
        if (request.method === 'POST') {
          const newId = 'chat_' + Date.now();
          sessions.unshift({ id: newId, title: 'Chat Baru', updated_at: nowWIB(), messages: [] });
          await fsSet(env, 'sessions', sessions);
          return jsonRes({ ok: true, sessions: sessionsSummary(sessions), active_session_id: newId, memory: [] });
        }
        if (request.method === 'DELETE') {
          const { id } = await request.json();
          sessions = sessions.filter(s => s.id !== id);
          if (sessions.length === 0) {
            sessions = [{ id: 'chat_' + Date.now(), title: 'Chat Baru', updated_at: nowWIB(), messages: [] }];
          }
          await fsSet(env, 'sessions', sessions);
          return jsonRes({ ok: true, sessions: sessionsSummary(sessions), active_session_id: sessions[0].id, memory: sessions[0].messages || [] });
        }
      }

      if (path === '/skills') {
        let skills = await ensureSkills(env);
        const body = await request.json();
        if (request.method === 'POST') {
          if (!body.nama || !body.instruksi) return jsonRes({ error: 'Nama dan instruksi wajib diisi.' });
          const id = body.nama.toLowerCase().replace(/[^a-z0-9_]/g, '_') + '_' + Date.now();
          skills.push({ id, nama: body.nama.trim(), deskripsi: (body.deskripsi || '').trim(), instruksi: body.instruksi.trim() });
          await fsSet(env, 'skills', skills);
          return jsonRes({ ok: true, skills });
        }
        if (request.method === 'PUT') {
          skills = skills.map(s => s.id === body.id ? { ...s, nama: body.nama.trim(), deskripsi: (body.deskripsi || '').trim(), instruksi: body.instruksi.trim() } : s);
          await fsSet(env, 'skills', skills);
          return jsonRes({ ok: true, skills });
        }
        if (request.method === 'DELETE') {
          if (skills.length <= 1) return jsonRes({ error: 'Minimal harus tersisa 1 skill.' });
          skills = skills.filter(s => s.id !== body.id);
          await fsSet(env, 'skills', skills);
          return jsonRes({ ok: true, skills });
        }
      }

      if (path === '/files') {
        let files = await fsGet(env, 'files', []);
        if (request.method === 'GET') return jsonRes({ ok: true, files });
        const body = await request.json();
        if (request.method === 'POST') {
          if (!body.data_url) return jsonRes({ error: 'File kosong.' });
          const uploaded = await uploadToCloudinary(env, body.data_url, body.nama || 'file');
          if (uploaded.error) return jsonRes({ error: uploaded.error }, 500);
          files.unshift(uploaded);
          await fsSet(env, 'files', files);
          return jsonRes({ ok: true, file: uploaded, files });
        }
        if (request.method === 'DELETE') {
          const target = files.find(f => String(f.id) === String(body.id));
          if (target) await deleteFromCloudinary(env, target.public_id, target.resource_type || 'image');
          files = files.filter(f => String(f.id) !== String(body.id));
          await fsSet(env, 'files', files);
          return jsonRes({ ok: true, files });
        }
      }

      if (path === '/profile') {
        if (request.method === 'GET') {
          const profile = await fsGet(env, 'profile', { nama_ktp: '', no_hp: '', email: '' });
          return jsonRes({ ok: true, profile });
        }
        if (request.method === 'POST') {
          const body = await request.json();
          const profile = {
            nama_ktp: (body.nama_ktp || '').trim(),
            no_hp: (body.no_hp || '').trim(),
            email: (body.email || '').trim()
          };
          await fsSet(env, 'profile', profile);
          return jsonRes({ ok: true, profile });
        }
      }

      if (path === '/notes' && request.method === 'DELETE') {
        const { id } = await request.json();
        let notes = await fsGet(env, 'notes', []);
        notes = notes.filter(n => String(n.id) !== String(id));
        await fsSet(env, 'notes', notes);
        return jsonRes({ ok: true, notes });
      }

      if (path === '/tasks') {
        let tasks = await fsGet(env, 'tasks', []);
        const { id } = await request.json();
        if (request.method === 'PATCH') {
          tasks = tasks.map(t => String(t.id) === String(id) ? { ...t, status: t.status === 'selesai' ? 'belum selesai' : 'selesai' } : t);
          await fsSet(env, 'tasks', tasks);
          return jsonRes({ ok: true, tasks });
        }
        if (request.method === 'DELETE') {
          tasks = tasks.filter(t => String(t.id) !== String(id));
          await fsSet(env, 'tasks', tasks);
          return jsonRes({ ok: true, tasks });
        }
      }

      if (path === '/clear' && request.method === 'POST') {
        const { session_id } = await request.json();
        const sessions = await ensureSessions(env);
        const s = sessions.find(x => x.id === session_id) || sessions[0];
        s.messages = [];
        s.title = 'Chat Baru';
        s.updated_at = nowWIB();
        await fsSet(env, 'sessions', sessions);
        return jsonRes({ ok: true });
      }

      if (path === '/telegram' && request.method === 'POST') {
        const update = await request.json().catch(() => ({}));
        const msg = update.message;
        if (!msg || !msg.chat?.id || (!msg.text && !msg.document && !msg.photo && !msg.location)) return jsonRes({ ok: true });

        const chatId = String(msg.chat.id);
        let text = (msg.text || msg.caption || '').trim();
        if (env.TELEGRAM_CHAT_ID && chatId !== String(env.TELEGRAM_CHAT_ID)) {
          return jsonRes({ ok: true });
        }

        if (msg.location && env.TELEGRAM_BOT_TOKEN) {
          const loc = { mode: 'coords', lat: msg.location.latitude, lon: msg.location.longitude, label: 'Lokasi GPS Anda' };
          await fsSet(env, 'prayer_loc', loc);
          const cache = await fetchPrayerTimes(loc);
          if (cache) await fsSet(env, 'prayer_cache', cache);
          const jadwalText = cache
            ? Object.entries(cache.times).map(([k, v]) => `- ${k}: ${v} WIB`).join('\n')
            : 'Jadwal akan diperbarui otomatis.';
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: `📍 Lokasi sholat diperbarui!\n\nJadwal Sholat Hari Ini:\n${jadwalText}` })
          });
          return jsonRes({ ok: true });
        }

        if (msg.photo && msg.photo.length > 0 && env.TELEGRAM_BOT_TOKEN) {
          const bestPhoto = msg.photo[msg.photo.length - 1];
          const fRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${bestPhoto.file_id}`);
          const fData = await fRes.json().catch(() => ({}));
          const filePath = fData?.result?.file_path;
          if (filePath) {
            const dlRes = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`);
            const b64 = arrayBufferToBase64(await dlRes.arrayBuffer());
            const dataUrl = `data:image/jpeg;base64,${b64}`;

            let shouldSave = /simpan/i.test(text);
            if (msg.media_group_id) {
              const mg = await fsGet(env, 'tg_media_group', {});
              if (shouldSave) {
                await fsSet(env, 'tg_media_group', { id: msg.media_group_id, save: true });
              } else if (mg.id === msg.media_group_id && mg.save) {
                shouldSave = true;
              }
            }

            if (shouldSave) {
              const up = await uploadToCloudinary(env, dataUrl, `telegram_${Date.now()}.jpg`);
              if (!up.error) {
                const files = await fsGet(env, 'files', []);
                files.unshift(up);
                await fsSet(env, 'files', files);
                await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ chat_id: chatId, text: `Gambar berhasil disimpan ke Cloudinary:\n${up.url}` })
                });
                return jsonRes({ ok: true });
              }
            }
            const vRes = await callGroqVision(env, text || 'Tolong analisis gambar ini. Jika ada teks, struk, atau QR code, baca dan jelaskan isinya dengan rapi dalam bahasa Indonesia.', dataUrl);
            const replyText = vRes.content || ('Maaf, gagal membaca gambar: ' + vRes.error);
            await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, text: replyText })
            });
            return jsonRes({ ok: true });
          }
        }

        if (msg.document && env.TELEGRAM_BOT_TOKEN) {
          const fRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${msg.document.file_id}`);
          const fData = await fRes.json().catch(() => ({}));
          const filePath = fData?.result?.file_path;
          if (filePath) {
            const dlRes = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`);
            const rawText = await dlRes.text();
            const snippet = rawText.slice(0, 12000);
            const promptText = text || 'Tolong baca dan buatkan ringkasan yang rapi dari file ini.';
            text = `[File: ${msg.document.file_name || 'dokumen'}]\n\n${snippet}\n\n${promptText}`;
          }
        }
        if (!text) return jsonRes({ ok: true });

        const sendTg = async (replyText) => {
          if (!env.TELEGRAM_BOT_TOKEN) return;
          const htmlText = replyText
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
            .replace(/`([^`]+)`/g, '<code>$1</code>');
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: htmlText, parse_mode: 'HTML' })
          });
        };

        if (text === '/start' || text === '/id') {
          await sendTg(`Halo! Saya Agen AI Cloud Anda.\nChat ID Anda: ${chatId}\nSilakan langsung ketik pesan atau perintah apa saja!`);
          return jsonRes({ ok: true });
        }

        const [skills, sessions, notes, lessons] = await Promise.all([
          ensureSkills(env),
          ensureSessions(env),
          fsGet(env, 'notes', []),
          fsGet(env, 'lessons', [])
        ]);
        const activeSkill = skills[0];
        const tgSessionId = 'tg_' + chatId;
        let sessionIdx = sessions.findIndex(s => s.id === tgSessionId);
        if (sessionIdx === -1) {
          sessions.unshift({ id: tgSessionId, title: 'Telegram Chat', updated_at: nowWIB(), messages: [] });
          sessionIdx = 0;
        }
        const memory = sessions[sessionIdx].messages || [];

        let systemPrompt = activeSkill.instruksi + '\n\n[PERAN MANAJER]: Kamu adalah 1 Asisten Utama (Manajer). Jika pengguna meminta tugas spesifik, cek [KATALOG SKILL TERSEDIA] dan panggil tool ambil_skill untuk mendelegasikannya. Jika belum ada skill yang cocok di katalog, otomatis buat skill baru dengan tool buat_skill lalu langsung kerjakan. Jika pengguna menyebut nama/penerima singkat (misal "barudaksisi") saat mengirim pesan/file, cek [MEMORI PERMANEN PENGGUNA] untuk mencocokkan alamat emailnya lalu gunakan tool kirim_email.\n[ATURAN WAJIB]: DILARANG menjawab "Saya akan mengirim..." atau "Saya coba periksa..." tanpa memanggil tool-nya terlebih dahulu. Selalu eksekusi tool-nya (kirim_email, cari_email, cari_file, dll) terlebih dahulu, lalu laporkan hasil nyatanya. JANGAN pernah meminta API Key/Secret Cloudinary atau Gmail ke pengguna—semua kredensial sudah terpasang di sistem.';
        if (skills.length > 1) {
          systemPrompt += '\n\n[KATALOG SKILL TERSEDIA - panggil tool ambil_skill(nama_atau_id) jika butuh keahlian khusus]:\n' + skills.map(s => `- ${s.nama}: ${s.deskripsi || '-'}`).join('\n');
        }
        if (notes.length > 0) {
          systemPrompt += '\n\n[MEMORI PERMANEN PENGGUNA]:\n' + notes.map(n => '- ' + n.isi).join('\n');
        }
        if (lessons.length > 0) {
          systemPrompt += '\n\n[PELAJARAN & KOREKSI SEBELUMNYA - SELALU PATUHI]:\n' + lessons.map(l => '- ' + l.isi).join('\n');
        }

        const messages = [{ role: 'system', content: systemPrompt }];
        for (const item of memory.slice(-10)) {
          messages.push({ role: item.role === 'user' ? 'user' : 'assistant', content: item.content });
        }
        messages.push({ role: 'user', content: text });

        const state = { savedTask: null, savedSkill: null, chatId: env.TELEGRAM_CHAT_ID || '', fromTelegram: false };
        let reply = '';
        for (let step = 0; step < 8; step++) {
          const res = await callGroq(env, messages, 0.7, AGENT_TOOLS);
          if (res.error) { await sendTg('Maaf, terjadi kendala: ' + res.error); return jsonRes({ ok: true }); }
          const msgObj = res.message || {};
          const toolCalls = msgObj.tool_calls || [];
          if (toolCalls.length === 0) {
            if (/\(Memanggil tool/i.test(res.content || '') && step < 3) {
              messages.push({ role: 'system', content: 'JANGAN menulis "(Memanggil tool ...)" sebagai teks! Panggil tool-nya langsung menggunakan tool_calls.' });
              continue;
            }
            reply = res.content || '';
            break;
          }
          messages.push(msgObj);
          for (const tc of toolCalls) {
            let args = {};
            try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
            const toolOut = await executeTool(tc.function?.name, args, env, state);
            messages.push({ role: 'tool', tool_call_id: tc.id || `call_${step}`, name: tc.function?.name, content: toolOut });
          }
        }
        if (!reply) {
          messages.push({ role: 'system', content: 'Jangan panggil tool lagi. Langsung berikan jawaban akhir yang ramah kepada pengguna.' });
          const finalRes = await callGroq(env, messages, 0.7, null);
          reply = finalRes.content || finalRes.error || 'Maaf, tidak ada respons.';
        }

        // Auto-memory (hemat kuota: lewati pesan singkat/basa-basi)
        if (text.length >= 18 && !/^(oke|ok|siap|makasih|terima kasih|halo|hai|tes|test)$/i.test(text)) {
          const extPrompt = `Analisis pesan pengguna: "${text}".\nCatatan yang sudah ada:\n${notes.map(n => '- ' + n.isi).join('\n')}\nBalas HANYA JSON valid: {"new_memory": "..."} (kosongkan "" jika tidak ada fakta/preferensi permanen baru).`;
          const extRes = await callGroq(env, [
            { role: 'system', content: 'Ekstraktor memori permanen. Balas HANYA 1 objek JSON valid.' },
            { role: 'user', content: extPrompt }
          ], 0.1, null);
          if (!extRes.error && extRes.content) {
            const m = extRes.content.match(/\{[\s\S]*\}/);
            if (m) {
              try {
                const cand = (JSON.parse(m[0]).new_memory || '').trim();
                if (cand && !notes.some(n => (n.isi || '').toLowerCase() === cand.toLowerCase())) {
                  notes.push({ id: Date.now(), isi: cand, waktu: nowWIB() });
                  await fsSet(env, 'notes', notes);
                }
              } catch {}
            }
          }
        }

        memory.push({ role: 'user', content: text, skill: 'Telegram', waktu: nowWIB() });
        memory.push({ role: 'assistant', content: reply, skill: 'Telegram', waktu: nowWIB() });
        sessions[sessionIdx].messages = memory;
        sessions[sessionIdx].updated_at = nowWIB();
        await fsSet(env, 'sessions', sessions);

        await sendTg(reply);
        return jsonRes({ ok: true });
      }

      if (path === '/chat' && request.method === 'POST') {
        const { message, skill_id, session_id, image_url, edit_index } = await request.json();
        const text = (message || '').trim();
        if (!text && !image_url) return jsonRes({ error: 'Pesan kosong.' });

        const [skills, sessions, notes, lessons] = await Promise.all([
          ensureSkills(env),
          ensureSessions(env),
          fsGet(env, 'notes', []),
          fsGet(env, 'lessons', [])
        ]);
        const activeSkill = skills.find(s => s.id === skill_id) || skills[0];
        const sessionIdx = Math.max(0, sessions.findIndex(s => s.id === session_id));
        let memory = sessions[sessionIdx].messages || [];
        if (typeof edit_index === 'number' && edit_index >= 0 && edit_index < memory.length) {
          memory = memory.slice(0, edit_index);
        }

        if (image_url) {
          const vRes = await callGroqVision(env, text || 'Tolong analisis gambar ini. Jika ada teks, struk, atau QR code, baca dan jelaskan isinya.', image_url);
          if (vRes.error) return jsonRes({ error: vRes.error });
          const reply = vRes.content;
          memory.push({ role: 'user', content: text || '[Mengirim Gambar]', skill: activeSkill.nama, waktu: nowWIB() });
          memory.push({ role: 'assistant', content: reply, skill: activeSkill.nama, waktu: nowWIB() });
          sessions[sessionIdx].messages = memory;
          sessions[sessionIdx].updated_at = nowWIB();
          await fsSet(env, 'sessions', sessions);
          return jsonRes({ reply, memory, sessions: sessionsSummary(sessions), active_session_id: sessions[sessionIdx].id });
        }

        let systemPrompt = activeSkill.instruksi + '\n\n[PERAN MANAJER]: Kamu adalah 1 Asisten Utama (Manajer). Jika pengguna meminta tugas spesifik, cek [KATALOG SKILL TERSEDIA] dan panggil tool ambil_skill untuk mendelegasikannya. Jika belum ada skill yang cocok di katalog, otomatis buat skill baru dengan tool buat_skill lalu langsung kerjakan. Jika pengguna menyebut nama/penerima singkat (misal "barudaksisi") saat mengirim pesan/file, cek [MEMORI PERMANEN PENGGUNA] untuk mencocokkan alamat emailnya lalu gunakan tool kirim_email.\n[ATURAN WAJIB]: DILARANG menjawab "Saya akan mengirim..." atau "Saya coba periksa..." tanpa memanggil tool-nya terlebih dahulu. Selalu eksekusi tool-nya (kirim_email, cari_email, cari_file, dll) terlebih dahulu, lalu laporkan hasil nyatanya. JANGAN pernah meminta API Key/Secret Cloudinary atau Gmail ke pengguna—semua kredensial sudah terpasang di sistem.';
        if (skills.length > 1) {
          systemPrompt += '\n\n[KATALOG SKILL TERSEDIA - panggil tool ambil_skill(nama_atau_id) jika butuh keahlian khusus]:\n' + skills.map(s => `- ${s.nama}: ${s.deskripsi || '-'}`).join('\n');
        }
        if (notes.length > 0) {
          systemPrompt += '\n\n[MEMORI PERMANEN PENGGUNA]:\n' + notes.map(n => '- ' + n.isi).join('\n');
        }
        if (lessons.length > 0) {
          systemPrompt += '\n\n[PELAJARAN & KOREKSI SEBELUMNYA - SELALU PATUHI]:\n' + lessons.map(l => '- ' + l.isi).join('\n');
        }

        const messages = [{ role: 'system', content: systemPrompt }];
        for (const item of memory.slice(-10)) {
          messages.push({ role: item.role === 'user' ? 'user' : 'assistant', content: item.content });
        }
        messages.push({ role: 'user', content: text });

        const state = { savedTask: null, savedSkill: null, chatId: env.TELEGRAM_CHAT_ID || '', fromTelegram: false };
        let reply = '';
        for (let step = 0; step < 8; step++) {
          const res = await callGroq(env, messages, 0.7, AGENT_TOOLS);
          if (res.error) return jsonRes({ error: res.error });
          const msgObj = res.message || {};
          const toolCalls = msgObj.tool_calls || [];
          if (toolCalls.length === 0) {
            if (/\(Memanggil tool/i.test(res.content || '') && step < 3) {
              messages.push({ role: 'system', content: 'JANGAN menulis "(Memanggil tool ...)" sebagai teks! Panggil tool-nya langsung menggunakan tool_calls.' });
              continue;
            }
            reply = res.content || '';
            break;
          }
          messages.push(msgObj);
          for (const tc of toolCalls) {
            let args = {};
            try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
            const toolOut = await executeTool(tc.function?.name, args, env, state);
            messages.push({ role: 'tool', tool_call_id: tc.id || `call_${step}`, name: tc.function?.name, content: toolOut });
          }
        }
        if (!reply) {
          messages.push({ role: 'system', content: 'Jangan panggil tool lagi. Langsung berikan jawaban akhir yang ramah kepada pengguna.' });
          const finalRes = await callGroq(env, messages, 0.7, null);
          if (finalRes.error) return jsonRes({ error: finalRes.error });
          reply = finalRes.content || '';
        }

        // Auto-memory ringan (hemat kuota: lewati pesan singkat/basa-basi)
        let savedMemory = null;
        if (text.length >= 18 && !/^(oke|ok|siap|makasih|terima kasih|halo|hai|tes|test)$/i.test(text)) {
          const extPrompt = `Analisis pesan pengguna: "${text}".\nCatatan yang sudah ada:\n${notes.map(n => '- ' + n.isi).join('\n')}\nBalas HANYA JSON valid: {"new_memory": "..."} (kosongkan "" jika tidak ada fakta/preferensi permanen baru).`;
          const extRes = await callGroq(env, [
            { role: 'system', content: 'Ekstraktor memori permanen. Balas HANYA 1 objek JSON valid.' },
            { role: 'user', content: extPrompt }
          ], 0.1, null);
          if (!extRes.error && extRes.content) {
            const m = extRes.content.match(/\{[\s\S]*\}/);
            if (m) {
              try {
                const parsed = JSON.parse(m[0]);
                const cand = (parsed.new_memory || '').trim();
                if (cand && !notes.some(n => (n.isi || '').toLowerCase() === cand.toLowerCase())) {
                  notes.push({ id: Date.now(), isi: cand, waktu: nowWIB() });
                  await fsSet(env, 'notes', notes);
                  savedMemory = cand;
                }
              } catch {}
            }
          }
        }

        memory.push({ role: 'user', content: text, skill: activeSkill.nama, waktu: nowWIB() });
        memory.push({ role: 'assistant', content: reply, skill: activeSkill.nama, waktu: nowWIB() });
        sessions[sessionIdx].messages = memory;
        sessions[sessionIdx].updated_at = nowWIB();
        if (sessions[sessionIdx].title === 'Chat Baru') {
          sessions[sessionIdx].title = text.length > 40 ? text.slice(0, 40) + '...' : text;
        }
        await fsSet(env, 'sessions', sessions);

        return jsonRes({
          reply,
          memory,
          sessions: sessionsSummary(sessions),
          active_session_id: sessions[sessionIdx].id,
          notes,
          tasks: await fsGet(env, 'tasks', []),
          skills: state.savedSkill ? await ensureSkills(env) : undefined,
          saved_memory: savedMemory,
          saved_skill: state.savedSkill,
          saved_task: state.savedTask
        });
      }

      return jsonRes({ error: 'Endpoint tidak ditemukan.' }, 404);
    } catch (err) {
      return jsonRes({ error: err.message || 'Internal Server Error' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    const now = nowWIB();

    // 1. Cek pengingat terjadwal (setiap menit)
    let reminders = await fsGet(env, 'reminders', []);
    let changed = false;
    for (const r of reminders) {
      if (!r.sent && r.waktu_wib && now >= r.waktu_wib) {
        const targetChat = r.chat_id || env.TELEGRAM_CHAT_ID;
        if (env.TELEGRAM_BOT_TOKEN && targetChat) {
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: targetChat, text: `⏰ Pengingat:\n${r.pesan}` })
          });
        }
        r.sent = true;
        changed = true;
      }
    }
    if (changed) {
      await fsSet(env, 'reminders', reminders.filter(r => !r.sent));
    }

    // 2. Ringkasan tugas harian jam 08:00 WIB
    if (now.endsWith('08:00')) {
      const tasks = await fsGet(env, 'tasks', []);
      const pending = tasks.filter(t => t.status !== 'selesai');
      if (pending.length === 0) return;

      const listText = pending.map(t => `- ${t.judul}${t.deadline ? ` (Deadline: ${t.deadline})` : ''}`).join('\n');
      const res = await callGroq(env, [
        { role: 'system', content: 'Kamu adalah asisten pribadi yang ramah. Buat ringkasan pengingat pagi singkat dalam bahasa Indonesia.' },
        { role: 'user', content: `Berikut tugas yang belum selesai:\n${listText}` }
      ], 0.5, null);

      if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID && res.content) {
        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `🌅 Pengingat Tugas Harian:\n\n${res.content}` })
        });
      }
    }

    // 3. Pengingat Waktu Sholat Dinamis (Kemenag RI)
    const todayDate = now.slice(0, 10);
    const nowHHMM = now.slice(11, 16);
    const loc = await fsGet(env, 'prayer_loc', { mode: 'city', city: 'Jakarta', label: 'Jakarta' });
    let pCache = await fsGet(env, 'prayer_cache', {});
    if (pCache.date !== todayDate || !pCache.times) {
      const fresh = await fetchPrayerTimes(loc);
      if (fresh) {
        pCache = fresh;
        await fsSet(env, 'prayer_cache', pCache);
      }
    }
    if (pCache.times && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      const sentList = Array.isArray(pCache.sent) ? pCache.sent : [];
      for (const [namaSholat, jam] of Object.entries(pCache.times)) {
        if (jam === nowHHMM && !sentList.includes(namaSholat)) {
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: env.TELEGRAM_CHAT_ID,
              text: `🕌 Waktu Sholat ${namaSholat} (${jam} WIB) untuk wilayah ${loc.label || loc.city || 'Anda'} telah tiba.`
            })
          });
          sentList.push(namaSholat);
          pCache.sent = sentList;
          await fsSet(env, 'prayer_cache', pCache);
        }
      }
    }

    // 4. Refleksi Malam & Konsolidasi Memori (22:00 WIB)
    if (nowHHMM === '22:00') {
      const notes = await fsGet(env, 'notes', []);
      if (notes.length > 5) {
        const listStr = notes.map(n => `- ${n.isi}`).join('\n');
        const res = await callGroq(env, [
          { role: 'system', content: 'Rapikan daftar memori berikut: gabungkan yang duplikat dan pertahankan fakta penting. Balas HANYA JSON array of strings: ["fakta 1", "fakta 2"].' },
          { role: 'user', content: listStr }
        ], 0.2, null);
        const m = (res.content || '').match(/\[[\s\S]*\]/);
        if (m) {
          try {
            const arr = JSON.parse(m[0]);
            if (Array.isArray(arr) && arr.length > 0) {
              const refined = arr.map((isi, i) => ({ id: Date.now() + i, isi: String(isi).trim(), waktu: now })).filter(x => x.isi);
              await fsSet(env, 'notes', refined);
            }
          } catch {}
        }
      }
    }
    // 5. Background Watcher Harian (07:00 WIB)
    if (nowHHMM === '07:00') {
      const watchers = await fsGet(env, 'watchers', []);
      if (watchers.length > 0 && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
        const updates = [];
        for (const w of watchers) {
          const r = await fetch(w.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ai-agent-cloud/1.0)' } }).catch(() => null);
          if (!r || !r.ok) continue;
          const clean = (await r.text()).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
          const sum = await callGroq(env, [
            { role: 'system', content: 'Ringkas informasi terbaru dari halaman web berikut dalam 3-4 poin singkat bahasa Indonesia.' },
            { role: 'user', content: `Topik: ${w.topik}\n\nKonten:\n${clean}` }
          ], 0.4, null);
          if (sum.content) {
            w.last_summary = sum.content;
            updates.push(`📌 ${w.topik}:\n${sum.content}`);
          }
        }
        if (updates.length > 0) {
          await fsSet(env, 'watchers', watchers);
          await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `🌐 Update Pantauan Harian:\n\n${updates.join('\n\n')}` })
          });
        }
      }
    }

    // 6. Kirim Email Terjadwal
    if (env.GMAIL_WEBHOOK_URL) {
      let qEmails = await fsGet(env, 'scheduled_emails', []);
      let emChanged = false;
      for (const em of qEmails) {
        if (!em.sent && em.waktu_wib && now >= em.waktu_wib) {
          const r = await fetch(env.GMAIL_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ to: em.to, subject: em.subject, body: em.body, ...(em.attachment_url ? { attachment_url: em.attachment_url, attachment_name: em.attachment_name } : {}) })
          }).catch(() => null);
          if (r && r.ok) {
            em.sent = true;
            emChanged = true;
            if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
              await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `📧 Email terjadwal berhasil dikirim ke ${em.to} (${em.subject}).` })
              });
            }
          }
        }
      }
      if (emChanged) {
        await fsSet(env, 'scheduled_emails', qEmails.filter(e => !e.sent));
      }
    }
  }
};
