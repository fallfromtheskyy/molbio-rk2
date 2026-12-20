// Local preview server (Node.js) for testing UI + smart rubric fallback when running outside Cloudflare Workers
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PORT = Number(process.env.PORT || 8787);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 200_000) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function localEvaluate(text, keyPoints, maxScore, fallbackTip) {
  const lower = (text || '').toLowerCase();
  const words = lower.split(/[^a-zа-яё0-9]+/i).filter(w => w.length >= 4);
  const wordSet = new Set(words);

  const matched = [];
  const missed = [];
  for (const kp of keyPoints) {
    const kpWords = kp
      .toLowerCase()
      .split(/[^a-zа-яё0-9]+/i)
      .filter(w => w.length >= 5);
    const hits = kpWords.filter(w => [...wordSet].some(sw => sw.startsWith(w.slice(0, 5)))).length;
    const ratio = kpWords.length ? hits / kpWords.length : 0;
    if (ratio >= 0.22 || hits >= 3) matched.push(kp);
    else missed.push(kp);
  }

  const coverage = keyPoints.length ? matched.length / keyPoints.length : 0.5;
  const lengthBonus = Math.min(1, words.length / 45);
  const rawScore = Math.round(maxScore * (0.15 + 0.7 * coverage + 0.15 * lengthBonus));
  const score = Math.max(0, Math.min(maxScore, words.length < 3 ? 2 : rawScore));
  const pct = (score / maxScore) * 100;
  const verdict =
    pct >= 90 ? 'Отлично (A)' :
    pct >= 75 ? 'Хорошо (B)' :
    pct >= 60 ? 'Удовлетворительно (C)' :
    pct >= 50 ? 'Пороговый уровень (D)' : 'Нужно повторить (F)';

  return {
    score,
    maxScore,
    verdict,
    correctPoints: matched.length
      ? matched.slice(0, 3).map(m => `Упомянуто по смыслу: ${m.slice(0, 120)}...`)
      : ['Видно, что ты начал рассуждать по теме, но нужно раскрыть ключевые механизмы и термины.'],
    corrections: [
      'Локальный демо-режим проверки: после деплоя на Cloudflare Workers здесь отвечает полноценный ИИ (Llama 3.3 70B) с разбором каждой формулировки.'
    ],
    missedPoints: missed.slice(0, 3),
    examinerTip: fallbackTip || 'Подкрепи ответ схемой на доске и чёткими клиническими примерами.',
    idealSummary: keyPoints.join(' ')
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, ai: false, mode: 'local-preview' }));
  }

  if (url.pathname.startsWith('/api/') && req.method === 'POST') {
    const body = await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    if (url.pathname === '/api/evaluate-oral') {
      return res.end(JSON.stringify(localEvaluate(body.studentAnswer, body.keyPoints || [], 35, body.boardTip)));
    }
    if (url.pathname === '/api/evaluate-problem') {
      const r = localEvaluate(body.studentAnswer, body.rubric || [], 30, 'Записывай P, G, F1 и итоговые доли.');
      r.idealSummary = body.referenceSolution || r.idealSummary;
      return res.end(JSON.stringify(r));
    }
    if (url.pathname === '/api/explain') {
      return res.end(JSON.stringify({
        answer: `Подробный разбор по теме «${body.contextTitle}»:\n\nВ развёрнутой версии на Cloudflare Workers здесь отвечает Llama 3.3 70B с развёрнутыми примерами и мнемоникой.\n\nОпорный контекст:\n${body.contextText || ''}`
      }));
    }
    if (url.pathname === '/api/deep-notes') {
      return res.end(JSON.stringify({
        notes: `📌 Полный конспект по вопросу:\n${body.question}\n\n🧬 Основные положения:\n${(body.keyPoints || []).map((p, i) => `${i + 1}. ${p}`).join('\n\n')}\n\n✏️ Что нарисовать на доске:\n${body.boardTip || ''}`
      }));
    }
    if (url.pathname === '/api/generate-variant') {
      return res.end(JSON.stringify({
        id: `var_local_${Date.now()}`,
        category: body.category || 'Классическая генетика',
        source: 'Тренировочная вариация',
        title: `Вариация: ${body.baseTitle}`,
        text: `У человека веснушки (F) доминируют над их отсутствием (f), а ямочки на щеках (D) — над их отсутствием (d). Гетерозиготный по обоим признакам мужчина женился на женщине без веснушек, гетерозиготной по ямочкам на щеках (ffDd). Определите вероятность рождения ребёнка без веснушек и без ямочек на щеках.`,
        image: null,
        rubric: [
          'Генотипы родителей: отец FfDd × мать ffDd.',
          'По признаку F: Ff × ff → 1/2 Ff (с веснушками) : 1/2 ff (без веснушек).',
          'По признаку D: Dd × Dd → 3/4 D_ (с ямочками) : 1/4 dd (без ямочек).',
          'Вероятность ffdd = (1/2) × (1/4) = 1/8 = 12,5%.'
        ],
        solution: 'Родители: FfDd × ffDd.\n• По F: P(ff) = 1/2.\n• По D: P(dd) = 1/4.\n• Вероятность ребёнка без веснушек и без ямочек (ffdd) = 1/2 × 1/4 = 1/8 (12,5%).'
      }));
    }
  }

  let filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, () => {
  console.log(`MolBio RK2 local server running at http://localhost:${PORT}`);
});
